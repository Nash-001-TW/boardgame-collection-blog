import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';
import { build } from 'esbuild';
import { evaluateBoxCompletion, projectBoxCompletionInput, readBoxCompletionInput, type BoxCompletionInput } from '../src/lib/box-completion.ts';
import { classifyStoredComponents } from '../src/lib/component-classifier-adapter.ts';
import { writePhysicalComponent } from '../src/lib/physical-component-management.ts';
import { accessFixture } from './helpers/notbgg-access-fixture.ts';
import { isolatedNotBggD1, migrateIsolatedD1, migrationStatements } from './helpers/notbgg-local-d1.ts';

const base: BoxCompletionInput = {
    archived: false, definitionIds: [1, 2], u: 0,
    copies: [{ id: 1, inventoryStatus: 'in_collection', excluded: [], counts: [
        { definitionId: 1, actual: 0, counted: true, countedOn: '2026-11-02' },
        { definitionId: 2, actual: 3, counted: true, countedOn: '2026-11-01' },
    ] }],
};

test('B01–B06 and B08: same cases through the server module and browser bundle', async () => {
    const client = await build({
        entryPoints: ['src/lib/box-completion.ts'], write: false, bundle: true,
        platform: 'browser', format: 'iife', globalName: 'boxCompletion',
    });
    const evaluateClient: typeof evaluateBoxCompletion = new Function(
        client.outputFiles[0].text + '\nreturn boxCompletion.evaluateBoxCompletion;',
    )();
    function check(change: (input: BoxCompletionInput) => void, expected: Partial<ReturnType<typeof evaluateBoxCompletion>[number]>) {
        const input = structuredClone(base);
        change(input);
        const server = evaluateBoxCompletion(input);
        assert.deepEqual(evaluateClient(JSON.parse(JSON.stringify(input))), server);
        for (const field of Object.keys(expected) as (keyof typeof expected)[]) {
            assert.deepEqual(server[0][field], expected[field], field);
        }
    }
    check(() => {}, { status: 'complete', n: 2, m: 2, u: 0, completedOn: '2026-11-02', confirmedAt: null, ruleVersion: 'box-v1', reasons: [] });
    check(input => { input.copies[0].counts[1].actual = null; }, { status: 'incomplete', m: 1, completedOn: null });
    check(input => { input.copies[0].counts[1].counted = false; }, { m: 1 });
    for (const actual of [-1, 1.5]) check(input => { input.copies[0].counts[1].actual = actual; }, { m: 1 });
    check(input => { input.copies[0].excluded = [1]; }, { n: 1, m: 1, completedOn: '2026-11-01' });
    check(input => { input.copies[0].excluded = [1, 2]; }, { n: 0, m: 0, status: 'no_applicable_components' });
    check(input => { input.u = 2; }, { status: 'unverified', u: 2, completedOn: null });
    for (const inventoryStatus of ['sold', 'gifted_away', 'lost']) {
        check(input => { input.copies[0].inventoryStatus = inventoryStatus; }, { status: 'not_in_scope' });
    }
    check(input => { input.copies[0].inventoryStatus = 'unknown'; }, { status: 'not_in_scope', inventoryUnknown: true });
    check(input => { input.copies[0].inventoryStatus = 'loaned'; }, { status: 'complete' });
    check(input => {
        input.archived = true;
        input.copies[0].inventoryStatus = 'sold';
        input.copies[0].excluded = [1, 2];
        input.u = 1;
    }, { status: 'archived', reasons: ['COLLECTION_ARCHIVED', 'NOT_IN_SCOPE', 'NO_APPLICABLE_COMPONENTS', 'UNVERIFIED_DEFINITIONS'] });
    check(input => { input.copies[0].counts[0].countedOn = null; }, { status: 'complete', completedOn: null });
});

