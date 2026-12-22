import { eligibleCache, readSyncedBggGame } from './bgg-d1-catalog';
import { getGames } from './games';
import { HttpError } from './notbgg-admin-api';
import { componentPhotoKey } from './collection-cover';
import { safeImage } from './notbgg-public';

type SetRow = {
    id: number; parent_set_id: number | null; depth: number; name: string; notes: string | null;
    sort_order: number; revision: number; archived_at: string | null;
};
type Identity = { bgg_id: number | null; notbgg_seq: number | null };
/** SET-Q412: a member is required for the set's completion or an optional extra (0034, default required). */
export type MemberRole = 'required' | 'optional';
type MemberRow = Identity & {
    id: number; set_id: number; sort_order: number; archived_at: string | null; role: MemberRole;
};
type Status = 'owned' | 'preordered' | 'wishlist' | 'not_owned';
type MemberData = MemberRow & {
    cache_name: string | null; cache_type: string | null; cache_thumbnail: string | null; cache_image: string | null;
    notbgg_name: string | null; notbgg_type: string | null; notbgg_image: string | null;
    status: Status; collection_count: number; collection_id: number | null; collection_name: string | null; component_photo: string | null;
};
// Built once per isolate: the static catalog cannot change while the Worker runs.
let catalog: Map<number, ReturnType<typeof getGames>[number]> | undefined;
/** Free-plan CPU: a page shows one set, so per-set detail is computed on first use only. */
function once<T>(compute: () => T) {
    let result: { value: T } | undefined;
    return () => (result ??= { value: compute() }).value;
}
const componentPhotoUrl = (value: string | null) => {
    const key = componentPhotoKey(value);
    return key ? '/api/admin/collection/component-photos/' + key : null;
};
const identityKey = (member: Identity) => member.bgg_id !== null
    ? 'BGG:' + member.bgg_id : 'NotBGG:' + String(member.notbgg_seq).padStart(6, '0');

/** SET-S4 (0035): one row per option member; options without members never exist (the API requires 1+). */
type AlternativeRow = {
    alternative_id: number; set_id: number; name: string; alternative_order: number;
    option_id: number; label: string; option_order: number; member_id: number | null;
};
export type AlternativeOption = { id: number; label: string; memberIds: number[]; have: number; total: number };
/** `met` is the first satisfied option; `nearest` is the option a "missing" view should follow (SET-Q433). */
export type Alternative = { id: number; name: string; options: AlternativeOption[]; met: number | null; nearest: number };

/** One allocation reachable from one member; the same allocation may appear under several members. */
type CostRow = { member_id: number; allocation_id: number; currency_code: string; allocated_minor: number; allocation_method: string };
/** Amounts are minor units per currency; `estimated` is the weighted (proportional) share of `amount`. */
export type SetCost = { currency: string; amount: number; estimated: number };

function exactAmount(value: bigint) {
    const amount = Number(value);
    if (!Number.isSafeInteger(amount)) throw new Error('Collection set amount out of range');
    return amount;
}

// SET-Q402: sum each allocation once, however many members or sets reach it.
function sumCosts(rows: Iterable<CostRow>): SetCost[] {
    const unique = new Map<number, CostRow>();
    for (const row of rows) unique.set(row.allocation_id, row);
    const totals = new Map<string, { amount: bigint; estimated: bigint }>();
    for (const row of unique.values()) {
        if (!Number.isSafeInteger(row.allocated_minor)) throw new Error('Collection set amount out of range');
        const total = totals.get(row.currency_code) ?? { amount: 0n, estimated: 0n };
        total.amount += BigInt(row.allocated_minor);
        // SET-Q403: weighted allocations are proportional estimates, not amounts entered per item.
        if (row.allocation_method === 'weighted') total.estimated += BigInt(row.allocated_minor);
        totals.set(row.currency_code, total);
    }
    return [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([currency, total]) =>
        ({ currency, amount: exactAmount(total.amount), estimated: exactAmount(total.estimated) }));
}

// Members visible on the page; shared by the member and cost reads so both see the same rows.
const visibleMembers = `v2_collection_sets s JOIN v2_collection_set_members m ON m.set_id = s.id
    WHERE (s.archived_at IS NULL AND m.archived_at IS NULL)
        OR (?1 AND s.archived_at IS NOT NULL AND m.archived_with_set = 1)`;

