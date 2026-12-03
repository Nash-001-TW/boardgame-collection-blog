// Loopback only: real Astro markup, compiled client, Access JWT and disposable SQLite.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { build } from 'esbuild';
import { dashboardPreview } from './helpers/admin-dashboard-preview.ts';
import { accessFixture } from './helpers/notbgg-access-fixture.ts';
import { publicSitePreview } from './helpers/public-site-preview.ts';
import { sleeveWorkflowFixture } from './helpers/sleeve-workflow-fixture.ts';
import { handleCollectionCopiesRequest } from '../src/lib/collection-copies-api.ts';
import { writeCopyInventory } from '../src/lib/copy-inventory.ts';
import { handlePublicGameCollection } from '../src/lib/public-game-collection.ts';

assert(process.argv[2], 'Supply a disposable directory for the Edge profile');
assert.equal(process.env.D1_A3_EDGE_LOCAL_TEST_MODE, '1');
const output = resolve(process.argv[2]);
await mkdir(output, {recursive: true});
const profileRoot = await realpath(output);
const profile = await mkdtemp(join(profileRoot, 'wf3c-edge-'));
const screenshots = join(output, 'WF3C-screenshots');
await mkdir(screenshots, {recursive: true});

const f = await sleeveWorkflowFixture();
const auth = await accessFixture();
let browser, ws, server;
const party = 'Demo borrower';
const note = 'Return after game night';
const copiesPath = '/admin/collection/3/copies';
const apiPath = '/api/admin/collection/3/copies';
const form = '[data-copy-action=inventory]';
const editor = '[data-inventory-editor]';
const history = '[data-inventory-history]';
const openEditor = '[data-open-copy=copy-31-inventory]';
const openHistory = '[data-open-copy=copy-31-history]';
const warning = '[data-inventory-warning]';
const messages = [];
let captures = 0;

async function until(read, label) {
    const deadline = Date.now() + 18000;
    do {
        const value = await read();
        if (value) return value;
        await delay(75);
    } while (Date.now() < deadline);
    throw new Error('Timed out: ' + label);
}

