import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { handleCollectionCopiesRequest } from '../src/lib/collection-copies-api';
import { readCollectionCopies } from '../src/lib/collection-copies';
import { writeCopyInventory } from '../src/lib/copy-inventory';
import { evaluateCollectionProgress, readCollectionProgress } from '../src/lib/collection-progress';
import { handlePublicGameCollection } from '../src/lib/public-game-collection';
import { readPurchaseArrival } from '../src/lib/purchase-arrival';
import { writePhysicalComponent } from '../src/lib/physical-component-management';
import { readSleeveShortage } from '../src/lib/sleeve-shortage';
import { getGames } from '../src/lib/games';
import { sqliteD1 } from './helpers/sqlite-d1';
import { accessFixture } from './helpers/notbgg-access-fixture';

const migration = '0032_copy_inventory_events.sql';
const migrationSql = readFileSync('migrations/' + migration, 'utf8');
const statuses = ['in_collection', 'loaned', 'sold', 'gifted_away', 'lost', 'unknown'];
// Independent acceptance oracle in Q334 row and column order.
const matrix = ['011110', '101110', '100000', '100000', '100000', '111110'];
const actor = 'verified-admin-subject';
const secret = 'synthetic-copy-inventory-signing-secret';
const date = '2026-11-01';
const request = (copyId: number, to: string, expectedRevision = 0, extra: {note?: string; counterparty?: string; occurredOn?: string} = {}) =>
    ({action: 'inventory', copyId, to, expectedRevision, occurredOn: date, ...extra});

function fixture(t: TestContext, apply = true) {
    const sql = new DatabaseSync(':memory:');
    t.after(() => sql.close());
    for (const file of readdirSync('migrations').filter(file => file.endsWith('.sql') && file < migration).sort()) {
        sql.exec(readFileSync('migrations/' + file, 'utf8').replace(/^\uFEFF/, ''));
    }
    sql.exec("INSERT INTO v2_collection_items(id,display_name) VALUES (1,'Inventory fixture'),(2,'Other fixture')");
    const insert = (id: number, status = 'in_collection', collection = 1) =>
        sql.prepare("INSERT INTO v2_owned_copies(id,collection_item_id,inventory_status,seal_status) VALUES(?,?,?,'unsealed')")
            .run(id, collection, status);
    if (apply) sql.exec(migrationSql + readFileSync('migrations/0037_component_void.sql', 'utf8')); // The shared box reader needs 0037.
    const db = sqliteD1(sql);
    const write = (body: ReturnType<typeof request>, key = crypto.randomUUID().toString(), database = db) =>
        writeCopyInventory(database, 1, 'production', actor, key, body, secret);
    const rows = (table: string) => sql.prepare('SELECT * FROM ' + table).all().map(row => ({...row}));
    return {sql, db, insert, write, rows};
}

async function api(t: TestContext, db: D1Database) {
    const auth = await accessFixture();
    t.after(auth.restore);
    const jwt = await auth.token();
    return async (body: ReturnType<typeof request>, key = crypto.randomUUID().toString(), signingKey = secret, scope = 'production') => {
        const origin = 'http://localhost';
        const result = await handleCollectionCopiesRequest(new Request(origin + '/api/admin/collection/1/copies?scope=' + scope, {
            method: 'PATCH',
            headers: {'Cf-Access-Jwt-Assertion': jwt, Origin: origin, 'X-NotBGG-Request': '1',
                'Idempotency-Key': key, 'Content-Type': 'application/json'},
            body: JSON.stringify(body),
        }), {...auth.bindings, DB: db, PHYSICAL_COMPONENT_SIGNING_KEY: signingKey,
            NOTBGG_WRITE_LIMITER: {limit: async () => ({success: true})}});
        const payload = await result.json() as {error?: {code: string}; data?: Record<string, unknown>};
        return {status: result.status, code: payload.error?.code, data: payload.data};
    };
}

function insertEvent(sql: DatabaseSync, copyId: number, from: string, to: string, seq = 1, note: string | null = 'fixture') {
    return sql.prepare(`INSERT INTO v2_copy_inventory_events
        (copy_id,collection_id,seq,from_status,to_status,occurred_on,recorded_at,actor,request_key,request_hash,note)
        VALUES (?,1,?,?,?,?,0,?,?,?,?)`).run(copyId, seq, from, to, date, actor, crypto.randomUUID(), 'fixture', note);
}

