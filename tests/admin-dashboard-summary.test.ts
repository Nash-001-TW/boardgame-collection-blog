import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { readAdminDashboardSummary } from '../src/lib/admin-dashboard-summary';
import { r01Fixture } from './helpers/admin-dashboard-preview';
import { isolatedNotBggD1, migrateIsolatedD1 } from './helpers/notbgg-local-d1';

// The purchase batch shares db.batch with the sleeve shortage batch, so tests identify the R10 purchase batch by its SQL instead of by batch length.
function onPurchaseBatch(
    fixture: ReturnType<typeof r01Fixture>,
    edit: (statements: D1PreparedStatement[], prepare: (sql: string) => D1PreparedStatement) => D1PreparedStatement[],
    after: (results: D1Result<unknown>[]) => void = () => {},
) {
    const sqlOf = new WeakMap<D1PreparedStatement, string>();
    const prepare = fixture.db.prepare.bind(fixture.db);
    fixture.db.prepare = (sql: string) => {
        const statement = prepare(sql);
        sqlOf.set(statement, sql);
        return statement;
    };
    const batch = fixture.db.batch.bind(fixture.db);
    fixture.db.batch = async <T>(statements: D1PreparedStatement[]) => {
        const purchase = statements.some(statement => (sqlOf.get(statement) ?? '').includes('v2_purchase'));
        if (!purchase) return batch<T>(statements);
        const results = await batch<T>(edit(statements, prepare));
        after(results as D1Result<unknown>[]);
        return results;
    };
}

test('R01 keeps existing collection and source counts and scopes related records to production', async t => {
    const fixture = r01Fixture();
    t.after(() => fixture.sqlite.close());
    for (const operator of ['union all', 'INTERSECT', 'EXCEPT']) {
        assert.throws(() => fixture.db.prepare(`SELECT 1 ${operator} SELECT 1`), /Compound SELECT/);
    }
    const summary = await readAdminDashboardSummary(fixture.db);
    assert.deepEqual({ ...summary.collection }, { total: 3, owned: 2, wishlist: 1, preorder: 1 });
    assert.deepEqual({ ...summary.sleeves }, { sizes: 2, requirements: 1, shortage: 0, incomplete: 0 });
    assert.equal('components' in summary, false); // RB-Q455
    assert.deepEqual({ ...summary.sources }, { bgg: 1, notbgg: 1 });
    assert.deepEqual({ ...summary.sync }, { failed: 0 });
    assert.ok(summary.purchases);
});

test('R01 reads purchases in exactly one batch of three statements', async t => {
    const fixture = r01Fixture();
    t.after(() => fixture.sqlite.close());
    const batch = fixture.db.batch.bind(fixture.db);
    const batchSizes: number[] = [];
    fixture.db.batch = <T>(statements: D1PreparedStatement[]) => {
        batchSizes.push(statements.length);
        return batch<T>(statements);
    };
    assert.ok((await readAdminDashboardSummary(fixture.db)).purchases);
    // Sleeve shortage batch (6 since P0A-APP's applicability read), then the R10 purchase batch (3).
    assert.deepEqual(batchSizes, [6, 3]);
});

test('Failure at any position in the purchase batch leaves other R01 sections intact', async t => {
    const baseline = r01Fixture();
    t.after(() => baseline.sqlite.close());
    const expected = { ...await readAdminDashboardSummary(baseline.db), purchases: null };
    for (let index = 0; index < 3; index++) {
        const fixture = r01Fixture();
        t.after(() => fixture.sqlite.close());
        onPurchaseBatch(fixture, (statements, prepare) => statements.map((statement, position) =>
            position === index ? prepare('SELECT * FROM synthetic_missing_batch_table') : statement));
        assert.deepEqual(await readAdminDashboardSummary(fixture.db), expected, `Batch position ${index}`);
    }
});

