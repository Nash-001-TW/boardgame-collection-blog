import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import test from 'node:test';
import { build } from 'esbuild';
import { classifyStoredComponents } from '../src/lib/component-classifier-adapter.ts';
import { writePhysicalComponent } from '../src/lib/physical-component-management.ts';
import { dashboardPreview } from './helpers/admin-dashboard-preview.ts';
import { accessFixture } from './helpers/notbgg-access-fixture.ts';
import { isolatedNotBggD1, migrateIsolatedD1, migrationStatements } from './helpers/notbgg-local-d1.ts';

const adapterPath = 'src/lib/component-classifier-adapter.ts';
// Pin the pre-change HEAD so the comparison remains reproducible after commit.
const baseline = 'bb4fb7c3099e9afffb4b2314c49e4585b5f880e1';
const windowProjection = 'SELECT kind, payload, COUNT(*) OVER () AS total_rows';
const evidencePrefix = 'WITH evidence(kind, payload) AS (';

async function baselineAdapter() {
    const source = execFileSync('git', ['show', baseline + ':' + adapterPath], { encoding: 'utf8' });
    assert.ok(source.includes(windowProjection));
    const bundle = await build({
        stdin: { contents: source, resolveDir: 'src/lib', loader: 'ts' },
        format: 'cjs', platform: 'node', bundle: true, write: false,
    });
    const module = { exports: {} };
    new Function('require', 'module', 'exports', bundle.outputFiles[0].text)(
        createRequire(import.meta.url), module, module.exports,
    );
    return (module.exports as typeof import('../src/lib/component-classifier-adapter.ts')).classifyStoredComponents;
}

function seed(db: D1Database, size: number, insert: string) {
    return db.prepare(`
        WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n < ?)
        ${insert}
    `).bind(size);
}

async function populate(db: D1Database, secret: string) {
    await migrateIsolatedD1(db, '0029_box_completion_events.sql');
    await assert.doesNotReject(async () => db.batch(migrationStatements(await readFile('migrations/0030_component_kinds.sql', 'utf8')).map(sql => db.prepare(sql))));
    await db.batch([
        seed(db, 260, "INSERT INTO v2_collection_items(id, display_name, acquisition_status) SELECT n, 'Collection '||n, 'owned' FROM seq"),
        seed(db, 256, "INSERT INTO collection_items(id, source_key, display_name) SELECT n, 'evr-'||n, 'Legacy '||n FROM seq"),
        seed(db, 178, "INSERT INTO collection_components(id, collection_item_id, component_name, component_type) SELECT n, n, 'Legacy component '||n, 'base' FROM seq"),
        seed(db, 178, `INSERT INTO v2_component_definitions(id, collection_item_id, component_name, notes)
            SELECT n, n+1, 'Definition '||n, json_object('migration','0012','legacy_table','collection_components',
            'legacy_id',n,'legacy_component_type','base') FROM seq`),
        seed(db, 178, `INSERT INTO v2_legacy_id_map(legacy_table, legacy_id, target_table, target_id)
            SELECT 'collection_components', CAST(n AS TEXT), 'v2_component_definitions', n FROM seq`),
        seed(db, 256, `INSERT INTO v2_legacy_id_map(legacy_table, legacy_id, target_table, target_id)
            SELECT 'collection_items', CAST(n AS TEXT), 'v2_collection_items', n+1 FROM seq`),
        db.prepare("INSERT INTO v2_owned_copies(id, collection_item_id, seal_status) VALUES(1,1,'unsealed')"),
    ]);
    const controlled = [];
    for (let index = 1; index <= 21; index++) {
        const component = await writePhysicalComponent(db, secret, 'evr-fixture', 'evr-create-' + index, {
            action: 'create', collectionId: 1, name: 'Controlled ' + index, type: 'token', unit: 'piece',
            expected: 3, confirmed: true,
        });
        controlled.push(component.id);
        await writePhysicalComponent(db, secret, 'evr-fixture', 'evr-seed-count-' + index, {
            action: 'count', definitionId: component.id, definitionRevision: 1, copyId: 1,
            revision: 0, actual: 3, countedOn: '2026-01-01',
        });
    }
    return controlled;
}

