import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { parseBatchPaste, validateBatch } from '../src/lib/component-batch-controller.ts';
import { writePhysicalComponent } from '../src/lib/physical-component-management.ts';
import { physicalSigningKey, physicalSourceMessage, signPhysicalValue } from '../src/lib/physical-component-proof.ts';
import { componentKinds, displayedComponentKind } from '../src/lib/physical-component-values.ts';
import { sqliteD1 } from './helpers/sqlite-d1.ts';

const migration = '0030_component_kinds.sql';
const apply = (db: DatabaseSync, file: string) => db.exec(readFileSync(join('migrations', file), 'utf8').replace(/^\uFEFF/, ''));
function database(through: string) {
    const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true });
    for (const file of readdirSync('migrations').filter(file => file.endsWith('.sql') && file <= through).sort()) {
        apply(db, file);
    }
    return db;
}
const secret = 'synthetic component-kind fixture signing key';
const actor = 'component-kind-fixture';
const card = { action: 'create', collectionId: 1, name: 'Legacy card', type: 'card', unit: 'card', expected: 2, confirmed: true };
const legacyKey = 'legacy-card-create';
const createCollection = (db: DatabaseSync) => db.exec(`
    INSERT INTO v2_collection_items(id,display_name) VALUES(1,'Fixture');
    INSERT INTO v2_owned_copies(id,collection_item_id,seal_status) VALUES(1,1,'unsealed'),(2,1,'unsealed');
`);

async function seedLegacyCard(sql: DatabaseSync) {
    const key = await physicalSigningKey(secret);
    assert.ok(key);
    const scope = String(sql.prepare('SELECT record_scope FROM v2_collection_items WHERE id=1').get()?.record_scope);
    const token = await signPhysicalValue(key, JSON.stringify(['physical-create-key', actor, legacyKey]));
    const data = { name: card.name, type: card.type, unit: card.unit, expected: card.expected };
    const digest = await signPhysicalValue(key, JSON.stringify(['physical-create-request', 1, scope, data]));
    const signature = await signPhysicalValue(key, physicalSourceMessage(token, 1, scope, actor, digest));
    sql.prepare(`INSERT INTO v2_component_definitions
        (id,collection_item_id,component_name,component_type,quantity_unit,expected_quantity,physical_creation_token,physical_revision)
        VALUES(1,1,?,'card','card',2,?,1)`).run(card.name, token);
    sql.prepare(`INSERT INTO v2_physical_component_sources
        (definition_id,collection_item_id,record_scope,creation_token,actor,request_digest,signature)
        VALUES(1,1,?,?,?,?,?)`).run(scope, token, actor, digest, signature);
}

async function correctQuantity(sql: DatabaseSync, definitionId: number, type: string, name: string) {
    const db = sqliteD1(sql);
    const definitionRevision = Number(sql.prepare('SELECT physical_revision FROM v2_component_definitions WHERE id=?').get(definitionId)?.physical_revision);
    const body = { definitionId, definitionRevision, previousExpected: 2, expected: 3, name, type, unit: 'card', reason: 'Fixture correction' };
    const preview = await writePhysicalComponent(db, secret, actor, null, { action: 'quantity-preview', ...body });
    assert.ok('previewToken' in preview);
    const result = await writePhysicalComponent(db, secret, actor, preview.operationId, {
        action: 'quantity-commit', ...body, baseline: preview.baseline, previewToken: preview.previewToken,
    });
    assert.ok('outcome' in result);
    assert.equal(result.outcome, 'COMMITTED');
}