test('R01 rejects unsuccessful batch results and unsafe purchase amounts or order IDs', async t => {
    const baseline = r01Fixture();
    t.after(() => baseline.sqlite.close());
    const expected = { ...await readAdminDashboardSummary(baseline.db), purchases: null };
    for (const invalid of [
        { success: false, results: [] },
        { success: true, results: [{ status: 'open', amount: Number.MAX_SAFE_INTEGER + 1 }] },
        { position: 0, results: [{ order_id: Number.MAX_SAFE_INTEGER + 1, currency: 'TWD', unallocated: 0, item_unallocated: 0 }] },
        { position: 0, results: [{ order_id: 1, currency: 'TWD', unallocated: 0, item_unallocated: Number.MAX_SAFE_INTEGER + 1 }] },
        { position: 0, results: [1, 2].map(order_id => ({ order_id, currency: 'TWD', unallocated: 0, item_unallocated: Number.MAX_SAFE_INTEGER })) },
        { position: 1, results: [{ order_id: 1, currency: 'TWD', active: Number.MAX_SAFE_INTEGER + 1, archived: null, all_weighted: 0, invalid_target: 0, unmapped_copy: 0 }] },
    ] as { position?: number; success?: boolean; results: unknown[] }[]) {
        const { position = 2, ...result } = invalid;
        const fixture = r01Fixture();
        t.after(() => fixture.sqlite.close());
        onPurchaseBatch(fixture, statements => statements, results => Object.assign(results[position], result));
        assert.deepEqual(await readAdminDashboardSummary(fixture.db), expected);
    }
});

test('BGG counts current failures regardless of date and matches the interrupted sync filter', async t => {
    const fixture = r01Fixture('warning');
    t.after(() => fixture.sqlite.close());
    fixture.sqlite.exec(`
        UPDATE v2_bgg_sync_gate SET owner = 'active', lease_until = (unixepoch('now') + 3600) * 1000 WHERE id = 1;
        INSERT INTO bgg_games(bgg_id,name,sync_status,sync_owner,last_error_code) VALUES
            (4,'Interrupted','syncing','expired',NULL),
            (5,'Active','syncing','active',NULL),
            (6,'Recovered','success',NULL,'OLD_FAILURE');
    `);
    assert.deepEqual({ ...(await readAdminDashboardSummary(fixture.db)).sync }, { failed: 2 });
    // BGG-IGNORE (amends UI-D6): failures marked as ignored, failed or interrupted, are not counted.
    fixture.sqlite.exec(`INSERT INTO bgg_games(bgg_id,name,sync_status,last_error_code,ignored_at,ignored_by,ignored_reason)
        VALUES (7,'Ignored','failed','BGG_XML_INVALID','2026-12-11','admin','Other version');
        UPDATE bgg_games SET ignored_at='2026-12-11',ignored_by='admin',ignored_reason='Other version' WHERE bgg_id=4;`);
    assert.deepEqual({ ...(await readAdminDashboardSummary(fixture.db)).sync }, { failed: 1 });
});

test('R10 separates currency, archive, statuses and positive balances, preserving valid zero allocations', async t => {
    const fixture = r01Fixture();
    t.after(() => fixture.sqlite.close());
    assert.deepEqual((await readAdminDashboardSummary(fixture.db)).purchases, {
        active: [{ currency: 'EUR', amount: 0 }, { currency: 'TWD', amount: 7000 }, { currency: 'USD', amount: 1500 }],
        archived: [{ currency: 'JPY', amount: 500 }],
        unallocated: [{ currency: 'TWD', amount: 3000 }],
        excess: [], inconsistent: [], review: [], open: 1, cancelled: 1,
    });
});

test('R10 classifies the four exceptions without flagging legal order-level, copy, mixed or manual allocations', async t => {
    const fixture = r01Fixture('warning');
    t.after(() => fixture.sqlite.close());
    const purchase = (await readAdminDashboardSummary(fixture.db)).purchases;
    assert.ok(purchase);
    assert.deepEqual(purchase.inconsistent, [7, 9, 11, 12, 13]);
    assert.deepEqual(purchase.review, [8, 10]);
    assert.deepEqual(purchase.excess, [{ currency: 'TWD', count: 1, amount: 500 }]);
    assert.deepEqual(purchase.unallocated, [{ currency: 'TWD', amount: 3080 }, { currency: 'USD', amount: 500 }]);
    assert.deepEqual(purchase.active.find(row => row.currency === 'TWD'), { currency: 'TWD', amount: 8910 });
});

