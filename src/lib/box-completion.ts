type Copy = { id: number; inventory_status: string };
type Count = {
    owned_copy_id: number; component_definition_id: number;
    inspection_status: string; actual_quantity: number | null; counted_on: string | null;
};
type Exclusion = { copy_id: number; definition_id: number };
type Classification = {
    definitionId: number; classification: 'PHYSICAL_COMPONENT' | 'UNKNOWN' | 'LEGACY_PRODUCT';
    canUseForInventory: boolean; reason: string;
};

export type BoxCompletionInput = {
    archived: boolean;
    definitionIds: number[];
    u: number;
    copies: {
        id: number; inventoryStatus: string; confirmedAt?: number | null;
        counts: { definitionId: number; actual: number | null; countedOn: string | null; counted: boolean }[];
        excluded: number[];
    }[];
};

const statuses = {
    COLLECTION_ARCHIVED: 'archived',
    NOT_IN_SCOPE: 'not_in_scope',
    NO_APPLICABLE_COMPONENTS: 'no_applicable_components',
    UNVERIFIED_DEFINITIONS: 'unverified',
    UNCOUNTED_COMPONENTS: 'incomplete',
} as const;

export function evaluateBoxCompletion(input: BoxCompletionInput) {
    return input.copies.map(copy => {
        const excluded = new Set(copy.excluded);
        const applicable = input.definitionIds.filter(id => !excluded.has(id));
        const counts = new Map(copy.counts.map(count => [count.definitionId, count]));
        const counted = applicable.map(id => counts.get(id)).filter(count =>
            count?.counted && count.actual !== null && Number.isInteger(count.actual) && count.actual >= 0);
        const n = applicable.length;
        const m = counted.length;
        const u = input.u;
        const reasons: (keyof typeof statuses)[] = [];
        if (input.archived) reasons.push('COLLECTION_ARCHIVED');
        if (['sold', 'gifted_away', 'lost', 'unknown'].includes(copy.inventoryStatus)) reasons.push('NOT_IN_SCOPE');
        if (n === 0) reasons.push('NO_APPLICABLE_COMPONENTS');
        if (u > 0) reasons.push('UNVERIFIED_DEFINITIONS');
        if (m < n) reasons.push('UNCOUNTED_COMPONENTS');
        const status = reasons.length ? statuses[reasons[0]] : 'complete' as const;
        const completedOn = status === 'complete' && counted.every(count => count?.countedOn != null)
            ? counted.reduce<string>((latest, count) => {
                const date = count!.countedOn!;
                return date > latest ? date : latest;
            }, '') : null;
        return {
            copyId: copy.id, n, m, u, status, reasons, completedOn, confirmedAt: null,
            inventoryUnknown: copy.inventoryStatus === 'unknown', ruleVersion: 'box-v1' as const,
        };
    });
}

/** Voided components never count. A restore previews the box with `restoringId` already back. */
export function boxInputStatements(db: D1Database, collectionId: number, copyId?: number, restoringId = 0) {
    return [
        db.prepare(`SELECT id, inventory_status FROM v2_owned_copies WHERE collection_item_id = ?
            ${copyId === undefined ? '' : 'AND id = ?'}`).bind(collectionId, ...(copyId === undefined ? [] : [copyId])),
        db.prepare(`SELECT id FROM v2_component_definitions WHERE collection_item_id = ?
            AND (voided_at IS NULL OR id = ?)`).bind(collectionId, restoringId),
        db.prepare(`SELECT k.owned_copy_id, k.component_definition_id, k.inspection_status, k.actual_quantity, k.counted_on
            FROM v2_owned_copies c JOIN v2_copy_components k ON k.owned_copy_id = c.id
            JOIN v2_component_definitions d ON d.id = k.component_definition_id
            WHERE c.collection_item_id = ? AND d.collection_item_id = c.collection_item_id
            ${copyId === undefined ? '' : 'AND c.id = ?'}`).bind(collectionId, ...(copyId === undefined ? [] : [copyId])),
        db.prepare(`SELECT copy_id, definition_id FROM v2_component_applicability_current
            WHERE collection_id = ? AND not_applicable = 1
            ${copyId === undefined ? '' : 'AND copy_id = ?'}`).bind(collectionId, ...(copyId === undefined ? [] : [copyId])),
    ];
}

