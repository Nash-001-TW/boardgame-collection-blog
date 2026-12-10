import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

const migration = '0035_collection_set_alternatives.sql';
const files = readdirSync('migrations').filter(file => /^\d+.*\.sql$/.test(file) && file <= migration).sort();
const apply = (db: DatabaseSync, file: string) => db.exec(readFileSync('migrations/' + file, 'utf8').replace(/^﻿/, ''));
const plain = (rows: unknown[]) => rows.map(row => ({ ...(row as { name: string }) }));

test('S4-01 applies 0001–0035; 0035 only adds the alternative tables and their guards', () => {
    const db = new DatabaseSync(':memory:');
    try {
        db.exec('PRAGMA foreign_keys = ON');
        assert.equal(files.length, 35);
        assert.equal(files.at(-1), migration);
        for (const file of files.slice(0, -1)) apply(db, file);
        db.exec(`INSERT INTO v2_collection_sets(id, parent_set_id, depth, name) VALUES (1, NULL, 1, 'Root'), (2, NULL, 1, 'Other');
            INSERT INTO v2_collection_set_members(id, set_id, bgg_id) VALUES (1, 1, 1), (2, 1, 2), (3, 1, 3), (4, 2, 4);`);
        const schema = () => plain(db.prepare(`SELECT type, name, tbl_name, sql FROM sqlite_schema
            WHERE name NOT LIKE 'sqlite_%' ORDER BY name`).all());
        const data = () => plain(db.prepare('SELECT * FROM v2_collection_set_members ORDER BY id').all());
        const before = schema(), beforeData = data();
        apply(db, migration);
        const added = schema().filter(row => !before.some(old => JSON.stringify(old) === JSON.stringify(row)));
        assert.deepEqual(schema().filter(row => before.some(old => JSON.stringify(old) === JSON.stringify(row))), before,
            'every existing schema object is unchanged');
        assert.deepEqual(added.map(row => row.name).sort(), [
            'v2_collection_set_alternative_options', 'v2_collection_set_alternative_options_alt',
            'v2_collection_set_alternative_options_delete_guard', 'v2_collection_set_alternative_options_insert_guard',
            'v2_collection_set_alternative_options_update_guard', 'v2_collection_set_alternatives',
            'v2_collection_set_alternatives_insert_guard', 'v2_collection_set_alternatives_set',
            'v2_collection_set_alternatives_update_guard', 'v2_collection_set_members_alternative_guard',
            'v2_collection_set_option_members', 'v2_collection_set_option_members_delete_guard',
            'v2_collection_set_option_members_insert_guard', 'v2_collection_set_option_members_member',
            'v2_collection_set_option_members_update_guard',
        ]);
        assert.deepEqual(data(), beforeData);

        db.exec(`INSERT INTO v2_collection_set_alternatives(id, set_id, name) VALUES (1, 1, '劇本');
            INSERT INTO v2_collection_set_alternative_options(id, alternative_id, label, sort_order) VALUES (1, 1, '舊版', 0), (2, 1, '新版', 1);
            INSERT INTO v2_collection_set_option_members(option_id, member_id) VALUES (1, 1), (1, 2), (2, 3);`);
        // CHECK: names and labels cannot be blank or too long.
        assert.throws(() => db.exec("INSERT INTO v2_collection_set_alternatives(set_id, name) VALUES (1, '   ')"), /CHECK/);
        assert.throws(() => db.exec(`INSERT INTO v2_collection_set_alternatives(set_id, name) VALUES (1, '${'名'.repeat(41)}')`), /CHECK/);
        assert.throws(() => db.exec(`INSERT INTO v2_collection_set_alternative_options(alternative_id, label) VALUES (1, '${'a'.repeat(21)}')`), /CHECK/);
        // SET-Q429: only active direct members of the same set.
        assert.throws(() => db.exec('INSERT INTO v2_collection_set_option_members(option_id, member_id) VALUES (2, 4)'), /SET_MEMBER_INVALID/);
        assert.throws(() => db.exec('INSERT INTO v2_collection_set_option_members(option_id, member_id) VALUES (2, 99)'), /SET_MEMBER_INVALID/);
        assert.throws(() => db.exec('INSERT INTO v2_collection_set_option_members(option_id, member_id) VALUES (1, 1)'), /UNIQUE|PRIMARY/);
        assert.throws(() => db.exec('UPDATE v2_collection_set_option_members SET member_id = 3'), /ALTERNATIVE_IMMUTABLE/);
        assert.throws(() => db.exec("UPDATE v2_collection_set_alternative_options SET label = 'x'"), /ALTERNATIVE_IMMUTABLE/);
        assert.throws(() => db.exec('UPDATE v2_collection_set_alternatives SET set_id = 2 WHERE id = 1'), /ALTERNATIVE_IMMUTABLE/);
        // An option with members cannot be deleted before its members (foreign key).
        assert.throws(() => db.exec('DELETE FROM v2_collection_set_alternative_options WHERE id = 2'), /FOREIGN KEY/);
        // SET-Q436: removing or moving (archiving) a member used by an active alternative is refused.
        assert.throws(() => db.exec("UPDATE v2_collection_set_members SET archived_at = 'now' WHERE id = 1"), /SET_MEMBER_IN_ALTERNATIVE/);
        db.exec("INSERT INTO v2_collection_set_members(id, set_id, bgg_id) VALUES (5, 1, 5); UPDATE v2_collection_set_members SET archived_at = 'now' WHERE id = 5");
        // An archived member cannot join an option.
        assert.throws(() => db.exec('INSERT INTO v2_collection_set_option_members(option_id, member_id) VALUES (2, 5)'), /SET_MEMBER_INVALID/);
        // Editing: an option's members and the option itself can be replaced while active.
        db.exec('DELETE FROM v2_collection_set_option_members WHERE option_id = 2; DELETE FROM v2_collection_set_alternative_options WHERE id = 2;');
        db.exec("INSERT INTO v2_collection_set_alternative_options(id, alternative_id, label) VALUES (3, 1, '新版'); INSERT INTO v2_collection_set_option_members VALUES (3, 3)");

        // Archiving the set archives members with it (allowed) and freezes the alternative.
        db.exec("UPDATE v2_collection_sets SET archived_at = 'archived' WHERE id = 1");
        assert.equal(db.prepare('SELECT count(*) AS n FROM v2_collection_set_members WHERE set_id = 1 AND archived_with_set = 1').get()?.n, 3);
        assert.throws(() => db.exec("INSERT INTO v2_collection_set_alternatives(set_id, name) VALUES (1, 'x')"), /SET_ARCHIVED/);
        assert.throws(() => db.exec("INSERT INTO v2_collection_set_alternative_options(alternative_id, label) VALUES (1, 'x')"), /SET_ARCHIVED/);
        assert.throws(() => db.exec('DELETE FROM v2_collection_set_option_members WHERE option_id = 3'), /ALTERNATIVE_IMMUTABLE/);
        assert.throws(() => db.exec("UPDATE v2_collection_set_alternatives SET name = 'x' WHERE id = 1"), /SET_ARCHIVED/);
        // Restoring brings the members back, and the guard applies again.
        db.exec('UPDATE v2_collection_sets SET archived_at = NULL WHERE id = 1');
        assert.throws(() => db.exec("UPDATE v2_collection_set_members SET archived_at = 'now' WHERE id = 3"), /SET_MEMBER_IN_ALTERNATIVE/);
        // A deleted alternative releases its members and can no longer change.
        db.exec("UPDATE v2_collection_set_alternatives SET archived_at = 'deleted' WHERE id = 1");
        assert.throws(() => db.exec("UPDATE v2_collection_set_alternatives SET name = 'x' WHERE id = 1"), /ALTERNATIVE_IMMUTABLE/);
        assert.throws(() => db.exec('DELETE FROM v2_collection_set_option_members WHERE option_id = 3'), /ALTERNATIVE_IMMUTABLE/);
        db.exec("UPDATE v2_collection_set_members SET archived_at = 'now' WHERE id = 3");

        // Existing guards still hold.
        db.exec(`INSERT INTO v2_collection_set_events(set_id, revision, operation, actor, request_key, request_hash, result_json)
            VALUES (1, 1, 'update', 'test', 'fixture', 'hash', '{"alternative":{"id":1,"op":"delete"}}')`);
        assert.throws(() => db.exec("UPDATE v2_collection_set_events SET actor = 'other'"), /SET_EVENT_IMMUTABLE/);
        assert.throws(() => db.exec(`INSERT INTO v2_collection_set_events(set_id, revision, operation, actor, request_key, request_hash, result_json)
            VALUES (1, 9, 'alternative_save', 'test', 'k', 'h', '{}')`), /CHECK/);
        assert.throws(() => db.exec('INSERT INTO v2_collection_set_members(set_id, bgg_id) VALUES (1, 2)'), /UNIQUE/);
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    } finally { db.close(); }
});
