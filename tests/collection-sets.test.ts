import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readCollectionSets, SetMemberElsewhere, writeCollectionSet } from '../src/lib/collection-sets';
import { handleCollectionSetsRequest } from '../src/lib/collection-sets-api';
import { accessFixture } from './helpers/notbgg-access-fixture';
import { isolatedNotBggD1, migrateIsolatedD1 } from './helpers/notbgg-local-d1';
import { sleeveWorkflowFixture } from './helpers/sleeve-workflow-fixture';

const requestBase = 'http://localhost/api/admin/collection-sets';
const cache = (id: number) => JSON.stringify({ bggId: id, name: 'S1 game ' + id, gameType: 'boardgame' });
const code = (expected: string, status = 409) => ({ message: expected, status });

test('S03/S04/S07 all operations, replay, guarded rollback and unchanged collection data', async () => {
    const { db, sqlite, bggId } = await sleeveWorkflowFixture();
    try {
        const extra = 910001;
        sqlite.prepare("INSERT INTO bgg_games(bgg_id,name,last_success_at,cache_json) VALUES(?,'S1','2026-12-06',?)").run(extra, cache(extra));
        const write = (id: number | null, revision: number, action: string, fields = {}, key: string = crypto.randomUUID()) =>
            writeCollectionSet(db, id, 'fixture', key, { action, revision, ...fields });
        const create = (name: string, parentSetId: number | null = null) => write(null, 0, 'create', { name, parentSetId });
        const tables = ['v2_collection_items', 'v2_collection_management', 'v2_owned_copies', 'v2_purchase_orders',
            'v2_purchase_order_lines', 'v2_purchase_allocations', 'v2_collection_relations'];
        const snapshot = () => tables.map(table => sqlite.prepare('SELECT * FROM ' + table).all());
        sqlite.exec(`INSERT INTO v2_purchase_orders(id,item_subtotal_minor,status) VALUES(1,100,'paid');
            INSERT INTO v2_purchase_order_lines(id,purchase_order_id,line_number,description,collection_item_id,unit_price_minor)
                VALUES(1,1,1,'Fixture order',1,100);
            INSERT INTO v2_purchase_allocations(purchase_order_id,purchase_order_line_id,collection_item_id,allocated_minor)
                VALUES(1,1,1,100);
            INSERT INTO v2_collection_relations(source_item_id,target_item_id,relation_type) VALUES(1,2,'same_series')`);
        const original = snapshot();
        const root = await create('Root');
        const other = await create('Other');
        const child = await create('Child', root.id);
        const leaf = await create('Leaf', child.id);
        assert.equal((await write(root.id, 1, 'update', { name: 'Updated', notes: ' notes ' }, 'update')).revision, 2);
        assert.equal((await write(root.id, 1, 'update', { notes: ' notes ', name: 'Updated' }, 'update')).replayed, true);
        await assert.rejects(write(root.id, 1, 'update', { name: 'Different' }, 'update'), code('IDEMPOTENCY_CONFLICT'));
        await assert.rejects(write(root.id, 1, 'archive'), code('REVISION_CONFLICT'));
        await assert.rejects(write(root.id, 2, 'archive'), code('SET_HAS_CHILDREN'));
        await assert.rejects(write(root.id, 2, 'move', { parentSetId: leaf.id }), code('SET_CYCLE'));
        await assert.rejects(write(root.id, 2, 'move', { parentSetId: other.id }), code('SET_DEPTH'));
        await write(child.id, 1, 'move', { parentSetId: null });
        assert.equal((await readCollectionSets(db, { archived: false })).find(row => row.id === leaf.id)?.depth, 2);
        await write(child.id, 2, 'move', { parentSetId: other.id });
        assert.equal((await readCollectionSets(db, { archived: false })).find(row => row.id === leaf.id)?.depth, 3);
        await write(other.id, 1, 'reorder', { direction: 'up' });
        assert.equal((await readCollectionSets(db, { archived: false }))[0].id, other.id);

        await write(root.id, 3, 'member_add', { bggId });
        await write(root.id, 4, 'member_add', { bggId: extra });
        await assert.rejects(write(root.id, 5, 'member_add', { bggId }), code('SET_MEMBER_DUPLICATE'));
        await assert.rejects(write(root.id, 5, 'member_add', { notbggSeq: 999 }), code('SET_MEMBER_INVALID'));
        await assert.rejects(write(other.id, 2, 'member_add', { bggId }), (error: unknown) =>
            error instanceof SetMemberElsewhere && error.set.id === root.id && error.set.name === 'Updated');

        const rows = () => readCollectionSets(db, { archived: true });
        const rootData = async () => (await rows()).find(row => row.id === root.id)!;
        const [first, second] = (await rootData()).members;
        await write(root.id, 5, 'member_reorder', { memberId: second.id, direction: 'up' });
        assert.deepEqual((await rootData()).members.map(member => member.id), [second.id, first.id]);
        const before = await rows();
        const move = { memberId: first.id, targetId: other.id, targetRevision: 2 };
        await assert.rejects(write(root.id, 5, 'member_move', move), code('REVISION_CONFLICT'));
        await assert.rejects(write(root.id, 6, 'member_move', { ...move, targetRevision: 1 }), code('REVISION_CONFLICT'));
        assert.deepEqual(await rows(), before);

        // Race after both sets have been read. The source bump and the target check are in one batch.
        const batch = db.batch.bind(db);
        db.batch = <T>(statements: D1PreparedStatement[]) => {
            sqlite.prepare('UPDATE v2_collection_sets SET revision = revision + 1 WHERE id = ?').run(other.id);
            return batch<T>(statements);
        };
        try { await assert.rejects(write(root.id, 6, 'member_move', move), code('REVISION_CONFLICT')); }
        finally { db.batch = batch; }
        assert.deepEqual(await rootData(), before.find(row => row.id === root.id));
        assert.deepEqual((await rows()).find(row => row.id === other.id)?.members, []);
        sqlite.prepare('UPDATE v2_collection_sets SET revision = revision - 1 WHERE id = ?').run(other.id);
        assert.deepEqual(await write(root.id, 6, 'member_move', move, 'move-game'),
            { id: root.id, revision: 7, targetId: other.id, targetRevision: 3 });
        assert.equal((await write(root.id, 6, 'member_move', move, 'move-game')).replayed, true);
        assert.deepEqual((await rootData()).members.map(member => member.id), [second.id]);
        await write(root.id, 7, 'member_remove', { memberId: second.id });
        await write(root.id, 8, 'member_add', { bggId: extra });
        await write(root.id, 9, 'archive');
        assert.equal((await readCollectionSets(db, { archived: false })).some(row => row.id === root.id), false);
        assert.equal((await rootData()).members.length, 1);
        await write(leaf.id, 1, 'archive');
        await write(child.id, 3, 'archive');
        await assert.rejects(write(leaf.id, 2, 'restore'), code('SET_PARENT_ARCHIVED'));
        await write(root.id, 10, 'restore');
        assert.equal((await rootData()).members.length, 1);
        assert.equal((await rootData()).members[0].bgg_id, extra);
        assert.deepEqual(snapshot(), original);
        for (const row of await rows()) {
            assert.equal(sqlite.prepare('SELECT count(*) AS n FROM v2_collection_set_events WHERE set_id = ?').get(row.id)?.n, row.revision);
        }
    } finally { sqlite.close(); }
});

