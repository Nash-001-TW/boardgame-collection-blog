import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

const migration = '0033_collection_sets.sql';
const files = readdirSync('migrations').filter(file => /^\d+.*\.sql$/.test(file) && file <= migration).sort();
const apply = (db: DatabaseSync, file: string) => db.exec(readFileSync('migrations/' + file, 'utf8').replace(/^\uFEFF/, ''));

test('S01 applies 0001–0033, with 0033 preserving the previous schema and existing data', () => {
    const db = new DatabaseSync(':memory:');
    try {
        assert.equal(files.length, 33);
        for (const file of files.slice(0, -1)) apply(db, file);
        db.exec("INSERT INTO v2_games(id, primary_name) VALUES (1, 'Existing')");
        const schema = () => db.prepare("SELECT name, sql FROM sqlite_schema WHERE name NOT LIKE '%collection_set%' ORDER BY name").all();
        const baseline = schema();
        apply(db, migration);
        assert.deepEqual(schema(), baseline);
        assert.equal(db.prepare('SELECT primary_name FROM v2_games WHERE id = 1').get()?.primary_name, 'Existing');
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    } finally { db.close(); }
});

test('S02 rejects invalid depth, cycles, archives with active children, duplicate members and invalid identities', () => {
    const db = new DatabaseSync(':memory:');
    try {
        for (const file of files) apply(db, file);
        db.exec(`INSERT INTO v2_collection_sets(id, parent_set_id, depth, name) VALUES
            (1, NULL, 1, 'Root'), (2, 1, 2, 'Child'), (3, 2, 3, 'Leaf'), (4, NULL, 1, 'Other')`);
        assert.throws(() => db.exec("INSERT INTO v2_collection_sets(parent_set_id, depth, name) VALUES(3,4,'Too deep')"), /SET_DEPTH/);
        assert.throws(() => db.exec('UPDATE v2_collection_sets SET parent_set_id = 4, depth = 2 WHERE id = 1'), /SET_DEPTH/);
        assert.throws(() => db.exec('UPDATE v2_collection_sets SET parent_set_id = 3, depth = 2 WHERE id = 1'), /SET_CYCLE/);
        assert.throws(() => db.exec("UPDATE v2_collection_sets SET archived_at = 'today' WHERE id = 1"), /SET_HAS_CHILDREN/);
        db.exec('INSERT INTO v2_collection_set_members(set_id,bgg_id) VALUES(3,1),(4,1)');
        assert.throws(() => db.exec('INSERT INTO v2_collection_set_members(set_id,bgg_id) VALUES(3,1)'), /UNIQUE/);
        assert.throws(() => db.exec('INSERT INTO v2_collection_set_members(set_id,bgg_id,notbgg_seq) VALUES(3,1,1)'), /SET_MEMBER_INVALID|CHECK/);
        assert.throws(() => db.exec('INSERT INTO v2_collection_set_members(set_id,notbgg_seq) VALUES(3,1)'), /SET_MEMBER_INVALID/);
        assert.throws(() => db.exec('UPDATE v2_collection_set_members SET bgg_id = NULL, notbgg_seq = 1 WHERE set_id = 3'), /SET_MEMBER_INVALID/);
        db.exec(`INSERT INTO v2_collection_set_members(set_id,bgg_id,archived_at) VALUES(3,2,'removed');
            UPDATE v2_collection_sets SET archived_at = 'archived' WHERE id IN (3,4)`);
        assert.throws(() => db.exec("INSERT INTO v2_collection_sets(parent_set_id,depth,name) VALUES(4,2,'Invalid')"), /SET_PARENT_ARCHIVED/);
        assert.throws(() => db.exec('INSERT INTO v2_collection_set_members(set_id,bgg_id) VALUES(3,3)'), /SET_ARCHIVED/);
        db.exec('UPDATE v2_collection_sets SET archived_at = NULL WHERE id = 3');
        assert.deepEqual(db.prepare('SELECT bgg_id FROM v2_collection_set_members WHERE set_id = 3 AND archived_at IS NULL').all().map(row => row.bgg_id), [1]);
        db.exec(`INSERT INTO v2_collection_set_events(set_id,revision,operation,actor,request_key,request_hash,result_json)
            VALUES(1,1,'create','test','fixture','hash','{}')`);
        assert.throws(() => db.exec("UPDATE v2_collection_set_events SET actor = 'other'"), /SET_EVENT_IMMUTABLE/);
        assert.throws(() => db.exec('DELETE FROM v2_collection_set_events'), /SET_EVENT_IMMUTABLE/);
        assert.throws(() => db.exec(`INSERT OR REPLACE INTO v2_collection_set_events
            (set_id,revision,operation,actor,request_key,request_hash,result_json)
            VALUES(1,1,'create','other','new-key','hash','{}')`), /SET_EVENT_IMMUTABLE/);
    } finally { db.close(); }
});
