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
import { sleeveWorkflowFixture } from './helpers/sleeve-workflow-fixture.ts';
import { handleCollectionCopiesRequest } from '../src/lib/collection-copies-api.ts';
import { writeCopyInventory } from '../src/lib/copy-inventory.ts';
import { writePhysicalComponent } from '../src/lib/physical-component-management.ts';

assert(process.argv[2], 'Supply a disposable directory for the Edge profile');
assert.equal(process.env.D1_A3_EDGE_LOCAL_TEST_MODE, '1');
const output = resolve(process.argv[2]);
await mkdir(output, {recursive: true});
const profileRoot = await realpath(output);
const profile = await mkdtemp(join(profileRoot, 'copyui-edge-'));
const stage = process.argv[3] ?? 'after';
assert(['before','after'].includes(stage), 'Capture stage must be before or after');
const screenshots = resolve('docs/COPYUI-screenshots');
await mkdir(screenshots, {recursive: true});

const f = await sleeveWorkflowFixture();
const auth = await accessFixture();
let browser, ws, server;
const writes = [];
let failure;
let confirmAnswer = false;
const confirmations = [];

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
    f.sqlite.exec(`INSERT INTO v2_collection_items(id,display_name,acquisition_status,counting_mode)
        VALUES (3,'Single copy','owned','required'),(4,'Three copies','owned','required'),
               (5,'Archived collection','owned','required'),(6,'Exempt collection','owned','not_required'),
               (7,'Multiple pages','owned','required');
        INSERT INTO v2_collection_management(collection_item_id,archived_at) VALUES(5,'2026-11-01');
        INSERT INTO v2_owned_copies(id,collection_item_id,copy_label,language_code,edition,seal_status)
        VALUES(31,3,'Table copy','繁體中文','First edition','unsealed'),
              (41,4,'First copy','en','Retail','unsealed'),(42,4,NULL,NULL,NULL,'unsealed'),
              (43,4,'Third copy','ja','Deluxe','unsealed'),(51,5,'Archived copy',NULL,NULL,'unsealed'),
              (61,6,'Accessory',NULL,NULL,'unsealed');
        WITH RECURSIVE ids(id) AS (VALUES(71) UNION ALL SELECT id+1 FROM ids WHERE id<92)
        INSERT INTO v2_owned_copies(id,collection_item_id) SELECT id,7 FROM ids`);
    const fixturePart=await writePhysicalComponent(f.db,f.secret,'fixture','copyui-part-create',
        {action:'create',collectionId:4,name:'Fixture cards',type:'card',unit:'card',expected:10,confirmed:true});
    await writePhysicalComponent(f.db,f.secret,'fixture','copyui-part-count',
        {action:'count',definitionId:fixturePart.id,definitionRevision:1,copyId:41,revision:0,actual:10,countedOn:'2026-11-01'});
    f.sqlite.exec(`INSERT INTO v2_box_completion_current(copy_id,collection_id,status,transition_seq,rule_version,generation,decided_at)
        VALUES(42,4,'incomplete',NULL,'fixture','0',0)`);
    for (let revision=0; revision<22; revision++) {
        const to=revision % 2 ? 'in_collection' : 'loaned';
        await writeCopyInventory(f.db, 4, 'production', 'fixture', crypto.randomUUID(),
            {action:'inventory', copyId:43, expectedRevision:revision, to, occurredOn:'2026-11-01',
                note:'Fixture event '+(revision+1)}, f.secret);
    }
    await writeCopyInventory(f.db, 7, 'production', 'fixture', crypto.randomUUID(),
        {action:'inventory', copyId:91, expectedRevision:0, to:'loaned', occurredOn:'2026-11-01'}, f.secret);
    await writeCopyInventory(f.db, 7, 'production', 'fixture', crypto.randomUUID(),
        {action:'inventory', copyId:92, expectedRevision:0, to:'sold', occurredOn:'2026-11-01'}, f.secret);
    const bindings = {...auth.bindings, DB: f.db, PHYSICAL_COMPONENT_SIGNING_KEY: f.secret,
        NOTBGG_WRITE_LIMITER: {limit: async () => ({success: true})}};
    const jwt = await auth.token();
    const admin = await dashboardPreview(bindings);
    const [themeCss, uiCss] = await Promise.all([
        readFile('src/styles/admin-theme.css','utf8'),
        readFile('src/styles/admin-ui.css','utf8'),
    ]);
    // The preview bundles CSS with asynchronous loads. Preserve the layout's declared
    // theme-before-UI import order so measurements use the same cascade in both runs.
    function withLayoutStyleOrder(html) {
        const themeAt=html.indexOf(themeCss);
        const uiAt=html.indexOf(uiCss);
        assert(themeAt>=0 && uiAt>=0,'Shared admin styles missing from preview');
        if (themeAt<uiAt) return html;
        return html.slice(0,uiAt)+themeCss+html.slice(uiAt+uiCss.length,themeAt)+uiCss+html.slice(themeAt+themeCss.length);
    }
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
            if (url.pathname === '/copies.js') {
                response = new Response(client.text, {headers: {'Content-Type': 'application/javascript'}});
            } else if (url.pathname.startsWith('/api/admin/collection/')) {
                writes.push({method:req.method, body:await request.clone().json(), key:headers.get('idempotency-key')});
                if (failure === 'network') return res.destroy();
                response = failure
                    ? Response.json({success:false,error:{code:'COPY_STATE_CHANGED'}},{status:failure})
                    : await handleCollectionCopiesRequest(request, bindings);
            } else if (url.pathname.startsWith('/admin/collection/')) {
                const page = await admin(request);
                response = new Response(withLayoutStyleOrder(await page.text()).replace('</body>', '<script src="/copies.js"></script></body>'),
                    {status: page.status, headers: page.headers});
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
        if (packet.method === 'Page.javascriptDialogOpening') {
            confirmations.push(packet.params.type);
            void call('Page.handleJavaScriptDialog', {accept: confirmAnswer});
        }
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

    const path = (id, lang='zh-TW') => '/admin/collection/'+id+'/copies?lang='+lang;
    const click = selector => evaluate(selector => document.querySelector(selector).click(), selector);
    const text = selector => evaluate(selector => document.querySelector(selector)?.textContent.trim(), selector);
    const cardFields = id => evaluate(id => [...document.querySelectorAll('#copy-'+id+' .copy-info > div')]
        .map(row => {
            const label = row.querySelector('dt');
            return [label?.textContent.trim(), row.querySelector('dd')?.textContent.trim(),
                Boolean(label?.checkVisibility({visibilityProperty:true,opacityProperty:true}) && label.getBoundingClientRect().height)];
        }),id);
    const cardBadges = id => evaluate(id => [...document.querySelectorAll('#copy-'+id+' .copy-labels li')]
        .map(label => label.textContent.trim()),id);
    const openDialog = id => click('[data-open-copy="'+id+'"]');
    const closeDialog = () => click('dialog[open] [data-close-copy]');
    const fill = values => evaluate(values => {
        const form = document.querySelector('dialog[open] form');
        for (const [name,value] of Object.entries(values)) {
            const field = form.elements.namedItem(name);
            field.value = value;
            field.dispatchEvent(new Event('input',{bubbles:true}));
            field.dispatchEvent(new Event('change',{bubbles:true}));
        }
    }, values);
    const submit = () => click('dialog[open] button[type=submit]');
    const report = async message => until(async () => (await text('dialog[open] [data-dialog-status]'))?.includes(message), message);
    const viewport = width => call('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:false});
    await call('Page.enable');
    await call('Page.bringToFront');
    await call('Runtime.enable');
    await call('Emulation.setScrollbarsHidden',{hidden:true});

    // U01, U05: compare server-rendered cards to the existing progress data.
    await open(path(4));
    assert.equal(await evaluate(() => document.querySelectorAll('article[data-copy-id] :is(input, select, textarea)').length),0);
    assert.equal(await text('#copy-42 h3'),'#42 未命名');
    assert.deepEqual((await cardFields(42)).slice(0,4),[
        ['語言','—',true],['版本','—',true],['取得時品況','未知',true],['副本檢查','未檢查',true],
    ]);
    assert.deepEqual(await cardBadges(41),['在藏','已拆封']);
    assert.match(await text('#copy-41 [data-copy-count]'),/已清點 1／1 種\s+· 整盒判定 · 完成/);
    assert.match(await text('#copy-42 [data-copy-count]'),/整盒判定 · 未完成/);
    assert.match(await text('#copy-43 [data-copy-count]'),/整盒判定 · 尚未判定/);
    await openDialog('copy-43-history');
    const notes = await evaluate(() => [...document.querySelectorAll('dialog[open] li')].map(row => row.lastElementChild.textContent));
    assert.equal(notes.length,20);
    assert.match(notes[0],/Fixture event 22$/);
    assert.match(notes.at(-1),/Fixture event 3$/);
    await closeDialog();
    await open(path(1));
    assert.match(await text('#copy-1 [data-copy-count]'),/已清點 1／2 種/);
    assert.match(await text('[data-progress-copy="1"]'),/已清點 1 項/);
    await open(path(6));
    assert.match(await text('#copy-61 [data-copy-count]'),/免清點/);
    console.log('PASS U01, U05 card fields and count/box variants');

    // U02: keyboard opening, both close mechanisms, focus, discard and beforeunload.
    await open(path(3));
    for (const [id,first] of [['copy-create','label'],['copy-31-edit','label'],['copy-31-inventory','to'],['copy-31-condition','seal']]) {
        if (id==='copy-create') {
            await evaluate(id => document.querySelector('[data-open-copy="'+id+'"]').focus(),id);
            await key('Enter',13);
        } else {
            await openDialog(id);
        }
        await until(() => evaluate((id, first) => document.querySelector('dialog[open]')?.id===id && document.activeElement.name===first,id,first),'first field '+id);
        await key('Escape',27);
        await until(() => evaluate(id => !document.querySelector('dialog[open]') && document.activeElement.dataset.openCopy===id,id),'focus returns after Escape');
        await openDialog(id);
        await closeDialog();
        await until(() => evaluate(id => document.activeElement.dataset.openCopy===id,id),'focus returns after Cancel');
    }
    await openDialog('copy-31-edit');
    await fill({label:'Temporary edit'});
    await closeDialog();
    assert.equal(confirmations.at(-1),'confirm');
    assert.equal(await evaluate(() => document.querySelector('dialog[open] input[name=label]').value),'Temporary edit');
    const navigateAway = call('Page.navigate',{url:origin+path(4)});
    await until(() => confirmations.at(-1)==='beforeunload','beforeunload confirmation');
    await navigateAway;
    confirmAnswer = true;
    await key('Escape',27);
    await until(() => evaluate(() => !document.querySelector('dialog[open]')),'discard edit');
    await openDialog('copy-31-edit');
    assert.equal(await evaluate(() => document.activeElement.value),'Table copy');
    await closeDialog();
    console.log('PASS U02 four dialog focus/close paths and unsaved protection');

    // U03: capture the actual wire requests and verify all fields and a fresh document.
    const saved = async (method, body, id) => {
        await evaluate(() => { window.copyPageMarker = true; });
        await submit();
        await until(() => evaluate(id => {
            const card = document.querySelector('#copy-'+id);
            const message = card?.querySelector('[data-copy-status]');
            const bounds = card?.getBoundingClientRect();
            return window.copyPageMarker === undefined && location.hash==='#copy-'+id &&
                message?.dataset.tone==='success' && bounds.top < innerHeight && bounds.bottom > 0;
        },id),'reload and save feedback for '+id);
        assert.deepEqual({...writes.at(-1),key:undefined},{method,body,key:undefined});
        assert.match(writes.at(-1).key,/^[a-f0-9-]{36}$/);
    };
    await openDialog('copy-create');
    await fill({label:'New copy',edition:'Retail',seal:'unsealed',trade:'new'});
    await saved('POST',{expectedRevision:0,label:'New copy',language:null,edition:'Retail',seal:'unsealed',trade:'new'},93);
    assert.match(await text('[data-copy-totals]'),/在藏 2/);
    const revision = f.sqlite.prepare('SELECT revision FROM v2_collection_management WHERE collection_item_id=3').get().revision;
    await openDialog('copy-93-edit');
    await fill({label:'Edited copy',language:'en',edition:''});
    await saved('PATCH',{expectedRevision:revision,label:'Edited copy',language:'en',edition:null,copyId:93},93);
    await openDialog('copy-93-condition');
    await fill({inspection:'checked',date:'2026-11-12',details:'Fixture condition'});
    await evaluate(() => document.querySelector('dialog[open] [name=tags][value=missing_parts]').click());
    await saved('PATCH',{action:'condition',revision:0,tags:['missing_parts'],seal:'unsealed',inspection:'checked',
        trade:'new',date:'2026-11-12',details:'Fixture condition',copyId:93},93);
    assert.deepEqual((await cardFields(93)).slice(2,4),[
        ['取得時品況','全新',true],['副本檢查','已檢查確認',true],
    ]);
    await openDialog('copy-93-inventory');
    await fill({to:'loaned',counterparty:'Fixture borrower',note:'Fixture note',occurredOn:'2026-11-12'});
    await saved('PATCH',{expectedRevision:0,action:'inventory',to:'loaned',occurredOn:'2026-11-12',
        counterparty:'Fixture borrower',note:'Fixture note',copyId:93},93);
    assert.match(await text('[data-copy-totals]'),/在藏 1 · 借出 1/);
    assert.match(await text('[data-collection-progress]'),/借出/);
    assert.equal(await text('#copy-93 [data-copy-count]'),undefined);
    await openDialog('copy-93-history');
    assert.match(await text('dialog[open]'),/Fixture borrower.*Fixture note/s);
    assert.equal(await evaluate(() => document.querySelectorAll('dialog[open] form').length),0);
    await closeDialog();
    console.log('PASS U03 four wire contracts, reloaded cards and updated progress');

    // U04: errors stay in the dialog. The guard must prevent any network request.
    await open(path(1));
    await openDialog('copy-1-condition');
    await fill({seal:'sealed'});
    const before = writes.length;
    await submit();
    await report('這份副本已有清點或卡套紀錄');
    assert.equal(writes.length,before);
    await closeDialog();
    await open(path(3,'en'));
    await openDialog('copy-31-condition');
    await fill({details:'Error and retry'});
    for (const [status, message] of [[409,'may have changed'],[400,'Check your input'],['network','Could not confirm']]) {
        failure=status;
        await submit();
        await report(message);
    }
    failure=undefined;
    assert.equal(new Set(writes.slice(-3).map(write => write.key)).size,1);
    await closeDialog();
    console.log('PASS U04 local block, 409/400/network feedback and idempotent retry');

    // U06, U07: cross-page totals and archived actions.
    await open(path(7));
    assert.equal(await evaluate(() => document.querySelectorAll('[data-copy-id]').length),20);
    assert.equal(await text('[data-copy-totals]'),'在藏 20 · 借出 1 · 其他 1');
    await open(path(7)+'&after=90');
    assert.equal(await evaluate(() => document.querySelectorAll('[data-copy-id]').length),2);
    assert.equal(await text('[data-copy-totals]'),'在藏 20 · 借出 1 · 其他 1');
    await open(path(5));
    assert.deepEqual(await evaluate(() => [...document.querySelectorAll('[data-open-copy]')].map(el => el.dataset.openCopy)),['copy-51-history']);
    await openDialog('copy-51-history');
    assert.match(await text('dialog[open]'),/尚無狀態紀錄/);
    await closeDialog();
    console.log('PASS U06, U07 pagination and archive');
    // U08 is verified by separate existing browser entry points.

    for (const width of [1280,768,375]) for (const lang of ['zh-TW','en']) {
        await viewport(width);
        await open(path(7,lang)+'&after=90');
        assert.deepEqual(await cardBadges(91),lang==='en'
            ? ['Loaned','Seal status unknown'] : ['借出','封裝狀態未知']);
        await open(path(4,lang));
        const fields=await cardFields(41);
        assert.deepEqual(fields.slice(0,4),lang==='en' ? [
            ['Language','en',true],['Edition','Retail',true],['Condition at acquisition','Unknown',true],['Copy inspection','Unchecked',true],
        ] : [
            ['語言','en',true],['版本','Retail',true],['取得時品況','未知',true],['副本檢查','未檢查',true],
        ]);
        assert.equal(fields[4][0],lang==='en' ? 'Inventory summary' : '清點摘要');
        assert.equal(fields[4][2],true);
        assert.deepEqual(await cardBadges(41),lang==='en' ? ['In collection','Unsealed'] : ['在藏','已拆封']);
        const layout = () => evaluate(() => ({
            fits:document.documentElement.scrollWidth <= innerWidth &&
                (!document.querySelector('dialog[open]') || document.querySelector('dialog[open]').scrollWidth <= document.querySelector('dialog[open]').clientWidth),
            columns:getComputedStyle(document.querySelector('.copy-info')).gridTemplateColumns.split(' ').length,
            heights:[...document.querySelectorAll('[data-open-copy], [data-copy-count] a, dialog[open] :is(input:not([type=hidden]),select,textarea,button)')]
                .filter(el => el.getClientRects().length).map(el => el.getBoundingClientRect().height),
        }));
        const check = async () => {
            const result=await layout();
            assert(result.fits, JSON.stringify({width, lang, result}));
            assert.equal(result.columns,stage==='before' && width===375 ? 1 : 2);
            assert(result.heights.every(height => height>=44),JSON.stringify(result));
        };
        await check();
        for (const id of ['copy-create','copy-41-edit','copy-41-inventory','copy-41-condition','copy-43-history']) {
            await openDialog(id);
            await check();
            await closeDialog();
        }
    }
    // These fixture variations are shared by the before and after runs.
    const longLabel='長版測試副本'.repeat(7)+'ExtraLongCopyLabel';
    const longLanguage='繁體中文與多語言 '.repeat(3).trim();
    const longEdition='多語言特別收藏版本 '.repeat(5).trim();
    f.sqlite.prepare(`UPDATE v2_owned_copies SET copy_label=?,language_code=?,edition=?,
        inspection_status='needs_review' WHERE id=42`).run(longLabel,longLanguage,longEdition);
    f.sqlite.exec(`UPDATE v2_owned_copies SET inspection_status='checked' WHERE id=41;
        INSERT INTO v2_owned_copies(id,collection_item_id,copy_label) VALUES(44,4,'Loan fixture')`);
    await writeCopyInventory(f.db,4,'production','fixture',crypto.randomUUID(),
        {action:'inventory',copyId:44,expectedRevision:0,to:'loaned',occurredOn:'2026-11-01'},f.secret);

    const scenarios = [
        {name:'single',collection:2,ids:[3]},
        {name:'multiple',collection:4,ids:[41,42,43,44]},
        {name:'exempt',collection:6,ids:[61]},
        {name:'archived',collection:5,ids:[51]},
    ];
    const measurements = [];
    for (const width of [320,375,390,430,1280]) for (const lang of ['zh-TW','en']) {
        await viewport(width);
        for (const scenario of scenarios) {
            await open(path(scenario.collection,lang));
            await evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
            const result = await evaluate(() => {
                const box = el => el.getBoundingClientRect();
                const cards = [...document.querySelectorAll('.copy-card')];
                const visible = el => el.checkVisibility({visibilityProperty:true,opacityProperty:true}) &&
                    box(el).width>0 && box(el).height>0 && el.textContent.trim().length>0;
                const data = cards.map(card => {
                    const bounds = box(card);
                    const actions = [...card.querySelectorAll('.copy-actions button')].map(button => {
                        const {left,top,width,height}=box(button);
                        return {left,top,width,height,variant:button.dataset.variant,action:button.dataset.openCopy.split('-').at(-1)};
                    });
                    return {
                        id:Number(card.dataset.copyId), height:bounds.height,
                        padding:parseFloat(getComputedStyle(card).paddingTop),
                        titleLeft:box(card.querySelector('h3')).left-bounds.left,
                        badgesRight:bounds.right-box(card.querySelector('.copy-labels')).right,
                        titleSharesRow:box(card.querySelector('h3')).bottom>box(card.querySelector('.copy-labels')).top,
                        rowGap:parseFloat(getComputedStyle(card.querySelector('.copy-info')).rowGap),
                        fields:[...card.querySelectorAll('.copy-info > div')].map(row => {
                            const label=row.querySelector('dt');
                            const value=row.querySelector('dd');
                            const range=document.createRange();
                            range.selectNodeContents(value);
                            return {
                                label:label.textContent.trim(), value:value.textContent.trim(),
                                visible:visible(label) && visible(value),
                                sideBySide:box(label).right<=box(value).left,
                                inside:[...range.getClientRects()].every(rect => rect.left>=bounds.left-1 && rect.right<=bounds.right+1),
                            };
                        }),
                        actions,
                        links:[...card.querySelectorAll('.copy-count a')].map(link => box(link).height),
                    };
                });
                const first=box(cards[0]),last=box(cards.at(-1));
                return {cards:data, fits:document.documentElement.scrollWidth<=innerWidth,
                    clip:{x:0,y:Math.max(0,Math.floor(first.top+scrollY)-4),width:innerWidth,
                        height:Math.ceil(last.bottom-first.top)+8,scale:1}};
            });
            assert.deepEqual(result.cards.map(card => card.id),scenario.ids);
            if (stage === 'after' && width <= 540) {
                assert(result.fits,JSON.stringify({width,lang,scenario:scenario.name}));
                for (const card of result.cards) {
                    assert(card.padding>=12 && card.padding<=16,JSON.stringify({width,lang,card}));
                    assert(Math.abs(card.titleLeft-card.padding)<=1 && Math.abs(card.badgesRight-card.padding)<=1,
                        JSON.stringify({width,lang,card}));
                    if (width===430 && card.id===41) assert(card.titleSharesRow,JSON.stringify({width,lang,card}));
                    assert(card.rowGap>=4 && card.rowGap<=8,JSON.stringify({width,lang,card}));
                    assert(card.fields.every(field => field.visible && field.sideBySide && field.inside),JSON.stringify({width,lang,card}));
                    assert([...card.actions.map(action => action.height),...card.links].every(height => height>=44),JSON.stringify({width,lang,card}));
                    const [first,second,third,fourth] = card.actions;
                    if (card.id === 51) {
                        assert.deepEqual(card.actions.map(action => action.action),['history']);
                    } else {
                        assert.deepEqual(card.actions.map(action => action.action),['inventory','edit','condition','history']);
                        assert.equal(first.variant,'primary');
                        assert(first.top===second.top && third.top===fourth.top && third.top>first.top,JSON.stringify({width,lang,card}));
                        assert(first.left===third.left && second.left===fourth.left && second.left>first.left,JSON.stringify({width,lang,card}));
                        assert(card.actions.every(action => Math.abs(action.width-first.width)<=1),JSON.stringify({width,lang,card}));
                    }
                }
            }
            if (scenario.name==='multiple') {
                assert.deepEqual(result.cards[1].fields.slice(0,2).map(field => field.value),[longLanguage,longEdition]);
                assert.equal(await text('#copy-42 h3'),'#42 '+longLabel);
                assert.deepEqual(result.cards.slice(0,3).map(card => card.fields[3].value),
                    lang==='en' ? ['Checked','Needs review','Unchecked'] : ['已檢查確認','待複查','未檢查']);
                assert.equal(result.cards[3].fields.length,4);
            }
            const {data} = await call('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,clip:result.clip});
            const png = Buffer.from(data,'base64');
            assert.equal(png.readUInt32BE(16),width);
            const filename = scenario.name+'-'+lang+'-'+width+'.png';
            await writeFile(join(screenshots,'mobile-'+stage+'-'+filename),png);
            if (stage==='after' && width===1280) {
                const before=await readFile(join(screenshots,'mobile-before-'+filename));
                if (!png.equals(before)) {
                    // The sticky sidebar can be repainted at a different scroll position during capture.
                    const sameContent=await evaluate(async (before,after) => {
                        const decode = base64 => createImageBitmap(new Blob(
                            [Uint8Array.from(atob(base64), char => char.charCodeAt(0))],{type:'image/png'}));
                        const [baseline,candidate]=await Promise.all([decode(before),decode(after)]);
                        if (baseline.width!==candidate.width || baseline.height!==candidate.height) return false;
                        const left=Math.ceil(document.querySelector('.shell-sidebar').getBoundingClientRect().right);
                        const canvas=document.createElement('canvas');
                        canvas.width=baseline.width-left;
                        canvas.height=baseline.height;
                        const ctx=canvas.getContext('2d',{willReadFrequently:true});
                        const content = image => {
                            ctx.drawImage(image,-left,0);
                            return ctx.getImageData(0,0,canvas.width,canvas.height).data;
                        };
                        const expected=content(baseline), actual=content(candidate);
                        return expected.every((byte,index) => byte===actual[index]);
                    },before.toString('base64'),data);
                    assert(sameContent,'Desktop content pixels changed: '+filename);
                }
            }
            measurements.push({width,lang,scenario:scenario.name,cards:result.cards.map(({id,height}) => ({id,height}))});
        }
    }
    await writeFile(join(output,'mobile-'+stage+'-heights.json'),JSON.stringify(measurements,null,2)+'\n');
    assert.deepEqual(jsErrors,[]);
    console.log('PASS '+stage+' measurements: '+measurements.length+' captures and '+measurements.reduce((sum,row)=>sum+row.cards.length,0)+' card heights');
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
    assert(!isAbsolute(child) && /^copyui-edge-[^\\/]+$/.test(child));
    try {
        await rm(checkedProfile, {recursive: true, force: true, maxRetries: 6, retryDelay: 200});
    } catch (error) {
        if (error.code !== 'EBUSY' && error.code !== 'EPERM') throw error;
        console.warn('Edge still holds the disposable profile:', error.code);
    }
}
