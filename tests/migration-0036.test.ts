import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

const migration = '0036_bgg_sync_ignore.sql';
const files = readdirSync('migrations').filter(file => /^\d+.*\.sql$/.test(file) && file <= migration).sort();
const apply = (db: DatabaseSync, file: string) => db.exec(readFileSync('migrations/' + file, 'utf8').replace(/^\uFEFF/, ''));
const plain = (rows: unknown[]) => rows.map(row => ({ ...(row as object) }));

test('BGG-IGNORE applies 0001–0036; 0036 only adds three nullable columns to bgg_games', () => {
    const db = new DatabaseSync(':memory:');
    try {
        db.exec('PRAGMA foreign_keys = ON');
        assert.equal(files.length, 36);
        assert.equal(files.at(-1), migration);
        for (const file of files.slice(0, -1)) apply(db, file);
        db.exec(`INSERT INTO bgg_games(bgg_id,name,sync_status,last_error_code) VALUES (241734,'Pending','failed','BGG_XML_INVALID')`);
        const others = () => plain(db.prepare(`SELECT type, name, sql FROM sqlite_schema
            WHERE name NOT LIKE 'sqlite_%' AND name != 'bgg_games' ORDER BY name`).all());
        const before = others(), rowBefore = { ...db.prepare('SELECT * FROM bgg_games').get() };
        apply(db, migration);
        assert.deepEqual(others(), before, 'no other schema object changes');
        const columns = plain(db.prepare('PRAGMA table_info(bgg_games)').all()) as { name: string; notnull: number; dflt_value: unknown }[];
        assert.deepEqual(columns.slice(-3).map(c => [c.name, c.notnull, c.dflt_value]),
            [['ignored_at', 0, null], ['ignored_by', 0, null], ['ignored_reason', 0, null]]);
        assert.deepEqual({ ...db.prepare('SELECT * FROM bgg_games').get() },
            { ...rowBefore, ignored_at: null, ignored_by: null, ignored_reason: null }, 'existing rows keep their sync record');
    } finally {
        db.close();
    }
});
