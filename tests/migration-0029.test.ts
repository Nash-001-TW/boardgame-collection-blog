import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isolatedNotBggD1, migrateIsolatedD1, migrationStatements } from './helpers/notbgg-local-d1.ts';
import { readFile } from 'node:fs/promises';

test('E16: migration is additive and deferred transition FK is enforced at D1 batch commit', async () => {
    const { db, dispose } = await isolatedNotBggD1();
    try {
        await migrateIsolatedD1(db, '0028_collection_game_changes.sql');
        await db.batch([
            db.prepare("INSERT INTO v2_collection_items (id, display_name) VALUES (1, 'Box')"),
            db.prepare("INSERT INTO v2_owned_copies (id, collection_item_id) VALUES (1, 1)"),
            db.prepare("INSERT INTO v2_component_definitions (id, collection_item_id, component_name) VALUES (1, 1, 'Token')"),
            db.prepare("INSERT INTO v2_copy_components (owned_copy_id, component_definition_id, actual_quantity) VALUES (1, 1, 0)"),
        ]);
        const snapshot = async () => [
            (await db.prepare('SELECT * FROM v2_copy_components').all()).results,
            (await db.prepare('SELECT * FROM d1_quantity_collection_generation').all()).results,
        ];
        const before = await snapshot();
        const sql = migrationStatements(await readFile('migrations/0029_box_completion_events.sql', 'utf8'));
        const migrate = () => db.batch(sql.map(statement => db.prepare(statement)));
        await migrate();
        assert.deepEqual(await snapshot(), before);
        await assert.rejects(migrate(), /already exists/i);
        for (const table of ['v2_count_events', 'v2_box_completion_current', 'v2_box_completion_transitions']) {
            assert.equal(await db.prepare('SELECT count(*) FROM ' + table).first('count(*)'), 0);
        }
        const event = db.prepare(`
            INSERT INTO v2_count_events
                (copy_id, definition_id, collection_id, seq, count_revision, actual, counted_on, occurred_at,
                 before_exists, definition_revision, source, actor, request_key, request_hash, transition_seq)
            VALUES (1, 1, 1, 1, 1, 0, '2026-11-01', 1, 0, 1, 'manual', 'tester', 'fixture-key', 'hash', 1)
        `);
        await assert.rejects(db.batch([event]));
        assert.equal(await db.prepare('SELECT count(*) FROM v2_count_events').first('count(*)'), 0);
        await db.batch([event, db.prepare(`
            INSERT INTO v2_box_completion_transitions
                (copy_id, collection_id, seq, kind, occurred_at, n, m, u, reasons, rule_version, source, actor)
            VALUES (1, 1, 1, 'achieved', 1, 1, 1, 0, '[]', 'box-v1', 'manual', 'tester')
        `)]);
        assert.equal(await db.prepare('SELECT transition_seq FROM v2_count_events').first('transition_seq'), 1);
        await db.batch([
            db.prepare("INSERT INTO v2_collection_items(id, display_name) VALUES(2, 'Other')"),
            db.prepare('INSERT INTO v2_owned_copies(id, collection_item_id) VALUES(2,2)'),
            db.prepare(`INSERT INTO v2_box_completion_current(copy_id, collection_id, status, transition_seq, rule_version, generation, decided_at)
                VALUES(1,1,'complete',1,'box-v1','1',1)`),
        ]);
        for (const statement of [
            'UPDATE v2_count_events SET actual=1',
            'DELETE FROM v2_count_events',
            'UPDATE v2_box_completion_transitions SET occurred_at=2',
            'DELETE FROM v2_box_completion_transitions',
            'DELETE FROM v2_box_completion_current',
            "UPDATE v2_box_completion_current SET status='incomplete'",
            `INSERT INTO v2_box_completion_transitions SELECT copy_id, collection_id, 3, 'lost', occurred_at,
                NULL, n, 0, u, '["UNCOUNTED_COMPONENTS"]', rule_version, source, actor FROM v2_box_completion_transitions`,
            `INSERT INTO v2_box_completion_transitions SELECT copy_id, collection_id, 2, kind, occurred_at,
                completed_on, n, m, u, reasons, rule_version, source, actor FROM v2_box_completion_transitions`,
            `INSERT INTO v2_box_completion_transitions SELECT 2, collection_id, 1, kind, occurred_at,
                completed_on, n, m, u, reasons, rule_version, source, actor FROM v2_box_completion_transitions`,
            `INSERT INTO v2_count_events(copy_id, definition_id, collection_id, seq, count_revision, actual, counted_on, occurred_at,
                before_exists, definition_revision, source, actor, request_key, request_hash)
                VALUES (2, 1, 2, 1, 1, 0, '2026-11-01', 1, 0, 1, 'manual', 'tester', 'cross-key', 'hash')`,
        ]) await assert.rejects(db.batch([db.prepare(statement)]), /IMMUTABLE|INVALID/);
    } finally {
        await dispose();
    }
});
