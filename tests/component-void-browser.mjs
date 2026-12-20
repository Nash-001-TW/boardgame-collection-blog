// Real Edge + compiled Astro page + actual JWT boundary + disposable SQLite only.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { build } from 'esbuild';
import { sleeveWorkflowFixture } from './helpers/sleeve-workflow-fixture.ts';
import { accessFixture } from './helpers/notbgg-access-fixture.ts';
import { dashboardPreview } from './helpers/admin-dashboard-preview.ts';
import { handlePhysicalComponentRequest } from '../src/lib/physical-component-admin-api.ts';
import { writePhysicalComponent } from '../src/lib/physical-component-management.ts';

const out = process.argv[2];
if (!out) throw new Error('An artifact directory is required');
await mkdir(out, { recursive: true });
const f = await sleeveWorkflowFixture(), auth = await accessFixture();
let server, browser, ws;
async function until(check, label) {
    const end = Date.now() + 15000;
    while (Date.now() < end) {
        try { const value = await check(); if (value) return value; } catch { /* page is navigating */ }
        await new Promise(resolve => setTimeout(resolve, 70));
    }
    throw new Error('Timeout: ' + label);
}
try {
    const bindings = { ...auth.bindings, DB: f.db, PHYSICAL_COMPONENT_SIGNING_KEY: f.secret,
        NOTBGG_WRITE_LIMITER: { limit: async () => ({ success: true }) } };
    const write = body => writePhysicalComponent(f.db, f.secret, 'fixture', crypto.randomUUID(), body);
    const create = (name, expected) => write({ action: 'create', collectionId: 2, name, type: 'card', unit: 'card', expected, confirmed: true });
    const good = (await create('調查員卡', 12)).id, wrong = (await create('隨機地點卡', 20)).id, sleeved = (await create('神話卡', 30)).id;
    for (const [definitionId, actual] of [[good, 12], [sleeved, 30]]) {
        await write({ action: 'count', definitionId, definitionRevision: 1, copyId: 3, revision: 0, actual, countedOn: '2026-11-01' });
    }
    f.sqlite.prepare('INSERT INTO v2_sleeve_requirements(collection_item_id,component_definition_id,size_id,quantity_sheets) VALUES(2,?,1,30)').run(sleeved);

    const preview = await dashboardPreview(bindings), jwt = await auth.token();
    const script = (await build({ entryPoints: ['src/lib/physical-component-admin-controller.ts'], bundle: true, write: false, platform: 'browser', format: 'iife' })).outputFiles[0].text;
    server = createServer(async (req, res) => {
        try {
            const url = new URL(req.url, 'http://' + req.headers.host), chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            const request = new Request(url, { method: req.method, headers: req.headers, body: req.method === 'POST' ? Buffer.concat(chunks) : undefined });
            let response;
            if (url.pathname === '/api/admin/collection/components') response = await handlePhysicalComponentRequest(request, bindings);
            else if (url.pathname === '/component.js') response = new Response(script, { headers: { 'Content-Type': 'text/javascript' } });
            else if (url.pathname.startsWith('/admin')) {
                const page = await preview(request);
                response = new Response((await page.text()).replace('</body>', '<script src="/component.js"></script></body>'), { status: page.status, headers: page.headers });
            } else response = new Response('Not found', { status: 404 });
            const headers = new Headers(response.headers); headers.delete('Content-Length');
            res.writeHead(response.status, Object.fromEntries(headers)); res.end(await response.text());
        } catch (error) { console.error(error); res.writeHead(500); res.end('Fixture error'); }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    const profile = await mkdtemp(out + '/edge-');
    browser = spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', ['--headless=new', '--disable-gpu', '--no-first-run',
        '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--disable-sync',
        '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=127.0.0.1;localhost', '--remote-debugging-port=0',
        '--user-data-dir=' + profile, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
    const port = await until(async () => Number((await readFile(profile + '/DevToolsActivePort', 'utf8')).split('\n')[0]), 'Edge debugging');
    const tabs = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
    ws = new WebSocket(tabs.find(tab => tab.type === 'page').webSocketDebuggerUrl);
    await new Promise(resolve => ws.addEventListener('open', resolve, { once: true }));
    let serial = 0, acceptDialogs = true;
    const pending = new Map(), jsErrors = [], dialogs = [];
    ws.addEventListener('message', ({ data }) => {
        const reply = JSON.parse(data);
        if (reply.method === 'Runtime.exceptionThrown') jsErrors.push(reply.params.exceptionDetails.text);
        if (reply.method === 'Page.javascriptDialogOpening') {
            dialogs.push(reply.params.message);
            void send('Page.handleJavaScriptDialog', { accept: acceptDialogs });
        }
        pending.get(reply.id)?.(reply);
    });
    function send(method, params = {}) {
        const id = ++serial;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => { pending.delete(id); reject(new Error(method + ' timed out')); }, 12000);
            pending.set(id, reply => { pending.delete(id); clearTimeout(timer); reply.error ? reject(new Error(reply.error.message)) : resolve(reply.result); });
            ws.send(JSON.stringify({ id, method, params }));
        });
    }
    async function evaluate(fn, ...args) {
        const result = await send('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(args)})`, returnByValue: true, awaitPromise: true });
        if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
        return result.result.value;
    }
    const width = n => send('Emulation.setDeviceMetricsOverride', { width: n, height: 900, mobile: false, deviceScaleFactor: 1 });
    const goto = async lang => {
        await send('Page.navigate', { url: origin + '/admin/collection/2/components' + (lang === 'en' ? '?lang=en' : '') });
        await until(() => evaluate(() => document.readyState === 'complete' && !!document.querySelector('[data-count-list]')), 'component page');
    };
    const open = selector => evaluate(selector => {
        for (let el = document.querySelector(selector); el; el = el.parentElement) if (el instanceof HTMLDetailsElement) el.open = true;
    }, selector);
    const click = async selector => {
        const point = await evaluate(selector => {
            const el = document.querySelector(selector); el.scrollIntoView({ block: 'center' });
            const box = el.getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        }, selector);
        for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, button: 'left', clickCount: 1, ...point });
    };
    const check = async (selector, name) => {
        for (const n of [1440, 375, 320]) {
            await width(n);
            assert.ok(await evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), name + ' overflow ' + n);
            assert.ok(await evaluate(selector => document.querySelector(selector).getBoundingClientRect().height >= 44, selector), name + ' target ' + n);
            await evaluate(selector => document.querySelector(selector).scrollIntoView({ block: 'center' }), selector);
            if (n !== 320) await writeFile(`${out}/${name}-${n}.png`, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
        }
        await width(1440);
    };
    const status = message => until(() => evaluate(message => document.querySelector('[data-physical-status]')?.textContent.includes(message), message), message);
    const events = () => f.sqlite.prepare('SELECT kind, reason FROM v2_component_void_events ORDER BY revision').all().map(row => ({ ...row }));
    const summary = () => evaluate(() => document.querySelector('[data-box-summary]').textContent.replace(/\s+/g, ' ').trim());
    const listed = id => evaluate(id => [...document.querySelectorAll('[data-count-list] h4, [data-physical-component-list] h4')].filter(el => el.textContent.startsWith('#' + id + ' ')).length, id);

    await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
    await send('Network.setExtraHTTPHeaders', { headers: { 'Cf-Access-Jwt-Assertion': jwt } });
    await width(1440); await goto('zh');
    const form = `[data-physical-action=void]:has([name=definitionId][value="${wrong}"])`, button = form + ' button';
    assert.equal(await evaluate(() => document.querySelector('[data-voided-components]')), null);
    assert.match(await summary(), /2／3/);
    assert.equal(await evaluate(id => !!document.querySelector(`[data-physical-action=void]:has([name=definitionId][value="${id}"])`), sleeved), false);
    await open(form); await check(button, 'void-form');
    // Voiding must stay visibly different from the save button above it.
    const style = selector => evaluate(selector => { const s = getComputedStyle(document.querySelector(selector)); return [s.backgroundColor, s.color]; }, selector);
    const save = await style(`[data-physical-action=edit]:has([name=definitionId][value="${wrong}"]) [data-quantity-submit]`);
    assert.notDeepEqual(await style(button), save);
    await evaluate(form => { document.querySelector(form).elements.reason.value = '應屬第二季'; }, form);
    acceptDialogs = false; await click(button); await until(() => dialogs.length === 1, 'void confirmation');
    assert.match(dialogs[0], /隨機地點卡/); assert.deepEqual(events(), []);
    acceptDialogs = true; await click(button); await status('組件已作廢');
    assert.deepEqual(events(), [{ kind: 'void', reason: '應屬第二季' }]);
    assert.equal(await listed(wrong), 0); assert.equal(await listed(good), 2);
    assert.match(await summary(), /2／2.*完成/);
    console.log('PASS void: cancel keeps it, confirm removes it from both lists and completes the box; sleeved components show a reason instead');

    const restore = `[data-voided-component="${wrong}"] button`;
    await open(restore); await check(restore, 'voided-list');
    await goto('en'); await open(restore);
    assert.ok(await evaluate(() => document.querySelector('[data-voided-components] summary').textContent.includes('Voided components (1)')));
    await goto('zh'); await open(restore); await click(restore); await status('組件已還原');
    assert.deepEqual(events().map(row => row.kind), ['void', 'restore']);
    assert.equal(await listed(wrong), 2); assert.match(await summary(), /2／3/);
    console.log('PASS restore returns the component to both lists and to completion');

    // A page opened before someone else's change cannot overwrite it.
    f.sqlite.prepare('UPDATE v2_component_definitions SET physical_revision = physical_revision + 1 WHERE id = ?').run(wrong);
    await open(form); await click(button); await status('資料已變更');
    assert.equal(events().length, 2); assert.deepEqual(jsErrors, []);
    console.log('PASS stale page is refused; widths 1440/375/320 fit with 44px targets; no page errors');
} finally {
    ws?.close(); browser?.kill();
    if (server) await new Promise(resolve => server.close(resolve));
    f.sqlite.close(); auth.restore();
}
