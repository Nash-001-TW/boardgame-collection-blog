import { eligibleCache, gameFromCache, readSyncedBggGame } from './bgg-d1-catalog';
import { getGames } from './games';
import { HttpError } from './notbgg-admin-api';

type SetRow = {
    id: number; parent_set_id: number | null; depth: number; name: string; notes: string | null;
    sort_order: number; revision: number; archived_at: string | null;
};
type Identity = { bgg_id: number | null; notbgg_seq: number | null };
type MemberRow = Identity & {
    id: number; set_id: number; sort_order: number; archived_at: string | null;
};
type Status = 'owned' | 'preordered' | 'wishlist' | 'not_owned';
type MemberData = MemberRow & {
    cache_json: string | null; notbgg_name: string | null; notbgg_type: string | null;
    status: Status; collection_count: number; collection_id: number | null;
};
const identityKey = (member: Identity) => member.bgg_id !== null
    ? 'BGG:' + member.bgg_id : 'NotBGG:' + String(member.notbgg_seq).padStart(6, '0');

export async function readCollectionSets(db: D1Database, { archived }: { archived: boolean }) {
    const [sets, members] = await db.batch([
        db.prepare(`SELECT * FROM v2_collection_sets
            WHERE ? OR archived_at IS NULL ORDER BY sort_order, id`).bind(+archived),
        db.prepare(`WITH visible AS (
            SELECT m.*, n.name AS notbgg_name, n.type AS notbgg_type,
                b.cache_json, coalesce(g.id, n.game_id) AS game_id
            FROM v2_collection_sets s JOIN v2_collection_set_members m ON m.set_id = s.id
            LEFT JOIN notbgg_games n ON n.seq = m.notbgg_seq
            LEFT JOIN bgg_games b ON b.bgg_id = m.bgg_id AND ${eligibleCache.replace(/\bbgg_id\b/g, 'b.bgg_id')}
            LEFT JOIN v2_games g ON g.bgg_id = m.bgg_id
            WHERE (s.archived_at IS NULL AND m.archived_at IS NULL)
                OR (? AND s.archived_at IS NOT NULL AND m.archived_with_set = 1)
        ), matched AS MATERIALIZED (
            SELECT v.*, (SELECT i.id FROM v2_collection_items i INDEXED BY idx_v2_collection_game
                JOIN v2_collection_management c ON c.collection_item_id = i.id AND c.archived_at IS NULL
                WHERE i.game_id = v.game_id AND i.record_scope = 'production'
                ORDER BY CASE i.acquisition_status
                    WHEN 'owned' THEN 1 WHEN 'preordered' THEN 2 WHEN 'wishlist' THEN 3 ELSE 4 END, i.id
                LIMIT 1) AS collection_id,
                (SELECT count(*) FROM v2_collection_items i INDEXED BY idx_v2_collection_game
                    JOIN v2_collection_management c ON c.collection_item_id = i.id AND c.archived_at IS NULL
                    WHERE i.game_id = v.game_id AND i.record_scope = 'production') AS collection_count
            FROM visible v
        )
        SELECT m.id, m.set_id, m.bgg_id, m.notbgg_seq, m.sort_order, m.archived_at,
            m.notbgg_name, m.notbgg_type, m.cache_json, m.collection_id, m.collection_count,
            CASE WHEN i.acquisition_status IN ('owned','preordered','wishlist')
                THEN i.acquisition_status ELSE 'not_owned' END AS status
        FROM matched m LEFT JOIN v2_collection_items i ON i.id = m.collection_id
        ORDER BY m.sort_order, m.id`).bind(+archived),
    ]);
    if (!sets.success || !members.success) throw new Error('Collection set read failed');
    const catalog = new Map(getGames().filter(game => game.bgg).map(game => [game.bggId, game]));
    const decorated = (members.results as MemberData[]).map(member => {
        const { cache_json, notbgg_name, notbgg_type, ...fields } = member;
        const game = member.bgg_id === null ? null : catalog.get(member.bgg_id) ??
            (cache_json ? gameFromCache({ bgg_id: member.bgg_id, cache_json }) : null);
        const identity = identityKey(member);
        return { ...fields, identity, name: game?.name ?? notbgg_name ?? identity,
            type: game?.bgg?.gameType ?? notbgg_type ?? 'unknown' };
    });
    const rows = sets.results as SetRow[];
    const counts = (items: typeof decorated) => ({
        total: new Set(items.map(member => member.identity)).size,
        owned: new Set(items.filter(member => member.status === 'owned').map(member => member.identity)).size,
        preordered: new Set(items.filter(member => member.status === 'preordered').map(member => member.identity)).size,
        wishlist: new Set(items.filter(member => member.status === 'wishlist').map(member => member.identity)).size,
    });
    const bySet = Map.groupBy(decorated, member => member.set_id);
    const byParent = Map.groupBy(rows, row => row.parent_set_id);
    const subtree = (row: SetRow): typeof decorated => [
        ...(bySet.get(row.id) ?? []),
        ...(byParent.get(row.id) ?? []).filter(child => !!child.archived_at === !!row.archived_at).flatMap(subtree),
    ];
    return rows.map(row => ({
        ...row, members: bySet.get(row.id) ?? [],
        direct: counts(bySet.get(row.id) ?? []), subtree: counts(subtree(row)),
    }));
}

