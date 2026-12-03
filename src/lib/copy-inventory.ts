import { boxDecisionStatements, evaluatedBox, executeBoxBatch, readBoxWrite } from './box-completion-write';
import { CollectionV2Writer, type CollectionScope } from './collection-v2-management';
import { HttpError } from './notbgg-admin-api';

export const inventoryTargets = {
    in_collection: ['loaned', 'sold', 'gifted_away', 'lost'],
    loaned: ['in_collection', 'sold', 'gifted_away', 'lost'],
    sold: ['in_collection'],
    gifted_away: ['in_collection'],
    lost: ['in_collection'],
    unknown: ['in_collection', 'loaned', 'sold', 'gifted_away', 'lost'],
} as const;

type Status = keyof typeof inventoryTargets;
const isStatus = (value: unknown): value is Status => typeof value === 'string' && Object.hasOwn(inventoryTargets, value);
const held = (value: Status) => value === 'in_collection' || value === 'loaned';
export const inventoryAllowsCounterparty = (to: string) => ['loaned', 'sold', 'gifted_away'].includes(to);
export const inventoryRequiresNote = (from: string, to: string) =>
    to === 'in_collection' && ['sold', 'gifted_away', 'lost'].includes(from);
export const inventoryToday = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei' }).format();

export type CopyInventoryEvent = {
    seq: number;
    from_status: Status;
    to_status: Status;
    occurred_on: string;
    recorded_at: number;
    counterparty: string | null;
    note: string | null;
    actor: string;
};

function integer(value: unknown, minimum: number): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value >= Number.MAX_SAFE_INTEGER) {
        throw new HttpError(400, 'INVALID_COPY_INPUT');
    }
    return value;
}

function optionalText(value: unknown, max: number): string | null {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string' || value.includes('\0') || [...value.trim()].length > max) {
        throw new HttpError(400, 'INVALID_COPY_INPUT');
    }
    return value.trim() || null;
}