export async function readCollectionSets(db: D1Database, { archived }: { archived: boolean }) {
    const [sets, members, costs, alternatives] = await db.batch([
        db.prepare(`SELECT * FROM v2_collection_sets
            WHERE ? OR archived_at IS NULL ORDER BY sort_order, id`).bind(+archived),
        db.prepare(`WITH visible AS (
            SELECT m.*, n.name AS notbgg_name, n.type AS notbgg_type,
                coalesce(n.thumbnail_url, n.image_url) AS notbgg_image,
                -- Only the four fields shown: parsing every member's full BGG cache in the Worker exceeded
                -- the free plan's CPU limit (Error 1102). eligibleCache already validates name and type.
                json_extract(b.cache_json, '$.name') AS cache_name, json_extract(b.cache_json, '$.gameType') AS cache_type,
                json_extract(b.cache_json, '$.thumbnail') AS cache_thumbnail, json_extract(b.cache_json, '$.image') AS cache_image,
                coalesce(g.id, n.game_id) AS game_id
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
        SELECT m.id, m.set_id, m.bgg_id, m.notbgg_seq, m.sort_order, m.archived_at, m.role,
            m.notbgg_name, m.notbgg_type, m.notbgg_image, m.cache_name, m.cache_type, m.cache_thumbnail, m.cache_image, m.collection_id, m.collection_count,
            i.display_name AS collection_name,
            -- SET-PHOTO-20261208-01: same pick as the collection list's componentPhotoSql (first
            -- definition's language-neutral photo of the linked collection), read in this query.
            (SELECT photo.thumb_key FROM v2_component_definitions d
                JOIN v2_component_photos photo ON photo.definition_id = d.id AND COALESCE(photo.language_code, '') = ''
                WHERE d.collection_item_id = m.collection_id AND d.voided_at IS NULL ORDER BY d.id LIMIT 1) AS component_photo,
            CASE WHEN i.acquisition_status IN ('owned','preordered','wishlist')
                THEN i.acquisition_status ELSE 'not_owned' END AS status
        FROM matched m LEFT JOIN v2_collection_items i ON i.id = m.collection_id
        ORDER BY m.sort_order, m.id`).bind(+archived),
        // SET-Q401: every production, managed, unarchived collection of the identity counts, whatever
        // its acquisition status (money spent on a sold copy was still spent). Order statuses must
        // stay aligned with readPurchases (admin-dashboard-summary.ts) and series-spending.ts.
        db.prepare(`WITH scoped AS (
            SELECT m.id AS member_id, coalesce(g.id, n.game_id) AS game_id
            FROM ${visibleMembers.replace('WHERE', `LEFT JOIN notbgg_games n ON n.seq = m.notbgg_seq
                LEFT JOIN v2_games g ON g.bgg_id = m.bgg_id WHERE`)}
        ), items AS (
            SELECT s.member_id, i.id AS item_id
            FROM scoped s JOIN v2_collection_items i INDEXED BY idx_v2_collection_game ON i.game_id = s.game_id
            JOIN v2_collection_management c ON c.collection_item_id = i.id AND c.archived_at IS NULL
            WHERE i.record_scope = 'production'
        ), reached AS (
            -- CROSS JOIN pins the join order: walk member -> collection -> copy -> allocation by index.
            -- Left to the planner, the copy branch scans every paid order's allocations per member.
            SELECT it.member_id, a.id AS allocation_id, a.purchase_order_id, a.allocated_minor, a.allocation_method
            FROM items it CROSS JOIN v2_purchase_allocations a ON a.collection_item_id = it.item_id
            UNION ALL
            SELECT it.member_id, a.id, a.purchase_order_id, a.allocated_minor, a.allocation_method
            FROM items it CROSS JOIN v2_owned_copies o ON o.collection_item_id = it.item_id
            CROSS JOIN v2_purchase_allocations a ON a.owned_copy_id = o.id
        )
        SELECT r.member_id, r.allocation_id, p.currency_code, r.allocated_minor, r.allocation_method
        FROM reached r CROSS JOIN v2_purchase_orders p ON p.id = r.purchase_order_id
        WHERE p.status IN ('paid','partially_received','completed')`).bind(+archived),
        // SET-S4: active alternatives of the sets read above, with options and option members, in one query.
        db.prepare(`SELECT a.id AS alternative_id, a.set_id, a.name, a.sort_order AS alternative_order,
                o.id AS option_id, o.label, o.sort_order AS option_order, om.member_id
            FROM v2_collection_sets s
            JOIN v2_collection_set_alternatives a ON a.set_id = s.id AND a.archived_at IS NULL
            JOIN v2_collection_set_alternative_options o ON o.alternative_id = a.id
            LEFT JOIN v2_collection_set_option_members om ON om.option_id = o.id
            WHERE ? OR s.archived_at IS NULL
            ORDER BY a.set_id, a.sort_order, a.id, o.sort_order, o.id, om.member_id`).bind(+archived),
    ]);
    if (!sets.success || !members.success || !costs.success || !alternatives.success) {
        throw new Error('Collection set read failed');
    }
    // Fail the whole read on an unusable amount, before any lazy total below is used while rendering.
    sumCosts(costs.results as CostRow[]);
    const costsByMember = Map.groupBy(costs.results as CostRow[], row => row.member_id);
    const games = catalog ??= new Map(getGames().filter(game => game.bgg).map(game => [game.bggId, game]));
    const known = (members.results as MemberData[]).map(member => ({ ...member, identity: identityKey(member) }));
    const decorate = (member: (typeof known)[number]) => {
        const { cache_name, cache_type, cache_thumbnail, cache_image, notbgg_name, notbgg_type, notbgg_image, component_photo, ...fields } = member;
        const game = member.bgg_id === null ? undefined : games.get(member.bgg_id);
        const { identity } = member;
        const catalogCover = member.bgg_id === null ? safeImage(notbgg_image) : game
            ? safeImage(game.bgg?.thumbnail || game.bgg?.image) : safeImage(cache_thumbnail) ?? safeImage(cache_image);
        const photoCover = catalogCover ? null : componentPhotoUrl(component_photo);
        return { ...fields, name: game?.name ?? cache_name ?? notbgg_name ?? identity,
            type: game?.bgg?.gameType ?? cache_type ?? notbgg_type ?? 'unknown', costs: sumCosts(costsByMember.get(member.id) ?? []),
            // SET-Q410 (R1-11): covers come only from the static catalog, the bgg_games cache or the
            // NotBGG record already read here; never from a BGG API call. Without one, the linked
            // collection's component photo is served by the protected admin photo route.
            // The page labels a component photo like the collection list does (SET-PHOTO-LABEL-20261208-01).
            cover: catalogCover ?? photoCover, cover_is_component_photo: photoCover !== null };
    };
    const rows = sets.results as SetRow[];
    const memberById = new Map(known.map(member => [member.id, member]));
    // SET-Q413/Q420 apply to options too: an option member counts only when owned now.
    const ownedMember = (id: number) => memberById.get(id)?.status === 'owned';
    const alternativesBySet = new Map<number, Alternative[]>();
    for (const [, group] of Map.groupBy(alternatives.results as AlternativeRow[], row => row.alternative_id)) {
        const options = [...Map.groupBy(group, row => row.option_id)].map(([id, optionRows]) => {
            const memberIds = optionRows.flatMap(row => row.member_id === null ? [] : [row.member_id]);
            const have = memberIds.filter(ownedMember).length;
            return { id, label: optionRows[0].label, memberIds, have, total: memberIds.length };
        });
        // SET-Q428: satisfied when every member of any one option is owned (an empty option never is).
        const met = options.find(option => option.total > 0 && option.have === option.total)?.id ?? null;
        // SET-Q433: otherwise follow the option with the highest owned share, then the fewest missing,
        // then the first in order; this keeps the "missing" filter stable and short.
        const nearest = met ?? options.reduce((best, option) => {
            const share = (o: AlternativeOption) => o.total ? o.have / o.total : 0;
            return share(option) > share(best) || (share(option) === share(best)
                && option.total - option.have < best.total - best.have) ? option : best;
        }).id;
        const { set_id, name } = group[0];
        alternativesBySet.set(set_id, [...alternativesBySet.get(set_id) ?? [], { id: group[0].alternative_id, name, options, met, nearest }]);
    }
    const counts = (items: typeof known, scopedAlternatives: Alternative[]) => {
        // SET-Q432: members used by an alternative count only through it, whatever their S3 role.
        const inAlternative = new Set(scopedAlternatives.flatMap(alternative => alternative.options
            .flatMap(option => option.memberIds.flatMap(id => memberById.get(id)?.identity ?? []))));
        // One pass: this runs for every set on each page load.
        const total = new Set<string>(), owned = new Set<string>(), preordered = new Set<string>(), wishlist = new Set<string>();
        // The API keeps an identity in one active set (SET-Q378), but the tables allow more: an identity
        // counts as required when any of its rows in scope is required, so it is never counted twice.
        const required = new Set<string>(), standalone = new Set<string>();
        for (const { identity, status, role } of items) {
            total.add(identity);
            if (status === 'owned') owned.add(identity);
            else if (status === 'preordered') preordered.add(identity);
            else if (status === 'wishlist') wishlist.add(identity);
            if (inAlternative.has(identity)) continue;
            standalone.add(identity);
            if (role === 'required') required.add(identity);
        }
        const optional = [...standalone].filter(identity => !required.has(identity));
        // SET-Q413/Q420: completion counts only members owned now; preordered, wishlist, sold and given
        // away are still missing. SET-Q414: optional members are counted apart and never affect completion.
        // SET-Q431: each alternative is one required unit, satisfied or not.
        const alternativesMet = scopedAlternatives.filter(alternative => alternative.met !== null).length;
        const requiredUnits = required.size + scopedAlternatives.length;
        const requiredOwned = [...required].filter(identity => owned.has(identity)).length + alternativesMet;
        return {
            total: total.size,
            owned: owned.size,
            preordered: preordered.size,
            wishlist: wishlist.size,
            required: requiredUnits, requiredOwned,
            optional: optional.length, optionalOwned: optional.filter(identity => owned.has(identity)).length,
            alternatives: scopedAlternatives.length, alternativesMet,
            // SET-Q415: a set without required units is never complete.
            complete: requiredUnits > 0 && requiredOwned === requiredUnits,
        };
    };
    const bySet = Map.groupBy(known, member => member.set_id);
    const byParent = Map.groupBy(rows, row => row.parent_set_id);
    const subtreeSets = (row: SetRow): SetRow[] => [row,
        ...(byParent.get(row.id) ?? []).filter(child => !!child.archived_at === !!row.archived_at).flatMap(subtreeSets)];
    const subtree = (row: SetRow): typeof known => subtreeSets(row).flatMap(set => bySet.get(set.id) ?? []);
    const spending = (items: typeof known) => ({
        costs: sumCosts(items.flatMap(member => costsByMember.get(member.id) ?? [])),
        // SET-Q404: only members already bought (owned or preordered) can be missing a cost.
        missing: new Set(items.filter(member => (member.status === 'owned' || member.status === 'preordered')
            && !costsByMember.has(member.id)).map(member => member.identity)).size,
    });
    return rows.map(row => {
        const direct = bySet.get(row.id) ?? [];
        const own = alternativesBySet.get(row.id) ?? [];
        const members = once(() => {
            const used = new Set(own.flatMap(alternative => alternative.options.flatMap(option => option.memberIds)));
            // SET-Q433: "missing required" = required members outside alternatives that are not owned, plus
            // the unowned members of the nearest option of each unsatisfied alternative.
            const missing = new Set([
                ...direct.filter(member => member.role === 'required' && !used.has(member.id) && member.status !== 'owned').map(member => member.id),
                ...own.filter(alternative => alternative.met === null).flatMap(alternative => alternative.options
                    .find(option => option.id === alternative.nearest)!.memberIds.filter(id => !ownedMember(id))),
            ]);
            return direct.map(member => ({ ...decorate(member), missing_required: missing.has(member.id) }));
        });
        const directCounts = once(() => counts(direct, own));
        const subtreeCounts = once(() => counts(subtree(row),
            subtreeSets(row).flatMap(set => alternativesBySet.get(set.id) ?? [])));
        const directSpending = once(() => spending(direct));
        const subtreeSpending = once(() => spending(subtree(row)));
        // Enumerable getters keep the API's JSON and object comparisons unchanged.
        return {
            ...row, get members() { return members(); },
            alternatives: own,
            get direct() { return directCounts(); },
            get subtree() { return subtreeCounts(); },
            get directSpending() { return directSpending(); }, get subtreeSpending() { return subtreeSpending(); },
        };
    });
}