try {
    f.sqlite.exec(`INSERT INTO v2_collection_items(id,game_id,display_name,acquisition_status)
        VALUES (3,1,'Inventory demo','owned'),(4,1,'Archived demo','owned');
        INSERT INTO v2_collection_management(collection_item_id,archived_at) VALUES(4,'2026-11-01');
        INSERT INTO v2_owned_copies(id,collection_item_id,copy_label,seal_status)
        VALUES(31,3,'Table copy','unsealed'),(41,4,'Archived copy','unsealed')`);
    const bindings = {...auth.bindings, DB: f.db, PHYSICAL_COMPONENT_SIGNING_KEY: f.secret,
        NOTBGG_WRITE_LIMITER: {limit: async () => ({success: true})}};
    const jwt = await auth.token();
    const admin = await dashboardPreview(bindings);
    const publicPreview = await publicSitePreview(bindings);
    const [client] = (await build({entryPoints: ['src/lib/collection-copies-controller.ts'],
        bundle: true, write: false, platform: 'browser', format: 'iife'})).outputFiles;

    server = createServer(async (req, res) => {
        try {
            const url = new URL(req.url, 'http://' + req.headers.host);
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            const headers = new Headers(req.headers);
            headers.set('Cf-Access-Jwt-Assertion', jwt);
            const request = new Request(url, {method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined});
            let response;
            if (url.pathname === '/copies.js' || url.pathname === '/public-site.js') {
                response = new Response(url.pathname === '/copies.js' ? client.text : publicPreview.javascript,
                    {headers: {'Content-Type': 'application/javascript'}});
            } else if (url.pathname === apiPath) {
                response = await handleCollectionCopiesRequest(request, bindings);
                if (req.method === 'PATCH') messages.push(await response.clone().json());
            } else if (url.pathname.startsWith('/api/public/collection/')) {
                response = await handlePublicGameCollection(request, bindings, decodeURIComponent(url.pathname.split('/').at(-1)));
            } else if (url.pathname.startsWith('/admin/collection/')) {
                const page = await admin(request);
                response = new Response((await page.text()).replace('</body>', '<script src="/copies.js"></script></body>'),
                    {status: page.status, headers: page.headers});
            } else if (url.pathname.startsWith('/games/') || url.pathname.startsWith('/en/games/')) {
                response = await publicPreview.render(request);
            } else {
                response = new Response(null, {status: 404});
            }
            const outgoing = new Headers(response.headers);
            outgoing.delete('Content-Length');
            res.writeHead(response.status, Object.fromEntries(outgoing));
            res.end(await response.text());
        } catch (error) {
            console.error(error);
            res.writeHead(500).end('Fixture failed');
        }
    });
    await new Promise(done => server.listen(0, '127.0.0.1', done));
    const origin = 'http://127.0.0.1:' + server.address().port;
    browser = spawn(process.env.WF3C_EDGE_PATH ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
        '--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run', '--disable-background-networking',
        '--disable-component-update', '--disable-sync', '--disable-extensions', '--proxy-server=http://127.0.0.1:9',
        '--proxy-bypass-list=127.0.0.1;localhost', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank',
    ], {windowsHide: true, stdio: ['ignore', 'ignore', 'pipe']});
    let launchError, diagnostics = '';
    browser.on('error', error => {launchError = error;});
    browser.stderr.on('data', chunk => {diagnostics = (diagnostics + chunk).slice(-2000);});
    const port = await until(async () => {
        if (launchError) throw launchError;
        if (browser.exitCode !== null) throw new Error('Edge exited: ' + diagnostics);
        try { return Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); }
        catch (error) { if (error.code !== 'ENOENT') throw error; return 0; }
    }, 'Edge debugging port');
    const tabs = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
    ws = new WebSocket(tabs.find(tab => tab.type === 'page').webSocketDebuggerUrl);
    await new Promise((done, reject) => {
        ws.addEventListener('open', done, {once: true});
        ws.addEventListener('error', reject, {once: true});
    });
    let sequence = 0;
    const pending = new Map();
    const jsErrors = [];
    function call(method, params = {}) {
        const id = ++sequence;
        return new Promise((done, reject) => {
            const timer = setTimeout(() => {
                pending.delete(id);
                reject(new Error(method + ' timed out'));
            }, 12000);
            pending.set(id, packet => {
                clearTimeout(timer);
                if (packet.error) reject(new Error(method + ': ' + packet.error.message));
                else done(packet.result);
            });
            ws.send(JSON.stringify({id, method, params}));
        });
    }
    ws.onmessage = event => {
        const packet = JSON.parse(event.data);
        if (packet.method === 'Runtime.exceptionThrown') jsErrors.push(packet.params.exceptionDetails.text);
        if (packet.method === 'Page.javascriptDialogOpening') void call('Page.handleJavaScriptDialog', {accept: true});
        pending.get(packet.id)?.(packet);
        pending.delete(packet.id);
    };
    async function evaluate(fn, ...args) {
        const result = await call('Runtime.evaluate', {expression: '(' + fn + ')(...' + JSON.stringify(args) + ')',
            returnByValue: true, awaitPromise: true});
        if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
        return result.result.value;
    }
    async function open(path) {
        await call('Page.navigate', {url: origin + path});
        await until(() => evaluate(url => location.href === url && document.readyState === 'complete', origin + path), path);
    }
    async function key(key, virtualKey) {
        const event = {key, code: key, windowsVirtualKeyCode: virtualKey, nativeVirtualKeyCode: virtualKey};
        await call('Input.dispatchKeyEvent', {type: 'keyDown', ...event, ...(key === 'Enter' ? {text: '\r', unmodifiedText: '\r'} : {})});
        await call('Input.dispatchKeyEvent', {type: 'keyUp', ...event});
    }
    const click = selector => evaluate(selector => document.querySelector(selector).click(), selector);
    const visible = selector => evaluate(selector => Boolean(document.querySelector(selector)?.getClientRects().length), selector);
    const fill = (name, value) => evaluate((form, name, value) => {
        const field = document.querySelector(form + ' [name=' + name + ']');
        field.value = value;
        field.dispatchEvent(new Event('input', {bubbles: true}));
        field.dispatchEvent(new Event('change', {bubbles: true}));
    }, form, name, value);
    async function layout(width) {
        const result = await evaluate(() => ({
            width: document.documentElement.scrollWidth,
            heights: [...document.querySelectorAll('[data-inventory-editor] :is(select,input:not([type=hidden]),textarea,button),[data-open-copy],[data-inventory-warning] a')]
                .filter(el => el.getClientRects().length).map(el => ({control: el.name || el.textContent.trim(), height: el.getBoundingClientRect().height})),
        }));
        assert.equal(result.width, width);
        for (const control of result.heights) assert(control.height >= 44, JSON.stringify(control));
    }
    async function capture(name, selector, width) {
        await evaluate(async selector => {
            const target = document.querySelector(selector);
            if (target.matches('dialog') && !target.open) throw new Error('Capture requires an open dialog');
            target.scrollIntoView({block: 'center', behavior: 'instant'});
            await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
        }, selector);
        const {data} = await call('Page.captureScreenshot', {format: 'png'});
        const png = Buffer.from(data, 'base64');
        assert.equal(png.readUInt32BE(16), width);
        await writeFile(join(screenshots, name + '.png'), png);
        captures++;
    }
    async function submit(target) {
        const count = messages.length;
        await evaluate(() => {window.inventoryPageMarker = true;});
        await click(form + ' button[type=submit]');
        // Wait for the reloaded document: the previous page can still show the last save's success message.
        await until(() => messages.length > count && evaluate(() => window.inventoryPageMarker === undefined &&
            document.querySelector('#copy-31 [data-copy-status]')?.dataset.tone === 'success'), target);
        assert.equal(messages.at(-1).data.status, target);
        assert(await evaluate(() => window.inventoryPageMarker === undefined &&
            location.hash === '#copy-31' && document.querySelector('#copy-31 [data-copy-status]')?.dataset.tone === 'success'),
        'Save reloads the document and shows feedback on the updated card');
    }

    await call('Page.enable');
    await call('Page.bringToFront');
    await call('Runtime.enable');
    await call('Emulation.setScrollbarsHidden', {hidden: true});
    for (const width of [1280, 768, 375]) {
        for (const lang of ['zh-TW', 'en']) {
            const en = lang === 'en';
            const captureThis = width === 1280 || (width === 375 && !en);
            const shot = (name, selector) => captureThis ? capture(name + '-' + lang + '-' + width, selector, width) : undefined;
            await call('Emulation.setDeviceMetricsOverride', {width, height: 1000, deviceScaleFactor: 1, mobile: false});
            await open(copiesPath + '?lang=' + lang);
            await evaluate(() => {window.inventoryPageMarker = true;});
            assert.equal(await evaluate(() => document.querySelector('[data-inventory-label]').textContent), en ? 'In collection' : '在藏');
            await layout(width);
            await shot('copy-card', '#copy-31');

            await evaluate(selector => document.querySelector(selector).focus(), openEditor);
            await key('Enter', 13);
            assert(await evaluate(editor => document.querySelector(editor).open, editor), 'Enter opens the status editor');
            assert.deepEqual(await evaluate(() => [...document.querySelectorAll('[name=to] option')].map(el => el.value)),
                ['', 'loaned', 'sold', 'gifted_away', 'lost']);
            assert(await evaluate(() => {
                const date = document.querySelector('[name=occurredOn]');
                return date.value === date.max && date.min === '1990-01-01';
            }));
            assert.equal(await visible('[data-counterparty]'), false);
            await fill('to', 'loaned');
            assert(await visible('[data-counterparty]'));
            await fill('counterparty', party);
            await fill('note', note);
            await layout(width);
            await shot('loan-form', editor);
            await submit('loaned');
            assert.equal(messages.at(-1).data.heldAfter, 1);
            assert.equal(await visible(warning), false);
            await click(openHistory);
            assert(await evaluate((history, party, note) => {
                const text = document.querySelector(history).innerText;
                return text.includes(party) && text.includes(note);
            }, history, party, note));
            await shot('status-history', history);
            await click(history + ' [data-close-copy]');

            if (width === 1280 && en) {
                const response = await fetch(origin + '/api/public/collection/BGG:' + f.bggId);
                assert.equal(response.status, 200);
                const payload = await response.json();
                assert.equal(payload.data.collections.find(row => row.id === 3).inCollectionCopyCount, 1);
                assert.doesNotMatch(JSON.stringify(payload), /Demo borrower|Return after game night|inventory_status|counterparty/);
                await call('Page.navigate', {url: origin + '/en/games/bgg/' + f.bggId});
                const publicText = await until(() => evaluate(() => {
                    const text = document.querySelector('[data-public-collection-body]')?.textContent;
                    return text?.includes('Inventory demo') && text;
                }), 'public collection rendered');
                assert.match(publicText, /Inventory demo[^]*Copies in collection: 1/);
                assert.doesNotMatch(publicText, /Demo borrower|Return after game night|Loaned/);
                await open(copiesPath + '?lang=' + lang);
                await evaluate(() => {window.inventoryPageMarker = true;});
            }

            await click(openEditor);
            await fill('to', 'sold');
            await submit('sold');
            assert.equal(messages.at(-1).data.heldAfter, 0);
            assert(await visible(warning));
            assert.match(await evaluate(warning => document.querySelector(warning + ' a').getAttribute('href'), warning),
                /^\/admin\/collection\/3\?/);
            assert.equal(f.sqlite.prepare('SELECT acquisition_status FROM v2_collection_items WHERE id=3').get().acquisition_status, 'owned');
            await layout(width);
            await shot('last-copy-warning', warning);

            await click(openEditor);
            assert.deepEqual(await evaluate(() => [...document.querySelectorAll('[name=to] option')].map(el => el.value)), ['', 'in_collection']);
            await fill('to', 'in_collection');
            assert(await evaluate(() => document.querySelector('[data-note-label]').textContent.includes(
                document.documentElement.lang === 'en' ? 'required' : '必填')));
            assert(await evaluate(() => document.querySelector('[name=note]').required && !document.querySelector('[name=note]').validity.valid));
            await fill('note', 'Sale cancelled');
            await layout(width);
            await shot('return-to-collection-form', editor);
            await submit('in_collection');
            assert.equal(await visible(warning), false);
            console.log('PASS C08/C13 ' + lang + ' ' + width + 'px');
        }
    }

    await open(copiesPath + '?lang=en');
    await click(openEditor);
    await fill('to', 'loaned');
    const current = f.sqlite.prepare('SELECT inventory_revision FROM v2_owned_copies WHERE id=31').get();
    await writeCopyInventory(f.db, 3, 'production', 'fixture', crypto.randomUUID(), {
        action: 'inventory', copyId: 31, expectedRevision: current.inventory_revision, to: 'lost',
        occurredOn: '2026-11-01',
    }, f.secret);
    await click(form + ' button[type=submit]');
    await until(() => evaluate(() => document.querySelector('dialog[open] [data-dialog-status]').textContent.includes('This copy has changed')),
        'stale copy message');
    await open('/admin/collection/4/copies?lang=en');
    assert.equal(await evaluate(editor => Boolean(document.querySelector(editor)), editor), false);
    assert.deepEqual(jsErrors, []);
    assert.equal(captures, 15);
    console.log('PASS C06 conflict and archive, C11 public projection, 6 viewport/language combinations, 15 screenshots');
} finally {
    ws?.close();
    if (browser?.pid && browser.exitCode === null) {
        const exited = new Promise(done => browser.once('exit', done));
        browser.kill();
        await Promise.race([exited, delay(1500)]);
    }
    server?.closeAllConnections();
    await new Promise(done => server ? server.close(done) : done());
    auth.restore();
    f.sqlite.close();
    const checkedProfile = await realpath(profile);
    const child = relative(profileRoot, checkedProfile);
    assert(!isAbsolute(child) && /^wf3c-edge-[^\\/]+$/.test(child));
    await rm(checkedProfile, {recursive: true, force: true, maxRetries: 3, retryDelay: 100});
}
