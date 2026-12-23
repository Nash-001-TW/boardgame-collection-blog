import { readSleeveShortage } from './sleeve-shortage';
import { itemUnallocatedSql } from './purchase-allocation-state';

export const adminOwnedSql = "CASE WHEN json_valid(notes) = 1 THEN CASE WHEN json_type(notes, '$.owned') IS NOT NULL THEN CAST(json_extract(notes, '$.owned') AS INTEGER) ELSE acquisition_status = 'owned' END ELSE acquisition_status = 'owned' END";

type Collection = { total: number; owned: number; wishlist: number; preorder: number };
type Sources = { bgg: number; notbgg: number };
type CostOrder = { order_id: number; currency: string; unallocated: number; item_unallocated: number };
type OrderAllocations = {
    order_id: number; currency: string; active: number | null; archived: number | null;
    all_weighted: number; invalid_target: number | null; unmapped_copy: number;
};
type StatusCount = { status: string; amount: number };
const sectionTimeoutMs = 8000;

async function readSection<T>(name: string, db: D1Database | undefined, read: (db: D1Database) => Promise<T>) {
    if (!db) return null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        // D1 does not accept an abort signal. Bound how long one read can delay rendering.
        const deadline = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new DOMException('Dashboard read timed out', 'TimeoutError')), sectionTimeoutMs);
        });
        return await Promise.race([read(db), deadline]);
    } catch (error) {
        console.error('Admin dashboard section unavailable', name, error instanceof Error ? error.name : 'Unknown error');
        return null;
    } finally {
        clearTimeout(timer);
    }
}

async function counts<T extends Record<string, number>>(db: D1Database, sql: string) {
    const row = await db.prepare(sql).first<T>();
    if (!row || Object.values(row).some(value => !Number.isSafeInteger(value) || value < 0)) {
        throw new Error('Invalid dashboard counts');
    }
    return row;
}

const costStatuses = "('paid','partially_received','completed')";

async function readPurchases(db: D1Database) {
    // D1 bills every row a statement touches, so each cost order and allocation is read once per
    // transaction. The totals and exception lists below are different views of the same two row sets.
    const statements = [
        // PUI-Q454: "unallocated" counts only the item value; shipping, tax and fees may stay on the order.
        // Over-allocation and review checks still compare against the whole net (unallocated_minor).
        db.prepare(`
            SELECT o.id AS order_id, o.currency_code AS currency, r.unallocated_minor AS unallocated,
                   ${itemUnallocatedSql('o', 'r')} AS item_unallocated
            FROM v2_purchase_orders o JOIN v2_purchase_order_reconciliation r ON r.purchase_order_id = o.id
            WHERE o.status IN ${costStatuses}
            ORDER BY o.id`),
        // active and archived stay NULL without a matching row: an allocation of 0 is still listed.
        db.prepare(`
            SELECT a.purchase_order_id AS order_id, o.currency_code AS currency,
                   SUM(CASE WHEN c.record_scope = 'production' AND m.archived_at IS NULL THEN a.allocated_minor END) AS active,
                   SUM(CASE WHEN c.record_scope = 'production' AND m.archived_at IS NOT NULL THEN a.allocated_minor END) AS archived,
                   MIN(a.allocation_method = 'weighted') AS all_weighted,
                   MAX((a.collection_item_id IS NOT NULL AND c.id IS NULL)
                   OR (a.purchase_order_line_id IS NOT NULL AND (
                       l.id IS NULL OR l.purchase_order_id <> a.purchase_order_id
                       OR (l.collection_item_id IS NOT NULL AND c.id IS NOT NULL AND l.collection_item_id <> c.id)
                   ))) AS invalid_target,
                   MAX(a.owned_copy_id IS NOT NULL AND c.id IS NULL) AS unmapped_copy
            FROM v2_purchase_allocations a
            JOIN v2_purchase_orders o ON o.id = a.purchase_order_id AND o.status IN ${costStatuses}
            LEFT JOIN v2_owned_copies copy ON copy.id = a.owned_copy_id
            LEFT JOIN v2_collection_items c ON c.id = COALESCE(a.collection_item_id, copy.collection_item_id)
            LEFT JOIN v2_collection_management m ON m.collection_item_id = c.id
            LEFT JOIN v2_purchase_order_lines l ON l.id = a.purchase_order_line_id
            GROUP BY a.purchase_order_id`),
        db.prepare(`
            SELECT status, COUNT(*) AS amount FROM v2_purchase_orders
            WHERE status IN ('open','cancelled') GROUP BY status`),
    ];
    const results = await db.batch(statements);
    if (results.length !== statements.length || results.some(result => !result.success)) {
        throw new Error('Invalid purchase totals');
    }
    const [orders, allocations, statuses] = results.map(result => result.results) as
        [CostOrder[], OrderAllocations[], StatusCount[]];
    const integer = (value: number) => {
        if (!Number.isSafeInteger(value)) throw new Error('Invalid purchase totals');
        return value;
    };
    const byCurrency = (rows: { currency: string; amount: number | null }[]) => {
        const totals = new Map<string, { currency: string; amount: number; count: number }>();
        for (const { currency, amount } of rows) {
            if (amount === null) continue;
            const total = totals.get(currency) ?? { currency, amount: 0, count: 0 };
            total.amount = integer(total.amount + integer(amount));
            total.count++;
            totals.set(currency, total);
        }
        return [...totals.values()].sort((a, b) => a.currency < b.currency ? -1 : 1);
    };
    const money = (rows: { currency: string; amount: number | null }[]) =>
        byCurrency(rows).map(({ currency, amount }) => ({ currency, amount }));
    const checks = new Map(allocations.map(row => [integer(row.order_id), row]));
    const inconsistent: number[] = [];
    const review: number[] = [];
    for (const { order_id, unallocated } of orders) {
        const check = checks.get(integer(order_id));
        if (integer(unallocated) < 0 || check?.invalid_target === 1) inconsistent.push(order_id);
        if (check && ((unallocated > 0 && check.all_weighted === 1) || check.unmapped_copy === 1)) review.push(order_id);
    }
    const statusCount = (status: string) => integer(statuses.find(row => row.status === status)?.amount ?? 0);
    return {
        active: money(allocations.map(row => ({ currency: row.currency, amount: row.active }))),
        archived: money(allocations.map(row => ({ currency: row.currency, amount: row.archived }))),
        unallocated: money(orders.filter(row => integer(row.item_unallocated) > 0)
            .map(row => ({ currency: row.currency, amount: row.item_unallocated }))),
        excess: byCurrency(orders.filter(row => row.unallocated < 0)
            .map(row => ({ currency: row.currency, amount: -row.unallocated }))),
        inconsistent,
        review,
        open: statusCount('open'),
        cancelled: statusCount('cancelled'),
    };
}