test('C01 migration preserves all existing statuses, initializes revisions and rejects a duplicate application', t => {
    const f = fixture(t, false);
    statuses.forEach((status, index) => f.insert(index + 1, status));
    const before = f.rows('v2_owned_copies');
    f.sql.exec(migrationSql);
    assert.deepEqual(f.rows('v2_owned_copies'), before.map(row => ({...row, inventory_revision: 0})));
    const schema = f.rows('sqlite_schema');
    const after = f.rows('v2_owned_copies');
    assert.throws(() => f.sql.exec(migrationSql), /duplicate column/);
    assert.deepEqual(f.rows('sqlite_schema'), schema);
    assert.deepEqual(f.rows('v2_owned_copies'), after);
    assert.deepEqual(f.rows('v2_copy_inventory_events'), []);
    assert.deepEqual(f.sql.prepare('PRAGMA foreign_key_check').all(), []);
});

test('C02 all 36 pairs through both the authenticated PATCH route and SQL trigger', async t => {
    const f = fixture(t);
    const patch = await api(t, f.db);
    for (const [row, from] of statuses.entries()) {
        for (const [column, to] of statuses.entries()) {
            const id = row * statuses.length + column + 1;
            f.insert(id, from);
            f.insert(id + 100, from);
            const allowed = matrix[row][column] === '1';
            const label = from + ' → ' + to;
            const response = await patch(request(id, to, 0, {note: 'fixture'}));
            assert.equal(response.status, allowed ? 200 : 409, label);
            if (allowed) {
                assert.equal(response.data?.status, to, label);
                assert.equal(response.data?.revision, 1, label);
                insertEvent(f.sql, id + 100, from, to);
            } else {
                assert.equal(response.code, 'INVENTORY_TRANSITION_INVALID', label);
                assert.throws(() => insertEvent(f.sql, id + 100, from, to), /INVENTORY_TRANSITION_INVALID/, label);
            }
            assert.equal(f.sql.prepare('SELECT count(*) AS n FROM v2_copy_inventory_events WHERE copy_id IN (?,?)')
                .get(id, id + 100)?.n, allowed ? 2 : 0, label);
        }
    }
});

test('C03 inventory writes require a contiguous matching event and events cannot be rewritten', t => {
    const f = fixture(t);
    f.insert(1);
    const copy = f.sql.prepare("UPDATE v2_owned_copies SET inventory_status='loaned', inventory_revision=1 WHERE id=1");
    assert.throws(() => copy.run(), /INVENTORY_EVENT_REQUIRED/);
    assert.throws(() => f.sql.exec('UPDATE v2_owned_copies SET inventory_revision=1'), /INVENTORY_EVENT_REQUIRED/);
    assert.throws(() => insertEvent(f.sql, 1, 'in_collection', 'loaned', 2), /INVENTORY_TRANSITION_INVALID/);
    assert.throws(() => insertEvent(f.sql, 1, 'unknown', 'loaned'), /INVENTORY_TRANSITION_INVALID/);
    insertEvent(f.sql, 1, 'in_collection', 'loaned');
    copy.run();
    const before = f.rows('v2_copy_inventory_events');
    assert.throws(() => f.sql.exec("UPDATE v2_copy_inventory_events SET note='changed'"), /INVENTORY_EVENT_IMMUTABLE/);
    assert.throws(() => f.sql.exec('DELETE FROM v2_copy_inventory_events'), /INVENTORY_EVENT_IMMUTABLE/);
    assert.throws(() => f.sql.exec(`INSERT OR REPLACE INTO v2_copy_inventory_events
        (id,copy_id,collection_id,seq,from_status,to_status,occurred_on,recorded_at,actor,request_key,request_hash)
        VALUES (1,1,1,2,'loaned','in_collection','2026-11-01',0,'fixture','replace','fixture')`),
    /INVENTORY_EVENT_IMMUTABLE/);
    assert.deepEqual(f.rows('v2_copy_inventory_events'), before);
});

function physical(f: ReturnType<typeof fixture>, key: string, body: Record<string, unknown>) {
    return writePhysicalComponent(f.db, secret, actor, key, body);
}

