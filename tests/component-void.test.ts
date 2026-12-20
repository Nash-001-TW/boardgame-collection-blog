import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setComponentVoided, readVoidedComponents } from '../src/lib/component-void';
import { readBoxCompletionInput } from '../src/lib/box-completion';
import { readCollectionProgress } from '../src/lib/collection-progress';
import { readSleeveWorkflow } from '../src/lib/sleeve-workflow';
import { writePhysicalComponent } from '../src/lib/physical-component-management';
import { sleeveWorkflowFixture } from './helpers/sleeve-workflow-fixture';
import { memoryPhotoStore } from './helpers/component-photo-store';
import { handleComponentPhotoRead, type PhotoBindings } from '../src/lib/component-photo-api';
import { readCollectionCovers } from '../src/lib/collection-cover-catalog';
import { readAdminWorkbench } from '../src/lib/admin-workbench';
import { isolatedNotBggD1, migrateIsolatedD1 } from './helpers/notbgg-local-d1';

const migration = '0037_component_void.sql';
const files = readdirSync('migrations').filter(file => /^\d+.*\.sql$/.test(file) && file <= migration).sort();
const plain = (rows: unknown[]) => rows.map(row => ({ ...(row as object) }));

async function fixture() {
    const f = await sleeveWorkflowFixture();
    const write = (body: Record<string, unknown>, actor = 'admin', db = f.db) =>
        writePhysicalComponent(db, f.secret, actor, crypto.randomUUID(), body);
    // Collection 2 starts empty of unverified definitions, so its box can complete.
    const create = async (name: string) => {
        const row = await write({ action: 'create', collectionId: 2, name, type: 'card', unit: 'card', expected: 20, confirmed: true });
        assert.ok('id' in row);
        return Number(row.id);
    };
    const count = (definitionId: number, definitionRevision = 1, revision = 0) =>
        write({ action: 'count', definitionId, definitionRevision, copyId: 3, revision, actual: 20, countedOn: '2026-11-01' });
    const change = (action: 'void' | 'restore', definitionId: number, definitionRevision: number, extra: object = {}) =>
        write({ action, definitionId, definitionRevision, confirmed: true, ...extra });
    const box = () => f.sqlite.prepare('SELECT status FROM v2_box_completion_current WHERE copy_id = 3').get()?.status;
    const transitions = () => f.sqlite.prepare('SELECT kind FROM v2_box_completion_transitions WHERE copy_id = 3 ORDER BY seq').all().map(row => row.kind);
    return { ...f, write, create, count, change, box, transitions };
}

test('0037 only adds its own objects, the column and the stricter view', () => {
    const db = new DatabaseSync(':memory:');
    try {
        db.exec('PRAGMA foreign_keys = ON');
        assert.equal(files.length, 37);
        for (const file of files.slice(0, -1)) db.exec(readFileSync('migrations/' + file, 'utf8').replace(/^\uFEFF/, ''));
        const schema = () => new Map(db.prepare("SELECT name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'").all()
            .map(row => [String(row.name), String(row.sql)]));
        const before = schema();
        db.exec(readFileSync('migrations/' + migration, 'utf8'));
        const after = schema();
        assert.deepEqual([...before].filter(([name, sql]) => after.get(name) !== sql).map(([name]) => name).sort(),
            ['v2_component_definitions', 'v2_physical_component_candidates']);
        assert.deepEqual([...after.keys()].filter(name => !before.has(name)).sort(), [
            'v2_component_void_events', 'v2_component_void_events_apply', 'v2_component_void_events_insert',
            'v2_component_void_events_no_delete', 'v2_component_void_events_no_update',
            'v2_component_voided_at_guard', 'v2_component_voided_at_insert_guard',
            'v2_sleeve_requirement_voided_insert', 'v2_sleeve_requirement_voided_update',
        ]);
        db.prepare('SELECT * FROM d1_quantity_admission').all();
    } finally { db.close(); }
});

