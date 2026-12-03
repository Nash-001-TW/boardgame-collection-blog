import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isolatedNotBggD1, migrateIsolatedD1 } from './helpers/notbgg-local-d1.ts';
import { fixtureInventoryStatements } from './helpers/copy-inventory-fixture.ts';
import { writePhysicalComponent } from '../src/lib/physical-component-management.ts';

const secret = 'synthetic-box-signing-key-for-local-verification';
const actor = 'synthetic-admin';
const createBody = { action: 'create', collectionId: 1, name: 'Token', type: 'token', unit: 'piece', expected: null, confirmed: true };
const countBody = { action: 'count', copyId: 1, definitionRevision: 1, actual: 0, countedOn: '2026-11-01', revision: 0 };

async function fixture() {
    const isolated = await isolatedNotBggD1();
    try {
        const { db } = isolated;
        await migrateIsolatedD1(db);
        await db.batch([
            db.prepare("INSERT INTO v2_collection_items(id, display_name) VALUES(1, 'Fixture')"),
            db.prepare("INSERT INTO v2_owned_copies(id, collection_item_id, seal_status) VALUES(1, 1, 'unsealed')"),
        ]);
        const write = (key: string | null, body: Record<string, unknown>, database = db) =>
            writePhysicalComponent(database, secret, actor, key, body);
        const definition = await write('fixture-create-1', { ...createBody, action: 'create' });
        if (!('id' in definition)) throw new Error('Missing fixture definition');
        return { ...isolated, write, body: { ...countBody, definitionId: definition.id } };
    } catch (error) {
        await isolated.dispose();
        throw error;
    }
}

test('E01–E04/E11/E13: current, previous values, replay and transitions on isolated D1', async () => {
    const { db, write, body, dispose } = await fixture();
    try {
        const first = await write('fixture-count-1', body);
        assert.ok('box' in first);
        assert.equal(first.box.status, 'complete');
        assert.equal((await db.prepare('SELECT status FROM v2_box_completion_current').first())?.status, 'complete');
        const event = await db.prepare('SELECT * FROM v2_count_events').first();
        assert.ok(event);
        assert.equal(event.before_exists, 0);
        assert.equal(event.before_actual, null);
        assert.equal(event.expected, null);
        assert.equal(event.actual, 0);
        assert.deepEqual(await write('fixture-count-1', body), { id: first.id, countedOn: body.countedOn, replayed: true });
        await assert.rejects(write('fixture-count-1', { ...body, actual: 1 }), /IDEMPOTENCY_CONFLICT/);
        const second = await write('fixture-count-2', { ...body, revision: 1, countedOn: '2026-10-20' });
        assert.ok('box' in second);
        assert.equal(second.box.confirmedAt, first.box.confirmedAt);
        const previous = await db.prepare('SELECT * FROM v2_count_events WHERE seq=2').first();
        assert.ok(previous);
        assert.equal(previous.before_exists, 1);
        assert.equal(previous.before_counted_on, body.countedOn);
        const applicability = { action: 'applicability', copyId: 1, definitionId: body.definitionId, definitionRevision: 1 };
        await write(null, { ...applicability, revision: 0, next: 'not_applicable' });
        await write(null, { ...applicability, revision: 1, next: 'applicable' });
        const added = await write('fixture-create-2', { ...createBody, action: 'create' });
        assert.ok('id' in added);
        assert.deepEqual(await write('fixture-create-2', { ...createBody, action: 'create' }), { id: added.id, replayed: true });
        await write('fixture-count-3', { ...body, definitionId: added.id });
        const events = await db.prepare('SELECT kind FROM v2_box_completion_transitions ORDER BY seq').all();
        assert.deepEqual(events.results.map(row => row.kind), ['achieved', 'lost', 'achieved', 'lost', 'achieved']);
    } finally {
        await dispose();
    }
});

function interceptBatch(db: D1Database, intercept: (statements: D1PreparedStatement[]) => Promise<D1Result[]>) {
    return { prepare: db.prepare.bind(db), batch: intercept } as D1Database;
}

const mutationBatch = (statements: D1PreparedStatement[]) =>
    statements.length === 4;

