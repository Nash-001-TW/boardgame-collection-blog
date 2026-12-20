import { classifyStoredComponents } from './component-classifier-adapter';
import { validApplicabilityGeneration } from './component-applicability';
import { boxInputStatements, parseBoxInput, evaluateBoxCompletion, projectBoxCompletionInput } from './box-completion';
import { HttpError } from './notbgg-admin-api';

type Decision = { copyId: number; status: 'complete' | 'incomplete'; seq: number | null; confirmedAt: number | null };
type Evaluation = ReturnType<typeof evaluateBoxCompletion>[number];

export const completeCopies = `SELECT b.copy_id FROM v2_box_completion_current b
    JOIN v2_owned_copies c ON c.id = b.copy_id
    WHERE b.collection_id = ? AND b.status = 'complete' AND c.inventory_status IN ('in_collection', 'loaned')`;

export async function readBoxWrite(db: D1Database, collectionId: number, secret: unknown, copyId?: number,
    restoringId?: number) {
    const batch = await db.batch([
        db.prepare(`SELECT CAST(g.generation AS TEXT) AS generation, m.archived_at IS NOT NULL AS archived
            FROM d1_quantity_collection_generation g LEFT JOIN v2_collection_management m ON m.collection_item_id = g.collection_id
            WHERE g.collection_id = ?`).bind(collectionId),
        ...boxInputStatements(db, collectionId, copyId, restoringId),
        db.prepare(`SELECT b.copy_id AS copyId, b.status, b.transition_seq AS seq,
            CASE WHEN b.status = 'complete' THEN t.occurred_at END AS confirmedAt
            FROM v2_box_completion_current b LEFT JOIN v2_box_completion_transitions t
            ON t.copy_id = b.copy_id AND t.seq = b.transition_seq
            WHERE ${copyId === undefined ? 'b.collection_id = ?' : 'b.copy_id = ?'}`).bind(copyId ?? collectionId),
    ]);
    if (!batch.every(result => result.success)) throw new Error('Box decision snapshot failed');
    const state = batch[0].results[0] as { generation: unknown; archived: number } | undefined;
    if (!validApplicabilityGeneration(state?.generation)) throw new Error('Box generation unavailable');
    const rows = parseBoxInput(batch.slice(1, 5));
    const classes = await classifyStoredComponents(db, rows.definitions.map(row => row.id), { secret });
    if (classes.some(item => item.reason === 'EVIDENCE_UNAVAILABLE')) throw new HttpError(503, 'EVIDENCE_UNAVAILABLE');
    const input = projectBoxCompletionInput(rows, new Map(classes.map(item => [item.definitionId, item])),
        Boolean(state.archived), new Set(rows.copies.map(copy => copy.id)));
    return {
        generation: state.generation, input, classes,
        current: new Map((batch[5].results as Decision[]).map(row => [row.copyId, row])),
    };
}

export function predictBox(result: Evaluation, prior?: Decision) {
    const status = result.status === 'complete' ? 'complete' as const : 'incomplete' as const;
    const kind = status === 'complete' && prior?.status !== 'complete' ? 'achieved'
        : status === 'incomplete' && prior?.status === 'complete' ? 'lost' : null;
    const seq = kind ? (prior?.seq ?? 0) + 1 : prior?.seq ?? null;
    return { status, kind, seq, confirmedAt: status === 'complete' ? prior?.confirmedAt ?? null : null };
}

export function boxDecisionStatements(db: D1Database, collectionId: number, result: Evaluation,
    prior: Decision | undefined, actor: string, now: number, guard: string, args: (string | number)[]) {
    const { status, kind, seq } = predictBox(result, prior);
    if (result.status === 'archived' || result.status === 'not_in_scope') return [];
    const current = db.prepare(`INSERT INTO v2_box_completion_current
        (copy_id, collection_id, status, transition_seq, rule_version, generation, decided_at)
        SELECT ?, ?, ?, ?, ?, CAST(generation AS TEXT), ? FROM d1_quantity_collection_generation
        WHERE collection_id = ? AND ${guard}
        ON CONFLICT(copy_id) DO UPDATE SET status = excluded.status, transition_seq = excluded.transition_seq,
            generation = excluded.generation, rule_version = excluded.rule_version, decided_at = excluded.decided_at`)
        .bind(result.copyId, collectionId, status, seq, result.ruleVersion, now, collectionId, ...args);
    if (!kind) return [current];
    return [db.prepare(`INSERT INTO v2_box_completion_transitions
        (copy_id, collection_id, seq, kind, occurred_at, completed_on, n, m, u, reasons, rule_version, source, actor)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', ? WHERE ${guard}`)
        .bind(result.copyId, collectionId, seq, kind, now, result.completedOn, result.n, result.m, result.u,
            JSON.stringify(result.reasons), result.ruleVersion, actor, ...args), current];
}

export function evaluatedBox(input: Awaited<ReturnType<typeof readBoxWrite>>['input']) {
    return evaluateBoxCompletion(input)[0];
}

export async function executeBoxBatch(db: D1Database, statements: D1PreparedStatement[]) {
    const batch = await db.batch(statements);
    if (batch.length !== statements.length || batch.some(result => !result.success)) throw new Error('Box write batch failed');
    return batch;
}
