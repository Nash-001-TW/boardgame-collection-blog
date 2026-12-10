// Real Edge + compiled Astro pages + actual JWT boundary + disposable SQLite only.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,mkdtemp,mkdir,readdir,writeFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {build} from 'esbuild';
import {sleeveWorkflowFixture} from './helpers/sleeve-workflow-fixture.ts';
import {accessFixture} from './helpers/notbgg-access-fixture.ts';
import {dashboardPreview} from './helpers/admin-dashboard-preview.ts';
import {handlePurchaseAdminRequest} from '../src/lib/purchase-admin-api.ts';
import {handleCollectionAdminRequest} from '../src/lib/collection-admin-api.ts';
import {handleCollectionCopiesRequest} from '../src/lib/collection-copies-api.ts';
import {handlePublicGameCollection} from '../src/lib/public-game-collection.ts';
import {createLocalGamesPreview} from '../scripts/lib/local-games-preview.ts';
import {getGames} from '../src/lib/games.ts';

const out=process.argv[2];if(!out)throw new Error('An artifact directory is required');await mkdir(out,{recursive:true});
assert.deepEqual(await readdir(out),[],'Edge output directory must start empty');
const f=await sleeveWorkflowFixture(),auth=await accessFixture();let server,browser,ws;
let failSearch=false;
let fourLinePayload;
async function until(check,label){const end=Date.now()+15000;while(Date.now()<end){try{const value=await check();if(value)return value;}catch{}await new Promise(r=>setTimeout(r,70));}throw new Error('Timeout: '+label);}
try{
 f.sqlite.exec("INSERT INTO v2_owned_copies(id,collection_item_id) VALUES(4,1)");
 f.sqlite.exec("INSERT INTO v2_collection_items(id,display_name) VALUES(3,'Archived collection'); INSERT INTO v2_collection_management(collection_item_id,archived_at) VALUES(3,'2026-11-26')");
 const bindings={...auth.bindings,DB:f.db,PHYSICAL_COMPONENT_SIGNING_KEY:f.secret,NOTBGG_WRITE_LIMITER:{limit:async()=>({success:true})}};
 const preview=await dashboardPreview(bindings),publicPreview=await createLocalGamesPreview();
 const bundles={};for(const [name,entry]of Object.entries({'purchase':'src/lib/purchase-admin-controller.ts','copies':'src/lib/collection-copies-controller.ts'}))bundles[name]=(await build({entryPoints:[entry],bundle:true,write:false,platform:'browser',format:'iife'})).outputFiles[0].text;
 bundles.shell=(await build({stdin:{contents:"import {connectAdminShell} from './src/lib/admin-shell-controller';connectAdminShell();",resolveDir:process.cwd()},bundle:true,write:false,platform:'browser',format:'iife'})).outputFiles[0].text;
 bundles.collection=(await build({stdin:{contents:"import {initializeCollectionAdmin} from './src/lib/collection-admin-controller';document.querySelectorAll('[data-collection-admin]').forEach(initializeCollectionAdmin);",resolveDir:process.cwd()},bundle:true,write:false,platform:'browser',format:'iife'})).outputFiles[0].text;
 const jwt=await auth.token();
 server=createServer(async(req,res)=>{try{
  const url=new URL(req.url,'http://'+req.headers.host),chunks=[];for await(const c of req)chunks.push(c);
  const request=new Request(url,{method:req.method,headers:req.headers,body:['POST','PATCH'].includes(req.method)?Buffer.concat(chunks):undefined});let response;
  if(url.pathname==='/api/admin/purchases'){
   if(req.method==='POST'){
    const body=await request.clone().json();
    if(body.reference==='PICKER_FOUR_LINES')fourLinePayload=body;
   }
   response=await handlePurchaseAdminRequest(request,bindings);
  }
  else if(url.pathname==='/api/admin/collection')response=failSearch?new Response('{}',{status:503}):await handleCollectionAdminRequest(request,bindings);
  else if(url.pathname.startsWith('/api/admin/collection/'))response=url.pathname.endsWith('/copies')?await handleCollectionCopiesRequest(request,bindings):await handleCollectionAdminRequest(request,bindings);
  else if(url.pathname.startsWith('/api/public/collection/'))response=await handlePublicGameCollection(request,bindings,decodeURIComponent(url.pathname.split('/').at(-1)));
  else if(['/purchase.js','/copies.js','/shell.js','/collection.js'].includes(url.pathname))response=new Response(bundles[url.pathname.slice(1,-3)],{headers:{'Content-Type':'text/javascript'}});
  else if(url.pathname==='/preview-games.js')response=new Response(publicPreview.javascript,{headers:{'Content-Type':'text/javascript'}});
  else if(url.pathname.startsWith('/admin')){
   const rendered=await preview(request),html=await rendered.text();
   const script=url.pathname.startsWith('/admin/purchases')?'purchase':url.pathname.endsWith('/copies')?'copies':'collection';
   response=new Response(html.replace('</body>',`<script src="/shell.js"></script><script src="/${script}.js"></script></body>`),{status:rendered.status,headers:rendered.headers});
  }else {const html=await publicPreview.html(url);response=new Response(html??'Not found',{status:html?200:404,headers:{'Content-Type':'text/html; charset=utf-8'}});}
  const body=await response.text();assert.ok(!body.includes(f.secret),'signing key absent');
  const headers=new Headers(response.headers);headers.delete('Content-Length');
  res.writeHead(response.status,Object.fromEntries(headers));res.end(body);
 }catch(error){console.error(error);res.writeHead(500);res.end('Fixture error');}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port;
 browser=spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',['--headless=new','--disable-gpu','--disable-crashpad','--no-first-run','--disable-extensions','--disable-background-networking','--disable-component-update','--disable-sync','--proxy-server=http://127.0.0.1:9',...(process.env.D1_A3_EDGE_LOCAL_TEST_MODE==='1'?['--no-sandbox']:[]),'--remote-debugging-port=0','--user-data-dir='+await mkdtemp(out+'/edge-'),'about:blank'],{windowsHide:true,stdio:'ignore'});
 // The last argument before about:blank is the isolated profile.
 const profile=browser.spawnargs.find(a=>a.startsWith('--user-data-dir=')).slice('--user-data-dir='.length);
 const port=await until(async()=>Number((await readFile(profile+'/DevToolsActivePort','utf8')).split('\n')[0]),'Edge debugging');
 const tabs=await(await fetch('http://127.0.0.1:'+port+'/json/list')).json();ws=new WebSocket(tabs.find(t=>t.type==='page').webSocketDebuggerUrl);await new Promise(r=>ws.addEventListener('open',r,{once:true}));
 let serial=0;const pending=new Map(),jsErrors=[];
 ws.addEventListener('message',({data})=>{const reply=JSON.parse(data);if(reply.method==='Runtime.exceptionThrown')jsErrors.push(reply.params.exceptionDetails.text);if(reply.method==='Page.javascriptDialogOpening')void send('Page.handleJavaScriptDialog',{accept:true});pending.get(reply.id)?.(reply);});
 function send(method,params={}){const id=++serial;return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{pending.delete(id);reject(new Error(method+' timed out'));},12000);pending.set(id,reply=>{pending.delete(id);clearTimeout(timer);reply.error?reject(new Error(reply.error.message)):resolve(reply.result);});ws.send(JSON.stringify({id,method,params}));});}
 async function evaluate(fn,...args){const r=await send('Runtime.evaluate',{expression:'('+fn.toString()+')(...'+JSON.stringify(args)+')',returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text);return r.result.value;}
 const text=(selector,expected)=>until(()=>evaluate((selector,expected)=>[...document.querySelectorAll(selector)].some(el=>el.textContent.includes(expected)),selector,expected),expected);
 const width=n=>send('Emulation.setDeviceMetricsOverride',{width:n,height:1000,mobile:false,deviceScaleFactor:1});
 async function goto(path){await send('Page.navigate',{url:origin+path});await text(path.includes('/copies')?'h2':'h1',path.includes('/purchases')?(path.includes('lang=en')?'Purchases':'採購'):path.includes('/copies')?(path.includes('lang=en')?'Collection copies':'收藏副本'):'');}
 async function fill(selector,values){await evaluate((selector,values)=>{const form=document.querySelector(selector);form.closest('details')?.setAttribute('open','');for(const [name,value]of Object.entries(values)){const input=form.querySelector('[name='+name+']');if(input.type==='checkbox')input.checked=value;else input.value=String(value);input.dispatchEvent(new Event('change',{bubbles:true}));}},selector,values);}
 async function submit(selector){const box=await evaluate(selector=>{const button=document.querySelector(selector+' button:not([type=button])');button.scrollIntoView({block:'center'});const r=button.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};},selector);await send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...box});await send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...box});}
 const line=n=>'[data-purchase-line]:nth-child('+n+')';
 const value=selector=>evaluate(selector=>document.querySelector(selector).value,selector);
 const click=selector=>evaluate(selector=>document.querySelector(selector).click(),selector);
 const key=async key=>{for(const type of ['keyDown','keyUp'])await send('Input.dispatchKeyEvent',{type,key,windowsVirtualKeyCode:{Tab:9,ArrowDown:40,ArrowUp:38,Enter:13,Escape:27}[key]});};
 const search=(n,value)=>evaluate((selector,value)=>{
  const input=document.querySelector(selector+' [data-picker-query]');
  input.focus();input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}));
 },line(n),value);
 const option=(n,id)=>line(n)+' [role=option][id$="-'+id+'"]';
 const waitVisible=selector=>until(()=>evaluate(selector=>!!document.querySelector(selector)?.getClientRects().length,selector),selector);
 async function choose(n,id){
  await search(n,String(id));await waitVisible(option(n,id));await click(option(n,id));
 }
 async function capture(name,selector){
  await evaluate(selector=>document.querySelector(selector).scrollIntoView({block:'center'}),selector);
  const shot=await send('Page.captureScreenshot',{format:'png'});
  await writeFile(out+'/'+name+'.png',Buffer.from(shot.data,'base64'));
 }
 await send('Page.enable');await send('Runtime.enable');await send('Network.enable');
 await send('Network.setExtraHTTPHeaders',{headers:{'Cf-Access-Jwt-Assertion':jwt}});await width(1440);
 // PURCHASE-UI fixture uses the same query and rows at every viewport.
 f.sqlite.exec(`
  INSERT INTO v2_purchase_orders(id,currency_code,item_subtotal_minor,refunded_minor,status,merchant_name,ordered_at) VALUES
   (101,'TWD',12500,500,'paid','Local game shop','2026-12-01'),
   (102,'USD',2500,0,'completed','Game publisher','2026-12-01'),
   (103,'TWD',3000,0,'open','Local game shop','2026-12-02'),
   (104,'USD',1100,0,'cancelled','Game publisher','2026-12-02');
  -- Model a historical allocation with a missing collection and a legacy negative reconciliation.
  PRAGMA ignore_check_constraints=ON;
  INSERT INTO v2_purchase_orders(id,currency_code,item_subtotal_minor,refunded_minor,status,merchant_name,ordered_at)
   VALUES (105,'TWD',0,250,'paid','Local game shop','2026-12-02');
  PRAGMA ignore_check_constraints=OFF;
  PRAGMA foreign_keys=OFF;
  INSERT INTO v2_purchase_allocations(purchase_order_id,collection_item_id,owned_copy_id,allocated_minor,allocation_method) VALUES
   (101,1,NULL,7500,'manual'),(101,2,NULL,0,'manual'),(102,NULL,1,2500,'direct'),(101,999,NULL,0,'manual');
  PRAGMA foreign_keys=ON;
  INSERT INTO v2_purchase_order_lines(purchase_order_id,line_number,description,collection_item_id,unit_price_minor) VALUES
   (101,1,'Fixture box',1,10000),(101,2,'Fixture extra',2,2500);
 `);
 const listHeights={};
 for(const [lang,n] of [['zh-TW',1280],['zh-TW',768],['zh-TW',375],['en',1280]]){
  await width(n);await goto('/admin/purchases?year=2026&lang='+lang);
  await waitVisible('main form[method=get]');
  const state=await evaluate(()=>({
   height:document.documentElement.scrollHeight,
   fits:document.documentElement.scrollWidth<=document.documentElement.clientWidth,
   table:!!document.querySelector('.purchase-orders-table')?.getClientRects().length,
   cards:!!document.querySelector('.purchase-order-cards')?.getClientRects().length,
   summaries:[...document.querySelectorAll('.purchase-currency')].map(row=>[
    row.querySelector('h3').textContent,[...row.querySelectorAll('dd')].map(cell=>cell.textContent)
   ]),
   tags:[...document.querySelectorAll('.purchase-incomplete')].filter(tag=>tag.getClientRects().length).length
  }));
  listHeights[lang+'-'+n]=state.height;
  assert.ok(state.fits);
  assert.equal(state.table,n>=768);assert.equal(state.cards,n<768);
  assert.deepEqual(state.summaries,[['TWD',['11,750','7,500','4,500','0','62.5%','2']],['USD',['2,500','2,500','0','0','100%','1']]]);
  assert.ok(await evaluate((sel,zh)=>[...document.querySelectorAll(sel)].some(el=>el.getClientRects().length&&el.textContent.includes(zh?'Synthetic collection 等 2 項':'Synthetic collection + 1 more')),n<768?'.purchase-order-card .purchase-product':'.purchase-orders-table .purchase-product',lang==='zh-TW'));
  assert.ok(await evaluate(()=>['status','q'].every(name=>document.querySelector('form[method=get] [name='+name+']'))));
  assert.equal(state.tags,3);
  assert.ok(await evaluate(selector=>[...document.querySelectorAll(selector)].some(row=>
   row.innerText.includes('#105')&&row.innerText.match(/-250/g)?.length===1&&row.querySelector('.purchase-incomplete')
  ),n<768?'.purchase-order-card':'.purchase-orders-table tbody tr'));
  assert.equal(await evaluate(()=>document.querySelector('.purchase-allocations').open),false);
  const shot=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,clip:{x:0,y:0,width:n,height:await evaluate(()=>document.documentElement.scrollHeight),scale:1}});
  await writeFile(out+'/purchase-ui-'+lang+'-'+n+'.png',Buffer.from(shot.data,'base64'));
 }
 await width(1280);await goto('/admin/purchases?year=2026&lang=zh-TW');
 await evaluate(()=>document.querySelector('.purchase-allocations summary').focus());
 for(const type of ['keyDown','keyUp'])await send('Input.dispatchKeyEvent',{
  type,key:' ',code:'Space',windowsVirtualKeyCode:32,...(type==='keyDown'?{text:' '}:{}),
 });
 await until(()=>evaluate(()=>document.querySelector('.purchase-allocations').open),'keyboard opens collection allocations');
 assert.deepEqual(await evaluate(()=>[...document.querySelectorAll('.purchase-allocations tbody tr')].map(row=>[...row.cells].map(cell=>cell.textContent.replace(/\s+/g,'')))),[
  ['Synthetic collection #1','未知類型','TWD','7,500','1','2026-12-01','Local game shop'],['Synthetic collection #1','未知類型','USD','2,500','1','2026-12-01','Game publisher'],
  ['Other collection #2','未知類型','TWD','0零元分攤','1','2026-12-01','Local game shop'],['（收藏不存在） #999','—','TWD','0零元分攤','1','2026-12-01','Local game shop']
 ].map(row=>row.map(cell=>cell.replace(/\s+/g,''))));
 assert.equal(await evaluate(()=>document.querySelector('.purchase-allocations .purchase-muted').textContent),'0');
 const contrast=await evaluate(()=>{
  function luminance(color){
   return color.match(/\d+/g).slice(0,3).map(Number).map(channel=>{
    const value=channel/255;
    return value<=.04045?value/12.92:((value+.055)/1.055)**2.4;
   }).reduce((sum,value,index)=>sum+value*[.2126,.7152,.0722][index],0);
  }
  return ['.purchase-excluded','.purchase-muted','.purchase-orders-table .purchase-incomplete'].map(selector=>{
   const element=document.querySelector(selector);
   const foreground=luminance(getComputedStyle(element).color);
   const background=luminance(getComputedStyle(element.matches('.purchase-incomplete')?element:element.closest('.purchase-list-box')).backgroundColor);
   return (Math.max(foreground,background)+.05)/(Math.min(foreground,background)+.05);
  });
 });
 assert.ok(contrast.every(ratio=>ratio>=4.5));
 await evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
 assert.ok(await evaluate(()=>document.querySelector('.purchase-allocations tbody').getBoundingClientRect().height>0));
 const expanded=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,clip:{x:0,y:0,width:1280,height:await evaluate(()=>document.documentElement.scrollHeight),scale:1}});
 await writeFile(out+'/purchase-ui-zh-TW-1280-expanded.png',Buffer.from(expanded.data,'base64'));
 assert.equal(await evaluate(()=>document.querySelector('.purchase-allocations tbody a').getAttribute('href')),'/admin/collection/1?lang=zh-TW');
 await width(375);
 assert.ok(await evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth));
 await goto('/admin/purchases?year=2026&collection=2&lang=zh-TW');
 assert.deepEqual(await evaluate(()=>[...document.querySelectorAll('.purchase-currency dd')].map(cell=>cell.textContent)),['12,000','0','4,500','0','62.5%','1']);
 await click('.purchase-list details:last-of-type summary');
 assert.ok(await evaluate(()=>document.querySelector('.purchase-list details[open]').innerText.includes('整筆訂單金額')));
 assert.equal(await evaluate(()=>document.querySelector('main nav a').getAttribute('href')),'/admin/purchases/entry?lang=zh-TW');
 await click('.purchase-order-card h3 a');
 await text('.purchase-panel h2','#101');
 // PUI-Q440/Q449: the order view shows only the order, with a read-only summary card above the form.
 for(const [lang,n] of [['zh-TW',1280],['zh-TW',375],['en',1280]]){
  await width(n);await goto('/admin/purchases?id=101&lang='+lang);await waitVisible('[data-purchase-summary]');
  const detail=await evaluate(()=>({
   fits:document.documentElement.scrollWidth<=document.documentElement.clientWidth,
   old:['.purchase-list','form[method=get]','a[href*="showCancelled"]'].some(sel=>document.querySelector(sel)),
   oldText:/已付款訂單的收藏分攤|Collection allocations from paid orders|已記錄訂單金額|Recorded order amounts/.test(document.querySelector('main').innerText),
   money:[...document.querySelectorAll('[data-purchase-summary] .purchase-money dd')].map(dd=>dd.textContent),
   lines:[...document.querySelectorAll('.purchase-summary-lines li')].map(li=>li.innerText.replace(/\s+/g,' ').trim()),
   form:!!document.querySelector('[data-purchase-form]'),
  }));
  assert.ok(detail.fits,lang+n);assert.equal(detail.old,false);assert.equal(detail.oldText,false);assert.equal(detail.form,false);
  assert.deepEqual(detail.money,['12,500','0','0','0','−0','−500','12,000','7,500','4,500','62.5%']);
  assert.equal(detail.lines.length,2);assert.ok(detail.lines[0].includes('Synthetic collection #1'),detail.lines[0]);
  const shot=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,clip:{x:0,y:0,width:n,height:await evaluate(()=>document.querySelector('[data-purchase-summary]').getBoundingClientRect().bottom+window.scrollY+16),scale:1}});
  await writeFile(out+'/purchase-detail-'+lang+'-'+n+'.png',Buffer.from(shot.data,'base64'));
 }
 const cardIds=()=>evaluate(()=>[...document.querySelectorAll('.purchase-order-card h3')].map(h=>h.textContent.split(' ')[0]));
 await goto('/admin/purchases?year=2026&incomplete=1&lang=zh-TW');
 assert.deepEqual(await cardIds(),['#105','#103','#101']);
 await goto('/admin/purchases?year=2026&status=paid&lang=zh-TW');
 assert.deepEqual(await cardIds(),['#105','#101']);
 await goto('/admin/purchases?year=2026&q=extra&lang=zh-TW');
 assert.deepEqual(await cardIds(),['#101']);
 // PUI-Q454: shipping kept on the order is an order fee, not an incomplete allocation.
 f.sqlite.exec(`INSERT INTO v2_purchase_orders(id,currency_code,item_subtotal_minor,shipping_minor,status,merchant_name,ordered_at) VALUES(106,'TWD',2177,60,'completed','Card house','2026-12-03');
  INSERT INTO v2_purchase_order_lines(id,purchase_order_id,line_number,description,collection_item_id,unit_price_minor) VALUES(1060,106,1,'Fee fixture',1,2177);
  INSERT INTO v2_purchase_allocations(purchase_order_id,purchase_order_line_id,collection_item_id,allocated_minor,allocation_method) VALUES(106,1060,1,2177,'manual');`);
 for(const [lang,n] of [['zh-TW',1280],['zh-TW',375],['en',1280]]){
  await width(n);await goto('/admin/purchases?id=106&lang='+lang);await waitVisible('[data-purchase-summary]');
  const fee=await evaluate(()=>({
   money:[...document.querySelectorAll('[data-purchase-summary] .purchase-money')].map(dl=>[...dl.querySelectorAll('dt')].map(dt=>dt.textContent+'='+dt.nextElementSibling.textContent)),
   state:document.querySelector('[data-purchase-summary] .purchase-state').textContent,
   incomplete:!!document.querySelector('[data-purchase-summary] .purchase-incomplete'),
   fits:document.documentElement.scrollWidth<=document.documentElement.clientWidth,
  }));
  assert.ok(fee.fits,lang+n);assert.equal(fee.incomplete,false);
  assert.ok(fee.state.endsWith(lang==='en'?'Allocation complete':'分攤完成'),fee.state);
  assert.deepEqual(fee.money[1],lang==='en'
   ?['Allocated=2,177','Unallocated items=0','Order fees (not allocated)=60','Allocation progress=100%']
   :['已分攤=2,177','商品未分攤=0','訂單費用（不分攤）=60','分攤完成度=100%']);
  const shot=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,clip:{x:0,y:0,width:n,height:await evaluate(()=>document.querySelector('[data-purchase-summary]').getBoundingClientRect().bottom+window.scrollY+16),scale:1}});
  await writeFile(out+'/purchase-fee-'+lang+'-'+n+'.png',Buffer.from(shot.data,'base64'));
 }
 await goto('/admin/purchases?year=2026&incomplete=1&lang=zh-TW');
 assert.deepEqual(await cardIds(),['#105','#103','#101']);
 f.sqlite.exec('DELETE FROM v2_purchase_allocations WHERE purchase_order_id=106; DELETE FROM v2_purchase_order_lines WHERE purchase_order_id=106; DELETE FROM v2_purchase_orders WHERE id=106;');
 await width(375);await goto('/admin/purchases?year=2026&lang=zh-TW');await evaluate(()=>{document.querySelector('.purchase-allocations').open=true;document.querySelectorAll('img.purchase-cover').forEach(image=>{image.loading='eager';});});
 // External covers are blocked in this browser: a failed cover must become the placeholder box, not a broken image.
 await until(()=>evaluate(()=>!document.querySelector('img.purchase-cover')&&document.querySelectorAll('span.purchase-cover').length===4),'failed covers replaced');
 assert.ok(await evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth));
 {const shot=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,clip:{x:0,y:0,width:375,height:await evaluate(()=>document.documentElement.scrollHeight),scale:1}});
 await writeFile(out+'/purchase-ui-zh-TW-375-expanded.png',Buffer.from(shot.data,'base64'));}
 await writeFile(out+'/purchase-ui-heights.json',JSON.stringify(listHeights,null,2));
 console.log('PASS purchase list summary, responsive layout and keyboard allocation disclosure',listHeights,contrast.map(ratio=>ratio.toFixed(2)));
 f.sqlite.exec('DELETE FROM v2_purchase_allocations WHERE purchase_order_id BETWEEN 101 AND 105; DELETE FROM v2_purchase_order_lines WHERE purchase_order_id BETWEEN 101 AND 105; DELETE FROM v2_purchase_orders WHERE id BETWEEN 101 AND 105;');
 for(const [lang,n] of [['zh-TW',1280],['zh-TW',375],['en',1280]]){
  await width(n);await goto('/admin/collection/1?lang='+lang);
  await waitVisible('[data-register-purchase]');
  assert.equal(await evaluate(()=>document.querySelector('[data-register-purchase]').getAttribute('href')), '/admin/purchases?new=1&collection=1'+(lang==='en'?'&lang=en':''));
  assert.equal(await evaluate(()=>document.querySelectorAll('[data-collection-form] :is([name=priceMinor],[name=purchaseDate],[name=merchant],[name=currency])').length),0);
  assert.ok(await evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth));
  await capture('collection-'+lang+'-'+n,'[data-collection-form] .fields');
 }
 await goto('/admin/purchases?lang=en');await evaluate(()=>document.querySelector('a[href*="new=1"]').click());await until(()=>evaluate(()=>!!document.querySelector('[data-purchase-form]')),'new purchase form');
 const form='[data-purchase-form]';
 await fill(form,{date:'2026-11-12',merchant:'Browser merchant',reference:'PRIVATE_BROWSER_ORDER',currency:'TWD',status:'paid',shipping:1,method:'weighted',notes:'PRIVATE_BROWSER_NOTE'});
 await choose(1,1);await fill('[data-purchase-line]',{description:'Cards',quantity:1,price:100});
 await evaluate(()=>document.querySelector('[data-add-line]').click());
 await choose(2,2);await fill('[data-purchase-line]:nth-child(2)',{description:'Tokens',quantity:1,price:200});
 await text('[data-money-preview]','300 / 301 / 0');await submit(form);await text('[data-purchase-status]','Purchase saved.');
 const id=Number(f.sqlite.prepare("SELECT id FROM v2_purchase_orders WHERE order_reference='PRIVATE_BROWSER_ORDER'").get().id);
 assert.equal(f.sqlite.prepare('SELECT paid_minor FROM v2_purchase_order_reconciliation WHERE purchase_order_id=?').get(id).paid_minor,301);
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM v2_owned_copies').get().n,4);
 await fill(form,{shipping:2,method:'manual'});await fill('[data-purchase-line]',{allocated:50});await fill('[data-purchase-line]:nth-child(2)',{allocated:100});await submit(form);await text('[data-purchase-status]','Purchase saved.');
 assert.equal(f.sqlite.prepare('SELECT unallocated_minor FROM v2_purchase_order_reconciliation WHERE purchase_order_id=?').get(id).unallocated_minor,152);
 await text('main','Allocation incomplete');
 console.log('PASS browser multi-item purchase creation, proportional rounding, edit, incomplete allocation and no automatic copies');
 await goto('/admin/purchases?new=1&lang=en');
 await fill(form,{date:'2026-11-12',merchant:'Browser merchant',currency:'USD',status:'paid',method:'direct',shipping:12,discount:7});await choose(1,1);
 await fill(line(1),{description:'Second purchase',price:100});
 assert.equal(await value(line(1)+' [name=allocated]'),'105');
 await width(1280);await capture('auto-en-1280','[data-money-preview]');
 await fill(form,{refunded:200});assert.equal(await value(line(1)+' [name=allocated]'),'');
 await fill(form,{refunded:0});assert.equal(await value(line(1)+' [name=allocated]'),'105');
 await fill(line(1),{allocated:100});await fill(form,{shipping:15});assert.equal(await value(line(1)+' [name=allocated]'),'100');
 await submit(form);await text('[data-purchase-status]','Confirm that this is a separate purchase.');
 assert.equal(await value(line(1)+' [name=description]'),'Second purchase');
 assert.equal(await evaluate(()=>document.querySelector('[data-save-purchase]').disabled),true);
 await capture('duplicate-en-1280','[data-duplicate-warning]');
 await click('[name=confirmDuplicate]');await submit(form);await text('[data-purchase-status]','Purchase saved.');
 await goto('/admin/purchases?year=2026&merchant=Browser&collection=1&lang=en');await text('main','TWD');await text('main','USD');
 console.log('PASS repeated collection purchase, independent currencies and year/merchant/collection filters');
 await goto('/admin/purchases?new=1&collection=1&lang=zh-TW');
 await text('[data-picker-label]','Synthetic collection (#1)');
 await fill(line(1),{description:'Fixture item',price:100});await fill(form,{shipping:12,discount:7});
 assert.equal(await value(line(1)+' [name=allocated]'),'105');
 for(const n of [375,1280]){await width(n);await capture('auto-zh-'+n,'[data-money-preview]');}
 await submit(form);await text('[data-purchase-status]','請確認這是另一筆採購。');
 for(const n of [375,1280]){await width(n);await capture('duplicate-zh-'+n,'[data-duplicate-warning]');}
 assert.ok(await evaluate(()=>document.querySelector('.duplicate-confirmation').getBoundingClientRect().height>=44));
 assert.equal(await evaluate(()=>document.querySelector('[data-purchase-status]').getAttribute('role')),'status');
 await goto('/admin/purchases?new=1&collection=1&lang=zh-TW');
 await fill(line(1),{price:65});assert.equal(await value(line(1)+' [name=allocated]'),'65');
 await fill(form,{method:'weighted'});await fill(line(1),{price:70});
 await fill(form,{method:'manual'});assert.equal(await value(line(1)+' [name=allocated]'),'65');
 await fill(line(1),{price:0,allocated:0});
 await click('[data-picker-change]');
 await search(1,'collection');await waitVisible(option(1,3));
 await text(option(1,3),'已封存，不能記採購');
 await click(option(1,3));
 assert.equal(await evaluate(()=>document.querySelector('[name=collectionId]').value),'');
 for(const n of [375,768,1280]){
  await width(n);
  assert.ok(await evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth));
  assert.ok(await evaluate(()=>[...document.querySelectorAll('[data-picker-query], [data-picker-results] [role=option]')]
   .every(control=>control.getBoundingClientRect().height>=44)));
  if(n!==768)await capture('search-zh-'+n,'[data-purchase-picker]');
 }
 await key('Escape');
 assert.equal(await evaluate(()=>document.querySelector('[data-picker-results]').hidden),true);
 await key('ArrowDown');await key('ArrowUp');await key('ArrowUp');await key('Enter');
 await text('[data-picker-label]','Synthetic collection (#1)');
 assert.equal(await evaluate(()=>document.querySelector('[name=description]').value),'Synthetic collection');
 await key('Tab');assert.equal(await evaluate(()=>document.activeElement.name),'description');
 for(const n of [375,1280]){await width(n);await capture('selected-zh-'+n,'[data-purchase-picker]');}
 await click('[data-picker-change]');
 await fill(line(1),{description:'Custom fixture description'});
 await choose(1,2);
 assert.equal(await evaluate(()=>document.querySelector('[name=description]').value),'Custom fixture description');
 await click('[data-add-line]');await choose(2,1);
 await fill(line(1),{price:50});assert.equal(await value(line(1)+' [name=allocated]'),'0');
 // PUI-Q440 removed the old list below the form, so give the page room to scroll for the wheel checks.
 await evaluate(()=>{document.querySelector('main').style.paddingBottom='150vh';});
 const wheelField=line(2)+' [name=quantity]';
 const position=await evaluate(selector=>{
  const field=document.querySelector(selector);field.scrollIntoView({block:'center'});field.focus();
  const rect=field.getBoundingClientRect();
  return {x:rect.x+rect.width/2,y:rect.y+rect.height/2,scroll:window.scrollY};
 },wheelField);
 await key('ArrowUp');assert.equal(await value(wheelField),'2');
 await send('Input.dispatchMouseEvent',{type:'mouseWheel',x:position.x,y:position.y,deltaX:0,deltaY:140});
 await until(()=>evaluate(scroll=>window.scrollY>scroll,position.scroll),'number field wheel scrolls the page');
 assert.equal(await value(wheelField),'2');
 assert.equal(await evaluate(selector=>document.activeElement===document.querySelector(selector),wheelField),false);
 const unfocused=await evaluate(selector=>{
  const field=document.querySelector(selector);field.scrollIntoView({block:'center'});
  const rect=field.getBoundingClientRect();
  return {x:rect.x+rect.width/2,y:rect.y+rect.height/2,scroll:window.scrollY};
 },wheelField);
 await send('Input.dispatchMouseEvent',{type:'mouseWheel',x:unfocused.x,y:unfocused.y,deltaX:0,deltaY:140});
 await until(()=>evaluate(scroll=>window.scrollY>scroll,unfocused.scroll),'unfocused field wheel scrolls the page');
 assert.equal(await value(wheelField),'2');
 const spinner=await evaluate(selector=>{
  const field=document.querySelector(selector);field.scrollIntoView({block:'center'});field.focus();
  const rect=field.getBoundingClientRect(),style=getComputedStyle(field);
  return {x:rect.right-parseFloat(style.paddingRight)-7,y:rect.y+rect.height/2-5};
 },wheelField);
 await send('Input.dispatchMouseEvent',{type:'mouseMoved',...spinner});
 await send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...spinner});
 await send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...spinner});
 assert.equal(await value(wheelField),'3');
 await fill(line(2),{quantity:1});
 await click('[data-add-line]');await choose(3,2);
 await click('[data-add-line]');failSearch=true;
 await search(4,'1');await text(line(4)+' [data-picker-status]','暫時無法搜尋');
 await key('Enter');failSearch=false;
 await fill(line(4),{description:'Fallback fixture line'});
 await fill(form,{reference:'PICKER_FOUR_LINES',date:'2026-11-26'});
 await submit(form);await text('[data-purchase-status]','請確認這是另一筆採購。');
 await click('[name=confirmDuplicate]');await submit(form);await text('[data-purchase-status]','採購已儲存');
 assert.deepEqual(fourLinePayload.lines.map(row=>row.collectionId),[2,1,2,1]);
 const fourLineId=f.sqlite.prepare("SELECT id FROM v2_purchase_orders WHERE order_reference='PICKER_FOUR_LINES'").get().id;
 assert.deepEqual(f.sqlite.prepare('SELECT collection_item_id FROM v2_purchase_order_lines WHERE purchase_order_id=? ORDER BY line_number').all(fourLineId).map(row=>row.collection_item_id),[2,1,2,1]);
 await text(line(4)+' [data-picker-label]','Synthetic collection (#1)');
 for(const n of [375,1280]){await width(n);await capture('edit-zh-'+n,'[data-purchase-lines]');}
 await goto('/admin/purchases?new=1&lang=en');
 await search(1,'Synthetic');await waitVisible(option(1,1));await capture('search-en-1280','[data-purchase-picker]');
 await click(option(1,1));await capture('selected-en-1280','[data-purchase-picker]');
 await goto('/admin/purchases?id='+fourLineId+'&lang=en');await capture('edit-en-1280','[data-purchase-lines]');
 console.log('PASS collection picker, prefill, keyboard, archived rows, custom description, fallback and four-line purchase');
 // PLR-20261209-01: saved lines are marked, can be undone, are confirmed on save and keep at least one line.
 const dialogs=[];ws.addEventListener('message',({data})=>{const reply=JSON.parse(data);if(reply.method==='Page.javascriptDialogOpening')dialogs.push(reply.params.message);});
 const savedLines=()=>f.sqlite.prepare('SELECT collection_item_id FROM v2_purchase_order_lines WHERE purchase_order_id=? ORDER BY line_number').all(fourLineId).map(row=>row.collection_item_id);
 await width(1280);await goto('/admin/purchases?id='+fourLineId+'&lang=zh-TW');
 const lineState=n=>evaluate(selector=>{const row=document.querySelector(selector);const visible=element=>!!element&&!element.hidden&&!!element.getClientRects().length;
  return {removed:row.hasAttribute('data-removed'),notice:visible(row.querySelector('[data-removed-notice]')),restore:visible(row.querySelector('[data-restore-line]')),
   remove:visible(row.querySelector('[data-delete-saved-line]')),removeDisabled:row.querySelector('[data-delete-saved-line]').disabled,
   inputsDisabled:[...row.querySelectorAll('.fields input:not([data-picker-query])')].every(input=>input.disabled),
   focus:document.activeElement?.hasAttribute('data-restore-line')?'restore':document.activeElement?.hasAttribute('data-delete-saved-line')?'delete':'',
   heights:[...row.querySelectorAll('.saved-line-actions button')].filter(visible).map(button=>button.getBoundingClientRect().height>=44)};},line(n));
 const moneyPreview=()=>evaluate(()=>document.querySelector('[data-money-preview]').textContent);
 await fill(line(2),{price:30});const fullPreview=await moneyPreview();
 await click(line(2)+' [data-delete-saved-line]');
 assert.deepEqual(await lineState(2),{removed:true,notice:true,restore:true,remove:false,removeDisabled:false,inputsDisabled:true,focus:'restore',heights:[true]});
 assert.notEqual(await moneyPreview(),fullPreview);
 await click(line(2)+' [data-restore-line]');
 assert.deepEqual(await lineState(2),{removed:false,notice:false,restore:false,remove:true,removeDisabled:false,inputsDisabled:false,focus:'delete',heights:[true]});
 assert.equal(await moneyPreview(),fullPreview);
 await click(line(2)+' [data-delete-saved-line]');await click(line(4)+' [data-delete-saved-line]');
 for(const n of [1280,375]){await width(n);await capture('delete-zh-'+n,'[data-purchase-lines]');}
 await width(1280);
 await submit(form);await text('[data-purchase-status]','採購已儲存');
 assert.deepEqual(dialogs,['將刪除 2 筆已儲存的明細，刪除後無法復原。確定要儲存嗎？']);
 assert.deepEqual(savedLines(),[2,2]);
 // Two lines left: marking one leaves the other as the last line, which cannot be marked.
 await click(line(1)+' [data-delete-saved-line]');
 assert.equal((await lineState(2)).removeDisabled,true);
 assert.equal(await evaluate(()=>!document.querySelector('[data-last-line-hint]').hidden),true);
 await capture('delete-last-zh-1280','[data-purchase-lines]');
 await click(line(1)+' [data-restore-line]');
 assert.equal((await lineState(2)).removeDisabled,false);
 assert.equal(await evaluate(()=>document.querySelector('[data-last-line-hint]').hidden),true);
 await goto('/admin/purchases?id='+fourLineId+'&lang=en');
 await click(line(2)+' [data-delete-saved-line]');
 assert.equal(await evaluate(selector=>document.querySelector(selector+' [data-removed-notice]').textContent+' / '+document.querySelector(selector+' [data-restore-line]').textContent,line(2)),'This line will be deleted when you save. / Undo');
 await capture('delete-en-1280','[data-purchase-lines]');
 assert.equal(await evaluate(()=>!document.querySelector('[data-last-line-hint]').hidden),true);
 console.log('PASS saved line delete: mark, undo, focus, confirmation, renumbering, last line kept and English labels');
 for(let i=0;i<22;i++)f.sqlite.prepare("INSERT INTO v2_purchase_orders(status,merchant_name,ordered_at) VALUES('cancelled','Cancelled fixture','2026-11-30')").run();
 await goto('/admin/purchases?year=2026&merchant=Cancelled&lang=zh-TW');
 await text('main','沒有符合條件的採購');
 for(const n of [375,1280]){await width(n);await capture('list-zh-'+n,'a[href*="showCancelled=1"]');}
 await click('a[href*="showCancelled=1"]');
 await text('.purchase-orders-table tbody tr, .purchase-order-card','取消');
 const next=await evaluate(()=>[...document.querySelectorAll('a[href*="after="]')].map(a=>a.href).find(h=>new URL(h).searchParams.get('after')));
 assert.ok(next);
 const params=new URL(next).searchParams;
 assert.equal(params.get('showCancelled'),'1');assert.equal(params.get('year'),'2026');assert.equal(params.get('merchant'),'Cancelled');
 assert.equal(await value('form[method=get] [name=showCancelled]'),'1');
 for(const n of [375,1280]){await width(n);await capture('list-show-zh-'+n,n<768?'.purchase-order-card':'.purchase-orders-table');}
 await goto('/admin/purchases?year=2026&merchant=Cancelled&lang=en&showCancelled=1');await text('.purchase-orders-table tbody tr, .purchase-order-card','Cancelled');await capture('list-en-1280','a[href*="merchant=Cancelled"]:not([href*="showCancelled"])');
 console.log('PASS cancellation visibility, retained filters and pagination, and translated status labels');
 const condition='#copy-4-condition [data-copy-action=condition]';
 await goto('/admin/collection/1/copies?lang=en');await click('[data-open-copy=copy-4-condition]');await fill(condition,{seal:'sealed',inspection:'unchecked',trade:'new',details:'PRIVATE_BROWSER_CONDITION'});
 await evaluate(selector=>{document.querySelector(selector+' [name=tags][value=sealed]').checked=true;},condition);await submit(condition);await until(()=>evaluate(()=>!document.querySelector('dialog[open]')),'condition dialog closed after reload');await text('[data-copy-status]','Copy saved.');
 await click('[data-open-copy=copy-4-condition]');await fill(condition,{seal:'unsealed',inspection:'checked',date:'2026-11-12',details:'PRIVATE_BROWSER_DAMAGE'});
 await evaluate(selector=>{document.querySelectorAll(selector+' [name=tags]').forEach(input=>input.checked=['missing_parts','moisture_damage'].includes(input.value));},condition);await submit(condition);await until(()=>evaluate(()=>!document.querySelector('dialog[open]')),'condition dialog closed after reload');await text('[data-copy-status]','Copy saved.');
 assert.equal(f.sqlite.prepare('SELECT inspection_status FROM v2_owned_copies WHERE id=4').get().inspection_status,'checked');
 assert.deepEqual(f.sqlite.prepare('SELECT condition_code FROM v2_copy_condition_tags WHERE owned_copy_id=4 ORDER BY condition_code').all().map(r=>r.condition_code),['missing_parts','moisture_damage']);
 const before=f.sqlite.prepare('SELECT actual_quantity FROM v2_copy_components ORDER BY id').all();
 await click('[data-open-copy=copy-4-condition]');await fill(condition,{details:'Stale attempt'});f.sqlite.exec('UPDATE v2_owned_copies SET condition_revision=condition_revision+1 WHERE id=4');await submit(condition);await text('dialog[open] [data-dialog-status]','changed');
 assert.deepEqual(f.sqlite.prepare('SELECT actual_quantity FROM v2_copy_components ORDER BY id').all(),before);
 console.log('PASS sealed-to-inspected copy, missing/damaged tags, inspection date, stale revision and unchanged component counts');
 const layouts=[];
 for(const lang of ['en','zh-TW'])for(const path of ['/admin/purchases?new=1&lang=','/admin/collection/1/copies?lang=']){
  await goto(path+lang);await evaluate(()=>{
   document.querySelectorAll('details').forEach(el=>el.open=true);
   document.querySelector('[data-open-copy=copy-4-condition]')?.click();
  });
  for(const n of [1440,1024,768,375,320]){await width(n);const fits=await evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth);layouts.push({lang,path,width:n,fits});assert.ok(fits,JSON.stringify(layouts.at(-1)));}
 }
 await writeFile(out+'/layouts.json',JSON.stringify(layouts,null,2));const shot=await send('Page.captureScreenshot',{format:'png'});await writeFile(out+'/copy-mobile.png',Buffer.from(shot.data,'base64'));
 await goto('/en/games/'+getGames().find(g=>g.bggId===f.bggId).slug);await text('[data-public-collection-body]','Copy records');assert.ok(!await evaluate(()=>document.querySelector('[data-public-game-collection]').textContent.includes('PRIVATE')));
 await send('Network.setExtraHTTPHeaders',{headers:{}});
 assert.equal(await evaluate(async()=>{const r=await fetch('/api/admin/purchases',{method:'POST',headers:{'Content-Type':'application/json','X-NotBGG-Request':'1'},body:'{}'});return r.status;}),401);
 await send('Network.setExtraHTTPHeaders',{headers:{'Cf-Access-Jwt-Assertion':await auth.token({email:'viewer@example.test'})}});
 assert.equal(await evaluate(async()=>{const r=await fetch('/api/admin/purchases',{method:'POST',headers:{'Content-Type':'application/json','X-NotBGG-Request':'1'},body:'{}'});return r.status;}),403);
 assert.deepEqual(jsErrors,[]);console.log('PASS both languages / five widths / two admin pages, public privacy and denied unauthenticated / non-admin writes');
}finally{ws?.close();browser?.kill();if(server)await new Promise(r=>server.close(r));f.sqlite.close();auth.restore();}
