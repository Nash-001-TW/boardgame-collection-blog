import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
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

import { isolatedNotBggD1, migrateIsolatedD1, migrationStatements } from './helpers/notbgg-local-d1.ts';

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

async function correctQuantity(sql: DatabaseSync, definitionId: number, type: string, name: string, unit = 'card', write = writePhysicalComponent) {
    const db = sqliteD1(sql);
    const definitionRevision = Number(sql.prepare('SELECT physical_revision FROM v2_component_definitions WHERE id=?').get(definitionId)?.physical_revision);
    const body = { definitionId, definitionRevision, previousExpected: 2, expected: 3, name, type, unit, reason: 'Fixture correction' };
    const preview = await write(db, secret, actor, null, { action: 'quantity-preview', ...body });
    assert.ok('previewToken' in preview);
    const result = await write(db, secret, actor, preview.operationId, {
        action: 'quantity-commit', ...body, baseline: preview.baseline, previewToken: preview.previewToken,
    });
    assert.ok('outcome' in result);
    assert.equal(result.outcome, 'COMMITTED');
}

test('K01/K09: fresh migration and populated 0029 migration preserve all existing rows', async () => {
    const fresh = database(migration);
    const sql = database('0029_zzzz.sql');
    try {
        // The current writer reads this 0037 column; the rest of 0037 would change what this 0030 test compares.
        sql.exec('ALTER TABLE v2_component_definitions ADD COLUMN voided_at INTEGER');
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
        sql.exec(`
            INSERT INTO v2_collection_items(id,display_name) VALUES(2,'Second fixture'),(3,'Empty fixture');
            INSERT INTO v2_component_definitions(collection_item_id,component_name,component_type)
            VALUES(1,'Rulebook','booklet'),(2,'Scores','sheet'),(2,'Insert','insert'),(2,'Other','other');
        `);
        const counts = sql.prepare('SELECT collection_item_id, COUNT(*) AS total FROM v2_component_definitions GROUP BY collection_item_id');
        const increments = new Map(counts.all().map(row => [row.collection_item_id, Number(row.total)]));
        const schema = sql.prepare('SELECT name, sql FROM sqlite_schema ORDER BY name');
        const recreated = new Set([
            'v2_physical_component_candidates', 'd1_quantity_admission', 'd1_quantity_definition_guard',
            'd1_quantity_apply', 'd1_quantity_change_admission', 'v2_component_applicability_event_admit',
        ]);
        const objectDefinitions = () => schema.all().filter(row => recreated.has(String(row.name)));
        const beforeObjects = objectDefinitions();
        assert.equal(beforeObjects.length, 6);
        const tables = sql.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all().map(row => String(row.name));
        const children = tables.filter(table => sql.prepare(`PRAGMA foreign_key_list("${table}")`).all()
            .some(fk => fk.table === 'v2_component_definitions'));
        assert.equal(children.length, 7);
        const snapshot = tables.map(table => {
            const columns = sql.prepare(`PRAGMA table_info("${table}")`).all().map(column => `"${column.name}"`).join(',');
            const query = `SELECT ${columns} FROM "${table}" ORDER BY ${columns}`;
            const rows = sql.prepare(query).all();
            return { table, query, rows };
        });
        for (const child of children) assert.equal(snapshot.find(row => row.table === child)?.rows.length, 1, child);
        apply(sql, migration);
        for (const { table, query, rows } of snapshot) {
            if (table === 'v2_component_definitions') {
                for (const row of rows) {
                    if (row.component_type === 'booklet') row.component_type = 'rulebook';
                    if (row.component_type === 'sheet') row.component_type = 'score_pad';
                }
            }
            if (table === 'd1_quantity_collection_generation') {
                for (const row of rows) row.generation = Number(row.generation) + (increments.get(row.collection_id) ?? 0);
            }
            assert.deepEqual(sql.prepare(query).all(), rows, table);
        }
        assert.deepEqual(objectDefinitions(), beforeObjects);
        assert.deepEqual(sql.prepare('PRAGMA foreign_key_check').all(), []);
        assert.equal(sql.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok');
        const savepointSchema = schema.all();
        const savepointRows = snapshot.map(({ query }) => sql.prepare(query).all());
        sql.exec('BEGIN');
        try {
            assert.throws(() => apply(sql, migration), /already exists/);
            assert.deepEqual(schema.all(), savepointSchema);
            assert.deepEqual(snapshot.map(({ query }) => sql.prepare(query).all()), savepointRows);
        } finally {
            sql.exec('ROLLBACK');
        }
        assert.deepEqual(sql.prepare('SELECT * FROM v2_component_kinds ORDER BY sort_order').all().map(row => ({ ...row })), componentKinds);
        // A pre-migration successful request remains replayable with the original request fingerprint.
        assert.deepEqual(await writePhysicalComponent(db, secret, actor, legacyKey, card), { id: 1, replayed: true });
    } finally {
        fresh.close();
        sql.close();
    }
});

test('K02–K06/K12: all kinds create and edit, used-type guards and quantity correction', async () => {
    const sql = database(migration);
    try {
        apply(sql, '0037_component_void.sql');
        createCollection(sql);
        const db = sqliteD1(sql);
        const read = (id: number) => ({ ...sql.prepare(`SELECT id,component_type,quantity_unit,expected_quantity
            FROM v2_component_definitions WHERE id=?`).get(id) });
        const edit = (definitionId: number, definitionRevision: number, type: string, unit: string, name = 'Edited') =>
            writePhysicalComponent(db, secret, actor, null, { action: 'edit', definitionId, definitionRevision, name, type, unit });
        const ids = new Map<string, number>();
        for (const kind of componentKinds) {
            const result = await writePhysicalComponent(db, secret, actor, 'create-' + kind.code, {
                ...card, name: kind.name_en, type: kind.code, unit: kind.default_unit,
            });
            assert.ok('id' in result);
            const expected = { id: result.id, component_type: kind.code, quantity_unit: kind.default_unit, expected_quantity: 2 };
            ids.set(kind.code, result.id);
            assert.deepEqual(read(result.id), expected);
            await edit(result.id, 1, kind.code === 'other' ? 'playmat' : 'other', 'piece');
            await edit(result.id, 2, kind.code, kind.default_unit, kind.name_en);
            assert.deepEqual(read(result.id), expected);
        }
        const invalid = { status: 400, message: 'INVALID_COMPONENT_INPUT' };
        await assert.rejects(writePhysicalComponent(db, secret, actor, 'invalid-kind', { ...card, type: 'unknown' }), invalid);
        await assert.rejects(writePhysicalComponent(db, secret, actor, 'invalid-card', { ...card, unit: 'piece' }), invalid);
        await assert.rejects(edit(ids.get('card')!, 3, 'card', 'piece'), invalid);
        for (const value of ["'bad'", "''", 'NULL']) {
            assert.throws(() => sql.exec(`UPDATE v2_component_definitions SET component_type=${value} WHERE id=1`), /COMPONENT_TYPE_UNKNOWN/);
            assert.throws(() => sql.exec(`INSERT INTO v2_component_definitions(collection_item_id,component_name,component_type)
                VALUES(1,'Bad',${value})`), /COMPONENT_TYPE_UNKNOWN/);
        }
        assert.equal(sql.prepare(`INSERT INTO v2_component_definitions(collection_item_id,component_name)
            VALUES(1,'Default') RETURNING component_type`).get()?.component_type, 'other');

        for (const kind of componentKinds.filter(row => ['playmat', 'rulebook', 'score_pad', 'reference_sheet', 'insert'].includes(row.code))) {
            const id = ids.get(kind.code)!;
            await correctQuantity(sql, id, kind.code, kind.name_en, kind.default_unit);
            assert.deepEqual(read(id), { id, component_type: kind.code, quantity_unit: kind.default_unit, expected_quantity: 3 });
        }
        const other = ids.get('other')!;
        await writePhysicalComponent(db, secret, actor, 'count-other', {
            action: 'count', definitionId: other, definitionRevision: 3, copyId: 1, revision: 0, actual: 1, countedOn: '2026-01-01',
        });
        await edit(other, 3, 'playmat', 'piece');
        assert.equal(read(other).component_type, 'playmat');
        await assert.rejects(edit(other, 4, 'board', 'piece'), /PHYSICAL_TYPE_IN_USE/);
        await assert.rejects(edit(other, 4, 'playmat', 'card'), /PHYSICAL_TYPE_IN_USE/);
        assert.equal(sql.prepare('SELECT actual FROM v2_count_events WHERE definition_id=?').get(other)?.actual, 1);
    } finally {
        sql.close();
    }
});

test('K07–K09: kind labels, unknown fallback and pasted aliases including ambiguous Sheets', () => {
    assert.equal(displayedComponentKind('unknown').code, 'other');
    assert.equal(displayedComponentKind('playmat').name_zh, '遊戲墊');
    assert.equal(displayedComponentKind('playmat').name_en, 'Playmats');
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

test('0030 applies to a populated isolated Miniflare D1 database', async () => {
    const { db, dispose } = await isolatedNotBggD1();
    try {
        await migrateIsolatedD1(db, '0029_zzzz.sql');
        await db.batch([
            db.prepare("INSERT INTO v2_collection_items(id,display_name) VALUES(1,'Fixture')"),
            db.prepare(`INSERT INTO v2_component_definitions(collection_item_id,component_name,component_type)
                VALUES(1,'Book','booklet')`),
        ]);
        await db.batch(migrationStatements(readFileSync(join('migrations', migration), 'utf8')).map(statement => db.prepare(statement)));
        assert.equal(await db.prepare('SELECT component_type FROM v2_component_definitions').first('component_type'), 'rulebook');
        assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results, []);
    } finally {
        await dispose();
    }
});

test('f460dc1 create, edit, count, quantity correction and applicability work on 0030', async () => {
    const gitSource = (file: string) => execFileSync('git', ['show', 'f460dc1:src/lib/' + file], { encoding: 'utf8' });
    const bundle = await build({
        stdin: { contents: gitSource('physical-component-management.ts'), resolveDir: join(process.cwd(), 'src/lib'), loader: 'ts' },
        bundle: true, write: false, platform: 'node', format: 'cjs', packages: 'external',
        define: { 'import.meta.env': 'undefined' },
        plugins: [{
            name: 'legacy-component-values',
            setup(plugin) {
                plugin.onResolve({ filter: /^\.\/physical-component-values$/ }, args =>
                    args.importer === '<stdin>' ? { path: 'physical-component-values.ts', namespace: 'git-fixture' } : undefined);
                plugin.onLoad({ filter: /.*/, namespace: 'git-fixture' }, args =>
                    ({ contents: gitSource(args.path), loader: 'ts' }));
            },
        }],
    });
    const module = { exports: {} };
    new Function('require', 'module', 'exports', bundle.outputFiles[0].text)(createRequire(import.meta.url), module, module.exports);
    const { writePhysicalComponent: write } = module.exports as { writePhysicalComponent: typeof writePhysicalComponent };
    const sql = database(migration);
    try {
        apply(sql, '0037_component_void.sql');
        createCollection(sql);
        const db = sqliteD1(sql);
        const result = await write(db, secret, actor, legacyKey, card);
        assert.ok('id' in result);
        const definitionId = result.id;
        const name = 'Edited legacy card';
        await write(db, secret, actor, null, { action: 'edit', definitionId, definitionRevision: 1, name, type: 'card', unit: 'card' });
        await write(db, secret, actor, 'legacy-count', {
            action: 'count', definitionId, definitionRevision: 2, copyId: 1, revision: 0, actual: 1, countedOn: '2026-01-01',
        });
        await write(db, secret, actor, null, {
            action: 'applicability', definitionId, definitionRevision: 2, copyId: 2, revision: 0, next: 'not_applicable',
        });
        await correctQuantity(sql, definitionId, 'card', name, 'card', write);
        assert.deepEqual({ ...sql.prepare(`SELECT component_name,component_type,expected_quantity
            FROM v2_component_definitions WHERE id=?`).get(definitionId) },
        { component_name: name, component_type: 'card', expected_quantity: 3 });
        assert.equal(sql.prepare('SELECT actual FROM v2_count_events WHERE definition_id=?').get(definitionId)?.actual, 1);
        assert.equal(sql.prepare('SELECT count(*) AS total FROM v2_component_applicability_events WHERE definition_id=?').get(definitionId)?.total, 1);
    } finally {
        sql.close();
    }
});