test('voiding keeps every record, drops the component from all reads and recomputes completion; restore reverses it', async () => {
    const f = await fixture();
    const good = await f.create('Good'), wrong = await f.create('Wrong');
    await f.count(good);
    assert.notEqual(f.box(), 'complete');
    const counts = () => plain(f.sqlite.prepare('SELECT * FROM v2_copy_components ORDER BY id').all());
    const before = counts();
    assert.deepEqual(await f.change('void', wrong, 1, { reason: ' 誤植 ' }), { id: wrong, revision: 2, voided: true, replayed: false });
    assert.equal(f.box(), 'complete');
    assert.deepEqual(f.transitions(), ['achieved']);
    assert.deepEqual(counts(), before);
    assert.deepEqual((await readBoxCompletionInput(f.db, 2)).definitions.map(row => row.id), [good]);
    assert.deepEqual((await readSleeveWorkflow(f.db, 2, f.secret)).components.map(row => row.id), [good]);
    const [voided] = await readVoidedComponents(f.db, 2);
    assert.deepEqual([voided.id, voided.name, voided.reason, voided.actor, voided.revision], [wrong, 'Wrong', '誤植', 'admin', 2]);

    assert.deepEqual(await f.change('restore', wrong, 2), { id: wrong, revision: 3, voided: false, replayed: false });
    assert.equal(f.box(), 'incomplete');
    assert.deepEqual(f.transitions(), ['achieved', 'lost']);
    assert.deepEqual(await readVoidedComponents(f.db, 2), []);
    await f.count(wrong, 3);
    assert.equal(f.box(), 'complete');
    // A counted component that comes back keeps its count, so completion does not change.
    await f.change('void', wrong, 3);
    await f.change('restore', wrong, 4);
    assert.deepEqual(f.transitions(), ['achieved', 'lost', 'achieved']);
    assert.deepEqual(f.sqlite.prepare('SELECT revision, kind FROM v2_component_void_events ORDER BY revision').all().map(row => row.kind),
        ['void', 'restore', 'void', 'restore']);
});

test('progress ignores voided components and their counts', async () => {
    const f = await fixture();
    const good = await f.create('Good'), wrong = await f.create('Wrong');
    await f.count(good); await f.count(wrong);
    await f.write({ action: 'applicability', definitionId: wrong, definitionRevision: 1, copyId: 3, revision: 0, next: 'not_applicable' });
    await f.change('void', wrong, 1);
    const after = JSON.stringify(await readCollectionProgress(f.db, 2, 'production'));
    const g = await fixture();
    await g.count(await g.create('Good'));
    const expected = JSON.stringify(await readCollectionProgress(g.db, 2, 'production'));
    assert.equal(after, expected);
});

test('a voided photo is neither public nor the cover, the admin photo stays, and restore brings it back', async () => {
    const f = await fixture();
    const wrong = await f.create('Wrong');
    const [full, thumb] = [crypto.randomUUID(), crypto.randomUUID()];
    f.sqlite.exec(`INSERT INTO v2_games(id,bgg_id,primary_name) VALUES(2,99000001,'Photo game');
        UPDATE v2_collection_items SET game_id=2 WHERE id=2;`);
    f.sqlite.prepare(`INSERT INTO v2_component_photos(definition_id,object_key,thumb_key,content_type,width,height,byte_size,is_public)
        VALUES(?,?,?,'image/webp',1,1,1,1)`).run(wrong, full, thumb);
    const store = memoryPhotoStore();
    await store.put(thumb, new Uint8Array([1]).buffer);
    const bindings = { DB: f.db, COMPONENT_PHOTOS: store } as unknown as PhotoBindings;
    const visible = async () => (await handleComponentPhotoRead(new Request('http://localhost/media/components/' + thumb), bindings, thumb, false)).status;
    const cover = async () => (await readCollectionCovers(f.db, [2])).get(2)?.cover_is_component_photo;
    assert.deepEqual([await visible(), await cover()], [200, true]);
    await f.change('void', wrong, 1);
    assert.deepEqual([await visible(), await cover()], [404, false]);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM v2_component_photos').get()?.n, 1);
    await f.change('restore', wrong, 2);
    assert.deepEqual([await visible(), await cover()], [200, true]);
});

