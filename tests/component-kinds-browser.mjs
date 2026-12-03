// Offline browser regression against the rendered Admin page and a disposable SQLite fixture.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { build } from 'esbuild';

const bundle = async options => (await build({ bundle: true, write: false, ...options })).outputFiles[0].text;
const loaded = { exports: {} };
new Function('require', 'module', 'exports', await bundle({
    stdin: { resolveDir: process.cwd(), contents: [
        'export { dashboardPreview } from "./tests/helpers/admin-dashboard-preview.ts";',
        'export { accessFixture } from "./tests/helpers/notbgg-access-fixture.ts";',
        'export { sleeveWorkflowFixture } from "./tests/helpers/sleeve-workflow-fixture.ts";',
        'export { writePhysicalComponent } from "./src/lib/physical-component-management.ts";',
        'export { componentKinds } from "./src/lib/physical-component-values.ts";',
    ].join('\n') },
    platform: 'node', format: 'cjs', packages: 'external',
    define: { 'import.meta.url': JSON.stringify(import.meta.url), 'import.meta.env': 'undefined' },
}))(createRequire(import.meta.url), loaded, loaded.exports);
const { dashboardPreview, accessFixture, sleeveWorkflowFixture, writePhysicalComponent, componentKinds } = loaded.exports;
const fixture = await sleeveWorkflowFixture();
const write = (key, body) => writePhysicalComponent(fixture.db, fixture.secret, 'fixture', key, body);
const { id: mat } = await write('browser-create-mat', {
    action: 'create', collectionId: 1, name: 'CT fixture mat', type: 'playmat', unit: 'card', expected: 2, confirmed: true,
});
const auth = await accessFixture();
const token = await auth.token();
const render = await dashboardPreview({ ...auth.bindings, DB: fixture.db, PHYSICAL_COMPONENT_SIGNING_KEY: fixture.secret });
const fields = await readFile('src/components/PhysicalComponentFields.astro', 'utf8');
const batch = await readFile('src/components/admin/ComponentBatchCreate.astro', 'utf8');
const script = await bundle({ stdin: { resolveDir: process.cwd(), loader: 'ts', contents: [
    'import "./src/lib/physical-component-admin-controller.ts";',
    fields.match(/<script>([\s\S]*?)<\/script>/)[1],
    batch.match(/<script>([\s\S]*?)<\/script>/)[1].replace('../../lib/component-batch-controller', './src/lib/component-batch-controller'),
].join('\n') }, platform: 'browser', format: 'iife' });

const submissions = [];
const server = createServer(async (req, res) => {
    try {
        const url = new URL(req.url, 'http://' + req.headers.host);
        if (url.pathname === '/ct-controller.js') {
            res.writeHead(200, { 'content-type': 'text/javascript' }).end(script);
        } else if (req.method === 'POST' && url.pathname === '/api/admin/collection/components') {
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            const body = JSON.parse(Buffer.concat(chunks).toString());
            submissions.push(body);
            const result = await write(req.headers['idempotency-key'] ?? null, body);
            res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ success: true, data: result }));
        } else {
            const response = await render(new Request(url, { headers: { 'Cf-Access-Jwt-Assertion': token } }));
            const headers = new Headers(response.headers);
            headers.delete('content-length');
            res.writeHead(response.status, Object.fromEntries(headers)).end(
                (await response.text()).replace('</body>', '<script src="/ct-controller.js"></script></body>'));
        }
    } catch (error) {
        res.writeHead(500).end(String(error));
    }
});

async function until(fn, label) {
    for (let attempt = 0; attempt < 100; attempt++) {
        const result = await fn();
        if (result) return result;
        await delay(100);
    }
    throw new Error('Timed out: ' + label);
}

