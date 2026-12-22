import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadCollectionSetPaths, readCollectionSetPaths, readCollectionSets, SetMemberElsewhere, writeCollectionSet } from '../src/lib/collection-sets';
import { handleCollectionSetsRequest } from '../src/lib/collection-sets-api';
import { CollectionV2Writer } from '../src/lib/collection-v2-management';
import { formatNotBggId } from '../src/lib/game-identity';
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
        // 0034 makes existing members required, so completion equals the former owned/total figures.
        assert.deepEqual(root.subtree, { total: 4, owned: 1, preordered: 1, wishlist: 1,
            required: 4, requiredOwned: 1, optional: 0, optionalOwned: 0, alternatives: 0, alternativesMet: 0, complete: false });
        assert.deepEqual(root.direct, { total: 1, owned: 1, preordered: 0, wishlist: 0,
            required: 1, requiredOwned: 1, optional: 0, optionalOwned: 0, alternatives: 0, alternativesMet: 0, complete: true });
        assert.deepEqual(child.members.map(row => row.role), ['required', 'required', 'required', 'required']);
        assert.deepEqual(child.members.map(row => [row.status, row.collection_count, row.collection_id]), [
            ['owned', 2, 1], ['preordered', 1, 10], ['wishlist', 1, 11], ['not_owned', 0, null],
        ]);
        assert.equal(child.members[3].name, 'BGG:910012');
        // The linked collection's own name is returned for language-aware display (Chinese UI).
        assert.deepEqual(child.members.slice(1).map(row => row.collection_name), ['Purchase', 'Wishlist', null]);
        assert.equal(child.members[2].cover, null);
        // SET-PHOTO-20261208-01: a member without a catalog cover falls back to the component
        // photo of its linked collection, picked like the collection list (first photographed definition).
        const photo = '0f8fad5b-d9cb-469f-a165-70867728950e';
        sqlite.exec(`INSERT INTO v2_component_definitions(id,collection_item_id,component_name)
                VALUES(901,11,'No photo'),(902,11,'Cards'),(903,11,'Later');
            INSERT INTO v2_component_photos(definition_id,object_key,thumb_key,content_type,width,height,byte_size)
            VALUES(902,'b','${photo}','image/webp',1,1,1),(903,'c','1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed','image/webp',1,1,1)`);
        const [, withPhoto] = await readCollectionSets(db, { archived: false });
        assert.equal(withPhoto.members[2].cover, '/api/admin/collection/component-photos/' + photo);
        assert.equal(withPhoto.members[3].cover, null);
        assert.deepEqual(withPhoto.members.map(row => row.cover_is_component_photo), [false, false, true, false]);
        assert.equal('component_photo' in withPhoto.members[2], false);
    } finally { sqlite.close(); }
});

test('S3-02 completion counts required members owned now; optional apart; both scopes; identity dedup', async () => {
    const { db, sqlite, bggId } = await sleeveWorkflowFixture();
    try {
        sqlite.exec(`INSERT INTO v2_collection_sets(id,parent_set_id,depth,name) VALUES(1,NULL,1,'Root'),(2,1,2,'Child'),(3,NULL,1,'Optional only');
            INSERT INTO v2_games(id,bgg_id,primary_name) VALUES(10,910010,'Preorder'),(11,910011,'Wishlist'),(12,910012,'Sold'),
              (13,910013,'Gifted'),(14,910014,'Optional owned'),(15,910015,'Optional missing');
            INSERT INTO v2_collection_items(id,game_id,display_name,acquisition_status,record_scope) VALUES
              (10,10,'Preorder','preordered','production'),(11,11,'Wishlist','wishlist','production'),(12,12,'Sold','sold','production'),
              (13,13,'Gifted','gifted_away','production'),(14,14,'Optional','owned','production');
            INSERT INTO v2_collection_management(collection_item_id,archived_at) VALUES(1,NULL),(10,NULL),(11,NULL),(12,NULL),(13,NULL),(14,NULL);
            INSERT INTO v2_collection_set_members(set_id,bgg_id,role) VALUES(1,${bggId},'required'),(1,910010,'required'),(1,910014,'optional'),
              (2,910011,'required'),(2,910012,'required'),(2,910013,'required'),(2,910015,'optional'),
              -- The tables allow one identity twice (the API blocks it, Q378): required anywhere wins, counted once.
              (2,910014,'required'),
              (3,${bggId},'optional')`);
        const [root, child, optionalOnly] = await readCollectionSets(db, { archived: false });
        // Q413/Q420: preordered, wishlist, sold and given away are all still missing.
        assert.deepEqual(root.direct, { total: 3, owned: 2, preordered: 1, wishlist: 0,
            required: 2, requiredOwned: 1, optional: 1, optionalOwned: 1, alternatives: 0, alternativesMet: 0, complete: false });
        assert.deepEqual(child.direct, { total: 5, owned: 1, preordered: 0, wishlist: 1,
            required: 4, requiredOwned: 1, optional: 1, optionalOwned: 0, alternatives: 0, alternativesMet: 0, complete: false });
        assert.deepEqual(root.subtree, { total: 7, owned: 2, preordered: 1, wishlist: 1,
            required: 6, requiredOwned: 2, optional: 1, optionalOwned: 0, alternatives: 0, alternativesMet: 0, complete: false });
        // Q415: no required members means no completion and never complete, even when everything is owned.
        assert.deepEqual(optionalOnly.subtree, { total: 1, owned: 1, preordered: 0, wishlist: 0,
            required: 0, requiredOwned: 0, optional: 1, optionalOwned: 1, alternatives: 0, alternativesMet: 0, complete: false });
        sqlite.exec(`UPDATE v2_collection_items SET acquisition_status = 'owned' WHERE id IN (10,11,12,13)`);
        const [doneRoot, doneChild] = await readCollectionSets(db, { archived: false });
        // The optional 910015 has no collection: it is still missing, yet both sets are complete.
        assert.equal(doneChild.direct.complete, true);
        assert.equal(doneRoot.subtree.complete, true);
        assert.deepEqual([doneRoot.subtree.optional, doneRoot.subtree.optionalOwned], [1, 0]);
        assert.throws(() => sqlite.exec(`UPDATE v2_collection_set_members SET role = 'extra' WHERE set_id = 1`), /CHECK/);
    } finally { sqlite.close(); }
});