async function countedFixture(t: TestContext) {
    const f = fixture(t);
    f.insert(1);
    const create = (key: string) => physical(f, key, {
        action: 'create', collectionId: 1, name: 'Tokens', type: 'token', unit: 'piece', expected: 2, confirmed: true,
    });
    const part = await create('fixture-create');
    assert('id' in part);
    await physical(f, 'fixture-count', {action: 'count', copyId: 1, definitionId: part.id,
        definitionRevision: 1, revision: 0, actual: 2, countedOn: date});
    return {...f, create};
}

const inventoryTables = ['v2_owned_copies', 'v2_copy_inventory_events', 'v2_box_completion_transitions',
    'v2_box_completion_current', 'd1_quantity_collection_generation'];

test('C04 each of the four batch statements rolls back event, copy, box and generation', async t => {
    const f = await countedFixture(t);
    await f.write(request(1, 'sold'));
    await f.create('fixture-new-part');
    const snapshot = () => inventoryTables.map(f.rows);
    const before = snapshot();
    for (let failure = 0; failure < 4; failure++) {
        let injected = false;
        const database = {
            prepare: f.db.prepare.bind(f.db),
            batch: async (statements: D1PreparedStatement[]) => {
                if (statements.length !== 4) return f.db.batch(statements);
                injected = true;
                return f.db.batch(statements.map((statement, index) =>
                    index === failure ? f.db.prepare('SELECT injected_failure') : statement));
            },
        } as D1Database;
        await assert.rejects(f.write(request(1, 'in_collection', 1, {note: 'returned'}), 'rollback-' + failure, database), /injected_failure/);
        assert(injected);
        assert.deepEqual(snapshot(), before);
    }
    const staleGeneration = {
        prepare: f.db.prepare.bind(f.db),
        batch: async (statements: D1PreparedStatement[]) => {
            if (statements.length === 4) f.sql.exec('UPDATE d1_quantity_collection_generation SET generation=generation+1 WHERE collection_id=1');
            return f.db.batch(statements);
        },
    } as D1Database;
    await assert.rejects(f.write(request(1, 'in_collection', 1, {note: 'returned'}), 'stale-generation', staleGeneration), /COPY_STATE_CHANGED/);
    assert.deepEqual(snapshot().slice(0, 4), before.slice(0, 4));
});

test('C05 retries retain original held count and box receipt after later changes', async t => {
    const f = await countedFixture(t);
    await f.write(request(1, 'sold'));
    const body = request(1, 'in_collection', 1, {note: '  returned  '});
    const first = await f.write(body, 'original-return');
    assert.equal(first.box?.status, 'complete');
    f.insert(2);
    await f.write(request(1, 'loaned', 2));
    assert.deepEqual(await f.write({...body, note: 'returned'}, 'original-return'), {...first, replayed: true});
    const patch = await api(t, f.db);
    const conflict = await patch({...body, note: 'another reason'}, 'original-return');
    assert.deepEqual([conflict.status, conflict.code], [409, 'IDEMPOTENCY_CONFLICT']);
    assert.equal(f.rows('v2_copy_inventory_events').length, 3);
});

test('C06 concurrent copies retain independent revisions and stale, archived and cross-scope writes fail', async t => {
    const f = fixture(t);
    f.insert(1);
    f.insert(2);
    f.insert(3, 'in_collection', 2);
    const patch = await api(t, f.db);
    assert.deepEqual((await Promise.all([patch(request(1, 'loaned')), patch(request(2, 'sold'))])).map(result => result.status), [200, 200]);
    const before = f.rows('v2_copy_inventory_events');
    for (const [body, scope, status, code] of [
        [request(1, 'sold'), 'production', 409, 'COPY_STATE_CHANGED'],
        [request(3, 'sold'), 'production', 404, 'NOT_FOUND'],
        [request(1, 'sold', 1), 'test', 404, 'NOT_FOUND'],
    ] as const) {
        const result = await patch(body, undefined, undefined, scope);
        assert.deepEqual([result.status, result.code], [status, code]);
    }
    f.sql.exec("INSERT INTO v2_collection_management(collection_item_id,archived_at) VALUES(1,'2026-11-01')");
    const archived = await patch(request(1, 'sold', 1));
    assert.deepEqual([archived.status, archived.code], [409, 'ARCHIVED']);
    assert.deepEqual(f.rows('v2_copy_inventory_events'), before);
});