test('S05 derives status, linked ID and count and deduplicates a subtree', async () => {
    const { db, sqlite, bggId } = await sleeveWorkflowFixture();
    try {
        sqlite.exec(`INSERT INTO v2_collection_sets(id,parent_set_id,depth,name) VALUES(1,NULL,1,'Root'),(2,1,2,'Child');
            INSERT INTO v2_games(id,bgg_id,primary_name) VALUES(10,910010,'Preorder'),(11,910011,'Wishlist');
            INSERT INTO v2_collection_items(id,game_id,display_name,acquisition_status,record_scope) VALUES
              (10,10,'Purchase','preordered','production'),(11,11,'Wishlist','wishlist','production'),
              (12,10,'Test','owned','test'),(13,10,'Archived','owned','production'),(14,10,'Unmanaged','owned','production'),
              (15,1,'Wishlist','wishlist','production');
            INSERT INTO v2_collection_management(collection_item_id,archived_at) VALUES(1,NULL),(10,NULL),(11,NULL),(12,NULL),(13,'archived'),(15,NULL);
            INSERT INTO v2_collection_set_members(set_id,bgg_id) VALUES(1,${bggId}),(2,${bggId}),(2,910010),(2,910011),(2,910012)`);
        const [root, child] = await readCollectionSets(db, { archived: false });
        assert.deepEqual(root.subtree, { total: 4, owned: 1, preordered: 1, wishlist: 1 });
        assert.deepEqual(root.direct, { total: 1, owned: 1, preordered: 0, wishlist: 0 });
        assert.deepEqual(child.members.map(row => [row.status, row.collection_count, row.collection_id]), [
            ['owned', 2, 1], ['preordered', 1, 10], ['wishlist', 1, 11], ['not_owned', 0, null],
        ]);
        assert.equal(child.members[3].name, 'BGG:910012');
    } finally { sqlite.close(); }
});