test('S3-03/04 member_role: revision, update event, replay, conflicts, errors; move keeps the role; add is required', async () => {
    const { db, sqlite, bggId } = await sleeveWorkflowFixture();
    try {
        const extra = 910101;
        sqlite.prepare("INSERT INTO bgg_games(bgg_id,name,last_success_at,cache_json) VALUES(?,'S3','2026-12-10',?)").run(extra, cache(extra));
        const write = (id: number | null, revision: number, action: string, fields = {}, key: string = crypto.randomUUID()) =>
            writeCollectionSet(db, id, 'fixture', key, { action, revision, ...fields });
        const root = await write(null, 0, 'create', { name: 'Root' });
        const other = await write(null, 0, 'create', { name: 'Other' });
        await write(root.id, 1, 'member_add', { bggId });
        await write(root.id, 2, 'member_add', { bggId: extra });
        const rows = async () => (await readCollectionSets(db, { archived: false }));
        const members = async (setId: number) => (await rows()).find(row => row.id === setId)!.members;
        const [first, second] = await members(root.id);
        assert.deepEqual([first.role, second.role], ['required', 'required']);

        await assert.rejects(write(root.id, 3, 'member_role', { memberId: first.id, role: 'extra' }), code('INVALID_ROLE', 400));
        await assert.rejects(write(root.id, 3, 'member_role', { memberId: first.id }), code('INVALID_ROLE', 400));
        await assert.rejects(write(root.id, 3, 'member_role', { memberId: first.id, role: 'required' }), code('SET_MEMBER_ROLE_UNCHANGED'));
        await assert.rejects(write(root.id, 2, 'member_role', { memberId: first.id, role: 'optional' }), code('REVISION_CONFLICT'));
        await assert.rejects(write(root.id, 3, 'member_role', { memberId: 999, role: 'optional' }), code('SET_MEMBER_NOT_FOUND', 404));
        await assert.rejects(write(root.id, 3, 'member_role', { memberId: first.id, role: 'optional', direction: 'up' }), code('UNKNOWN_FIELD', 400));
        assert.equal(sqlite.prepare('SELECT count(*) AS n FROM v2_collection_set_events WHERE set_id = ?').get(root.id)?.n, 3);

        const change = { memberId: first.id, role: 'optional' };
        assert.deepEqual(await write(root.id, 3, 'member_role', change, 'role-key'),
            { id: root.id, revision: 4, memberId: first.id, role: 'optional' });
        assert.deepEqual(await write(root.id, 3, 'member_role', change, 'role-key'),
            { id: root.id, revision: 4, memberId: first.id, role: 'optional', replayed: true });
        await assert.rejects(write(root.id, 3, 'member_role', { ...change, role: 'required' }, 'role-key'), code('IDEMPOTENCY_CONFLICT'));
        // Q416 B: recorded as the existing 'update' operation, with the member and role in result_json.
        const event = sqlite.prepare(`SELECT operation, result_json FROM v2_collection_set_events
            WHERE set_id = ? AND revision = 4`).get(root.id) as { operation: string; result_json: string };
        assert.equal(event.operation, 'update');
        assert.deepEqual(JSON.parse(event.result_json), { id: root.id, revision: 4, memberId: first.id, role: 'optional' });
        assert.deepEqual((await members(root.id)).map(member => member.role), ['optional', 'required']);
        const summary = (await rows()).find(row => row.id === root.id)!.direct;
        // Neither member has a managed collection in this fixture; ownership is covered by S3-02.
        assert.deepEqual([summary.required, summary.requiredOwned, summary.optional, summary.optionalOwned, summary.complete], [1, 0, 1, 0, false]);

        // S3: the role moves with the member (move archives the row and inserts a new one).
        await write(root.id, 4, 'member_move', { memberId: first.id, targetId: other.id, targetRevision: 1 });
        assert.deepEqual((await members(other.id)).map(member => [member.bgg_id, member.role]), [[bggId, 'optional']]);
        await assert.rejects(write(root.id, 5, 'member_role', { memberId: first.id, role: 'required' }), code('SET_MEMBER_NOT_FOUND', 404));
        // Q417: removing and adding again makes a new, required member.
        const [moved] = await members(other.id);
        await write(other.id, 2, 'member_remove', { memberId: moved.id });
        await write(other.id, 3, 'member_add', { bggId });
        assert.deepEqual((await members(other.id)).map(member => member.role), ['required']);
        for (const row of await rows()) {
            assert.equal(sqlite.prepare('SELECT count(*) AS n FROM v2_collection_set_events WHERE set_id = ?').get(row.id)?.n, row.revision);
        }
    } finally { sqlite.close(); }
});