test('C07 required reason, counterparty restrictions, calendar validation and backdating', async t => {
    const f = fixture(t);
    const patch = await api(t, f.db);
    for (const [index, from] of ['sold', 'gifted_away', 'lost'].entries()) {
        const id = index + 1;
        f.insert(id, from);
        assert.equal((await patch(request(id, 'in_collection', 0, {note: '  '}))).status, 400);
        assert.throws(() => insertEvent(f.sql, id, from, 'in_collection', 1, '  '), /INVENTORY_TRANSITION_INVALID/);
    }
    f.insert(4, 'loaned');
    for (const [to, fields] of [
        ['in_collection', {counterparty: 'Private'}], ['lost', {counterparty: 'Private'}],
        ...['2026-2-01', '2026-02-30', '2999-01-01', '1989-12-31'].map(occurredOn => ['in_collection', {occurredOn}] as const),
        ['sold', {counterparty: 'a'.repeat(101)}], ['sold', {note: 'a'.repeat(501)}],
    ] as const) assert.equal((await patch(request(4, to, 0, fields))).status, 400);
    assert.equal((await patch(request(4, 'in_collection', 0, {occurredOn: '1990-01-01'}))).status, 200);
});

test('C08 last held copy returns zero and leaves the collection row intact', async t => {
    const f = fixture(t);
    f.insert(1);
    f.insert(2, 'unknown');
    const before = f.rows('v2_collection_items');
    const response = await (await api(t, f.db))(request(1, 'gifted_away'));
    assert.equal(response.data?.heldAfter, 0);
    assert.deepEqual(f.rows('v2_collection_items'), before);
});

test('C09 retain decisions out of scope, re-evaluate on return, and fail closed without proof', async t => {
    const f = await countedFixture(t);
    const first = f.rows('v2_box_completion_transitions');
    const current = f.rows('v2_box_completion_current');
    assert.equal(current[0].status, 'complete');
    assert.equal((await f.write(request(1, 'sold'))).box, null);
    assert.deepEqual(f.rows('v2_box_completion_current'), current);
    assert.deepEqual(f.rows('v2_box_completion_transitions'), first);
    assert.equal((await f.write(request(1, 'in_collection', 1, {note: 'undo sale'}))).box?.status, 'complete');
    assert.deepEqual(f.rows('v2_box_completion_transitions'), first);
    for (const [index, to] of ['loaned', 'in_collection', 'sold'].entries()) {
        assert.equal((await f.write(request(1, to, index + 2))).box, null);
    }
    await f.create('fixture-new-part');
    const before = inventoryTables.map(f.rows);
    const patch = await api(t, f.db);
    const body = request(1, 'in_collection', 5, {note: 'undo sale'});
    const unavailable = {
        prepare: (query: string) => {
            if (query.includes('source_digest')) throw new Error('Synthetic evidence read failure');
            return f.db.prepare(query);
        },
        batch: f.db.batch.bind(f.db),
    } as D1Database;
    const result = await (await api(t, unavailable))(body);
    assert.deepEqual([result.status, result.code], [503, 'EVIDENCE_UNAVAILABLE']);
    assert.deepEqual(inventoryTables.map(f.rows), before);
    assert.equal((await patch(body)).data?.status, 'in_collection');
    assert.deepEqual(f.rows('v2_box_completion_transitions').map(row => row.kind), ['achieved', 'lost']);
    const generation = f.sql.prepare('SELECT CAST(generation AS TEXT) AS generation FROM d1_quantity_collection_generation WHERE collection_id=1').get();
    assert.equal(f.rows('v2_box_completion_current')[0].generation, generation?.generation);
});