test('E07: failure in each count batch position rolls back on isolated D1', async () => {
    const { db, write, body, dispose } = await fixture();
    try {
        const snapshot = async () => (await db.batch([
            'v2_count_events', 'v2_copy_components', 'v2_box_completion_transitions',
            'v2_box_completion_current', 'd1_quantity_collection_generation',
        ].map(table => db.prepare('SELECT * FROM ' + table)))).map(result => result.results);
        const before = await snapshot();
        for (const index of [0, 1, 2, 3]) {
            let injected = false;
            const fault = interceptBatch(db, async statements => {
                if (!mutationBatch(statements)) return db.batch(statements);
                injected = true;
                const failing = db.prepare('SELECT no_such_column FROM v2_count_events');
                return db.batch(statements.flatMap((statement, position) => position === index ? [statement, failing] : [statement]));
            });
            await assert.rejects(write('fixture-fault-' + index, body, fault), /no_such_column/);
            assert.equal(injected, true);
            assert.deepEqual(await snapshot(), before);
        }
    } finally {
        await dispose();
    }
});

test('E05, E06 and E08–E10: ambiguous response, generation retry and original versions', async () => {
    const { db, write, body, dispose } = await fixture();
    try {
        let attempts = 0;
        const busy = interceptBatch(db, async statements => {
            if (mutationBatch(statements)) {
                attempts++;
                await db.prepare('UPDATE v2_owned_copies SET copy_label = ? WHERE id = 1').bind('Race ' + attempts).run();
            }
            return db.batch(statements);
        });
        await assert.rejects(write('fixture-busy-key', body, busy), /BOX_STATE_BUSY/);
        assert.equal(attempts, 2);
        assert.equal(await db.prepare('SELECT count(*) AS n FROM v2_count_events').first('n'), 0);

        let dropped = false;
        const timeout = interceptBatch(db, async statements => {
            const result = await db.batch(statements);
            if (mutationBatch(statements)) {
                dropped = true;
                throw new Error('Synthetic response dropped after commit');
            }
            return result;
        });
        await assert.rejects(write('fixture-busy-key', body, timeout), /response dropped/);
        assert.equal(dropped, true);
        assert.match(JSON.stringify(await write('fixture-busy-key', body)), /"replayed":true/);
        await assert.rejects(write('fixture-new-key', body), /COMPONENT_STATE_CHANGED/);
        await assert.rejects(writePhysicalComponent(db, secret, 'different-admin', 'fixture-busy-key', body), /IDEMPOTENCY_CONFLICT/);

        const added = await write('fixture-race-create', { ...createBody, action: 'create' });
        assert.ok('id' in added);
        const second = { ...body, definitionId: added.id };
        const concurrent = await Promise.all([write('fixture-race-count', second), write('fixture-race-count', second)]);
        assert.equal(concurrent.filter(result => 'replayed' in result && result.replayed === false).length, 1);
        assert.deepEqual((await db.prepare('SELECT seq FROM v2_count_events ORDER BY seq').all()).results.map(row => row.seq), [1, 2]);

        await db.prepare('UPDATE v2_component_definitions SET physical_revision = physical_revision + 1 WHERE id = ?')
            .bind(body.definitionId).run();
        assert.match(JSON.stringify(await write('fixture-busy-key', body)), /"replayed":true/);
    } finally {
        await dispose();
    }
});

async function fixtureDefinition(write: Awaited<ReturnType<typeof fixture>>['write'], key: string, db?: D1Database) {
    const result = await write(key, { ...createBody, name: key }, db);
    assert.ok('id' in result);
    return result.id;
}

const applicabilityBody = (definitionId: number, next = 'not_applicable', revision = 0) => ({
    action: 'applicability', definitionId, definitionRevision: 1, copyId: 1, next, revision,
});