test('B04 and B07: classification projection rejects unavailable evidence and missing rows', async () => {
    const rows = { definitions: [1, 2, 3, 4].map(id => ({ id })), copies: [], counts: [], exclusions: [] };
    const classifications: Parameters<typeof projectBoxCompletionInput>[1] = new Map([
        [1, { definitionId: 1, classification: 'PHYSICAL_COMPONENT', canUseForInventory: true, reason: 'confirmed' }],
        [2, { definitionId: 2, classification: 'LEGACY_PRODUCT', canUseForInventory: false, reason: 'legacy' }],
        [3, { definitionId: 3, classification: 'UNKNOWN', canUseForInventory: false, reason: 'unknown' }],
        [4, { definitionId: 4, classification: 'PHYSICAL_COMPONENT', canUseForInventory: false, reason: 'conflict' }],
    ]);
    assert.deepEqual(projectBoxCompletionInput(rows, classifications, false, new Set()), {
        archived: false, definitionIds: [1], u: 2, copies: [],
    });
    const unavailable = new Map(classifications);
    unavailable.set(1, { ...classifications.get(1)!, reason: 'EVIDENCE_UNAVAILABLE' });
    assert.throws(() => projectBoxCompletionInput(rows, unavailable, false, new Set()), /classification unavailable/);
    unavailable.delete(1);
    assert.throws(() => projectBoxCompletionInput(rows, unavailable, false, new Set()), /classification unavailable/);
});

const panelPath = 'src/components/admin/PhysicalComponentsPanel.astro';
const baseline = '6070e5620a0e5c160fbe57a328c8c0288dd1a2cf';
const c1Baseline = '39ac88c40e2a0649b0fe6cf43287efe546772e2c';

// Compile the same route twice, substituting only the baseline panel in memory.
async function pageRenderer(bindings: Record<string, unknown>, panel: string) {
    const helper = 'tests/helpers/admin-dashboard-preview.ts';
    const source = await readFile(helper, 'utf8');
    const needle = "transform(await readFile(args.path, 'utf8'),";
    assert.ok(source.includes(needle));
    const compiled = await build({
        stdin: {
            sourcefile: helper, resolveDir: 'tests/helpers', loader: 'ts',
            contents: source.replace(needle, `transform(args.path.replaceAll('\\\\', '/').endsWith(${JSON.stringify(panelPath)})
                ? ${JSON.stringify(panel)} : await readFile(args.path, 'utf8'),`),
        },
        format: 'cjs', platform: 'node', bundle: true, packages: 'external', write: false,
        define: { 'import.meta.url': JSON.stringify(new URL('./helpers/admin-dashboard-preview.ts', import.meta.url).href) },
    });
    const module = { exports: {} };
    new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(
        createRequire(import.meta.url), module, module.exports,
    );
    return (module.exports as typeof import('./helpers/admin-dashboard-preview.ts')).dashboardPreview(bindings);
}