test('C10 held status drives sleeve shortage, progress, arrival and count eligibility', async t => {
    const f = fixture(t);
    const part = await physical(f, 'regression-create', {
        action: 'create', collectionId: 1, name: 'Cards', type: 'card', unit: 'card', expected: 10, confirmed: true,
    });
    assert('id' in part);
    f.insert(1);
    f.sql.exec(`UPDATE v2_collection_items SET acquisition_status='preordered' WHERE id=1;
        INSERT INTO v2_sleeve_sizes(id,width_tenth_mm,height_tenth_mm) VALUES(1,630,880);
        INSERT INTO v2_sleeve_requirements(collection_item_id,size_id,quantity_sheets) VALUES(1,1,10)`);
    const check = async (pending: number | null, eligible: boolean, reasons: string[]) => {
        const progress = await readCollectionProgress(f.db, 1, 'production');
        assert(progress);
        const evaluated = evaluateCollectionProgress(progress);
        assert.equal(evaluated.steps.find(step => step.stage === 'copy')?.state, eligible ? 'blocked' : 'done');
        assert.equal(evaluated.steps.find(step => step.stage === 'count')?.reason, eligible ? 'noCopies' : 'loaned');
        const shortage = await readSleeveShortage(f.db);
        const row = shortage.rows.find(item => item.id === 1);
        assert.equal(row?.pending, pending);
        assert.deepEqual(row?.reasons, reasons);
        assert.equal((await readPurchaseArrival(f.db, new URLSearchParams('collection=1'))).collections.length, eligible ? 1 : 0);
    };
    await f.write(request(1, 'loaned'));
    await check(10, false, []);
    await f.write(request(1, 'sold', 1));
    await check(null, true, ['missing_copy']);
    f.insert(2, 'unknown');
    await check(null, true, ['unknown_copy', 'missing_copy']);
    for (const copyId of [1, 2]) {
        await assert.rejects(physical(f, 'blocked-count-' + copyId, {action: 'count', copyId, definitionId: part.id,
            definitionRevision: 1, revision: 0, actual: 10, countedOn: date}));
    }
});

test('C11 public API counts loaned copies and excludes private inventory data', async t => {
    const f = fixture(t);
    const game = getGames().find(row => row.bgg)!;
    f.sql.prepare('INSERT INTO v2_games(id,bgg_id,primary_name) VALUES(1,?,?)').run(game.bggId, 'Fixture');
    f.sql.exec('UPDATE v2_collection_items SET game_id=1 WHERE id=1');
    f.insert(1);
    await f.write(request(1, 'loaned', 0, {counterparty: 'PRIVATE_PARTY_0032', note: 'PRIVATE_NOTE_0032'}));
    const key = 'BGG:' + game.bggId;
    const result = await handlePublicGameCollection(new Request('http://localhost/api/public/collection/' + key),
        {DB: f.db, PHYSICAL_COMPONENT_SIGNING_KEY: secret}, key);
    assert.equal(result.status, 200);
    const json = await result.text();
    assert.match(json, /"inCollectionCopyCount":1/);
    assert.doesNotMatch(json, /PRIVATE_PARTY_0032|PRIVATE_NOTE_0032|inventory|counterparty|loaned|recorded_at/);
});

test('C12 purchasing, costs, condition and count history survive inventory changes', async t => {
    const f = await countedFixture(t);
    f.sql.exec(`INSERT INTO v2_purchase_orders(id,currency_code,item_subtotal_minor,status) VALUES(1,'TWD',120,'paid');
        INSERT INTO v2_purchase_allocations(purchase_order_id,collection_item_id,allocated_minor,allocation_method) VALUES(1,1,120,'manual');
        UPDATE v2_owned_copies SET condition_revision=3, condition_details='fixture note' WHERE id=1`);
    const snapshot = () => [
        f.rows('v2_purchase_orders'), f.rows('v2_purchase_allocations'), f.rows('v2_copy_components'),
        f.rows('v2_count_events'), f.rows('v2_copy_condition_tags'),
        f.sql.prepare(`SELECT condition_revision, condition_checked_at, condition_details,
            seal_status, inspection_status, trade_condition FROM v2_owned_copies`).all(),
    ];
    const before = snapshot();
    for (const [revision, to] of ['loaned', 'sold', 'in_collection'].entries()) {
        await f.write(request(1, to, revision, {note: 'fixture'}));
    }
    assert.deepEqual(snapshot(), before);
});

test('C07/C13 admin copy history uses the most recent 20 records in revision order', async t => {
    const f = fixture(t);
    f.insert(1);
    for (let i = 0; i < 21; i++) {
        await f.write(request(1, i % 2 === 0 ? 'loaned' : 'in_collection', i, {occurredOn: i % 2 === 0 ? date : '1990-01-01'}));
    }
    const result = await readCollectionCopies(f.db, 1, 'production');
    assert.equal(result.copies[0].inventory_revision, 21);
    assert.deepEqual(result.copies[0].inventory_events.map(event => event.seq),
        Array.from({length: 20}, (_, index) => 21 - index));
});