export type CollectionSetPath = { id: number; name: string }[];

/**
 * Sets that hold the collection's game identity, each as a path from the top-level set down.
 * The tables allow one identity in several sets (SET-Q378 blocks it only in the API), so all are returned.
 */
export async function readCollectionSetPaths(db: D1Database, collectionId: number): Promise<CollectionSetPath[]> {
    const result = await db.prepare(`WITH item AS (
            SELECT g.bgg_id, n.seq FROM v2_collection_items i JOIN v2_games g ON g.id = i.game_id
            LEFT JOIN notbgg_games n ON n.game_id = g.id
            WHERE i.id = ? AND i.record_scope = 'production'
        ),
        -- Members have no identity-first index, so probe each unarchived set through the partial
        -- (set_id, identity) unique indexes: rows read follow the number of sets, not of members.
        held AS (
            SELECT s.id FROM item CROSS JOIN v2_collection_sets s CROSS JOIN v2_collection_set_members m
                INDEXED BY v2_collection_set_members_bgg
            WHERE s.archived_at IS NULL AND item.seq IS NULL AND m.set_id = s.id AND m.bgg_id = item.bgg_id
                AND m.archived_at IS NULL AND m.bgg_id IS NOT NULL
            UNION
            SELECT s.id FROM item CROSS JOIN v2_collection_sets s CROSS JOIN v2_collection_set_members m
                INDEXED BY v2_collection_set_members_notbgg
            WHERE s.archived_at IS NULL AND m.set_id = s.id AND m.notbgg_seq = item.seq
                AND m.archived_at IS NULL AND m.notbgg_seq IS NOT NULL
        )
        SELECT s.id, s.name, p.id AS parent_id, p.name AS parent_name, gp.id AS grand_id, gp.name AS grand_name
        FROM held JOIN v2_collection_sets s ON s.id = held.id
        LEFT JOIN v2_collection_sets p ON p.id = s.parent_set_id
        LEFT JOIN v2_collection_sets gp ON gp.id = p.parent_set_id
        -- Depth is at most 3, so two parent joins reach the top. Any archived ancestor hides the path.
        WHERE (s.parent_set_id IS NULL OR p.archived_at IS NULL) AND (p.parent_set_id IS NULL OR gp.archived_at IS NULL)`)
        .bind(collectionId).all<{ id: number; name: string; parent_id: number | null; parent_name: string | null;
            grand_id: number | null; grand_name: string | null }>();
    if (!result.success) throw new Error('Collection set path read failed');
    const paths = result.results.map(row => [
        ...(row.grand_id !== null ? [{ id: row.grand_id, name: row.grand_name! }] : []),
        ...(row.parent_id !== null ? [{ id: row.parent_id, name: row.parent_name! }] : []),
        { id: row.id, name: row.name },
    ]);
    const label = (path: CollectionSetPath) => path.map(step => step.name).join('\u0000');
    return paths.sort((a, b) => label(a).localeCompare(label(b)) || a.at(-1)!.id - b.at(-1)!.id);
}

