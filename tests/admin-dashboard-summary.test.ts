import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { readAdminDashboardSummary } from '../src/lib/admin-dashboard-summary';
import { r01Fixture } from './helpers/admin-dashboard-preview';

// The sleeve shortage batch also has six statements since P0A-APP added the applicability read,
// so tests identify the R10 purchase batch by its SQL instead of by batch length.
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

test('R01 reads purchases in exactly one batch of six statements', async t => {
    const fixture = r01Fixture();
    t.after(() => fixture.sqlite.close());
    const batch = fixture.db.batch.bind(fixture.db);
    const batchSizes: number[] = [];
    fixture.db.batch = <T>(statements: D1PreparedStatement[]) => {
        batchSizes.push(statements.length);
        return batch<T>(statements);
    };
    assert.ok((await readAdminDashboardSummary(fixture.db)).purchases);
    // Sleeve shortage batch (6 since P0A-APP's applicability read), then the R10 purchase batch (6).
    assert.deepEqual(batchSizes, [6, 6]);
});

test('Failure at any position in the purchase batch leaves other R01 sections intact', async t => {
    const baseline = r01Fixture();
    t.after(() => baseline.sqlite.close());
    const expected = { ...await readAdminDashboardSummary(baseline.db), purchases: null };
    for (let index = 0; index < 6; index++) {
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
        { success: true, results: [{ amount: Number.MAX_SAFE_INTEGER + 1, order_id: 0 }] },
        { success: true, results: [{ amount: 0, order_id: Number.MAX_SAFE_INTEGER + 1 }] },
    ]) {
        const fixture = r01Fixture();
        t.after(() => fixture.sqlite.close());
        onPurchaseBatch(fixture, statements => statements, results => Object.assign(results[5], invalid));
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
