import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { tmpdir } from 'node:os';

const screenshots=resolve('docs/WF3B-screenshots');
await mkdir(screenshots,{recursive:true});
const profile=await mkdtemp(join(tmpdir(),'wf3b-edge-'));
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
  define:{'import.meta.url':JSON.stringify(import.meta.url),'import.meta.env':'undefined','import.meta.env.BGG_API_TOKEN':'undefined'}}:{}),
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
 import {initializeCollectionAdmin} from './src/lib/collection-admin-controller';
 document.querySelectorAll('[data-collection-admin]').forEach(initializeCollectionAdmin);
 import {initializePurchaseEntry} from './src/lib/purchase-entry-controller';
 import {connectAdminShell} from './src/lib/admin-shell-controller';
 document.querySelectorAll('[data-purchase-entry]').forEach(initializePurchaseEntry);
 connectAdminShell();
`,'browser','iife');
const {sqlite,db}=r02Fixture();
sqlite.prepare('UPDATE bgg_games SET cache_json=? WHERE bgg_id=900001')
 .run(JSON.stringify({bggId:900001,name:'Synthetic BGG',gameType:'boardgame'}));
sqlite.prepare("INSERT INTO bgg_games(bgg_id,name,last_success_at,cache_json) VALUES (900003,'Synthetic accessory',CURRENT_TIMESTAMP,?)")
 .run(JSON.stringify({bggId:900003,name:'Synthetic accessory',gameType:'boardgameaccessory'}));
sqlite.prepare("INSERT INTO bgg_games(bgg_id,name,last_success_at,cache_json) VALUES (900004,'Synthetic base',CURRENT_TIMESTAMP,?)")
 .run(JSON.stringify({bggId:900004,name:'Synthetic base',gameType:'boardgame'}));
sqlite.exec("UPDATE v2_collection_items SET counting_mode='not_required' WHERE id=1");
const auth=await accessFixture(),token=await auth.token();
const bindings={...auth.bindings,DB:db,NOTBGG_WRITE_LIMITER:{limit:async()=>({success:true})}};
const render=await dashboardPreview(bindings);
let browser,server,ws;
const delay=ms=>new Promise(resolveDelay=>setTimeout(resolveDelay,ms));
const until=async(fn,label)=>{
 const timeoutMs=45_000;
 const deadline=performance.now()+timeoutMs;
 let lastResult;
 const timeoutError=()=>new Error(('Timed out: '+label+'; last result: '+String(JSON.stringify(lastResult))).slice(0,300));
 let timer;
 const timeout=new Promise((_,reject)=>{
  timer=setTimeout(()=>reject(timeoutError()),timeoutMs);
 });
 try{
  while(performance.now()<deadline){
   lastResult=await Promise.race([fn(),timeout]);
   const remaining=deadline-performance.now();
   if(remaining<=0)break;
   if(lastResult)return lastResult;
   await delay(Math.min(75,remaining));
  }
  throw timeoutError();
 }finally{
  clearTimeout(timer);
 }
};
try{
 server=createServer(async(req,res)=>{
  try{
   const url=new URL(req.url,'http://'+req.headers.host);
   if(url.pathname==='/counting-mode.js')return res.writeHead(200,{'Content-Type':'text/javascript'}).end(client);
   const headers=new Headers(req.headers);
   headers.set('Cf-Access-Jwt-Assertion',token);
   const chunks=[];
   for await(const chunk of req)chunks.push(chunk);
   const request=new Request(url,{headers,method:req.method,body:chunks.length?Buffer.concat(chunks):undefined});
   if(url.pathname==='/api/admin/purchases/entry'){
    const response=await handlePurchaseAdminRequest(request,bindings,writePurchaseEntry);
    return res.writeHead(response.status,{'Content-Type':'application/json'}).end(await response.text());
   }
   if(url.pathname.startsWith('/images/'))return res.writeHead(404).end();
   if(url.pathname.startsWith('/api/admin/collection')){
    const response=await handleCollectionAdminRequest(request,bindings);
    return res.writeHead(response.status,{'Content-Type':'application/json'}).end(await response.text());
   }
   const page=await render(request);
   return res.writeHead(page.status,{'Content-Type':'text/html; charset=utf-8'})
    .end((await page.text()).replace('</body>','<script src="/counting-mode.js"></script></body>'));
  }catch(error){res.writeHead(500).end(String(error));}
 });
 await new Promise(done=>server.listen(0,'127.0.0.1',done));
 const origin='http://127.0.0.1:'+server.address().port;
 const newPath='/admin/collection/new';
 browser=spawn(process.env.WF3B_EDGE_PATH??'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',[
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
 let sequence=0;
 const pending=new Map();
 const call=(method,params={})=>new Promise((done,reject)=>{
  const id=++sequence;
  pending.set(id,{done,reject,method});
  ws.send(JSON.stringify({id,method,params}));
 });
 ws.onmessage=event=>{
  const packet=JSON.parse(event.data);
  if(packet.method==='Page.javascriptDialogOpening'){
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

 const mode='[name=countingMode]';
 const value=()=>evaluate('document.querySelector("[name=countingMode]").value');
 const selectGame=async id=>{
  await input('[name=q]','BGG:'+id);
  // The page's run() ignores actions while the previous selection is still busy, so a single search
  // click can be dropped. Resubmit (at most once a second) until this game's result is shown.
  // Clear old results first so a result left over from an earlier search cannot satisfy the wait.
  await evaluate('document.querySelector("[data-game-results]").replaceChildren()');
  const shown='document.querySelector("[data-game-results] button")?.textContent.includes("'+id+'")';
  let lastSubmit=-Infinity;
  await until(async()=>{
   if(await evaluate(shown))return true;
   if(performance.now()-lastSubmit>=1000){
    lastSubmit=performance.now();
    await click('[data-picker-form] button');
   }
   return false;
  },'game '+id);
  await click('[data-game-results] button');
 };
 const verifyControl=async (width,lang)=>{
  assert.equal(await evaluate('document.documentElement.scrollWidth'),width);
  const control=await evaluate(`(()=>{ const el=document.querySelector('[name=countingMode]');
   return {height:el.getBoundingClientRect().height,label:el.labels[0].textContent}; })()`);
  assert(control.height>=44);
  assert(control.label.includes(lang==='en'?'Counting mode':'清點模式'));
  await evaluate('document.querySelector("[name=countingMode]").focus()');
  await call('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  await call('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  assert.equal(await evaluate('document.activeElement.matches("[name=countingMode]")'),false);
  const key=await value()==='required'?'ArrowDown':'ArrowUp';
  await evaluate('document.querySelector("[name=countingMode]").focus()');
  await call('Input.dispatchKeyEvent',{type:'keyDown',key,code:key,windowsVirtualKeyCode:key==='ArrowDown'?40:38});
  await call('Input.dispatchKeyEvent',{type:'keyUp',key,code:key,windowsVirtualKeyCode:key==='ArrowDown'?40:38});
  assert.equal(await value(),key==='ArrowDown'?'not_required':'required');
  await evaluate('document.activeElement.blur()');
 };
 await call('Page.enable');
 await call('Emulation.setScrollbarsHidden',{hidden:true});
 // All HTTP traffic is served by the loopback fixture, including the collection search.
 for(const [lang,width] of [['zh-TW',1280],['zh-TW',768],['zh-TW',375],['en',768],['en',375],['en',1280]]){
  const query='?lang='+lang;
  const captureViewport=width===1280||(lang==='zh-TW'&&width===375);
  await viewport(width);
  for(const [name,path] of [['collection-new',newPath],['purchase-entry',route]]){
   await open(path+query);
   await selectGame(900003);
   await wait('document.querySelector("[name=countingMode]").value==="not_required"','accessory default');
   if(captureViewport)await capture(name+'-'+lang+'-'+width,width);
   await selectGame(900001);
   await wait('document.querySelector("[name=countingMode]").value==="required"','base default');
   await verifyControl(width,lang);
   await selectGame(900003);
   await input(mode,'required');
   await selectGame(900003);
   assert.equal(await value(),'required');
   if(name==='purchase-entry'){
    await wait('!document.querySelector("[data-entry-add]").disabled','add another item enabled');
    await click('[data-entry-add]');
    await wait('document.querySelectorAll("[name=countingMode]").length===2','two purchase items');
    assert(await evaluate('Array.from(document.querySelectorAll("[name=countingMode]")).every(el=>el.disabled && !el.getClientRects().length)'));
   }
  }
  await open('/admin/collection/1'+query);
  await wait('document.querySelector("[name=countingMode]")?.value==="not_required"','saved mode');
  const reason=lang==='en'?'Not required (no count)':'不需要（免清點）';
  assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('[data-stage=component],[data-stage=count]'), el=>[el.dataset.state,el.querySelector('span').textContent.trim()])`),
   [['irrelevant',reason],['irrelevant',reason]]);
  assert.equal(await evaluate('document.querySelector("[data-collection-progress] a[href*=components]")!==null'),false);
  await verifyControl(width,lang);
  await input(mode,'not_required');
  if(captureViewport){
   await capture('collection-basic-'+lang+'-'+width,width);
   await evaluate('document.querySelector("[data-collection-progress]").scrollIntoView({block:"center"})');
   const {data}=await call('Page.captureScreenshot',{format:'png'});
   await writeFile(join(screenshots,'collection-progress-'+lang+'-'+width+'.png'),Buffer.from(data,'base64'));
  }
  console.log('B10 '+lang+' '+width+' passed');
 }
 await input(mode,'required');
 await click('[data-collection-form] [data-save]');
 await until(()=>sqlite.prepare('SELECT counting_mode FROM v2_collection_items WHERE id=1').get().counting_mode==='required','saved mode update');
 await wait('document.querySelector("[data-stage=component]")?.dataset.state!=="irrelevant"','progress refresh');
 const storedMode=displayName=>sqlite.prepare('SELECT counting_mode FROM v2_collection_items WHERE display_name=?')
  .get(displayName)?.counting_mode;
 await open(route+'?lang=en');
 await selectGame(900003);
 await input(mode,'required');
 await click('[name=createCopy]');
 await input('[name=amount]','100');
 await wait('!document.querySelector("[data-entry-save]").disabled','purchase submit enabled');
 await click('[data-entry-save]');
 await wait('!document.querySelector("[data-entry-result]").hidden','purchase saved');
 assert.equal(storedMode('Synthetic accessory'),'required');
 await open(newPath+'?lang=en');
 await selectGame(900004);
 await input(mode,'not_required');
 await click('[name=createCopy]');
 await wait('!document.querySelector("[data-collection-form] [data-save]").disabled','collection submit enabled');
 await click('[data-collection-form] [data-save]');
 await until(()=>storedMode('Synthetic base')==='not_required','collection saved with explicit mode');
 console.log('B02/B04/B05 browser writes passed');
} finally {
 ws?.close();
 if(browser?.pid&&browser.exitCode===null){
  browser.kill();
  await new Promise(done=>browser.once('exit',done));
 }
 if(server?.listening)await new Promise(done=>server.close(done));
 auth.restore();
 sqlite.close();
 await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:150});
}
