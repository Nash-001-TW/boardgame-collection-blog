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
const screenshots=join(output,'WF1A-screenshots');
await mkdir(screenshots);
const compile=async(contents,platform,format)=>(await build({
 stdin:{contents,resolveDir:process.cwd()},platform,format,bundle:true,write:false,
 ...(platform==='node'?{packages:'external',define:{'import.meta.url':JSON.stringify(import.meta.url),'import.meta.env':'undefined'}}:{}),
})).outputFiles[0].text;
const modules={exports:{}};
new Function('require','module','exports',await compile(`
 export { dashboardPreview, r02Fixture } from './tests/helpers/admin-dashboard-preview.ts';
 export { accessFixture } from './tests/helpers/notbgg-access-fixture.ts';
 export { handleCollectionAdminRequest } from './src/lib/collection-admin-api.ts';
 export { handleCollectionCopiesRequest } from './src/lib/collection-copies-api.ts';
 export { handleBggAdminRequest } from './src/lib/bgg-admin-api.ts';
 export { handleNotBggAdminRequest } from './src/lib/notbgg-admin-api.ts';
`,'node','cjs'))(createRequire(import.meta.url),modules,modules.exports);
const {dashboardPreview,r02Fixture,accessFixture,handleCollectionAdminRequest,
 handleCollectionCopiesRequest,handleBggAdminRequest,handleNotBggAdminRequest}=modules.exports;
const client=await compile(`
 import { initializeCollectionAdmin } from './src/lib/collection-admin-controller.ts';
 import './src/lib/collection-copies-controller.ts';
 document.querySelectorAll('[data-collection-admin]').forEach(initializeCollectionAdmin);
`,'browser','iife');
const {sqlite,db}=r02Fixture();
sqlite.prepare('UPDATE bgg_games SET cache_json=? WHERE bgg_id=900001')
 .run(JSON.stringify({bggId:900001,name:'Synthetic BGG',gameType:'boardgame'}));