test('the workbench gives the same result as if the voided component had never existed', async () => {
    const f = await fixture(), g = await fixture();
    for (const x of [f, g]) await x.count(await x.create('Good'));
    const wrong = await f.create('Wrong');
    await f.count(wrong);
    await f.change('void', wrong, 1);
    const view = async (x: typeof f) => JSON.stringify(await readAdminWorkbench(x.db));
    assert.ok((await view(g)).length > 20);
    assert.equal(await view(f), await view(g));
});

test('voided components refuse counts, edits, applicability and sleeve links', async () => {
    const f = await fixture();
    const wrong = await f.create('Wrong');
    await f.change('void', wrong, 1);
    await assert.rejects(f.count(wrong, 2), /COMPONENT_INELIGIBLE/);
    await assert.rejects(f.write({ action: 'applicability', definitionId: wrong, definitionRevision: 2, copyId: 3, revision: 0, next: 'not_applicable' }), /COMPONENT_INELIGIBLE/);
    await assert.rejects(f.write({ action: 'edit', definitionId: wrong, definitionRevision: 2, name: 'New', type: 'card', unit: 'card' }), /COMPONENT_STATE_CHANGED/);
    assert.throws(() => f.sqlite.prepare('INSERT INTO v2_sleeve_requirements(collection_item_id,component_definition_id,size_id,quantity_sheets) VALUES(2,?,1,5)').run(wrong), /COMPONENT_VOIDED/);
    f.sqlite.exec('INSERT INTO v2_sleeve_requirements(id,collection_item_id,size_id,quantity_sheets) VALUES(90,2,1,5)');
    assert.throws(() => f.sqlite.prepare('UPDATE v2_sleeve_requirements SET component_definition_id=? WHERE id=90').run(wrong), /COMPONENT_VOIDED/);
});

test('sleeve requirements, stale revisions, archived collections and unmanaged definitions block voiding', async () => {
    const f = await fixture();
    const card = await f.create('Card');
    f.sqlite.prepare('INSERT INTO v2_sleeve_requirements(id,collection_item_id,component_definition_id,size_id,quantity_sheets) VALUES(90,2,?,1,5)').run(card);
    await assert.rejects(f.change('void', card, 1), /COMPONENT_HAS_SLEEVES/);
    assert.equal(f.sqlite.prepare('SELECT physical_revision FROM v2_component_definitions WHERE id=?').get(card)?.physical_revision, 1);
    f.sqlite.exec('DELETE FROM v2_sleeve_requirements WHERE id=90');
    await assert.rejects(f.change('void', card, 2), /COMPONENT_STATE_CHANGED/);
    await assert.rejects(f.change('restore', card, 1), /COMPONENT_STATE_CHANGED/);
    await assert.rejects(f.change('void', 999, 1), /COMPONENT_INELIGIBLE/);
    await assert.rejects(f.change('void', 2, 1), /COMPONENT_(STATE_CHANGED|INELIGIBLE)/);
    await assert.rejects(f.change('void', card, 1, { confirmed: false }), /COMPONENT_CONFIRMATION_REQUIRED/);
    await assert.rejects(f.change('void', card, 1, { reason: 'x'.repeat(501) }), /INVALID_COMPONENT_INPUT/);
    await assert.rejects(f.change('void', card, 1, { extra: 1 }), /UNKNOWN_FIELD/);
    f.sqlite.exec("INSERT INTO v2_collection_management(collection_item_id,archived_at) VALUES(2,CURRENT_TIMESTAMP) ON CONFLICT(collection_item_id) DO UPDATE SET archived_at=excluded.archived_at");
    await assert.rejects(f.change('void', card, 1), /COLLECTION_ARCHIVED/);
});

