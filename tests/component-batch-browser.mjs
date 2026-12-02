import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { build } from 'esbuild';

const screenshotDir = resolve('docs/WF3A-screenshots');
const fixtureBundle = await build({
    stdin: {
        resolveDir: process.cwd(),
        contents: `
            export { dashboardPreview } from './tests/helpers/admin-dashboard-preview.ts';
            export { sleeveWorkflowFixture } from './tests/helpers/sleeve-workflow-fixture.ts';
            export { accessFixture } from './tests/helpers/notbgg-access-fixture.ts';
            export { handlePhysicalComponentRequest } from './src/lib/physical-component-admin-api.ts';
        `,
    },
    bundle: true, write: false, format: 'cjs', platform: 'node', packages: 'external',
    define: { 'import.meta.url': JSON.stringify(import.meta.url), 'import.meta.env': 'undefined', 'import.meta.env.BGG_API_TOKEN': 'undefined' },
});
const loaded = { exports: {} };
new Function('require', 'module', 'exports', fixtureBundle.outputFiles[0].text)(
    createRequire(import.meta.url), loaded, loaded.exports,
);
const { dashboardPreview, sleeveWorkflowFixture, accessFixture, handlePhysicalComponentRequest } = loaded.exports;
const script = (await build({
    stdin: {
        resolveDir: process.cwd(),
        contents: `
            import { mountComponentBatch } from './src/lib/component-batch-controller';
            let now = 0;
            let resume;
            window.releaseBatchClock = () => { resume?.(); };
            mountComponentBatch(document.querySelector('[data-component-batch]'), {
                now: () => now,
                sleep: async (ms, signal) => {
                    if (!now && !signal.aborted) {
                        await new Promise(resolve => {
                            resume = resolve;
                            signal.addEventListener('abort', resolve, { once: true });
                        });
                    }
                    if (!signal.aborted) now += ms;
                },
                timeout: () => AbortSignal.timeout(4000),
            });
        `,
    },
    bundle: true, write: false, format: 'iife', platform: 'browser',
})).outputFiles[0].text;

const fixture = await sleeveWorkflowFixture();
const auth = await accessFixture();
const bindings = {
    ...auth.bindings, DB: fixture.db, PHYSICAL_COMPONENT_SIGNING_KEY: fixture.secret,
    NOTBGG_WRITE_LIMITER: { limit: async () => ({ success: true }) },
};
const render = await dashboardPreview(bindings);
const token = await auth.token();
fixture.sqlite.exec("UPDATE v2_collection_items SET record_scope = 'test' WHERE id = 2");

