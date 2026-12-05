import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { test, type TestContext } from 'node:test';
import { cleanupPhotoOrphans, createWranglerExecutors } from '../scripts/cleanup-photo-orphans.ts';

const oldest = 'AAAAAAAA-0000-0000-0000-000000000001';
const next = 'aaaaaaaa-0000-0000-0000-000000000002';
const latest = 'aaaaaaaa-0000-0000-0000-000000000003';
const recent = 'aaaaaaaa-0000-0000-0000-000000000004';
const original = 'aaaaaaaa-0000-0000-0000-000000000005';
const thumbnail = 'aaaaaaaa-0000-0000-0000-000000000006';
const malformed = ["a'b", 'with space', '../photo', oldest + '\n', oldest + '\0'];

function fixture(t: TestContext) {
    const sqlite = new DatabaseSync(':memory:');
    t.after(() => sqlite.close());
    for (const file of readdirSync('migrations').filter(name => /^\d{4}_.*\.sql$/.test(name)).sort()) {
        if (file.slice(0, 4) > '0027') break;
        sqlite.exec(readFileSync('migrations/' + file, 'utf8').replace(/^\uFEFF/, ''));
    }
    sqlite.exec(`INSERT INTO v2_collection_items(id, display_name, acquisition_status) VALUES(1, 'Fixture', 'owned');
        INSERT INTO v2_component_definitions(id, collection_item_id, component_name) VALUES(1, 1, 'Fixture');`);
    function reference(key: string, thumb: string) {
        sqlite.prepare(`INSERT INTO v2_component_photos
            (definition_id, object_key, thumb_key, content_type, width, height, byte_size)
            VALUES(1, ?, ?, 'image/webp', 1, 1, 1)`).run(key, thumb);
    }
    const enqueue = sqlite.prepare('INSERT INTO v2_component_photo_orphans VALUES (?, ?)');
    enqueue.run(latest, '2000-01-02 00:00:00');
    enqueue.run(next, '2000-01-01 00:00:00');
    enqueue.run(oldest, '2000-01-01 00:00:00');
    sqlite.prepare('INSERT INTO v2_component_photo_orphans(object_key) VALUES (?)').run(recent);
    for (const key of [original, thumbnail, ...malformed]) enqueue.run(key, '1999-01-01 00:00:00');

    const calls: string[] = [];
    const queries: string[] = [];
    const stored = new Set([oldest, next, latest, recent, original, thumbnail, ...malformed]);
    const executors = {
        async queryD1(sql: string) {
            queries.push(sql);
            return sqlite.prepare(sql).all();
        },
        async deleteR2(key: string) {
            calls.push(key);
            stored.delete(key);
        },
    };
    const queued = () => sqlite.prepare('SELECT object_key FROM v2_component_photo_orphans ORDER BY object_key')
        .all().map(row => row.object_key);
    return { executors, calls, queries, stored, queued, reference };
}

test('P01 dry-run reports candidates, dates and totals with one read', async t => {
    const { executors, calls, queries, queued, reference } = fixture(t);
    reference(original, thumbnail);
    const before = queued();
    const result = await cleanupPhotoOrphans([], executors);
    assert.deepEqual(result.summary, {
        mode: 'dry-run', queued: 11, eligible: 3, referenced: 2, withinGrace: 1, invalidFormat: 5,
        oldestQueuedAt: '2000-01-01 00:00:00', newestQueuedAt: '2000-01-02 00:00:00',
        r2Deleted: 0, r2Failed: 0, queueRemoved: 0,
    });
    assert.deepEqual(result.keys, [oldest, next, latest]);
    assert.equal(result.exitCode, 0);
    assert.deepEqual(calls, []);
    assert.equal(queries.length, 1);
    assert.match(queries[0], /'-24 hours'/);
    assert.match(queries[0], /LIMIT 50/);
    assert.deepEqual(queued(), before);
});

test('P02–P05 apply deletes only old unreferenced UUIDs from R2 and the queue', async t => {
    const { executors, calls, queries, stored, queued, reference } = fixture(t);
    reference(original, thumbnail);
    const remaining = queued().filter(key => ![oldest, next, latest].includes(key as string));
    const result = await cleanupPhotoOrphans(['--apply'], executors);
    assert.equal(result.exitCode, 0);
    assert.deepEqual(calls, [oldest, next, latest]);
    assert.deepEqual(queued(), remaining);
    assert.deepEqual([...stored].sort(), [recent, original, thumbnail, ...malformed].sort());
    assert.equal(result.summary?.referenced, 2);
    assert.equal(result.summary?.withinGrace, 1);
    assert.equal(result.summary?.invalidFormat, malformed.length);
    assert.equal(result.summary?.r2Deleted, 3);
    assert.equal(result.summary?.queueRemoved, 3);
    assert.equal(queries.length, 2);
    assert.match(queries[1], /^DELETE /);
});

