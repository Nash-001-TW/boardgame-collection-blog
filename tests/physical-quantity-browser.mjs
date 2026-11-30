// Candidate only: rendered R06 form + actual controller + authenticated API against disposable SQLite.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
const output = process.argv[2];
const photoMode = process.argv[3] === '--photos';
if (!output) throw new Error('A disposable artifact directory is required');
// A4 validation leaves the reviewed A3 screenshots intact.
const screenshots = join(output, 'D1-A3-screenshots');
const historyScreenshots = join(output, 'D1-A4-screenshots');
await mkdir(output, { recursive: !photoMode });

// Resolve the fixture's extensionless TypeScript imports without changing the authorized Node command.
const harness = await build({
    stdin: {
        resolveDir: process.cwd(),
        contents: 'export { handlePhysicalComponentRequest } from "./src/lib/physical-component-admin-api.ts";' +
            'export { adminPhotoPath, handleComponentPhotoRead, handleComponentPhotoWrite } from "./src/lib/component-photo-api.ts";' +
            'export { memoryPhotoStore } from "./tests/helpers/component-photo-store.ts";' +
            'export { dashboardPreview } from "./tests/helpers/admin-dashboard-preview.ts";' +
            'export { accessFixture } from "./tests/helpers/notbgg-access-fixture.ts";' +
            'export { writePhysicalComponent } from "./src/lib/physical-component-management.ts";' +
            'export { sleeveWorkflowFixture } from "./tests/helpers/sleeve-workflow-fixture.ts";',
    },
    bundle: true, write: false, format: 'cjs', platform: 'node', packages: 'external',
    define: { 'import.meta.url': JSON.stringify(import.meta.url), 'import.meta.env': 'undefined' },
});
const loaded = { exports: {} };
new Function('require', 'module', 'exports', harness.outputFiles[0].text)(
    createRequire(import.meta.url), loaded, loaded.exports,
);
const { handlePhysicalComponentRequest, dashboardPreview, accessFixture, sleeveWorkflowFixture,
    adminPhotoPath, handleComponentPhotoRead, handleComponentPhotoWrite, memoryPhotoStore, writePhysicalComponent } = loaded.exports;
const fixture = await sleeveWorkflowFixture();
const auth = await accessFixture();
let server, browser, ws;
const submitted = [];
let nextCommit;
let blockedCommitKey;
let rejectStatus = false;
let rejectCreateCount = false;
let nextBoxCount;
let failBoxRead = false;
let nextApplicabilityBusy = false;
let failBoxHistory = false;
let replayNextCreate = false;
let dropCreateReply = false;
let rejectBoxEdit = false;
let holdBoxRefresh = false;
let releaseBoxRefresh;
let releaseBoxCount;
let releaseCommit;
const timeoutMs = 4_000;

async function until(check, label) {
    const deadline = Date.now() + 15_000;
    let lastError;
    while (Date.now() < deadline) {
        try {
            if (await check()) return;
        } catch (error) {
            // Page reload can invalidate an evaluation context.
            lastError = error;
        }
        await new Promise(resolve => setTimeout(resolve, 75));
    }
    throw new Error('Timed out: ' + label, { cause: lastError });
}

