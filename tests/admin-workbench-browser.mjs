import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { build } from 'esbuild';

import { tmpdir } from 'node:os';

const output = await mkdtemp(join(tmpdir(), 'wf4a-browser-'));
const screenshots = process.env.WF4A_SCREENSHOT_DIR ?? 'docs/WF4A-screenshots';
await mkdir(screenshots, { recursive: true });

const harness = await build({
    stdin: {
        resolveDir: process.cwd(),
        contents: 'export { dashboardPreview } from "./tests/helpers/admin-dashboard-preview.ts"; export { workbenchPreviewFixture } from "./tests/helpers/admin-workbench-preview.ts"; export { accessFixture } from "./tests/helpers/notbgg-access-fixture.ts";',
    },
    bundle: true, write: false, format: 'cjs', platform: 'node', packages: 'external',
    define: { 'import.meta.url': JSON.stringify(import.meta.url), 'import.meta.env': 'undefined' },
});
const loaded = { exports: {} };
new Function('require', 'module', 'exports', harness.outputFiles[0].text)(
    createRequire(import.meta.url), loaded, loaded.exports,
);
const { dashboardPreview, workbenchPreviewFixture, accessFixture } = loaded.exports;
const fixtures = new Map();
let requests = 0;
let server, browser, ws;
let checks = 0;

async function until(check, label) {
    const deadline = Date.now() + 18_000;
    let lastError;
    while (Date.now() < deadline) {
        try {
            if (await check()) return;
        } catch (error) {
            lastError = error;
        }
        await new Promise(resolve => setTimeout(resolve, 75));
    }
    throw new Error('Timed out: ' + label, { cause: lastError });
}

