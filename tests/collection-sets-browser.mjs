import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { experimental_AstroContainer } from 'astro/container';
import { transform } from '@astrojs/compiler-rs';
import { build } from 'esbuild';

const output = process.argv[2] ?? process.env.SET_S1_SCREENSHOTS;
if (!output) throw new Error('Set a screenshot directory using an argument or SET_S1_SCREENSHOTS.');
await mkdir(output, { recursive: true });
const require = createRequire(import.meta.url);
const page = '/admin/collection/sets';
const source = 'src/pages/admin/collection/sets.astro';
const styles = [];
const serverOptions = {
    bundle: true, write: false, format: 'cjs', platform: 'node', packages: 'external',
    define: { 'import.meta.env': 'undefined', 'import.meta.url': JSON.stringify(import.meta.url) },
};
const bundled = await build({
    ...serverOptions,
    stdin: { resolveDir: process.cwd(), contents: `
        export { accessFixture } from './tests/helpers/notbgg-access-fixture.ts';
        export { sleeveWorkflowFixture } from './tests/helpers/sleeve-workflow-fixture.ts';
        export { handleCollectionSetsRequest } from './src/lib/collection-sets-api.ts';
        export { handleCollectionAdminRequest } from './src/lib/collection-admin-api.ts';
        export { default as SetPage } from './${source}';
    ` },
    plugins: [{
        name: 'local-astro-container',
        setup(builder) {
            builder.onResolve({ filter: /^cloudflare:workers$/ }, args => ({ path: args.path, namespace: 'local-bindings' }));
            builder.onLoad({ filter: /.*/, namespace: 'local-bindings' }, () => ({ contents: 'export const env=TEST_BINDINGS;' }));
            builder.onLoad({ filter: /\.css$/ }, async args => {
                styles.push(await readFile(args.path, 'utf8'));
                return { contents: '' };
            });
            builder.onLoad({ filter: /\.astro$/ }, async args => {
                const result = transform(await readFile(args.path, 'utf8'), {
                    filename: args.path.replaceAll('\\', '/'), internalURL: 'astro/compiler-runtime',
                    resultScopedSlot: true, resolvePath: specifier => specifier,
                });
                assert.deepEqual(result.diagnostics.filter(item => item.severity === 'error'), []);
                styles.push(...result.css.map(String));
                return {
                    contents: result.code.replace(/^import ["'][^"']+\?astro&type=style[^"']*["'];?$/gm, ''),
                    loader: 'ts',
                };
            });
        },
    }],
});
const bindings = {};
const loaded = { exports: {} };
new Function('TEST_BINDINGS', 'require', 'module', 'exports', bundled.outputFiles[0].text)(bindings, require, loaded, loaded.exports);
const { accessFixture, sleeveWorkflowFixture, handleCollectionSetsRequest, handleCollectionAdminRequest, SetPage } = loaded.exports;
const auth = await accessFixture();
const { db, sqlite } = await sleeveWorkflowFixture();
const token = await auth.token();
Object.assign(bindings, auth.bindings, { DB: db, NOTBGG_WRITE_LIMITER: { limit: async () => ({ success: true }) } });
const container = await experimental_AstroContainer.create();
const script = (await build({
    stdin: { resolveDir: process.cwd(), contents: `
        import {connectCollectionSets} from './src/lib/collection-sets-controller';
        import {connectAdminShell} from './src/lib/admin-shell-controller';
        connectAdminShell();
        connectCollectionSets(document.querySelector('[data-collection-sets]'));
        document.documentElement.dataset.ready = '1';
    ` },
    bundle: true, write: false, platform: 'browser', format: 'iife',
})).outputFiles[0].text;

const games = [
    { id: 931001, name: '收藏示例 · Collected game', type: 'boardgame' },
    { id: 931002, name: '擴充示例 · Expansion', type: 'boardgameexpansion' },
    { id: 931003, name: '預購示例 · Preordered game', type: 'boardgame' },
];
for (const game of games) {
    sqlite.prepare(`INSERT INTO bgg_games(bgg_id, name, last_success_at, cache_json)
        VALUES (?, ?, '2026-12-06', ?)`).run(game.id, game.name, JSON.stringify({
        bggId: game.id, name: game.name, gameType: game.type,
    }));
}
sqlite.exec(`INSERT INTO v2_games(id,bgg_id,primary_name) VALUES(10,931001,'Owned'),(11,931003,'Preorder');
    INSERT INTO v2_collection_items(id,game_id,display_name,acquisition_status) VALUES
        (10,10,'Owned','owned'),(11,11,'Preorder','preordered');
    INSERT INTO v2_collection_management(collection_item_id) VALUES(10),(11)`);

const server = createServer(async (req, res) => {
    try {
        const url = new URL(req.url, 'http://' + req.headers.host);
        if (url.pathname === '/sets.js') {
            res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(script);
            return;
        }
        const headers = new Headers(req.headers);
        headers.set('Cf-Access-Jwt-Assertion', token);
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const request = new Request(url, { headers, method: req.method,
            body: chunks.length ? Buffer.concat(chunks) : undefined });
        let rendered;
        if (url.pathname.startsWith('/api/admin/collection-sets')) {
            rendered = await handleCollectionSetsRequest(request, bindings);
        } else if (url.pathname === '/api/admin/collection/search') {
            rendered = await handleCollectionAdminRequest(request, bindings);
        } else if (url.pathname === page) {
            const response = await container.renderToResponse(SetPage, { request });
            const html = (await response.text()).replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '')
                .replace('</head>', '<style>' + styles.join('\n') + '</style></head>')
                .replace('</body>', '<script src="/sets.js"></script></body>');
            rendered = new Response(html, { status: response.status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
        } else {
            rendered = new Response(null, { status: 404 });
        }
        res.writeHead(rendered.status, Object.fromEntries(rendered.headers)).end(await rendered.text());
    } catch (error) {
        res.writeHead(500).end('Local test server: ' + String(error));
    }
});
let browser;
let socket;
let diagnostics = '';
let navigationCount = 0;
const until = async (predicate, label) => {
    const deadline = Date.now() + 18_000;
    let lastError;
    while (Date.now() < deadline) {
        try { if (await predicate()) return; }
        catch (error) { lastError = error; }
        await new Promise(resolve => setTimeout(resolve, 80));
    }
    throw new Error('Timed out: ' + label + '\n' + diagnostics, { cause: lastError });
};

try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    const profile = await mkdtemp(join(tmpdir(), 'set-s1-edge-'));
    browser = spawn(process.env.SET_S1_EDGE ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
        '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
        '--disable-background-networking', '--disable-component-update', '--disable-extensions', '--disable-sync',
        '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=127.0.0.1;localhost',
        '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank',
        ...(process.env.D1_A3_EDGE_LOCAL_TEST_MODE === '1' ? ['--no-sandbox'] : []),
    ], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    browser.stderr.on('data', chunk => { diagnostics = (diagnostics + chunk).slice(-1500); });
    let launchError;
    browser.on('error', error => { launchError = error; });
    let port;
    await until(async () => launchError || browser.exitCode !== null ||
        (port = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0])), 'Edge debugging port');
    if (launchError) throw launchError;
    assert.equal(browser.exitCode, null, diagnostics);
    const target = await (await fetch('http://127.0.0.1:' + port + '/json/new?about:blank', { method: 'PUT' })).json();
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
        socket.addEventListener('open', resolve, { once: true });
        socket.addEventListener('error', reject, { once: true });
    });
    let sequence = 0;
    const calls = new Map();
    socket.addEventListener('message', ({ data }) => {
        const reply = JSON.parse(data);
        if (reply.method === 'Page.frameNavigated' && !reply.params.frame.parentId) navigationCount++;
        calls.get(reply.id)?.(reply);
    });
    function cdp(method, params = {}) {
        const id = ++sequence;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => { calls.delete(id); reject(new Error(method + ' timed out')); }, 12000);
            calls.set(id, reply => {
                clearTimeout(timer);
                calls.delete(id);
                if (reply.error) reject(new Error(reply.error.message));
                else resolve(reply.result);
            });
            socket.send(JSON.stringify({ id, method, params }));
        });
    }
    await cdp('Page.enable');
    const evaluate = async (fn, ...args) => {
        const result = await cdp('Runtime.evaluate', { expression: '(' + fn + ')(...' + JSON.stringify(args) + ')', returnByValue: true });
        if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
        return result.result.value;
    };
    const ready = () => evaluate(() => document.documentElement.dataset.ready === '1' && document.readyState === 'complete');
    const navigate = async url => {
        const result = await cdp('Page.navigate', { url: origin + url });
        assert.equal(result.errorText, undefined);
        await until(async () => await ready() && await evaluate(() => location.pathname + location.search) === url, url);
    };
    const click = selector => evaluate(s => {
        const button = document.querySelector(s);
        if (!button) throw new Error('Missing control ' + s);
        const menu = button.closest('.set-menu');
        if (menu) menu.open = true;
        button.click();
    }, selector);
    const control = (selector, value, event = 'input') => evaluate((s, v, type) => {
        const input = document.querySelector(s);
        input.value = v;
        input.dispatchEvent(new Event(type, { bubbles: true }));
    }, selector, value, event);
    const action = (name, suffix = '') => click('[data-set-action="' + name + '"]' + suffix);
    const commit = async label => {
        const previous = navigationCount;
        await click('[data-set-save]');
        await until(async () => {
            const error = await evaluate(() => {
                const message = document.querySelector('[data-set-dialog-message]:not([hidden])');
                return message?.textContent;
            });
            return !error && navigationCount > previous && await ready();
        }, label);
    };
    const currentId = () => evaluate(() => new URL(location.href).searchParams.get('set'));
    const create = async (name, child = false) => {
        await action('create', child ? '[data-parent]' : ':not([data-parent])');
        await control('[name=name]', name);
        await commit('create ' + name);
        return currentId();
    };
    const add = async id => {
        await action('member_add');
        await control('[data-picker-form] [name=q]', 'BGG:' + id);
        await click('[data-picker-form] button');
        await until(() => evaluate(() => document.querySelectorAll('[data-game-results] button').length === 1), 'game search ' + id);
        await click('[data-game-results] button');
        await commit('add member ' + id);
    };
    const viewport = width => cdp('Emulation.setDeviceMetricsOverride', { width, height: width === 375 ? 960 : 900, deviceScaleFactor: 1, mobile: false });
    await viewport(1440);
    await navigate(page);
    const root = await create('探險系列 · Adventure series');
    const child = await create('第一章 · Chapter one', true);
    const leaf = await create('遠征劇本 · Expedition', true);
    assert.match(await evaluate(() => document.querySelector('.set-detail header').innerText), /第 3 層/);
    await navigate(page + '?set=' + child);
    await action('archive');
    await click('[data-set-save]');
    await until(() => evaluate(() => document.querySelector('[data-set-dialog-message]:not([hidden])')?.textContent.includes('請先移走或封存子套組')), 'archive child guard');
    await click('[data-set-cancel]');
    await action('move');
    await control('[name=parentSetId]', 'root');
    await commit('move subtree to root');
    assert.equal(await currentId(), child);
    assert.match(await evaluate(() => document.querySelector('.set-detail header').innerText), /第 1 層/);
    await action('move');
    await control('[name=parentSetId]', root);
    await commit('move subtree back');
    await navigate(page + '?set=' + leaf);
    assert.match(await evaluate(() => document.querySelector('.set-detail header').innerText), /第 3 層/);
    console.log('PASS three levels, subtree moves, archive guard and set selection');

    await navigate(page + '?set=' + root);
    await add(games[0].id);
    await add(games[1].id);
    await add(games[2].id);
    await action('member_move');
    await control('[name=targetId]', leaf);
    await commit('atomic member move');
    assert.equal(await currentId(), root);
    assert.equal(await evaluate(() => document.querySelectorAll('[data-member-status]').length), 2);
    await navigate(page + '?set=' + leaf);
    assert.equal(await evaluate(() => document.querySelectorAll('[data-member-status="owned"]').length), 1);
    await navigate(page + '?set=' + root);
    await control('[data-member-filter]', 'preordered', 'change');
    assert.equal(await evaluate(() => document.querySelectorAll('[data-member-status]:not([hidden])').length), 1);
    await click('[data-branches="close"]');
    assert.equal(await evaluate(() => document.querySelector('.set-desktop [data-branch]').getAttribute('aria-expanded')), 'false');
    await control('.set-desktop [data-set-search]', '遠征');
    assert.equal(await evaluate(() => document.querySelector('.set-desktop [data-branch]').getAttribute('aria-expanded')), 'true');
    console.log('PASS shared search, add, member move, status filter and navigation search');

    await navigate(page + '?set=99999');
    assert.match(await evaluate(() => document.querySelector('main [role=status]:not([hidden])').textContent), /指定的套組無法顯示/);
    for (const width of [1440, 375]) {
        await viewport(width);
        for (const lang of ['zh-TW', 'en']) {
            await navigate(page + '?' + (lang === 'en' ? 'lang=en&' : '') + 'set=' + root);
            const layout = await evaluate(() => ({
                title: document.querySelector('h1').textContent.trim(),
                scrollbar: document.documentElement.scrollWidth,
                desktop: getComputedStyle(document.querySelector('.set-desktop')).display !== 'none',
                mobile: getComputedStyle(document.querySelector('.set-mobile')).display !== 'none',
                targetHeights: [...document.querySelectorAll('main button, main summary, main select')]
                    .filter(item => item.getClientRects().length).map(item => [item.getBoundingClientRect().height, item.classList.contains('member-menu')]),
                sidebar: document.querySelector('.shell-nav [aria-current=page]')?.getAttribute('href'),
            }));
            assert.equal(layout.title, lang === 'en' ? 'Collection sets' : '收藏套組');
            assert.ok(layout.scrollbar <= width, 'horizontal overflow at ' + width + ': ' + layout.scrollbar);
            assert.equal(layout.desktop, width >= 768);
            assert.equal(layout.mobile, width < 768);
            assert.ok(layout.targetHeights.every(([height, compact]) => Number(height) >= (compact ? 36 : 44)));
            assert.equal(layout.sidebar, page + (lang === 'en' ? '?lang=en' : ''));
            const contrast = await evaluate(() => {
                const luminance = color => {
                    const channels = color.match(/\d+(?:\.\d+)?/g).slice(0, 3).map(channel => Number(channel) / 255);
                    const rgb = channels.map(channel => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4);
                    return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
                };
                return [...document.querySelectorAll('main h1, main .set-status, main [data-variant="primary"]:not(dialog *)')].map(element => {
                    let surface = element;
                    while (getComputedStyle(surface).backgroundColor === 'rgba(0, 0, 0, 0)') surface = surface.parentElement;
                    const foreground = luminance(getComputedStyle(element).color);
                    const background = luminance(getComputedStyle(surface).backgroundColor);
                    return (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05);
                });
            });
            assert.ok(contrast.length >= 4 && contrast.every(ratio => ratio >= 4.5));
            const { cssContentSize } = await cdp('Page.getLayoutMetrics');
            const { data } = await cdp('Page.captureScreenshot', {
                format: 'png', fromSurface: true, captureBeyondViewport: true,
                clip: { x: 0, y: 0, width, height: Math.ceil(cssContentSize.height), scale: 1 },
            });
            const filename = 'collection-sets-' + width + '-' + lang + '.png';
            await writeFile(join(output, filename), Buffer.from(data, 'base64'));
            if (width === 375) {
                await click('.set-mobile summary');
                assert.equal(await evaluate(() => document.querySelector('.set-mobile').open), true);
                await click('.set-mobile a[href*="set=' + child + '"]');
                await until(async () => await ready() && await currentId() === child, 'mobile set switch');
                assert.match(await evaluate(() => document.querySelector('.set-detail h2').textContent), /Chapter one/);
            }
            console.log('PASS ' + width + ' ' + lang + ' layout, target sizes and screenshot ' + filename);
        }
    }
    await viewport(1440);
    await navigate(page + '?set=' + leaf);
    await action('member_remove');
    await click('[data-set-cancel]');
    assert.equal(await evaluate(() => document.querySelectorAll('[data-member-status]').length), 1);
    await action('member_remove');
    await commit('confirmed member removal');
    assert.equal(await evaluate(() => document.querySelectorAll('[data-member-status]').length), 0);
    await action('archive');
    await commit('confirmed archive');
    assert.equal(await currentId(), leaf);
    assert.match(await evaluate(() => document.querySelector('main [role=status]:not([hidden])').textContent), /指定的套組無法顯示/);
    await navigate(page + '?archived=1');
    await action('restore', '[data-id="' + leaf + '"]');
    await until(async () => await ready() && await currentId() === leaf, 'restore from the archive list');
    assert.match(await evaluate(() => document.querySelector('.set-detail h2').textContent), /Expedition/);
    console.log('PASS remove and archive confirmations, archive fallback and restore');
} finally {
    socket?.close();
    browser?.kill();
    await new Promise(resolve => server.close(resolve));
    auth.restore();
    sqlite.close();
}