test('B07, B14 and B15: isolated Miniflare page and rows_read before/after', async () => {
    const { db, dispose } = await isolatedNotBggD1();
    const auth = await accessFixture();
    try {
        await migrateIsolatedD1(db, '0029_box_completion_events.sql');
        await db.batch(migrationStatements(readFileSync('migrations/0037_component_void.sql', 'utf8')).map(sql => db.prepare(sql)));
        await db.batch([
            db.prepare("INSERT INTO v2_collection_items(id,display_name,acquisition_status) VALUES(1,'Synthetic <box>','owned')"),
            db.prepare("INSERT INTO v2_owned_copies(id,collection_item_id,copy_label,seal_status) VALUES(1,1,'Open','unsealed'),(2,1,'Sealed','sealed')"),
            db.prepare("INSERT INTO v2_component_definitions(id,collection_item_id,component_name,component_type) VALUES(1,1,'Unknown','card')"),
        ]);
        const secret = crypto.randomUUID() + crypto.randomUUID();
        const component = await writePhysicalComponent(db, secret, 'PRIVATE_ACTOR', 'synthetic-box-create', {
            action: 'create', collectionId: 1, name: 'Synthetic </script> card', type: 'card', unit: 'card', expected: 3, confirmed: true,
        });
        await writePhysicalComponent(db, secret, 'PRIVATE_ACTOR', 'fixture-box-initial', {
            action: 'count', definitionId: component.id, definitionRevision: 1, copyId: 1,
            revision: 0, actual: 0, countedOn: '2026-01-01',
        });
        const rows = await readBoxCompletionInput(db, 1);
        const classified = await classifyStoredComponents(db, rows.definitions.map(row => row.id), { secret });
        const input = projectBoxCompletionInput(rows, new Map(classified.map(row => [row.definitionId, row])), false, new Set([1, 2]));
        assert.deepEqual(evaluateBoxCompletion(input).map(({ n, m, u }) => [n, m, u]), [[1, 1, 1], [1, 0, 1]]);

        let reads = 0;
        let classifications = 0;
        let useHistoricalEvidenceProjection = false;
        let fail: 'progress' | 'evidence' | undefined;
        const measured = (result: D1Result) => {
            assert.equal(typeof result.meta.rows_read, 'number');
            reads += result.meta.rows_read;
        };
        const meteredDb = {
            prepare(sql: string) {
                const isEvidence = sql.includes('WITH evidence(kind, payload) AS (');
                // Keep the adopted B15/E18 percentages on their historical SQL baseline.
                const measuredSql = isEvidence && useHistoricalEvidenceProjection
                    ? sql.replace('SELECT kind, payload', 'SELECT kind, payload, COUNT(*) OVER () AS total_rows')
                    : sql;
                function wrap(statement: D1PreparedStatement): D1PreparedStatement {
                    return {
                        statement,
                        bind: (...args: unknown[]) => wrap(statement.bind(...args)),
                        async all() {
                            if (isEvidence) {
                                classifications++;
                                if (fail === 'evidence') throw new Error('Injected evidence failure');
                            }
                            const result = await statement.all();
                            measured(result);
                            return result;
                        },
                        async first(column?: string) {
                            const result = await statement.all<Record<string, unknown>>();
                            measured(result);
                            const row = result.results[0];
                            return row ? (column ? row[column] : row) : null;
                        },
                    } as unknown as D1PreparedStatement;
                }
                return wrap(db.prepare(measuredSql));
            },
            async batch(statements: { statement: D1PreparedStatement }[]) {
                if (fail === 'progress') throw new Error('Injected progress failure');
                const results = await db.batch(statements.map(item => item.statement));
                results.forEach(measured);
                return results;
            },
        };
        const bindings = { ...auth.bindings, PHYSICAL_COMPONENT_SIGNING_KEY: secret, DB: meteredDb };
        const request = new Request('http://localhost/admin/collection/1/components', {
            headers: { 'Cf-Access-Jwt-Assertion': await auth.token() },
        });
        const before = await pageRenderer(bindings, execFileSync('git', ['show', `${baseline}:${panelPath}`], { encoding: 'utf8' }));
        const after = await pageRenderer(bindings, await readFile(panelPath, 'utf8'));
        async function measure(label: string, enforceBudget: boolean) {
            reads = classifications = 0;
            const previous = await before(request);
            assert.equal(previous.status, 200);
            const beforeRows = reads;
            const beforeClassifications = classifications;
            reads = classifications = 0;
            const current = await after(request);
            assert.equal(current.status, 200);
            const delta = reads - beforeRows;
            const percent = delta / beforeRows * 100;
            console.log(`B15 ${label} rows_read: ${beforeRows} -> ${reads}, +${delta} (${percent.toFixed(2)}%); classification: ${beforeClassifications} -> ${classifications}`);
            assert.equal(beforeClassifications, 1);
            assert.equal(classifications, 1);
            if (enforceBudget) {
                assert.ok(beforeRows >= 3500, 'B15 requires a production-scale baseline');
                assert.ok(delta <= 300 && percent <= 10, 'B15 exceeded the adopted read budget');
            }
            return current;
        }
        const current = await measure('tiny fixture (record only)', false);
        const html = await current.text();
        const embedded = html.match(/<script[^>]*data-box-input[^>]*>(.*?)<\/script>/s)?.[1];
        assert.ok(embedded);
        assert.doesNotMatch(embedded, /<|token|signature|notes|actor|evidence|PRIVATE_ACTOR/i);
        assert.match(html, /Synthetic &lt;\/script&gt; card/);
        assert.deepEqual(JSON.parse(embedded).copies.map((copy: { id: number }) => copy.id), [1]);
        for (const failure of ['progress', 'evidence'] as const) {
            fail = failure;
            const response = await after(request);
            assert.equal(response.status, 200);
            const body = await response.text();
            assert.match(body, /整盒進度暫時無法取得/);
            assert.doesNotMatch(body, /<script[^>]*data-box-input/);
            assert.match(body, /data-count-list/);
        }
        fail = undefined;
        const seed = (count: number, insert: string) => db.prepare(`
            WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n < ?)
            ${insert}
        `).bind(count);
        await db.batch([
            seed(264, "INSERT INTO v2_collection_items(id,display_name,acquisition_status) SELECT n+1,'Extra collection '||n,'owned' FROM seq"),
            seed(178, "INSERT INTO v2_component_definitions(collection_item_id,component_name) SELECT n+1,'Extra component '||n FROM seq"),
            seed(264, "INSERT INTO v2_owned_copies(collection_item_id,seal_status) SELECT n+1,'unsealed' FROM seq"),
            seed(256, "INSERT INTO collection_items(id,source_key,display_name) SELECT n,'extra-'||n,'Legacy collection '||n FROM seq"),
            seed(434, `INSERT INTO v2_legacy_id_map(legacy_table,legacy_id,target_table,target_id)
                SELECT 'collection_items',CAST(n AS TEXT),'v2_collection_items',2+(n-1)%264 FROM seq`),
        ]);
        const c1 = await pageRenderer(bindings, execFileSync('git', ['show', c1Baseline + ':' + panelPath], { encoding: 'utf8' }));
        const c1WriterSource = execFileSync('git', ['show', c1Baseline + ':src/lib/physical-component-management.ts'], { encoding: 'utf8' });
        const c1ApplicabilitySource = execFileSync('git', ['show', c1Baseline + ':src/lib/component-applicability.ts'], { encoding: 'utf8' });
        // The historical writer must also use its own constants (CT replaced the old seven-type constant).
        const c1ValuesSource = execFileSync('git', ['show', c1Baseline + ':src/lib/physical-component-values.ts'], { encoding: 'utf8' });
        const c1WriterBundle = await build({
            stdin: { contents: c1WriterSource, loader: 'ts', resolveDir: 'src/lib' },
            plugins: [{ name: 'c1-applicability', setup(bundle) {
                bundle.onLoad({ filter: /[\\/]component-applicability\.ts$/ }, () => ({
                    contents: c1ApplicabilitySource, loader: 'ts',
                }));
                bundle.onLoad({ filter: /[\\/]physical-component-values\.ts$/ }, () => ({
                    contents: c1ValuesSource, loader: 'ts',
                }));
            } }],
            format: 'cjs', platform: 'node', bundle: true, packages: 'external', write: false,
        });
        const c1Module = { exports: {} };
        new Function('require', 'module', 'exports', c1WriterBundle.outputFiles[0].text)(
            createRequire(import.meta.url), c1Module, c1Module.exports,
        );
        const legacyWrite = (c1Module.exports as { writePhysicalComponent: typeof writePhysicalComponent }).writePhysicalComponent;
        async function measureC2(definitionId: number, size: number) {
            const meter = meteredDb as unknown as D1Database;
            reads = classifications = 0;
            assert.equal((await c1(request)).status, 200);
            const pageBefore = reads;
            assert.equal(classifications, 1);
            reads = classifications = 0;
            const page = await after(request);
            assert.equal(page.status, 200);
            const pageAfter = reads;
            assert.equal(classifications, 1);
            const markup = await page.text();
            assert.match(markup, /系統確認時間：\d/);
            const history = markup.match(/<details[^>]*data-box-history[^>]*>[\s\S]*?<\/details>/)?.[0] ?? '';
            assert.equal((history.match(/<li(?:>|\s)/g) ?? []).length, 40);
            const body = { action: 'count' as const, definitionId, definitionRevision: 1, copyId: 1,
                revision: 1, actual: 3, countedOn: '2026-01-01' };
            reads = classifications = 0;
            await legacyWrite(meter, secret, 'PRIVATE_ACTOR', null, body);
            const countBefore = reads;
            assert.equal(classifications, 1);
            reads = classifications = 0;
            await writePhysicalComponent(meter, secret, 'PRIVATE_ACTOR', 'e18-count-' + size, { ...body, revision: 2 });
            const countAfter = reads;
            assert.equal(classifications, 1);
            for (const [name, initial, final] of [
                ['page', pageBefore, pageAfter], ['count', countBefore, countAfter],
            ] as const) {
                const delta = final - initial;
                const percent = 100 * delta / initial;
                console.log(`E18 ${size} components ${name}: ${initial} -> ${final} rows_read, +${delta} (${percent.toFixed(2)}%); classification 1 -> 1`);
                assert.ok(delta <= 300 && percent <= 10, 'E18 exceeded the adopted read budget');
            }
        }
        await db.prepare("DELETE FROM v2_component_definitions WHERE id = 1").run();
        for (let index = 1; index <= 60; index++) {
            const managed = await writePhysicalComponent(db, secret, 'PRIVATE_ACTOR', 'b15-create-' + index, {
                action: 'create', collectionId: 1, name: 'Managed component ' + index, type: 'token', unit: 'piece',
                expected: 3, confirmed: true,
            });
            await writePhysicalComponent(db, secret, 'PRIVATE_ACTOR', 'fixture-box-count-' + index, {
                action: 'count', definitionId: managed.id, definitionRevision: 1, copyId: 1,
                revision: 0, actual: 3, countedOn: '2026-01-01',
            });
            if (index === 20 || index === 60) {
                useHistoricalEvidenceProjection = true;
                await measure(`${index + 1} managed components`, true);
                await measureC2(managed.id, index + 1);
                useHistoricalEvidenceProjection = false;
            }
        }

        // The C1 writer runs unchanged against the upgraded schema.
        const legacyDefinition = await legacyWrite(db, secret, 'PRIVATE_ACTOR', 'legacy-create-after-0029', {
            action: 'create', collectionId: 1, name: 'Legacy managed component', type: 'token', unit: 'piece',
            expected: 1, confirmed: true,
        });
        assert.ok('id' in legacyDefinition);
        await legacyWrite(db, secret, 'PRIVATE_ACTOR', null, { action: 'applicability', definitionId: legacyDefinition.id,
            definitionRevision: 1, copyId: 1, revision: 0, next: 'not_applicable' });
        await legacyWrite(db, secret, 'PRIVATE_ACTOR', null, { action: 'applicability', definitionId: legacyDefinition.id,
            definitionRevision: 1, copyId: 1, revision: 1, next: 'applicable' });
        await legacyWrite(db, secret, 'PRIVATE_ACTOR', null, { action: 'count', definitionId: legacyDefinition.id,
            definitionRevision: 1, copyId: 1, revision: 0, actual: 1, countedOn: '2026-01-01' });
        assert.equal(await db.prepare('SELECT actual_quantity FROM v2_copy_components WHERE component_definition_id = ?')
            .bind(legacyDefinition.id).first('actual_quantity'), 1);
        assert.equal(await db.prepare('SELECT count(*) AS n FROM v2_component_applicability_events WHERE definition_id = ?')
            .bind(legacyDefinition.id).first('n'), 2);
        assert.equal(await db.prepare('SELECT count(*) AS n FROM v2_count_events WHERE definition_id = ?')
            .bind(legacyDefinition.id).first('n'), 0);
        console.log('E17 C1 create, applicability and count work after 0029');

        await db.batch([
            db.prepare("INSERT INTO v2_collection_items(id,display_name,acquisition_status) VALUES(299,'Unmanaged only','owned')"),
            db.prepare("INSERT INTO v2_owned_copies(id,collection_item_id,seal_status) VALUES(299,299,'sealed')"),
            db.prepare("INSERT INTO v2_component_definitions(collection_item_id,component_name) VALUES(299,'Unmanaged component')"),
        ]);
        const unmanagedRequest = new Request('http://localhost/admin/collection/299/components', { headers: request.headers });
        reads = classifications = 0;
        assert.equal((await before(unmanagedRequest)).status, 200);
        assert.equal(classifications, 0);
        const originalSealedRows = reads;
        reads = classifications = 0;
        const sealed = await after(unmanagedRequest);
        assert.equal(sealed.status, 200);
        assert.doesNotMatch(await sealed.text(), /<section data-box-progress/);
        assert.equal(classifications, 0, 'no countable copy and no managed definitions skip evidence');
        console.log(`Unmanaged-only page without a countable copy: ${originalSealedRows} -> ${reads} rows_read; evidence 0 -> ${classifications}`);
        await db.prepare("UPDATE v2_owned_copies SET seal_status='unsealed' WHERE id=299").run();
        classifications = 0;
        const unsealed = await after(unmanagedRequest);
        assert.equal(unsealed.status, 200);
        assert.match(await unsealed.text(), /另有 1 個組件定義待確認/);
        assert.equal(classifications, 1, 'a countable copy needs one evidence query for U');

        await db.batch([
            db.prepare("INSERT INTO v2_collection_items(id,display_name,acquisition_status) VALUES(300,'Status fixture','owned')"),
            db.prepare(`INSERT INTO v2_owned_copies(id,collection_item_id,seal_status) VALUES
                (301,300,'unsealed'),(302,300,'unsealed'),(303,300,'sealed'),(304,300,'unsealed')`),
        ]);
        const managed = await writePhysicalComponent(db, secret, 'PRIVATE_ACTOR', 'status-create', {
            action: 'create', collectionId: 300, name: 'Counted component', type: 'token', unit: 'piece',
            expected: 3, confirmed: true,
        });
        await db.batch(['unchecked', 'needs_review', 'checked', 'checked'].map((status, index) =>
            db.prepare(`INSERT INTO v2_copy_components(owned_copy_id,component_definition_id,actual_quantity,inspection_status,last_checked_at,counted_on)
                VALUES(?,?,0,?,'2026-01-03',?)`).bind(index + 301, managed.id, status, index === 3 ? null : '2026-01-02')));
        const statusRows = await readBoxCompletionInput(db, 300);
        const statusClassified = await classifyStoredComponents(db, [managed.id], { secret });
        const statusInput = projectBoxCompletionInput(statusRows, new Map(statusClassified.map(row => [row.definitionId, row])),
            false, new Set([301, 302, 303, 304]));
        assert.deepEqual(statusRows.counts.map(row => row.inspection_status), ['unchecked', 'needs_review', 'checked', 'checked']);
        assert.deepEqual(evaluateBoxCompletion(statusInput).map(({ copyId, status, m, completedOn }) => [copyId, status, m, completedOn]), [
            [301, 'incomplete', 0, null], [302, 'incomplete', 0, null], [303, 'complete', 1, '2026-01-02'], [304, 'complete', 1, null],
        ]);
        for (const [language, wording] of [['zh-TW', '完成日期：未記錄'], ['en', 'Completion date: Not recorded']]) {
            const response = await after(new Request('http://localhost/admin/collection/300/components?copy=304&lang=' + language, {
                headers: request.headers,
            }));
            assert.equal(response.status, 200);
            const line = (await response.text()).match(/<p data-box-dates[^>]*>[^<]+<\/p>/)?.[0] ?? '';
            assert.ok(line.includes(wording), line);
            assert.doesNotMatch(line, /hidden|2026-01-03/);
        }
    } finally {
        auth.restore();
        await dispose();
    }
});