let browser, socket;
try {
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    const origin = 'http://127.0.0.1:' + server.address().port;
    const profile = await mkdtemp(join(tmpdir(), 'ct-edge-'));
    browser = spawn(process.argv[2] ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
        '--headless=new', '--disable-gpu', '--no-first-run', '--disable-background-networking',
        ...(process.env.D1_A3_EDGE_LOCAL_TEST_MODE === '1' ? ['--no-sandbox'] : []),
        '--disable-component-update', '--disable-extensions', '--disable-sync',
        '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=127.0.0.1;localhost',
        '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank',
    ], { windowsHide: true, stdio: 'ignore' });
    let browserError;
    browser.on('error', error => { browserError = error; });
    const port = await until(async () => {
        if (browserError) throw browserError;
        if (browser.exitCode !== null) throw new Error('Edge exited: ' + browser.exitCode);
        return Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '')).split('\n')[0]);
    }, 'Edge debug port');
    const target = await (await fetch('http://127.0.0.1:' + port + '/json/new?about:blank', { method: 'PUT' })).json();
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
        socket.addEventListener('open', resolve, { once: true });
        socket.addEventListener('error', reject, { once: true });
    });
    let sequence = 0;
    const calls = new Map();
    socket.addEventListener('message', ({ data }) => {
        const message = JSON.parse(data);
        calls.get(message.id)?.(message);
    });
    const cdp = (method, params = {}) => new Promise((resolve, reject) => {
        const id = ++sequence;
        const timer = setTimeout(() => { calls.delete(id); reject(new Error(method + ' timed out (command ' + id + ')')); }, 15000);
        calls.set(id, message => {
            clearTimeout(timer);
            calls.delete(id);
            if (message.error) reject(new Error(message.error.message));
            else resolve(message.result);
        });
        socket.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async (fn, ...args) => {
        const result = await cdp('Runtime.evaluate', {
            expression: '(' + fn.toString() + ')(...' + JSON.stringify(args) + ')', returnByValue: true,
        });
        if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
        return result.result.value;
    };
    const screenshot = async name => {
        await mkdir('docs/CT-screenshots', { recursive: true });
        const image = await cdp('Page.captureScreenshot', { format: 'png' });
        await writeFile(join('docs/CT-screenshots', name + '.png'), Buffer.from(image.data, 'base64'));
    };
    const create = 'form[data-physical-action="create"]';
    const edit = 'form[data-physical-action="edit"]:has([name="definitionId"][value="' + mat + '"])';
    for (const lang of ['zh-TW', 'en']) {
        for (const width of [1280, 768, 375]) {
            const url = origin + '/admin/collection/1/components?scope=production&copy=1&lang=' + lang;
            await cdp('Emulation.setDeviceMetricsOverride', { width, height: 950, deviceScaleFactor: 1, mobile: false });
            await cdp('Page.navigate', { url });
            try {
                await until(() => evaluate((selector, expectedUrl) => location.href === expectedUrl
                    && document.readyState === 'complete' && !!document.querySelector(selector), create, url), 'Admin page');
            } catch (error) {
                const observed = await evaluate(() => ({
                    url: location.href, title: document.title, message: document.body?.innerText.slice(0, 300),
                }));
                throw new Error('Rendered page did not expose the create form: ' + JSON.stringify(observed), { cause: error });
            }
            const result = await evaluate((selector, editSelector) => {
                const form = document.querySelector(selector);
                form.closest('details').open = true;
                const kind = form.elements.namedItem('type');
                const unit = form.elements.namedItem('unit');
                function set(input, value) {
                    input.value = value;
                    input.dispatchEvent(new Event('change', { bubbles: true }));
                }
                set(kind, 'playmat');
                const suggestion = unit.value;
                set(unit, 'pack');
                set(kind, 'rulebook');
                const manual = unit.value;
                set(kind, 'card');
                const card = unit.value;
                const saved = document.querySelector(editSelector).elements.namedItem('unit').value;
                kind.scrollIntoView({ block: 'center' });
                return { order: [...kind.options].map(option => option.value), suggestion, manual, card, saved };
            }, create, edit);
            assert.deepEqual(result, { order: componentKinds.map(kind => kind.code), suggestion: 'card', manual: 'pack', card: 'card', saved: 'card' });
            const capture = (lang === 'zh-TW' && [1280, 375].includes(width)) || (lang === 'en' && width === 1280);
            if (capture) {
                // A listbox shows the same options in a headless screenshot.
                await evaluate(selector => { document.querySelector(selector + ' [name=type]').size = 8; }, create);
                await screenshot('kinds-' + lang + '-' + width);
                await evaluate(selector => { document.querySelector(selector + ' [name=type]').size = 1; }, create);
                await evaluate(selector => {
                    const form = document.querySelector(selector);
                    for (let node = form; node; node = node.parentElement) if (node.tagName === 'DETAILS') node.open = true;
                    form.scrollIntoView({ block: 'center' });
                }, edit);
                await screenshot('playmat-' + lang + '-' + width);
            }
            const aliases = await evaluate(() => {
                const root = document.querySelector('[data-component-batch]');
                root.open = true;
                root.querySelector('[data-paste]').value = 'A\t2\t劇本冊\nB\t2\tPlaymats\nC\t2\tinsert\nD\t2\tSheets';
                root.querySelector('[data-import]').click();
                root.scrollIntoView({ block: 'start' });
                return [...root.querySelectorAll('tbody [data-field=type]')].map(field => [field.value, field.getAttribute('aria-invalid')]);
            });
            assert.deepEqual(aliases, [['rulebook', 'false'], ['playmat', 'false'], ['insert', 'false'], ['Sheets', 'true']]);
            if (capture) await screenshot('batch-' + lang + '-' + width);
        }
    }

    const before = submissions.length;
    await evaluate(selector => {
        const form = document.querySelector(selector);
        for (let node = form; node; node = node.parentElement) if (node.tagName === 'DETAILS') node.open = true;
    }, edit);
    const blocked = await evaluate(selector => {
        const form = document.querySelector(selector);
        const kind = form.elements.namedItem('type');
        kind.value = 'currency';
        const expected = form.elements.namedItem('expected');
        expected.value = '3';
        expected.dispatchEvent(new Event('input', { bubbles: true }));
        form.requestSubmit();
        return { focused: document.activeElement === kind, notice: form.querySelector('[data-quantity-notice]').textContent };
    }, edit);
    assert.equal(blocked.focused, true);
    assert.match(blocked.notice, /Save the kind change first/);
    assert.equal(submissions.length, before);
    await evaluate(selector => {
        const form = document.querySelector(selector);
        form.elements.namedItem('type').value = 'playmat';
        form.elements.namedItem('reason').value = 'Fixture correction';
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    }, edit);
    await until(() => submissions.length === before + 1, 'quantity preview');
    assert.equal(submissions[before].action, 'quantity-preview');
    assert.equal(submissions[before].type, 'other');
    assert.equal(Object.hasOwn(submissions[before], 'kindChanged'), false);
    // Reload to dismiss the preview, then save just the kind.
    await cdp('Page.reload');
    await until(() => evaluate(selector => document.readyState === 'complete'
        && !!document.querySelector(selector) && !document.querySelector('dialog[open]'), edit), 'reloaded edit form');
    await evaluate(selector => {
        const form = document.querySelector(selector);
        form.elements.namedItem('type').value = 'currency';
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    }, edit);
    await until(() => fixture.sqlite.prepare('SELECT component_kind FROM v2_component_definitions WHERE id=?').get(mat).component_kind
        === 'currency', 'ordinary edit persisted');
    assert.equal(submissions[before + 1].action, 'edit');
    assert.equal(submissions[before + 1].kindChanged, true);
    console.log('6 language/viewport combinations, K14 and all 3 K15 branches passed');
} finally {
    socket?.close();
    browser?.kill();
    server.closeAllConnections();
    server.close();
    auth.restore();
    fixture.sqlite.close();
}