test('S4-02/03 alternatives: one unit each, any option satisfies, mixing, nearest option, missing filter, subtree', async () => {
    const { db, sqlite } = await sleeveWorkflowFixture();
    try {
        // Members 1–3 are the old printing (both alternatives), 4 the new player cards, 5 the new campaign,
        // 6 a plain required member, 7 an optional one; set 2 is a child with one required member (8).
        sqlite.exec(`INSERT INTO v2_collection_sets(id,parent_set_id,depth,name) VALUES(1,NULL,1,'Cycle'),(2,1,2,'Child');
            INSERT INTO v2_games(id,bgg_id,primary_name) SELECT 900+i, 940000+i, 'Game '||i FROM
              (WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<8) SELECT i FROM n);
            INSERT INTO v2_collection_items(id,game_id,display_name,acquisition_status,record_scope)
              SELECT 900+i, 900+i, 'Item '||i, 'wishlist', 'production' FROM
              (WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<8) SELECT i FROM n);
            INSERT INTO v2_collection_management(collection_item_id) SELECT id FROM v2_collection_items WHERE id > 900;
            INSERT INTO v2_collection_set_members(id,set_id,bgg_id,role,sort_order) VALUES
              (101,1,940001,'optional',1),(102,1,940002,'required',2),(103,1,940003,'required',3),(104,1,940004,'required',4),
              (105,1,940005,'required',5),(106,1,940006,'required',6),(107,1,940007,'optional',7),(108,2,940008,'required',1);
            INSERT INTO v2_collection_set_alternatives(id,set_id,name,sort_order) VALUES(1,1,'Player cards',1),(2,1,'Campaign',2);
            INSERT INTO v2_collection_set_alternative_options(id,alternative_id,label,sort_order) VALUES
              (1,1,'Old',0),(2,1,'New',1),(3,2,'Old',0),(4,2,'New',1);
            INSERT INTO v2_collection_set_option_members(option_id,member_id) VALUES
              (1,101),(1,102),(1,103),(2,104),(3,101),(3,102),(3,103),(4,105);`);
        const own = (...members: number[]) => sqlite.exec(`UPDATE v2_collection_items SET acquisition_status =
            CASE WHEN id - 800 IN (${members.join(',') || 0}) THEN 'owned' ELSE 'wishlist' END WHERE id > 900`);
        const read = async () => {
            const [cycle, child] = await readCollectionSets(db, { archived: false });
            const units = (c: typeof cycle.direct) => [c.required, c.requiredOwned, c.optional, c.optionalOwned, c.alternatives, c.alternativesMet, c.complete];
            return { cycle, child, direct: units(cycle.direct), subtree: units(cycle.subtree),
                missing: cycle.members.filter(member => member.missing_required).map(member => member.id),
                alternatives: cycle.alternatives.map(a => [a.name, a.met, a.nearest, a.options.map(o => `${o.label} ${o.have}/${o.total}`)]) };
        };

        // Nothing owned. Q431: 1 plain required (106) + 2 alternatives = 3 units. Q432: 101's optional role is ignored.
        // Q433: equal shares (0) pick the option with the fewest missing, so both follow the new printing.
        let state = await read();
        assert.deepEqual(state.direct, [3, 0, 1, 0, 2, 0, false]);
        assert.deepEqual(state.alternatives, [['Player cards', null, 2, ['Old 0/3', 'New 0/1']], ['Campaign', null, 4, ['Old 0/3', 'New 0/1']]]);
        assert.deepEqual(state.missing, [104, 105, 106]);
        // Subtree adds the child's required member: 4 units.
        assert.deepEqual(state.subtree, [4, 0, 1, 0, 2, 0, false]);
        assert.deepEqual(state.child.alternatives, []);

        // Mixed: new player cards + one old pack + the plain member. The campaign follows the old printing (1/3 > 0/1).
        own(104, 101, 106);
        state = await read();
        assert.deepEqual(state.direct, [3, 2, 1, 0, 2, 1, false]);
        assert.deepEqual(state.alternatives, [['Player cards', 2, 2, ['Old 1/3', 'New 1/1']], ['Campaign', null, 3, ['Old 1/3', 'New 0/1']]]);
        assert.deepEqual(state.missing, [102, 103]);

        // The whole old printing satisfies both alternatives (Q430); the optional 107 never matters (Q414).
        own(101, 102, 103, 106);
        state = await read();
        assert.deepEqual(state.direct, [3, 3, 1, 0, 2, 2, true]);
        assert.deepEqual(state.missing, []);
        assert.equal(state.subtree.at(-1), false, 'the child member is still missing');
        own(101, 102, 103, 106, 108);
        assert.equal((await read()).subtree.at(-1), true);

        // The whole new printing too; preordered still counts as missing (Q413).
        own(104, 105, 106, 108);
        assert.deepEqual((await read()).direct, [3, 3, 1, 0, 2, 2, true]);
        sqlite.exec(`UPDATE v2_collection_items SET acquisition_status = 'preordered' WHERE id = 905`);
        state = await read();
        assert.deepEqual(state.direct, [3, 2, 1, 0, 2, 1, false]);
        assert.deepEqual(state.missing, [105]);

        // A deleted alternative stops counting; its members are plain members again with their S3 roles.
        sqlite.exec(`UPDATE v2_collection_set_alternatives SET archived_at = 'deleted' WHERE id = 2`);
        state = await read();
        // 105 (preordered) and 106 required plus the remaining unit (satisfied by 104); 107 optional.
        assert.deepEqual(state.direct, [3, 2, 1, 0, 1, 1, false]);
        assert.deepEqual(state.alternatives.map(a => a[0]), ['Player cards']);
        sqlite.exec(`UPDATE v2_collection_set_alternatives SET archived_at = 'deleted' WHERE id = 1`);
        // Without alternatives the S3 result returns exactly.
        // 102–106 required (104 and 106 owned), 101 and 107 optional.
        assert.deepEqual((await read()).direct, [5, 2, 2, 0, 0, 0, false]);
    } finally { sqlite.close(); }
});