try {
    const auth = await accessFixture();
    const token = await auth.token();
    const bindings = { ...auth.bindings, DB: undefined };
    const renderPage = await dashboardPreview(bindings);
    server = createServer(async (req, res) => {
        try {
            const url = new URL(req.url, 'http://' + req.headers.host);
            if (/^\/images\/admin\/[a-z0-9-]+\.webp$/.test(url.pathname)) {
                const image = await readFile('public' + url.pathname);
                res.writeHead(200, { 'Content-Type': 'image/webp' }).end(image);
                return;
            }
            requests++;
            const scenario = url.searchParams.get('fixture') ?? 'normal';
            const count = Number(url.searchParams.get('count') ?? 51);
            const key = scenario + ':' + count;
            if (!fixtures.has(key)) fixtures.set(key, workbenchPreviewFixture(count, scenario));
            bindings.DB = fixtures.get(key).db;
            const headers = new Headers(req.headers);
            headers.set('Cf-Access-Jwt-Assertion', token);
            const rendered = await renderPage(new Request(url, { headers }));
            res.writeHead(rendered.status, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "script-src 'none'" });
            res.end(await rendered.text());
        } catch (error) {
            res.writeHead(500).end(String(error));
        }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    const profile = await mkdtemp(join(output, 'dashboard-edge-'));
    browser = spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
        '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
        ...(process.env.D1_A3_EDGE_LOCAL_TEST_MODE === '1' ? ['--no-sandbox'] : []),
        '--disable-background-networking', '--disable-component-update', '--disable-extensions', '--disable-sync',
        '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=127.0.0.1;localhost', '--remote-debugging-port=0',
        '--user-data-dir=' + profile, 'about:blank',
    ], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let browserDiagnostics = '';
    browser.stderr.on('data', chunk => { browserDiagnostics = (browserDiagnostics + chunk).slice(-4000); });
    let launchError;
    browser.on('error', error => { launchError = error; });
    let port;
    await until(async () => launchError || browser.exitCode !== null ||
        (port = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0])), 'browser debug port');
    if (launchError) throw launchError;
    if (browser.exitCode !== null) throw new Error('Edge exited before startup: ' + browser.exitCode);
    const target = await (await fetch('http://127.0.0.1:' + port + '/json/new?about:blank', { method: 'PUT' })).json();
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
        ws.addEventListener('open', resolve, { once: true });
        ws.addEventListener('error', reject, { once: true });
    });

    let sequence = 0;
    const calls = new Map();
    ws.addEventListener('message', ({ data }) => {
        const message = JSON.parse(data);
        calls.get(message.id)?.(message);
    });
    function cdp(method, params = {}) {
        const id = ++sequence;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                calls.delete(id);
                reject(new Error(method + ' timed out. Edge diagnostics: ' + browserDiagnostics));
            }, 12_000);
            calls.set(id, message => {
                clearTimeout(timer);
                calls.delete(id);
                if (message.error) reject(new Error(message.error.message));
                else resolve(message.result);
            });
            ws.send(JSON.stringify({ id, method, params }));
        });
    }

    await cdp('Page.enable');
    await cdp('Emulation.setScrollbarsHidden', { hidden: true });
    const evaluate = async (fn, ...args) => {
        const result = await cdp('Runtime.evaluate', {
            expression: '(' + fn + ')(...' + JSON.stringify(args) + ')', returnByValue: true, awaitPromise: true,
        });
        assert.equal(result.exceptionDetails, undefined, result.exceptionDetails?.exception?.description);
        return result.result.value;
    };
    const navigate = async path => {
        const targetUrl = origin + path;
        const result = await cdp('Page.navigate', { url: targetUrl });
        assert.equal(result.errorText, undefined, path);
        await until(() => evaluate(url => location.href === url && document.readyState === 'complete', targetUrl), targetUrl);
    };

    const pass = label => console.log('PASS ' + ++checks + ' ' + label);
    const capture = async name => {
        const { cssContentSize } = await cdp('Page.getLayoutMetrics');
        const { data } = await cdp('Page.captureScreenshot', {
            format: 'png', captureBeyondViewport: true,
            clip: { x: 0, y: 0, width: cssContentSize.width, height: cssContentSize.height, scale: 1 },
        });
        await writeFile(join(screenshots, name + '.png'), Buffer.from(data, 'base64'), { flag: 'wx' });
    };
    const resize = width => cdp('Emulation.setDeviceMetricsOverride', {
        width, height: 900, deviceScaleFactor: 1, mobile: false,
    });
    const inspect = () => evaluate(() => {
        const collections = document.querySelector('[aria-labelledby=workbench-collections]');
        const delivery = document.querySelector('[aria-labelledby=workbench-deliveries]');
        const purchases = document.querySelector('[aria-labelledby=workbench-purchases]');
        const maintenance = document.querySelector('[aria-labelledby=workbench-maintenance]');
        const box = node => {
            const {x,y,width,height} = node.getBoundingClientRect();
            return {x,y,width,height};
        };
        return {
            rightGap: parseFloat(getComputedStyle(delivery.parentElement).rowGap),
            width: document.documentElement.scrollWidth,
            boxes: [collections,delivery,purchases,maintenance].map(box),
            rows: [...collections.querySelectorAll('li a')].filter(node => !node.closest('details:not([open])')).map(box),
            summary: collections.querySelector('summary') && box(collections.querySelector('summary')),
            text: collections.innerText, delivery: delivery.innerText,
            maintenance: maintenance.innerText, purchases: purchases.innerText,
            badges: [collections,delivery].map(node => node.querySelector('.workbench-badge')?.textContent ?? null),
            oldSections: document.querySelectorAll('.admin-kit-alert, [aria-labelledby=pending-work]').length,
            lang: document.documentElement.lang,
        };
    });
    await resize(1280);
    for (const count of [0,5,6,50,51]) {
        await navigate('/admin?fixture=counts&count='+count);
        let state = await inspect();
        assert.equal(state.rows.length,Math.min(5,count));
        assert.equal(Boolean(state.summary),count>5);
        assert.equal(state.badges[0],String(count));
        if (count === 0) assert.match(state.text,/沒有待辦/);
        if (count > 5) {
            assert.ok(state.summary.height>=44);
            const before = requests;
            const focus = await evaluate(() => {
                const card = document.querySelector('[aria-labelledby=workbench-collections]');
                card.querySelector('li a').focus();
                return document.activeElement === card.querySelector('li a');
            });
            assert.ok(focus);
            const tab = () => cdp('Input.dispatchKeyEvent', { type:'keyDown', key:'Tab', code:'Tab', windowsVirtualKeyCode:9 });
            for (let index=1;index<=5;index++) {
                await tab();
                assert.ok(await evaluate(i => {
                    const card = document.querySelector('[aria-labelledby=workbench-collections]');
                    return document.activeElement === (i===5 ? card.querySelector('summary') : card.querySelectorAll('li a')[i]);
                },index));
            }
            for (const type of ['rawKeyDown','keyUp']) {
                await cdp('Input.dispatchKeyEvent',{type,key:' ',code:'Space',windowsVirtualKeyCode:32,nativeVirtualKeyCode:32});
            }
            await until(async () => (await inspect()).rows.length === Math.min(50,count), 'native expansion');
            state = await inspect();
            assert.equal(requests,before);
            assert.ok(state.rows.every(row => row.height>=44));
            assert.equal(/另有 1 筆/.test(state.text),count===51);
        }
        pass('W07 count '+count);
    }

    for (const [lang,width] of [['zh-TW',1280],['zh-TW',768],['zh-TW',375],['en',1280],['en',375]]) {
        await resize(width);
        await navigate('/admin?lang='+lang);
        const state = await inspect();
        assert.equal(state.lang,lang);
        assert.equal(state.width,width);
        assert.equal(state.rows.length,5);
        assert.ok(state.rows.every(row => row.height>=44));
        const [a,b,c,d]=state.boxes;
        if(width===1280) {
            assert.ok(a.x < b.x && a.y === b.y && b.x === c.x && b.y < c.y && c.y === d.y && c.x < d.x);
            assert.ok(Math.abs(c.y - (b.y + b.height) - state.rightGap) < 1, 'Right column spacing should equal its grid gap');
        } else {
            assert.ok(a.x===b.x && b.x===c.x && c.x===d.x && a.y<b.y && b.y<c.y && c.y<d.y);
        }
        assert.equal(state.oldSections,0);
        assert.match(state.maintenance,lang==='en'?/BGG sync failures/:/BGG 同步失敗/);
        await capture('impl-'+(lang==='en'?'en':'zh')+'-'+width);
        pass('W10–W11 '+lang+' '+width);
    }
    await resize(1280);
    await navigate('/admin?fixture=counts&count=0');
    const empty = await inspect();
    for (const group of ['text','delivery','maintenance','purchases']) assert.match(empty[group],/沒有待辦/);
    await capture('impl-zh-1280-empty');
    await navigate('/admin?fixture=failure&count=0');
    const failure = await inspect();
    assert.deepEqual(failure.badges,[null,null]);
    assert.match(failure.text,/無法取得/);
    assert.match(failure.delivery,/無法取得/);
    assert.doesNotMatch(failure.maintenance+failure.purchases,/無法取得/);
    await capture('impl-zh-1280-failure');
    await navigate('/admin?fixture=summary-failure&count=6');
    assert.equal((await inspect()).rows.length,5);
    assert.ok(await evaluate(() => document.querySelector('.dashboard-overview').textContent.includes('無法取得')));
    pass('W08 workbench and summary failures stay isolated');
    await navigate('/admin');
    await evaluate(() => { document.querySelector('[aria-labelledby=workbench-collections] details').open=true; });
    await capture('impl-zh-1280-expanded');
    console.log(checks+' browser checks passed; 8 synthetic screenshots saved.');
} finally {
    ws?.close();
    browser?.kill();
    if (server?.listening) {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    }
    for (const fixture of fixtures.values()) fixture.sqlite.close();
}