let browser, server, ws;
let failExisting=false, loseNotBggResponse=false, loseBggResponse=false, releaseSync;
const requests=[], external=[];
const auth=await accessFixture();
const token=await auth.token();
const bindings={...auth.bindings,DB:db,BGG_API_TOKEN:'wf1-fixture-only',NOTBGG_WRITE_LIMITER:{limit:async()=>({success:true})}};
const render=await dashboardPreview(bindings);
const delay=ms=>new Promise(resolveDelay=>setTimeout(resolveDelay,ms));
const until=async(fn,label)=>{
 for(let i=0;i<220;i++){
  const result=await fn();
  if(result)return result;
  await delay(75);
 }
 throw new Error('Timed out: '+label);
};
try {
 server=createServer(async(req,res)=>{
  try {
   const url=new URL(req.url,'http://'+req.headers.host);
   if(url.pathname==='/wf1.js') return res.writeHead(200,{'Content-Type':'text/javascript'}).end(client);
   const headers=new Headers(req.headers);
   headers.set('Cf-Access-Jwt-Assertion',token);
   const chunks=[];
   for await(const chunk of req) chunks.push(chunk);
   const body=chunks.length?Buffer.concat(chunks):undefined;
   const request=new Request(url,{headers,method:req.method,body});
   const key=headers.get('Idempotency-Key');
   if(key)requests.push({path:url.pathname,key,body:JSON.parse(String(body))});
   let response;
   if(url.pathname==='/api/admin/bgg'){
    response=await handleBggAdminRequest(request,bindings,{sleep:async()=>{},timeoutMs:100,
     fetcher:async(target,options)=>{
      const id=Number(new URL(target).searchParams.get('id'));
      external.push(id);
      if(id===991002||id===991004) return new Response('Missing',{status:404});
      if(id===991003) throw new DOMException('Fixture timeout','TimeoutError');
      if(id===991001) await new Promise(done=>{releaseSync=done;});
      assert(options.signal);
      return new Response(`<items><item id="${id}" type="boardgame"><name type="primary" value="WF1 BGG fixture"/></item></items>`);
     }});
    if(loseBggResponse&&response.ok){
     loseBggResponse=false;
     response=new Response(JSON.stringify({error:{code:'WF1_RESPONSE_UNAVAILABLE'}}),{status:503});
    }
   } else if(url.pathname==='/api/admin/notbgg'){
    response=await handleNotBggAdminRequest(request,bindings);
    if(loseNotBggResponse&&request.method==='POST'&&response.ok){
     loseNotBggResponse=false;
     response=new Response(JSON.stringify({error:{code:'WF1_RESPONSE_UNAVAILABLE'}}),{status:503});
    }
   } else if(url.pathname.startsWith('/api/admin/collection')){
    response=failExisting&&url.searchParams.get('action')==='existing'
     ? new Response('{}',{status:503})
     : url.pathname.endsWith('/copies')?await handleCollectionCopiesRequest(request,bindings)
     : await handleCollectionAdminRequest(request,bindings);
   } else {
    const page=await render(request);
    if(page.status!==200)return res.writeHead(page.status).end(await page.text());
    return res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'})
     .end((await page.text()).replace('</body>','<script src="/wf1.js"></script></body>'));
   }
   res.writeHead(response.status,{'Content-Type':'application/json'}).end(await response.text());
  } catch(error) { res.writeHead(500).end(String(error)); }
 });
 await new Promise(done=>server.listen(0,'127.0.0.1',done));
 const origin='http://127.0.0.1:'+server.address().port;
 const profile=await mkdtemp(join(output,'edge-'));
 const newPath='/admin/collection/new';
 const document=await (await fetch(origin+newPath)).text();
 assert.match(document,/仍要新增另一筆收藏/);
 assert.match(document,/同步並選取/);
 assert.match(document,/value="owned"[^>]*>已收藏/);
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
  pending.set(id,{done,reject});
  ws.send(JSON.stringify({id,method,params}));
 });
 ws.onmessage=event=>{
  const packet=JSON.parse(event.data);
  if(packet.method==='Page.javascriptDialogOpening'){
   dialogCount++;
   void call('Page.handleJavaScriptDialog',{accept:true});
  }
  const entry=pending.get(packet.id);
  if(!entry)return;
  pending.delete(packet.id);
  if(packet.error)entry.reject(new Error(JSON.stringify(packet.error)));else entry.done(packet.result);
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
 const capture=async name=>{
  const {cssContentSize:{width,height}}=await call('Page.getLayoutMetrics');
  const {data}=await call('Page.captureScreenshot',{
   format:'png',captureBeyondViewport:true,clip:{x:0,y:0,width,height,scale:1},
  });
  await writeFile(join(screenshots,name+'.png'),Buffer.from(data,'base64'));
 };
 const click=selector=>evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
 const input=(selector,value)=>evaluate(`(()=>{
  const field=document.querySelector(${JSON.stringify(selector)});
  field.value=${JSON.stringify(value)};
  field.dispatchEvent(new Event('input',{bubbles:true}));
  field.dispatchEvent(new Event('change',{bubbles:true}));
 })()`);
 const submit=selector=>evaluate(`document.querySelector(${JSON.stringify(selector)}).requestSubmit()`);
 const status=text=>wait(`document.querySelector('[data-admin-status]').textContent.includes(${JSON.stringify(text)})`,text);
 const selected=id=>status('BGG:'+id);
 const acquisition='[name=acquisitionStatus]', copy='[name=createCopy]';
 await call('Page.enable');
 for(const [language,width] of [['zh-TW',1280],['zh-TW',768],['zh-TW',375],['en',1280],['en',768],['en',375]]){
  await viewport(width);
  await open(newPath+'?lang='+language);
  assert(await evaluate(`document.documentElement.scrollWidth<=innerWidth`));
  assert(await evaluate(`document.querySelector('[data-save]').getBoundingClientRect().height>=44`));
  const optionLabels=await evaluate(`Object.fromEntries([...document.querySelectorAll('[name=acquisitionStatus] option')].map(o=>[o.value,o.textContent]))`);
  assert.deepEqual(optionLabels, language==='en'
   ? {owned:'Owned',preordered:'Preordered',wishlist:'Wishlist',not_owned:'Not owned',sold:'Sold',gifted_away:'Gifted away',unknown:'Unknown'}
   : {owned:'已收藏',preordered:'預購中',wishlist:'願望清單',not_owned:'未收藏',sold:'已售出',gifted_away:'已贈出',unknown:'未知'});
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-scope] option')].map(o=>[o.value,o.textContent])`),
   language==='en'?[['production','Production'],['test','Test']]:[['production','正式'],['test','測試']]);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-notbgg-create] [name=type] option')].map(o=>[o.value,o.textContent])`),
   language==='en'?[['boardgame','Base game'],['boardgameexpansion','Expansion'],['boardgameaccessory','Accessory']]
    :[['boardgame','本體'],['boardgameexpansion','擴充'],['boardgameaccessory','配件']]);
  assert.equal(await evaluate(`document.querySelector('[name=seal]').value`),'');
  assert.equal(await evaluate(`Array.from(document.querySelector('[name=seal]').options,x=>x.value).join(',')`),',unknown,sealed,unsealed');
  await evaluate(`document.querySelector('[data-picker-form] input').focus()`);
  await call('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  await call('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  assert(await evaluate(`document.activeElement.matches('[data-picker-form] button')`));
  if(language==='zh-TW'||width===1280)await capture('new-'+language+'-'+width);
  if(language==='zh-TW'&&width!==768){
   await input(acquisition,'preordered');
   assert(await evaluate(`!document.querySelector('[name=createCopy]').checked && document.querySelector('[data-create-condition]').disabled`));
   await capture('preordered-'+width);
  }
 }
 await viewport(1280);
 await open(newPath);
 for(const state of ['preordered','wishlist','not_owned','sold','gifted_away']){
  await input(acquisition,'owned');
  assert.equal(await evaluate(`document.querySelector('${copy}').checked`),true);
  await input(acquisition,state);
  await input(acquisition,'unknown');
  assert.equal(await evaluate(`document.querySelector('${copy}').checked`),false);
 }
 // Held-copy notice: only for a checked copy in a status that is normally not in hand.
 const notice=()=>evaluate(`(()=>{const n=document.querySelector('[data-copy-held-notice]');return !n.hidden&&n.getBoundingClientRect().height>0;})()`);
 await open(newPath);
 await input('[name=displayName]','Notice keeps input');
 assert.equal(await notice(),false); // owned with a copy
 await click('[name=wishlist]');
 assert.equal(await notice(),false); // owned with the wishlist flag
 await input(acquisition,'preordered');
 assert.equal(await notice(),false); // preordered, copy cleared automatically
 await click(copy);
 assert.equal(await notice(),true);
 for(const [state,expected] of [['wishlist',true],['not_owned',true],['sold',false],['gifted_away',false],['unknown',false],['owned',false],['preordered',true]]){
  await input(acquisition,state);
  assert.equal(await evaluate(`document.querySelector('${copy}').checked`),true,'manual choice kept for '+state);
  assert.equal(await notice(),expected,state);
 }
 assert.equal(await evaluate(`document.querySelector('[data-save]').disabled`),false);
 assert.equal(await evaluate(`document.querySelector('[name=displayName]').value`),'Notice keeps input');
 for(const width of [1280,375]){
  await viewport(width);
  assert(await evaluate(`document.documentElement.scrollWidth<=innerWidth`));
  await capture('preordered-copy-notice-'+width);
 }
 await viewport(1280);
 await click(copy);
 assert.equal(await notice(),false); // clearing the copy hides it at once
 await open(newPath+'?lang=en');
 await input(acquisition,'not_owned');await click(copy);
 assert.equal(await notice(),true);
 assert(!/[一-鿿]/.test(await evaluate(`document.querySelector('[data-copy-held-notice]').textContent`)));
 await capture('copy-notice-en-1280');
 await open(newPath);
 await click(copy);
 await click(copy);
 await input(acquisition,'preordered');
 assert.equal(await evaluate(`document.querySelector('${copy}').checked`),true);
 await input('[name=displayName]','My custom collection name');
 await input('[data-picker-form] input','BGG:900001');
 await submit('[data-picker-form]');
 await wait(`document.querySelector('[data-game-results] button')`,'search result');
 await click('[data-game-results] button');
 await wait(`!document.querySelector('[data-existing-override]').hidden`,'existing collection');
 assert(await evaluate(`document.querySelector('[data-save]').disabled`));
 await capture('existing-1280');
 await viewport(375);
 await capture('existing-375');
 const copiesPath=await evaluate(`document.querySelector('[data-existing-items] a').getAttribute('href')`);
 await click('[data-existing-override]');
 assert(await evaluate(`!document.querySelector('[data-save]').disabled`));
 failExisting=true;
 await click('[data-game-results] button');
 await wait(`document.querySelector('[data-existing-status]').textContent.includes('無法確認')`,'existing lookup failure');
 assert(await evaluate(`!document.querySelector('[data-save]').disabled`));
 failExisting=false;
 for(const width of [1280,375]){
  await viewport(width);
  await open(copiesPath);
  assert(await evaluate(`document.querySelector('#copy-create').open && document.querySelector('#copy-create [name=seal]').required`));
  assert(await evaluate(`document.documentElement.scrollWidth<=innerWidth`));
  await capture('copy-'+width);
 }
 await viewport(1280);
 await open(copiesPath.replace('lang=zh-TW','lang=en'));
 await capture('copy-en-1280');
 await open(newPath);
 await input('[name=displayName]','My custom collection name');
 await click('[data-add-game] summary');
 const bgg='[data-bgg-create]', bggId='[name=bggId]';
 await input(bggId,'0');await submit(bgg);await status('有效');
 assert.equal(external.length,0);
 await input(bggId,'991001');await submit(bgg);
 await status('正在同步');
 await until(()=>releaseSync,'fake BGG request');
 await capture('bgg-syncing-1280');
 await viewport(375);await capture('bgg-syncing-375');
 await submit(bgg);
 releaseSync();
 await selected(991001);
 await submit(bgg);
 await selected(991001);
 assert.equal(external.filter(id=>id===991001).length,1);
 await input(bggId,'991002');await submit(bgg);await status('忙碌');
 sqlite.exec('UPDATE v2_bgg_sync_gate SET next_allowed=0');
 await submit(bgg);await status('BGG_HTTP_404');
 await capture('bgg-failed-375');await viewport(1280);await capture('bgg-failed-1280');
 // Right after the failure the server gate still refuses: busy keeps the new key and fetches nothing.
 await submit(bgg);await status('忙碌');
 sqlite.exec('UPDATE v2_bgg_sync_gate SET next_allowed=0');
 await submit(bgg);await status('BGG_HTTP_404');
 const failed=requests.filter(record=>record.body.ids?.[0]===991002);
 assert.equal(failed.length,4);
 assert.equal(failed[0].key,failed[1].key); // busy keeps the key
 assert.notEqual(failed[1].key,failed[2].key); // a recorded failure ends it
 assert.equal(failed[2].key,failed[3].key);
 assert.equal(external.filter(id=>id===991002).length,2);
 // A lost response keeps the key, so the retry replays the stored result without fetching again.
 sqlite.exec('UPDATE v2_bgg_sync_gate SET next_allowed=0');
 loseBggResponse=true;
 await input(bggId,'991004');await submit(bgg);await status('WF1_RESPONSE_UNAVAILABLE');
 await submit(bgg);await status('BGG_HTTP_404');
 const lost=requests.filter(record=>record.body.ids?.[0]===991004);
 assert.equal(lost.length,2);
 assert.equal(lost[0].key,lost[1].key);
 assert.equal(external.filter(id=>id===991004).length,1);
 sqlite.exec('UPDATE v2_bgg_sync_gate SET next_allowed=0');
 await input(bggId,'991003');await submit(bgg);await status('BGG_TIMEOUT');
 assert.equal(requests.filter(record=>record.body.ids?.[0]===991003).length,1);
 assert.equal(external.filter(id=>id===991003).length,2); // Existing server retries an upstream timeout.
 assert.equal(await evaluate(`document.querySelector('[name=displayName]').value`),'My custom collection name');
 const notBgg='[data-notbgg-create]', notBggName=notBgg+' [name=name]';
 await input(notBggName,' ');await submit(notBgg);await status('請輸入遊戲名稱');
 await input(notBggName,'WF1 accessory');
 await input(notBgg+' [name=type]','boardgameaccessory');
 await submit(notBgg);await status('必須填寫分類');
 assert(await evaluate(`!document.querySelector('[data-notbgg-accessory]').hidden`));
 await input(notBgg+' [name=type]','boardgame');
 await input(notBggName,'WF1 standalone fixture');await submit(notBgg);await status('NotBGG:');
 await wait(`!document.querySelector('[data-notbgg-edit]').hidden`,'NotBGG edit link');
 await input(notBggName,'wf1 STANDALONE fixture');await submit(notBgg);
 await wait(`!document.querySelector('[data-notbgg-duplicate]').hidden`,'same-name NotBGG prompt');
 loseNotBggResponse=true;
 await submit(notBgg);await status('WF1_RESPONSE_UNAVAILABLE');
 await submit(notBgg);await status('NotBGG:');
 const creates=requests.filter(record=>record.path==='/api/admin/notbgg'&&record.body.name==='wf1 STANDALONE fixture');
 assert.equal(creates.length,2);
 assert.equal(creates[0].key,creates[1].key);
 assert.equal(sqlite.prepare('SELECT count(*) AS n FROM notbgg_games WHERE name=?').get('wf1 STANDALONE fixture').n,1);
 assert.equal(await evaluate(`document.querySelector('[name=displayName]').value`),'My custom collection name');
 await input(acquisition,'preordered');
 await click(copy);
 assert.equal(await notice(),true); // the notice does not block saving
 await input('[name=seal]','sealed');
 await input('[name=trade]','new');
 await submit('[data-collection-form]');
 await wait(`document.querySelector('[data-detail-header] h1')?.textContent==='My custom collection name'`,'new collection detail');
 const saved=sqlite.prepare(`SELECT p.seal_status,p.trade_condition,c.acquisition_status FROM v2_owned_copies p
  JOIN v2_collection_items c ON c.id=p.collection_item_id WHERE c.display_name=?`).get('My custom collection name');
 assert.deepEqual({...saved},{seal_status:'sealed',trade_condition:'new',acquisition_status:'preordered'});
 console.log('V01/V03/V04/V06/V07/V08/V09/V10 browser checks passed. Before-unload dialogs observed:',dialogCount);
} finally {
 releaseSync?.();
 ws?.close();
 browser?.kill();
 server?.close();
 sqlite.close();
}
