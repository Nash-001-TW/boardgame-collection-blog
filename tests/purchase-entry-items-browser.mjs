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
const screenshots=join(output,'WF2C-screenshots');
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
let browser,server,ws,failSave=false;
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
   if(url.pathname==='/wf2c.js')return res.writeHead(200,{'Content-Type':'text/javascript'}).end(client);
   const headers=new Headers(req.headers);
   headers.set('Cf-Access-Jwt-Assertion',token);
   const chunks=[];
   for await(const chunk of req)chunks.push(chunk);
   const request=new Request(url,{headers,method:req.method,body:chunks.length?Buffer.concat(chunks):undefined});
   if(url.pathname==='/api/admin/purchases/entry'){
    commands.push({key:headers.get('Idempotency-Key'),body:await request.clone().json()});
    if(failSave)return res.writeHead(503,{'Content-Type':'application/json'}).end(JSON.stringify({error:{code:'SERVICE_UNAVAILABLE'}}));
    const response=await handlePurchaseAdminRequest(request,bindings,writePurchaseEntry);

    return res.writeHead(response.status,{'Content-Type':'application/json'}).end(await response.text());
   }
   if(url.pathname.startsWith('/api/admin/collection')){
    const response=await handleCollectionAdminRequest(request,bindings);
    return res.writeHead(response.status,{'Content-Type':'application/json'}).end(await response.text());
   }
   const page=await render(request);
   return res.writeHead(page.status,{'Content-Type':'text/html; charset=utf-8'})
    .end((await page.text()).replace('</body>','<script src="/wf2c.js"></script></body>'));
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
 const openAt=async(width,path)=>{
  await viewport(width);
  // Navigation to a blank document also forces a reload when the target URL is unchanged.
  await call('Page.navigate',{url:'about:blank'});
  await wait('location.href==="about:blank" && document.readyState==="complete"','blank navigation');
  await open(path);
  assert.equal(await evaluate('document.documentElement.clientWidth'),width);
  assert.equal(await evaluate('document.documentElement.scrollWidth'),width);
 };
 await call('Page.enable');
 await call('Page.bringToFront');
 await call('Emulation.setFocusEmulationEnabled',{enabled:true});
 await call('Emulation.setScrollbarsHidden',{hidden:true});
 const fixtureIds=Array.from({length:60},(_,index)=>99000101+index);
 const seed=sqlite.prepare('INSERT INTO bgg_games(bgg_id,name,last_success_at,cache_json) VALUES(?,?,CURRENT_TIMESTAMP,?)');
 fixtureIds.forEach((id,index)=>{
  const name=['Main game','Expansion','Accessory'][index%10]??'Fixture '+(index+1);
  seed.run(id,name,JSON.stringify({bggId:id,name,gameType:['boardgame','boardgameexpansion','boardgameaccessory'][index%10]??'boardgame'}));
 });
 const card=index=>'[data-entry-card]:nth-child('+(index+1)+')';
 const selectGame=async(index,id)=>{
  const prefix=card(index)+' ';
  await input(prefix+'[name=q]','BGG:'+id);
  await click(prefix+'[data-picker-form] button');
  await wait(`!!document.querySelector(${JSON.stringify(prefix+'[data-game-results] button')})`,'game options');
  await click(prefix+'[data-game-results] button');
  await wait(`!document.querySelector(${JSON.stringify(prefix+'[data-entry-picked]')}).hidden`,'selected game');
  await wait('document.querySelector("[data-purchase-entry]").dataset.entryBusy==="false"','picker idle');
 };
 const addItems=async(count,offset=null)=>{
  for(let index=1;index<count;index++)await click('[data-entry-add]');
  if(offset===null)return;
  for(let index=0;index<count;index++){
   const selector=card(index)+' [data-card-toggle]';
   if(await evaluate(`document.querySelector(${JSON.stringify(selector)}).getAttribute('aria-expanded')==='false'`))await click(selector);
   await selectGame(index,fixtureIds[offset+index]);
  }
 };
 const available=()=>wait('!document.querySelector("[data-entry-save]").disabled','save available');
 const url=(language,query='')=>route+'?lang='+language+query;
 const keyboard=async key=>{
  const descriptor={Enter:{key:'Enter',code:'Enter',windowsVirtualKeyCode:13},Space:{key:' ',code:'Space',windowsVirtualKeyCode:32},Tab:{key:'Tab',code:'Tab',windowsVirtualKeyCode:9}}[key];
  await call('Input.dispatchKeyEvent',{type:'keyDown',...descriptor,...(key==='Enter'?{text:'\r',unmodifiedText:'\r'}:{})});
  await call('Input.dispatchKeyEvent',{type:'keyUp',...descriptor});
 };

 for(const [width,language] of [[1280,'zh-TW'],[375,'zh-TW'],[1280,'en']]){
  const offset=language==='en'?20:width===375?10:0;
  const suffix=language+'-'+width;
  await openAt(width,url(language));
  await capture('single-'+suffix,width);
  await addItems(3);
  await capture('missing-'+suffix,width);
  await click(card(2)+' [data-card-remove]');
  assert.equal(await evaluate('document.activeElement.matches("[data-card-toggle]")'),true);
  await click('[data-entry-add]');
  await click('[name=received][value=no]');
  await input('[name=amount]','3000');
  for(let index=0;index<3;index++){
   if(index!==2)await click(card(index)+' [data-card-toggle]');
   await selectGame(index,fixtureIds[offset+index]);
   await input(card(index)+' [data-card-allocation]','1000');
  }
  await available();
  await capture('no-main-'+suffix,width);
  await click(card(0)+' [data-card-toggle]');
  await click(card(0)+' [data-card-main]');
  await input(card(0)+' [data-card-allocation]','');
  assert.deepEqual(await evaluate('[...document.querySelectorAll("[data-card-relation]")].map(select=>select.value)'),['','expansion_of','accessory_for']);
  await click(card(1)+' [data-card-toggle]');
  await evaluate('document.activeElement.blur()');
  await capture('bundle-'+suffix,width);
  failSave=true;
  assert.deepEqual(await evaluate(`(()=>{
   document.querySelector('[data-entry-save]').click();
   const add=document.querySelector('[data-entry-add]');
   return [add.disabled,document.getElementById('purchase-entry-item-limit').hidden,add.hasAttribute('aria-describedby')];
  })()`),[true,true,false]);
  await wait('document.querySelector("[data-entry-feedback]").textContent.includes("'+(language==='en'?'outcome':'無法確認')+'")','save failure');
  await capture('failure-'+suffix,width);
  failSave=false;
  await available();
  await click('[data-entry-save]');
  await wait('!document.querySelector("[data-entry-result]").hidden','saved bundle');
  assert.equal(await evaluate('document.querySelectorAll("[data-entry-result-items] a").length'),3);
  assert.equal(await evaluate('document.querySelector("[data-entry-result-arrival]").hidden'),false);
  await capture('success-'+suffix,width);

  const collectionId=sqlite.prepare('SELECT id FROM v2_collection_items WHERE display_name=\'Main game\' ORDER BY id DESC LIMIT 1').get().id;
  await openAt(width,url(language,'&collection='+collectionId));
  await wait('document.querySelector("[data-entry-selection]").textContent.includes("Main game")','preselected collection');
  await click('[data-entry-add]');
  await click(card(1)+' [name=action][value=only]');
  await input(card(1)+' [data-entry-query]','Expansion');
  await click(card(1)+' [data-entry-search]');
  await wait(`!!document.querySelector(${JSON.stringify(card(1)+' [data-entry-matches] button')})`,'collection search');
  await click(card(1)+' [data-entry-matches] button');
  await wait('document.querySelector("[data-purchase-entry]").dataset.entryBusy==="false"','collection selected');
  await input('[name=amount]','10');
  await input(card(0)+' [data-card-allocation]','5');
  await input(card(1)+' [data-card-allocation]','5');
  await available();
  await click('[data-entry-save]');
  await wait('!document.querySelector("[data-entry-duplicate]").hidden','duplicate confirmation');
  await capture('duplicate-'+suffix,width);

  await openAt(width,url(language));
  await addItems(10,30+offset);
  await click('[name=received][value=no]');
  await input('[name=amount]','10000');
  await click(card(0)+' [data-card-toggle]');
  await click(card(0)+' [data-card-main]');
  await available();
  assert.equal(await evaluate('document.querySelector("[data-entry-add]").disabled'),true);
  assert.equal(await evaluate('document.querySelectorAll("[data-entry-card]").length'),10);
  await capture('ten-'+suffix,width);
 }
 for(const [width,language,hint] of [
  [1280,'zh-TW','最多 10 項；大型套組請分兩次登錄'],
  [375,'en','Up to 10 items. Record a larger bundle in two saves.'],
 ]){
  await openAt(width,url(language));
  const limitState=()=>evaluate(`(()=>{
   const button=document.querySelector('[data-entry-add]');
   const hint=document.getElementById('purchase-entry-item-limit');
   return [button.disabled,hint.hidden,button.getAttribute('aria-describedby'),hint.textContent];
  })()`);
  assert.deepEqual(await limitState(),[false,true,null,hint]);
  await addItems(10);
  assert.deepEqual(await limitState(),[true,false,'purchase-entry-item-limit',hint]);
  assert.equal(await evaluate('document.documentElement.scrollWidth'),width);
  await capture('fix-item-limit-'+language+'-'+width,width);
  await click(card(9)+' [data-card-main]');
  assert(await evaluate('!window.dispatchEvent(new Event("beforeunload",{cancelable:true}))'));
  const beforeRemoval=dialogCount;
  await click(card(9)+' [data-card-remove]');
  assert.equal(dialogCount,beforeRemoval);
  assert.equal(await evaluate('document.querySelectorAll("[data-card-main][aria-pressed=true]").length'),0);
  assert.deepEqual(await limitState(),[false,true,null,hint]);
  await input(card(8)+' [data-card-allocation]','1');
  await click(card(8)+' [data-card-main]');
  await click(card(8)+' [data-card-remove]');
  assert.equal(dialogCount,beforeRemoval+1);
 }
 await openAt(768,url('en'));
 await addItems(2);
 await evaluate('document.querySelector("[data-card-toggle]").focus()');
 assert(await evaluate('document.activeElement.matches("[data-card-toggle]")'));
 await keyboard('Space');
 await wait('document.querySelector("[data-card-toggle]").getAttribute("aria-expanded")==="true"','keyboard opens the card');
 await keyboard('Tab');
 assert(await evaluate('document.activeElement.getBoundingClientRect().bottom <= document.querySelector(".entry-overview").getBoundingClientRect().top'));
 assert(await evaluate('[...document.querySelectorAll("[data-card-toggle], [data-entry-add]")].every(button=>button.getBoundingClientRect().height>=44)'));
 const confirmationCount=dialogCount;
 await input(card(0)+' [data-card-allocation]','1');
 await click(card(0)+' [data-card-remove]');
 await wait('document.querySelector("[data-entry-cards]").hidden','single item restored');
 assert.equal(dialogCount,confirmationCount+1);
 assert(await evaluate('document.activeElement.matches("[data-entry-add]")'));
 assert.equal(await evaluate('document.documentElement.scrollWidth'),768);
 console.log('WF2C browser checks passed; screenshots: '+screenshots);
} finally {
 ws?.close();
 browser?.kill();
 await new Promise(done=>server?server.close(done):done());
 sqlite.close();
 auth.restore();
}