export async function readBoxCompletionInput(db: D1Database, collectionId: number) {
    return parseBoxInput(await db.batch(boxInputStatements(db, collectionId)));
}

export function parseBoxInput(batch: D1Result[]) {
    if (!batch.every(result => result.success)) throw new Error('Box completion read failed');
    return {
        copies: batch[0].results as Copy[], definitions: batch[1].results as { id: number }[],
        counts: batch[2].results as Count[], exclusions: batch[3].results as Exclusion[],
    };
}

export function projectBoxCompletionInput(
    rows: Awaited<ReturnType<typeof readBoxCompletionInput>>,
    classifications: ReadonlyMap<number, Classification>,
    archived: boolean,
    allowedCopies: ReadonlySet<number>,
): BoxCompletionInput {
    const definitionIds: number[] = [];
    let u = 0;
    for (const { id } of rows.definitions) {
        const classification = classifications.get(id);
        if (!classification || classification.reason === 'EVIDENCE_UNAVAILABLE') {
            throw new Error('Box completion classification unavailable');
        }
        if (classification.classification === 'PHYSICAL_COMPONENT' && classification.canUseForInventory) {
            definitionIds.push(id);
        } else if (classification.classification !== 'LEGACY_PRODUCT') {
            u++;
        }
    }
    const confirmed = new Set(definitionIds);
    return {
        archived, definitionIds, u,
        copies: rows.copies.filter(copy => allowedCopies.has(copy.id)).map(copy => ({
            id: copy.id,
            inventoryStatus: copy.inventory_status,
            counts: rows.counts.filter(count => count.owned_copy_id === copy.id && confirmed.has(count.component_definition_id))
                .map(count => ({
                    definitionId: count.component_definition_id, actual: count.actual_quantity,
                    countedOn: count.counted_on, counted: count.inspection_status === 'checked',
                })),
            excluded: rows.exclusions.filter(pair => pair.copy_id === copy.id && confirmed.has(pair.definition_id))
                .map(pair => pair.definition_id),
        })),
    };
}

export async function readBoxConfirmations(db: D1Database, copyIds: number[]) {
    const batch = await db.batch<{ copyId: number; confirmedAt: number }>(copyIds.map(id => db.prepare(`
        SELECT b.copy_id AS copyId, t.occurred_at AS confirmedAt
        FROM v2_box_completion_current b JOIN v2_box_completion_transitions t
        ON t.copy_id = b.copy_id AND t.seq = b.transition_seq
        WHERE b.copy_id = ? AND b.status = 'complete' AND t.kind = 'achieved'
    `).bind(id)));
    if (!batch.every(result => result.success)) throw new Error('Box confirmation read failed');
    return new Map(batch.flatMap(result => result.results).map(row => [row.copyId, row.confirmedAt]));
}

export async function readBoxHistory(db: D1Database, copyIds: number[]) {
    const batch = await db.batch(copyIds.flatMap(id => [
        db.prepare(`SELECT e.actual, e.counted_on, e.occurred_at, e.before_exists, e.before_actual,
            e.before_counted_on, e.before_status, e.expected, d.component_name
            FROM v2_count_events e JOIN v2_component_definitions d ON d.id = e.definition_id
            WHERE e.copy_id = ? ORDER BY e.seq DESC LIMIT 20`).bind(id),
        db.prepare(`SELECT kind, occurred_at, completed_on, n, m, u
            FROM v2_box_completion_transitions WHERE copy_id = ? ORDER BY seq DESC LIMIT 20`).bind(id),
    ]));
    if (!batch.every(result => result.success)) throw new Error('Box history read failed');
    return copyIds.map((copyId, index) => ({
        copyId,
        counts: batch[2 * index].results as { actual: number; counted_on: string; occurred_at: number;
            before_exists: number; before_actual: number | null; before_counted_on: string | null;
            before_status: string | null; expected: number | null; component_name: string }[],
        transitions: batch[2 * index + 1].results as { kind: 'achieved' | 'lost'; occurred_at: number;
            completed_on: string | null; n: number; m: number; u: number }[],
    }));
}

export function formatBoxTime(timestamp: number, en: boolean) {
    return new Intl.DateTimeFormat(en ? 'en' : 'zh-TW', {
        timeZone: 'Asia/Taipei', dateStyle: 'medium', timeStyle: 'medium',
    }).format(timestamp * 1000);
}