/**
 * Page helper: the set line is navigation only, so a failed read must not take the collection page
 * down. Returns null (rendered as "unavailable") instead of hiding the line, and logs a redacted error.
 */
export async function loadCollectionSetPaths(db: D1Database, collectionId: number, scope: string) {
    if (scope !== 'production' || !Number.isSafeInteger(collectionId) || collectionId < 1) return [];
    try {
        return await readCollectionSetPaths(db, collectionId);
    } catch (error) {
        console.error('Collection set paths unavailable', error instanceof Error ? error.name : 'Unknown error');
        return null;
    }
}

type Result = { id: number; revision: number; targetId?: number; targetRevision?: number;
    memberId?: number; role?: MemberRole; alternative?: AlternativeChange; replayed?: boolean };
/** Recorded in the 'update' event (SET-Q434): the new id is not known before the batch runs, so a create has none. */
type AlternativeChange = { id: number | null; op: 'create' | 'update' | 'delete'; name?: string;
    options?: { label: string; memberIds: number[] }[] };
type Direction = 'up' | 'down';
type WriteAction = 'create' | 'update' | 'move' | 'reorder' | 'archive' | 'restore' |
    'member_add' | 'member_remove' | 'member_reorder' | 'member_move' | 'member_role' |
    'alternative_save' | 'alternative_delete';