test('K01/K09: fresh migration and populated 0029 migration preserve all existing rows', async () => {
    const fresh = database(migration);
    const sql = database('0029_zzzz.sql');
    try {
        assert.deepEqual(fresh.prepare('SELECT * FROM v2_component_kinds ORDER BY sort_order').all().map(row => ({ ...row })), componentKinds);
        createCollection(sql);
        await seedLegacyCard(sql);
        const db = sqliteD1(sql);
        await writePhysicalComponent(db, secret, actor, 'count-fixture', {
            action: 'count', definitionId: 1, definitionRevision: 1, copyId: 1, revision: 0, actual: 1, countedOn: '2026-01-01',
        });
        await writePhysicalComponent(db, secret, actor, null, {
            action: 'applicability', definitionId: 1, definitionRevision: 1, copyId: 2, revision: 0, next: 'not_applicable',
        });
        await correctQuantity(sql, 1, 'card', card.name);
        sql.exec(`
            INSERT INTO v2_sleeve_sizes(id,width_tenth_mm,height_tenth_mm) VALUES(1,630,880);
            INSERT INTO v2_sleeve_requirements(id,collection_item_id,component_definition_id,size_id,quantity_sheets)
                VALUES(1,1,1,1,2);
            INSERT INTO v2_component_photos(definition_id,object_key,thumb_key,content_type,width,height,byte_size)
                VALUES(1,'synthetic-original','synthetic-thumbnail','image/webp',1,1,1);
        `);
        const tables = sql.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all().map(row => String(row.name));
        const children = tables.filter(table => sql.prepare(`PRAGMA foreign_key_list("${table}")`).all()
            .some(fk => fk.table === 'v2_component_definitions'));
        assert.equal(children.length, 7);
        const snapshot = tables.map(table => {
            const columns = sql.prepare(`PRAGMA table_info("${table}")`).all().map(column => `"${column.name}"`).join(',');
            const query = `SELECT ${columns} FROM "${table}" ORDER BY ${columns}`;
            return { table, query, rows: sql.prepare(query).all() };
        });
        for (const child of children) assert.equal(snapshot.find(row => row.table === child)?.rows.length, 1, child);
        apply(sql, migration);
        for (const { table, query, rows } of snapshot) assert.deepEqual(sql.prepare(query).all(), rows, table);
        assert.deepEqual(sql.prepare('SELECT component_kind FROM v2_component_definitions').all().map(row => row.component_kind), [null]);
        assert.deepEqual(sql.prepare('PRAGMA foreign_key_check').all(), []);
        assert.deepEqual(sql.prepare('SELECT * FROM v2_component_kinds ORDER BY sort_order').all().map(row => ({ ...row })), componentKinds);
        // A pre-migration successful request remains replayable without backfilling its kind.
        assert.deepEqual(await writePhysicalComponent(db, secret, actor, legacyKey, card), { id: 1, replayed: true });
    } finally {
        fresh.close();
        sql.close();
    }
});

test('K02–K06/K11/K12: create and edit, legacy compatibility and quantity correction', async () => {
    const sql = database(migration);
    try {
        createCollection(sql);
        await seedLegacyCard(sql);
        const db = sqliteD1(sql);
        const read = (id: number) => ({ ...sql.prepare(`SELECT id,component_kind,component_type,quantity_unit,expected_quantity
            FROM v2_component_definitions WHERE id=?`).get(id) });
        const ids = new Map<string, number>();
        for (const kind of componentKinds) {
            const result = await writePhysicalComponent(db, secret, actor, 'create-' + kind.code, {
                ...card, name: kind.name_en, type: kind.code, unit: kind.default_unit,
            });
            assert.ok('id' in result);
            ids.set(kind.code, result.id);
            assert.deepEqual(read(result.id), { id: result.id, component_kind: kind.code, component_type: kind.legacy_type,
                quantity_unit: kind.default_unit, expected_quantity: 2 });
        }
        const invalid = { status: 400, message: 'INVALID_COMPONENT_INPUT' };
        await assert.rejects(writePhysicalComponent(db, secret, actor, 'invalid-kind', { ...card, type: 'unknown' }), invalid);
        await assert.rejects(writePhysicalComponent(db, secret, actor, 'invalid-card', { ...card, unit: 'piece' }), invalid);
        assert.throws(() => sql.exec("UPDATE v2_component_definitions SET component_kind='bad' WHERE id=1"), /COMPONENT_KIND_MISMATCH/);
        assert.throws(() => sql.exec("INSERT INTO v2_component_definitions(collection_item_id,component_name,component_type,component_kind) VALUES(1,'Bad','board','playmat')"), /COMPONENT_KIND_MISMATCH/);
        const edit = (definitionId: number, definitionRevision: number, type: string, unit: string, kindChanged?: boolean) =>
            writePhysicalComponent(db, secret, actor, null, {
                action: 'edit', definitionId, definitionRevision, name: 'Edited', type, unit,
                ...(kindChanged === undefined ? {} : { kindChanged }),
            });
        await edit(1, 1, 'card', 'card', false);
        assert.equal(read(1).component_kind, null);
        const mat = ids.get('playmat')!;
        await edit(mat, 1, 'other', 'card');
        assert.equal(read(mat).component_kind, 'playmat');
        // An explicit change to the kind whose code equals the coarse type must be written (review fix).
        const meeple = ids.get('meeple')!;
        await edit(meeple, 1, 'token', 'piece', true);
        assert.equal(read(meeple).component_kind, 'token');
        assert.equal(read(meeple).component_type, 'token');
        // Quantity correction on kinds whose coarse type is booklet/sheet/insert (review fix).
        for (const code of ['rulebook', 'score_pad', 'reference_sheet', 'insert']) {
            const id = ids.get(code)!;
            const kind = componentKinds.find(row => row.code === code)!;
            await correctQuantity(sql, id, kind.legacy_type, kind.name_en);
            assert.deepEqual(read(id), { id, component_kind: code, component_type: kind.legacy_type, quantity_unit: 'card', expected_quantity: 3 });
        }
        await assert.rejects(writePhysicalComponent(db, secret, actor, null, {
            action: 'quantity-preview', definitionId: mat, definitionRevision: 2, name: 'Edited',
            type: 'playmat', unit: 'card', previousExpected: 2, expected: 3, reason: 'Fixture',
        }), invalid);
        await correctQuantity(sql, mat, 'other', 'Edited');
        assert.deepEqual(read(mat), { id: mat, component_kind: 'playmat', component_type: 'other', quantity_unit: 'card', expected_quantity: 3 });

        const other = ids.get('other')!;
        await writePhysicalComponent(db, secret, actor, 'count-other', {
            action: 'count', definitionId: other, definitionRevision: 1, copyId: 1, revision: 0, actual: 1, countedOn: '2026-01-01',
        });
        await edit(other, 1, 'playmat', 'piece', true);
        assert.equal(read(other).component_kind, 'playmat');
        await assert.rejects(edit(other, 2, 'board', 'piece', true), /PHYSICAL_TYPE_IN_USE/);
        assert.equal(sql.prepare('SELECT actual FROM v2_count_events WHERE definition_id=?').get(other)?.actual, 1);
    } finally {
        sql.close();
    }
});

