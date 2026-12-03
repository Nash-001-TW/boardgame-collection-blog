import assert from 'node:assert/strict';
import test from 'node:test';
import { batchLimit, batchRow, ComponentBatch, parseBatchPaste, retryAfterMs } from '../src/lib/component-batch-controller';
import { componentKinds, componentUnits, maxComponentQuantity } from '../src/lib/physical-component-values';

const row = (name: string, expected = '') => batchRow({ name, expected, type: '', unit: '' });
const success = (id: number) => Response.json({ success: true, data: { id } }, { status: 201 });
const limit = (header?: string) => new Response(null, { status: 429, headers: header ? { 'Retry-After': header } : {} });
type RequestLog = { at: number; url: string; init: RequestInit; key: string | null; body: Record<string, unknown> };

function fixture(reply: (request: RequestLog, index: number) => Response | Promise<Response> = (_, index) => success(index + 1)) {
    const log: RequestLog[] = [];
    const countdown: number[] = [];
    let stamp = 0;
    let serial = 0;
    let onWait = () => {};
    const batch = new ComponentBatch(7, new Set(['existing']), () => countdown.push(batch.waitMs()), async (url, init) => {
        assert.ok(init);
        const request = {
            at: stamp, url: String(url), init, key: new Headers(init.headers).get('Idempotency-Key'),
            body: JSON.parse(String(init.body)),
        };
        log.push(request);
        return reply(request, log.length - 1);
    }, {
        now: () => stamp,
        sleep: async (ms, signal) => {
            onWait();
            if (!signal.aborted) stamp += ms;
        },
        timeout: () => AbortSignal.abort(new DOMException('Simulated timeout', 'TimeoutError')),
    }, () => `fixture-key-${++serial}`);
    return { batch, log, countdown, onWait(callback: () => void) { onWait = callback; } };
}

for (const size of [1, 10, batchLimit]) {
    test(`A01/A05: sends ${size} create requests sequentially with unique keys and production spacing`, async () => {
        const { batch, log } = fixture();
        assert.equal(batch.add(Array.from({ length: size }, (_, index) => row(`Component ${index}`))), true);
        if (size === batchLimit) assert.equal(batch.add([row('Extra')]), false);
        assert.equal(await batch.run(), true);
        assert.equal(log.length, size);
        assert.equal(new Set(log.map(request => request.key)).size, size);
        assert.ok(batch.rows.every(item => item.state === 'success'));
        for (const [index, request] of log.entries()) {
            assert.equal(request.at, index * 2500);
            assert.equal(request.url, '/api/admin/collection/components');
            assert.equal(request.init.method, 'POST');
            assert.equal(new Headers(request.init.headers).get('X-NotBGG-Request'), '1');
            assert.deepEqual(request.body, {
                action: 'create', collectionId: 7, name: `Component ${index}`, type: 'card',
                unit: 'card', expected: null, confirmed: true,
            });
        }
        assert.equal(await batch.run(), false);
    });
}

test('A02: TSV preserves 2/3/4 fields and existing names only warn', async () => {
    const { batch, log } = fixture();
    batch.add(parseBatchPaste(' Existing \t1\r\nTeal\t\tcard\r\nToken\t100000\ttoken\tpiece\n'));
    assert.deepEqual(batch.validation().rows.map(result => result.warning), [true, false, false]);
    await batch.run();
    assert.deepEqual(log.map(request => [request.body.name, request.body.expected, request.body.type, request.body.unit]), [
        ['Existing', 1, 'card', 'card'], ['Teal', null, 'card', 'card'], ['Token', 100000, 'token', 'piece'],
    ]);
});

test('A02: every invalid row is reported and no request is sent', async () => {
    const { batch, log } = fixture();
    batch.add(parseBatchPaste(' \t1\nTeal\t0\n teal \t100001\nBad\t4\tunknown\twrong\nPair\t4\tcard\tpiece\nMissing\nExtra\t2\tcard\tcard\tx'));
    batch.add([row('X'.repeat(161)), row('Fraction', '1.5')]);
    assert.deepEqual(batch.validation().rows.map(result => result.errors), [
        ['name'], ['expected', 'duplicate'], ['expected', 'duplicate'], ['type', 'unit'],
        ['pair'], ['columns'], ['columns'], ['name'], ['expected'],
    ]);
    assert.equal(await batch.run(), false);
    batch.rows = parseBatchPaste('Valid\t1\ttoken\tpiece');
    batch.defaults.unit = 'piece';
    assert.equal(batch.validation().defaultsInvalid, true);
    assert.equal(await batch.run(), false);
    assert.equal(log.length, 0);
});