const actionFields: Record<WriteAction, string[]> = {
    create: ['name', 'notes', 'parentSetId'], update: ['name', 'notes'], move: ['parentSetId'],
    reorder: ['direction'], archive: [], restore: [], member_add: ['bggId', 'notbggSeq'],
    member_remove: ['memberId'], member_reorder: ['memberId', 'direction'],
    member_move: ['memberId', 'targetId', 'targetRevision'], member_role: ['memberId', 'role'],
    alternative_save: ['alternativeId', 'name', 'options'], alternative_delete: ['alternativeId'],
};
/** Work-order SET-S4-20261210-01 §10.3 C.7 limits; the migration enforces the name and label lengths too. */
const ALTERNATIVE_OPTIONS = { min: 2, max: 6 }, OPTION_MEMBERS = { min: 1, max: 30 };
function alternativeOptions(value: unknown) {
    if (!Array.isArray(value) || value.length < ALTERNATIVE_OPTIONS.min || value.length > ALTERNATIVE_OPTIONS.max) {
        throw new HttpError(400, 'INVALID_ALTERNATIVE');
    }
    const options = value.map(option => {
        if (!option || typeof option !== 'object' || Array.isArray(option)
            || Object.keys(option).some(field => field !== 'label' && field !== 'memberIds')) throw new HttpError(400, 'INVALID_ALTERNATIVE');
        const { label, memberIds } = option as { label: unknown; memberIds: unknown };
        if (!Array.isArray(memberIds) || memberIds.length < OPTION_MEMBERS.min || memberIds.length > OPTION_MEMBERS.max) {
            throw new HttpError(400, 'INVALID_ALTERNATIVE');
        }
        const ids = memberIds.map(memberId => positive(memberId));
        if (new Set(ids).size !== ids.length) throw new HttpError(400, 'INVALID_ALTERNATIVE');
        return { label: inputText(label, 20, true)!, memberIds: ids };
    });
    // SET-Q437 labels are free text, but two options of one alternative cannot share one.
    if (new Set(options.map(option => option.label)).size !== options.length) throw new HttpError(400, 'INVALID_ALTERNATIVE');
    return options;
}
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
    // The event table's CHECK lists ten operations and the table cannot be rebuilt safely (immutable
    // triggers), so SET-Q416 B records a role change as 'update' with the member and role in result_json.
    const event = (setId: number, next: number, eventKey = requestKey, operation: string = action) => {
        // A failed conditional write aborts the entire batch, even if a later statement could succeed.
        append(`INSERT INTO v2_collection_set_events(set_id, revision, operation, actor, request_key, request_hash, result_json)
            VALUES (CASE WHEN changes() = 1 THEN ? END, ?, ?, ?, ?, ?, ?)`,
        setId, next, operation, actor, eventKey, requestHash, JSON.stringify(result));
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
    // A move archives the source row and inserts a new one, so the role must be carried over
    // (S3: the role moves with the member). New members are required (SET-Q417).
    const insertMember = (targetId: number, identity: Identity, sourceId: number | null = null, role: MemberRole = 'required') => {
        conflictQuery = setConflictQuery(targetId, identity, sourceId);
        append(`INSERT INTO v2_collection_set_members(set_id, bgg_id, notbgg_seq, sort_order, role)
            VALUES (CASE WHEN NOT EXISTS (${otherSet}) THEN ? END, ?, ?, ${nextMemberOrder}, ?)`,
        targetId, sourceId, identity.bgg_id, identity.notbgg_seq, targetId, identity.bgg_id, identity.notbgg_seq, targetId, role);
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
            if (action === 'alternative_save' || action === 'alternative_delete') {
                const alternativeId = action === 'alternative_save' && body.alternativeId == null ? null : positive(body.alternativeId);
                if (alternativeId !== null && !await prepared(`SELECT id FROM v2_collection_set_alternatives
                    WHERE id = ? AND set_id = ? AND archived_at IS NULL`, alternativeId, setId).first()) {
                    throw new HttpError(404, 'ALTERNATIVE_NOT_FOUND');
                }
                if (action === 'alternative_delete') {
                    result.alternative = { id: alternativeId, op: 'delete' };
                    bump(setId, revision);
                    event(setId, revision + 1, requestKey, 'update');
                    append('UPDATE v2_collection_set_alternatives SET archived_at = CURRENT_TIMESTAMP WHERE id = ?', alternativeId);
                } else {
                    const name = inputText(body.name, 40, true)!, options = alternativeOptions(body.options);
                    // SET-Q429: only active direct members of this set; the insert trigger repeats it in the batch.
                    const active = new Set((await prepared(`SELECT id FROM v2_collection_set_members
                        WHERE set_id = ? AND archived_at IS NULL`, setId).all<{ id: number }>()).results.map(member => member.id));
                    if (options.some(option => option.memberIds.some(memberId => !active.has(memberId)))) {
                        throw new HttpError(409, 'SET_MEMBER_INVALID');
                    }
                    result.alternative = { id: alternativeId, op: alternativeId === null ? 'create' : 'update', name, options };
                    bump(setId, revision);
                    event(setId, revision + 1, requestKey, 'update');
                    // Both tables use AUTOINCREMENT and a batch runs alone, so max(id) is the row just inserted.
                    const alternativeRef = alternativeId === null ? '(SELECT max(id) FROM v2_collection_set_alternatives)' : '?';
                    const alternativeValue = alternativeId === null ? [] : [alternativeId];
                    if (alternativeId === null) {
                        append(`INSERT INTO v2_collection_set_alternatives(set_id, name, sort_order) VALUES (?, ?,
                            (SELECT coalesce(max(sort_order), 0) + 1 FROM v2_collection_set_alternatives WHERE set_id = ?))`, setId, name, setId);
                    } else {
                        // Options are settings: editing replaces them, and the event keeps the new content.
                        append('UPDATE v2_collection_set_alternatives SET name = ? WHERE id = ?', name, alternativeId);
                        append(`DELETE FROM v2_collection_set_option_members WHERE option_id IN (
                            SELECT id FROM v2_collection_set_alternative_options WHERE alternative_id = ?)`, alternativeId);
                        append('DELETE FROM v2_collection_set_alternative_options WHERE alternative_id = ?', alternativeId);
                    }
                    options.forEach((option, index) => {
                        append(`INSERT INTO v2_collection_set_alternative_options(alternative_id, label, sort_order)
                            VALUES (${alternativeRef}, ?, ?)`, ...alternativeValue, option.label, index);
                        for (const memberId of option.memberIds) {
                            append(`INSERT INTO v2_collection_set_option_members(option_id, member_id)
                                VALUES ((SELECT max(id) FROM v2_collection_set_alternative_options), ?)`, memberId);
                        }
                    });
                }
            } else if (action === 'update') {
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
                const role = action === 'member_role' ? body.role : undefined;
                if (action === 'member_role' && role !== 'required' && role !== 'optional') throw new HttpError(400, 'INVALID_ROLE');
                if (action !== 'member_add') {
                    member = await prepared(`SELECT * FROM v2_collection_set_members WHERE id = ? AND set_id = ?
                        AND archived_at IS NULL`, positive(body.memberId), setId).first<MemberRow>();
                    if (!member) throw new HttpError(404, 'SET_MEMBER_NOT_FOUND');
                }
                // SET-Q436: a member used by an active alternative must leave it first; 0035's trigger repeats this.
                if ((action === 'member_remove' || action === 'member_move') && await prepared(`SELECT 1
                    FROM v2_collection_set_option_members om
                    JOIN v2_collection_set_alternative_options o ON o.id = om.option_id
                    JOIN v2_collection_set_alternatives a ON a.id = o.alternative_id
                    WHERE om.member_id = ? AND a.archived_at IS NULL LIMIT 1`, member!.id).first()) {
                    throw new HttpError(409, 'SET_MEMBER_IN_ALTERNATIVE');
                }
                if (action === 'member_role') {
                    // Like SET_ORDER_BOUNDARY: a no-op change is refused rather than recorded as an empty event.
                    if (member!.role === role) throw new HttpError(409, 'SET_MEMBER_ROLE_UNCHANGED');
                    result.memberId = member!.id;
                    result.role = role as MemberRole;
                    bump(setId, revision);
                    event(setId, revision + 1, requestKey, 'update');
                    append('UPDATE v2_collection_set_members SET role = ? WHERE id = ?', role as MemberRole, member!.id);
                } else if (action === 'member_move') {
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
                    insertMember(target.id, member!, setId, member!.role);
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
        const code = message.match(/\b(SET_CYCLE|SET_DEPTH|SET_PARENT_ARCHIVED|SET_HAS_CHILDREN|SET_ARCHIVED|SET_MEMBER_INVALID|SET_MEMBER_ELSEWHERE|SET_MEMBER_IN_ALTERNATIVE|ALTERNATIVE_IMMUTABLE|REVISION_CONFLICT)\b/)?.[1];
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
