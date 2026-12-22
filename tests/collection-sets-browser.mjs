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
        export { default as DetailHeader } from './src/components/admin/CollectionDetailHeader.astro';
        export { readCollectionHeader } from './src/lib/collection-v2-management.ts';
        export { loadCollectionSetPaths } from './src/lib/collection-sets.ts';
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
                    // Astro builds scoped CSS with attribute selectors; the compiler default `:where()` has
                    // lower specificity and once hid a production-only overlap (SET-PHOTO-LABEL-FIX-20261208-01).
                    scopedStyleStrategy: 'attribute',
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
const { accessFixture, sleeveWorkflowFixture, handleCollectionSetsRequest, handleCollectionAdminRequest, SetPage,
    DetailHeader, readCollectionHeader, loadCollectionSetPaths } = loaded.exports;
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
// SET-Q411 (R1-12): the header page runs the real relink controller, as the detail tabs do.
const headerScript = (await build({
    stdin: { resolveDir: process.cwd(), contents: `
        import {initializeCollectionRelink} from './src/lib/collection-relink-controller';
        for (const header of document.querySelectorAll('[data-relink-id]')) initializeCollectionRelink(header);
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
// SET-S4-20261210-01: four printings for the alternatives block, kept apart from `games` so earlier checks are unchanged.
const s4Games = [
    { id: 931011, name: '舊版大盒 · Old deluxe' }, { id: 931012, name: '舊版神話包 · Old pack' },
    { id: 931013, name: '新版調查員 · New investigators' }, { id: 931014, name: '新版劇本 · New campaign' },
];
for (const [index, game] of s4Games.entries()) {
    sqlite.prepare(`INSERT INTO bgg_games(bgg_id, name, last_success_at, cache_json) VALUES (?, ?, '2026-12-10', ?)`)
        .run(game.id, game.name, JSON.stringify({ bggId: game.id, name: game.name, gameType: 'boardgameexpansion' }));
    sqlite.prepare('INSERT INTO v2_games(id,bgg_id,primary_name) VALUES(?,?,?)').run(20 + index, game.id, game.name);
    sqlite.prepare(`INSERT INTO v2_collection_items(id,game_id,display_name,acquisition_status) VALUES(?,?,?,'wishlist')`)
        .run(20 + index, 20 + index, game.name);
    sqlite.prepare('INSERT INTO v2_collection_management(collection_item_id) VALUES(?)').run(20 + index);
}
const s4Own = (...ids) => sqlite.exec(`UPDATE v2_collection_items SET acquisition_status =
    CASE WHEN game_id - 20 IN (${ids.join(',') || -1}) THEN 'owned' ELSE 'wishlist' END WHERE id BETWEEN 20 AND 23`);
sqlite.exec(`INSERT INTO v2_games(id,bgg_id,primary_name) VALUES(10,931001,'Owned'),(11,931003,'Preorder'),(12,931002,'Expansion');
    INSERT INTO v2_collection_items(id,game_id,display_name,acquisition_status) VALUES
        (10,10,'Owned','owned'),(11,11,'預購中文名稱','preordered'),(12,12,'Expansion','owned');
    INSERT INTO v2_collection_management(collection_item_id) VALUES(10),(11),(12);
    -- Amounts are stored as whole currency amounts (TWD in dollars), never scaled by 100.
    -- S2: costs for the owned and preordered games; the owned expansion has none (shown as missing).
    INSERT INTO v2_purchase_orders(id,currency_code,item_subtotal_minor,status) VALUES(1,'TWD',12800,'paid'),(2,'USD',45,'completed');
    INSERT INTO v2_purchase_allocations(purchase_order_id,collection_item_id,allocated_minor,allocation_method) VALUES
        (1,10,9600,'manual'),(1,11,3200,'weighted'),(2,10,45,'direct');
    -- SET-PHOTO-LABEL-20261208-01: the preordered game has no catalog cover, only a component photo.
    INSERT INTO v2_component_definitions(id,collection_item_id,component_name) VALUES(931,11,'Board');
    INSERT INTO v2_component_photos(definition_id,object_key,thumb_key,content_type,width,height,byte_size)
        VALUES(931,'photo','3f2c1b0a-9d8e-4f7a-8b6c-5d4e3f2a1b0c','image/webp',1,1,1)`);

const server = createServer(async (req, res) => {
    try {
        const url = new URL(req.url, 'http://' + req.headers.host);
        if (url.pathname === '/sets.js' || url.pathname === '/header.js') {
            res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(url.pathname === '/sets.js' ? script : headerScript);
            return;
        }
        const headers = new Headers(req.headers);
        headers.set('Cf-Access-Jwt-Assertion', token);
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const request = new Request(url, { headers, method: req.method,
            body: chunks.length ? Buffer.concat(chunks) : undefined });
        let rendered;
        if (url.pathname.startsWith('/api/admin/collection/component-photos/')) {
            // The fixture has no R2 bucket; a fixed image stands in for the protected photo route.
            rendered = new Response('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="52"><rect width="40" height="52" fill="#4a7"/></svg>',
                { headers: { 'Content-Type': 'image/svg+xml' } });
        } else if (url.pathname.startsWith('/api/admin/collection-sets')) {
            rendered = await handleCollectionSetsRequest(request, bindings);
        } else if (url.pathname.startsWith('/api/admin/collection/')) {
            rendered = await handleCollectionAdminRequest(request, bindings);
        } else if (url.pathname.startsWith('/admin/collection/') && url.pathname !== page) {
            // S2-04: the shared collection header alone, with the set paths every detail tab passes it.
            const id = url.pathname.split('/')[3];
            const lang = url.searchParams.get('lang') === 'en' ? 'en' : 'zh-TW';
            const header = await readCollectionHeader(db, Number(id), 'production');
            const setPaths = await loadCollectionSetPaths(db, Number(id), 'production');
            const body = await container.renderToString(DetailHeader, {
                request, params: { id }, props: { header, scope: 'production', lang, fallback: 'Collection', setPaths },
            });
            rendered = new Response(`<!doctype html><html lang="${lang}"><head><meta name="viewport" content="width=device-width">
                <style>${styles.join('\n')}</style></head><body class="admin-app"><main class="admin-page admin-kit admin-detail">${body}</main>
                <script src="/header.js"></script></body></html>`,
                { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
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
    // SET-Q410 R1-10: a long name with no child sets and no members, for wrapping and empty states.
    const longSet = await create('詭鎮奇談卡牌版第一循環敦威治遺產完整劇本與調查員擴充 · A very long set name for wrapping');
    const root = await create('探險系列 · Adventure series');
    const child = await create('第一章 · Chapter one', true);
    const leaf = await create('遠征劇本 · Expedition', true);
    assert.match(await evaluate(() => document.querySelector('.set-summary').innerText), /第 3 層/);
    await navigate(page + '?set=' + child);
    await action('archive');
    await click('[data-set-save]');
    await until(() => evaluate(() => document.querySelector('[data-set-dialog-message]:not([hidden])')?.textContent.includes('請先移走或封存子套組')), 'archive child guard');
    await click('[data-set-cancel]');
    await action('move');
    await control('[name=parentSetId]', 'root');
    await commit('move subtree to root');
    assert.equal(await currentId(), child);
    assert.match(await evaluate(() => document.querySelector('.set-summary').innerText), /第 1 層/);
    await action('move');
    await control('[name=parentSetId]', root);
    await commit('move subtree back');
    await navigate(page + '?set=' + leaf);
    assert.match(await evaluate(() => document.querySelector('.set-summary').innerText), /第 3 層/);
    console.log('PASS three levels, subtree moves, archive guard and set selection');

    await navigate(page + '?set=' + root);
    // Add-member dialog: the shared picker's search button sits beside the field, never on top of it.
    await action('member_add');
    const pickerLayout = await evaluate(() => {
        const box = selector => document.querySelector('[data-set-dialog] ' + selector).getBoundingClientRect();
        const input = box('[data-picker-form] input'), search = box('[data-picker-form] button');
        const cancel = box('[data-set-cancel]'), save = box('[data-set-save]');
        const overlap = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
        return { overlap: overlap(input, search) || overlap(cancel, save), heights: [input.height, search.height, cancel.height, save.height],
            aligned: Math.abs(input.bottom - search.bottom) < 2 || search.top >= input.bottom + 4 };
    });
    assert.equal(pickerLayout.overlap, false);
    assert.ok(pickerLayout.heights.every(height => height >= 44), JSON.stringify(pickerLayout.heights));
    assert.ok(pickerLayout.aligned);
    {
        const { data } = await cdp('Page.captureScreenshot', { format: 'png', fromSurface: true });
        await writeFile(join(output, 'collection-sets-member-add-1440.png'), Buffer.from(data, 'base64'));
    }
    await click('[data-set-cancel]');
    console.log('PASS add-member dialog picker layout');
    await add(games[0].id);
    // Several games in one dialog: each pick joins the pending list, a wrong pick can be removed,
    // and games already in the set or already picked leave the search results.
    await action('member_add');
    const pick = async id => {
        await control('[data-picker-form] [name=q]', 'BGG:' + id);
        await click('[data-picker-form] button');
        await until(() => evaluate(() => document.querySelectorAll('[data-game-results] button').length === 1), 'game search ' + id);
        await click('[data-game-results] button');
        await until(() => evaluate(() => !document.querySelector('[data-set-save]').disabled
            && document.querySelectorAll('[data-game-results] button').length === 0), 'picked ' + id);
    };
    for (const id of [games[1].id, s4Games[0].id, games[2].id]) await pick(id);
    const pendingNames = () => evaluate(() => Array.from(document.querySelectorAll('[data-pending-games] li span'), span => span.textContent));
    assert.equal((await pendingNames()).length, 3);
    assert.equal(await evaluate(() => document.querySelector('[data-set-save]').textContent), '加入 3 個');
    for (const id of [games[0].id, games[1].id]) {
        await control('[data-picker-form] [name=q]', 'BGG:' + id);
        await click('[data-picker-form] button');
        // The save button comes back once the search has finished.
        await until(() => evaluate(() => !document.querySelector('[data-set-save]').disabled), 'search done ' + id);
        assert.equal(await evaluate(() => document.querySelector('[data-set-dialog-message]:not([hidden])')), null);
        assert.equal(await evaluate(() => document.querySelectorAll('[data-game-results] button').length), 0, 'excluded ' + id);
    }
    await evaluate(() => Array.from(document.querySelectorAll('[data-pending-games] li'))
        .find(item => item.textContent.includes('BGG:931011')).querySelector('button').click());
    assert.deepEqual((await pendingNames()).map(name => name.split(' · ').at(-1)), ['BGG:931002', 'BGG:931003']);
    await commit('add two members at once');
    assert.equal(await evaluate(() => document.querySelectorAll('[data-member-status]').length), 3);
    console.log('PASS add several members at once, remove a wrong pick and hide existing members');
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
    for (const width of [1440, 1280, 1024, 390, 375, 320]) {
        await viewport(width);
        for (const lang of ['zh-TW', 'en']) {
            await navigate(page + '?' + (lang === 'en' ? 'lang=en&' : '') + 'set=' + root);
            const layout = await evaluate(() => ({
                title: document.querySelector('h1').textContent.trim(),
                scrollbar: document.documentElement.scrollWidth,
                desktop: getComputedStyle(document.querySelector('.set-desktop')).display !== 'none',
                mobile: getComputedStyle(document.querySelector('.set-switch')).display !== 'none',
                targetHeights: [...document.querySelectorAll('main button, main summary, main select')]
                    .filter(item => item.getClientRects().length).map(item => [item.getBoundingClientRect().height, item.classList.contains('member-menu')]),
                sidebar: document.querySelector('.shell-nav [aria-current=page]')?.getAttribute('href'),
            }));
            assert.equal(layout.title, lang === 'en' ? 'Collection set management' : '收藏套組管理');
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
            // S2-05: version A spending block; the leaf holds the owned game, the root the preorder.
            const spending = await evaluate(() => ({
                direct: document.querySelector('[data-spending="direct"]')?.textContent.replace(/\s+/g, ' '),
                subtree: document.querySelector('[data-spending="subtree"]')?.textContent.replace(/\s+/g, ' '),
                amountRight: [...document.querySelectorAll('.set-money-row')].every(row => {
                    const [currency, amount] = row.children;
                    return currency.getBoundingClientRect().left < amount.getBoundingClientRect().left
                        && Math.abs(amount.getBoundingClientRect().right - row.getBoundingClientRect().right) < 2;
                }),
                missing: document.querySelector('[data-spending-missing]')?.innerText,
                members: [...document.querySelectorAll('[data-member-costs]')].map(item => item.textContent.trim()),
                names: [...document.querySelectorAll('.set-member-name :is(a, strong)')].map(item => item.textContent.trim()),
                labels: [...document.querySelectorAll('.set-cover')].map(cover => {
                    const label = cover.querySelector('.admin-collection-cover-label');
                    const image = cover.querySelector('img');
                    return label && { text: label.textContent, fits: label.scrollWidth <= cover.clientWidth,
                        loaded: image.complete && image.naturalWidth > 0,
                        imageAbove: image.getBoundingClientRect().bottom <= label.getBoundingClientRect().top + 1 };
                }).filter(Boolean),
                child: document.querySelector('.set-children a')?.innerText,
            }));
            // Member names follow the UI language: the collection's own name in Chinese, the catalog name in English.
            assert.ok(spending.names.includes(lang === 'en' ? '預購示例 · Preordered game' : '預購中文名稱'), JSON.stringify(spending.names));
            assert.ok(!spending.names.includes(lang === 'en' ? '預購中文名稱' : '預購示例 · Preordered game'), JSON.stringify(spending.names));
            // A component photo carries the same label as the collection list, on one line inside the 40px cover.
            assert.deepEqual(spending.labels, [{ text: lang === 'en' ? 'Photo' : '組件照片', fits: true, loaded: true, imageAbove: true }],
                JSON.stringify(spending.labels));
            assert.match(spending.direct, lang === 'en' ? /Direct member spending/ : /直屬成員花費/);
            assert.match(spending.subtree, lang === 'en' ? /Whole set spending/ : /整個套組花費/);
            assert.match(spending.direct, /TWD\s*3,200(?![.\d])/);
            assert.match(spending.direct, lang === 'en' ? /of which estimated TWD\s?3,200(?![.\d])/ : /其中估算 TWD\s?3,200(?![.\d])/);
            assert.match(spending.subtree, /TWD\s*12,800(?![.\d])/);
            assert.match(spending.subtree, /USD\s*45(?![.\d])/);
            assert.ok(spending.amountRight, 'amounts are right-aligned beside their currency');
            assert.match(spending.missing, lang === 'en' ? /1 owned or preordered member without recorded costs/ : /1 款已收藏或預購中，但尚未記錄成本/);
            assert.deepEqual(spending.members.map(text => text.replace(/\s/g, ' ')).sort(), ['TWD 3,200', '—'].sort());
            assert.match(spending.child, /TWD\s?9,600 · USD\s?45(?![.\d])/);
            const { cssContentSize } = await cdp('Page.getLayoutMetrics');
            const { data } = await cdp('Page.captureScreenshot', {
                format: 'png', fromSurface: true, captureBeyondViewport: true,
                clip: { x: 0, y: 0, width, height: Math.ceil(cssContentSize.height), scale: 1 },
            });
            const filename = 'collection-sets-' + width + '-' + lang + '.png';
            await writeFile(join(output, filename), Buffer.from(data, 'base64'));
            if (width === 375) {
                // R1-08: the bottom sheet shares the directory tree and search.
                await click('[data-sheet-open]');
                assert.equal(await evaluate(() => document.querySelector('[data-set-sheet]').open), true);
                const sheetShot = await cdp('Page.captureScreenshot', { format: 'png', fromSurface: true });
                await writeFile(join(output, 'collection-sets-375-' + lang + '-switch.png'), Buffer.from(sheetShot.data, 'base64'));
                await control('[data-set-sheet] [data-set-search]', 'Chapter');
                assert.equal(await evaluate(() => [...document.querySelectorAll('[data-set-sheet] [data-set-node]')].filter(node => !node.hidden).length), 2);
                await click('[data-set-sheet] a[href*="set=' + child + '"]');
                await until(async () => await ready() && await currentId() === child, 'mobile set switch');
                assert.match(await evaluate(() => document.querySelector('#set-current-name').textContent), /Chapter one/);
            }
            console.log('PASS ' + width + ' ' + lang + ' layout, target sizes and screenshot ' + filename);
        }
    }
    for (const width of [1440, 320]) {
        await viewport(width);
        await navigate(page + '?set=' + longSet);
        const empty = await evaluate(() => ({
            text: document.querySelector('.set-stack').innerText,
            scrollbar: document.documentElement.scrollWidth,
        }));
        assert.match(empty.text, /沒有子套組/);
        assert.match(empty.text, /沒有直屬成員/);
        assert.match(empty.text, /尚未記錄採購成本/);
        assert.ok(empty.scrollbar <= width, 'long name overflow at ' + width);
        const { cssContentSize } = await cdp('Page.getLayoutMetrics');
        const { data } = await cdp('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: true,
            clip: { x: 0, y: 0, width, height: Math.ceil(cssContentSize.height), scale: 1 } });
        await writeFile(join(output, 'collection-sets-' + width + '-zh-TW-long-empty.png'), Buffer.from(data, 'base64'));
    }
    console.log('PASS long name, no child sets, no members and no costs');
    // SET-CPU: the directory is a raw HTML string, so a set name must never become markup or an attribute.
    const original = sqlite.prepare('SELECT name FROM v2_collection_sets WHERE id=?').get(longSet).name;
    const hostile = `"><img src=x onerror="document.documentElement.dataset.injected='1'"> &amp; 'x'`;
    sqlite.prepare('UPDATE v2_collection_sets SET name=? WHERE id=?').run(hostile, longSet);
    await navigate(page + '?set=' + longSet);
    const escaped = await evaluate(id => ({ injected: document.documentElement.dataset.injected ?? null,
        images: document.querySelectorAll('.set-tree-list img').length,
        nodes: [...document.querySelectorAll('.set-tree-list a[href$="set=' + id + '"]')].map(link =>
            [link.querySelector('.set-tree-name').textContent, link.closest('[data-set-node]').dataset.name]) }), longSet);
    assert.deepEqual(escaped, { injected: null, images: 0, nodes: [[hostile, hostile], [hostile, hostile]] });
    sqlite.prepare('UPDATE v2_collection_sets SET name=? WHERE id=?').run(original, longSet);
    console.log('PASS set names are escaped in the directory and its phone copy');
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
    assert.match(await evaluate(() => document.querySelector('#set-current-name').textContent), /Expedition/);
    console.log('PASS remove and archive confirmations, archive fallback and restore');

    // SET-S3-20261208-01 (版面 A): required / optional roles, completion, the complete badge and the
    // "missing required items" filter. The leaf gets the owned game back for a complete child card;
    // it is removed again at the end so the S2-04 header checks below see the earlier state.
    await viewport(1440);
    await navigate(page + '?set=' + leaf);
    await add(games[0].id);
    const setRole = async (setId, status) => {
        await navigate(page + '?set=' + setId);
        const previous = navigationCount;
        await click('[data-member-status="' + status + '"] [data-set-action="member_role"]');
        await until(async () => navigationCount > previous && await ready()
            && !await evaluate(() => !!document.querySelector('[data-set-message]:not([hidden])')), 'member role ' + status);
    };
    const s3State = () => evaluate(() => ({
        required: document.querySelector('[data-stat="required"]').innerText.replace(/\s+/g, ' ').trim(),
        optional: document.querySelector('[data-set-optional]')?.innerText.replace(/\s+/g, ' ').trim() ?? null,
        completion: document.querySelector('[data-set-completion]').innerText.replace(/\s+/g, ' ').trim(),
        badge: document.querySelector('[data-set-complete]')?.innerText.trim() ?? null,
        tree: [...document.querySelectorAll('.set-desktop .set-tree-entry small')].map(item => item.textContent.trim()),
        child: document.querySelector('.set-children a .set-child-meta')?.innerText.replace(/\s+/g, ' ').trim(),
        tags: [...document.querySelectorAll('[data-member-role]')].map(row => [row.dataset.memberStatus, row.dataset.memberRole,
            [...row.querySelectorAll('.set-optional-tag')].some(tag => tag.getClientRects().length > 0)]),
        menu: [...document.querySelectorAll('[data-set-action="member_role"]')].map(button => button.textContent.trim()),
        scrollbar: document.documentElement.scrollWidth,
    }));
    // The tree starts with the long-named empty set, which has no members and so no required items.
    const s3Expect = {
        incomplete: { zh: { required: '必要項目已收藏 2 / 3', optional: null, completion: '完成度（必要項目） 66.7%', badge: null,
            tree: ['—', '2/3', '✓1/1', '✓1/1'], child: '第 2 層 · 必要 1/1 完整' },
        en: { required: 'Required owned 2 / 3', completion: 'Completion (required items) 66.7%', child: 'Level 2 · Required 1/1 Complete' } },
        complete: { zh: { required: '必要項目已收藏 2 / 2', optional: '選購項目：已收藏 0 / 1（不計入完成度）', completion: '完成度（必要項目） 100%',
            badge: '完整', tree: ['—', '✓2/2', '✓1/1', '✓1/1'], child: '第 2 層 · 必要 1/1 完整' },
        en: { required: 'Required owned 2 / 2', optional: 'Optional owned: 0 / 1 (not counted in completion)', badge: 'Complete' } },
        none: { zh: { required: '必要項目已收藏 —', optional: '選購項目：已收藏 2 / 3（不計入完成度）', completion: '完成度：尚未設定必要項目 —', badge: null,
            tree: ['—', '—', '—', '—'], child: '第 2 層 · 尚未設定必要項目 · 選購 1/1' },
        en: { completion: 'Completion: no required items set —', child: 'Level 2 · No required items set · Optional 1/1' } },
    };
    const s3Check = async state => {
        for (const width of [1440, 375]) {
            await viewport(width);
            for (const lang of ['zh-TW', 'en']) {
                await navigate(page + '?' + (lang === 'en' ? 'lang=en&' : '') + 'set=' + root);
                const actual = await s3State();
                const expected = { ...s3Expect[state].zh, ...(lang === 'en' ? s3Expect[state].en : {}) };
                for (const key of Object.keys(expected)) {
                    if (lang === 'en' && !(key in s3Expect[state].en) && ['required', 'optional', 'completion', 'badge', 'child'].includes(key)) continue;
                    assert.deepEqual(actual[key], expected[key], state + ' ' + width + ' ' + lang + ' ' + key);
                }
                // Optional members carry a visible tag; required members never do.
                assert.ok(actual.tags.every(([, role, tag]) => tag === (role === 'optional')), JSON.stringify(actual.tags));
                assert.ok(actual.scrollbar <= width, 'S3 horizontal overflow at ' + width + ': ' + actual.scrollbar);
                const { cssContentSize } = await cdp('Page.getLayoutMetrics');
                const { data } = await cdp('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: true,
                    clip: { x: 0, y: 0, width, height: Math.ceil(cssContentSize.height), scale: 1 } });
                await writeFile(join(output, 'set-s3-' + state + '-' + width + '-' + lang + '.png'), Buffer.from(data, 'base64'));
            }
        }
        await viewport(1440);
    };
    await s3Check('incomplete');
    await navigate(page + '?set=' + root);
    assert.deepEqual((await s3State()).menu, ['設為選購', '設為選購']);
    // SET-Q418: the preorder is the only required member not owned now.
    await control('[data-member-filter]', 'missing_required', 'change');
    assert.deepEqual(await evaluate(() => [...document.querySelectorAll('[data-member-status]:not([hidden])')].map(row => row.dataset.memberStatus)), ['preordered']);
    assert.equal(await evaluate(() => document.querySelector('[data-filter-empty]').hidden), true);
    await setRole(root, 'preordered');
    await s3Check('complete');
    await navigate(page + '?lang=en&set=' + root);
    assert.deepEqual((await s3State()).menu.sort(), ['Set as optional', 'Set as required']);
    await control('[data-member-filter]', 'missing_required', 'change');
    assert.deepEqual(await evaluate(() => {
        const empty = document.querySelector('[data-filter-empty]');
        return [document.querySelectorAll('[data-member-status]:not([hidden])').length, empty.hidden, empty.textContent];
    }), [0, false, 'No missing required items.']);
    await control('[data-member-filter]', 'preordered', 'change');
    assert.equal(await evaluate(() => document.querySelector('[data-filter-empty]').hidden), true);
    await setRole(root, 'owned');
    await setRole(leaf, 'owned');
    await s3Check('none');
    // Back to the earlier state: every member required, the owned game out of the leaf again.
    await setRole(root, 'owned');
    await setRole(root, 'preordered');
    await navigate(page + '?set=' + leaf);
    await action('member_remove');
    await commit('S3 cleanup');
    await navigate(page + '?set=' + root);
    assert.deepEqual((await s3State()).tags.map(([, role]) => role), ['required', 'required']);
    console.log('PASS S3 roles, completion, complete badge, missing filter and screenshots');

    // SET-S4-20261210-01 (版面 A, SET-Q438): alternatives in the long-named empty set, removed again afterwards.
    await viewport(1440);
    await navigate(page + '?set=' + longSet);
    assert.match(await evaluate(() => document.querySelector('[data-set-alternatives]')?.innerText ?? 'none'), /^none$/);
    for (const game of s4Games) await add(game.id);
    assert.match(await evaluate(() => document.querySelector('[data-set-alternatives]').innerText), /沒有替代組/);
    const fillAlternative = (name, options) => evaluate((name, options) => {
        const dialog = document.querySelector('[data-set-dialog]');
        dialog.querySelector('[name=alternativeName]').value = name;
        const rows = () => [...dialog.querySelectorAll('[data-option]')];
        while (rows().length < options.length) dialog.querySelector('[data-option-add]').click();
        rows().forEach((row, index) => {
            row.querySelector('[name=optionLabel]').value = options[index].label;
            row.querySelectorAll('[data-option-member]').forEach(box => {
                box.checked = options[index].members.some(member => box.parentElement.textContent.includes(member));
            });
        });
    }, name, options);
    const newAlternative = '[data-set-action="alternative_save"]:not([data-alternative])';
    await click(newAlternative);
    assert.deepEqual(await evaluate(() => [...document.querySelectorAll('[data-set-dialog] [data-option]')].map(row =>
        [row.querySelector('legend').textContent, row.querySelector('[data-option-remove]').disabled])), [['方案 1', true], ['方案 2', true]]);
    // The client checks the rules before sending: an option without members is refused in the dialog.
    await fillAlternative('劇本', [{ label: '舊版', members: ['Old deluxe', 'Old pack'] }, { label: '新版', members: [] }]);
    await click('[data-set-save]');
    assert.match(await evaluate(() => document.querySelector('[data-set-dialog-message]:not([hidden])')?.textContent ?? ''), /至少 1 名成員/);
    await fillAlternative('劇本', [{ label: '舊版', members: ['Old deluxe', 'Old pack'] }, { label: '新版', members: ['New campaign'] }]);
    await commit('create alternative 劇本');
    await click(newAlternative);
    await fillAlternative('玩家卡', [{ label: '舊版', members: ['Old deluxe', 'Old pack'] }, { label: '新版', members: ['New investigators'] }]);
    await commit('create alternative 玩家卡');
    const s4State = () => evaluate(() => {
        const text = element => element?.innerText.replace(/\s+/g, ' ').trim() ?? null;
        return {
            required: text(document.querySelector('[data-stat="required"]')),
            note: text(document.querySelector('[data-set-alternatives-note]')),
            completion: text(document.querySelector('[data-set-completion]')),
            badge: text(document.querySelector('[data-set-complete]')),
            alternatives: [...document.querySelectorAll('.set-alt')].map(row => [text(row.querySelector('.set-alt-head')),
                [...row.querySelectorAll('.set-alt-chip')].map(chip => [chip.textContent.trim(), !!chip.dataset.met, !!chip.dataset.nearest])]),
            tags: [...document.querySelectorAll('[data-member-status]')].map(row => [...row.querySelectorAll('.set-alt-tag, .set-optional-tag')]
                .filter(tag => tag.getClientRects().length > 0).map(tag => tag.textContent.trim())),
            disabled: [...document.querySelectorAll('[data-member-status]')].map(row => ['member_role', 'member_move', 'member_remove']
                .map(action => row.querySelector('[data-set-action="' + action + '"]').disabled)),
            tree: text(document.querySelector('.set-desktop .set-tree-entry small')),
            scrollbar: document.documentElement.scrollWidth,
        };
    });
    const oldTags = ['劇本・舊版', '玩家卡・舊版'];
    const s4Expect = {
        mixed: { required: '必要項目已收藏 1 / 2', note: '含 2 個替代組，每組算 1 項', completion: '完成度（必要項目） 50%', badge: null, tree: '1/2',
            alternatives: [['劇本 未滿足', [['舊版 1/2', false, true], ['新版 0/1', false, false]]],
                ['玩家卡 已滿足：新版', [['舊版 1/2', false, false], ['✓ 新版 1/1', true, false]]]] },
        complete: { required: '必要項目已收藏 2 / 2', completion: '完成度（必要項目） 100%', badge: '完整', tree: '✓2/2',
            alternatives: [['劇本 已滿足：舊版', [['✓ 舊版 2/2', true, false], ['新版 0/1', false, false]]],
                ['玩家卡 已滿足：舊版', [['✓ 舊版 2/2', true, false], ['新版 1/1', false, false]]]] },
    };
    const s4Check = async state => {
        for (const width of [1440, 375]) {
            await viewport(width);
            for (const lang of ['zh-TW', 'en']) {
                await navigate(page + '?' + (lang === 'en' ? 'lang=en&' : '') + 'set=' + longSet);
                const actual = await s4State();
                if (lang === 'zh-TW') for (const [key, value] of Object.entries(s4Expect[state])) assert.deepEqual(actual[key], value, state + ' ' + width + ' ' + key);
                else {
                    assert.equal(actual.note, 'Includes 2 alternatives, each counted as 1');
                    assert.match(actual.alternatives[0][0], state === 'mixed' ? /^劇本 Not satisfied$/ : /^劇本 Satisfied: 舊版$/);
                }
                // Q430/Q432: alternative members show every "alternative・option" tag and no optional tag.
                assert.deepEqual(actual.tags, [oldTags, oldTags, ['玩家卡・新版'], ['劇本・新版']]);
                // Q432/Q436: role, move and remove are unavailable for alternative members.
                assert.ok(actual.disabled.every(row => row.every(Boolean)), JSON.stringify(actual.disabled));
                assert.ok(actual.scrollbar <= width, 'S4 horizontal overflow at ' + width + ': ' + actual.scrollbar);
                await evaluate(() => { document.querySelector('.set-alt-detail').open = true; });
                const { cssContentSize } = await cdp('Page.getLayoutMetrics');
                const { data } = await cdp('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: true,
                    clip: { x: 0, y: 0, width, height: Math.ceil(cssContentSize.height), scale: 1 } });
                await writeFile(join(output, 'set-s4-' + state + '-' + width + '-' + lang + '.png'), Buffer.from(data, 'base64'));
            }
        }
        await viewport(1440);
    };
    // Mixed: new investigators and the old deluxe box; the campaign follows the old printing (1/2 > 0/1).
    s4Own(2, 0);
    await s4Check('mixed');
    await navigate(page + '?set=' + longSet);
    await control('[data-member-filter]', 'missing_required', 'change');
    assert.deepEqual(await evaluate(() => [...document.querySelectorAll('[data-member-status]:not([hidden]) .set-member-name strong, [data-member-status]:not([hidden]) .set-member-name a')]
        .map(name => name.textContent.trim())), ['舊版神話包 · Old pack']);
    // The disabled menu entries explain why (Q436).
    await evaluate(() => { document.querySelector('[data-member-status] .set-menu').open = true; });
    assert.deepEqual(await evaluate(() => [...document.querySelector('[data-member-status] .set-menu').querySelectorAll('button small')].map(note => note.textContent)),
        ['屬於替代組，角色不適用', '請先從替代組方案移除', '請先從替代組方案移除']);
    s4Own(0, 1, 2);
    await s4Check('complete');

    // Editing prefills the dialog; a new label replaces the old option.
    await navigate(page + '?set=' + longSet);
    await click('.set-alt [data-set-action="alternative_save"]');
    assert.deepEqual(await evaluate(() => ({
        name: document.querySelector('[name=alternativeName]').value,
        options: [...document.querySelectorAll('[data-set-dialog] [data-option]')].map(row => [row.querySelector('[name=optionLabel]').value,
            [...row.querySelectorAll('[data-option-member]:checked')].map(box => box.parentElement.textContent.trim())]),
    })), { name: '劇本', options: [['舊版', ['舊版大盒 · Old deluxe', '舊版神話包 · Old pack']], ['新版', ['新版劇本 · New campaign']]] });
    assert.equal(await evaluate(() => document.querySelector('[data-set-dialog-title]').textContent), '編輯替代組');
    for (const width of [1440, 375]) {
        await viewport(width);
        assert.ok(await evaluate(() => document.documentElement.scrollWidth) <= width);
        const { data } = await cdp('Page.captureScreenshot', { format: 'png', fromSurface: true });
        await writeFile(join(output, 'set-s4-dialog-' + width + '-zh-TW.png'), Buffer.from(data, 'base64'));
    }
    await viewport(1440);
    await fillAlternative('劇本', [{ label: '初版', members: ['Old deluxe', 'Old pack'] }, { label: '新版', members: ['New campaign'] }]);
    await commit('edit alternative');
    assert.deepEqual((await s4State()).alternatives[0], ['劇本 已滿足：初版', [['✓ 初版 2/2', true, false], ['新版 0/1', false, false]]]);

    // Deleting returns the members to plain required members; then remove everything for the later checks.
    for (const expected of [1, 0]) {
        await click('.set-alt [data-set-action="alternative_delete"]');
        assert.match(await evaluate(() => document.querySelector('[data-confirmation]').textContent), /要刪除這個替代組嗎/);
        await commit('delete alternative');
        assert.equal(await evaluate(() => document.querySelectorAll('.set-alt').length), expected);
    }
    const plain = await s4State();
    assert.deepEqual([plain.required, plain.note, plain.tags], ['必要項目已收藏 3 / 4', null, [[], [], [], []]]);
    for (const _ of s4Games) {
        await action('member_remove');
        await commit('S4 cleanup');
    }
    assert.equal(await evaluate(() => document.querySelector('[data-set-alternatives]')), null);
    console.log('PASS S4 alternatives, units, nearest option, tags, disabled actions, edit, delete and screenshots');

    // S2-04: the preorder (collection 11) is a direct member of the root set.
    for (const [width, lang] of [[1440, 'zh-TW'], [375, 'en']]) {
        await viewport(width);
        await navigate('/admin/collection/11' + (lang === 'en' ? '?lang=en' : ''));
        const line = await evaluate(() => ({
            text: document.querySelector('[data-detail-sets]')?.innerText,
            links: [...document.querySelectorAll('[data-detail-sets] a')].map(link => [link.getAttribute('href'), link.getBoundingClientRect().height]),
            scrollbar: document.documentElement.scrollWidth,
        }));
        assert.match(line.text, lang === 'en' ? /Sets/ : /所屬套組/);
        assert.match(line.text, /Adventure series/);
        assert.deepEqual(line.links.map(([href]) => href), ['/admin/collection/sets?set=' + root + (lang === 'en' ? '&lang=en' : '')]);
        assert.ok(line.links.every(([, height]) => height >= 44));
        assert.ok(line.scrollbar <= width, 'header overflow at ' + width);
        const { cssContentSize } = await cdp('Page.getLayoutMetrics');
        const { data } = await cdp('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: true,
            clip: { x: 0, y: 0, width, height: Math.ceil(cssContentSize.height), scale: 1 } });
        await writeFile(join(output, 'collection-header-sets-' + width + '-' + lang + '.png'), Buffer.from(data, 'base64'));
    }
    // Collection 10 left the leaf when its member was removed above, so the block stays hidden.
    await navigate('/admin/collection/10');
    assert.deepEqual(await evaluate(() => {
        const block = document.querySelector('[data-detail-sets]');
        return [block.hidden, block.offsetHeight, block.querySelectorAll('li').length];
    }), [true, 0, 0]);
    // SET-Q411 (R1-12): relink 10 to the preordered game (a root member); the block is redrawn
    // in place from the response, without reloading the page.
    await evaluate(() => { window.relinkMarker = 'same-page'; });
    await click('[data-relink-open]');
    await evaluate(() => {
        const form = document.querySelector('[data-relink-search]');
        form.elements.q.value = 'BGG:931003';
        form.requestSubmit();
    });
    await until(() => evaluate(() => !!document.querySelector('[data-relink-results] button:enabled')), 'relink search');
    await click('[data-relink-results] button');
    await until(() => evaluate(() => !document.querySelector('[data-relink-confirm]').hidden), 'relink preview');
    await evaluate(() => {
        const form = document.querySelector('[data-relink-confirm]');
        if (!form.querySelector('[data-relink-type-confirm]').hidden) form.elements.confirmType.checked = true;
        form.elements.confirmType.dispatchEvent(new Event('change', { bubbles: true }));
        form.requestSubmit();
    });
    await until(() => evaluate(() => !document.querySelector('[data-detail-sets]').hidden), 'set block redrawn after relink');
    assert.deepEqual(await evaluate(() => ({
        marker: window.relinkMarker,
        state: document.querySelector('[data-detail-sets]').dataset.detailSets,
        rows: [...document.querySelectorAll('[data-detail-sets] li')].map(row => ({
            text: row.innerText.replace(/\s+/g, ' ').trim(),
            links: [...row.querySelectorAll('a')].map(link => [link.getAttribute('href'), link.getAttribute('aria-current')]),
            separators: row.querySelectorAll('.admin-detail-set-sep svg').length,
        })),
    })), {
        marker: 'same-page', state: 'ready',
        rows: [{ text: '探險系列 · Adventure series', links: [['/admin/collection/sets?set=' + root, 'location']], separators: 0 }],
    });
    console.log('PASS relink redraws the header set paths in place');
    await viewport(1440);
    await navigate('/admin/collection/12');
    assert.match(await evaluate(() => document.querySelector('[data-detail-sets]').innerText), /Adventure series/);
    await click('[data-detail-sets] a');
    await until(async () => await ready() && await currentId() === root, 'header link opens the set');
    console.log('PASS collection header set paths, links, sizes and screenshots');
} finally {
    socket?.close();
    browser?.kill();
    await new Promise(resolve => server.close(resolve));
    auth.restore();
    sqlite.close();
}
