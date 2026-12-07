import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { build } from 'esbuild';

import { tmpdir } from 'node:os';

const output = await mkdtemp(join(tmpdir(), 'wf4a-browser-'));
const screenshots = process.argv[2] ?? process.env.WF4A_SCREENSHOT_DIR ?? 'docs/WF4A-screenshots';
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
    const capture = async (name, full = false) => {
        const { cssContentSize } = await cdp('Page.getLayoutMetrics');
        const { data } = await cdp('Page.captureScreenshot', {
            format: 'png', captureBeyondViewport: full,
            ...(full && {clip: { x: 0, y: 0, width: cssContentSize.width, height: cssContentSize.height, scale: 1 }}),
        });
        await writeFile(join(screenshots, name + '.png'), Buffer.from(data, 'base64'), { flag: 'wx' });
    };
    const resize = width => cdp('Emulation.setDeviceMetricsOverride', {
        width, height: width < 768 ? 812 : 900, deviceScaleFactor: 1, mobile: false,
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
            firstHref: collections.querySelector('li a')?.getAttribute('href'),
            text: collections.innerText, delivery: delivery.innerText,
            maintenance: maintenance.innerText, purchases: purchases.innerText,
            badges: [collections,delivery].map(node => node.querySelector('.workbench-badge')?.textContent ?? null),
            oldSections: document.querySelectorAll('.admin-kit-alert, [aria-labelledby=pending-work]').length,
            lang: document.documentElement.lang,
        };
    });
    for (const width of [1280, 1440, 375]) {
        await cdp('Emulation.setDeviceMetricsOverride', {width, height:width === 375 ? 812 : 900, deviceScaleFactor:1, mobile:false});
        await navigate('/admin?lang=zh-TW');
        const layout = await evaluate(() => {
            const blocks = [...document.querySelector('.dashboard').children];
            const box = element => element.getBoundingClientRect();
            return {
                todoTop: box(blocks[3]).top + scrollY,
                pageHeight: document.documentElement.scrollHeight,
                gaps: blocks.slice(1).map((block, index) => box(block).top - box(blocks[index]).bottom),
                headingGaps: blocks.slice(1).map(block => box(block.children[1]).top - box(block.children[0]).bottom),
                cardGaps: [...document.querySelectorAll('.dashboard .admin-kit-grid, .workbench-grid, .workbench-right, .dashboard-panels, .dashboard-panel-column')]
                    .map(grid => parseFloat(getComputedStyle(grid).gap)),
            };
        });
        console.log('R2 dashboard', width, layout);
        assert.ok(layout.gaps.every(gap => Math.abs(gap - (width < 768 ? 20 : 24)) < 1));
        assert.ok(layout.headingGaps.every(gap => Math.abs(gap - 12) < 1));
        assert.ok(layout.cardGaps.every(gap => gap === (width < 768 ? 12 : 16)));
    }
    if (process.env.WB50R1_MEASURE_ONLY === '1') process.exitCode = 0;
    else {
    await resize(1280);
    for (const count of [0,5,6,50,51]) {
        await navigate('/admin?fixture=counts&count='+count);
        let state = await inspect();
        assert.equal(state.rows.length,Math.min(5,count));
        assert.equal(Boolean(state.summary),count>5);
        assert.equal(state.badges[0],String(count));
        assert.doesNotMatch(state.text,/個收藏沒有副本|缺副本 .*其他/);
        if (count > 5) assert.match(state.text, new RegExp('顯示全部（' + count + '）'));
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

    for (const [lang,width] of [...['zh-TW', 'en'].flatMap(lang => [1280, 768, 320, 375, 390, 430].map(width => [lang, width])), ['zh-TW', 1440]]) {
        await resize(width);
        await navigate('/admin?lang='+lang);
        const state = await inspect();
        assert.equal(state.lang,lang);
        assert.equal(state.width,width);
        assert.equal(state.rows.length,6);
        assert.equal(state.badges[0],'51');
        assert.match(state.text,lang==='en'? /45 collections have no copies/ : /45 個收藏沒有副本/);
        assert.match(state.text, lang === 'en'
            ? /Missing copies 45 · Other 6[\s\S]*Show all other tasks \(6\)/
            : /缺副本 45・其他 6[\s\S]*顯示全部其他待辦（6）/);
        if (width === 1280 || width === 375) {
            assert.ok(await evaluate(() => {
                const overview = document.querySelector('section.dashboard-overview');
                const tasks = document.querySelector('section.workbench');
                const details = document.querySelector('.dashboard-details');
                return overview.nextElementSibling === tasks && tasks.nextElementSibling === details && details.open;
            }));
            const skipInViewport = () => evaluate(() => {
                const box = document.querySelector('.admin-skip').getBoundingClientRect();
                return box.left >= 0 && box.top >= 0 && box.bottom <= innerHeight;
            });
            assert.equal(await skipInViewport(), false);
            await cdp('Input.dispatchKeyEvent', {type:'rawKeyDown', key:'Tab', code:'Tab', windowsVirtualKeyCode:9});
            await cdp('Input.dispatchKeyEvent', {type:'keyUp', key:'Tab', code:'Tab', windowsVirtualKeyCode:9});
            assert.ok(await skipInViewport());
            assert.ok(await evaluate(() => document.activeElement.matches('.admin-skip:focus-visible') &&
                getComputedStyle(document.activeElement).outlineStyle === 'solid'));
            const sidebarTop = () => evaluate(() => document.querySelector('.shell-sidebar').getBoundingClientRect().top);
            if (width === 1280) {
                const beforeScroll = await sidebarTop();
                await evaluate(() => scrollTo(0, 400));
                assert.ok(Math.abs((await sidebarTop()) - beforeScroll) < 2);
            }
            await evaluate(() => document.querySelector('.dashboard-details > summary').focus());
            for (const type of ['rawKeyDown','keyUp']) {
                await cdp('Input.dispatchKeyEvent',{type,key:' ',code:'Space',windowsVirtualKeyCode:32,nativeVirtualKeyCode:32});
            }
            assert.equal(await evaluate(() => document.querySelector('.dashboard-details').open), false);
            await navigate('/admin?lang='+lang);
        }
        if ((lang === 'zh-TW' && [1280, 1440, 375, 320].includes(width)) || (lang === 'en' && width === 375)) {
            const name = 'wb50r2-workbench-'+(lang==='en'?'en':'zh')+'-'+width;
            await capture(name);
            if (lang === 'zh-TW' && [1280, 375].includes(width)) await capture(name + '-full', true);
        }
        if (width < 768) assert.ok(await evaluate(() => {
            const actions = [...document.querySelectorAll('.admin-kit-tile')];
            const controls = [...document.querySelectorAll('main a, main summary')].filter(node => node.getClientRects().length);
            const stats = [...document.querySelectorAll('.admin-kit-stat')];
            const first = actions[0].getBoundingClientRect();
            const last = actions.at(-1).getBoundingClientRect();
            return actions[1].getBoundingClientRect().top === first.top && last.width > first.width * 2
                && controls.every(node => node.getBoundingClientRect().height >= 44)
                && stats.every(stat => {
                    const icon = stat.querySelector('.admin-kit-stat-icon').getBoundingClientRect();
                    const title = stat.querySelector('h3').getBoundingClientRect();
                    const titleText = document.createRange();
                    titleText.selectNodeContents(stat.querySelector('h3'));
                    return icon.right <= titleText.getBoundingClientRect().left && icon.top < title.bottom && title.top < icon.bottom;
                });
        }));
        const statLayout = await evaluate(() => {
            const cards = [...document.querySelectorAll('.admin-kit-stat')];
            const box = node => node.getBoundingClientRect();
            return cards.map(card => {
                const number = card.querySelector('.admin-kit-number');
                const detail = number.nextElementSibling;
                const image = box(card.querySelector('img'));
                const text = document.createRange();
                text.selectNodeContents(number);
                const digits = text.getBoundingClientRect();
                return {
                    row: box(card).top, title: card.querySelector('h3').textContent,
                    headingHeight: box(card.querySelector('h3')).height,
                    valueTop: box(number).top,
                    unobscured: digits.right <= image.left || digits.bottom <= image.top,
                    detailInline: !detail || (box(detail).top < box(number).bottom && box(detail).left >= box(number).right),
                    canFitDetail: !detail || box(number).width + box(detail).width + 8
                        <= card.querySelector('.admin-kit-stat-content').clientWidth
                            - parseFloat(getComputedStyle(card.querySelector('.admin-kit-stat-content')).paddingRight) + 0.5,
                };
            });
        });
        for (const card of statLayout) {
            const peers = statLayout.filter(peer => Math.abs(peer.row - card.row) < 1);
            assert.ok(card.unobscured && peers.every(peer => Math.abs(peer.valueTop - card.valueTop) <= 2)
                && (!card.canFitDetail || card.detailInline), JSON.stringify({ lang, width, statLayout }));
        }
        if (width < 768) assert.ok(await evaluate(lang => {
            const header = document.querySelector('.dashboard > header');
            const refresh = header.querySelector('a');
            const box = element => element.getBoundingClientRect();
            return refresh.getAttribute('aria-label') === (lang === 'en' ? 'Refresh' : '重新整理')
                && box(refresh).height >= 44 && box(refresh).width >= 44
                && box(header.querySelector('h1')).top < box(refresh).bottom
                && box(header.querySelector('p')).top >= box(refresh).bottom
                && !refresh.querySelector('span').getClientRects().length;
        }, lang));
        assert.equal(state.firstHref,'/admin/collection?lang='+lang+'&copies=missing&archive=active&scope=production');
        await evaluate(() => document.querySelector('[aria-labelledby=workbench-collections] header').setAttribute('tabindex','0'));
        await evaluate(() => document.querySelector('[aria-labelledby=workbench-collections] header').focus());
        await cdp('Input.dispatchKeyEvent', {type:'rawKeyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
        await cdp('Input.dispatchKeyEvent', {type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
        assert.ok(await evaluate(() => document.activeElement === document.querySelector('[aria-labelledby=workbench-collections] li a')));
        assert.ok(state.rows.every(row => row.height>=44));
        const [a,b,c,d]=state.boxes;
        if(width>=1280) {
            assert.ok(a.x < b.x && a.y === b.y && b.x === c.x && b.y < c.y && c.y < d.y && c.x === d.x);
            assert.ok(Math.abs(c.y - (b.y + b.height) - state.rightGap) < 1, 'Right column spacing should equal its grid gap');
        } else {
            assert.ok(a.x===b.x && b.x===c.x && c.x===d.x && a.y<b.y && b.y<c.y && c.y<d.y);
        }
        assert.equal(state.oldSections,0);
        assert.match(state.maintenance,lang==='en'?/BGG sync failures/:/BGG 同步失敗/);
        pass('W10–W11 '+lang+' '+width);
    }
    for (const lang of ['zh-TW', 'en']) {
        await resize(320);
        await navigate('/admin?fixture=long-deliveries&count=1&lang=' + lang);
        assert.equal((await inspect()).width, 320);
        assert.ok(await evaluate(expected => {
            const delivery = document.getElementById('workbench-deliveries').closest('section');
            const title = delivery.querySelector('li strong');
            const range = document.createRange();
            range.selectNodeContents(title);
            const summary = delivery.querySelector('summary');
            return range.getClientRects().length > 1
                && summary.getBoundingClientRect().height >= 44
                && summary.innerText.trim() === expected;
        }, lang === 'en' ? 'Show all (6)' : '顯示全部（6）'));
    }
    pass('R1-04 and R1-05 long delivery titles and original expansion labels');
    await resize(1280);
    await navigate('/admin?fixture=missing-only&count=51');
    const only = await inspect();
    assert.equal(only.rows.length,1);
    assert.equal(only.badges[0],'51');
    assert.match(only.text,/51 個收藏沒有副本/);
    assert.doesNotMatch(only.text,/沒有待辦/);
    await capture('wb50-workbench-zh-1280-missing-only');
    pass('B03 only missing copies');
    await navigate('/admin?fixture=counts&count=0');
    const empty = await inspect();
    for (const group of ['text','delivery','maintenance','purchases']) assert.match(empty[group],/沒有待辦/);
    await capture('wb50r1-workbench-zh-1280-empty');
    await navigate('/admin?fixture=failure&count=0');
    const failure = await inspect();
    assert.deepEqual(failure.badges,[null,null]);
    assert.match(failure.text,/無法取得/);
    assert.equal(failure.firstHref,undefined);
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
    console.log(checks+' browser checks passed.');
    }
} finally {
    ws?.close();
    browser?.kill();
    if (server?.listening) {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    }
    for (const fixture of fixtures.values()) fixture.sqlite.close();
}