type Result = { id: number; revision: number; targetId?: number; targetRevision?: number; replayed?: boolean };
type Direction = 'up' | 'down';
type WriteAction = 'create' | 'update' | 'move' | 'reorder' | 'archive' | 'restore' |
    'member_add' | 'member_remove' | 'member_reorder' | 'member_move';
const actionFields: Record<WriteAction, string[]> = {
    create: ['name', 'notes', 'parentSetId'], update: ['name', 'notes'], move: ['parentSetId'],
    reorder: ['direction'], archive: [], restore: [], member_add: ['bggId', 'notbggSeq'],
    member_remove: ['memberId'], member_reorder: ['memberId', 'direction'],
    member_move: ['memberId', 'targetId', 'targetRevision'],
};
export class SetMemberElsewhere extends HttpError {
    constructor(public set: { id: number; name: string }) { super(409, 'SET_MEMBER_ELSEWHERE'); }
}
function positive(value: unknown, code = 'INVALID_ID'): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new HttpError(400, code);
    return value;
}
function inputText(value: unknown, limit: number, required: boolean): string | null {
    if (!required && (value === undefined || value === null)) return null;
    if (typeof value !== 'string') throw new HttpError(400, 'INVALID_TEXT');
    const trimmed = value.trim();
    if ((required && !trimmed) || [...trimmed].length > limit || trimmed.includes('\0')) throw new HttpError(400, 'INVALID_TEXT');
    return trimmed || null;
}
async function digest(value: unknown) {
    const buffer = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)));
    return Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function writeCollectionSet(db: D1Database, id: number | null, actor: string,
    key: string | null, body: Record<string, unknown>): Promise<Result> {
    const action = body.action as WriteAction;
    if (typeof action !== 'string' || !Object.hasOwn(actionFields, action) || (action === 'create') !== (id === null)) {
        throw new HttpError(400, 'INVALID_ACTION');
    }
    if (Object.keys(body).some(field => !['action', 'revision', ...actionFields[action]].includes(field))) {
        throw new HttpError(400, 'UNKNOWN_FIELD');
    }
    if (!key || !/^[A-Za-z0-9._:-]{1,128}$/.test(key)) throw new HttpError(400, 'INVALID_IDEMPOTENCY_KEY');
    const revision = action === 'create' && body.revision === 0 ? 0 : positive(body.revision, 'INVALID_REVISION');
    if (action === 'create' && revision !== 0) throw new HttpError(400, 'INVALID_REVISION');
    const requestKey = await digest([actor, key]);
    const requestHash = await digest([id, action, revision, ...actionFields[action].map(field => body[field])]);
    const prepared = (sql: string, ...values: (string | number | null)[]) => db.prepare(sql).bind(...values);
    const readEvent = async (): Promise<Result | null> => {
        const event = await prepared(`SELECT request_hash, result_json FROM v2_collection_set_events
            WHERE request_key = ?`, requestKey).first<{ request_hash: string; result_json: string }>();
        if (!event) return null;
        if (event.request_hash !== requestHash) throw new HttpError(409, 'IDEMPOTENCY_CONFLICT');
        return { ...JSON.parse(event.result_json) as Result, replayed: true };
    };
    const replay = await readEvent();
    if (replay) return replay;

    const readSet = async (setId: number, expected?: number) => {
        const row = await prepared('SELECT * FROM v2_collection_sets WHERE id = ?', setId).first<SetRow>();
        if (!row) throw new HttpError(404, 'SET_NOT_FOUND');
        if (expected !== undefined && row.revision !== expected) throw new HttpError(409, 'REVISION_CONFLICT');
        return row;
    };
    const nextSetOrder = '(SELECT coalesce(max(sort_order), 0) + 1 FROM v2_collection_sets WHERE parent_set_id IS ?)';
    const nextMemberOrder = '(SELECT coalesce(max(sort_order), 0) + 1 FROM v2_collection_set_members WHERE set_id = ?)';
    const statements: D1PreparedStatement[] = [];
    const append = (sql: string, ...values: (string | number | null)[]) => statements.push(prepared(sql, ...values));
    const result: Result = { id: id ?? 0, revision: revision + 1 };
    const event = (setId: number, next: number, eventKey = requestKey) => {
        // A failed conditional write aborts the entire batch, even if a later statement could succeed.
        append(`INSERT INTO v2_collection_set_events(set_id, revision, operation, actor, request_key, request_hash, result_json)
            VALUES (CASE WHEN changes() = 1 THEN ? END, ?, ?, ?, ?, ?, ?)`,
        setId, next, action, actor, eventKey, requestHash, JSON.stringify(result));
    };
    const bump = (setId: number, expected: number, assignments = '', values: (string | number | null)[] = [],
        guard = '', guardValues: (string | number | null)[] = []) => {
        append(`UPDATE v2_collection_sets SET revision = revision + 1, updated_at = CURRENT_TIMESTAMP ${assignments}
            WHERE id = ? AND revision = ? ${guard}`, ...values, setId, expected, ...guardValues);
    };

    const otherSet = `SELECT s.id, s.name FROM v2_collection_set_members m
        JOIN v2_collection_sets s ON s.id = m.set_id
        WHERE m.set_id <> ? AND m.set_id IS NOT ? AND s.archived_at IS NULL AND m.archived_at IS NULL
            AND (m.bgg_id = ? OR m.notbgg_seq = ?) ORDER BY s.id LIMIT 1`;
    let conflictQuery: D1PreparedStatement | undefined;
    const setConflictQuery = (targetId: number, identity: Identity, sourceId: number | null) =>
        prepared(otherSet, targetId, sourceId, identity.bgg_id, identity.notbgg_seq);
    const insertMember = (targetId: number, identity: Identity, sourceId: number | null = null) => {
        conflictQuery = setConflictQuery(targetId, identity, sourceId);
        append(`INSERT INTO v2_collection_set_members(set_id, bgg_id, notbgg_seq, sort_order)
            VALUES (CASE WHEN NOT EXISTS (${otherSet}) THEN ? END, ?, ?, ${nextMemberOrder})`,
        targetId, sourceId, identity.bgg_id, identity.notbgg_seq, targetId, identity.bgg_id, identity.notbgg_seq, targetId);
    };
    const validateIdentity = async (identity: Identity) => {
        if (identity.bgg_id !== null && !getGames().some(game => game.bggId === identity.bgg_id && game.bgg)
            && !await readSyncedBggGame(db, identity.bgg_id)) throw new HttpError(409, 'SET_MEMBER_INVALID');
        if (identity.notbgg_seq !== null && !await prepared(
            'SELECT seq FROM notbgg_games WHERE seq = ? AND archived_at IS NULL', identity.notbgg_seq,
        ).first()) throw new HttpError(409, 'SET_MEMBER_INVALID');
        // The insert trigger repeats the NotBGG check in the write snapshot.
    };
    const direction = (): Direction => {
        if (body.direction !== 'up' && body.direction !== 'down') throw new HttpError(400, 'INVALID_DIRECTION');
        return body.direction;
    };

    try {
        if (action === 'create') {
            const parent = body.parentSetId == null ? null : positive(body.parentSetId);
            append(`INSERT INTO v2_collection_sets(parent_set_id, depth, name, notes, sort_order)
                VALUES (?, CASE WHEN ? IS NULL THEN 1 ELSE coalesce(
                    (SELECT depth + 1 FROM v2_collection_sets WHERE id = ?), 0) END, ?, ?, ${nextSetOrder})`,
            parent, parent, parent, inputText(body.name, 80, true), inputText(body.notes, 2000, false), parent);
            append(`INSERT INTO v2_collection_set_events(set_id, revision, operation, actor, request_key, request_hash, result_json)
                VALUES (last_insert_rowid(), 1, 'create', ?, ?, ?, json_object('id', last_insert_rowid(), 'revision', 1))`,
            actor, requestKey, requestHash);
        } else {
            const row = await readSet(id!, revision);
            const setId = row.id;
            if (row.archived_at ? action !== 'restore' : action === 'restore') throw new HttpError(409, 'SET_ARCHIVED');
            if (action === 'update') {
                bump(setId, revision, ', name = ?, notes = ?', [
                    inputText(body.name, 80, true), inputText(body.notes, 2000, false),
                ]);
                event(setId, revision + 1);
            } else if (action === 'move') {
                if (!Object.hasOwn(body, 'parentSetId')) throw new HttpError(400, 'INVALID_ID');
                const parent = body.parentSetId === null ? null : positive(body.parentSetId);
                bump(setId, revision, `, parent_set_id = ?, depth = CASE WHEN ? IS NULL THEN 1 ELSE coalesce(
                    (SELECT depth + 1 FROM v2_collection_sets WHERE id = ?), 0) END,
                    sort_order = ${nextSetOrder}`, [parent, parent, parent, parent]);
                event(setId, revision + 1);
                // Parent depths must be written first so each trigger sees the new parent depth.
                append(`UPDATE v2_collection_sets SET depth = (SELECT depth + 1 FROM v2_collection_sets WHERE id = ?)
                    WHERE parent_set_id = ?`, setId, setId);
                append(`UPDATE v2_collection_sets AS child SET depth = (
                    SELECT depth + 1 FROM v2_collection_sets WHERE id = child.parent_set_id)
                    WHERE parent_set_id IN (SELECT id FROM v2_collection_sets WHERE parent_set_id = ?)`, setId);
            } else if (action === 'reorder') {
                const up = direction() === 'up';
                const cmp = up ? '<' : '>', order = up ? 'DESC' : 'ASC';
                const sibling = await prepared(`SELECT * FROM v2_collection_sets WHERE parent_set_id IS ?
                    AND archived_at IS NULL AND (sort_order, id) ${cmp} (?, ?)
                    ORDER BY sort_order ${order}, id ${order} LIMIT 1`,
                row.parent_set_id, row.sort_order, setId).first<SetRow>();
                if (!sibling) throw new HttpError(409, 'SET_ORDER_BOUNDARY');
                bump(setId, revision, ', sort_order = ?', [sibling.sort_order]);
                event(setId, revision + 1);
                bump(sibling.id, sibling.revision, ', sort_order = ?', [row.sort_order]);
                event(sibling.id, sibling.revision + 1, requestKey + ':sibling');
            } else if (action === 'archive') {
                bump(setId, revision, ', archived_at = CURRENT_TIMESTAMP');
                event(setId, revision + 1);
            } else if (action === 'restore') {
                const conflict = `SELECT s.id, s.name FROM v2_collection_set_members old
                    JOIN v2_collection_set_members active ON (active.bgg_id = old.bgg_id OR active.notbgg_seq = old.notbgg_seq)
                    JOIN v2_collection_sets s ON s.id = active.set_id
                    WHERE old.set_id = ? AND old.archived_with_set = 1 AND active.set_id <> old.set_id
                    AND active.archived_at IS NULL AND s.archived_at IS NULL ORDER BY s.id LIMIT 1`;
                conflictQuery = prepared(conflict, setId);
                bump(setId, revision, ', archived_at = NULL', [], `AND NOT EXISTS (${conflict})`, [setId]);
                event(setId, revision + 1);
            } else {
                let member: MemberRow | null = null;
                if (action !== 'member_add') {
                    member = await prepared(`SELECT * FROM v2_collection_set_members WHERE id = ? AND set_id = ?
                        AND archived_at IS NULL`, positive(body.memberId), setId).first<MemberRow>();
                    if (!member) throw new HttpError(404, 'SET_MEMBER_NOT_FOUND');
                }
                if (action === 'member_move') {
                    const target = await readSet(positive(body.targetId), positive(body.targetRevision, 'INVALID_REVISION'));
                    if (target.id === setId) throw new HttpError(400, 'INVALID_TARGET');
                    if (target.archived_at) throw new HttpError(409, 'SET_ARCHIVED');
                    await validateIdentity(member!);
                    result.targetId = target.id;
                    result.targetRevision = target.revision + 1;
                    bump(setId, revision);
                    event(setId, revision + 1);
                    bump(target.id, target.revision);
                    event(target.id, target.revision + 1, requestKey + ':target');
                    append('UPDATE v2_collection_set_members SET archived_at = CURRENT_TIMESTAMP WHERE id = ?', member!.id);
                    insertMember(target.id, member!, setId);
                } else {
                    bump(setId, revision);
                    event(setId, revision + 1);
                    if (action === 'member_add') {
                        if ((body.bggId == null) === (body.notbggSeq == null)) throw new HttpError(400, 'INVALID_IDENTITY');
                        const identity = {
                            bgg_id: body.bggId == null ? null : positive(body.bggId),
                            notbgg_seq: body.notbggSeq == null ? null : positive(body.notbggSeq),
                        };
                        await validateIdentity(identity);
                        insertMember(setId, identity);
                    } else if (action === 'member_remove') {
                        append('UPDATE v2_collection_set_members SET archived_at = CURRENT_TIMESTAMP WHERE id = ?', member!.id);
                    } else {
                        const up = direction() === 'up';
                        const cmp = up ? '<' : '>', order = up ? 'DESC' : 'ASC';
                        const sibling = await prepared(`SELECT * FROM v2_collection_set_members WHERE set_id = ?
                            AND archived_at IS NULL AND (sort_order, id) ${cmp} (?, ?)
                            ORDER BY sort_order ${order}, id ${order} LIMIT 1`,
                        setId, member!.sort_order, member!.id).first<MemberRow>();
                        if (!sibling) throw new HttpError(409, 'SET_ORDER_BOUNDARY');
                        append('UPDATE v2_collection_set_members SET sort_order = ? WHERE id = ?', sibling.sort_order, member!.id);
                        append('UPDATE v2_collection_set_members SET sort_order = ? WHERE id = ?', member!.sort_order, sibling.id);
                    }
                }
            }
        }
        const writes = await db.batch(statements);
        if (writes.some(write => !write.success)) throw new Error('Collection set write failed');
    } catch (error) {
        // A concurrent identical request may have committed while we were building the batch.
        const committed = await readEvent();
        if (committed) return committed;
        const message = error instanceof Error ? error.message : '';
        if (conflictQuery && (message.includes('SET_MEMBER_ELSEWHERE') || (action === 'restore' && message.includes('REVISION_CONFLICT')))) {
            const elsewhere = await conflictQuery.first<{ id: number; name: string }>();
            if (elsewhere) throw new SetMemberElsewhere(elsewhere);
        }
        const code = message.match(/\b(SET_CYCLE|SET_DEPTH|SET_PARENT_ARCHIVED|SET_HAS_CHILDREN|SET_ARCHIVED|SET_MEMBER_INVALID|SET_MEMBER_ELSEWHERE|REVISION_CONFLICT)\b/)?.[1];
        if (error instanceof HttpError) throw error;
        if (code) throw new HttpError(409, code);
        if (/UNIQUE constraint failed: v2_collection_set_members\./.test(message)) throw new HttpError(409, 'SET_MEMBER_DUPLICATE');
        throw error;
    }
    if (action === 'create') {
        const committed = await readEvent();
        if (!committed) throw new Error('Collection set event missing');
        return { id: committed.id, revision: committed.revision };
    }
    return result;
}