test('E02/E06: legacy unchecked and missing date captured before replacement; archived replay', async () => {
    const { db, write, body, dispose } = await fixture();
    try {
        await db.prepare(`INSERT INTO v2_copy_components(owned_copy_id, component_definition_id, actual_quantity)
            VALUES (1, ?, NULL)`).bind(body.definitionId).run();
        const saved = await write('legacy-count-key', body);
        const event = await db.prepare(`SELECT before_exists, before_status, before_counted_on, before_actual, before_revision
            FROM v2_count_events`).first();
        assert.deepEqual(event, { before_exists: 1, before_status: 'unchecked', before_counted_on: null,
            before_actual: null, before_revision: 0 });
        await db.prepare("INSERT INTO v2_collection_management(collection_item_id, archived_at) VALUES(1, '2026-11-30')").run();
        assert.ok('id' in saved);
        assert.deepEqual(await write('legacy-count-key', body), { id: saved.id, countedOn: body.countedOn, replayed: true });
    } finally { await dispose(); }
});

test('E08: mutations after count evidence are observed or rejected on isolated D1', async t => {
    for (const kind of ['count', 'applicability', 'create', 'archive']) {
        await t.test(kind, async () => {
            const { db, write, body, dispose } = await fixture();
            try {
                const other = await fixtureDefinition(write, 'race-existing');
                let raced = false;
                const dbWithRace = interceptBatch(db, async statements => {
                    if (statements.length >= 3 && statements.length <= 4 && !raced) {
                        raced = true;
                        if (kind === 'count') await write('race-inner-count', { ...body, definitionId: other });
                        if (kind === 'applicability') await write(null, applicabilityBody(other));
                        if (kind === 'create') await fixtureDefinition(write, 'race-new-component');
                        if (kind === 'archive') await db.prepare("INSERT INTO v2_collection_management(collection_item_id, archived_at) VALUES(1,'2026-11-30')").run();
                    }
                    return db.batch(statements);
                });
                const outer = write('race-outer-count', body, dbWithRace);
                if (kind === 'archive') {
                    await assert.rejects(outer, /COMPONENT_STATE_CHANGED/);
                    assert.equal(await db.prepare('SELECT count(*) AS n FROM v2_count_events').first('n'), 0);
                } else {
                    const result = await outer;
                    assert.ok('box' in result);
                    assert.equal(result.box.status, kind === 'create' ? 'incomplete' : 'complete');
                }
                assert.ok(raced);
            } finally { await dispose(); }
        });
    }
});

test('E09/E10/E11: distinct rows really run concurrently; errors and applicability history preserved', async () => {
    const { db, write, body, dispose } = await fixture();
    try {
        const other = await fixtureDefinition(write, 'parallel-definition');
        await Promise.all([write('parallel-first-count', body), write('parallel-second-count', { ...body, definitionId: other })]);
        assert.deepEqual((await db.prepare('SELECT seq FROM v2_count_events ORDER BY seq').all()).results.map(row => row.seq), [1, 2]);
        await assert.rejects(write('bad-definition-revision', { ...body, revision: 1, definitionRevision: 2 }), /COMPONENT_STATE_CHANGED/);
        await write(null, applicabilityBody(other));
        await assert.rejects(write('excluded-count-key', { ...body, revision: 1, definitionId: other }), /COMPONENT_NOT_APPLICABLE/);
        await assert.rejects(write(null, applicabilityBody(other)), /COMPONENT_STATE_CHANGED/);
        await write(null, applicabilityBody(other, 'applicable', 1));
        assert.deepEqual((await db.prepare('SELECT revision, after_not_applicable FROM v2_component_applicability_events ORDER BY revision').all()).results,
            [{ revision: 1, after_not_applicable: 1 }, { revision: 2, after_not_applicable: 0 }]);
    } finally { await dispose(); }
});

test('E12: create racing first completion rechecks admission on isolated D1', async () => {
    const { db, write, body, dispose } = await fixture();
    try {
        let raced = false;
        const dbWithRace = interceptBatch(db, async statements => {
            if (!raced && statements.length === 2) {
                raced = true;
                await write('race-first-completion', body);
            }
            return db.batch(statements);
        });
        const id = await fixtureDefinition(write, 'racing-create', dbWithRace);
        assert.equal(raced, true);
        assert.deepEqual((await db.prepare('SELECT kind FROM v2_box_completion_transitions ORDER BY seq').all()).results,
            [{ kind: 'achieved' }, { kind: 'lost' }]);
        assert.deepEqual(await write('racing-create', { ...createBody, name: 'racing-create' }), { id, replayed: true });
    } finally { await dispose(); }
});