test('a resend returns the first result, and other requests for the same revision conflict', async () => {
    const f = await fixture();
    const card = await f.create('Card');
    await f.change('void', card, 1, { reason: 'same' });
    assert.deepEqual(await f.change('void', card, 1, { reason: 'same' }), { id: card, revision: 2, voided: true, replayed: true });
    await assert.rejects(f.change('void', card, 1, { reason: 'other' }), /COMPONENT_STATE_CHANGED/);
    await assert.rejects(f.write({ action: 'void', definitionId: card, definitionRevision: 1, confirmed: true, reason: 'same' }, 'someone else'), /COMPONENT_STATE_CHANGED/);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM v2_component_void_events').get()?.n, 1);
});

test('an unrelated change between read and write is retried against fresh data', async () => {
    const f = await fixture();
    const good = await f.create('Good'), wrong = await f.create('Wrong');
    let interfered = false;
    const racing = { prepare: f.db.prepare.bind(f.db), batch: async (statements: D1PreparedStatement[]) => {
        // The write batch starts with the event insert; the snapshot read has six statements.
        if (!interfered && statements.length < 6) { interfered = true; await f.count(good); }
        return f.db.batch(statements);
    } } as D1Database;
    const result = await setComponentVoided(racing, f.secret, 'admin', { kind: 'void', definitionId: wrong, definitionRevision: 1, reason: null });
    assert.equal(interfered, true);
    assert.equal(result.replayed, false);
    assert.equal(f.box(), 'complete');
});

test('the database refuses a void without its event and any change to history', async () => {
    const f = await fixture();
    const card = await f.create('Card');
    assert.throws(() => f.sqlite.prepare('UPDATE v2_component_definitions SET voided_at=1 WHERE id=?').run(card), /COMPONENT_VOID_EVENT_REQUIRED/);
    assert.throws(() => f.sqlite.exec("INSERT INTO v2_component_definitions(collection_item_id,component_name,component_type,voided_at) VALUES(2,'x','card',1)"), /COMPONENT_VOID_EVENT_REQUIRED/);
    await f.change('void', card, 1);
    assert.throws(() => f.sqlite.exec("UPDATE v2_component_void_events SET reason='x'"), /COMPONENT_VOID_IMMUTABLE/);
    assert.throws(() => f.sqlite.exec('DELETE FROM v2_component_void_events'), /COMPONENT_VOID_IMMUTABLE/);
    assert.throws(() => f.sqlite.prepare('UPDATE v2_component_definitions SET voided_at=NULL WHERE id=?').run(card), /COMPONENT_VOID_EVENT_REQUIRED/);
});

test('the migration and both actions work on the real D1 engine', async () => {
    const local = await isolatedNotBggD1();
    try {
        await migrateIsolatedD1(local.db);
        await local.db.batch([
            local.db.prepare("INSERT INTO v2_collection_items(id, display_name) VALUES(1, 'Fixture')"),
            local.db.prepare("INSERT INTO v2_owned_copies(id, collection_item_id, seal_status) VALUES(1, 1, 'unsealed')"),
        ]);
        const secret = 'synthetic-void-signing-key-for-local-verification';
        const write = (body: Record<string, unknown>) => writePhysicalComponent(local.db, secret, 'admin', crypto.randomUUID(), body);
        const ids: number[] = [];
        for (const name of ['Good', 'Wrong']) {
            const row = await write({ action: 'create', collectionId: 1, name, type: 'card', unit: 'card', expected: null, confirmed: true });
            assert.ok('id' in row); ids.push(Number(row.id));
        }
        await write({ action: 'count', definitionId: ids[0], definitionRevision: 1, copyId: 1, revision: 0, actual: 1, countedOn: '2026-11-01' });
        await write({ action: 'void', definitionId: ids[1], definitionRevision: 1, confirmed: true });
        const status = () => local.db.prepare('SELECT status FROM v2_box_completion_current').first('status');
        assert.equal(await status(), 'complete');
        await write({ action: 'restore', definitionId: ids[1], definitionRevision: 2, confirmed: true });
        assert.equal(await status(), 'incomplete');
    } finally { await local.dispose(); }
});