test('S4-04/05 alternative_save and alternative_delete: validation, revision, update event, replay, member guard, archive', async () => {
    const { db, sqlite } = await sleeveWorkflowFixture();
    try {
        const ids = [910201, 910202, 910203, 910204, 910205];
        for (const id of ids) sqlite.prepare("INSERT INTO bgg_games(bgg_id,name,last_success_at,cache_json) VALUES(?,'S4','2026-12-10',?)").run(id, cache(id));
        const write = (id: number | null, revision: number, action: string, fields = {}, key: string = crypto.randomUUID()) =>
            writeCollectionSet(db, id, 'fixture', key, { action, revision, ...fields });
        const set = await write(null, 0, 'create', { name: 'Cycle' });
        const other = await write(null, 0, 'create', { name: 'Other' });
        for (const [index, bggId] of ids.slice(0, 4).entries()) await write(set.id, index + 1, 'member_add', { bggId });
        await write(other.id, 1, 'member_add', { bggId: ids[4] });
        const rows = () => readCollectionSets(db, { archived: true });
        const data = async (setId = set.id) => (await rows()).find(row => row.id === setId)!;
        const [m1, m2, m3, m4] = (await data()).members.map(member => member.id);
        const [foreign] = (await data(other.id)).members.map(member => member.id);
        const options = [{ label: 'Old', memberIds: [m1, m2] }, { label: 'New', memberIds: [m3] }];
        const save = (revision: number, fields: Record<string, unknown>, key?: string) => write(set.id, revision, 'alternative_save', fields, key);

        // Validation (400) and membership (409) errors leave no event.
        for (const invalid of [[options[0]], Array(7).fill(0).map((_, i) => ({ label: 'L' + i, memberIds: [m1] })),
            [options[0], { label: 'Old', memberIds: [m3] }], [options[0], { label: 'New', memberIds: [] }],
            [options[0], { label: 'New', memberIds: [m3, m3] }], [options[0], { label: 'New', memberIds: [m3], extra: 1 }],
            [options[0], { label: 'New', memberIds: Array(31).fill(0).map((_, i) => i + 1) }], 'options']) {
            await assert.rejects(save(5, { name: 'Cards', options: invalid }), code('INVALID_ALTERNATIVE', 400));
        }
        await assert.rejects(save(5, { name: '  ', options }), code('INVALID_TEXT', 400));
        await assert.rejects(save(5, { name: 'x'.repeat(41), options }), code('INVALID_TEXT', 400));
        await assert.rejects(save(5, { name: 'Cards', options: [options[0], { label: 'x'.repeat(21), memberIds: [m3] }] }), code('INVALID_TEXT', 400));
        await assert.rejects(save(5, { name: 'Cards', options: [options[0], { label: 'New', memberIds: [foreign] }] }), code('SET_MEMBER_INVALID'));
        await assert.rejects(save(5, { name: 'Cards', options, alternativeId: 999 }), code('ALTERNATIVE_NOT_FOUND', 404));
        await assert.rejects(save(4, { name: 'Cards', options }), code('REVISION_CONFLICT'));
        await assert.rejects(save(5, { name: 'Cards', options, memberId: m1 }), code('UNKNOWN_FIELD', 400));
        assert.equal(sqlite.prepare('SELECT count(*) AS n FROM v2_collection_set_events WHERE set_id = ?').get(set.id)?.n, 5);

        // Create: Q434 records the existing 'update' operation with the content in result_json.
        const created = { id: set.id, revision: 6, alternative: { id: null, op: 'create', name: 'Cards', options } };
        assert.deepEqual(await save(5, { name: ' Cards ', options }, 'alt-create'), created);
        assert.deepEqual(await save(5, { name: ' Cards ', options }, 'alt-create'), { ...created, replayed: true });
        await assert.rejects(save(5, { name: 'Other', options }, 'alt-create'), code('IDEMPOTENCY_CONFLICT'));
        const event = sqlite.prepare('SELECT operation, result_json FROM v2_collection_set_events WHERE set_id = ? AND revision = 6')
            .get(set.id) as { operation: string; result_json: string };
        assert.deepEqual([event.operation, JSON.parse(event.result_json)], ['update', created]);
        let [alternative] = (await data()).alternatives;
        assert.deepEqual([alternative.name, alternative.options.map(o => [o.label, o.memberIds])], ['Cards', [['Old', [m1, m2]], ['New', [m3]]]]);

        // A second alternative may reuse members (Q430).
        await save(6, { name: 'Campaign', options: [{ label: 'Old', memberIds: [m1, m2] }, { label: 'New', memberIds: [m4] }] });
        assert.deepEqual((await data()).alternatives.map(a => a.name), ['Cards', 'Campaign']);

        // Update replaces the options and keeps the alternative id.
        const changed = [{ label: 'First', memberIds: [m1] }, { label: 'Revised', memberIds: [m2, m3] }, { label: 'Third', memberIds: [m4] }];
        assert.deepEqual(await save(7, { alternativeId: alternative.id, name: 'Player cards', options: changed }),
            { id: set.id, revision: 8, alternative: { id: alternative.id, op: 'update', name: 'Player cards', options: changed } });
        [alternative] = (await data()).alternatives;
        assert.deepEqual([alternative.name, alternative.options.map(o => [o.label, o.memberIds])],
            ['Player cards', changed.map(o => [o.label, o.memberIds])]);
        assert.equal(sqlite.prepare('SELECT count(*) AS n FROM v2_collection_set_alternative_options').get()?.n, 5);

        // Q436: removing or moving an option member is refused; others are free.
        await assert.rejects(write(set.id, 8, 'member_remove', { memberId: m1 }), code('SET_MEMBER_IN_ALTERNATIVE'));
        await assert.rejects(write(set.id, 8, 'member_move', { memberId: m4, targetId: other.id, targetRevision: 2 }), code('SET_MEMBER_IN_ALTERNATIVE'));
        // The trigger repeats the guard inside the batch when the pre-check is bypassed by a concurrent save.
        const batch = db.batch.bind(db);
        const [extraOption] = sqlite.prepare('SELECT id FROM v2_collection_set_alternative_options ORDER BY id DESC LIMIT 1').all() as { id: number }[];
        sqlite.exec(`INSERT INTO bgg_games(bgg_id,name,last_success_at,cache_json) VALUES(910206,'S4','2026-12-10','${cache(910206)}')`);
        await write(set.id, 8, 'member_add', { bggId: 910206 });
        const [, , , , m5] = (await data()).members.map(member => member.id);
        db.batch = <T>(statements: D1PreparedStatement[]) => {
            sqlite.prepare('INSERT INTO v2_collection_set_option_members(option_id, member_id) VALUES (?, ?)').run(extraOption.id, m5);
            return batch<T>(statements);
        };
        try { await assert.rejects(write(set.id, 9, 'member_remove', { memberId: m5 }), code('SET_MEMBER_IN_ALTERNATIVE')); }
        finally { db.batch = batch; }
        sqlite.prepare('DELETE FROM v2_collection_set_option_members WHERE member_id = ?').run(m5);
        await write(set.id, 9, 'member_remove', { memberId: m5 });

        // Delete marks the alternative; the members it held are free again.
        const campaign = (await data()).alternatives[1];
        assert.deepEqual(await write(set.id, 10, 'alternative_delete', { alternativeId: campaign.id }),
            { id: set.id, revision: 11, alternative: { id: campaign.id, op: 'delete' } });
        await assert.rejects(write(set.id, 11, 'alternative_delete', { alternativeId: campaign.id }), code('ALTERNATIVE_NOT_FOUND', 404));
        await assert.rejects(write(other.id, 2, 'alternative_delete', { alternativeId: alternative.id }), code('ALTERNATIVE_NOT_FOUND', 404));
        await assert.rejects(write(set.id, 11, 'alternative_delete', {}), code('INVALID_ID', 400));
        assert.deepEqual((await data()).alternatives.map(a => a.id), [alternative.id]);
        assert.equal(sqlite.prepare('SELECT archived_at IS NOT NULL AS gone FROM v2_collection_set_alternatives WHERE id = ?').get(campaign.id)?.gone, 1);

        // Archiving the set takes the option members with it; restore brings the alternative back unchanged.
        await write(set.id, 11, 'archive');
        await assert.rejects(save(12, { name: 'Late', options }), code('SET_ARCHIVED'));
        const archived = await data();
        assert.deepEqual(archived.alternatives.map(a => a.options.map(o => o.memberIds)), [changed.map(o => o.memberIds)]);
        await write(set.id, 12, 'restore');
        assert.deepEqual((await data()).alternatives, archived.alternatives);
        await assert.rejects(write(set.id, 13, 'member_remove', { memberId: m2 }), code('SET_MEMBER_IN_ALTERNATIVE'));
        for (const row of await rows()) {
            assert.equal(sqlite.prepare('SELECT count(*) AS n FROM v2_collection_set_events WHERE set_id = ?').get(row.id)?.n, row.revision);
        }
    } finally { sqlite.close(); }
});