test('A02: expected accepts blank, 1 and the shared maximum, and rejects values beyond either bound', async () => {
    const { batch, log } = fixture();
    batch.add([
        row('Blank', '  '), row('Minimum', '1'), row('Maximum', String(maxComponentQuantity)),
        row('Zero', '0'), row('Negative', '-1'), row('Above maximum', String(maxComponentQuantity + 1)),
    ]);
    assert.deepEqual(batch.validation().rows.map(result => result.errors), [
        [], [], [], ['expected'], ['expected'], ['expected'],
    ]);
    assert.equal(await batch.run(), false);
    assert.equal(log.length, 0);
    batch.rows.splice(3);
    assert.equal(await batch.run(), true);
    assert.deepEqual(log.map(request => request.body.expected), [null, 1, maxComponentQuantity]);
});

test('A02: defaults and rows enforce the one-way card pairing (Q337) across all shared types and units', async () => {
    const { batch, log } = fixture();
    for (const { code: type } of componentKinds) {
        for (const unit of componentUnits) {
            const valid = type !== 'card' || unit === 'card';
            batch.defaults = { type, unit };
            batch.rows = [row('Uses defaults'), batchRow({ name: 'Explicit cards', expected: '', type: 'card', unit: 'card' })];
            const inherited = batch.validation();
            assert.equal(inherited.defaultsInvalid, !valid, `defaults: ${type}/${unit}`);
            assert.deepEqual(inherited.rows.map(result => result.errors), [valid ? [] : ['pair'], []]);
            if (!valid) assert.equal(await batch.run(), false);

            batch.defaults = { type: 'card', unit: 'card' };
            batch.rows = [batchRow({ name: 'Explicit pair', expected: '', type, unit })];
            const explicit = batch.validation();
            assert.equal(explicit.defaultsInvalid, false);
            assert.deepEqual(explicit.rows[0].errors, valid ? [] : ['pair'], `row: ${type}/${unit}`);
            if (!valid) assert.equal(await batch.run(), false);
        }
    }
    assert.equal(log.length, 0);
});

test('A03: 4xx leaves a reason and only edited failed rows are retried with a new key', async () => {
    const { batch, log } = fixture((_, index) => index === 1
        ? Response.json({ error: { code: 'INVALID_COMPONENT_INPUT' } }, { status: 400 }) : success(index + 1));
    batch.add(['First', 'Second', 'Third'].map(name => row(name)));
    await batch.run();
    assert.deepEqual(batch.rows.map(item => item.state), ['success', 'failed', 'success']);
    assert.equal(batch.rows[1].reason, 'INVALID_COMPONENT_INPUT');
    assert.equal(await batch.run(), false);
    batch.rows[1].fields.expected = '4';
    await batch.run();
    assert.notEqual(log[1].key, log[3].key);
    assert.equal(log[3].body.expected, 4);
    assert.equal(log.length, 4);
});

test('A04: timeout after commit, network failure and 5xx preserve the original request for replay', async () => {
    const stored = new Map<string | null, number>();
    const { batch, log } = fixture((request, index) => {
        if (!stored.has(request.key)) stored.set(request.key, stored.size + 1);
        if (index === 0) throw request.init.signal?.reason;
        if (index === 1) throw new TypeError('Simulated lost connection');
        if (index === 2) return new Response(null, { status: 503 });
        return Response.json({ success: true, data: { id: stored.get(request.key), replayed: true } });
    });
    batch.add(['First', 'Second', 'Third'].map(name => row(name, '4')));
    await batch.run();
    assert.deepEqual(batch.rows.map(item => item.state), ['unknown', 'unknown', 'unknown']);
    assert.equal(batch.warnOnLeave, true);
    batch.defaults = { type: 'token', unit: 'piece' };
    await batch.run();
    assert.deepEqual(batch.rows.map(item => item.id), [1, 2, 3]);
    assert.equal(stored.size, 3);
    assert.equal(batch.warnOnLeave, false);
    for (let index = 0; index < 3; index++) {
        assert.equal(log[index].key, log[index + 3].key);
        assert.equal(log[index].init.body, log[index + 3].init.body);
    }
});

