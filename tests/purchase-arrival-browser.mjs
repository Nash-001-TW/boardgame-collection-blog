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
const screenshots=join(output,'WF2B-screenshots');
await mkdir(screenshots);
// Add the new route to the disposable SSR harness in memory.
const routePlugin={name:'purchase-arrival-route',setup(builder){
 builder.onLoad({filter:/admin-dashboard-preview\.ts$/},async({path})=>{
  const source=await readFile(path,'utf8');
  const anchor="  ['/admin/purchases','src/pages/admin/purchases/index.astro'],";
  assert(source.includes(anchor));
  return {contents:source.replace(anchor,anchor+"\n  ['/admin/purchases/entry','src/pages/admin/purchases/entry.astro'],\n  ['/admin/purchases/arrival','src/pages/admin/purchases/arrival.astro'],"),loader:'ts'};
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
 export {readPurchaseArrival,writePurchaseArrival} from './src/lib/purchase-arrival.ts';
 export {writePurchase} from './src/lib/purchase-admin.ts';
 export {writePurchaseEntry} from './src/lib/purchase-entry.ts';
`,'node','cjs'))(createRequire(import.meta.url),module,module.exports);
const {dashboardPreview,r02Fixture,accessFixture,handleCollectionAdminRequest,handlePurchaseAdminRequest,writePurchaseEntry,readPurchaseArrival,writePurchaseArrival,writePurchase}=module.exports;
const client=await compile(`
 import {initializePurchaseArrival} from './src/lib/purchase-arrival-controller';
 document.querySelectorAll('[data-purchase-arrival]').forEach(initializePurchaseArrival);
 import {initializePurchaseEntry} from './src/lib/purchase-entry-controller';
 import {connectAdminShell} from './src/lib/admin-shell-controller';
 document.querySelectorAll('[data-purchase-entry]').forEach(initializePurchaseEntry);
 connectAdminShell();
`,'browser','iife');
const {sqlite,db}=r02Fixture();
sqlite.exec(`UPDATE v2_collection_items SET acquisition_status='preordered' WHERE id IN (10,11,12);
 INSERT INTO v2_collection_items(id,game_id,display_name,acquisition_status) VALUES(70,2,'Unsponsored preorder','preordered')`);
const line=(collectionId,quantity=1)=>({collectionId,description:'Synthetic purchase',quantity,price:100,discount:0,allocated:100*quantity});
const order=(key,status,lines)=>writePurchase(db,'fixture',key,{
 id:0,revision:0,date:'',merchant:'',reference:'',currency:'TWD',shipping:0,tax:0,fee:0,discount:0,refunded:0,status,notes:'',method:'direct',lines,confirmDuplicate:true,
});
const paid=await order('fixture-paid','paid',[line(3,2),line(10),line(11)]);
await order('fixture-open','open',[line(3)]);
const readonly=await order('fixture-readonly','paid',[line(3)]);
sqlite.prepare('UPDATE v2_purchase_orders SET admin_managed=0 WHERE id=?').run(readonly.id);
const auth=await accessFixture(),token=await auth.token();
const bindings={...auth.bindings,DB:db,NOTBGG_WRITE_LIMITER:{limit:async()=>({success:true})}};
const render=await dashboardPreview(bindings);
let browser,server,ws,loseResponse=false;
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
   if(url.pathname==='/wf2b.js')return res.writeHead(200,{'Content-Type':'text/javascript'}).end(client);
   const headers=new Headers(req.headers);
   headers.set('Cf-Access-Jwt-Assertion',token);
   const chunks=[];
   for await(const chunk of req)chunks.push(chunk);
   const request=new Request(url,{headers,method:req.method,body:chunks.length?Buffer.concat(chunks):undefined});
   if(url.pathname==='/api/admin/purchases/arrival'){
    if(req.method==='POST')commands.push({key:headers.get('Idempotency-Key'),body:await request.clone().json()});
    const response=await handlePurchaseAdminRequest(request,bindings,writePurchaseArrival,readPurchaseArrival);
    if(loseResponse&&response.ok){loseResponse=false;return res.writeHead(503).end();}
    return res.writeHead(response.status,{'Content-Type':'application/json'}).end(await response.text());
   }
   if(url.pathname==='/api/admin/purchases/entry'){
    commands.push({key:headers.get('Idempotency-Key'),body:await request.clone().json()});
    const response=await handlePurchaseAdminRequest(request,bindings,writePurchaseEntry);
    if(loseResponse&&response.ok){loseResponse=false;return res.writeHead(503).end();}
    return res.writeHead(response.status,{'Content-Type':'application/json'}).end(await response.text());
   }
   if(url.pathname.startsWith('/api/admin/collection')){
    const response=await handleCollectionAdminRequest(request,bindings);
    return res.writeHead(response.status,{'Content-Type':'application/json'}).end(await response.text());
   }
   const page=await render(request);
   return res.writeHead(page.status,{'Content-Type':'text/html; charset=utf-8'})
    .end((await page.text()).replace('</body>','<script src="/wf2b.js"></script></body>'));
  }catch(error){res.writeHead(500).end(String(error));}
 });
 await new Promise(done=>server.listen(0,'127.0.0.1',done));
 const origin='http://127.0.0.1:'+server.address().port;
 const profile=await mkdtemp(join(output,'edge-'));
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
  await call('Emulation.setScrollbarsHidden',{hidden:true});
  const full=await evaluate('document.documentElement.scrollHeight');
  await call('Emulation.setDeviceMetricsOverride',{width:expectedWidth,height:Math.max(900,full+64),deviceScaleFactor:1,mobile:false});
  await evaluate('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))');
  await evaluate('scrollTo(0,0)');
  const {width,height,contentBottom}=await evaluate(`({
   width:innerWidth,height:innerHeight,contentBottom:document.querySelector('main').getBoundingClientRect().bottom,
  })`);
  assert.equal(width,expectedWidth);
  assert(contentBottom<=height,`Screenshot viewport (${height}) must fit the page content (${contentBottom})`);
  const {data}=await call('Page.captureScreenshot',{
   format:'png',captureBeyondViewport:true,clip:{x:0,y:0,width,height,scale:1},
  });
  const png=Buffer.from(data,'base64');
  assert.equal(png.readUInt32BE(16),expectedWidth);
  await writeFile(join(screenshots,name+'.png'),png);
  await call('Emulation.setScrollbarsHidden',{hidden:false});
  await viewport(expectedWidth);
 };
 const click=selector=>evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
 const input=(selector,value)=>evaluate(`(()=>{
  const field=document.querySelector(${JSON.stringify(selector)});
  field.value=${JSON.stringify(value)};
  field.dispatchEvent(new Event('input',{bubbles:true}));
  field.dispatchEvent(new Event('change',{bubbles:true}));
 })()`);
 await call('Page.enable');
 const route='/admin/purchases/arrival';
 const fill=async()=>{
  await input('[data-arrival-item] [name=seal]','sealed');
  await input('[data-arrival-item] [name=trade]','new');
 };
 async function progress(language,width,phase){
  for(const tab of ['', '/copies','/components','/sleeves','/purchases']){
   await open('/admin/collection/3'+tab+'?lang='+language);
   assert.equal(await evaluate("document.querySelector('[data-stage=copy]').dataset.state"),phase==='before'?'blocked':'done');
   assert.equal(await evaluate("document.querySelector('[data-progress-primary]')?.dataset.progressPrimary??null"),phase==='before'?'arrival':null);
   if(!tab)await capture('progress-'+phase+'-'+language+'-'+width,width);
  }
 }
 for(const [language,width] of [['zh-TW',1280],['zh-TW',768],['zh-TW',375],['en',1280]]){
  await viewport(width);
  await open(route+'?collection=3&lang='+language);
  await wait("document.querySelector('[data-arrival-summary]').textContent.includes('· 1')",'arrival controller');
  assert(await evaluate("document.documentElement.scrollWidth===document.documentElement.clientWidth"));
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.arrival-overview')).position"),'sticky');
  // One record needs no "arrived" choice.
  assert.equal(await evaluate("document.querySelector('[data-arrival-include]').getClientRects().length"),0);
  assert(await evaluate(`[...document.querySelectorAll('.entry-choices input')].filter(input=>input.getClientRects().length).every(input=>{
   const box=input.getBoundingClientRect();
   return box.width===18&&box.height===18&&input.parentElement.getBoundingClientRect().height>=44;
  })`));
  assert(await evaluate("document.querySelector('[data-arrival-save]').getBoundingClientRect().height>=44"));
  const focus=await evaluate(`(()=>{
   const field=document.querySelector('[name=trade]');field.focus();
   return document.activeElement===field;
  })()`);
  assert(focus);
  const key={key:'Tab',code:'Tab',windowsVirtualKeyCode:9};
  await call('Input.dispatchKeyEvent',{type:'keyDown',...key});
  await call('Input.dispatchKeyEvent',{type:'keyUp',...key});
  assert(await evaluate(`(()=>{
   const active=document.activeElement.getBoundingClientRect();
   const sticky=document.querySelector('.arrival-overview').getBoundingClientRect();
   return active.top>=0&&active.bottom<=sticky.top;
  })()`));
  assert(await evaluate("document.querySelector('[data-arrival-missing]').textContent.includes("+JSON.stringify(language==='en'?'Seal status':'封膜狀態')+")"));
  await capture('single-unpaid-readonly-missing-'+language+'-'+width,width);
  await open('/admin/purchases?id='+paid.id+'&lang='+language);
  assert(await evaluate(`document.querySelector('a[href*="/admin/purchases/arrival?order="]')?.href.includes('order=${paid.id}')`));
  await open(route+'?order='+paid.id+'&lang='+language);
  assert.equal(await evaluate("document.querySelectorAll('[data-arrival-item]').length"),3);
  await click('[data-arrival-item]:nth-child(3) [data-arrival-include]');
  assert(await evaluate("document.querySelector('[data-arrival-order-summary]').textContent.includes("+JSON.stringify(language==='en'?'Partially received':'部分收貨')+")"));
  assert(await evaluate("document.querySelector('[data-arrival-order-summary]').textContent.includes("+JSON.stringify(language==='en'?'Paid → Partially received':'已付款 → 部分收貨')+")"));
  assert.equal(await evaluate("document.querySelector('[data-arrival-item]:nth-child(3) fieldset').getClientRects().length"),0);
  // The missing list names the records, and shrinks as they are filled in.
  const lacking=()=>evaluate("document.querySelector('[data-arrival-missing] span').textContent");
  assert.match(await lacking(),/Bravo.*Synthetic edition 10/);
  await evaluate(`(()=>{const f=document.querySelector('[data-arrival-item] [name=seal]');f.value='unknown';f.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  assert.doesNotMatch((await lacking()).split(language==='en'?'Condition':'取得時品況')[0],/Bravo/);
  await evaluate(`(()=>{const f=document.querySelector('[data-arrival-item] [name=seal]');f.value='';f.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await capture('order-multiple-'+language+'-'+width,width);
  if(language==='en'){
   const {x,y}=await evaluate(`(()=>{
    const input=document.querySelector('[data-arrival-item] [data-arrival-include]');
    input.scrollIntoView({block:'center'});
    const box=input.getBoundingClientRect();
    return {x:box.x+box.width/2,y:box.y+box.height/2};
   })()`);
   await call('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1});
   await call('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1});
  }
  await progress(language,width,'before');
  if(language==='en')assert.equal(dialogCount,1);
  await open('/admin/purchases/entry?collection=3&lang='+language);
  await wait("!document.querySelector('[data-entry-arrival]').hidden",'preorder entry link');
  assert(await evaluate("document.querySelector('[name=received][value=no]').checked && document.querySelector('[name=action][value=copy]').disabled"));
  // The default chosen for a preorder is undone for another record, and an own choice is kept.
  const choose=async id=>{
   await evaluate(`(()=>{const f=document.querySelector('[data-entry-query]');f.value='${id}';f.dispatchEvent(new Event('input',{bubbles:true}));})()`);
   await click('[data-entry-search]');
   await wait("document.querySelector('[data-entry-matches] button')",'collection matches '+id);
   await evaluate(`[...document.querySelectorAll('[data-entry-matches] button')].find(button=>button.textContent.startsWith('#${id} ')).click()`);
   await wait("document.querySelector('[data-entry-selection]').textContent.startsWith('#"+id+" ')",'collection chosen '+id);
  };
  await choose(1);
  assert(await evaluate("document.querySelector('[name=received][value=yes]').checked && document.querySelector('[data-entry-arrival]').hidden"));
  await click('[name=received][value=no]');
  await choose(1);
  assert(await evaluate("document.querySelector('[name=received][value=no]').checked"));
  assert(await evaluate(`[...document.querySelectorAll('.entry-choices input[type=radio]')].every(input=>{
   const box=input.getBoundingClientRect();
   return box.width===18&&box.height===18&&input.parentElement.getBoundingClientRect().height>=44;
  })`));
 }
 // A stale page explains itself and offers a reload instead of failing forever.
 await viewport(1280);
 await open(route+'?collection=12&lang=zh-TW');
 await fill();
 sqlite.exec("INSERT INTO v2_collection_management(collection_item_id,revision) VALUES (12,3) ON CONFLICT(collection_item_id) DO UPDATE SET revision=revision+1");
 await click('[data-arrival-save]');
 await wait("document.querySelector('[data-arrival-feedback]').textContent.includes('ARRIVAL_STATE_CHANGED')",'stale arrival');
 assert(await evaluate("!!document.querySelector('[data-arrival-feedback] a')"));
 assert.equal(sqlite.prepare("SELECT acquisition_status FROM v2_collection_items WHERE id=12").get().acquisition_status,'preordered');
 commands.length=0;
 // Each success screenshot starts with a fresh copy of the same synthetic form at its width.
 for(const [language,width,id] of [['zh-TW',1280,70],['zh-TW',375,12],['en',1280,3]]){
  await viewport(width);
  await open(route+'?collection='+id+'&lang='+language);
  await fill();
  if(id===70){
   loseResponse=true;
   await click('[data-arrival-save]');
   await wait("document.querySelector('[data-arrival-feedback]').textContent.includes('SERVICE_UNAVAILABLE')",'lost response');
  }
  await click('[data-arrival-save]');
  await wait("!document.querySelector('[data-arrival-result]').hidden",'saved');
  if(id===70){
   assert.deepEqual(commands[0],commands[1]);
   assert(await evaluate("!!document.querySelector('[data-arrival-result] a[href*=entry]')"));
  }
  const copyLink=await evaluate("document.querySelector('[data-arrival-result] a[href*=copies]').href");
  const copyUrl=new URL(copyLink);
  assert.equal(Number(copyUrl.searchParams.get('after'))+1,Number(copyUrl.hash.slice('#copy-'.length)));
  await capture('success-'+language+'-'+width,width);
 }
 for(const [language,width] of [['zh-TW',1280],['zh-TW',375],['en',1280]]){
  await viewport(width);
  await progress(language,width,'after');
 }
 console.log('WF2-B Edge checks passed');
}finally{
 ws?.close();
 browser?.kill();
 server?.close();
 sqlite.close();
 auth.restore();
}