async function digest(value: unknown) {
    const data = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)));
    return Array.from(new Uint8Array(data), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function writeCopyInventory(db: D1Database, collectionId: number, scope: CollectionScope,
    actor: string, key: string | null, body: Record<string, unknown>, secret: unknown) {
    const allowed = ['action', 'copyId', 'expectedRevision', 'to', 'occurredOn', 'counterparty', 'note'];
    if (Object.keys(body).some(field => !allowed.includes(field))) throw new HttpError(400, 'UNKNOWN_FIELD');
    if (!key || !/^[A-Za-z0-9_-]{8,128}$/.test(key)) throw new HttpError(400, 'INVALID_IDEMPOTENCY_KEY');
    integer(collectionId, 1);
    const copyId = integer(body.copyId, 1);
    const expectedRevision = integer(body.expectedRevision, 0);
    const to = body.to;
    const occurredOn = optionalText(body.occurredOn, 10);
    const counterparty = optionalText(body.counterparty, 100);
    const note = optionalText(body.note, 500);
    if (body.action !== 'inventory' || !isStatus(to) || !occurredOn || !/^\d{4}-\d{2}-\d{2}$/.test(occurredOn)
        || occurredOn < '1990-01-01' || occurredOn > inventoryToday()
        || !Number.isFinite(Date.parse(occurredOn)) || new Date(occurredOn).toISOString().slice(0, 10) !== occurredOn
        || (counterparty && !inventoryAllowsCounterparty(to))) throw new HttpError(400, 'INVALID_COPY_INPUT');

    const requestKey = await digest([actor, scope, collectionId, key]);
    const requestHash = await digest([copyId, expectedRevision, to, occurredOn, counterparty, note]);
    const replay = async () => {
        const event = await db.prepare(`SELECT copy_id, to_status, seq, held_after, box_result, request_hash
            FROM v2_copy_inventory_events WHERE request_key = ?`).bind(requestKey)
            .first<{copy_id: number; to_status: Status; seq: number; held_after: number; box_result: string | null; request_hash: string}>();
        if (!event) return null;
        if (event.request_hash !== requestHash) throw new HttpError(409, 'IDEMPOTENCY_CONFLICT');
        return {copyId: event.copy_id, status: event.to_status, revision: event.seq, heldAfter: event.held_after,
            box: event.box_result === null ? null : JSON.parse(event.box_result) as ReturnType<typeof evaluatedBox>, replayed: true};
    };

    const previous = await replay();
    if (previous) return previous;
    const collection = await new CollectionV2Writer(db).get(collectionId, scope);
    if (!collection) throw new HttpError(404, 'NOT_FOUND');
    if (collection.archived_at !== null) throw new HttpError(409, 'ARCHIVED');
    const copy = await db.prepare(`SELECT inventory_status, inventory_revision FROM v2_owned_copies
        WHERE id = ? AND collection_item_id = ?`).bind(copyId, collectionId)
        .first<{inventory_status: Status; inventory_revision: number}>();
    if (!copy) throw new HttpError(404, 'NOT_FOUND');
    if (copy.inventory_revision !== expectedRevision) {
        const concurrent = await replay();
        if (concurrent) return concurrent;
        throw new HttpError(409, 'COPY_STATE_CHANGED');
    }
    const from = copy.inventory_status;
    const targets: readonly Status[] = inventoryTargets[from];
    if (!targets.includes(to)) throw new HttpError(409, 'INVENTORY_TRANSITION_INVALID');
    if (inventoryRequiresNote(from, to) && !note) throw new HttpError(400, 'INVALID_COPY_INPUT');

    const revision = expectedRevision + 1;
    const now = Date.now();
    let box: ReturnType<typeof evaluatedBox> | null = null;
    let generation: string | null = null;
    let boxStatements: D1PreparedStatement[] = [];
    if (!held(from) && held(to)) {
        const snapshot = await readBoxWrite(db, collectionId, secret, copyId);
        generation = snapshot.generation;
        if (snapshot.input.archived || snapshot.input.copies[0]?.inventoryStatus !== from) {
            const concurrent = await replay();
            if (concurrent) return concurrent;
            throw new HttpError(409, 'COPY_STATE_CHANGED');
        }
        box = evaluatedBox({...snapshot.input, copies: snapshot.input.copies.map(row => ({...row, inventoryStatus: to}))});
        // The copy UPDATE advances the shared generation once before the box statements run.
        boxStatements = boxDecisionStatements(db, collectionId, box, snapshot.current.get(copyId), actor, now,
            'EXISTS (SELECT 1 FROM d1_quantity_collection_generation WHERE collection_id = ? AND CAST(generation AS TEXT) = ?)',
            [collectionId, String(BigInt(generation) + 1n)]);
    }

    // A failed scope, archive or generation guard must abort the batch, never skip an INSERT.
    const event = db.prepare(`INSERT INTO v2_copy_inventory_events
        (copy_id, collection_id, seq, from_status, to_status, occurred_on, recorded_at, counterparty, note,
         actor, request_key, request_hash, held_after, box_result)
        VALUES (?, ?, CASE WHEN EXISTS (
            SELECT 1 FROM v2_collection_items i
            LEFT JOIN v2_collection_management m ON m.collection_item_id = i.id
            WHERE i.id = ? AND i.record_scope = ? AND m.archived_at IS NULL
        ) AND (? IS NULL OR EXISTS (
            SELECT 1 FROM d1_quantity_collection_generation WHERE collection_id = ? AND CAST(generation AS TEXT) = ?
        )) THEN ? ELSE 0 END, ?, ?, ?, ?, ?, ?, ?, ?, ?,
        (SELECT COUNT(*) FROM v2_owned_copies WHERE collection_item_id = ? AND id <> ?
         AND inventory_status IN ('in_collection','loaned')) + ?, ?)
        RETURNING held_after`).bind(copyId, collectionId, collectionId, scope, generation, collectionId, generation,
        revision, from, to, occurredOn, now, counterparty, note, actor, requestKey, requestHash,
        collectionId, copyId, Number(held(to)), box === null ? null : JSON.stringify(box));
    const update = db.prepare(`UPDATE v2_owned_copies SET inventory_status = ?, inventory_revision = ?,
        updated_at = CURRENT_TIMESTAMP WHERE id = ? AND inventory_revision = ?`).bind(to, revision, copyId, expectedRevision);

    try {
        const [result] = await executeBoxBatch(db, [event, update, ...boxStatements]);
        return {copyId, status: to, revision, heldAfter: Number((result.results[0] as {held_after: unknown}).held_after), box, replayed: false};
    } catch (error) {
        const concurrent = await replay();
        if (concurrent) return concurrent;
        if (/INVENTORY_(TRANSITION_INVALID|EVENT_REQUIRED|EVENT_IMMUTABLE)|BOX_(TRANSITION_(TARGET|SEQUENCE)_INVALID|CURRENT_INVALID)|UNIQUE constraint failed/.test(String(error))) {
            throw new HttpError(409, 'COPY_STATE_CHANGED');
        }
        throw error;
    }
}
