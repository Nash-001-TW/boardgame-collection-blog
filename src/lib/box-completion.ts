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
        id: number; inventoryStatus: string;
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
        if (['sold', 'gifted_away', 'lost'].includes(copy.inventoryStatus)) reasons.push('NOT_IN_SCOPE');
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

export async function readBoxCompletionInput(db: D1Database, collectionId: number) {
    const batch = await db.batch([
        db.prepare('SELECT id, inventory_status FROM v2_owned_copies WHERE collection_item_id = ?').bind(collectionId),
        db.prepare('SELECT id FROM v2_component_definitions WHERE collection_item_id = ?').bind(collectionId),
        db.prepare(`SELECT k.owned_copy_id, k.component_definition_id, k.inspection_status, k.actual_quantity, k.counted_on
            FROM v2_owned_copies c JOIN v2_copy_components k ON k.owned_copy_id = c.id
            JOIN v2_component_definitions d ON d.id = k.component_definition_id
            WHERE c.collection_item_id = ? AND d.collection_item_id = c.collection_item_id`).bind(collectionId),
        db.prepare(`SELECT copy_id, definition_id FROM v2_component_applicability_current
            WHERE collection_id = ? AND not_applicable = 1`).bind(collectionId),
    ]);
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
