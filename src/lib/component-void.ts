import { boxDecisionStatements, executeBoxBatch, predictBox, readBoxWrite } from './box-completion-write';
import { evaluateBoxCompletion } from './box-completion';
import { HttpError } from './notbgg-admin-api';

type VoidChange = { kind: 'void' | 'restore'; definitionId: number; definitionRevision: number; reason: string | null };

/** Components voided in this collection, each with the event that voided it. */
export async function readVoidedComponents(db: D1Database, collectionId: number) {
    const result = await db.prepare(`
        SELECT d.id, d.component_name AS name, d.physical_revision AS revision, e.reason, e.actor, e.occurred_at AS occurredAt
        FROM v2_component_definitions d
        JOIN v2_component_void_events e ON e.definition_id = d.id AND e.revision = d.physical_revision
        WHERE d.collection_item_id = ? AND d.voided_at IS NOT NULL ORDER BY d.id
    `).bind(collectionId).all<{ id: number; name: string; revision: number; reason: string | null;
        actor: string; occurredAt: number }>();
    if (!result.success) throw new Error('Voided components could not be read');
    return result.results;
}

/**
 * Void or restore one physical component. The event insert applies the change (trigger in 0037) and the same
 * batch updates the box completion of every copy it affects. The definition revision makes a resend safe.
 */
export async function setComponentVoided(db: D1Database, secret: unknown, actor: string, change: VoidChange) {
    const { kind, definitionId, definitionRevision, reason } = change;
    const revision = definitionRevision + 1;
    const replay = async () => {
        const event = await db.prepare(`SELECT kind, reason, actor FROM v2_component_void_events
            WHERE definition_id = ? AND revision = ?`).bind(definitionId, revision)
            .first<{ kind: string; reason: string | null; actor: string }>();
        if (!event) return null;
        if (event.kind !== kind || event.reason !== reason || event.actor !== actor) {
            throw new HttpError(409, 'COMPONENT_STATE_CHANGED');
        }
        return { id: definitionId, revision, voided: kind === 'void', replayed: true };
    };
    const existing = await replay();
    if (existing) return existing;
    const readState = () => db.prepare(`SELECT collection_item_id AS collectionId, physical_revision AS revision,
        voided_at IS NOT NULL AS voided FROM v2_component_definitions WHERE id = ?`).bind(definitionId)
        .first<{ collectionId: number; revision: number; voided: number }>();
    const state = await readState();
    if (!state) throw new HttpError(409, 'COMPONENT_INELIGIBLE');
    if (state.revision !== definitionRevision || Boolean(state.voided) !== (kind === 'restore')) {
        throw new HttpError(409, 'COMPONENT_STATE_CHANGED');
    }
    const { collectionId } = state;

    for (let attempt = 0; attempt < 2; attempt++) {
        const { input, classes, current, generation } = await readBoxWrite(db, collectionId, secret, undefined,
            kind === 'restore' ? definitionId : undefined);
        if (input.archived) throw new HttpError(409, 'COLLECTION_ARCHIVED');
        const classification = classes.find(item => item.definitionId === definitionId);
        const signature = classification?.evidence.physicalSignature;
        if (!signature || !classification?.canUseForInventory) throw new HttpError(409, 'COMPONENT_INELIGIBLE');
        if (kind === 'void') input.definitionIds = input.definitionIds.filter(id => id !== definitionId);

        const now = Math.floor(Date.now() / 1000);
        const statements = [db.prepare(`
            INSERT INTO v2_component_void_events (definition_id, collection_id, revision, kind, reason, actor, occurred_at)
            SELECT d.id, d.collection_item_id, ?, ?, ?, ?, ?
            FROM v2_component_definitions d
            JOIN v2_physical_component_sources s ON s.definition_id = d.id AND s.signature = ?
            JOIN d1_quantity_collection_generation g ON g.collection_id = d.collection_item_id
            WHERE d.id = ? AND d.collection_item_id = ? AND d.physical_revision = ? AND (d.voided_at IS NULL) = ?
              AND CAST(g.generation AS TEXT) = ?
            RETURNING definition_id AS id
        `).bind(revision, kind, reason, actor, now, signature, definitionId, collectionId, definitionRevision,
            Number(kind === 'void'), generation)];
        const guard = `changes() = 1 AND EXISTS (SELECT 1 FROM v2_component_void_events
            WHERE definition_id = ? AND revision = ?)`;
        for (const box of evaluateBoxCompletion(input)) {
            const prior = current.get(box.copyId);
            // Copies whose result stays the same need no new decision.
            if (!predictBox(box, prior).kind) continue;
            statements.push(...boxDecisionStatements(db, collectionId, box, prior, actor, now, guard, [definitionId, revision]));
        }
        let batch;
        try {
            batch = await executeBoxBatch(db, statements);
        } catch (error) {
            if (String(error).includes('COMPONENT_HAS_SLEEVES')) throw new HttpError(409, 'COMPONENT_HAS_SLEEVES');
            if (String(error).includes('COMPONENT_VOID_STATE_CHANGED')) throw new HttpError(409, 'COMPONENT_STATE_CHANGED');
            throw error;
        }
        if (batch[0].results.length) return { id: definitionId, revision, voided: kind === 'void', replayed: false };
        const concurrent = await replay();
        if (concurrent) return concurrent;
        // Only an unrelated change in the same collection is worth a second attempt.
        if ((await readState())?.revision !== definitionRevision) throw new HttpError(409, 'COMPONENT_STATE_CHANGED');
    }
    throw new HttpError(409, 'BOX_STATE_BUSY');
}