test('R01 distinguishes genuinely empty data from a failed section', async t => {
    const empty = r01Fixture('empty');
    const failed = r01Fixture('failure');
    t.after(() => { empty.sqlite.close(); failed.sqlite.close(); });
    const summary = await readAdminDashboardSummary(empty.db);
    assert.deepEqual({ ...summary.collection }, { total: 0, owned: 0, wishlist: 0, preorder: 0 });
    assert.deepEqual({ ...summary.sync }, { failed: 0 });
    assert.deepEqual(summary.purchases, {
        active: [], archived: [], unallocated: [], excess: [], inconsistent: [], review: [], open: 0, cancelled: 0,
    });
    assert.match(readFileSync('src/pages/admin/index.astro', 'utf8'), /尚未記錄/);
    const isolated = await readAdminDashboardSummary(failed.db);
    for (const section of ['collection', 'sleeves', 'sources', 'sync', 'purchases'] as const) assert.ok(isolated[section]);
    assert.deepEqual(Object.values(await readAdminDashboardSummary(undefined)), Array(5).fill(null));
});

test('PUI-Q454 unallocated counts only the item value; fees kept on the order are not a balance', async t => {
    const fixture = r01Fixture();
    t.after(() => fixture.sqlite.close());
    // Shipping 60 stays on the order (allocated = items); a second order is 100 short on items.
    fixture.sqlite.exec(`
        INSERT INTO v2_purchase_orders(id,currency_code,item_subtotal_minor,shipping_minor,status) VALUES(901,'USD',2177,60,'completed'),(902,'USD',1000,50,'paid');
        INSERT INTO v2_purchase_allocations(purchase_order_id,collection_item_id,allocated_minor) VALUES(901,1,2177),(902,1,900);`);
    const purchase = (await readAdminDashboardSummary(fixture.db)).purchases;
    assert.ok(purchase);
    assert.deepEqual(purchase.unallocated, [{ currency: 'TWD', amount: 3000 }, { currency: 'USD', amount: 100 }]);
    assert.deepEqual(purchase.excess, []);
});

// HOME-READ: six statements used to rescan every order and allocation on each home load.
test('the purchase section reads each order and allocation a bounded number of times', async t => {
    const { db, dispose } = await isolatedNotBggD1();
    t.after(dispose);
    await migrateIsolatedD1(db);
    const size = 200;
    const numbers = `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<${size})`;
    await db.batch([
        db.prepare(`INSERT INTO v2_collection_items(id,display_name) ${numbers} SELECT i,'Item '||i FROM n`),
        db.prepare(`INSERT INTO v2_purchase_orders(id,currency_code,item_subtotal_minor,status) ${numbers} SELECT i,'TWD',100,'completed' FROM n`),
        db.prepare(`INSERT INTO v2_purchase_allocations(purchase_order_id,collection_item_id,allocated_minor) ${numbers} SELECT i,i,60 FROM n`),
    ]);
    const batch = db.batch.bind(db);
    let reads = 0;
    const measured = {
        prepare: db.prepare.bind(db),
        batch: async (statements: D1PreparedStatement[]) => {
            const results = await batch(statements);
            if (results.length === 3) reads = results.reduce((sum, result) => sum + result.meta.rows_read, 0);
            return results;
        },
    } as unknown as D1Database;
    const purchases = (await readAdminDashboardSummary(measured)).purchases;
    assert.deepEqual(purchases?.active, [{ currency: 'TWD', amount: size * 60 }]);
    assert.deepEqual(purchases?.unallocated, [{ currency: 'TWD', amount: size * 40 }]);
    t.diagnostic(`${size} orders and allocations: rows_read ${reads}`);
    assert.ok(reads > 0 && reads <= size * 14, String(reads));
});
