import assert from 'node:assert/strict';
import test from 'node:test';
import { endpoints } from '../src/lib/relation-admin';

test('endpoints keeps its type judgment when BGG cache JSON is malformed', async t => {
    const malformedCache = '{"private-fixture-data":';
    const a = { id: 1, bgg_id: 900001, game_type: 'unknown', cache_json: malformedCache };
    const b = { id: 2, bgg_id: 900002, game_type: 'base', cache_json: '{"gameType":"boardgame"}' };
    const db = {
        prepare: () => ({
            bind: () => ({ all: async () => ({ success: true, results: [a, b] }) }),
        }),
    } as unknown as D1Database;
    const warn = t.mock.method(console, 'warn', () => {});

    assert.deepEqual(await endpoints(db, 'game', a.id, b.id), {
        a,
        b,
        sourceType: 'unknown',
        targetType: 'base',
        targetBundleIsBase: false,
    });
    assert.equal(warn.mock.callCount(), 1);
    assert.deepEqual(warn.mock.calls[0].arguments, ['BGG cache_json unreadable', a.bgg_id]);
});