test('S2-01/02/03 spending: order status, copy allocations, sold collections, dedup, estimates, missing', async () => {
    const { db, sqlite, bggId } = await sleeveWorkflowFixture();
    try {
        sqlite.exec(`INSERT INTO v2_collection_sets(id,parent_set_id,depth,name) VALUES(1,NULL,1,'Root'),(2,1,2,'Child');
            INSERT INTO v2_games(id,bgg_id,primary_name) VALUES(20,910020,'Sold'),(21,910021,'Owned no cost'),
              (22,910022,'Preordered no cost'),(23,910023,'Wishlist');
            INSERT INTO v2_collection_items(id,game_id,display_name,acquisition_status,record_scope) VALUES
              (20,20,'Sold copy','sold','production'),(21,20,'Test scope','owned','test'),(22,20,'Archived','owned','production'),
              (23,21,'Owned','owned','production'),(24,22,'Preorder','preordered','production'),(25,23,'Wish','wishlist','production');
            INSERT INTO v2_collection_management(collection_item_id,archived_at) VALUES(1,NULL),(20,NULL),(21,NULL),(22,'archived'),
              (23,NULL),(24,NULL),(25,NULL);
            INSERT INTO v2_purchase_orders(id,currency_code,item_subtotal_minor,status) VALUES
              (1,'TWD',1500,'paid'),(2,'TWD',9999,'open'),(3,'TWD',8888,'cancelled'),(4,'USD',45,'completed'),(5,'TWD',20000,'partially_received');
            INSERT INTO v2_purchase_allocations(purchase_order_id,collection_item_id,owned_copy_id,allocated_minor,allocation_method) VALUES
              (1,1,NULL,1000,'manual'),(1,NULL,1,500,'weighted'),(2,1,NULL,9999,'manual'),(3,1,NULL,8888,'manual'),
              (4,20,NULL,45,'direct'),(5,21,NULL,7777,'manual'),(5,22,NULL,6666,'manual'),(5,20,NULL,300,'weighted');
            -- The API blocks one identity in two sets (Q378); the tables allow it, so the parent total must deduplicate.
            INSERT INTO v2_collection_set_members(set_id,bgg_id,sort_order) VALUES(1,${bggId},1),(1,910021,2),
              (2,${bggId},1),(2,910020,2),(2,910022,3),(2,910023,4)`);
        const before = sqlite.prepare('SELECT count(*) AS n FROM v2_purchase_allocations').get();
        const [root, child] = await readCollectionSets(db, { archived: false });
        assert.deepEqual(root.members[0].costs, [{ currency: 'TWD', amount: 1500, estimated: 500 }]);
        assert.deepEqual(root.members[1].costs, []);
        assert.deepEqual(child.members.map(member => member.costs), [
            [{ currency: 'TWD', amount: 1500, estimated: 500 }],
            [{ currency: 'TWD', amount: 300, estimated: 300 }, { currency: 'USD', amount: 45, estimated: 0 }],
            [], [],
        ]);
        assert.deepEqual(root.directSpending, { costs: [{ currency: 'TWD', amount: 1500, estimated: 500 }], missing: 1 });
        assert.deepEqual(child.directSpending, { costs: [{ currency: 'TWD', amount: 1800, estimated: 800 },
            { currency: 'USD', amount: 45, estimated: 0 }], missing: 1 });
        assert.deepEqual(root.subtreeSpending, { costs: [{ currency: 'TWD', amount: 1800, estimated: 800 },
            { currency: 'USD', amount: 45, estimated: 0 }], missing: 2 });
        assert.deepEqual(sqlite.prepare('SELECT count(*) AS n FROM v2_purchase_allocations').get(), before);

        // Two safe-integer allocations whose sum is not safe: the reader must refuse rather than round.
        sqlite.exec(`INSERT INTO v2_purchase_orders(id,currency_code,item_subtotal_minor,status) VALUES
              (6,'TWD',${Number.MAX_SAFE_INTEGER},'paid'),(7,'TWD',${Number.MAX_SAFE_INTEGER},'paid');
            INSERT INTO v2_purchase_allocations(purchase_order_id,collection_item_id,allocated_minor) VALUES
              (6,23,${Number.MAX_SAFE_INTEGER}),(7,1,${Number.MAX_SAFE_INTEGER})`);
        await assert.rejects(readCollectionSets(db, { archived: false }), /out of range/);
    } finally { sqlite.close(); }
});