test('K07–K09: legacy fallback and pasted aliases including ambiguous Sheets', () => {
    for (const [legacy, kind] of Object.entries({ booklet: 'rulebook', sheet: 'score_pad', insert: 'insert', card: 'card',
        token: 'token', miniature: 'miniature', tile: 'tile', board: 'board', die: 'die', other: 'other' })) {
        assert.equal(displayedComponentKind(null, legacy).code, kind);
    }
    assert.equal(displayedComponentKind('playmat', 'other').name_zh, '遊戲墊');
    assert.equal(displayedComponentKind('playmat', 'other').name_en, 'Playmats');
    const rows = parseBatchPaste('A\t2\t劇本冊\nB\t2\tPLAYMATS\nC\t2\treference_sheet\nD\t2\tSheets\nE\t2\tUnknown');
    assert.deepEqual(rows.map(row => row.fields.type), ['rulebook', 'playmat', 'reference_sheet', 'Sheets', 'Unknown']);
    assert.deepEqual(validateBatch(rows, { type: 'card', unit: 'card' }, new Set()).rows.map(row => row.errors),
        [[], [], [], ['type'], ['type']]);
});

test('K13: dictionary identity and product SQL write boundary', () => {
    const db = database(migration);
    try {
        assert.throws(() => db.exec("DELETE FROM v2_component_kinds WHERE code='card'"), /COMPONENT_KIND_IMMUTABLE/);
        assert.throws(() => db.exec("UPDATE v2_component_kinds SET code='new' WHERE code='card'"), /COMPONENT_KIND_IMMUTABLE/);
        assert.throws(() => db.exec("UPDATE v2_component_kinds SET legacy_type='other' WHERE code='card'"), /COMPONENT_KIND_IMMUTABLE/);
        assert.throws(() => db.exec("INSERT OR REPLACE INTO v2_component_kinds SELECT * FROM v2_component_kinds WHERE code='card'"), /COMPONENT_KIND_IMMUTABLE/);
        assert.doesNotThrow(() => db.exec("UPDATE v2_component_kinds SET name_en='Card decks' WHERE code='card'"));
        for (const file of readdirSync('src', { recursive: true, encoding: 'utf8' }).filter(file => /\.(?:ts|js|astro|sql)$/.test(file))) {
            assert.doesNotMatch(readFileSync(join('src', file), 'utf8'),
                /\b(?:(?:insert|replace)(?:\s+or\s+\w+)?\s+into|update(?:\s+or\s+\w+)?|delete\s+from)\s+["`\[]?v2_component_kinds\b/i, file);
        }
    } finally {
        db.close();
    }
});
