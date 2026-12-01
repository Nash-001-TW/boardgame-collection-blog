import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { build } from 'esbuild';

assert(process.argv[2], 'Supply a new output directory outside the repository');
const output=resolve(process.argv[2]);
const fromRepo=relative(process.cwd(),output);
assert(fromRepo.startsWith('..')||isAbsolute(fromRepo));
assert.equal(process.env.D1_A3_EDGE_LOCAL_TEST_MODE,'1');
await mkdir(output);

const compile=async(contents,platform,format)=>(await build({
 stdin:{contents,resolveDir:process.cwd()},platform,format,bundle:true,write:false,
 ...(platform==='node'?{packages:'external',define:{'import.meta.url':JSON.stringify(import.meta.url),'import.meta.env':'undefined'}}:{}),
})).outputFiles[0].text;
const module={exports:{}};
new Function('require','module','exports',await compile(`
 export { dashboardPreview, r02Fixture } from './tests/helpers/admin-dashboard-preview.ts';
 export { accessFixture } from './tests/helpers/notbgg-access-fixture.ts';
 export { handleCollectionAdminRequest } from './src/lib/collection-admin-api.ts';
`,'node','cjs'))(createRequire(import.meta.url),module,module.exports);
const {dashboardPreview,r02Fixture,accessFixture,handleCollectionAdminRequest}=module.exports;
const client=await compile(`
 import { initializeCollectionAdmin } from './src/lib/collection-admin-controller.ts';
 // The component script is bundled by Astro; run the same rule here.
 if (matchMedia('(max-width: 600px)').matches) for (const list of document.querySelectorAll('[data-progress-copies]')) list.open = false;
 document.querySelectorAll('[data-collection-admin]').forEach(initializeCollectionAdmin);
`,'browser','iife');
const {sqlite,db}=r02Fixture();
sqlite.exec(`
 UPDATE bgg_games SET cache_json='{"bggId":900001,"name":"Synthetic BGG","gameType":"boardgame"}' WHERE bgg_id=900001;
 UPDATE v2_owned_copies SET seal_status='sealed',language_code='zh-TW',edition='第一版' WHERE id=1;
 INSERT INTO v2_owned_copies(id,collection_item_id,inventory_status) VALUES (5,1,'gifted_away'),(6,1,'lost'),(7,1,'unknown');
 INSERT INTO v2_component_definitions(collection_item_id,component_name,physical_creation_token) VALUES (10,'Cards','wf1b-fixture');
 INSERT INTO v2_sleeve_sizes(id,width_tenth_mm,height_tenth_mm) VALUES (1,630,880);
 INSERT INTO v2_sleeve_requirements(collection_item_id,size_id,quantity_sheets) VALUES (1,1,20);
`);
for(let i=1;i<=15;i++){
 sqlite.prepare("INSERT INTO v2_owned_copies(id,collection_item_id,seal_status) VALUES (?,10,?)").run(100+i,i<=10?'sealed':'unsealed');
}
let failed=false, browser, ws;
const batch=db.batch.bind(db);
db.batch=async statements=>{
 if(failed && statements.length===8) throw new Error('Synthetic progress read failure');
 return batch(statements);
};
const auth=await accessFixture();
const jwt=await auth.token();
const bindings={...auth.bindings,DB:db};
const render=await dashboardPreview(bindings);
const requests=[];
const server=createServer(async(req,res)=>{
 try {
  const url=new URL(req.url,'http://'+req.headers.host);
  if(url.pathname==='/wf1b.js') return res.writeHead(200,{'Content-Type':'text/javascript'}).end(client);
  const headers=new Headers(req.headers);
  headers.set('Cf-Access-Jwt-Assertion',jwt);
  const chunks=[];
  for await(const chunk of req) chunks.push(chunk);
  const body=chunks.length?Buffer.concat(chunks):undefined;
  const request=new Request(url,{headers,method:req.method,body});
  if(url.pathname.startsWith('/api/admin/collection')) {
   if(body) requests.push(JSON.parse(String(body)));
   const response=await handleCollectionAdminRequest(request,bindings);
   return res.writeHead(response.status,{'Content-Type':'application/json'}).end(await response.text());
  }
  const response=await render(request);
  res.writeHead(response.status,{'Content-Type':'text/html; charset=utf-8'})
   .end((await response.text()).replace('</body>','<script src="/wf1b.js"></script></body>'));
 } catch(error) {
  res.writeHead(500).end(error instanceof Error?error.message:String(error));
 }
});
const until=async(check,label)=>{
 for(let index=0;index<200;index++){
  const result=await check();
  if(result)return result;
  await new Promise(done=>setTimeout(done,75));
 }
 throw new Error('Timed out: '+label);
};
try {
 await new Promise(done=>server.listen(0,'127.0.0.1',done));
 const origin='http://127.0.0.1:'+server.address().port;
 const profile=await mkdtemp(join(output,'edge-'));
 browser=spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',[
  '--headless=new','--no-sandbox','--disable-gpu','--no-first-run','--disable-background-networking',
  '--disable-component-update','--disable-sync','--disable-extensions','--proxy-server=http://127.0.0.1:9',
  '--proxy-bypass-list=127.0.0.1;localhost','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank',
 ],{windowsHide:true,stdio:'ignore'});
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
 let sequence=0,dialogs=0;
 const pending=new Map();
 const call=(method,params={})=>new Promise((done,reject)=>{
  const id=++sequence;
  pending.set(id,{done,reject});
  ws.send(JSON.stringify({id,method,params}));
 });
 ws.onmessage=event=>{
  const packet=JSON.parse(event.data);
  if(packet.method==='Page.javascriptDialogOpening'){
   dialogs++;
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
 const open=async path=>{
  await call('Page.navigate',{url:origin+path});
  await until(()=>evaluate(`location.href===${JSON.stringify(origin+path)} && document.readyState==='complete'`),path);
 };
 const capture=async(name,width)=>{
  const {cssContentSize:{height}}=await call('Page.getLayoutMetrics');
  const {data}=await call('Page.captureScreenshot',{
   format:'png',captureBeyondViewport:true,clip:{x:0,y:0,width,height,scale:1},
  });
  const png=Buffer.from(data,'base64');
  assert.equal(png.readUInt32BE(16),width);
  await writeFile(join(output,name+'.png'),png);
 };
 await call('Page.enable');
 const base='/admin/collection/';
 const tabs=['','/copies','/components','/sleeves','/purchases'];
 const existingText=[
  '管理收藏組合關係','每份實際收藏可分別記錄語言與版本',
  '沒有可清點的在藏未封膜副本','建立需求與關聯不扣庫存','在採購管理開啟',
 ];
 for(const [lang,width] of [['zh-TW',1280],['zh-TW',768],['zh-TW',375],['en',1280],['en',768],['en',375]]){
  await call('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});
  let stages;
  for(const [index,tab] of tabs.entries()){
   await open(base+'1'+tab+'?lang='+lang);
   const state=await evaluate(`({
    stages:[...document.querySelectorAll('[data-stage]')].map(el=>[el.dataset.stage,el.dataset.state,el.textContent]),
    action:document.querySelector('[data-progress-primary]')?.getAttribute('href'),
    overflow:document.documentElement.scrollWidth>document.documentElement.clientWidth,
    height:document.querySelector('[data-progress-primary]')?.getBoundingClientRect().height,
    text:document.body.textContent
   })`);
   assert.equal(state.stages.length,7);
   const signature=[state.stages,state.action];
   if(stages)assert.deepEqual(signature,stages);
   stages=signature;
   // Copy 1 and 2 are held, so only the details tab on a wide screen starts open.
   assert.equal(await evaluate("document.querySelector('[data-progress-copies]').open"),index===0&&width>600,tab+width);
   assert.equal(await evaluate("document.querySelectorAll('[data-progress-copies] h3').length"),2);
   assert.match(await evaluate("document.querySelector('[data-progress-copies] summary').textContent"),lang==='en'?/1 in collection · 1 on loan · 4 other/:/在藏 1 份 · 借出 1 份 · 其他狀態 4 份/);
   assert(await evaluate("document.querySelector('[data-progress-why]').textContent.length>5"));
   assert.equal(await evaluate("[...document.querySelectorAll('[data-stage]')].every(el=>el.querySelector('svg')&&el.scrollWidth<=el.clientWidth)"),true,'stage fits');
   assert.equal(state.overflow,false,tab);
   assert(state.height>=44,tab);
   if(lang==='zh-TW')assert(state.text.includes(existingText[index]),tab);
   if(tab==='/components'){
    for(const label of lang==='en'?['Sealed','On loan','Sold','Gifted away','Lost','Status unknown']:['未拆封','借出中','已售出','已送出','遺失','狀態未知']){
     assert(state.text.includes(label),label);
    }
    assert.equal(await evaluate("document.querySelectorAll('.physical-manager a[href*=\"#copy-\"]').length"),6);
   }
   if(tab==='/purchases'){
    assert.equal(await evaluate("document.querySelectorAll('.admin-collection-purchases img').length"),0);
    assert.equal(await evaluate("[...document.querySelectorAll('.admin-collection-purchases nav')].length"),0);
   }
   if(tab==='/sleeves'){
    await evaluate("document.querySelectorAll('[data-size-group], [data-requirement]').forEach(el=>el.open=true)");
    assert(await evaluate("document.querySelector('[data-apply-reason=product]')?.getBoundingClientRect().height>0"));
   }
   if((lang==='zh-TW'&&width!==768)||(lang==='en'&&width===1280))await capture((tab.slice(1)||'details')+'-'+lang+'-'+width,width);
  }
 }
 await call('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
 await open(base+'10');
 assert.equal(await evaluate("document.querySelectorAll('[data-progress-copy]').length"),10);
 assert.match(await evaluate("document.querySelector('[data-progress-primary]').href"),/copy=111/);
 assert.equal(await evaluate("document.querySelector('[data-progress-copies]').open"),false);
 await capture('many-copies-1280',1280);
 await evaluate("document.querySelector('[data-progress-copies]').open=true");
 await capture('many-copies-open-1280',1280);
 await call('Emulation.setDeviceMetricsOverride',{width:375,height:900,deviceScaleFactor:1,mobile:false});
 // Reload: the list was opened by hand above, and phones must start with it closed.
 await open(base+'10');
 assert.equal(await evaluate("document.querySelector('[data-progress-copies]').open"),false);
 await capture('many-copies-375',375);
 failed=true;
 await open(base+'1');
 assert.match(await evaluate("document.querySelector('[data-collection-progress]').textContent"),/無法取得/);
 await capture('unavailable-375',375);
 await call('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
 await capture('unavailable-1280',1280);
 failed=false;
 await open(base+'3/components');
 assert.match(await evaluate("document.querySelector('.physical-manager').textContent"),/收藏沒有副本/);
 await open(base+'new');
 assert.equal(await evaluate("document.querySelector('[data-other-information]').open"),false);
 await capture('new-collapsed-1280',1280);
 await call('Emulation.setDeviceMetricsOverride',{width:375,height:900,deviceScaleFactor:1,mobile:false});
 await capture('new-collapsed-375',375);
 const change=(selector,value)=>evaluate(`(()=>{
  const field=document.querySelector(${JSON.stringify(selector)});
  field.value=${JSON.stringify(value)};
  field.dispatchEvent(new Event('input',{bubbles:true}));
  field.dispatchEvent(new Event('change',{bubbles:true}));
 })()`);
 const click=selector=>evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
 const selectExisting=async()=>{
  await change('[data-picker-form] input','BGG:900001');
  await click('[data-picker-form] button');
  await until(()=>evaluate("Boolean(document.querySelector('[data-game-results] button'))"),'game search');
  await click('[data-game-results] button');
  await until(()=>evaluate("!document.querySelector('[data-save-lock]').hidden"),'save lock');
 };
 await selectExisting();
 assert.equal(await evaluate("document.querySelector('[data-save]').getAttribute('aria-describedby')"),'collection-save-lock');
 assert.match(await evaluate("document.querySelector('[data-existing-items]').textContent"),/zh-TW \/ 第一版 × 1/);
 assert.match(await evaluate("document.querySelector('[data-existing-items]').textContent"),/持有副本 2 份 · 全部紀錄 6 份/);
 assert.match(await evaluate("document.querySelector('[data-existing-items]').textContent"),/未填語言／版本 × 5/);
 for(const [lang,width] of [['zh-TW',1280],['zh-TW',375]]) {
  await call('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});
  await capture('new-locked-'+lang+'-'+width,width);
 }
 await click('[data-existing-override]');
 assert.equal(await evaluate("document.querySelector('[data-save-lock]').hidden"),true);
 await change('[name=acquisitionStatus]','preordered');
 assert.equal(await evaluate("document.querySelector('[name=createCopy]').checked"),false);
 await click('[name=createCopy]');
 assert.equal(await evaluate("document.querySelector('[data-copy-held-notice]').hidden"),false);
 await click('[name=createCopy]');
 await change('[name=personalRating]','11');
 await click('[data-save]');
 assert.equal(await evaluate("document.activeElement.name"),'personalRating');
 assert.equal(await evaluate("document.querySelector('[data-other-information]').open"),true);
 await change('[name=personalRating]','8');
 await change('[name=comment]','Fixture comment');
 await click('[data-other-information] summary');
 await click('[data-save]');
 const submitted=await until(()=>requests.find(request=>request.data?.personalRating===8),'collection payload');
 assert.deepEqual(submitted,{
  ref:{source:'bgg',bggId:900001},createCopy:false,
  data:{displayName:'Synthetic BGG',acquisitionStatus:'preordered',personalRating:8,playCount:null,
   comment:'Fixture comment',storageNotes:null,sleeveNotes:null,accessoryNotes:null,language:null,edition:null,wishlist:false},
 });
 await open(base+'new?lang=en');
 await call('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
 await capture('new-collapsed-en-1280',1280);
 await selectExisting();
 await capture('new-locked-en-1280',1280);
 await change('[data-picker-form] input','unsaved');
 // Activate the document with a real key event so Edge can show beforeunload.
 await call('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
 await call('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
 await open(base+'1?lang=en');
 assert(dialogs>0);
 await open('/admin/purchases?new=1&lang=en');
 assert.deepEqual(await evaluate(`[...document.querySelector('[name=status]').options].map(option=>
  [option.value,option.textContent.includes('Included in cost')])`),
  [['open',false],['paid',true],['partially_received',true],['completed',true],['cancelled',false]]);
 await open('/admin/sleeves?view=requirements&lang=en');
 assert.deepEqual(await evaluate(`[...document.querySelector('[name=scope]').options].map(option=>[option.value,option.textContent])`),
  [['production','Production'],['test','Test']]);
 console.log('WF1-B browser assertions passed');
} finally {
 ws?.close();
 browser?.kill();
 server.close();
 sqlite.close();
}