test('S2-04 set paths for the collection header', async () => {
    const { db, sqlite, bggId } = await sleeveWorkflowFixture();
    try {
        sqlite.exec(`INSERT INTO v2_collection_sets(id,parent_set_id,depth,name) VALUES
              (1,NULL,1,'Root'),(2,1,2,'Child'),(3,2,3,'Leaf'),(4,NULL,1,'Other'),(5,NULL,1,'Archived');
            INSERT INTO v2_collection_set_members(set_id,bgg_id) VALUES(3,${bggId}),(4,${bggId}),(5,${bggId}),(1,${bggId});
            -- Archived set (its member archived with it) and a removed member must not show.
            UPDATE v2_collection_set_members SET archived_at='2026-12-07', archived_with_set=1 WHERE set_id=5;
            UPDATE v2_collection_sets SET archived_at='2026-12-07' WHERE id=5;
            UPDATE v2_collection_set_members SET archived_at='2026-12-07' WHERE set_id=1;
            BEGIN;
            INSERT INTO v2_games(id,bgg_id,primary_name) VALUES(30,NULL,'NotBGG');
            INSERT INTO notbgg_ids(seq,request_key,request_hash) VALUES(7,'fixture','fixture');
            INSERT INTO notbgg_games(seq,game_id,name,type) VALUES(7,30,'NotBGG game','boardgame');
            INSERT INTO notbgg_game_revisions(seq,revision,snapshot_json,actor) VALUES(7,1,'{}','fixture');
            COMMIT;
            INSERT INTO v2_collection_items(id,game_id,display_name,acquisition_status,record_scope) VALUES
              (30,30,'NotBGG copy','owned','production'),(31,1,'Test copy','owned','test');
            INSERT INTO v2_collection_set_members(set_id,notbgg_seq) VALUES(2,7)`);
        assert.deepEqual(await readCollectionSetPaths(db, 1), [
            [{ id: 4, name: 'Other' }],
            [{ id: 1, name: 'Root' }, { id: 2, name: 'Child' }, { id: 3, name: 'Leaf' }],
        ]);
        assert.deepEqual(await readCollectionSetPaths(db, 30), [[{ id: 1, name: 'Root' }, { id: 2, name: 'Child' }]]);
        assert.deepEqual(await readCollectionSetPaths(db, 31), []);
        assert.deepEqual(await readCollectionSetPaths(db, 2), []);
        assert.deepEqual(await loadCollectionSetPaths(db, 1, 'test'), []);

        const original = console.error;
        const calls: unknown[][] = [];
        console.error = (...args) => { calls.push(args); };
        try {
            const broken = { prepare: () => { throw new TypeError('private database detail'); } } as unknown as D1Database;
            assert.equal(await loadCollectionSetPaths(broken, 1, 'production'), null);
            assert.deepEqual(calls, [['Collection set paths unavailable', 'TypeError']]);
        } finally { console.error = original; }
    } finally { sqlite.close(); }
});