try {
    const bindings = { ...auth.bindings, DB: fixture.db, PHYSICAL_COMPONENT_SIGNING_KEY: fixture.secret,
        NOTBGG_WRITE_LIMITER: { limit: async () => ({ success: true }) }, COMPONENT_PHOTOS: memoryPhotoStore() };
    const renderPage = await dashboardPreview(bindings);
    const token = await auth.token();
    const entry = 'src/lib/physical-component-admin-controller.ts';
    const source = await readFile(entry, 'utf8');
    const productionTimeout = 'setTimeout(() => controller.abort(), quantityTimeoutMs)';
    assert.ok(source.includes(productionTimeout), 'test timeout injection must match the production constant');
    const script = (await build({
        stdin: { contents: source.replace(productionTimeout,
            'setTimeout(() => controller.abort(), window.d1QuantityTimeoutForTest ?? quantityTimeoutMs)'),
            sourcefile: entry, resolveDir: 'src/lib', loader: 'ts' },
        bundle: true, write: false, platform: 'browser', format: 'iife',
    })).outputFiles[0].text;
    fixture.sqlite.exec("UPDATE v2_owned_copies SET copy_label = 'Open box' WHERE id = 1");
    fixture.sqlite.exec('UPDATE v2_copy_components SET actual_quantity = 28 WHERE owned_copy_id = 1');
    server = createServer(async (req, res) => {
        try {
            const url = new URL(req.url, 'http://' + req.headers.host);
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            const request = new Request(url, { method: req.method, headers: req.headers,
                body: req.method === 'POST' ? Buffer.concat(chunks) : undefined });
            let response;
            if (url.pathname === '/api/admin/collection/components') {
                const raw = await request.clone().text();
                const body = JSON.parse(raw);
                const key = request.headers.get('Idempotency-Key');
                submitted.push({ body, raw, key });
                if (body.action === 'quantity-commit') {
                    // Edge may retry a dropped HTTP exchange before fetch rejects. Keep dropping this
                    // operation until the controller reaches its explicit status check.
                    if (key === blockedCommitKey) { res.destroy(); return; }
                    const mode = nextCommit;
                    nextCommit = undefined;
                    if (mode === 'not-delivered') {
                        blockedCommitKey = key;
                        res.destroy();
                        return;
                    }
                    if (mode === 'timeout') return; // Wait for the controller to abort; leave SQLite untouched.
                    if (mode === 'hold') await new Promise(resolve => { releaseCommit = resolve; });
                    response = await handlePhysicalComponentRequest(request, bindings);
                    if (mode === 'lost-reply' && response.ok) {
                        blockedCommitKey = key;
                        res.destroy();
                        return;
                    }
                } else if (body.action === 'create' && replayNextCreate) {
                    replayNextCreate = false;
                    response = await handlePhysicalComponentRequest(request, bindings);
                    if (response.ok) {
                        const result = await response.json();
                        response = Response.json({ ...result, data: { ...result.data, replayed: true } });
                    }
                } else if (body.action === 'create' && dropCreateReply) {
                    dropCreateReply = false;
                    response = await handlePhysicalComponentRequest(request, bindings);
                    if (response.ok) return; // Let the browser time out after the actual commit.
                } else if (body.action === 'edit' && rejectBoxEdit) {
                    rejectBoxEdit = false;
                    response = Response.json({ success: false, error: { code: 'COMPONENT_STATE_CHANGED' } }, { status: 409 });
                } else if (body.action === 'applicability' && nextApplicabilityBusy) {
                    nextApplicabilityBusy = false;
                    response = Response.json({ success: false, error: { code: 'BOX_STATE_BUSY' } }, { status: 409 });
                } else if (body.action === 'count' && nextBoxCount) {
                    const failure = nextBoxCount;
                    nextBoxCount = undefined;
                    if (failure === 'timeout') return;
                    if (failure === 'lost-success') {
                        response = await handlePhysicalComponentRequest(request, bindings);
                        assert.equal(response.status, 200);
                        response = Response.json({ success: false, error: { code: 'SERVICE_UNAVAILABLE' } }, { status: 503 });
                    } else if (failure === 'hold-success') {
                        response = await handlePhysicalComponentRequest(request, bindings);
                        await new Promise(resolve => { releaseBoxCount = resolve; });
                    } else {
                        const status = failure === 'SERVICE_UNAVAILABLE' ? 503 : 409;
                        response = failure === 'unknown' ? new Response('unknown response') :
                            Response.json({ success: false, error: { code: failure } }, { status });
                    }
                } else if (body.action === 'count' && rejectCreateCount) {
                    rejectCreateCount = false;
                    response = Response.json({ success: false, error: { code: 'SERVICE_UNAVAILABLE' } }, { status: 503 });
                } else if (body.action === 'quantity-status' && rejectStatus) {
                    rejectStatus = false;
                    response = Response.json({ success: false, error: { code: 'FORBIDDEN' } }, { status: 403 });
                } else {
                    if (body.action === 'quantity-status' && key === blockedCommitKey) blockedCommitKey = undefined;
                    response = await handlePhysicalComponentRequest(request, bindings);
                }
            } else if (photoMode && url.pathname === adminPhotoPath) {
                response = await handleComponentPhotoWrite(request, bindings);
            } else if (photoMode && url.pathname.startsWith(adminPhotoPath + '/')) {
                response = await handleComponentPhotoRead(request, bindings, url.pathname.split('/').at(-1), true);
            } else if (photoMode && url.pathname.startsWith('/media/components/')) {
                response = await handleComponentPhotoRead(request, bindings, url.pathname.split('/').at(-1), false);
            } else if (url.pathname === '/physical-controller.js') {
                response = new Response(script, { headers: { 'Content-Type': 'text/javascript' } });
            } else {
                const originalBatch = bindings.DB.batch;
                const originalPrepare = bindings.DB.prepare;
                if (failBoxHistory) bindings.DB.prepare = sql => {
                    if (sql.includes('FROM v2_count_events e JOIN')) throw new Error('Synthetic history read failure');
                    return originalPrepare(sql);
                };
                if (failBoxRead) bindings.DB.batch = async () => { throw new Error('Injected box progress read failure'); };
                let rendered;
                try {
                    rendered = await renderPage(request);
                } finally {
                    bindings.DB.batch = originalBatch;
                    bindings.DB.prepare = originalPrepare;
                }
                response = new Response((await rendered.text()).replace('</body>', '<script src="/physical-controller.js"></script></body>'),
                    { status: rendered.status, headers: rendered.headers });
                if (holdBoxRefresh && url.pathname === '/admin/collection/2/components') {
                    holdBoxRefresh = false;
                    await new Promise(resolve => { releaseBoxRefresh = resolve; });
                }
            }
            const headers = new Headers(response.headers);
            headers.delete('Content-Length');
            res.writeHead(response.status, Object.fromEntries(headers));
            res.end(Buffer.from(await response.arrayBuffer()));
        } catch (error) {
            res.writeHead(500);
            res.end(String(error));
        }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    const profile = await mkdtemp(join(output, 'r06-edge-'));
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
    const browserGets = [];
    ws.addEventListener('message', ({ data }) => {
        const message = JSON.parse(data);
        if (message.method === 'Network.requestWillBeSent' && message.params.request.method === 'GET') {
            browserGets.push(message.params.request.url);
        }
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
    async function evaluate(fn, ...args) {
        const response = await cdp('Runtime.evaluate', {
            expression: '(' + fn.toString() + ')(...' + JSON.stringify(args) + ')',
            awaitPromise: true, returnByValue: true,
        });
        if (response.exceptionDetails) throw new Error(response.exceptionDetails.text);
        return response.result.value;
    }
    const select = 'form[data-physical-action="edit"]:has(input[name="definitionId"][value="' + fixture.cardId + '"])';
    const dialog = '[data-d1-preview]';
    const status = () => evaluate(() => document.querySelector('[data-physical-status]')?.textContent ?? '');
    const history = key => key
        ? fixture.sqlite.prepare('SELECT COUNT(*) n FROM d1_quantity_history WHERE operation_id = ?').get(key).n
        : fixture.sqlite.prepare('SELECT COUNT(*) n FROM d1_quantity_history').get().n;
    const field = name => evaluate((selector, name) => document.querySelector(selector)?.elements.namedItem(name)?.value, select, name);
    const pending = () => evaluate(id => JSON.parse(sessionStorage.getItem(
        'physical-quantity-pending:v1:' + location.pathname + ':' + id)), fixture.cardId);
    const visible = selector => evaluate(selector => {
        const element = document.querySelector(selector);
        return !!element?.getClientRects().length;
    }, selector);
    const locked = () => evaluate(selector => {
        const form = document.querySelector(selector);
        return form.elements.namedItem('expected').disabled && form.querySelector('[data-quantity-submit]').disabled;
    }, select);
    const text = selector => evaluate(selector => document.querySelector(selector)?.textContent.trim(), selector);
    const click = selector => evaluate(selector => document.querySelector(selector).click(), selector);
    const esc = async () => {
        await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    };
    const change = (expected, reason = '') => evaluate((selector, expected, reason) => {
        const form = document.querySelector(selector);
        form.closest('[data-component-management]').open = true;
        form.closest('details').open = true;
        const input = form.elements.namedItem('expected');
        input.value = String(expected);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        form.elements.namedItem('reason').value = reason;
    }, select, expected, reason);
    const submit = () => click(select + ' [data-quantity-submit]');
    const preview = async expected => {
        await change(expected, 'Synthetic browser correction');
        await submit();
        await until(() => visible(dialog), 'quantity preview');
    };
    const action = name => click(select + ' [data-quantity-action="' + name + '"]');
    const confirm = () => click('[data-d1-confirm]');
    const recovery = select + ' [data-quantity-recovery]';
    const retry = select + ' [data-quantity-action="retry"]';
    const submittedAs = action => submitted.filter(request => request.body.action === action);
    const pass = name => console.log('PASS ' + name);
    async function viewport(width, height) {
        await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 768 });
    }
    async function capture(name, target, destination = screenshots) {
        await mkdir(destination, { recursive: true });
        for (const [layout, width, height] of [['desktop', 1440, 1000], ['mobile', 375, 900]]) {
            await viewport(width, height);
            await evaluate(async target => {
                const node = document.querySelector(target);
                if (!node?.getClientRects().length) throw new Error('Screenshot target is missing: ' + target);
                if (node instanceof HTMLDialogElement) node.scrollTop = 0;
                else node.scrollIntoView({ block: 'center', behavior: 'instant' });
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            }, target);
            if (target === dialog && width === 375) {
                const geometry = await evaluate(selector => {
                    const box = document.querySelector(selector).getBoundingClientRect();
                    return [Math.round(box.width), Math.round(box.height), Math.round(box.bottom)];
                }, dialog);
                assert.deepEqual(geometry, [width, height, height]);
            }
            const { data } = await cdp('Page.captureScreenshot', { format: 'png', fromSurface: true });
            await writeFile(join(destination, layout + '-' + name + '.png'), Buffer.from(data, 'base64'));
        }
        await viewport(1440, 1000);
    }
    await cdp('Page.enable');
    await cdp('Network.enable');
    await cdp('Network.setExtraHTTPHeaders', { headers: { 'Cf-Access-Jwt-Assertion': token } });
    await viewport(1440, 1000);
    await cdp('Page.navigate', { url: origin + '/admin/collection/1/components' });
    await until(async () => await field('previousExpected') === '30', 'R06 edit form');

    if (photoMode) {
        const photoDialog = '[data-component-photo-dialog]';
        const opener = '[data-component-photo-open="' + fixture.cardId + '"]';
        const count = '[data-component-thumb]' + opener;
        const manage = '[data-physical-component-list] ' + opener;
        const previewImage = '[data-photo-preview]';
        const getPhoto = () => fixture.sqlite.prepare('SELECT * FROM v2_component_photos WHERE definition_id=?').get(fixture.cardId);
        await cdp('DOM.enable');
        async function choose(color, name) {
            const png = await evaluate(color => {
                const canvas = document.createElement('canvas');
                canvas.width = 1800;
                canvas.height = 900;
                const context = canvas.getContext('2d');
                context.fillStyle = color;
                context.fillRect(0, 0, 1800, 900);
                return canvas.toDataURL('image/png').split(',')[1];
            }, color);
            const imagePath = resolve(output, name + '.png');
            await writeFile(imagePath, Buffer.from(png, 'base64'));
            const { root } = await cdp('DOM.getDocument');
            const { nodeId } = await cdp('DOM.querySelector', { nodeId: root.nodeId, selector: '[data-photo-input="file"]' });
            assert.ok(nodeId);
            await cdp('DOM.setFileInputFiles', { nodeId, files: [imagePath] });
            await until(() => evaluate(selector => {
                const image = document.querySelector(selector);
                return !image.hidden && image.complete && image.naturalWidth === 1600 && image.naturalHeight === 800;
            }, previewImage), 'encoded photo preview');
        }
        async function photoScreenshots(name, target) {
            for (const width of [1280, 375]) {
                await viewport(width, 900);
                await evaluate(async selector => {
                    const element = document.querySelector(selector);
                    element.scrollIntoView({ block: 'center' });
                    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                }, target);
                const size = await evaluate(selector => Math.round(document.querySelector(selector).getBoundingClientRect().width), count);
                assert.equal(size, width === 1280 ? 112 : 80);
                const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
                await writeFile(join(output, name + '-zh-' + width + '.png'), Buffer.from(data, 'base64'));
            }
            await viewport(1280, 900);
        }
        const readPublic = key => fetch(origin + '/media/components/' + key);
        await evaluate(() => { document.querySelector('[data-component-management]').open = true; });
        await click(manage);
        assert.equal(await visible(photoDialog), true);
        assert.match(await text(photoDialog), /照片會套用到所有副本/);
        assert.equal(await evaluate(() => document.querySelector('[data-photo-input="camera"]').getAttribute('capture')), 'environment');
        await choose('#3069a8', 'fixture-blue');
        assert.equal(getPhoto(), undefined);
        await photoScreenshots('preview', photoDialog);
        pass('management entry, camera field, file picker and preview before upload');
        await click('[data-photo-save]');
        await until(async () => getPhoto()?.revision === 1 && await visible(count + ' img')
            && await evaluate(selector => document.querySelector(selector)?.naturalWidth === 224, count + ' img'), 'first thumbnail');
        const first = getPhoto();
        assert.equal(first.width, 1600);
        assert.equal((await readPublic(first.object_key)).status, 200);
        await photoScreenshots('count-photo', count);
        pass('confirmed upload and responsive R06 thumbnail');

        await click(count);
        await until(() => evaluate(() => document.querySelector('[data-photo-current]')?.naturalWidth === 1600), 'full photo from count card');
        await choose('#b74639', 'fixture-red');
        assert.equal(getPhoto().revision, 1);
        await click('[data-photo-private]');
        await click('[data-photo-save]');
        await until(async () => getPhoto()?.revision === 2 && await evaluate((selector, key) =>
            document.querySelector(selector)?.src.endsWith('/' + key), count + ' img', getPhoto().thumb_key), 'replacement thumbnail');
        const second = getPhoto();
        assert.notEqual(first.object_key, second.object_key);
        assert.equal(second.is_public, 0);
        assert.equal((await readPublic(first.object_key)).status, 404);
        assert.equal((await readPublic(second.object_key)).status, 404);
        pass('count entry opens full photo and replaces it with a private photo');

        await click(count);
        await until(() => evaluate(() => document.querySelector('[data-photo-current]')?.naturalWidth === 1600
            && document.querySelector('[data-photo-private]').checked), 'private photo in Admin');
        const cache = await evaluate(async selector => {
            const response = await fetch(document.querySelector(selector).src);
            return [response.status, response.headers.get('Cache-Control')];
        }, '[data-photo-current]');
        assert.equal(cache[0], 200);
        assert.match(cache[1], /no-store/);
        await click('[data-photo-private]');
        await click('[data-photo-save]');
        await until(async () => getPhoto()?.revision === 3 && await evaluate((selector, key) =>
            document.querySelector(selector)?.src.endsWith('/' + key), count + ' img', getPhoto().thumb_key), 'visibility-only save');
        const third = getPhoto();
        assert.equal((await readPublic(third.object_key)).status, 200);
        pass('private Admin read and visibility-only save rotate the URLs');

        await click(count);
        const confirmOpened = new Promise(resolve => {
            ws.addEventListener('message', function onMessage({ data }) {
                if (JSON.parse(data).method !== 'Page.javascriptDialogOpening') return;
                ws.removeEventListener('message', onMessage);
                resolve();
            });
        });
        await evaluate(() => { setTimeout(() => document.querySelector('[data-photo-remove]').click(), 0); });
        await confirmOpened;
        await cdp('Page.handleJavaScriptDialog', { accept: true });
        await until(async () => !getPhoto() && await visible(count + ' svg') && !await visible(photoDialog), 'photo removal');
        assert.equal((await readPublic(third.object_key)).status, 404);
        assert.equal(fixture.sqlite.prepare('SELECT COUNT(*) AS n FROM v2_component_photo_orphans').get().n, 6);
        await photoScreenshots('removed', count);
        pass('removal restores the generic icon and queues all six old R2 objects');
    } else {

    await change(30);
    assert.equal(await visible(select + ' [data-quantity-reason]'), false);
    assert.equal(await text(select + ' [data-quantity-submit]'), '儲存');
    await change(31);
    assert.equal(await visible(select + ' [data-quantity-reason]'), true);
    assert.equal(await text(select + ' [data-quantity-submit]'), '預覽更正');
    assert.equal(await evaluate(selector => document.querySelector(selector + ' [name="reason"]').required, select), true);
    await submit();
    assert.equal(submitted.length, 0);
    await change(30);
    assert.equal(await visible(select + ' [data-quantity-reason]'), false);
    assert.equal(await text(select + ' [data-quantity-submit]'), '儲存');
    await change(31, '合成測試：校正基本版卡牌');
    await capture('form', select + ' [data-quantity-reason]');
    pass('reason visibility, button labels and blank reason');

    await submit();
    await until(() => visible(dialog), 'first preview');
    assert.equal(submitted[0].key, null);
    assert.deepEqual(await evaluate(() => [...document.querySelectorAll('[data-d1-details] details')].map(group => group.open)),
        [true, false, false]);
    assert.match(await text('[data-d1-details]'), /Open box/);
    assert.equal(await evaluate(() => document.activeElement.matches('[data-d1-title]')), true);
    await capture('preview', dialog);
    await click('[data-d1-cancel]');
    assert.equal(await visible(dialog), false);
    assert.equal(await pending(), null);
    assert.equal(history(), 0);
    pass('cancel leaves no receipt or pending operation');

    await preview(31);
    await esc();
    await until(() => evaluate(selector => document.activeElement.matches(selector + ' [data-quantity-submit]'), select), 'Esc restores focus');
    assert.equal(await visible(dialog), false);
    assert.equal(await pending(), null);

    await preview(31);
    nextCommit = 'hold';
    await confirm();
    await until(() => releaseCommit, 'held commit request');
    assert.equal((await pending()).key, submittedAs('quantity-commit').at(-1).key);
    assert.equal(await evaluate(() => document.querySelector('[data-d1-confirm]').disabled &&
        document.querySelector('[data-d1-cancel]').disabled), true);
    await esc();
    assert.equal(await visible(dialog), true, 'pending commit unexpectedly closed the dialog: ' + await text(recovery));
    await capture('sending', dialog);
    releaseCommit();
    releaseCommit = undefined;
    pass('Esc closes before sending and is ignored during commit');
    await until(async () => await field('previousExpected') === '31' && (await status()).includes('30 → 31'), 'commit reload');
    assert.equal(history(), 1);
    assert.equal(await pending(), null);
    await capture('success', '[data-physical-status]');
    pass('successful commit reloads with new value and one receipt');

    const historyPanel = 'article:has(input[name="definitionId"][value="' + fixture.cardId + '"]) [data-d1-history]';
    const historyEntry = historyPanel + ' [data-d1-history-entry]';
    const historyDetail = historyEntry + ' [data-d1-history-detail]';
    assert.equal(await text(historyPanel + ' > summary'), '更正歷史（1）');
    assert.equal(await evaluate(selector => document.querySelector(selector).open, historyPanel), false);
    await click('[data-component-management] > summary');
    await capture('history-collapsed', historyPanel, historyScreenshots);
    await click(historyPanel + ' > summary');
    assert.match(await text(historyEntry + ' > summary'), /30 → 31 張.*Synthetic browser correction/s);
    await click(historyEntry + ' > summary');
    assert.equal(await visible(historyDetail), true);
    const openBox = await evaluate(selector => {
        const row = [...document.querySelectorAll(selector + ' tbody tr')].find(row => row.cells[0].textContent.includes('Open box'));
        return row && [...row.cells].slice(1).map(cell => cell.textContent.trim());
    }, historyDetail);
    assert.deepEqual(openBox, ['28', '缺 2 張', '缺 3 張']);
    await capture('history-expanded', historyPanel, historyScreenshots);
    pass('history after reload shows one receipt, its reason and frozen per-copy assessment');

    await preview(32);
    nextCommit = 'lost-reply';
    await confirm();
    await until(() => visible(recovery), 'lost reply');
    assert.equal(history(), 2);
    assert.equal(await locked(), true);
    assert.equal(await visible(retry), false);
    await capture('unknown-step-1', recovery);
    await action('status');
    await until(async () => await field('previousExpected') === '32' && (await status()).includes('31 → 32'), 'lost reply status');
    assert.equal(await pending(), null);
    assert.equal(history(), 2);
    pass('lost response after write resolves via status');

    await preview(33);
    nextCommit = 'not-delivered';
    await confirm();
    await until(() => visible(recovery), 'undelivered request');
    const dropped = submittedAs('quantity-commit').at(-1);
    assert.equal(history(dropped.key), 0);
    await action('status');
    await until(() => visible(retry), 'status still unknown');
    assert.equal(history(dropped.key), 0);
    await capture('unknown-step-2', recovery);
    await action('retry');
    await until(async () => await field('previousExpected') === '33' && (await status()).includes('32 → 33'), 'same operation retry');
    const replay = submittedAs('quantity-commit').at(-1);
    assert.equal(replay.raw, dropped.raw);
    assert.equal(replay.key, dropped.key);
    assert.equal(history(dropped.key), 1);
    assert.equal(history(), 3);
    pass('undelivered request is resent with identical content and exactly one receipt');

    await preview(34);
    nextCommit = 'timeout';
    await evaluate(value => { window.d1QuantityTimeoutForTest = value; }, timeoutMs);
    const started = Date.now();
    await confirm();
    await until(() => visible(recovery), 'commit abort timeout');
    assert.ok(Date.now() - started >= timeoutMs - 100);
    assert.equal(await locked(), true);
    assert.equal(history(), 3);
    const timedOut = await pending();
    assert.ok(timedOut?.key);
    assert.match(await text('[data-box-summary]'), /可能不是最新/);
    pass('injected timeout leaves pending operation and locks quantity');

    rejectStatus = true;
    await action('status');
    await until(async () => (await text(recovery)).includes('無法查詢結果'), 'status 403');
    assert.deepEqual(await pending(), timedOut);
    assert.equal(await locked(), true);
    assert.equal(await visible(retry), false);
    pass('status 403 preserves pending operation');

    const checksBeforeReload = submittedAs('quantity-status').length;
    await cdp('Page.reload');
    await until(async () => submittedAs('quantity-status').length === checksBeforeReload + 1 &&
        (await text(recovery)).includes('請先查詢結果'), 'automatic status on reload');
    assert.deepEqual(await pending(), timedOut);
    assert.equal(await visible(retry), false);
    assert.equal(history(), 3);
    await action('status');
    await until(() => visible(retry), 'manual status after automatic check');
    assert.equal(submittedAs('quantity-status').length, checksBeforeReload + 2);
    await action('retry');
    await until(async () => await field('previousExpected') === '34' && (await status()).includes('33 → 34'), 'timeout recovery');
    assert.equal(history(timedOut.key), 1);
    pass('reload checks pending operation once without submitting a write');

    await preview(35);
    const countResponse = await evaluate(async definitionId => {
        const form = document.querySelector('form[data-physical-action="count"]:has([name="definitionId"][value="' + definitionId + '"])');
        const data = new FormData(form);
        const response = await fetch('/api/admin/collection/components', {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'X-NotBGG-Request': '1', 'Idempotency-Key': crypto.randomUUID() },
            body: JSON.stringify({ action: 'count', definitionId, definitionRevision: Number(data.get('definitionRevision')),
                copyId: Number(data.get('copyId')), revision: Number(data.get('revision')), actual: 29, countedOn: '2026-01-05' }),
        });
        return response.status;
    }, fixture.cardId);
    assert.equal(countResponse, 200);
    await confirm();
    const rejection = select + ' [data-quantity-notice]';
    await until(async () => (await text(rejection)).includes('預覽之後資料有變動'), 'superseded confirmation');
    assert.match(await text('[data-box-summary]'), /可能不是最新/);
    assert.equal(await pending(), null);
    assert.equal(await locked(), false);
    assert.equal(history(), 4);
    assert.equal(await field('previousExpected'), '34');
    await capture('not-committed', rejection);
    await action('preview');
    await until(() => visible(dialog), 'preview again after superseded');
    await click('[data-d1-cancel]');
    pass('count supersedes preview, clears pending, unlocks and allows a new preview');

    await change(34);
    await evaluate(selector => document.querySelector(selector + ' [name="name"]').value = 'Ordinary browser rename', select);
    await submit();
    await until(async () => await field('name') === 'Ordinary browser rename' && (await status()).includes('已儲存'), 'ordinary edit');
    assert.equal(history(), 4);
    pass('ordinary edit saves without a quantity receipt');
    const p0aScreenshots = join(output, 'P0A-screenshots');
    const row = '[data-count-row]:has(form[data-physical-action="count"] [name="definitionId"][value="' + fixture.cardId + '"])';
    const toggle = row + ' [data-applicability-toggle]';
    const trail = '[data-applicability-history="' + fixture.cardId + '"]';
    const countForm = row + ' form[data-physical-action="count"]';
    const opening = origin + '/admin/collection/1/components?copy=1';
    const english = opening + '&lang=en';
    const snapshot = async (name, selector, width) => {
        await viewport(width, 950);
        await evaluate(async selector => {
            const node = document.querySelector(selector);
            assertVisible(node);
            node.scrollIntoView({ block: 'center', behavior: 'instant' });
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            function assertVisible(element) {
                if (!element?.getClientRects().length) throw new Error('Missing screenshot target: ' + selector);
            }
        }, selector);
        assert.ok(await evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
        const { data } = await cdp('Page.captureScreenshot', { format: 'png', fromSurface: true });
        await mkdir(p0aScreenshots, { recursive: true });
        await writeFile(join(p0aScreenshots, name + '-' + width + '.png'), Buffer.from(data, 'base64'), { flag: 'wx' });
    };
    const setApplicable = async (prompt, selector = toggle) => {
        const opened = new Promise(resolve => {
            const listener = ({ data }) => {
                const event = JSON.parse(data);
                if (event.method !== 'Page.javascriptDialogOpening') return;
                ws.removeEventListener('message', listener);
                resolve(event.params);
            };
            ws.addEventListener('message', listener);
        });
        const clicked = click(selector);
        const event = await Promise.race([opened, clicked.then(() => { throw new Error('Missing confirmation dialog'); })]);
        assert.equal(event.type, 'confirm');
        assert.match(event.message, prompt);
        await cdp('Page.handleJavaScriptDialog', { accept: true });
        await clicked;
    };
    const excluded = () => visible(row + ' [data-applicability-excluded]');
    const useCopy = id => evaluate(id => {
        const picker = document.querySelector('[data-count-copy]');
        picker.value = String(id);
        picker.dispatchEvent(new Event('change', { bubbles: true }));
    }, id);
    const showTrail = async () => evaluate(selector => {
        const history = document.querySelector(selector);
        for (let parent = history; parent; parent = parent.parentElement) {
            if (parent instanceof HTMLDetailsElement) parent.open = true;
        }
    }, trail);

    await cdp('Page.navigate', { url: opening });
    await until(async () => await text(row + ' [data-count-current]') === '29', 'original count');
    await evaluate(() => { window.applicabilityNavigationMarker = true; });
    for (const width of [375, 768, 1280]) await snapshot('zh-before-confirm', toggle, width);
    await setApplicable(/#1 Open box 不適用.*Ordinary browser rename/);
    await until(excluded, 'excluded copy');
    assert.equal(await evaluate(() => window.applicabilityNavigationMarker), true);
    assert.equal(await evaluate(selector => document.querySelector(selector).classList.contains('count-excluded'), row), true);
    assert.equal(await visible(countForm), false);
    for (const width of [375, 768, 1280]) await snapshot('zh-after-confirm', toggle, width);
    pass('applicability fades only the selected row without navigation');

    await cdp('Page.reload');
    await until(async () => await excluded() && !await evaluate(() => window.applicabilityNavigationMarker), 'persisted exclusion after reload');
    await preview(35);
    assert.match(await text('[data-d1-excluded]'), /不列入 1 盒/);
    await click('[data-d1-cancel]');
    pass('D1 preview includes the inapplicable copy in the exclusion count');

    await useCopy(2);
    await until(() => visible(countForm), 'other copy count form');
    await evaluate(selector => {
        const input = document.querySelector(selector + ' [name="actual"]');
        input.value = '27';
        input.dispatchEvent(new Event('input', { bubbles: true }));
    }, countForm);
    await click(countForm + ' [data-count-save]');
    await until(async () => await text(row + ' [data-count-current]') === '27', 'other copy count saved');
    await useCopy(1);
    await until(excluded, 'first copy still excluded');
    await cdp('Page.navigate', { url: english });
    await until(async () => /Restore applicability/i.test(await text(toggle) ?? ''), 'English excluded row');
    await snapshot('en-excluded', toggle, 1280);
    await setApplicable(/Restore|applicable/i);
    await until(async () => await visible(countForm) && await text(row + ' [data-count-current]') === '29', 'restored original count');
    await snapshot('en-restored', toggle, 1280);
    await showTrail();
    await until(async () => await evaluate(selector => document.querySelectorAll(selector + ' li').length, trail) === 2, 'two applicability events');
    assert.match(await text(trail), /Applicable → Not applicable/i);
    assert.match(await text(trail), /Not applicable → Applicable/i);
    await snapshot('en-history', trail, 1280);
    await cdp('Page.navigate', { url: opening });
    await until(async () => /適用性歷史/.test(await text(trail) ?? ''), 'persistent Chinese history');
    await showTrail();
    assert.equal(await evaluate(selector => document.querySelectorAll(selector + ' li').length, trail), 2);
    for (const width of [375, 768, 1280]) await snapshot('zh-history', trail, width);
    pass('reload, independent count, restore original count and persisted bilingual history');

    console.log('15 browser checks passed, including three applicability checks.');

    const datePicker = '[data-count-date]';
    const savedDate = row + ' [data-counted-on]';
    const saveCount = countForm + ' [data-count-save]';
    const countButton = selector => evaluate(selector => {
        const button = document.querySelector(selector);
        return [button.textContent.trim(), button.disabled, button.dataset.variant];
    }, selector);
    const historical = '2026-01-04';
    const dateShots = join(output, 'P0B-screenshots');
    const taipeiToday = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei',
        year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const initial = await evaluate(selector => {
        const input = document.querySelector(selector);
        return [input.value, input.min, input.max, input.labels[0].textContent.trim(), input.offsetHeight];
    }, datePicker);
    assert.deepEqual(initial.slice(0, 4), [taipeiToday, '2000-01-01', taipeiToday, '清點日期']);
    assert.ok(initial[4] >= 44);
    assert.equal(await text(savedDate), '2026-01-05', 'restoring applicability preserves the date');
    assert.deepEqual(await countButton(saveCount), ['再次確認', false, 'secondary']);
    const setField = (selector, value) => evaluate(([selector, value]) => {
        const input = document.querySelector(selector);
        input.value = value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
    }, [selector, value]);
    await setField(datePicker, '9999-01-01');
    assert.equal(await evaluate(selector => document.querySelector(selector).disabled, saveCount), true);
    assert.match(await text('[data-count-date-status]'), /有效日期/);
    await setField(datePicker, historical);
    await evaluate(() => { window.countDateNavigationMarker = true; });
    await click(saveCount);
    await until(async () => await text(savedDate) === historical, 'historical date rendered without reload');
    assert.equal(await evaluate(() => window.countDateNavigationMarker), true);
    assert.equal(await text(row + ' [data-count-current]'), '29');

    await mkdir(dateShots, { recursive: true });
    const captureDate = async (name, width) => {
        await viewport(width, 1250);
        await evaluate(() => {
            document.querySelector('[data-count-picker]').scrollIntoView({ block: 'start', behavior: 'instant' });
        });
        assert.ok(await evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
        const { data } = await cdp('Page.captureScreenshot', { format: 'png', fromSurface: true });
        await writeFile(join(dateShots, name + '-' + width + '.png'), Buffer.from(data, 'base64'), { flag: 'wx' });
    };
    await captureDate('zh-saved', 1280);
    await useCopy(2);
    await until(async () => await text(savedDate) === taipeiToday, 'other copy date');
    assert.equal(await evaluate(selector => document.querySelector(selector).value, datePicker), historical);
    await useCopy(1);
    await until(async () => await text(savedDate) === historical, 'original copy date');
    await cdp('Page.reload');
    await until(async () => await text(savedDate) === historical && !await evaluate(() => window.countDateNavigationMarker),
        'historical date persisted after reload');
    assert.ok(await evaluate(() => [...document.querySelectorAll('[data-counted-on]')].some(node => node.textContent === '未記錄')));
    for (const width of [375, 768, 1280]) await captureDate('zh-count-dates', width);
    await cdp('Page.navigate', { url: english });
    await until(async () => await text(savedDate) === historical
        && await evaluate(() => [...document.querySelectorAll('[data-counted-on]')].some(node => node.textContent === 'Not recorded')),
    'English count dates');
    await captureDate('en-count-dates', 1280);
    pass('count date defaults, future-date guard, in-place save, reload, copy switch and applicability restoration');

    const createForm = '[data-physical-action="create"]';
    const createName = createForm + ' [name="name"]';
    const sameExpected = createForm + ' [data-create-match-expected]';
    const createStatus = '[data-create-status]';
    const createScreenshots = join(output, 'R06-CC-screenshots');
    await mkdir(createScreenshots);
    async function captureCreate(name, selector, widths = [375, 1280]) {
        for (const width of widths) {
            await viewport(width, 900);
            const overflow = await evaluate(async selector => {
                const target = document.querySelector(selector);
                target.scrollIntoView({ block: 'center', behavior: 'instant' });
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                return document.documentElement.scrollWidth > document.documentElement.clientWidth;
            }, selector);
            assert.equal(overflow, false, name + ' at ' + width);
            const { data } = await cdp('Page.captureScreenshot', { format: 'png', fromSurface: true });
            await writeFile(join(createScreenshots, name + '-' + width + '.png'), Buffer.from(data, 'base64'));
        }
    }
    async function fillCreate(name, actual) {
        await evaluate((selector, name, actual) => {
            const form = document.querySelector(selector);
            form.closest('details').open = true;
            form.elements.namedItem('name').value = name;
            form.elements.namedItem('type').value = 'token';
            form.elements.namedItem('unit').value = 'piece';
            form.elements.namedItem('expected').value = '5';
            form.elements.namedItem('expected').dispatchEvent(new Event('input', { bubbles: true }));
            const input = form.elements.namedItem('actual');
            if (input) input.value = actual;
            form.elements.namedItem('confirmed').checked = true;
        }, createForm, name, actual ?? '');
    }
    const createdRow = name => '[data-count-values][data-component-name$=" ' + name + '"]';
    async function submitCreate(name) {
        assert.equal(await evaluate(selector => document.querySelector(selector).reportValidity(), createForm), true);
        await click(createForm + ' [type="submit"]');
        try {
            await until(() => visible(createdRow(name)), 'created row ' + name);
        } catch (error) {
            throw new Error('Create status: ' + await text(createStatus) + '; create requests: ' + submittedAs('create').length, { cause: error });
        }
        assert.equal(await evaluate(selector => {
            const name = document.querySelector(selector);
            return window.createNavigationMarker && document.activeElement === name && name.value === '' &&
                name.closest('details').open && name.form.elements.namedItem('actual').value === '';
        }, createName), true);
    }
    await cdp('Page.navigate', { url: opening });
    await until(() => evaluate(selector => document.querySelector(selector)?.disabled, sameExpected), 'blank expected');
    await until(async () => {
        await useCopy(2);
        return evaluate(() => new URL(location.href).searchParams.get('copy') === '2');
    }, 'existing controller switches to the second copy');
    await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
    await evaluate(() => {
        window.createNavigationMarker = true;
        const date = document.querySelector('[data-count-date]');
        date.value = '2026-01-02';
        date.dispatchEvent(new Event('input', { bubbles: true }));
    });
    for (const [index, actual] of [0, 5, 3].entries()) {
        const name = 'Create token ' + (index + 1);
        await fillCreate(name, index === 1 ? '' : actual);
        if (index === 1) {
            assert.equal(await evaluate(selector => {
                const button = document.querySelector(selector);
                button.focus();
                return document.activeElement === button;
            }, sameExpected), true);
            await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
            await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
            await until(() => evaluate(selector =>
                document.querySelector(selector).elements.namedItem('actual').value === '5', createForm), 'keyboard matches expected');
            await captureCreate('zh-filled', createForm, [375, 768, 1280]);
            const targets = await evaluate(selector => [...document.querySelector(selector).querySelectorAll(
                'input:not([type="hidden"],[type="checkbox"]), select, button, label:has([type="checkbox"])'
            )].map(target => Math.min(target.offsetHeight, target.offsetWidth)), createForm);
            assert.ok(targets.length > 0 && targets.every(size => size >= 44), 'create form touch targets');
        }
        await submitCreate(name);
        assert.equal(await text(createdRow(name) + ' [data-count-current]'), String(actual));
        assert.equal(await text(createdRow(name) + ' [data-counted-on]'), '2026-01-02');
        assert.equal(submittedAs('count').at(-1).body.copyId, 2);
        assert.equal(submittedAs('create').at(-1).body.actual, undefined);
    }
    await captureCreate('zh-continuous', createdRow('Create token 3'));
    pass('three consecutive in-place create and count saves, selected copy, chosen date and keyboard match');

    await fillCreate('Uncounted token');
    await submitCreate('Uncounted token');
    assert.equal(await text(createdRow('Uncounted token') + ' [data-count-current]'), '未清點');
    pass('blank actual creates an uncounted component');

    await fillCreate('Retry token', 4);
    rejectCreateCount = true;
    await submitCreate('Retry token');
    assert.match(await text(createStatus), /組件已建立，但這份副本的清點未儲存/);
    await captureCreate('zh-partial', createStatus);
    const retryRow = createdRow('Retry token');
    await evaluate(selector => {
        const actual = document.querySelector(selector);
        actual.value = '4';
        actual.dispatchEvent(new Event('input', { bubbles: true }));
    }, retryRow + ' [name="actual"]');
    await click(retryRow + ' [data-count-save]');
    await until(async () => await text(retryRow + ' [data-count-current]') === '4', 'supplemental count');
    await setApplicable(/不適用/);
    await until(() => excluded(), 'rebound applicability');
    const newId = submittedAs('count').at(-1).body.definitionId;
    const newEdit = '[data-physical-action="edit"]:has([name="definitionId"][value="' + newId + '"])';
    await evaluate(selector => {
        const form = document.querySelector(selector);
        form.closest('details').open = true;
        form.elements.namedItem('name').value = 'Edited retry token';
    }, newEdit);
    await click(newEdit + ' [data-quantity-submit]');
    await until(() => visible(createdRow('Edited retry token')), 'rebound edit');
    pass('partial failure leaves the component and rebound count, applicability and edit work');

    await cdp('Page.navigate', { url: english });
    await until(() => visible('[data-component-management] > summary'), 'English form');
    await fillCreate('English token', 2);
    assert.equal(await text(sameExpected), 'Same as expected');
    await captureCreate('en-filled', createForm, [1280]);
    fixture.sqlite.exec("UPDATE v2_owned_copies SET seal_status = 'sealed' WHERE collection_item_id = 1");
    for (const [url, language, reason] of [[opening, 'zh', '沒有可清點的在藏未封膜副本'],
        [english, 'en', 'No eligible unsealed copies are in the collection']]) {
        await cdp('Page.navigate', { url });
        await until(async () => (await text(createForm))?.includes(reason), 'no eligible copies');
        await fillCreate('No count available');
        assert.equal(await visible(createForm + ' [name="actual"]'), false);
        await captureCreate(language + '-no-copy', createForm, language === 'en' ? [1280] : [375, 1280]);
    }
    pass('bilingual no-copy state and responsive create form');

    // Separate signed fixture, so unverified definitions in the original tests cannot mask completion.
    fixture.sqlite.exec("INSERT INTO v2_owned_copies(id,collection_item_id,copy_label,seal_status) VALUES(4,2,'Other second','unsealed')");
    const boxCard = await writePhysicalComponent(fixture.db, fixture.secret, 'fixture', 'box-browser-cards', {
        action: 'create', collectionId: 2, name: 'Box cards', type: 'card', unit: 'card', expected: 3, confirmed: true,
    });
    await writePhysicalComponent(fixture.db, fixture.secret, 'fixture', 'box-browser-tokens', {
        action: 'create', collectionId: 2, name: 'Box tokens', type: 'token', unit: 'piece', expected: 2, confirmed: true,
    });
    await writePhysicalComponent(fixture.db, fixture.secret, 'fixture', 'fixture-box-browser-count', {
        action: 'count', definitionId: boxCard.id, definitionRevision: 1, copyId: 3,
        revision: 0, actual: 3, countedOn: '2026-01-03',
    });
    const boxPage = origin + '/admin/collection/2/components?copy=3';
    const progress = '[data-box-progress]';
    const summary = progress + ' [data-box-summary]';
    const dates = progress + ' [data-box-dates]';
    const boxRow = createdRow('Box tokens');
    const boxForm = boxRow + ' [data-physical-action=count]';
    const boxShots = join(output, 'P0C2-screenshots');
    await mkdir(boxShots);
    const boxShot = async (name, width, focus = progress) => {
        await viewport(width, 1050);
        await evaluate(selector => document.querySelector(selector).scrollIntoView({ block: 'center', behavior: 'instant' }), focus);
        const { data } = await cdp('Page.captureScreenshot', { format: 'png', fromSurface: true });
        await writeFile(join(boxShots, name + '-' + width + '.png'), Buffer.from(data, 'base64'), { flag: 'wx' });
    };
    const boxText = pattern => until(async () => await evaluate(() => document.readyState === 'complete')
        && pattern.test(await text(summary) ?? ''), String(pattern));
    const checkBoxDates = async pattern => {
        assert.equal(await visible(dates), true);
        assert.match(await text(dates), pattern);
    };
    const saveBox = async value => {
        await setField(boxForm + ' [name="actual"]', String(value));
        await click(boxForm + ' [data-count-save]');
    };
    const noGet = async operation => {
        const start = browserGets.length;
        await operation();
        assert.deepEqual(browserGets.slice(start), [], 'successful save issues no GET');
    };
    await cdp('Page.navigate', { url: boxPage });
    await boxText(/1／2.*未完成/s);
    await until(() => evaluate(selector => document.querySelector(selector)?.disabled === true, boxForm + ' [data-count-save]'), 'box controller ready');
    for (const width of [375, 768, 1440]) {
        await viewport(width, 1050);
        assert.ok(await evaluate(selector => {
            const block = document.querySelector(selector);
            const live = block.querySelector('[role=status]');
            const rows = [...document.querySelectorAll('[data-count-row]')];
            const heights = rows.map(row => row.getBoundingClientRect().height);
            const targets = [...document.querySelectorAll('[data-count-picker] :is(select, button, input), [data-count-list] :is(button, input[type=number])')]
                .filter(target => target.getClientRects().length);
            const luminance = color => {
                const channels = color.match(/\d+/g).slice(0, 3).map(Number).map(value => value / 255);
                return channels.map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
                    .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
            };
            const foreground = luminance(getComputedStyle(live.querySelector('strong')).color);
            const background = luminance(getComputedStyle(live).backgroundColor);
            const contrast = (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
            block.hidden = true;
            const withoutBlock = rows.map(row => row.getBoundingClientRect().height);
            block.hidden = false;
            return live.getAttribute('aria-live') === 'polite' && getComputedStyle(live).whiteSpace === 'normal' &&
                contrast >= 4.5 && document.documentElement.scrollWidth <= innerWidth &&
                heights.every((height, index) => height === withoutBlock[index]) &&
                targets.length > 0 && targets.every(target => target.offsetHeight >= 44 && target.offsetWidth >= 44);
        }, progress));
    }
    pass('B16 progress is polite, responsive and preserves count row heights and touch targets');
    for (const width of [375, 768, 1280]) await boxShot('zh-incomplete', width);
    await noGet(async () => {
        await saveBox(0);
        await boxText(/2／2.*完成只代表/s);
    });
    await checkBoxDates(/完成日期：\d{4}-\d{2}-\d{2}.*系統確認時間：\s*\d/s);
    const dateLine = async () => (await text(dates)).replace(/\s+/g, ' ').trim();
    const beforeReload = await dateLine();
    for (const width of [375, 768, 1280]) await boxShot('zh-complete', width);
    const boxHistory = progress + ' [data-box-history]';
    await cdp('Page.navigate', { url: boxPage });
    await boxText(/2／2.*完成只代表/s);
    assert.match(await evaluate(selector => document.querySelector(selector).textContent, boxHistory), /達成完成/);
    assert.equal(await evaluate(selector => {
        const summary = document.querySelector(selector + ' summary');
        summary.focus();
        return document.activeElement === summary && summary.getBoundingClientRect().height >= 44;
    }, boxHistory), true);
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', text: '\r', windowsVirtualKeyCode: 13 });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await until(() => evaluate(selector => document.querySelector(selector).open, boxHistory), 'history opens from keyboard');
    for (const width of [375, 768, 1280]) await boxShot('zh-history', width);
    await evaluate(selector => { document.querySelector(selector).open = false; }, boxHistory);
    nextBoxCount = 'BOX_STATE_BUSY';
    await saveBox(1);
    const busyRetry = boxForm + ' [data-count-retry]';
    await until(() => visible(busyRetry), 'count busy retry visible');
    assert.deepEqual(await countButton(boxForm + ' [data-count-save]'), ['儲存', true, 'primary']);
    const busyCount = submittedAs('count').at(-1);
    for (const width of [375, 768, 1280]) await boxShot('zh-busy', width, busyRetry);
    await click(busyRetry);
    await until(async () => (await text(boxRow + ' [data-count-current]')) === '1', 'busy count retry saved');
    assert.equal(submittedAs('count').at(-1).raw, busyCount.raw);
    assert.equal(submittedAs('count').at(-1).key, busyCount.key);
    await cdp('Page.navigate', { url: boxPage + '&lang=en' });
    await boxText(/2\/2 types counted.*Complete means/s);
    await checkBoxDates(/System confirmation time: (?!Not yet recorded)/);
    await boxShot('en-confirmed', 1280);
    await click(boxHistory + ' summary');
    await boxShot('en-history', 1280);
    nextBoxCount = 'BOX_STATE_BUSY';
    await saveBox(0);
    await until(() => visible(busyRetry), 'English count busy retry visible');
    await boxShot('en-busy', 1280, busyRetry);
    await cdp('Page.navigate', { url: boxPage });
    await boxText(/2／2.*完成只代表/s);
    pass('B09 count success updates progress without a GET');

    // The uncounted second copy distinguishes exclusion from restoring the row.
    await useCopy(4);
    await boxText(/0／2.*未完成/s);
    assert.match(await evaluate(selector => document.querySelector(selector + ' [data-box-history-copy="4"]').textContent, boxHistory),
        /尚無清點紀錄.*尚無完成轉換紀錄/s);
    await setField(boxForm + ' [name="actual"]', '1');
    const confirmCopy = await evaluate(() => {
        const original = window.confirm;
        let confirmation = '';
        window.confirm = message => { confirmation = message; return true; };
        try {
            document.querySelector('[data-count-step="-1"]').click();
            return confirmation;
        } finally {
            window.confirm = original;
        }
    });
    assert.match(confirmCopy, /1 列尚未儲存/);
    await boxText(/2／2.*完成只代表/s);
    pass('B11 copy switch updates progress after the existing unsaved-input confirmation');
    await useCopy(4);
    await boxText(/0／2.*未完成/s);
    assert.match(await evaluate(selector => document.querySelector(selector + ' [data-box-history-copy="4"]').textContent, boxHistory),
        /尚無清點紀錄.*尚無完成轉換紀錄/s);
    assert.equal(await evaluate(selector => document.querySelector(selector).value, boxForm + ' [name="actual"]'), '');
    const boxCardRow = createdRow('Box cards');
    const countDate = '[data-count-date]';
    await setField(countDate, '2026-01-04');
    await setField(boxCardRow + ' [name="actual"]', '3');
    await click(boxCardRow + ' [data-count-save]');
    await boxText(/1／2.*未完成/s);
    const applyBox = prompt => setApplicable(prompt, boxRow + ' [data-applicability-toggle]');
    await noGet(async () => { await applyBox(/不適用/); await boxText(/1／1.*完成只代表/s); });
    await checkBoxDates(/2026-01-04/);
    await noGet(async () => { await applyBox(/恢復/); await boxText(/1／2.*未完成/s); });
    assert.equal(await visible(dates), false);
    pass('B10 applicability updates completion and dates with zero GET');

    const stale = /可能不是最新/;
    for (const failure of ['timeout', 'SERVICE_UNAVAILABLE', 'COMPONENT_STATE_CHANGED', 'COMPONENT_NOT_APPLICABLE', 'unknown']) {
        await cdp('Page.navigate', { url: boxPage });
        await boxText(/2／2.*完成只代表/s);
        if (failure === 'timeout') assert.equal(await dateLine(), beforeReload);
        if (failure === 'timeout') await evaluate(() => {
            const timeout = AbortSignal.timeout.bind(AbortSignal);
            AbortSignal.timeout = ms => timeout(ms === 20_000 ? 400 : ms);
        });
        nextBoxCount = failure;
        const current = Number(await text(boxRow + ' [data-count-current]'));
        await saveBox(current + 1);
        await boxText(stale);
        assert.deepEqual(await countButton(boxForm + ' [data-count-save]'), ['儲存', true, 'primary']);
        assert.equal(await visible(dates), false);
        assert.equal(await visible(progress + ' [data-box-summary] strong'), false);
        if (['timeout', 'SERVICE_UNAVAILABLE', 'unknown'].includes(failure)) {
            await click(boxForm + ' [data-count-retry]');
            await until(async () => await text(boxRow + ' [data-count-current]') === String(current + 1), 'same row retry confirmed');
            await boxText(stale);
            assert.equal(await visible(dates), false);
        }
    }
    for (const width of [375, 768, 1280]) await boxShot('zh-stale', width);
    pass('B12 five uncertain/conflict responses suppress completion and successful retries keep the stale mark');
    await evaluate(() => { window.createNavigationMarker = true; });
    await fillCreate('Box newly counted', 2);
    const refreshStart = browserGets.length;
    await submitCreate('Box newly counted');
    await boxText(/3／3.*完成只代表/s);
    assert.deepEqual(browserGets.slice(refreshStart), [boxPage]);
    assert.equal(await text(createdRow('Box newly counted') + ' [data-count-current]'), '2');
    assert.deepEqual(await countButton(createdRow('Box newly counted') + ' [data-count-save]'), ['儲存', true, 'primary']);
    await fillCreate('Box newly uncounted', 2);
    rejectCreateCount = true;
    await submitCreate('Box newly uncounted');
    await boxText(/3／4.*未完成/s);
    assert.equal(await text(createdRow('Box newly uncounted') + ' [data-count-current]'), '未清點');
    assert.deepEqual(await countButton(createdRow('Box newly uncounted') + ' [data-count-save]'), ['儲存', true, 'primary']);
    pass('B13 create refresh clears the stale mark and counts only a confirmed initial count');

    await cdp('Page.navigate', { url: boxPage + '&lang=en' });
    await boxText(/3\/4 types counted.*Incomplete/s);
    for (const width of [375, 768, 1440]) {
        await viewport(width, 1050);
        assert.ok(await evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    await boxShot('en-incomplete', 1280);
    failBoxRead = true;
    try {
        await cdp('Page.navigate', { url: boxPage + '&lang=zh' });
        await boxText(/暫時無法取得/);
        await boxShot('zh-unavailable', 1280);
    } finally {
        failBoxRead = false;
    }

    await cdp('Page.navigate', { url: boxPage });
    await boxText(/3／4.*未完成/s);
    async function countNewBoxRow(name) {
        const target = createdRow(name);
        await setField(target + ' [name="actual"]', '2');
        await until(() => evaluate(selector => !document.querySelector(selector).disabled, target + ' [data-count-save]'), 'new row save enabled');
        await click(target + ' [data-count-save]');
    }
    await countNewBoxRow('Box newly uncounted');
    await boxText(/4／4.*完成只代表/s);
    await evaluate(() => {
        const timeout = AbortSignal.timeout.bind(AbortSignal);
        AbortSignal.timeout = ms => timeout(ms === 20_000 ? 1000 : ms);
    });
    dropCreateReply = true;
    await fillCreate('Box committed before timeout');
    await click(createForm + ' [type="submit"]');
    await boxText(stale);
    assert.equal(await visible(dates), false);
    assert.ok(fixture.sqlite.prepare('SELECT id FROM v2_component_definitions WHERE collection_item_id=2 AND component_name=?')
        .get('Box committed before timeout'), 'server committed before the client timed out');

    // Reload the same page and finish the new count to restore a complete starting point.
    await cdp('Page.navigate', { url: boxPage });
    await boxText(/4／5.*未完成/s);
    await countNewBoxRow('Box committed before timeout');
    await boxText(/5／5.*完成只代表/s);
    const boxEdit = '[data-physical-action="edit"]:has([name="definitionId"][value="' + boxCard.id + '"])';
    await evaluate(selector => {
        const form = document.querySelector(selector);
        form.closest('details').open = true;
        form.elements.namedItem('name').value = 'Rejected edit';
    }, boxEdit);
    rejectBoxEdit = true;
    await click(boxEdit + ' [data-quantity-submit]');
    await boxText(stale);
    assert.equal(await visible(dates), false);
    pass('review: committed create timeout and rejected edit each invalidate a complete box');

    await cdp('Page.navigate', { url: boxPage });
    await boxText(/5／5.*完成只代表/s);
    async function beginHeldRefresh(name) {
        holdBoxRefresh = true;
        await fillCreate(name, 2);
        await click(createForm + ' [type="submit"]');
        await until(() => releaseBoxRefresh, 'refresh snapshot is captured and held');
    }
    async function finishHeldRefresh(name) {
        releaseBoxRefresh();
        releaseBoxRefresh = undefined;
        await until(() => visible(createdRow(name)), 'refreshed list replaces the prior list');
        await boxText(stale);
        assert.equal(await visible(dates), false);
    }
    await beginHeldRefresh('Box refresh raced an unknown count');
    nextBoxCount = 'unknown';
    await saveBox(Number(await text(boxRow + ' [data-count-current]')) + 1);
    await boxText(stale);
    await finishHeldRefresh('Box refresh raced an unknown count');

    await cdp('Page.navigate', { url: boxPage });
    await boxText(/6／6.*完成只代表/s);
    nextBoxCount = 'hold-success';
    await saveBox(Number(await text(boxRow + ' [data-count-current]')) + 1);
    await until(() => releaseBoxCount, 'count reply is still in flight');
    assert.deepEqual(await countButton(boxForm + ' [data-count-save]'), ['儲存', true, 'primary']);
    await beginHeldRefresh('Box refresh overlapped a confirmed count');
    await finishHeldRefresh('Box refresh overlapped a confirmed count');
    releaseBoxCount();
    releaseBoxCount = undefined;
    await boxText(stale);
    pass('review: refreshed lists replace in place but an unknown or still in-flight count keeps progress stale');
    await cdp('Page.navigate', { url: boxPage });
    await boxText(/完成只代表/s);
    const boxApplicability = boxRow + ' [data-applicability-toggle]';
    const boxApplicabilityRetry = boxRow + ' [data-applicability-retry]';
    await evaluate(() => { window.confirm = () => true; });
    nextApplicabilityBusy = true;
    await click(boxApplicability);
    await until(() => visible(boxApplicabilityRetry), 'applicability busy retry visible');
    const busyApplicability = submittedAs('applicability').at(-1);
    await noGet(async () => {
        await click(boxApplicabilityRetry);
        await until(() => submittedAs('applicability').at(-1) !== busyApplicability, 'applicability retry delivered');
        await until(async () => !(await visible(boxApplicabilityRetry)), 'applicability retry saved');
    });
    assert.equal(submittedAs('applicability').at(-1).raw, busyApplicability.raw);
    await cdp('Page.navigate', { url: boxPage });
    await evaluate(() => { window.confirm = () => true; });
    await click(boxApplicability);
    await boxText(/完成只代表/s);

    nextBoxCount = 'lost-success';
    await saveBox(Number(await text(boxRow + ' [data-count-current]')) + 1);
    await until(() => visible(busyRetry), 'unknown count offers retry');
    const lost = submittedAs('count').at(-1);
    await click(busyRetry);
    await until(async () => /原請求已儲存/.test(await text(boxRow + ' [data-count-status]')), 'successful replay notice');
    assert.equal(submittedAs('count').at(-1).key, lost.key);
    await boxText(stale);
    assert.equal(await visible(dates), false);

    failBoxHistory = true;
    try {
        await cdp('Page.navigate', { url: boxPage });
        await boxText(/完成只代表/s);
        assert.equal(await visible(dates), true);
        await click(boxHistory + ' summary');
        assert.match(await text(boxHistory), /清點與完成紀錄暫時無法取得/);
        await boxShot('zh-history-unavailable', 1280);
    } finally {
        failBoxHistory = false;
    }
    await evaluate(() => { window.createNavigationMarker = true; });
    for (const code of ['BOX_STATE_BUSY', 'IDEMPOTENCY_CONFLICT']) {
        await fillCreate('Replayed ' + code, 2);
        replayNextCreate = true;
        nextBoxCount = code;
        await submitCreate('Replayed ' + code);
        assert.match(await text(createStatus), /清點未儲存/);
        assert.equal(await text(createdRow('Replayed ' + code) + ' [data-count-current]'), '未清點');
    }
    // A genuine version conflict on a replayed create still means the first attempt already counted it.
    await fillCreate('Replayed counted', 2);
    replayNextCreate = true;
    nextBoxCount = 'COMPONENT_STATE_CHANGED';
    await submitCreate('Replayed counted');
    assert.match(await text(createStatus), /這筆組件已建立並清點過/);
    pass('E19 count replay, matching applicability retry, history failure isolation and replayed create conflicts');

    fixture.sqlite.exec(`
        INSERT INTO v2_collection_items(id,display_name,acquisition_status) VALUES(3,'Reconfirm fixture','owned');
        INSERT INTO v2_owned_copies(id,collection_item_id,copy_label,seal_status)
            VALUES(5,3,'First','unsealed'),(6,3,'Second','unsealed');
    `);
    const seedReconfirm = async (name, copyId, actual, countedOn) => {
        const { id } = await writePhysicalComponent(fixture.db, fixture.secret, 'fixture', 'create-' + name, {
            action: 'create', collectionId: 3, name, type: 'token', unit: 'piece', expected: 2, confirmed: true,
        });
        await writePhysicalComponent(fixture.db, fixture.secret, 'fixture', 'count-' + name, {
            action: 'count', definitionId: id, definitionRevision: 1, copyId, revision: 0, actual, countedOn,
        });
        return id;
    };
    const reconfirmId = await seedReconfirm('Markers', 5, 0, '2026-01-04');
    await seedReconfirm('Tiles', 5, 2, '2026-01-03');
    fixture.sqlite.prepare(`INSERT INTO v2_copy_components
        (owned_copy_id, component_definition_id, actual_quantity, inspection_status, count_revision)
        VALUES(6, ?, 0, 'checked', 0)`).run(reconfirmId);
    const reconfirmPage = origin + '/admin/collection/3/components?copy=5';
    const markers = createdRow('Markers');
    const markerSave = markers + ' [data-count-save]';
    const markerActual = markers + ' [name="actual"]';
    const tileSave = createdRow('Tiles') + ' [data-count-save]';
    const reconfirm = ['再次確認', false, 'secondary'];
    const disabledSave = ['儲存', true, 'primary'];
    const enabledSave = ['儲存', false, 'primary'];
    const ready = async (url, label) => {
        await cdp('Page.navigate', { url });
        await until(async () => (await countButton(markerSave))[0] === label, label);
    };
    await ready(reconfirmPage, '再次確認');
    assert.deepEqual(await countButton(markerSave), reconfirm);
    await setField(markerActual, '1');
    assert.deepEqual(await countButton(markerSave), enabledSave);
    await setField(markerActual, '');
    assert.deepEqual(await countButton(markerSave), disabledSave);
    await setField(markerActual, '0');
    assert.deepEqual(await countButton(markerSave), reconfirm);
    await setField(datePicker, '2026-01-04');
    assert.deepEqual(await countButton(markerSave), disabledSave);
    await setField(datePicker, '');
    assert.deepEqual(await countButton(markerSave), disabledSave);
    await setField(datePicker, taipeiToday);
    assert.deepEqual(await countButton(markerSave), reconfirm);
    pass('C04 quantity and date edits, reversions, and invalid fields');

    await evaluate(() => {
        window.copyPrompts = [];
        window.confirm = message => { window.copyPrompts.push(message); return false; };
    });
    await useCopy(6);
    assert.deepEqual(await countButton(markerSave), reconfirm);
    assert.equal(await text(markers + ' [data-counted-on]'), '未記錄');
    assert.deepEqual(await countButton(tileSave), disabledSave);
    assert.deepEqual(await evaluate(() => window.copyPrompts), []);
    await setField(markerActual, '1');
    await useCopy(5);
    assert.equal(await evaluate(() => document.querySelector('[data-count-copy]').value), '6');
    assert.match((await evaluate(() => window.copyPrompts))[0], /尚未儲存/);
    await setField(markerActual, '0');
    await useCopy(5);
    assert.equal(await evaluate(() => window.copyPrompts.length), 1);
    pass('C05 copy switch preserves discard prompts only for unsaved quantities');

    const markApplicable = async (include, state) => {
        await evaluate(() => { window.confirm = () => true; });
        await click(markers + ' [data-applicability-toggle]');
        await until(async () => await visible(markerSave) === include, 'applicability changed');
        assert.deepEqual(await countButton(markerSave), state);
    };
    await markApplicable(false, disabledSave);
    await markApplicable(true, reconfirm);
    pass('C01 row labels and eligibility include zero and legacy dates');

    const countEvents = () => fixture.sqlite.prepare(`
        SELECT actual, counted_on, before_actual, before_counted_on, before_status, before_revision
        FROM v2_count_events WHERE copy_id=5 AND definition_id=? ORDER BY seq`).all(reconfirmId);
    const eventStart = countEvents().length;
    const postStart = submitted.length;
    await noGet(async () => {
        await click(markerSave);
        await until(async () => await text(markers + ' [data-counted-on]') === taipeiToday, 'same quantity saved');
    });
    assert.equal(submitted.length, postStart + 1);
    assert.deepEqual(submitted.at(-1).body, {
        action: 'count', definitionId: reconfirmId, definitionRevision: 1, copyId: 5,
        revision: 1, actual: 0, countedOn: taipeiToday,
    });
    assert.ok(submitted.at(-1).key);
    assert.ok((await dateLine()).includes(taipeiToday));
    assert.equal(countEvents().length, eventStart + 1);
    assert.deepEqual({ ...countEvents().at(-1) }, {
        actual: 0, counted_on: taipeiToday, before_actual: 0, before_counted_on: '2026-01-04',
        before_status: 'checked', before_revision: 1,
    });
    pass('C02 reconfirm posts once without GET and updates the box date and history');
    assert.deepEqual(await countButton(markerSave), disabledSave);
    await click(markerSave);
    assert.equal(submitted.length, postStart + 1);
    assert.equal(countEvents().length, eventStart + 1);
    pass('C03 same date and quantity do not write again');

    await setField(datePicker, '2026-01-02');
    assert.deepEqual(await countButton(markerSave), reconfirm);
    await click(markerSave);
    await until(async () => (await dateLine()).includes('2026-01-03'), 'box date moves back to the other row date');
    assert.equal(await text(markers + ' [data-counted-on]'), '2026-01-02');
    pass('C07 backdating moves the completion date back to the maximum counted date');

    const reconfirmShots = join(output, 'R06-RECONFIRM-screenshots');
    await mkdir(reconfirmShots);
    for (const [lang, label] of [['zh', '再次確認'], ['en', 'Confirm again']]) {
        await ready(reconfirmPage + '&lang=' + lang, label);
        for (const width of [1440, 1280, 768, 375]) {
            await viewport(width, 1050);
            await setField(datePicker, '2026-01-02');
            const layout = () => evaluate(selector => {
                const button = document.querySelector(selector);
                return [button.offsetWidth, button.offsetHeight, button.closest('[data-count-row]').offsetHeight];
            }, markerSave);
            assert.equal((await countButton(markerSave))[1], true);
            const savedLayout = await layout();
            await setField(datePicker, '2026-01-03');
            assert.equal((await countButton(markerSave))[0], label);
            assert.equal((await countButton(tileSave))[1], true);
            assert.deepEqual(await layout(), savedLayout);
            assert.ok(await evaluate(selector => {
                const button = document.querySelector(selector);
                const style = getComputedStyle(button);
                const luminance = color => color.match(/\d+/g).slice(0, 3).map(Number).map(value => value / 255)
                    .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
                    .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
                const colors = [luminance(style.color), luminance(style.backgroundColor)];
                const status = button.form.querySelector('[role=status]');
                return button.offsetWidth >= 44 && button.offsetHeight >= 44 &&
                    button.scrollWidth <= button.clientWidth && document.documentElement.scrollWidth <= innerWidth &&
                    (Math.max(...colors) + 0.05) / (Math.min(...colors) + 0.05) >= 4.5 &&
                    status?.getAttribute('aria-live') === 'polite';
            }, markerSave));
            if (width === 1440 || (lang === 'en' && width !== 1280)) continue;
            await evaluate(width => document.querySelector(width === 375 ? '[data-count-list]' : '[data-count-picker]')
                .scrollIntoView({ block: 'start', behavior: 'instant' }), width);
            assert.ok(await evaluate((...selectors) => selectors.every(selector => {
                const { top, bottom } = document.querySelector(selector).getBoundingClientRect();
                return top >= 0 && bottom <= innerHeight;
            }), markerSave, tileSave));
            const { data } = await cdp('Page.captureScreenshot', { format: 'png', fromSurface: true });
            await writeFile(join(reconfirmShots, lang + '-' + width + '.png'), Buffer.from(data, 'base64'), { flag: 'wx' });
        }
    }
    await evaluate(selector => document.querySelector(selector).focus(), markerSave);
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', text: '\r', windowsVirtualKeyCode: 13 });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await until(async () => (await countButton(markerSave))[0] === 'Save', 'keyboard reconfirm saved');
    pass('C09 bilingual fixed geometry, AA contrast, 44px targets, keyboard, and live status');
        }

} finally {
    releaseBoxRefresh?.();
    releaseBoxCount?.();
    releaseCommit?.();
    ws?.close();
    browser?.kill();
    if (server?.listening) {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    }
    fixture.sqlite.close();
    auth.restore();
}