test('E14: failed input read or unavailable evidence does not write', async () => {
    const { db, write, body, dispose } = await fixture();
    try {
        const fault = interceptBatch(db, async () => { throw new Error('Synthetic snapshot failure'); });
        await assert.rejects(write('bad-snapshot-key', body, fault), /Synthetic snapshot failure/);
        await db.prepare(`WITH RECURSIVE ids(x) AS (VALUES(2) UNION ALL SELECT x+1 FROM ids WHERE x <= 10001)
            INSERT INTO v2_collection_items(id, display_name) SELECT x, 'Synthetic overflow' FROM ids`).run();
        await assert.rejects(write('bad-evidence-key', body), /EVIDENCE_UNAVAILABLE/);
        assert.equal(await db.prepare('SELECT count(*) AS n FROM v2_count_events').first('n'), 0);
    } finally { await dispose(); }
});

test('E07: applicability and create failures in every batch position are atomic', async t => {
    for (const action of ['applicability', 'create']) {
        await t.test(action, async () => {
            const { db, write, body, dispose } = await fixture();
            try {
                await write('fixture-first-count', body);
                const tables = ['v2_component_applicability_events', 'v2_component_definitions', 'v2_physical_component_sources',
                    'v2_box_completion_transitions', 'v2_box_completion_current', 'd1_quantity_collection_generation'];
                const snapshot = async () => (await db.batch(tables.map(table => db.prepare('SELECT * FROM ' + table))))
                    .map(result => result.results);
                const before = await snapshot();
                const length = action === 'create' ? 4 : 3;
                for (let index = 0; index < length; index++) {
                    let injected = false;
                    const fault = interceptBatch(db, async statements => {
                        if (statements.length !== length) return db.batch(statements);
                        injected = true;
                        const failing = db.prepare('SELECT no_such_column FROM v2_count_events');
                        return db.batch(statements.flatMap((statement, position) => position === index ? [statement, failing] : [statement]));
                    });
                    const writeAttempt = action === 'create'
                        ? write('fault-create-key', { ...createBody, name: 'Fault fixture' }, fault)
                        : write(null, applicabilityBody(body.definitionId), fault);
                    await assert.rejects(writeAttempt, /no_such_column/);
                    assert.ok(injected);
                    assert.deepEqual(await snapshot(), before);
                }
            } finally { await dispose(); }
        });
    }
});

test('E12: create updates open, loaned and sealed decisions; retains sold and unknown decisions', async () => {
    const { db, write, body, dispose } = await fixture();
    try {
        await db.prepare(`INSERT INTO v2_owned_copies(id, collection_item_id, seal_status)
            VALUES(2,1,'unsealed'),(3,1,'unsealed'),(4,1,'unsealed'),(5,1,'unsealed')`).run();
        for (const copyId of [1, 2, 3, 4, 5]) await write('multicopy-count-' + copyId, { ...body, copyId });
        // Simulate a pre-0032 unknown copy with a previously complete box decision.
        const guard = await db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'v2_copy_inventory_event_required'").first<string>('sql');
        assert(guard);
        await db.batch([
            ...fixtureInventoryStatements(db, 2, 'loaned'),
            ...fixtureInventoryStatements(db, 3, 'sold'),
            db.prepare('DROP TRIGGER v2_copy_inventory_event_required'),
            db.prepare("UPDATE v2_owned_copies SET inventory_status = 'unknown' WHERE id = 4"),
            db.prepare(guard),
            db.prepare("UPDATE v2_owned_copies SET seal_status = 'sealed' WHERE id = 5"),
        ]);
        await fixtureDefinition(write, 'multicopy-create');
        assert.deepEqual((await db.prepare("SELECT copy_id FROM v2_box_completion_transitions WHERE kind = 'lost' ORDER BY copy_id").all()).results,
            [1, 2, 5].map(copy_id => ({ copy_id })));
    } finally { await dispose(); }
});
