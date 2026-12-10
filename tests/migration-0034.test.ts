import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

const migration = '0034_collection_set_member_role.sql';
const files = readdirSync('migrations').filter(file => /^\d+.*\.sql$/.test(file) && file <= migration).sort();
const apply = (db: DatabaseSync, file: string) => db.exec(readFileSync('migrations/' + file, 'utf8').replace(/^\uFEFF/, ''));

test('S3-01 applies 0001–0034; 0034 only adds the member role, existing members become required', () => {
    const db = new DatabaseSync(':memory:');
    try {
        assert.equal(files.length, 34);
        assert.equal(files.at(-1), migration);
        for (const file of files.slice(0, -1)) apply(db, file);
        db.exec(`INSERT INTO v2_collection_sets(id, parent_set_id, depth, name) VALUES (1, NULL, 1, 'Root');
            INSERT INTO v2_collection_set_members(id, set_id, bgg_id) VALUES (1, 1, 1), (2, 1, 2);
            INSERT INTO v2_collection_set_events(set_id, revision, operation, actor, request_key, request_hash, result_json)
                VALUES (1, 1, 'create', 'test', 'fixture', 'hash', '{}')`);
        const schema = () => db.prepare(`SELECT type, name, tbl_name, sql FROM sqlite_schema
            WHERE name <> 'v2_collection_set_members' ORDER BY name`).all();
        const columns = () => db.prepare('PRAGMA table_info(v2_collection_set_members)').all() as { name: string }[];
        const baseline = schema(), before = columns();
        apply(db, migration);
        assert.deepEqual(schema(), baseline, 'only the members table definition changes');
        const after = columns();
        assert.deepEqual(after.slice(0, -1).map(row => ({ ...row })), before.map(row => ({ ...row })));
        assert.deepEqual({ ...after.at(-1) }, { cid: before.length, name: 'role', type: 'TEXT', notnull: 1, dflt_value: "'required'", pk: 0 });
        assert.deepEqual(db.prepare('SELECT id, role FROM v2_collection_set_members ORDER BY id').all().map(row => ({ ...row })),
            [{ id: 1, role: 'required' }, { id: 2, role: 'required' }]);
        db.exec("INSERT INTO v2_collection_set_members(set_id, bgg_id) VALUES (1, 3)");
        assert.equal(db.prepare('SELECT role FROM v2_collection_set_members WHERE bgg_id = 3').get()?.role, 'required');
        db.exec("UPDATE v2_collection_set_members SET role = 'optional' WHERE id = 1");
        assert.throws(() => db.exec("UPDATE v2_collection_set_members SET role = 'extra' WHERE id = 1"), /CHECK/);
        assert.throws(() => db.exec("UPDATE v2_collection_set_members SET role = NULL WHERE id = 1"), /NOT NULL/);
        // Existing guards still hold: member uniqueness, archived sets, and the immutable event table.
        assert.throws(() => db.exec('INSERT INTO v2_collection_set_members(set_id, bgg_id) VALUES (1, 1)'), /UNIQUE/);
        assert.throws(() => db.exec("UPDATE v2_collection_set_events SET actor = 'other'"), /SET_EVENT_IMMUTABLE/);
        assert.throws(() => db.exec('DELETE FROM v2_collection_set_events'), /SET_EVENT_IMMUTABLE/);
        assert.throws(() => db.exec(`INSERT INTO v2_collection_set_events(set_id, revision, operation, actor, request_key, request_hash, result_json)
            VALUES (1, 2, 'member_role', 'test', 'other', 'hash', '{}')`), /CHECK/);
        db.exec("UPDATE v2_collection_sets SET archived_at = 'archived' WHERE id = 1");
        assert.throws(() => db.exec('INSERT INTO v2_collection_set_members(set_id, bgg_id) VALUES (1, 4)'), /SET_ARCHIVED/);
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    } finally { db.close(); }
});