test('P06 failed R2 deletion leaves the failed key queued and continues', async t => {
    const { executors, calls, queued, reference } = fixture(t);
    reference(original, thumbnail);
    const result = await cleanupPhotoOrphans(['--apply'], {
        ...executors,
        async deleteR2(key) {
            if (key === oldest) throw new Error('private Wrangler error');
            await executors.deleteR2(key);
        },
    });
    assert.equal(result.exitCode, 1);
    assert.deepEqual(result.failedKeys, [oldest]);
    assert.deepEqual(result.failureKinds, ['Error']);
    assert.deepEqual(calls, [next, latest]);
    assert.equal(result.summary?.r2Failed, 1);
    assert.equal(result.summary?.queueRemoved, 2);
    assert.ok(queued().includes(oldest));
    assert.ok(!queued().includes(next));
    assert.ok(!JSON.stringify(result).includes('private Wrangler error'));
});

test('P07 failed D1 write leaves the key queued and retry clears it', async t => {
    const { executors, calls, queued, stored, reference } = fixture(t);
    reference(original, thumbnail);
    const args = ['--apply', '--limit', '1'];
    const result = await cleanupPhotoOrphans(args, {
        ...executors,
        async queryD1(sql) {
            if (sql.startsWith('DELETE')) throw new Error('private Wrangler error');
            return executors.queryD1(sql);
        },
    });
    assert.equal(result.exitCode, 1);
    assert.match(result.error ?? '', /R2 已刪、佇列未移除，可安全重跑/);
    assert.ok(!stored.has(oldest));
    assert.ok(queued().includes(oldest));
    const retry = await cleanupPhotoOrphans(args, executors);
    assert.equal(retry.exitCode, 0);
    assert.equal(retry.summary?.queueRemoved, 1);
    assert.deepEqual(calls, [oldest, oldest]);
    assert.ok(!queued().includes(oldest));
});

test('final DELETE preserves a key referenced after the initial lookup', async t => {
    const { executors, queued, reference, calls } = fixture(t);
    const result = await cleanupPhotoOrphans(['--apply', '--limit', '3'], {
        ...executors,
        async queryD1(sql) {
            if (sql.startsWith('DELETE')) reference(original, oldest);
            return executors.queryD1(sql);
        },
    });
    assert.deepEqual(calls, [original, thumbnail, oldest]);
    assert.equal(result.summary?.r2Deleted, 3);
    assert.equal(result.summary?.queueRemoved, 1);
    assert.ok(queued().includes(oldest));
});

test('P08 honors batch ordering and rejects invalid arguments before I/O', async t => {
    const { executors, queries, reference } = fixture(t);
    reference(original, thumbnail);
    const result = await cleanupPhotoOrphans(['--limit', '2', '--grace-hours', '720'], executors);
    assert.deepEqual(result.keys, [oldest, next]);
    assert.match(queries[0], /'-720 hours'/);
    for (const args of [
        ['--unknown'], ['--limit'], ['--limit', '0'], ['--limit', '201'], ['--limit', '1.5'],
        ['--limit', '1e2'], ['--grace-hours'], ['--grace-hours', '-1'], ['--grace-hours', '721'],
        ['--grace-hours', '24\n'], ['--grace-hours', '24;'],
    ]) {
        const invalid = await cleanupPhotoOrphans(args, executors);
        assert.equal(invalid.exitCode, 1, JSON.stringify(args));
        assert.ok(invalid.error);
    }
    assert.equal(queries.length, 1);
});

test('P09 Wrangler receives argument arrays and its output is captured', async () => {
    const calls: { file: string; args: string[] }[] = [];
    const executors = createWranglerExecutors((file, args, options) => {
        calls.push({ file, args });
        assert.deepEqual(options.stdio, ['ignore', 'pipe', 'pipe']);
        return '[{"success":true,"results":[{"value":1}]}]';
    });
    assert.deepEqual(await executors.queryD1('SELECT 1 AS value'), [{ value: 1 }]);
    await executors.deleteR2(oldest);
    assert.deepEqual(calls, [
        { file: process.execPath, args: ['node_modules/wrangler/bin/wrangler.js',
            'd1', 'execute', 'boardgame-collection-db', '--remote', '--json', '--command', 'SELECT 1 AS value'] },
        { file: process.execPath, args: ['node_modules/wrangler/bin/wrangler.js',
            'r2', 'object', 'delete', 'boardgame-component-photos/' + oldest, '--remote'] },
    ]);
});
