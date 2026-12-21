import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { transform } from 'esbuild';
import { readSeriesSpending } from '../src/lib/series-spending.ts';
import { isolatedNotBggD1, migrateIsolatedD1 } from './helpers/notbgg-local-d1.ts';

// Pin the pre-change commit so the comparison stays meaningful after this change is committed.
const baseline = '5138d393fd739004dcc7437637b0560bb609510c';

async function loadBaseline() {
    const source = execFileSync('git', ['show', `${baseline}:src/lib/series-spending.ts`], { encoding: 'utf8' });
    const { code } = await transform(source, { loader: 'ts', format: 'esm' });
    const module = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
    return module.readSeriesSpending as typeof readSeriesSpending;
}

function measured(db: D1Database) {
    const reads: number[] = [];
    return {
        reads,
        db: {
            prepare: (sql: string) => db.prepare(sql),
            batch: async (statements: D1PreparedStatement[]) => {
                const results = await db.batch(statements);
                for (const result of results) {
                    assert.ok(Number.isSafeInteger(result.meta.rows_read));
                    reads.push(result.meta.rows_read);
                }
                return results;
            },
        } as unknown as D1Database,
    };
}

test('series relation lookups return the same result without scanning every relation per collection', async t => {
    const { db, dispose } = await isolatedNotBggD1();
    t.after(dispose);
    await migrateIsolatedD1(db);
    const numbers = (count: number) =>
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<${count})`;
    // 300 collections in families of ten: each base has nine related items, linked in both directions.
    const related = `(i-1)%10<>0`;
    const head = `i-(i-1)%10`;
    const type = `CASE (i-1)%10 WHEN 1 THEN 'expansion_of' WHEN 2 THEN 'accessory_for' ELSE 'same_series' END`;
    const flipped = `(i-1)%10>5`;
    await db.batch([
        db.prepare(`INSERT INTO v2_games(id,primary_name) ${numbers(300)} SELECT i,'Game '||i FROM n`),
        db.prepare(`INSERT INTO v2_collection_items(id,game_id,display_name) ${numbers(300)} SELECT i,i,'Item '||i FROM n`),
        ...[['v2_game_relations', 'source_game_id', 'target_game_id'],
            ['v2_collection_relations', 'source_item_id', 'target_item_id']].map(([table, source, target]) =>
            db.prepare(`INSERT INTO ${table}(${source},${target},relation_type) ${numbers(300)}
                SELECT CASE WHEN ${flipped} THEN ${head} ELSE i END,CASE WHEN ${flipped} THEN i ELSE ${head} END,${type}
                FROM n WHERE ${related}`)),
        db.prepare(`UPDATE v2_game_relations SET archived_at='2026-01-01' WHERE source_game_id=14`),
        db.prepare(`UPDATE v2_collection_relations SET archived_at='2026-01-01' WHERE source_item_id IN (14,15)`),
    ]);

    const before = measured(db);
    const after = measured(db);
    const readBaseline = await loadBaseline();
    // Base, expansion, accessory, archived edges, both directions, and the last family.
    for (const id of [1, 2, 3, 11, 12, 14, 15, 18, 291, 300, 999]) {
        before.reads.length = after.reads.length = 0;
        const expected = await readBaseline(before.db, id);
        const actual = await readSeriesSpending(after.db, id);
        assert.deepEqual(actual, expected, `collection ${id}`);
        if (id === 999) continue;
        assert.equal(actual.status, 'ready');
        const total = (rows: number[]) => rows.reduce((sum, row) => sum + row, 0);
        t.diagnostic(`#${id}: ${total(before.reads)} -> ${total(after.reads)} [${after.reads}]`);
        // The first six statements resolve relations; none may grow with the whole collection.
        assert.ok(Math.max(...after.reads.slice(0, 6)) <= 200, `collection ${id}: ${after.reads}`);
    }
});