export async function readAdminDashboardSummary(db: D1Database | undefined) {
    const [collection, sleeves, sources, sync, purchases] = await Promise.all([
        readSection('collection', db, db => counts<Collection>(db, `
            WITH imported AS (
                SELECT wishlist, acquisition_status,
                       ${adminOwnedSql} AS owned
                FROM v2_collection_items WHERE record_scope = 'production'
            )
            SELECT COUNT(*) AS total, COUNT(CASE WHEN owned = 1 THEN 1 END) AS owned,
                   COUNT(CASE WHEN wishlist = 1 THEN 1 END) AS wishlist,
                   COUNT(CASE WHEN acquisition_status = 'preordered' THEN 1 END) AS preorder
            FROM imported`)),
        readSection('sleeves', db, async db => {
            const shortage = await readSleeveShortage(db);
            return { sizes: shortage.rows.length, requirements: shortage.requirementCount,
                shortage: shortage.totals.shortage, incomplete: shortage.totals.incomplete };
        }),
        // RB-Q455: whole-site component totals were the single largest home read and are not a to-do; removed.
        readSection('sources', db, db => counts<Sources>(db, `
            SELECT (SELECT COUNT(*) FROM v2_games g JOIN v2_legacy_id_map m
                    ON m.target_id = g.id AND m.target_table = 'v2_games' AND m.legacy_table = 'bgg_games') AS bgg,
                   (SELECT COUNT(*) FROM notbgg_games) AS notbgg`)),
        // Match the BGG failed filter, which treats an interrupted sync as currently failed.
        // BGG-IGNORE (amends UI-D6): failures an admin marked as ignored are not counted.
        readSection('bgg-sync', db, db => counts<{ failed: number }>(db, `
            SELECT COUNT(*) AS failed FROM bgg_games
            WHERE ignored_at IS NULL AND (sync_status = 'failed' OR (sync_status = 'syncing' AND NOT EXISTS (
                SELECT 1 FROM v2_bgg_sync_gate WHERE owner = bgg_games.sync_owner AND lease_until >= unixepoch('now') * 1000
            )))`)),
        readSection('purchases', db, readPurchases),
    ]);
    return { collection, sleeves, sources, sync, purchases };
}