test('S06 API Access, same origin, conflicts, and a redacted 503', async () => {
    const auth = await accessFixture();
    const { db, sqlite } = await sleeveWorkflowFixture();
    try {
        const bindings = { ...auth.bindings, DB: db, NOTBGG_WRITE_LIMITER: { limit: async () => ({ success: true }) } };
        const token = await auth.token();
        assert.equal((await handleCollectionSetsRequest(new Request(requestBase), bindings)).status, 401);
        const forbidden = await auth.token({ email: 'elsewhere@example.test' });
        const request = (url = requestBase, jwt = token, origin = 'http://localhost', method = 'POST', body = { action: 'create', revision: 0, name: 'API' }) =>
            new Request(url, { method, headers: { 'Cf-Access-Jwt-Assertion': jwt, Origin: origin,
                'X-NotBGG-Request': '1', 'Content-Type': 'application/json', 'Idempotency-Key': 'api-test' }, body: JSON.stringify(body) });
        assert.equal((await handleCollectionSetsRequest(request(requestBase, forbidden), bindings)).status, 403);
        assert.deepEqual(await (await handleCollectionSetsRequest(request(requestBase, token, 'https://other.test'), bindings)).json(),
            { success: false, error: { code: 'ORIGIN_REJECTED' } });
        assert.equal((await handleCollectionSetsRequest(request(), bindings)).status, 201);
        assert.equal((await handleCollectionSetsRequest(request(), bindings)).status, 200);
        assert.equal((await handleCollectionSetsRequest(request(requestBase + '/1', token, undefined, 'PATCH',
            { action: 'archive', revision: 2, name: 'API' }), bindings)).status, 400);
        const original = console.error;
        const calls: unknown[][] = [];
        console.error = (...args) => { calls.push(args); };
        try {
            db.batch = async () => { throw new TypeError('private database detail'); };
            const failed = await handleCollectionSetsRequest(new Request(requestBase, {
                headers: { 'Cf-Access-Jwt-Assertion': token },
            }), bindings);
            assert.equal(failed.status, 503);
            assert.deepEqual(await failed.json(), { success: false, error: { code: 'SERVICE_UNAVAILABLE' } });
            assert.deepEqual(calls, [['Collection sets unavailable', 'TypeError']]);
        } finally { console.error = original; }
    } finally { auth.restore(); sqlite.close(); }
});

