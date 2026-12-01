import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { build } from 'esbuild';

const output=resolve(process.argv[2]??'.');
const fromRepo=relative(process.cwd(),output);
assert(fromRepo.startsWith('..')||isAbsolute(fromRepo),'Use a new artifact directory outside the repository');
assert.equal(process.env.D1_A3_EDGE_LOCAL_TEST_MODE,'1');
await mkdir(output);
const screenshots=join(output,'WF2A-screenshots');
await mkdir(screenshots);
// Add the new route to the disposable SSR harness in memory.
const routePlugin={name:'purchase-entry-route',setup(builder){
 builder.onLoad({filter:/admin-dashboard-preview\.ts$/},async({path})=>{
  const source=await readFile(path,'utf8');
  const anchor="  ['/admin/purchases','src/pages/admin/purchases/index.astro'],";
  assert(source.includes(anchor));
  return {contents:source.replace(anchor,anchor+"\n  ['/admin/purchases/entry','src/pages/admin/purchases/entry.astro'],"),loader:'ts'};
 });
}};
const compile=async(contents,platform,format)=>(await build({
 stdin:{contents,resolveDir:process.cwd()},platform,format,bundle:true,write:false,
 ...(platform==='node'?{plugins:[routePlugin],packages:'external',
  define:{'import.meta.url':JSON.stringify(import.meta.url),'import.meta.env':'undefined'}}:{}),
})).outputFiles[0].text;
const module={exports:{}};
new Function('require','module','exports',await compile(`
 export {dashboardPreview,r02Fixture} from './tests/helpers/admin-dashboard-preview.ts';
 export {accessFixture} from './tests/helpers/notbgg-access-fixture.ts';
 export {handleCollectionAdminRequest} from './src/lib/collection-admin-api.ts';
 export {handlePurchaseAdminRequest} from './src/lib/purchase-admin-api.ts';
 export {writePurchaseEntry} from './src/lib/purchase-entry.ts';
`,'node','cjs'))(createRequire(import.meta.url),module,module.exports);
const {dashboardPreview,r02Fixture,accessFixture,handleCollectionAdminRequest,handlePurchaseAdminRequest,writePurchaseEntry}=module.exports;
const client=await compile(`
 import {initializePurchaseEntry} from './src/lib/purchase-entry-controller';
 import {connectAdminShell} from './src/lib/admin-shell-controller';
 document.querySelectorAll('[data-purchase-entry]').forEach(initializePurchaseEntry);
 connectAdminShell();
`,'browser','iife');
const {sqlite,db}=r02Fixture();
sqlite.prepare('UPDATE bgg_games SET cache_json=? WHERE bgg_id=900001')
 .run(JSON.stringify({bggId:900001,name:'Synthetic BGG',gameType:'boardgame'}));
