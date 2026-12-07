import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { build } from 'esbuild';

const output = process.argv[2];
if (!output) throw new Error('A disposable artifact directory is required');
const screenshots = join(output, 'UI-S4-screenshots');
await mkdir(screenshots, { recursive: true });

const harness = await build({
    stdin: {
        resolveDir: process.cwd(),
        contents: 'export { dashboardPreview, r02Fixture } from "./tests/helpers/admin-dashboard-preview.ts"; export { handleCollectionAdminRequest } from "./src/lib/collection-admin-api.ts"; export { accessFixture } from "./tests/helpers/notbgg-access-fixture.ts";',
    },
    bundle: true, write: false, format: 'cjs', platform: 'node', packages: 'external',
    define: { 'import.meta.url': JSON.stringify(import.meta.url), 'import.meta.env': 'undefined' },
});
const loaded = { exports: {} };
new Function('require', 'module', 'exports', harness.outputFiles[0].text)(
    createRequire(import.meta.url), loaded, loaded.exports,
);
const { dashboardPreview, r02Fixture, accessFixture, handleCollectionAdminRequest } = loaded.exports;
const fixtures = Object.fromEntries(['normal', 'counts', 'list'].map(state => [state, r02Fixture(state === 'normal' ? undefined : state)]));
let server, browser, ws;
let scenario = 'normal';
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
    const bindings = { ...auth.bindings, DB: fixtures.normal.db };
    const renderPage = await dashboardPreview(bindings);
    const client = await build({
        stdin: {resolveDir:process.cwd(), contents:
            'import { initializeCollectionAdmin } from "./src/lib/collection-admin-controller.ts";' +
            'document.querySelectorAll("[data-collection-admin]").forEach(initializeCollectionAdmin);'},
        bundle:true, write:false, format:'iife', platform:'browser',
    });
    server = createServer(async (req, res) => {
        try {
            const url = new URL(req.url, 'http://' + req.headers.host);
            if (/^\/images\/admin\/[a-z0-9-]+\.webp$/.test(url.pathname)) {
                const image = await readFile('public' + url.pathname);
                res.writeHead(200, { 'Content-Type': 'image/webp' }).end(image);
                return;
            }
            bindings.DB = fixtures[scenario].db;
            const headers = new Headers(req.headers);
            headers.set('Cf-Access-Jwt-Assertion', token);
            const request = new Request(url, {headers});
            if (url.pathname === '/r02-client.js') {
                res.writeHead(200, {'Content-Type':'application/javascript'}).end(client.outputFiles[0].text);
                return;
            }
            if (url.pathname === '/api/admin/collection') {
                const failure = url.searchParams.get('q');
                if (failure === 'fixture-http-500' || failure === 'fixture-missing-data') {
                    res.writeHead(failure === 'fixture-http-500' ? 500 : 200, {'Content-Type':'application/json'}).end('{}');
                    return;
                }
                if (failure === 'fixture-timeout') return;
                const response = await handleCollectionAdminRequest(request, bindings);
                res.writeHead(response.status, {'Content-Type':'application/json'}).end(await response.text());
                return;
            }
            const rendered = await renderPage(request);
            res.writeHead(rendered.status, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end((await rendered.text()).replace('</body>', '<script src="/r02-client.js"></script></body>'));
        } catch (error) {
            res.writeHead(500).end(String(error));
        }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    for (const {sqlite} of Object.values(fixtures)) {
        sqlite.prepare(`UPDATE bgg_games SET cache_json=json_set(cache_json,'$.thumbnail',?) WHERE bgg_id=900001`)
            .run(origin + '/images/admin/fn-collection.webp');
    }
    const documentResponse = await fetch(origin + '/admin/collection?status=owned');
    assert.equal(documentResponse.status, 200);
    const initialHtml = await documentResponse.text();
    assert.match(initialHtml, /data-r02-results/);
    assert.equal([...initialHtml.matchAll(/data-count[^>]*><span aria-hidden="true">—<\/span><span class="admin-kit-sr">載入中<\/span>/g)].length, 4);
    const apiResponse = await fetch(origin + '/api/admin/collection?page=1&tab=owned');
    assert.equal(apiResponse.status, 200);
    assert.equal((await apiResponse.json()).data.list.total, 3);
    console.log('Loopback preflight passed for the Astro list and authenticated paged API.');
    const profile = await mkdtemp(join(output, 'r02-edge-'));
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
    if (browser.exitCode !== null) throw new Error('Edge exited before startup: ' + browser.exitCode + ' ' + browserDiagnostics);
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
        const { data } = await cdp('Page.captureScreenshot', {
            format: 'png', captureBeyondViewport: false,
        });
        await writeFile(join(screenshots, name + '.png'), Buffer.from(data, 'base64'));
    };

    const listPath = '/admin/collection';
    const ready = async () => until(() => evaluate(() => {
        const root = document.querySelector('.admin-r02');
        return root && !root.querySelector('[aria-busy=true]') &&
            (root.querySelector('[data-collection-id], [data-r02-empty]:not([hidden]), [data-r02-error]:not([hidden])') !== null);
    }), 'R02 list settled');
    const open = async query => { await navigate(listPath + query); await ready(); };
    const assertWidth = async width => assert.equal(await evaluate(() => document.documentElement.scrollWidth), width);
    const counts = () => evaluate(() => [...document.querySelectorAll('[data-count]')]
        .map(el => (el.querySelector('[aria-hidden=true]') ?? el).textContent.trim()));
    const rows = () => evaluate(() => [...document.querySelectorAll('[data-collection-id]')].map(el => Number(el.dataset.collectionId)));
    const key = async (name, code) => {
        const params = {key:name, code:name, windowsVirtualKeyCode:code};
        await cdp('Input.dispatchKeyEvent', {type:'rawKeyDown', ...params});
        if (name === 'Enter') await cdp('Input.dispatchKeyEvent', {type:'char', ...params, text:'\r', unmodifiedText:'\r'});
        await cdp('Input.dispatchKeyEvent', {type:'keyUp', ...params});
    };

    await cdp('Emulation.setDeviceMetricsOverride', {width:375, height:812, deviceScaleFactor:1, mobile:false});
    await navigate('/admin?lang=zh-TW');
    const missingHref = await evaluate(() => document.querySelector('#workbench-collections').closest('section').querySelector('a[href*="copies=missing"]').getAttribute('href'));
    await evaluate(() => document.querySelector('#workbench-collections').closest('section').querySelector('a[href*="copies=missing"]').click());
    await until(() => evaluate(url => location.pathname + location.search === url, missingHref), 'workbench missing copies link');
    await ready();
    console.log('R2 collection', await evaluate(() => document.querySelector('tr[data-collection-id]').getBoundingClientRect().top + scrollY));
    if (process.env.WB50R1_MEASURE_ONLY === '1') process.exitCode = 0;
    else {
    const resize = width => cdp('Emulation.setDeviceMetricsOverride', {
        width, height: width < 768 ? 812 : 900, deviceScaleFactor:1, mobile:false,
    });
    const optionState = () => evaluate(() => {
        const form = document.querySelector('.admin-r02-filters');
        const players = form.elements.players;
        const filter = form.querySelector('[data-r02-mobile-filters]');
        const sort = form.querySelector('[data-r02-sort-toggle]');
        const names = [...form.querySelectorAll('[name]')].map(field => field.name);
        const search = form.elements.q.getBoundingClientRect();
        const submit = form.querySelector('[type=submit]').getBoundingClientRect();
        return {
            uniqueNames: new Set(names).size === names.length,
            filtersOpen: filter.getAttribute('aria-expanded') === 'true',
            sortOpen: sort.getAttribute('aria-expanded') === 'true',
            playersInside: document.querySelector('#collection-advanced-fields').contains(players),
            label: filter.textContent.trim(),
            sameRow: filter.getBoundingClientRect().top === sort.getBoundingClientRect().top,
            searchRow: search.bottom === submit.bottom && search.right < submit.left,
            settings: document.querySelector('[data-r02-settings]').textContent,
        };
    });
    assert.deepEqual(await optionState(), {
        uniqueNames: true, filtersOpen: false, sortOpen: false, playersInside: true,
        label: '篩選（2）', sameRow: true, searchRow: true, settings: '逐筆收藏・最後更新・每頁 20 筆',
    });
    assert.match(await evaluate(() => document.querySelector('[data-r02-chips]').textContent), /副本 · 缺副本/);
    // Production counts reach three digits (266 on 2026-12-07); a count must never split across lines.
    const longCountTabs = () => evaluate(() => {
        const counts = [...document.querySelectorAll('.admin-r02-tabs [data-count]')];
        const saved = counts.map(count => count.innerHTML);
        counts.forEach(count => { count.textContent = '9999'; });
        const result = [...document.querySelectorAll('.admin-r02-tabs > a')].map(tab => {
            const count = tab.querySelector('[data-count]').getBoundingClientRect();
            return { single: count.height <= 30, fits: tab.scrollWidth <= tab.clientWidth, oneLine: tab.getBoundingClientRect().height <= 46 };
        });
        counts.forEach((count, index) => { count.innerHTML = saved[index]; });
        return result.every(tab => tab.single && tab.fits && tab.oneLine);
    });
    assert.ok(await longCountTabs(), 'zh-TW 375 tab counts stay on one line');
    await capture('wb50r2-collection-zh-375');
    await evaluate(() => document.querySelector('[data-r02-mobile-filters]').focus());
    await key('Enter', 13);
    assert.equal((await optionState()).filtersOpen, true);
    await evaluate(() => document.querySelector('[data-r02-sort-toggle]').click());
    await resize(1280);
    await until(() => evaluate(() => document.querySelector('.admin-r02-search details').open), 'open desktop filters');
    assert.ok(await evaluate(() => document.querySelector('[name=view]').closest('label').parentElement.matches('.admin-r02-toolbar')));
    await resize(375);
    await until(async () => (await optionState()).playersInside, 'restore mobile fields');
    assert.equal((await optionState()).filtersOpen, true);
    assert.equal((await optionState()).sortOpen, true);
    await resize(1280);
    await until(() => evaluate(() => !document.querySelector('.admin-r02-search details').hidden), 'desktop filters visible');
    await evaluate(() => document.querySelector('.admin-r02-search summary').click());
    await resize(375);
    await until(async () => (await optionState()).playersInside, 'mobile filters restored');
    assert.equal((await optionState()).filtersOpen, false);
    await evaluate(() => document.querySelector('[data-r02-sort-toggle]').click());
    await resize(1280);
    await until(() => evaluate(() => !document.querySelector('.admin-r02-search details').hidden), 'desktop filters visible again');
    assert.equal(await evaluate(() => document.querySelector('.admin-r02-search details').open), false);
    await resize(375);
    await until(async () => (await optionState()).playersInside, 'mobile sort restored');
    assert.equal((await optionState()).sortOpen, false);

    await evaluate(() => document.querySelector('[data-r02-sort-toggle]').click());
    await capture('wb50r2-collection-zh-375-sort');
    for (const [name, value] of [['sort', 'name'], ['view', 'grouped'], ['limit', '50'], ['players', '4']]) {
        await evaluate(([name, value]) => {
            const toggle = document.querySelector(name === 'players' ? '[data-r02-mobile-filters]' : '[data-r02-sort-toggle]');
            if (toggle.getAttribute('aria-expanded') === 'false') toggle.click();
            const field = document.querySelector('[name=' + name + ']');
            field.value = value;
            field.dispatchEvent(new Event('change', { bubbles: true }));
        }, [name, value]);
        await until(() => evaluate(([name, value]) => new URL(location.href).searchParams.get(name) === value, [name, value]), name + ' URL');
        await ready();
    }
    assert.equal((await optionState()).label, '篩選（3）');
    assert.equal((await optionState()).settings, '依遊戲分組・遊戲名稱・每頁 50 筆');
    await open('?lang=en&copies=missing&archive=active&scope=production');
    assert.equal((await optionState()).label, 'Filters (2)');
    assert.equal((await optionState()).settings, 'Individual records · Last updated · 20 per page');
    assert.ok(await longCountTabs(), 'en 375 tab counts stay on one line');
    await resize(400);
    assert.ok(await longCountTabs(), 'en 400 tab counts stay on one line');
    await resize(375);
    await capture('wb50r2-collection-en-375');
    await resize(1280);
    await open(missingHref.slice(missingHref.indexOf('?')));
    assert.ok(await evaluate(() => document.querySelector('.admin-r02-search details').open));
    await capture('wb50r2-collection-zh-1280');
    pass('R2-05/06 mobile controls, unique fields, settings, navigation and resize persistence');
    for (const width of [1440, 768, 375]) {
        await cdp('Emulation.setDeviceMetricsOverride', {width, height:900, deviceScaleFactor:1, mobile:false});
        await open('');
        await assertWidth(width);
        assert.deepEqual(await counts(), ['48', '3', '2', '1']);
        assert.equal((await rows()).length, 20);
        const layout = await evaluate(() => ({
            display:getComputedStyle(document.querySelector('tr[data-collection-id]')).display,
            status:document.querySelector('main h1').textContent.trim(),
            minHeight:Math.min(...[...document.querySelectorAll('.admin-r02 a, .admin-r02 button, .admin-r02 summary, .admin-r02 input, .admin-r02 select')]
                .filter(element => element.getClientRects().length).map(element => element.getBoundingClientRect().height)),
        }));
        assert.deepEqual([layout.display, layout.status], [width === 375 ? 'flex' : 'table-row', '收藏管理']);
        assert.ok(layout.minHeight >= 44);
        if (width === 375) {
            // R02-MOBILE-REV-01 (revised): four-line card with a 72x96 cover in the left gutter.
            const card = await evaluate(() => {
                const row = document.querySelector('tr[data-collection-id]');
                const [cover, name, status, players, copies, date, actions] = row.cells;
                const box = element => element.getBoundingClientRect();
                const title = name.querySelector('strong'), meta = name.querySelector('small');
                const same = (a, b) => Math.abs(box(a).top + box(a).height / 2 - (box(b).top + box(b).height / 2)) < 12;
                const result = {
                    cover: [Math.round(box(cover.querySelector('.admin-r02-cover')).width), Math.round(box(cover.querySelector('.admin-r02-cover')).height)],
                    coverLeft: box(cover).right <= box(title).left,
                    line1: same(title, actions) && box(actions).right >= box(row).right - 16,
                    line2: box(meta).top >= box(title).bottom - 1,
                    line3: box(status).top >= box(meta).bottom - 1 && same(status, players) && same(players, copies),
                    line4: box(date).top >= box(status).bottom - 1,
                    labelsHidden: [...row.querySelectorAll('.admin-kit-cell-label')].every(label => getComputedStyle(label).display === 'none'),
                    icons: [players, copies].every(cell => getComputedStyle(cell, '::before').maskImage.startsWith('url(')),
                    playersSuffix: getComputedStyle(players, '::after').content,
                    copiesSuffix: getComputedStyle(copies, '::after').content,
                    datePrefix: getComputedStyle(date, '::before').content,
                    actionsTarget: Math.round(box(actions.querySelector('summary')).height),
                    height: Math.round(box(row).height),
                };
                // A long name wraps inside line 1 and never moves the status line above the meta line.
                const original = title.textContent;
                title.textContent = '克蘇魯：死亡湮滅 - 未知恐懼(第三季) 擴充內容測試名稱';
                result.longKeepsOrder = box(meta).top >= box(title).bottom - 1 && box(status).top >= box(meta).bottom - 1 && same(status, copies);
                result.noScroll = document.documentElement.scrollWidth === 375;
                title.textContent = original;
                return result;
            });
            assert.deepEqual(card, {...card, cover: [72, 96], coverLeft: true, line1: true, line2: true, line3: true, line4: true,
                labelsHidden: true, icons: true, playersSuffix: '" 人"', copiesSuffix: '" 副本"', datePrefix: '"更新："',
                longKeepsOrder: true, noScroll: true});
            assert.ok(card.actionsTarget >= 44, 'actions target ' + card.actionsTarget);
            assert.ok(card.height <= 160, 'compact card height ' + card.height);
        }
        await evaluate(async () => {
            const cover = document.querySelector('tr[data-collection-id] img');
            if (cover) await cover.decode();
        });
        await capture('r02-' + width);
        pass(width + 'px, 20 rows, 44px controls, no horizontal scrolling');
    }
    await cdp('Emulation.setDeviceMetricsOverride', {width:1440, height:900, deviceScaleFactor:1, mobile:false});

    scenario = 'counts';
    await open('');
    assert.equal((await rows()).length, 20);
    assert.deepEqual(await counts(), ['—', '—', '—', '—']);
    assert.equal(await evaluate(() => document.querySelectorAll('[data-count] .admin-kit-sr').length), 4);
    await capture('r02-counts-unavailable');
    pass('unavailable tab counts leave rows visible');

    scenario = 'list';
    await open('');
    assert.deepEqual(await counts(), ['48', '3', '2', '1']);
    assert.ok(await evaluate(() => !document.querySelector('[data-r02-error]').hidden && document.querySelector('[data-r02-empty]').hidden));
    assert.ok(await evaluate(() => {
        const banner = document.querySelector('[data-r02-error]');
        return !!banner.closest('[aria-live="assertive"]')
            && banner.querySelector('a').textContent.trim() === '重試'
            && document.querySelector('[data-admin-status]').textContent.trim() === '';
    }));
    await capture('r02-list-unavailable');
    scenario = 'normal';
    await evaluate(() => document.querySelector('[data-r02-error] a').click());
    await ready();
    assert.equal((await rows()).length, 20);
    pass('unavailable list preserves counts and can be retried');

    for (const [failure, query, description] of [
        ['http-500', '', '無法取得'],
        ['missing-data', '&lang=en', 'Unavailable'],
        ['timeout', '', '無法取得'],
    ]) {
        await open('?q=fixture-' + failure + query);
        assert.equal(await evaluate(() => document.querySelector('[data-r02-error]').hidden), false);
        assert.deepEqual(await counts(), Array(4).fill('—'));
        assert.deepEqual(await evaluate(() => [...document.querySelectorAll('[data-count] .admin-kit-sr')]
            .map(label => label.textContent)), Array(4).fill(description));
        pass('unavailable counts after ' + failure);
    }

    await open('?q=zz-no-results');
    assert.ok(await evaluate(() => !document.querySelector('[data-r02-empty]').hidden && document.querySelector('[data-r02-error]').hidden));
    await capture('r02-empty');
    await evaluate(() => document.querySelector('[data-r02-empty] a').click());
    await until(() => evaluate(() => !new URL(location.href).searchParams.has('q')), 'clear URL');
    await ready();
    pass('empty state and clear filters');

    await open('');
    await evaluate(() => document.querySelector('.admin-r02-search summary').focus());
    await key('Enter', 13);
    await until(() => evaluate(() => document.querySelector('.admin-r02-search details').open), 'more filters opened by Enter');
    assert.equal(await evaluate(() => document.querySelector('select[name=status]').length), 8);
    await capture('r02-more-filters');
    await evaluate(() => { document.querySelector('.admin-r02-search details').open = false; });
    await evaluate(() => document.querySelector('tr[data-collection-id] summary').focus());
    await key('Enter', 13);
    await until(() => evaluate(() => document.querySelector('.admin-r02-actions').open), 'actions opened by Enter');
    await key('Tab', 9);
    assert.ok(await evaluate(() => document.activeElement.matches('.admin-r02-actions a')));
    assert.equal(await evaluate(() => document.querySelectorAll('.admin-r02-actions[open] a').length), 5);
    await capture('r02-actions');
    await key('Escape', 27);
    assert.ok(await evaluate(() => !document.querySelector('.admin-r02-actions').open && document.activeElement.matches('.admin-r02-actions summary')));
    pass('more filters and keyboard operation with focus restoration');

    await open('?view=grouped');
    assert.equal(await evaluate(() => document.querySelectorAll('[data-collection-group]').length), 4);
    assert.deepEqual((await rows()).slice(0, 2), [1, 2]);
    await capture('r02-grouped');
    pass('group headers and contiguous collection records');

    await open('?lang=en');
    assert.ok(await evaluate(() => document.documentElement.lang === 'en' && /More filters/.test(document.querySelector('main').innerText)));
    await capture('r02-en');
    pass('English labels and scope-aware actions');

    await evaluate(() => {
        const q = document.querySelector('[name=q]');
        q.value = 'Synthetic edition';
        const players = document.querySelector('[name=players]');
        players.value = '4';
        players.dispatchEvent(new Event('change', {bubbles:true}));
    });
    await until(() => evaluate(() => new URL(location.href).searchParams.get('players') === '4'), 'filter URL');
    await ready();
    const filtered = await rows();
    const filterUrl = await evaluate(() => location.href);
    await cdp('Page.reload');
    await until(() => evaluate(url => location.href === url && document.readyState === 'complete', filterUrl), 'reload');
    await ready();
    assert.deepEqual(await rows(), filtered);
    assert.equal(await evaluate(() => document.querySelector('[name=q]').value), 'Synthetic edition');
    await evaluate(() => document.querySelector('[aria-label="Next page"]').click());
    await until(() => evaluate(() => new URL(location.href).searchParams.get('page') === '2'), 'second page');
    await ready();
    assert.notDeepEqual(await rows(), filtered);
    await evaluate(() => document.querySelector('[data-r02-pagination]').scrollIntoView({block:'end'}));
    await capture('r02-pagination');
    await evaluate(() => document.querySelector('[aria-label="Previous page"]').click());
    await until(() => evaluate(() => new URL(location.href).searchParams.get('page') === '1'), 'first page');
    await ready();
    assert.deepEqual(await rows(), filtered);
    await evaluate(() => history.back());
    await until(() => evaluate(() => new URL(location.href).searchParams.get('page') === '2'), 'browser history');
    await ready();
    await evaluate(() => history.forward());
    await until(() => evaluate(() => new URL(location.href).searchParams.get('page') === '1'), 'browser forward');
    await ready();
    assert.deepEqual(await rows(), filtered);
    pass('filter URL, reload, pagination and browser history');

    for (const [query, tab, records] of [
        ['status=owned','owned',[1,2,5]], ['wishlist=1','wishlist',[2,3]], ['status=preordered','preordered',[3]],
        ['tab=owned','owned',[1,3,5]], ['tab=wishlist','wishlist',[2,3]], ['tab=preordered','preordered',[3]],
    ]) {
        await open('?' + query);
        assert.deepEqual(await rows(), records);
        assert.ok(await evaluate(tab => [...document.querySelectorAll('.shell-nav [aria-current=page]')]
            .some(link => new URL(link.href).searchParams.get('tab') === tab), tab));
        if (!query.startsWith('tab=')) assert.equal(await evaluate(() => document.querySelector('[data-r02-chips]').childElementCount), 1);
    }
    await open('?status=owned&scope=test&q=Test');
    assert.equal(await evaluate(() => new URL(document.querySelector('[data-language-switch]').href).searchParams.toString()),
        'status=owned&scope=test&q=Test&lang=en');
    pass('new sidebar links and legacy filter URLs');

    await open('');
    const contrast = await evaluate(() => {
        const luminance = color => {
            const values = color.match(/[\d.]+/g).slice(0, 3).map(value => Number(value) / 255);
            const linear = values.map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
            return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
        };
        const selectors = [
            '[data-r02-new]', '[data-tab=all]', '[data-tab=owned]', '[data-tab=wishlist] [data-count]',
            '.admin-r02 th', '.admin-r02 td small', '.admin-r02-cover', '.admin-r02 h1',
            ...['success','wish','preorder','neutral'].map(tone => '.admin-r02 .admin-kit-badge[data-tone=' + tone + ']'),
        ];
        return selectors.map(selector => {
            const element = document.querySelector(selector);
            const foreground = getComputedStyle(element).color;
            let surface = element;
            while (getComputedStyle(surface).backgroundColor === 'rgba(0, 0, 0, 0)') surface = surface.parentElement;
            const [light, dark] = [luminance(foreground), luminance(getComputedStyle(surface).backgroundColor)].sort((a,b) => b - a);
            return [selector, (light + 0.05) / (dark + 0.05)];
        });
    });
    for (const [selector, ratio] of contrast) assert.ok(ratio >= 4.5, selector + ' contrast ' + ratio);
    pass('WCAG AA contrast ' + contrast.length + '/' + contrast.length + ', minimum ' + Math.min(...contrast.map(([,ratio]) => ratio)).toFixed(2) + ':1');

    await open('?archive=active&scope=production');
    await evaluate(() => {
        const control = document.querySelector('select[name=copies]');
        control.closest('details').open = true;
        control.value = 'missing';
        control.dispatchEvent(new Event('change', {bubbles:true}));
    });
    await until(() => evaluate(() => new URL(location.href).searchParams.get('copies') === 'missing'), 'missing copies URL');
    await ready();
    assert.ok(await evaluate(() => document.querySelector('[data-r02-chips]').textContent.includes('缺副本')));
    assert.ok((await rows()).length > 0);
    for (const width of [1280, 375]) {
        await cdp('Emulation.setDeviceMetricsOverride', {width, height:900, deviceScaleFactor:1, mobile:false});
        await assertWidth(width);
        await capture('wb50-collection-zh-'+width);
    }
    await evaluate(() => document.querySelector('[data-clear]').click());
    await until(() => evaluate(() => !new URL(location.href).searchParams.has('copies')), 'cleared copies URL');
    await ready();
    pass('B05 copies filter URL, chip and clear all');
    console.log(checks + ' browser checks passed.');
    }
} finally {
    ws?.close();
    browser?.kill();
    if (server?.listening) {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    }
    for (const fixture of Object.values(fixtures)) fixture.sqlite.close();
}
