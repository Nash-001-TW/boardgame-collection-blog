import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';

const compile = async (contents, platform) => (await build({
 stdin:{contents,resolveDir:process.cwd()}, platform, bundle:true, write:false,
 ...(platform === 'node' ? {format:'cjs', packages:'external',
  define:{'import.meta.url':JSON.stringify(import.meta.url),'import.meta.env':'undefined'}} : {format:'iife'}),
})).outputFiles[0].text;
const harness = {exports:{}};
new Function('require','module','exports',await compile(`
 export {dashboardPreview,r02Fixture} from './tests/helpers/admin-dashboard-preview.ts';
 export {accessFixture} from './tests/helpers/notbgg-access-fixture.ts';
 export {handleCollectionAdminRequest} from './src/lib/collection-admin-api.ts';
 export {handleComponentPhotoRead} from './src/lib/component-photo-api.ts';
`,'node'))(createRequire(import.meta.url),harness,harness.exports);
const {dashboardPreview,r02Fixture,accessFixture,handleCollectionAdminRequest,handleComponentPhotoRead} = harness.exports;
const client = await compile(`
 import {initializeCollectionAdmin} from './src/lib/collection-admin-controller.ts';
 import {initializeCollectionRelink} from './src/lib/collection-relink-controller.ts';
 import {watchCollectionCover} from './src/lib/collection-cover.ts';
 document.querySelectorAll('[data-collection-admin]').forEach(initializeCollectionAdmin);
 for (const header of document.querySelectorAll('[data-relink-id]')) {
  if (!header.closest('[data-collection-admin]')) initializeCollectionRelink(header);
 }
 for (const img of document.querySelectorAll('.admin-detail-cover img')) {
  watchCollectionCover(img, () => img.parentElement?.remove());
 }
`,'browser');

const {db,sqlite} = r02Fixture();
const key = id => '00000000-0000-4000-8000-' + String(id).padStart(12,'0');
const photoPath = '/api/admin/collection/component-photos/';
const artwork = await readFile('public/images/admin/fn-collection.webp');
const thumbnails = [];
const metrics = {game:0, requests:0, d1:0, r2:0, bytes:0};
let failure = 0;
const prepare = db.prepare.bind(db);
db.prepare = sql => {
 if (sql.includes('SELECT p.content_type FROM v2_component_photos')) metrics.d1++;
 return prepare(sql);
};
const auth = await accessFixture();
const token = await auth.token();
const bindings = {...auth.bindings,DB:db,NOTBGG_WRITE_LIMITER:{limit:async () => ({success:true})},COMPONENT_PHOTOS:{get:async value => {
 metrics.r2++;
 if (failure === 503 && value === key(3)) return null;
 const bytes = thumbnails[Number(value.slice(-3)) % 3];
 return {body:new Response(bytes).body};
}}};
const render = await dashboardPreview(bindings);
const server = createServer(async (req,res) => {
 try {
  const url = new URL(req.url,'http://' + req.headers.host);
  if (url.pathname === '/cover-client.js') return res.writeHead(200,{'Content-Type':'text/javascript'}).end(client);
  if (url.pathname === '/game.webp' || url.pathname === '/broken.webp') {
   metrics.game++;
   if (url.pathname === '/broken.webp') return res.writeHead(404).end();
   metrics.bytes += artwork.length;
   return res.writeHead(200,{'Content-Type':'image/webp','Cache-Control':'no-store'}).end(artwork);
  }
  const headers = new Headers(req.headers);
  headers.set('Cf-Access-Jwt-Assertion',token);
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const request = new Request(url,{method:req.method,headers,body:chunks.length ? Buffer.concat(chunks) : undefined});
  if (url.pathname.startsWith(photoPath)) {
   metrics.requests++;
   const photoBindings = failure === 404 && url.pathname.endsWith(key(3))
    ? {...bindings,DB:{prepare:() => ({bind:() => ({first:async () => {metrics.d1++; return null;}})})}}
    : bindings;
   const response = await handleComponentPhotoRead(request,photoBindings,url.pathname.slice(photoPath.length),true);
   const bytes = Buffer.from(await response.arrayBuffer());
   metrics.bytes += bytes.length;
   return res.writeHead(response.status,Object.fromEntries(response.headers)).end(bytes);
  }
  if (url.pathname.startsWith('/api/admin/collection')) {
   const response = await handleCollectionAdminRequest(request,bindings);
   const body = await response.text();
   if (!response.ok) console.error('Synthetic collection API',req.method,url.pathname,response.status,body);
   return res.writeHead(response.status,Object.fromEntries(response.headers)).end(body);
  }
  const response = await render(request);
  res.writeHead(response.status,{'Content-Type':'text/html; charset=utf-8'})
   .end((await response.text()).replace('</body>','<script src="/cover-client.js"></script></body>'));
 } catch (error) {
  res.writeHead(500).end(String(error));
 }
});