let requests = [];
let pageLoads = 0;
const server = createServer(async (request, response) => {
    try {
        const url = new URL(request.url, `http://127.0.0.1:${server.address().port}`);
        if (url.pathname === '/batch-test.js') {
            response.setHeader('content-type', 'text/javascript');
            response.end(script);
        } else if (url.pathname === '/api/admin/collection/components' && request.method === 'POST') {
            const chunks = [];
            for await (const chunk of request) chunks.push(chunk);
            const body = Buffer.concat(chunks);
            requests.push({ body: JSON.parse(body.toString()), key: request.headers['idempotency-key'] });
            if (requests.length === 1) {
                response.writeHead(429, { 'retry-after': '60' }).end();
            } else {
                const headers = new Headers(request.headers);
                headers.set('Cf-Access-Jwt-Assertion', token);
                const result = await handlePhysicalComponentRequest(new Request(url, { method: 'POST', headers, body }), bindings);
                response.writeHead(result.status, Object.fromEntries(result.headers)).end(await result.text());
            }
        } else if (url.pathname === '/admin/collection/2/components') {
            pageLoads++;
            const page = await render(new Request(url, { headers: { 'Cf-Access-Jwt-Assertion': token } }));
            response.writeHead(page.status, { 'content-type': 'text/html; charset=utf-8' });
            response.end((await page.text()).replace('</body>', '<script src="/batch-test.js"></script></body>'));
        } else {
            response.writeHead(404).end();
        }
    } catch (error) {
        response.writeHead(500).end(String(error));
    }
});
let browser, socket, profile;
try {
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    const temp = resolve(tmpdir());
    profile = await mkdtemp(join(temp, 'wf3a-edge-'));
    const edge = process.env.WF3A_EDGE_PATH ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
    browser = spawn(edge, [
        '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
        ...(process.env.WF3A_EDGE_LOCAL_TEST_MODE === '1' ? ['--no-sandbox'] : []),
        '--disable-background-networking', '--disable-component-update', '--disable-extensions', '--disable-sync',
        '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=127.0.0.1;localhost',
        '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank',
    ], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let launchError;
    let diagnostic = '';
    browser.on('error', error => { launchError = error; });
    browser.stderr.on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-2000); });

    async function until(check, label) {
        const deadline = Date.now() + 10_000;
        while (Date.now() < deadline) {
            const result = await check();
            if (result) return result;
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        throw new Error('Timed out: ' + label);
    }

    const port = await until(async () => {
        if (launchError) throw launchError;
        if (browser.exitCode !== null) throw new Error('Edge exited: ' + diagnostic);
        const line = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(error => {
            if (error.code === 'ENOENT') return '';
            throw error;
        });
        return Number(line.split('\n')[0]);
    }, 'Edge debug port');
    const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
        socket.addEventListener('open', resolve, { once: true });
        socket.addEventListener('error', reject, { once: true });
    });
    const pending = new Map();
    let sequence = 0;
    let dialogMessage;
    socket.addEventListener('message', ({ data }) => {
        const message = JSON.parse(data);
        if (message.method === 'Page.javascriptDialogOpening') {
            dialogMessage = message.params.message;
            void cdp('Page.handleJavaScriptDialog', { accept: true });
        }
        pending.get(message.id)?.(message);
    });
    function cdp(method, params = {}) {
        const id = ++sequence;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                pending.delete(id);
                reject(new Error(method + ' timed out'));
            }, 10_000);
            pending.set(id, answer => {
                clearTimeout(timer);
                pending.delete(id);
                if (answer.error) reject(new Error(answer.error.message));
                else resolve(answer.result);
            });
            socket.send(JSON.stringify({ id, method, params }));
        });
    }
    async function evaluate(fn, ...args) {
        const response = await cdp('Runtime.evaluate', {
            expression: '(' + fn.toString() + ')(...' + JSON.stringify(args) + ')',
            awaitPromise: true, returnByValue: true,
        });
        if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
        return response.result.value;
    }
    async function key(key, code, windowsVirtualKeyCode) {
        await cdp('Page.bringToFront');
        for (const type of ['keyDown', 'keyUp']) {
            await cdp('Input.dispatchKeyEvent', {
                type, key, code, windowsVirtualKeyCode, ...(type === 'keyDown' && key === 'Enter' ? { text: '\r' } : {}),
            });
        }
    }
    const text = selector => evaluate(selector => document.querySelector(selector)?.textContent?.trim(), selector);
    const click = selector => evaluate(selector => document.querySelector(selector).click(), selector);
    const paste = value => evaluate(value => { document.querySelector('[data-paste]').value = value; }, value);

    await cdp('Page.enable');
    await mkdir(screenshotDir, { recursive: true });

    for (const [lang, width] of [['zh-TW', 1280], ['zh-TW', 768], ['zh-TW', 375], ['en', 1280]]) {
        const en = lang === 'en';
        requests = [];
        await cdp('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false });
        const pageUrl = `http://127.0.0.1:${server.address().port}/admin/collection/2/components?scope=test&lang=${lang}`;
        await cdp('Page.navigate', { url: pageUrl });
        await until(() => evaluate(() => document.querySelector('[data-batch-editor]')?.disabled === false), 'batch mounted');
        assert.equal(await evaluate(() => document.querySelector('[data-component-batch]').open), false);
        assert.equal(await evaluate(() => Boolean(document.querySelector('[data-physical-action="create"] [name="actual"]'))), true);
        assert.match(await text('[data-component-batch] > summary'), en ? /Add components in bulk/ : /批次新增組件/);
        await evaluate(() => {
            document.querySelector('[data-component-management]').open = true;
            document.querySelector('[data-component-batch] > summary').focus();
        });
        await key('Enter', 'Enter', 13);
        assert.equal(await evaluate(() => document.querySelector('[data-component-batch]').open), true);
        await evaluate(() => document.querySelector('[data-add]').focus());
        await key('Enter', 'Enter', 13);
        assert.equal(await evaluate(() => document.activeElement?.dataset.field), 'name');
        await cdp('Input.insertText', { text: en ? 'Manual cards' : '手填卡牌' });

        async function screenshot(state) {
            if (width === 768) return;
            await evaluate(state => {
                const selector = {
                    running: '[data-progress]', finished: '[data-progress]',
                    invalid: '[data-rows] tr:has([aria-invalid="true"])', input: '[data-component-batch]',
                }[state];
                document.querySelector(selector).scrollIntoView({ block: state === 'running' || state === 'finished' ? 'center' : 'start' });
            }, state);
            const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
            await writeFile(join(screenshotDir, `${lang}-${width}-${state}.png`), Buffer.from(data, 'base64'));
        }

        const layout = await evaluate(() => {
            const root = document.querySelector('[data-component-batch]');
            const controls = [...root.querySelectorAll('summary, button, input, select, textarea')].filter(node => node.getClientRects().length);
            return {
                viewport: innerWidth, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
                undersized: controls.filter(node => node.getBoundingClientRect().height < 44)
                    .map(node => [node.tagName, node.textContent, node.getBoundingClientRect().height]),
                role: root.querySelector('[data-progress]').getAttribute('role'),
            };
        });
        assert.deepEqual(layout, { viewport: width, overflow: 0, undersized: [], role: 'status' });
        await screenshot('input');

        await paste(en ? 'Bad quantity\t0\nBad type\t2\tunrecognized' : '錯誤數量\t0\n錯誤類型\t2\tunrecognized');
        await click('[data-import]');
        await click('[data-start]');
        assert.equal(requests.length, 0);
        assert.equal(await evaluate(() => document.querySelectorAll('[data-rows] [aria-invalid="true"]').length), 2);
        await screenshot('invalid');
        await click('[data-rows] tr:nth-child(3) [data-remove]');
        await click('[data-rows] tr:nth-child(2) [data-remove]');
        await paste(en ? 'Tokens\t4\tToken\tPiece' : '標記組\t4\t標記\t件');
        await click('[data-import]');
        assert.equal(await evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))), true);

        await click('[data-start]');
        assert.match(dialogMessage, /2/);
        await until(async () => (await text('[data-progress]')).includes('60'), '429 countdown');
        assert.equal(requests.length, 1);
        assert.equal(await evaluate(() => document.querySelector('[data-batch-editor]').disabled), true);
        await screenshot('running');
        await evaluate(() => window.releaseBatchClock());
        await until(async () => (await text('[data-progress]')).includes(en ? 'Succeeded 2' : '成功 2'), 'completion');
        assert.equal(requests.length, 3);
        assert.equal(requests[0].key, requests[1].key);
        assert.equal(requests[2].body.type, 'token');
        assert.equal(requests[2].body.unit, 'piece');
        assert.equal(Object.hasOwn(requests[2].body, 'actual'), false);
        assert.equal(await evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true }))), true);
        await screenshot('finished');

        const loadsBefore = pageLoads;
        await click('[data-reload]');
        await until(() => pageLoads > loadsBefore, 'full page reload');
        await until(() => evaluate(() => document.readyState === 'complete' && document.querySelector('[data-component-batch]')?.open === false), 'reloaded section');
        console.log(`PASS ${lang} ${width}px`);
    }
} finally {
    socket?.close();
    if (browser && browser.pid && browser.exitCode === null) {
        const closed = new Promise(resolve => browser.once('close', resolve));
        browser.kill();
        await closed;
    }
    server.closeAllConnections();
    server.close();
    fixture.sqlite.close();
    auth.restore();
    if (profile && resolve(profile).startsWith(resolve(tmpdir()) + sep)
        && resolve(profile).split(sep).at(-1)?.startsWith('wf3a-edge-')) {
        await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
}