const auth=await accessFixture(),token=await auth.token();
const bindings={...auth.bindings,DB:db,NOTBGG_WRITE_LIMITER:{limit:async()=>({success:true})}};
const render=await dashboardPreview(bindings);
let browser,server,ws,loseResponse=false,failExisting=false;
const commands=[];
const delay=ms=>new Promise(resolveDelay=>setTimeout(resolveDelay,ms));
const until=async(fn,label)=>{
 for(let i=0;i<220;i++){
  const result=await fn();
  if(result)return result;
  await delay(75);
 }
 throw new Error('Timed out: '+label);
};
try{
 server=createServer(async(req,res)=>{
  try{
   const url=new URL(req.url,'http://'+req.headers.host);
   if(url.pathname==='/wf2a.js')return res.writeHead(200,{'Content-Type':'text/javascript'}).end(client);
   const headers=new Headers(req.headers);
   headers.set('Cf-Access-Jwt-Assertion',token);
   const chunks=[];
   for await(const chunk of req)chunks.push(chunk);
   const request=new Request(url,{headers,method:req.method,body:chunks.length?Buffer.concat(chunks):undefined});
   if(url.pathname==='/api/admin/purchases/entry'){
    commands.push({key:headers.get('Idempotency-Key'),body:await request.clone().json()});
    const response=await handlePurchaseAdminRequest(request,bindings,writePurchaseEntry);
    if(loseResponse&&response.ok){loseResponse=false;return res.writeHead(503).end();}
    return res.writeHead(response.status,{'Content-Type':'application/json'}).end(await response.text());
   }
   if(url.pathname.startsWith('/api/admin/collection')){
    if(failExisting&&url.searchParams.get('action')==='existing')return res.writeHead(503,{'Content-Type':'application/json'}).end('{}');
    const response=await handleCollectionAdminRequest(request,bindings);
    return res.writeHead(response.status,{'Content-Type':'application/json'}).end(await response.text());
   }
   const page=await render(request);
   return res.writeHead(page.status,{'Content-Type':'text/html; charset=utf-8'})
    .end((await page.text()).replace('</body>','<script src="/wf2a.js"></script></body>'));
  }catch(error){res.writeHead(500).end(String(error));}
 });
 await new Promise(done=>server.listen(0,'127.0.0.1',done));
 const origin='http://127.0.0.1:'+server.address().port;
 const profile=await mkdtemp(join(output,'edge-'));
 const newPath='/admin/collection/new';
 browser=spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',[
  '--headless=new','--no-sandbox','--disable-gpu','--disable-background-networking','--disable-component-update',
  '--disable-extensions','--disable-sync','--no-first-run','--proxy-server=http://127.0.0.1:9',
  '--proxy-bypass-list=127.0.0.1;localhost','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank',
 ],{windowsHide:true,stdio:['ignore','ignore','inherit']});
 let launchError;
 browser.on('error',error=>{launchError=error;});
 const port=await until(async()=>{
  if(launchError)throw launchError;
  if(browser.exitCode!==null)throw new Error('Edge exited '+browser.exitCode);
  try{return Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);}catch{return 0;}
 },'Edge debug port');
 const target=await (await fetch('http://127.0.0.1:'+port+'/json/new?about:blank',{method:'PUT'})).json();
 ws=new WebSocket(target.webSocketDebuggerUrl);
 await new Promise((done,reject)=>{ws.addEventListener('open',done,{once:true});ws.addEventListener('error',reject,{once:true});});
 let sequence=0, dialogCount=0;
 const pending=new Map();
 const call=(method,params={})=>new Promise((done,reject)=>{
  const id=++sequence;
  pending.set(id,{done,reject,method});
  ws.send(JSON.stringify({id,method,params}));
 });
 ws.onmessage=event=>{
  const packet=JSON.parse(event.data);
  if(packet.method==='Page.javascriptDialogOpening'){
   dialogCount++;
   void call('Page.handleJavaScriptDialog',{accept:true}).catch(error=>{
    if(!error.message.includes('Not attached to an active page'))console.error(error);
   });
  }
  const entry=pending.get(packet.id);
  if(!entry)return;
  pending.delete(packet.id);
  if(packet.error)entry.reject(new Error(entry.method+': '+JSON.stringify(packet.error)));else entry.done(packet.result);
 };
 const evaluate=async expression=>{
  const result=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
  if(result.exceptionDetails)throw new Error(result.exceptionDetails.exception?.description??result.exceptionDetails.text);
  return result.result.value;
 };
 const wait=(expression,label)=>until(()=>evaluate(expression),label);
 const open=async path=>{
  await call('Page.navigate',{url:origin+path});
  await wait(`location.href===${JSON.stringify(origin+path)} && document.readyState==='complete'`,path);
 };
 const viewport=width=>call('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});
 const capture=async (name,expectedWidth)=>{
  // A viewport as tall as the page shows every field, with the sticky overview after the last one.
  await evaluate('scrollTo(0,0)');
  const full=await evaluate('document.documentElement.scrollHeight');
  await call('Emulation.setDeviceMetricsOverride',{width:expectedWidth,height:Math.max(900,full),deviceScaleFactor:1,mobile:false});
  const {cssContentSize:{width,height}}=await call('Page.getLayoutMetrics');
  assert.equal(width,expectedWidth);
  const {data}=await call('Page.captureScreenshot',{
   format:'png',captureBeyondViewport:true,clip:{x:0,y:0,width,height,scale:1},
  });
  const png=Buffer.from(data,'base64');
  assert.equal(png.readUInt32BE(16),expectedWidth);
  await writeFile(join(screenshots,name+'.png'),png);
  await viewport(expectedWidth);
 };
 const click=selector=>evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
 const input=(selector,value)=>evaluate(`(()=>{
  const field=document.querySelector(${JSON.stringify(selector)});
  field.value=${JSON.stringify(value)};
  field.dispatchEvent(new Event('input',{bubbles:true}));
  field.dispatchEvent(new Event('change',{bubbles:true}));
 })()`);
 const route='/admin/purchases/entry';
 const prefixed=route+'?collection=1';
 const openAt=async(width,path)=>{
  await viewport(width);
  // Navigation to a blank document also forces a reload when the target URL is unchanged.
  await call('Page.navigate',{url:'about:blank'});
  await wait('location.href==="about:blank" && document.readyState==="complete"','blank navigation');
  await open(path);
  assert.equal(await evaluate('document.documentElement.clientWidth'),width);
  assert.equal(await evaluate('document.documentElement.scrollWidth'),width);
 };
 const exists=await (await fetch(origin+route+'?lang=en')).text();
 assert.match(exists,/Amount paid \(whole TWD\)/);
 assert.match(exists,/Sync and select/);
 assert.equal((await fetch(origin+route+'?scope=test')).status,404);
 await call('Page.enable');
 await call('Page.bringToFront');
 await call('Emulation.setScrollbarsHidden',{hidden:true});
 const fixture=sqlite.prepare('SELECT bgg_id FROM v2_games g JOIN v2_collection_items c ON c.game_id=g.id WHERE c.id=1').get();
 assert(fixture?.bgg_id);
 const initialOrderCount=()=>Number(sqlite.prepare('SELECT COUNT(*) n FROM v2_purchase_orders').get().n);
 const startOrderCount=initialOrderCount();
 const picker=async()=>{
  await input('[name=q]','BGG:'+fixture.bgg_id);
  await click('[data-picker-form] button');
  await wait('document.querySelectorAll("[data-game-results] button").length','game results');
  await click('[data-game-results] button');
  await wait('!document.querySelector("[data-existing-override]").hidden','existing collection confirmation');
 };
 for(const width of [1280,768,375]){
  await openAt(width,route);
  assert(await evaluate(`Array.from(document.querySelectorAll('main button:not([hidden])'))
   .filter(el=>el.getClientRects().length).every(el=>el.getBoundingClientRect().height>=44)`));
  assert(await evaluate(`Array.from(document.querySelectorAll('.entry-choices label')).every(label=>{
   const radio=label.querySelector('input').getBoundingClientRect(),box=label.getBoundingClientRect(),text=label.querySelector('span').getBoundingClientRect();
   return radio.width<=24&&box.height>=44&&box.height<110&&text.width>80;})`),'compact choices '+width);
  await evaluate('document.querySelector("[name=q]").focus()');
  await call('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  await call('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  assert(await evaluate('document.activeElement.matches("[data-picker-form] button")'));
  await picker();
  await capture('existing-zh-'+width,width);
  assert.match(await evaluate('document.querySelector("[data-entry-missing]").innerText'),/尚缺：確認是否另建收藏、台幣實付金額、封膜狀態、取得時品況/);
  // The overview is stuck to the bottom edge of the viewport and the page itself scrolls.
  assert(await evaluate(`(()=>{const r=document.querySelector('.entry-overview').getBoundingClientRect();
   return Math.abs(r.bottom-innerHeight)<=1 && document.documentElement.scrollHeight>innerHeight;})()`),'sticky overview '+width);
  // Using the listed record stays on the page and fills the matching action.
  await click('[data-existing-items] a');
  await wait('document.querySelector("[data-entry-selection]").textContent.includes("#1")','existing record used');
  assert.equal(await evaluate('location.pathname'),route);
  assert.equal(await evaluate('document.querySelector("[name=action]:checked").value'),'copy');
  await capture('use-existing-zh-'+width,width);
  await click('[name=action][value=new]');
  await click('[data-existing-override]');
  await input('[name=amount]','1500');
  await input('[name=seal]','sealed');
  await input('[name=trade]','new');
  await wait('!document.querySelector("[data-entry-save]").disabled','new action ready');
  await evaluate('document.querySelector("[name=trade]").scrollIntoView({block:"nearest"})');
  await capture('new-zh-'+width,width);
  await click('[name=received][value=no]');
  assert(await evaluate('document.querySelector("[name=action][value=copy]").disabled && document.querySelector("[data-entry-copy]").hidden'));
  await capture('preorder-zh-'+width,width);
  const safelyFocused=await evaluate(`(()=>{
   const el=document.querySelector('[name=amount]');
   el.focus();el.scrollIntoView({block:'nearest'});
   const input=el.getBoundingClientRect();
   const review=document.querySelector('.entry-overview').getBoundingClientRect();
   return document.activeElement===el && input.bottom<=review.top;
  })()`);
  assert(safelyFocused);
  assert(await evaluate(`(()=>{
   const event=new Event('beforeunload',{cancelable:true});
   return !window.dispatchEvent(event);
  })()`));
  await openAt(width,prefixed);
  await wait('document.querySelector("[data-entry-selection]").textContent.includes("#1")','prefilled collection');
  assert.equal(await evaluate('document.querySelector("[name=action]:checked").value'),'only');
  await capture('only-zh-'+width,width);
  await click('[name=action][value=copy]');
  await evaluate('document.querySelector("[name=trade]").scrollIntoView({block:"nearest"})');
  await capture('copy-zh-'+width,width);
 }
 // A failed lookup must not leave the server's confirmation request unanswerable.
 await openAt(1280,route);
 failExisting=true;
 await input('[name=q]','BGG:'+fixture.bgg_id);
 await click('[data-picker-form] button');
 await wait('document.querySelectorAll("[data-game-results] button").length','lookup results');
 await click('[data-game-results] button');
 await wait('document.querySelector("[data-existing-status]").textContent.includes("無法確認")','failed lookup');
 failExisting=false;
 await input('[name=amount]','1500');await input('[name=seal]','sealed');await input('[name=trade]','new');
 await wait('!document.querySelector("[data-entry-save]").disabled','ready without confirmation');
 await click('[data-entry-save]');
 await wait('document.querySelector("[data-entry-feedback]").textContent.includes("EXISTING_COLLECTION_CONFIRM_REQUIRED")','server asks');
 await wait('!document.querySelector("[data-existing-override]").hidden && !document.querySelector("[data-existing]").hidden','override offered');
 assert.equal(await evaluate('document.querySelector("[data-entry-save]").disabled'),true);
 assert.equal(await evaluate('document.querySelector("[name=amount]").value'),'1500');
 await click('[data-existing-override]');
 assert.equal(await evaluate('document.querySelector("[data-entry-save]").disabled'),false);
 assert.equal(initialOrderCount(),startOrderCount);
 // Goods not yet here use the record for the purchase only.
 await click('[name=received][value=no]');
 await input('[name=q]','BGG:'+fixture.bgg_id);
 await click('[data-picker-form] button');
 await wait('document.querySelectorAll("[data-game-results] button").length','results again');
 await click('[data-game-results] button');
 await wait('document.querySelector("[data-existing-items] a")','record listed');
 await click('[data-existing-items] a');
 await wait('document.querySelector("[data-entry-selection]").textContent.includes("#1")','record used for purchase');
 assert.equal(await evaluate('document.querySelector("[name=action]:checked").value'),'only');
 // A stale revision asks for the record again instead of failing forever.
 await click('[name=received][value=yes]');await click('[name=action][value=copy]');
 await input('[name=seal]','unknown');await input('[name=trade]','unknown');
 sqlite.exec("INSERT INTO v2_collection_management(collection_item_id,revision) VALUES (1,7) ON CONFLICT(collection_item_id) DO UPDATE SET revision=revision+1");
 await click('[data-entry-save]');
 await wait('document.querySelector("[data-entry-feedback]").textContent.includes("COPY_STATE_CHANGED")','stale revision');
 assert.match(await evaluate('document.querySelector("[data-entry-missing]").innerText'),/既有收藏/);
 assert.equal(initialOrderCount(),startOrderCount);
 const previousOrder=sqlite.prepare(`SELECT id FROM v2_purchase_orders WHERE id IN(
  SELECT purchase_order_id FROM v2_purchase_order_lines WHERE collection_item_id=1) AND status<>'cancelled'`).get();
 if(!previousOrder){
  await openAt(1280,prefixed);
  await wait('document.querySelector("[data-entry-selection]").textContent.includes("#1")','seed collection');
  await input('[name=amount]','1');
  await click('[data-entry-save]');
  await wait('!document.querySelector("[data-entry-result]").hidden','seed purchase');
 }
 for(const [language,width] of [['zh-TW',1280],['zh-TW',375],['en',1280]]){
  const label=(language==='en'?'en':'zh')+'-'+width;
  const path=prefixed+'&lang='+language;
  await openAt(width,path);
  await wait('document.querySelector("[data-entry-selection]").textContent.includes("#1")','collection prefill');
  if(language==='en')await capture('only-'+label,width);
  await input('[name=amount]','1500');
  await click('[data-entry-save]');
  await wait('!document.querySelector("[data-entry-duplicate]").hidden','duplicate warning');
  await evaluate('document.querySelector("[data-entry-duplicate]").scrollIntoView({block:"center"})');
  await capture('duplicate-'+label,width);
  await click('[name=confirmDuplicate]');
  loseResponse=true;
  await click('[data-entry-save]');
  await wait(`document.querySelector("[data-entry-feedback]").textContent.includes(${JSON.stringify(
   language==='en'?'outcome is unknown':'無法確認儲存結果')})`,'ambiguous response');
  await capture('failure-'+label,width);
  await click('[data-entry-save]');
  await wait('!document.querySelector("[data-entry-result]").hidden','replayed success');
  assert.deepEqual(commands.at(-1),commands.at(-2));
  await capture('success-'+label,width);
 }
 assert.equal(initialOrderCount(),startOrderCount+(previousOrder?3:4));
 const preorder=sqlite.prepare(`INSERT INTO v2_collection_items(game_id,display_name,acquisition_status,record_scope)
  SELECT game_id,'Synthetic preorder','preordered','production' FROM v2_collection_items WHERE id=1 RETURNING id`).get().id;
 const detail='/admin/collection/'+preorder+'?lang=en';
 await openAt(1280,detail);
 assert.match(await evaluate(`document.querySelector('[data-stage=copy]').textContent`),/Awaiting delivery|Waiting for delivery/i);
 const link=await evaluate('document.querySelector("[data-progress-primary=purchase]").getAttribute("href")');
 assert.equal(link,route+'?collection='+preorder+'&lang=en');
 await openAt(1280,link);
 await wait(`document.querySelector("[data-entry-selection]").textContent.includes("#"+${preorder})`,'progress prefill');
 assert.equal(await evaluate('document.querySelector("[name=action]:checked").value'),'only');
 await click('[name=received][value=no]');
 await input('[name=amount]','0');
 await click('[data-entry-save]');
 await wait('!document.querySelector("[data-entry-result]").hidden','preorder purchase success');
 await openAt(1280,detail);
 assert.equal(await evaluate(`document.querySelector('[data-stage=purchase]').dataset.state`),'done');
 assert.equal(await evaluate(`document.querySelector('[data-stage=copy]').dataset.state`),'blocked');
 console.log('WF2-A browser checks passed at 1280, 768 and 375 CSS pixels');
}finally{
 ws?.close();
 browser?.kill();
 server?.close();
 sqlite.close();
 auth.restore();
}