test('S09 measures the actual GET for 50 sets, 500 members, and 300 collections in local D1', async t => {
    const { db, dispose } = await isolatedNotBggD1();
    const auth = await accessFixture();
    try {
        await migrateIsolatedD1(db);
        const range = (max: number) => `WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<${max})`;
        await db.batch([
            db.prepare(`${range(50)} INSERT INTO v2_collection_sets(id,depth,name,sort_order) SELECT i,1,'Set '||i,i FROM n`),
            db.prepare(`${range(500)} INSERT INTO v2_collection_set_members(set_id,bgg_id,sort_order) SELECT 1+(i-1)/10,920000+i,i FROM n`),
            db.prepare(`${range(300)} INSERT INTO v2_games(id,bgg_id,primary_name) SELECT i,920000+i,'Game '||i FROM n`),
            db.prepare(`${range(300)} INSERT INTO v2_collection_items(id,game_id,display_name,acquisition_status) SELECT i,i,'Collection '||i,'owned' FROM n`),
            db.prepare('INSERT INTO v2_collection_management(collection_item_id) SELECT id FROM v2_collection_items'),
        ]);
        const counts: number[] = [];
        const measured = {
            prepare: db.prepare.bind(db),
            async batch<T>(statements: D1PreparedStatement[]) {
                const results = await db.batch<T>(statements);
                counts.push(...results.map(result => result.meta.rows_read));
                return results;
            },
        } as D1Database;
        const reply = await handleCollectionSetsRequest(new Request(requestBase, { headers: { 'Cf-Access-Jwt-Assertion': await auth.token() } }),
            { ...auth.bindings, DB: measured });
        assert.equal(reply.status, 200);
        const { data } = await reply.json() as { data: Awaited<ReturnType<typeof readCollectionSets>> };
        assert.equal(data.length, 50);
        assert.equal(data.reduce((sum, row) => sum + row.direct.total, 0), 500);
        assert.equal(data.reduce((sum, row) => sum + row.direct.owned, 0), 300);
        assert.equal(counts.length, 2);
        assert.ok(counts.every(Number.isSafeInteger));
        const total = counts.reduce((sum, count) => sum + count, 0);
        t.diagnostic(`GET rows_read: ${counts.join(' + ')} = ${total}`);
        assert.ok(total <= 30_000, `rows_read ${total} exceeds 30,000`);
        // Exercise the production D1 batch for a write and replay as well.
        const result = await writeCollectionSet(db, null, 'fixture', 'real-d1', { action: 'create', revision: 0, name: 'D1' });
        assert.equal(result.id, 51);
        const update = await writeCollectionSet(db, result.id, 'fixture', 'real-d1-update', { action: 'update', revision: 1, name: 'D1 updated' });
        assert.equal(update.revision, 2);
        const bggId = 930001;
        await db.prepare("INSERT INTO bgg_games(bgg_id,name,last_success_at,cache_json) VALUES(?,'S1','2026-12-06',?)")
            .bind(bggId, cache(bggId)).run();
        await writeCollectionSet(db, 51, 'fixture', 'real-d1-add', { action: 'member_add', revision: 2, bggId });
        const memberId = await db.prepare('SELECT id FROM v2_collection_set_members WHERE set_id = 51').first<number>('id');
        const target = await writeCollectionSet(db, null, 'fixture', 'real-d1-target', { action: 'create', revision: 0, name: 'Target' });
        const guardDb = {
            prepare: db.prepare.bind(db),
            async batch<T>(statements: D1PreparedStatement[]) {
                // Inject a target revision change between the service reads and the real D1 batch.
                await db.prepare('UPDATE v2_collection_sets SET revision = 2 WHERE id = ?').bind(target.id).run();
                return db.batch<T>(statements);
            },
        } as D1Database;
        const move = { action: 'member_move', revision: 3, memberId, targetId: target.id, targetRevision: 1 };
        await assert.rejects(writeCollectionSet(guardDb, 51, 'fixture', 'real-d1-move', move), code('REVISION_CONFLICT'));
        assert.equal(await db.prepare('SELECT revision FROM v2_collection_sets WHERE id = 51').first('revision'), 3);
        assert.equal(await db.prepare('SELECT archived_at FROM v2_collection_set_members WHERE id = ?').bind(memberId).first('archived_at'), null);
        assert.equal(await db.prepare('SELECT count(*) AS n FROM v2_collection_set_events WHERE set_id = 51').first('n'), 3);
        const resultMove = await writeCollectionSet(db, 51, 'fixture', 'real-d1-move', { ...move, targetRevision: 2 });
        assert.equal(resultMove.targetRevision, 3);
        await writeCollectionSet(db, 51, 'fixture', 'real-d1-archive', { action: 'archive', revision: 4 });
    } finally { auth.restore(); await dispose(); }
});