test('SET-Q411 R1-12 relink returns the set paths of the new game identity', async () => {
    const { db, sqlite, bggId } = await sleeveWorkflowFixture();
    try {
        sqlite.exec(`INSERT INTO v2_collection_sets(id,parent_set_id,depth,name) VALUES (1,NULL,1,'Old series'),(2,NULL,1,'New series'),(3,2,2,'Chapter');
            INSERT INTO v2_collection_set_members(set_id,bgg_id) VALUES(1,${bggId});
            BEGIN;
            INSERT INTO v2_games(id,bgg_id,primary_name) VALUES(30,NULL,'NotBGG');
            INSERT INTO notbgg_ids(seq,request_key,request_hash) VALUES(7,'fixture','fixture');
            INSERT INTO notbgg_games(seq,game_id,name,type) VALUES(7,30,'NotBGG game','boardgame');
            INSERT INTO notbgg_game_revisions(seq,revision,snapshot_json,actor) VALUES(7,1,'{}','fixture');
            COMMIT;
            INSERT INTO v2_collection_set_members(set_id,notbgg_seq) VALUES(3,7)`);
        const writer = new CollectionV2Writer(db);
        const current = await writer.get(1, 'production');
        assert.ok(current);
        assert.deepEqual(await readCollectionSetPaths(db, 1), [[{ id: 1, name: 'Old series' }]]);
        const ref = { source: 'notbgg', notBggId: formatNotBggId(7) } as const;
        const context = { actor: 'fixture-actor', scope: 'production', revision: current.revision,
            idempotencyKey: 'relink-sets-0001', renameToGame: false, confirmTypeChange: current.item_type !== 'base' } as const;
        const result = await writer.relink(1, ref, context);
        const expected = [[{ id: 2, name: 'New series' }, { id: 3, name: 'Chapter' }]];
        assert.deepEqual(result.setPaths, expected);
        // A replay of the same request reports the current paths as well.
        const replay = await writer.relink(1, ref, context);
        assert.equal(replay.replayed, true);
        assert.deepEqual(replay.setPaths, expected);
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
        const request = (url = requestBase, jwt = token, origin = 'http://localhost', method = 'POST', body: Record<string, unknown> = { action: 'create', revision: 0, name: 'API' }) =>
            new Request(url, { method, headers: { 'Cf-Access-Jwt-Assertion': jwt, Origin: origin,
                'X-NotBGG-Request': '1', 'Content-Type': 'application/json', 'Idempotency-Key': 'api-test' }, body: JSON.stringify(body) });
        assert.equal((await handleCollectionSetsRequest(request(requestBase, forbidden), bindings)).status, 403);
        assert.deepEqual(await (await handleCollectionSetsRequest(request(requestBase, token, 'https://other.test'), bindings)).json(),
            { success: false, error: { code: 'ORIGIN_REJECTED' } });
        assert.equal((await handleCollectionSetsRequest(request(), bindings)).status, 201);
        assert.equal((await handleCollectionSetsRequest(request(), bindings)).status, 200);
        assert.equal((await handleCollectionSetsRequest(request(requestBase + '/1', token, undefined, 'PATCH',
            { action: 'archive', revision: 2, name: 'API' }), bindings)).status, 400);
        // S3: member_role is accepted on the members PATCH only.
        const roleBody = { action: 'member_role', revision: 1, memberId: 1, role: 'optional' };
        assert.deepEqual(await (await handleCollectionSetsRequest(request(requestBase + '/1', token, undefined, 'PATCH', roleBody), bindings)).json(),
            { success: false, error: { code: 'INVALID_ACTION' } });
        assert.deepEqual(await (await handleCollectionSetsRequest(request(requestBase + '/1/members', token, undefined, 'POST', roleBody), bindings)).json(),
            { success: false, error: { code: 'INVALID_ACTION' } });
        // S4: alternative actions are accepted on the set PATCH only.
        const alternativeBody = { action: 'alternative_delete', revision: 1, alternativeId: 1 };
        assert.deepEqual(await (await handleCollectionSetsRequest(request(requestBase + '/1/members', token, undefined, 'PATCH', alternativeBody), bindings)).json(),
            { success: false, error: { code: 'INVALID_ACTION' } });
        const alternativeRequest = request(requestBase + '/1', token, undefined, 'PATCH', alternativeBody);
        alternativeRequest.headers.set('Idempotency-Key', 'api-alternative');
        assert.deepEqual(await (await handleCollectionSetsRequest(alternativeRequest, bindings)).json(),
            { success: false, error: { code: 'ALTERNATIVE_NOT_FOUND' } });
        const roleRequest = request(requestBase + '/1/members', token, undefined, 'PATCH', roleBody);
        roleRequest.headers.set('Idempotency-Key', 'api-role');
        assert.deepEqual(await (await handleCollectionSetsRequest(roleRequest, bindings)).json(),
            { success: false, error: { code: 'SET_MEMBER_NOT_FOUND' } });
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

test('S09/S2-06 measures the actual GET for 50 sets, 500 members, 300 collections and 600 allocations in local D1', async t => {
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
            // S2-06: 300 copies and 600 allocations (half collection level, half copy level) on 60 paid orders.
            db.prepare(`${range(300)} INSERT INTO v2_owned_copies(id,collection_item_id,copy_label) SELECT i,i,'Copy '||i FROM n`),
            db.prepare(`${range(60)} INSERT INTO v2_purchase_orders(id,item_subtotal_minor,status) SELECT i,1000,'paid' FROM n`),
            db.prepare(`${range(300)} INSERT INTO v2_purchase_allocations(purchase_order_id,collection_item_id,allocated_minor,allocation_method)
                SELECT 1+(i-1)%60,i,100,'manual' FROM n`),
            db.prepare(`${range(300)} INSERT INTO v2_purchase_allocations(purchase_order_id,owned_copy_id,allocated_minor,allocation_method)
                SELECT 1+(i-1)%60,i,50,'weighted' FROM n`),
            // SET-S4: one alternative per set, two options of three direct members each (300 option members).
            db.prepare(`${range(50)} INSERT INTO v2_collection_set_alternatives(id,set_id,name) SELECT i,i,'Alternative '||i FROM n`),
            db.prepare(`${range(100)} INSERT INTO v2_collection_set_alternative_options(id,alternative_id,label,sort_order)
                SELECT i,(i+1)/2,'Option '||i,i FROM n`),
            db.prepare(`${range(300)} INSERT INTO v2_collection_set_option_members(option_id,member_id)
                SELECT (i+2)/3, ((i+2)/3-1)/2*10 + ((i+2)/3-1)%2*3 + (i-1)%3 + 1 FROM n`),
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
        // SET-S4: one more statement in the same batch for alternatives, options and option members.
        assert.equal(counts.length, 4);
        assert.equal(data.reduce((sum, row) => sum + row.alternatives.length, 0), 50);
        assert.equal(data.reduce((sum, row) => sum + row.direct.required, 0), 50 * (10 - 6) + 50);
        assert.deepEqual(data.reduce((sum, row) => sum + (row.directSpending.costs[0]?.amount ?? 0), 0), 300 * 150);
        assert.ok(counts.every(Number.isSafeInteger));
        const total = counts.reduce((sum, count) => sum + count, 0);
        t.diagnostic(`GET rows_read: ${counts.join(' + ')} = ${total}`);
        assert.ok(total <= 30_000, `rows_read ${total} exceeds 30,000`);
        // S2-06: the collection header path read, for a member of a set (collection 1 is in set 1).
        let pathRows = -1;
        const pathDb = { prepare: (sql: string) => ({ bind: (...values: unknown[]) => ({ async all<T>() {
            const result = await db.prepare(sql).bind(...values).all<T>();
            pathRows = result.meta.rows_read;
            return result;
        } }) }) } as unknown as D1Database;
        assert.deepEqual(await readCollectionSetPaths(pathDb, 1), [[{ id: 1, name: 'Set 1' }]]);
        t.diagnostic(`header path rows_read: ${pathRows}`);
        assert.ok(pathRows >= 0 && pathRows <= 100, `path rows_read ${pathRows}`);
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

test('SET-CPU members read only the shown BGG cache fields, never the full cache JSON', async () => {
    const { db, sqlite } = await sleeveWorkflowFixture();
    try {
        const member = (id: number, extra: object) => {
            sqlite.prepare("INSERT INTO bgg_games(bgg_id,name,last_success_at,cache_json) VALUES(?,'x','2026-12-22',?)")
                .run(id, JSON.stringify({ bggId: id, name: 'Cached ' + id, gameType: 'boardgameexpansion', ...extra }));
            sqlite.prepare('INSERT INTO v2_collection_set_members(set_id,bgg_id,sort_order) VALUES(1,?,?)').run(id, id);
        };
        sqlite.exec("INSERT INTO v2_collection_sets(id,depth,name) VALUES(1,1,'CPU')");
        const thumbnail = 'https://example.test/t.jpg', image = 'https://example.test/i.jpg';
        member(920001, { thumbnail, image, description: 'UNUSED-DESCRIPTION' });
        member(920002, { image });
        member(920003, { thumbnail: 'javascript:alert(1)', image });
        member(920004, { thumbnail: 5 });
        member(920005, { bggId: 1 }); // Ineligible cache: identity mismatch must not supply a name.
        let wire = '';
        const spy = { prepare: (sql: string) => db.prepare(sql), batch: async (statements: D1PreparedStatement[]) => {
            const results = await db.batch(statements);
            wire = JSON.stringify(results);
            return results;
        } } as unknown as D1Database;
        const [set] = await readCollectionSets(spy, { archived: false });
        assert.deepEqual(set.members.map(({ name, type, cover }) => [name, type, cover]), [
            ['Cached 920001', 'boardgameexpansion', thumbnail], ['Cached 920002', 'boardgameexpansion', image],
            ['Cached 920003', 'boardgameexpansion', image], ['Cached 920004', 'boardgameexpansion', null],
            ['BGG:920005', 'unknown', null],
        ]);
        assert.doesNotMatch(wire, /UNUSED-DESCRIPTION|cache_json/);
    } finally { sqlite.close(); }
});