function meter(db: D1Database, evidenceSql?: string) {
    let reads = 0;
    const evidence: { kind: string; payload: string }[] = [];
    const measured = (result: D1Result) => {
        assert.equal(typeof result.meta.rows_read, 'number');
        reads += result.meta.rows_read;
    };
    const binding = {
        prepare(sql: string) {
            const isEvidence = sql.includes(evidencePrefix);
            function wrap(statement: D1PreparedStatement): object {
                return {
                    statement,
                    bind: (...args: unknown[]) => wrap(statement.bind(...args)),
                    async all() {
                        const result = await statement.all<{ kind: string; payload: string }>();
                        measured(result);
                        if (isEvidence) evidence.push(...result.results.map(({ kind, payload }) => ({ kind, payload })));
                        return result;
                    },
                    async first(column?: string) {
                        const result = await statement.all<Record<string, unknown>>();
                        measured(result);
                        const row = result.results[0];
                        return row ? (column ? row[column] : row) : null;
                    },
                };
            }
            return wrap(db.prepare(isEvidence && evidenceSql ? evidenceSql : sql));
        },
        async batch(statements: { statement: D1PreparedStatement }[]) {
            const results = await db.batch(statements.map(({ statement }) => statement));
            results.forEach(measured);
            return results;
        },
    } as unknown as D1Database;
    return { binding, evidence, get reads() { return reads; } };
}

test('EVR evidence read budget, R06, count and snapshot limits on isolated D1', async t => {
    const oldClassify = await baselineAdapter();
    const secret = crypto.randomUUID() + crypto.randomUUID();
    const { db, dispose } = await isolatedNotBggD1();
    t.after(dispose);
    const controlled = await populate(db, secret);
    const ids = [...controlled, ...Array.from({ length: 178 }, (_, index) => index + 1)];
    let oldSql = '';
    const old = meter(db);
    const oldResults = await oldClassify({
        prepare(sql) {
            oldSql = sql;
            return old.binding.prepare(sql);
        },
    }, ids, { secret });
    const current = meter(db);
    const newResults = await classifyStoredComponents(current.binding, ids, { secret });
    assert.equal(old.evidence.length, 1327);
    assert.deepEqual(current.evidence, old.evidence);
    assert.deepEqual(newResults, oldResults);
    assert.ok(newResults.slice(0, 21).every(result => result.classification === 'PHYSICAL_COMPONENT'));
    assert.ok(newResults.slice(21).every(result => result.classification === 'LEGACY_PRODUCT'));
    t.diagnostic(`evidence rows_read: ${old.reads} -> ${current.reads}`);
    assert.ok(old.reads >= 4000);
    assert.ok(current.reads <= 1800);

    const auth = await accessFixture();
    t.after(auth.restore);
    const request = new Request('http://localhost/admin/collection/1/components', {
        headers: { 'Cf-Access-Jwt-Assertion': await auth.token() },
    });
    const pages = [];
    for (const sql of [oldSql, undefined]) {
        const page = meter(db, sql);
        const render = await dashboardPreview({ ...auth.bindings, DB: page.binding, PHYSICAL_COMPONENT_SIGNING_KEY: secret });
        const response = await render(request);
        assert.equal(response.status, 200);
        assert.match(await response.text(), /data-box-input/);
        assert.equal(page.evidence.length, 1327);
        pages.push(page.reads);
    }
    t.diagnostic(`R06 page rows_read: ${pages.join(' -> ')}`);
    assert.equal(pages[0] - pages[1], old.reads - current.reads);

    const comparison = await isolatedNotBggD1();
    t.after(comparison.dispose);
    assert.deepEqual(await populate(comparison.db, secret), controlled);
    const oldCount = meter(db, oldSql);
    const newCount = meter(comparison.db);
    const body = { action: 'count' as const, definitionId: controlled[0], definitionRevision: 1, copyId: 1,
        revision: 1, actual: 3, countedOn: '2026-01-02' };
    for (const measured of [oldCount, newCount]) {
        await writePhysicalComponent(measured.binding, secret, 'evr-fixture', 'evr-measured-count', body);
        assert.equal(measured.evidence.length, 1327);
    }
    t.diagnostic(`count rows_read: ${oldCount.reads} -> ${newCount.reads}`);
    assert.equal(oldCount.reads - newCount.reads, old.reads - current.reads);

    await db.batch([
        seed(db, 10000 - current.evidence.length,
            "INSERT INTO collection_items(id, source_key, display_name) SELECT n+1000, 'evr-extra-'||n, 'Extra '||n FROM seq"),
    ]);
    const exact = meter(db);
    const [atLimit] = await classifyStoredComponents(exact.binding, [controlled[0]], { secret });
    assert.equal(exact.evidence.length, 10000);
    assert.equal(atLimit.classification, 'PHYSICAL_COMPONENT');
    await db.prepare("INSERT INTO collection_items(id, source_key, display_name) VALUES(20000,'evr-overflow','Overflow')").run();
    const excess = meter(db);
    const [overLimit] = await classifyStoredComponents(excess.binding, [controlled[0]], { secret });
    assert.equal(excess.evidence.length, 10001);
    assert.equal(overLimit.reason, 'EVIDENCE_UNAVAILABLE');
});