test('A05: numeric and date Retry-After, fallback, countdown, three consecutive 429s, manual resume', async () => {
    const { batch, log, countdown } = fixture((_, index) => [limit('4'), limit(), limit('invalid'), success(1)][index]);
    batch.add([row('First')]);
    await batch.run();
    assert.equal(batch.outcome, 'limited');
    assert.equal(batch.rows[0].state, 'pending');
    assert.deepEqual(log.map(request => request.at), [0, 4000, 64000]);
    assert.ok(countdown.includes(4000) && countdown.includes(3000) && countdown.includes(60000));
    await batch.run();
    assert.equal(log[3].at, 124000);
    assert.equal(new Set(log.map(request => request.key)).size, 1);
    assert.equal(retryAfterMs('Fri, 02 Jan 1970 00:00:00 GMT', 86_396_000), 4000);
    assert.equal(retryAfterMs(null, 0), 60000);
});

test('A05: a non-429 result resets consecutive limit count', async () => {
    const { batch, log } = fixture((_, index) => [limit('0'), limit('0'), success(1), limit('0'), limit('0'), success(2)][index]);
    batch.add([row('First'), row('Second')]);
    await batch.run();
    assert.equal(batch.outcome, 'complete');
    assert.deepEqual(log.map(request => request.at), [0, 2500, 5000, 7500, 10000, 12500]);
});

test('A06: rejects double start, waits for in-flight response, preserves pending rows across stop', async () => {
    const response = Promise.withResolvers<Response>();
    const { batch, log } = fixture((_, index) => index === 0 ? response.promise : success(2));
    batch.add([row('First'), row('Second')]);
    const run = batch.run();
    assert.equal(await batch.run(), false);
    assert.equal(batch.warnOnLeave, true);
    batch.stop();
    response.resolve(success(1));
    await run;
    assert.equal(batch.outcome, 'stopped');
    assert.deepEqual(batch.rows.map(item => item.state), ['success', 'pending']);
    assert.equal(log.length, 1);
    await batch.run();
    assert.equal(batch.warnOnLeave, false);
    assert.equal(log[1].at, 2500);
});

test('A06: stopping a cooldown blocks further sends and resume honors the same cooldown', async () => {
    const { batch, log, onWait } = fixture((_, index) => index === 0 ? limit('8') : success(1));
    batch.add([row('First')]);
    onWait(() => batch.stop());
    await batch.run();
    assert.equal(log.length, 1);
    assert.equal(batch.outcome, 'stopped');
    onWait(() => {});
    await batch.run();
    assert.equal(log[1].at, 8000);
    assert.equal(log[1].key, log[0].key);
});

test('A07: the batch create triggers the same lost event as a single create', async () => {
    const { sleeveWorkflowFixture } = await import('./helpers/sleeve-workflow-fixture');
    const { writePhysicalComponent } = await import('../src/lib/physical-component-management');
    async function events(useBatch: boolean) {
        const { sqlite, db, secret } = await sleeveWorkflowFixture();
        try {
            const write = (key: string, body: Record<string, unknown>) => writePhysicalComponent(db, secret, 'fixture', key, body);
            const baseline = await write('fixture-baseline-cards', {
                action: 'create', collectionId: 2, name: 'Baseline cards', expected: 1, type: 'card', unit: 'card', confirmed: true,
            });
            assert.ok('id' in baseline);
            await write('fixture-baseline-count', {
                action: 'count', definitionId: baseline.id, definitionRevision: 1, copyId: 3,
                actual: 1, countedOn: '2026-11-01', revision: 0,
            });
            assert.equal(sqlite.prepare('SELECT status FROM v2_box_completion_current WHERE copy_id = 3').get()?.status, 'complete');
            if (useBatch) {
                const batch = new ComponentBatch(2, new Set(), () => {}, async (_, init) => {
                    const data = await write(new Headers(init?.headers).get('Idempotency-Key')!, JSON.parse(String(init?.body)));
                    return Response.json({ success: true, data }, { status: 201 });
                });
                batch.add([row('New cards', '1')]);
                await batch.run();
                assert.equal(batch.rows[0].state, 'success');
            } else {
                await write('fixture-new-cards', {
                    action: 'create', collectionId: 2, name: 'New cards', expected: 1, type: 'card', unit: 'card', confirmed: true,
                });
            }
            return sqlite.prepare('SELECT copy_id, kind FROM v2_box_completion_transitions WHERE copy_id = 3 ORDER BY seq').all();
        } finally {
            sqlite.close();
        }
    }
    const single = await events(false);
    assert.deepEqual(single.map(event => event.kind), ['achieved', 'lost']);
    assert.deepEqual(await events(true), single);
});