let edge, socket;
async function until(check, label) {
 for (let attempt=0; attempt<200; attempt++) {
  const result = await check();
  if (result) return result;
  await new Promise(resolve => setTimeout(resolve,75));
 }
 throw new Error('Timed out: ' + label);
}

try {
 await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
 const origin = 'http://127.0.0.1:' + server.address().port;
 const update = sqlite.prepare("UPDATE bgg_games SET cache_json=json_set(cache_json,'$.thumbnail',?) WHERE bgg_id=?");
 update.run(origin+'/game.webp',900001);
 update.run(origin+'/broken.webp',900002);
 sqlite.exec(`
  UPDATE bgg_games SET cache_json=json_set(cache_json,'$.bggId',bgg_id,'$.name',name,'$.gameType','boardgame') WHERE bgg_id=900001;
  INSERT INTO notbgg_game_revisions(seq,revision,snapshot_json,actor) VALUES (1,2,'{}','fixture');
  UPDATE notbgg_games SET image_url=NULL, revision=revision+1 WHERE seq=1;
  WITH RECURSIVE ids(id) AS (SELECT 53 UNION ALL SELECT id+1 FROM ids WHERE id<130)
   INSERT INTO v2_collection_items(id,game_id,display_name) SELECT id,2,'Cover ' || id FROM ids;
  INSERT INTO v2_component_definitions(id,collection_item_id,component_name)
   SELECT id,id,'Cards' FROM v2_collection_items WHERE id IN (3,4,5,10,11) OR id>=20;
 `);
 const insert = sqlite.prepare(`INSERT INTO v2_component_photos
  (definition_id,object_key,thumb_key,content_type,width,height,byte_size,is_public)
  VALUES (?,?,?,'image/webp',1,1,1,0)`);
 for (const {id} of sqlite.prepare('SELECT id FROM v2_component_definitions').all()) insert.run(id,key(id+1000),key(id));
 const unauthorized = await handleComponentPhotoRead(new Request(origin+photoPath+key(3)),bindings,key(3),true);
 assert.equal(unauthorized.status,401);
 const profile = await mkdtemp(join(tmpdir(),'cover-edge-'));
 edge = spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',[
  '--headless=new','--no-sandbox','--disable-gpu','--no-first-run','--disable-background-networking',
  '--disable-component-update','--disable-sync','--disable-extensions','--proxy-server=http://127.0.0.1:9',
  '--proxy-bypass-list=127.0.0.1;localhost','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank',
 ],{windowsHide:true,stdio:'ignore'});
 let launchError;
 edge.once('error',error => {launchError=error;});
 const port = await until(async () => {
  if (launchError) throw launchError;
  if (edge.exitCode !== null) throw new Error('Edge exited ' + edge.exitCode);
  try {return Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);}
  catch {return 0;}
 },'Edge debug port');
 const target = await (await fetch('http://127.0.0.1:'+port+'/json/new?about:blank',{method:'PUT'})).json();
 socket = new WebSocket(target.webSocketDebuggerUrl);
 await new Promise((resolve,reject) => {
  socket.addEventListener('open',resolve,{once:true});
  socket.addEventListener('error',reject,{once:true});
 });
 let sequence = 0;
 const pending = new Map();
 const call = (method,params={}) => new Promise((resolve,reject) => {
  const id = ++sequence;
  pending.set(id,{resolve,reject});
  socket.send(JSON.stringify({id,method,params}));
 });
 socket.onmessage = event => {
  const {id,result,error} = JSON.parse(event.data);
  const entry = pending.get(id);
  if (!entry) return;
  pending.delete(id);
  if (error) entry.reject(new Error(error.message)); else entry.resolve(result);
 };
 const evaluate = async expression => {
  const result = await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  return result.result.value;
 };
 const open = async path => {
  await call('Page.navigate',{url:origin+path});
  await until(() => evaluate(`location.href===${JSON.stringify(origin+path)} && document.readyState==='complete'`),path);
 };
 const viewport = width => call('Emulation.setDeviceMetricsOverride',{width,height:820,deviceScaleFactor:1,mobile:false});
 const screenshotDir = 'docs/COVER-screenshots';
 const capture = async (name,width) => {
  const {cssContentSize:{height}} = await call('Page.getLayoutMetrics');
  const {data} = await call('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,
   clip:{x:0,y:0,width,height,scale:1}});
  await mkdir(screenshotDir,{recursive:true});
  await writeFile(join(screenshotDir,name+'.png'),Buffer.from(data,'base64'));
 };
 const collection = '/admin/collection';
 const list = (lang,limit=20,view='records') => collection+`?page=1&sort=id&limit=${limit}&lang=${lang}&view=${view}`;
 const sel = (id,child) => `document.querySelector('[data-collection-id="${id}"] ${child}')`;
 const ready = (id,child) => until(() => evaluate(`Boolean(${sel(id,child)})`),`list row ${id} ${child}`);
 const label = '.admin-collection-cover-label';
 const fit = async selector => assert.equal(await evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(selector)})).objectFit`),'contain');
 await call('Page.enable');
 await viewport(1280);
 await open('/game.webp');
 for (const [width,height] of [[96,144],[144,96],[120,120]]) {
  const thumbnail = await evaluate(`(async () => {
   const image = document.querySelector('img');
   await image.decode();
   const canvas = document.createElement('canvas');
   canvas.width = ${width}; canvas.height = ${height};
   const ctx = canvas.getContext('2d');
   ctx.fillStyle = '#f3eee8'; ctx.fillRect(0,0,canvas.width,canvas.height);
   const side = Math.min(canvas.width,canvas.height);
   ctx.drawImage(image,(canvas.width-side)/2,(canvas.height-side)/2,side,side);
   return canvas.toDataURL('image/webp',0.85).split(',')[1];
  })()`);
  thumbnails.push(Buffer.from(thumbnail,'base64'));
 }
 // Compare initial requests before full-page capture, which can activate additional lazy images.
 for (const limit of [20,100]) {
  for (const baseline of [true,false]) {
   sqlite.exec(`UPDATE v2_component_photos SET thumb_key=replace(thumb_key,${baseline ? "'00000000','disabled'" : "'disabled','00000000'"})`);
   for (const metric of Object.keys(metrics)) metrics[metric]=0;
   await open(list('zh-TW',limit)+'&baseline='+baseline);
   await ready(3,baseline ? '.admin-r02-cover' : label);
   await until(() => evaluate(`${sel(1,'img')}?.naturalWidth > 0 && !${sel(4,'img')}
    && ${baseline ? 'true' : sel(3,'img')+'?.naturalWidth > 0'}`),'initial images');
   await new Promise(resolve => setTimeout(resolve,500));
   console.log(JSON.stringify({limit,baseline,...metrics}));
   assert.equal(metrics.game,2,'the failed game image is requested once');
   if (!baseline) {
    assert.equal(metrics.requests,metrics.r2);
    assert.equal(metrics.requests,metrics.d1);
    if (limit === 100) assert.equal(await evaluate(`${sel(100,'img')}?.complete`),false);
   }
  }
 }
 for (const [lang,width] of [['zh-TW',1280],['zh-TW',768],['zh-TW',375],['en',1280],['en',768],['en',375]]) {
  const expected = lang === 'en' ? 'Component photo' : '組件照片';
  const suffix = lang+'-'+width;
  const shouldCapture = lang === 'en' ? width === 1280 : width !== 768;
  await viewport(width);
  await open(list(lang));
  await ready(3,label);
  await until(() => evaluate(`${sel(3,'img')}?.naturalWidth > 0 && !${sel(4,'img')}`),'list fallback');
  assert.equal(await evaluate(`${sel(3,label)}.textContent`),expected);
  assert.equal(await evaluate(`${sel(3,'img')}.loading`),'lazy');
  assert.equal(await evaluate(`${sel(3,'img')}.alt`),'');
  assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth`),true);
  await fit('[data-collection-id="3"] img');
  const contrast = await evaluate(`(() => {
   const style = getComputedStyle(${sel(3,label)});
   const luminance = color => color.match(/\\d+/g).slice(0,3).map(Number).map(value => {
    const srgb = value / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
   }).reduce((sum,channel,index) => sum + channel * [0.2126,0.7152,0.0722][index],0);
   const tones = [luminance(style.color),luminance(style.backgroundColor)].sort((a,b) => b-a);
   return (tones[0]+0.05)/(tones[1]+0.05);
  })()`);
  assert.ok(contrast >= 4.5);
  if (width === 1280) {
   const sizes = [];
   for (const [id,naturalWidth,naturalHeight] of [[3,96,144],[10,144,96],[11,120,120]]) {
    const img = sel(id,'img');
    await until(() => evaluate(`${img}?.naturalWidth > 0`),'thumbnail ratio '+id);
    assert.deepEqual(await evaluate(`[${img}.naturalWidth,${img}.naturalHeight]`),[naturalWidth,naturalHeight]);
    sizes.push(await evaluate(`[${img}.closest('.admin-r02-cover').offsetHeight,${img}.closest('tr').offsetHeight]`));
   }
   assert.deepEqual(sizes,[sizes[0],sizes[0],sizes[0]]);
   assert.equal(sizes[0][0],74);
   console.log(`${lang} label contrast ${contrast.toFixed(2)}:1, all three ratios fit the same row height`);
  }
  await call('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  assert.equal(await evaluate(`document.activeElement.matches(':focus-visible')`),true);
  if (shouldCapture) await capture('list-'+suffix,width);
  await open(collection+'/3?lang='+lang);
  await until(() => evaluate(`document.querySelector('.admin-detail-cover img')?.naturalWidth > 0`),'detail image');
  assert.equal(await evaluate(`document.querySelector('${label}').textContent`),expected);
  await fit('.admin-detail-cover img');
  assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth`),true);
  if (shouldCapture) await capture('detail-'+suffix,width);
  for (const status of [404,503]) {
   failure = status;
   await open(collection+'/3?lang='+lang+'&failure='+status);
   await until(() => evaluate(`!document.querySelector('.admin-detail-cover img') && !document.querySelector('${label}')`),'detail error');
   if (shouldCapture && status === 503) await capture('failure-'+suffix,width);
   await open(list(lang));
   await until(() => evaluate(`${sel(3,'.admin-r02-cover')}?.textContent === ${JSON.stringify(lang==='en' ? 'No cover' : '無封面')}`),'list error');
  }
  failure = 0;
 }
 await open(list('en',20,'grouped'));
 await ready(3,label);
 assert.equal(await evaluate(`document.querySelectorAll('.admin-r02-group img').length`),0);
 assert.equal(await evaluate(`Boolean(${sel(10,label)}) && !${sel(12,'img')}`),true);
 for (const tab of ['/components','/copies','/purchases','/sleeves']) {
  await open(collection+'/3'+tab+'?lang=en');
  assert.equal(await evaluate(`document.querySelector('.admin-detail-cover ${label}')?.textContent`),'Component photo');
 }
 for (const metric of Object.keys(metrics)) metrics[metric]=0;
 await open(collection+'/4?lang=en');
 await until(() => evaluate(`!document.querySelector('.admin-detail-cover img')`),'failed game image in header');
 assert.equal(metrics.game,1);
 assert.equal(metrics.requests,0);
 await open(collection+'/3?lang=en&relink=1');
 for (const [search,src,expected] of [
  ['BGG:900001',origin+'/game.webp',null],
  ['NotBGG:000001',photoPath+key(3),'Component photo'],
 ]) {
  await evaluate(`(() => {
   document.querySelector('[data-relink-open]').click();
   const form = document.querySelector('[data-relink-search]');
   form.elements.q.value = ${JSON.stringify(search)};
   form.requestSubmit();
  })()`);
  await until(() => evaluate(`Boolean(document.querySelector('[data-relink-results] button:enabled'))`),'relink search '+search);
  await evaluate(`document.querySelector('[data-relink-results] button').click()`);
  await until(() => evaluate(`!document.querySelector('[data-relink-confirm]').hidden`),'relink preview '+search);
  await evaluate(`(() => {
   const form = document.querySelector('[data-relink-confirm]');
   if (!form.elements.confirmType.closest('label').hidden) form.elements.confirmType.click();
   form.requestSubmit();
  })()`);
  await until(() => evaluate(`!document.querySelector('[data-relink]').open
   && document.querySelector('.admin-detail-cover img')?.getAttribute('src') === ${JSON.stringify(src)}`),'relink cover '+search);
  assert.equal(await evaluate(`document.querySelector('.admin-detail-cover ${label}')?.textContent ?? null`),expected);
 }
 console.log('Cover browser checks passed at 1280, 768 and 375 px in both languages.');
} finally {
 socket?.close();
 edge?.kill();
 server.close();
 auth.restore();
 sqlite.close();
}
