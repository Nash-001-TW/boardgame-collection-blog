import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { handleCollectionAdminRequest } from '../src/lib/collection-admin-api';
import { CollectionV2Writer, readCollectionHeader, validateCollectionInput } from '../src/lib/collection-v2-management';
import { evaluateCollectionProgress, readCollectionProgress } from '../src/lib/collection-progress';
import { syncBggBatch } from '../src/lib/bgg-sync-admin';
import { evaluateBoxCompletion, readBoxHistory } from '../src/lib/box-completion';
import { readBoxWrite } from '../src/lib/box-completion-write';
import { writePhysicalComponent } from '../src/lib/physical-component-management';
import { parseGameRef } from '../src/lib/game-identity';
import { readPublicBgg } from '../src/lib/public-site-data';
import { handlePublicGameCollection } from '../src/lib/public-game-collection';
import { readPurchases } from '../src/lib/purchase-admin';
import { writePurchaseEntry } from '../src/lib/purchase-entry';
import { readSleeveWorkflow } from '../src/lib/sleeve-workflow';
import { createLocalGamesPreview } from '../scripts/lib/local-games-preview';
import { accessFixture } from './helpers/notbgg-access-fixture';
import { sleeveWorkflowFixture } from './helpers/sleeve-workflow-fixture';
import { sqliteD1 } from './helpers/sqlite-d1';

const migrationName = '0031_collection_counting_mode.sql';
const migration = readFileSync('migrations/' + migrationName, 'utf8');
const actor = 'counting-fixture';
const data = {displayName:'Synthetic collection', acquisitionStatus:'owned'};
const context = {actor, scope:'production' as const, createCopy:false};
const bgg = (index: number) => ({source:'bgg' as const,bggId:99003100+index});
const notBgg = parseGameRef({source:'notbgg', notBggId:'NotBGG:000001'});
const notBggBase = parseGameRef({source:'notbgg', notBggId:'NotBGG:000002'});
const order = {received:true,currency:'TWD',amount:100};
const newItem = (index: number) => ({action:'new',ref:bgg(index),displayName:'Fixture '+index});
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function fixture(t: {after: (fn: () => void) => void}, migrate = true) {
 const sqlite = new DatabaseSync(':memory:');
 t.after(() => sqlite.close());
 for (const file of readdirSync('migrations').filter(file => file.endsWith('.sql') && file < migrationName).sort()) {
  sqlite.exec(readFileSync('migrations/'+file,'utf8').replace(/^\uFEFF/,''));
 }
 sqlite.exec(`
  BEGIN;
  INSERT INTO v2_games(id,primary_name) VALUES (1,'NotBGG fixture'),(2,'NotBGG base');
  INSERT INTO notbgg_ids(seq,request_key,request_hash) VALUES (1,'fixture','fixture'),(2,'fixture-base','fixture-base');
  INSERT INTO notbgg_games(seq,game_id,name,type) VALUES (1,1,'NotBGG fixture','boardgameaccessory'),(2,2,'NotBGG base','boardgame');
  INSERT INTO notbgg_game_revisions(seq,revision,snapshot_json,actor) VALUES (1,1,'{}','fixture'),(2,1,'{}','fixture');
  INSERT INTO v2_collection_items(id,game_id,display_name,item_type) VALUES (1,1,'Existing accessory','accessory'),(2,2,'Existing base','base');
  COMMIT;
 `);
 const seed = sqlite.prepare('INSERT INTO bgg_games(bgg_id,name,last_success_at,cache_json) VALUES (?,?,CURRENT_TIMESTAMP,?)');
 for (let i=0;i<8;i++) {
  const {bggId} = bgg(i), name = 'Fixture '+i;
  seed.run(bggId,name,JSON.stringify({bggId,name,gameType:i%2===0?'boardgame':'boardgameaccessory'}));
 }
 if (migrate) sqlite.exec(migration);
 const db = sqliteD1(sqlite);
 return {sqlite,db,writer:new CollectionV2Writer(db)};
}

test('B01 migration preserves existing rows and rejects invalid values and repetition', t => {
 const {sqlite} = fixture(t,false);
 const before = sqlite.prepare('SELECT * FROM v2_collection_items').all();
 sqlite.exec(migration);
 const read = () => sqlite.prepare('SELECT * FROM v2_collection_items').all();
 assert.deepEqual(read().map(row=>({...row})),before.map(row=>({...row,counting_mode:'required'})));
 assert.throws(()=>sqlite.exec("UPDATE v2_collection_items SET counting_mode='unknown'"),/CHECK constraint/);
 assert.throws(()=>sqlite.exec(migration),/duplicate column/);
 assert.deepEqual(read().map(row=>({...row})),before.map(row=>({...row,counting_mode:'required'})));
});

test('B02/B03 create defaults, overrides, pre-0031 receipt, and explicit replay conflict', async t => {
 const {sqlite,db,writer} = fixture(t,false);
 const legacyKey='legacy-counting';
 sqlite.prepare('INSERT INTO v2_collection_management(collection_item_id,request_key,request_hash) VALUES (1,?,?)')
  .run(actor+':production:'+legacyKey,hash(['NotBGG:000001',validateCollectionInput(data),'production',false]));
 sqlite.exec(migration);
 assert.deepEqual(await writer.create(notBgg,data,{...context,idempotencyKey:legacyKey}),{collectionId:1,replayed:true});
 for (const [index,ref,countingMode,expected] of [
  [1,bgg(0),undefined,'required'],[2,bgg(1),undefined,'not_required'],
  [3,notBgg,undefined,'not_required'],[4,notBgg,'required','required'],[5,bgg(0),'not_required','not_required'],[6,notBggBase,undefined,'required'],
 ] as const) {
  const command={...context,idempotencyKey:'create-'+index,countingMode};
  const first=await writer.create(ref,data,command);
  assert.equal((await writer.get(first.collectionId,'production'))?.counting_mode,expected);
  assert.equal((await readCollectionHeader(db,first.collectionId,'production'))?.counting_mode,expected);
  assert.deepEqual(await writer.create(ref,data,command),{...first,replayed:true});
  await assert.rejects(writer.create(ref,data,{...command,countingMode:expected==='required'?'not_required':'required'}),
   {code:'IDEMPOTENCY_CONFLICT'});
 }
});

test('B04 single purchase defaults, override, fingerprint and multi-item defaults', async t => {
 const {sqlite,db,writer}=fixture(t,false);
 const legacyKey='legacy-purchase';
 const legacyBody={...order,...newItem(0)};
 const requestKey=hash(['purchase-entry',actor,legacyKey]);
 const fingerprint=hash({
  action:'new',received:true,ref:legacyBody.ref,
  collection:validateCollectionInput({displayName:legacyBody.displayName,acquisitionStatus:'owned'}),
  collectionId:null,revision:null,createCopy:false,amount:100,status:'paid',date:null,
  merchant:'',reference:'',notes:'',language:null,edition:null,confirmExisting:false,confirmDuplicate:false,
 });
 sqlite.exec("INSERT INTO v2_purchase_orders(id,item_subtotal_minor,status) VALUES (1,100,'paid')");
 const receipt=sqlite.prepare('INSERT INTO v2_purchase_admin_commands(request_key,request_hash,actor,result_id) VALUES (?,?,?,1)');
 receipt.run(requestKey,fingerprint,actor);
 receipt.run(requestKey+':collection',fingerprint,actor);
 sqlite.exec(migration);
 assert.deepEqual(await writePurchaseEntry(db,actor,legacyKey,legacyBody),
  {orderId:1,collectionId:1,copyId:null,replayed:true});
 for (const [index,countingMode,expected] of [
  [1,undefined,'not_required'],[3,'required','required'],[4,'not_required','not_required'],
 ] as const) {
  const body={...order,...newItem(index),...(countingMode===undefined?{}:{countingMode})};
  const key='purchase-'+index;
  const result=await writePurchaseEntry(db,actor,key,body);
  assert.equal((await writer.get(result.collectionId,'production'))?.counting_mode,expected);
  const replay=await writePurchaseEntry(db,actor,key,body);
  assert.equal(replay.collectionId,result.collectionId);
  await assert.rejects(writePurchaseEntry(db,actor,key,{...body,countingMode:expected==='required'?'not_required':'required'}),
   {status:409,code:'IDEMPOTENCY_CONFLICT'});
 }
 const multi={...order,main:0,items:[newItem(0),{...newItem(5),allocation:20}]};
 await assert.rejects(writePurchaseEntry(db,actor,'multi-bad',{...multi,countingMode:'required'}),{status:400});
 await assert.rejects(writePurchaseEntry(db,actor,'multi-bad',{...multi,items:[{...multi.items[0],countingMode:'required'},multi.items[1]]}),{status:400});
 await assert.rejects(writePurchaseEntry(db,actor,'purchase-bad',{...order,...newItem(6),countingMode:null}),{status:400});
 const {items}=await writePurchaseEntry(db,actor,'multi-valid',multi);
 const modes=await Promise.all(items.map(async item=>(await writer.get(item.collectionId,'production'))?.counting_mode));
 assert.deepEqual(modes,['required','not_required']);
});

test('B05 API validation, revision conflict, archive rejection and mode changes', async t => {
 const {db,writer}=fixture(t);
 const auth=await accessFixture();
 t.after(auth.restore);
 const token=await auth.token();
 const call=(suffix:string,method:string,body:unknown)=>handleCollectionAdminRequest(
  new Request('https://admin.example.test/api/admin/collection'+suffix,{
   method,headers:{'Cf-Access-Jwt-Assertion':token,'Content-Type':'application/json',
    Origin:'https://admin.example.test','X-NotBGG-Request':'1','Idempotency-Key':'counting-api'},
   body:JSON.stringify(body),
  }),{...auth.bindings,DB:db,NOTBGG_WRITE_LIMITER:{limit:async()=>({success:true})}});
 assert.equal((await call('','POST',{ref:bgg(0),data,createCopy:false,countingMode:null})).status,400);
 assert.equal((await call('/1','PATCH',{expectedRevision:0,data,countingMode:'not_required'})).status,200);
 assert.equal((await call('/1','PATCH',{expectedRevision:0,data:{...data,displayName:'Stale'},countingMode:'required'})).status,409);
 assert.equal((await call('/1/archive','POST',{expectedRevision:1,countingMode:'required'})).status,400);
 const saved=await writer.get(1,'production');
 assert.equal(saved?.counting_mode,'not_required');
 assert.equal(saved?.display_name,data.displayName);
 assert.equal(saved?.revision,1);
 assert.equal(saved?.archived_at,null);
 assert.equal((await call('/1','PATCH',{expectedRevision:1,data})).status,200);
 assert.equal((await writer.get(1,'production'))?.counting_mode,'not_required');
 assert.equal((await call('/1','PATCH',{expectedRevision:2,data,countingMode:'required'})).status,200);
 assert.equal((await writer.get(1,'production'))?.counting_mode,'required');
});

test('B06 type-changing relink and successful BGG sync preserve counting mode', async t => {
 const {sqlite,db,writer}=fixture(t);
 // A successful sync also clears the BGG-IGNORE mark, so it needs the 0036 columns.
 sqlite.exec(readFileSync('migrations/0036_bgg_sync_ignore.sql','utf8'));
 const {collectionId}=await writer.create(bgg(0),data,{...context,idempotencyKey:'relink-create'});
 await writer.relink(collectionId,bgg(1),{...context,idempotencyKey:'relink-mode',revision:1,
  renameToGame:false,confirmTypeChange:true});
 const row=await writer.get(collectionId,'production');
 assert.equal(row?.item_type,'accessory');
 assert.equal(row?.counting_mode,'required');
 const id=bgg(1).bggId;
 const synced=await syncBggBatch(db,'synthetic-test-token',actor,'count-sync',[id],{
  fetcher:async()=>new Response('<items><item id="'+id+'" type="boardgame"><name type="primary" value="Updated fixture"/></item></items>'),
 });
 assert.equal(synced.results[0]?.status,'success');
 assert.equal((await writer.get(collectionId,'production'))?.counting_mode,'required');
});

test('B07/B08/B09 progress, manual counting, box events, sleeve/cost and public API', async t => {
 const {sqlite,db,secret,bggId}=await sleeveWorkflowFixture();
 t.after(()=>sqlite.close());
 const writer=new CollectionV2Writer(db);
 const progress=async()=>evaluateCollectionProgress((await readCollectionProgress(db,1,'production'))!);
 const box=async()=>evaluateBoxCompletion((await readBoxWrite(db,1,secret)).input);
 const privateState=async()=>({
  box:await box(), events:await readBoxHistory(db,[1,2]),
  sleeves:await readSleeveWorkflow(db,1,secret), purchases:await readPurchases(db,new URLSearchParams('collection=1')),
 });
 const publicResult=async()=>{
  const key='BGG:'+bggId;
  const response=await handlePublicGameCollection(new Request('http://localhost/api/public/collection/'+key),{DB:db,PHYSICAL_COMPONENT_SIGNING_KEY:secret},key);
  assert.equal(response.status,200);
   const pageData=await readPublicBgg(db,bggId,'zh-TW');
  assert(pageData);
  assert.doesNotMatch(JSON.stringify(pageData),/counting_mode|countingMode/);
  return response.text();
 };
 const setMode=async(countingMode:'required'|'not_required')=>{
  const {revision}= (await writer.get(1,'production'))!;
  await writer.update(1,data,{...context,expectedRevision:revision,countingMode});
 };
 // Keep the existing display name fixed across the mode changes.
 sqlite.prepare('UPDATE v2_collection_items SET display_name=? WHERE id=1').run(data.displayName);
 await writePurchaseEntry(db,actor,'mode-existing-cost',{...order,action:'only',collectionId:1});
 assert.equal((await readPurchases(db,new URLSearchParams('collection=1'))).costs[0]?.allocated_minor,100);
 const preview=await createLocalGamesPreview({publicDb:db});
 const publicPage=async()=>{
  const html=await preview.html(new URL('http://localhost/collection'));
  assert(html);
  assert.doesNotMatch(html,/counting_mode|countingMode/);
 };
 const before=await progress(), state=await privateState(), publicBefore=await publicResult();
 await publicPage();
 assert.equal(before.steps.find(step=>step.stage==='count')?.state,'required');
 await setMode('not_required');
 const exempt=await progress();
 assert.deepEqual(exempt.steps.filter(step=>['component','count'].includes(step.stage)),[
  {stage:'component',state:'irrelevant',reason:'notRequired'},
  {stage:'count',state:'irrelevant',reason:'notRequired'},
 ]);
 assert.deepEqual(exempt.steps.filter(step=>!['component','count'].includes(step.stage)),
  before.steps.filter(step=>!['component','count'].includes(step.stage)));
 assert.deepEqual(exempt.copies,before.copies);
 assert(![exempt.primary,...exempt.secondary].some(action=>action&&['component','count'].includes(action.kind)));
 assert.deepEqual(await privateState(),state);
 assert.equal(await publicResult(),publicBefore);
 await publicPage();
 assert.doesNotMatch(publicBefore,/counting_mode|countingMode/);
 const component=await writePhysicalComponent(db,secret,actor,'mode-component',{
  action:'create',collectionId:1,name:'New tokens',type:'token',unit:'piece',expected:2,confirmed:true,
 });
 await writePhysicalComponent(db,secret,actor,'mode-count',{
  action:'count',definitionId:component.id,definitionRevision:1,copyId:1,revision:0,actual:2,countedOn:'2026-11-01',
 });
 const counted=await progress();
 assert.equal(counted.copies[0].counted,before.copies[0].counted+1);
 const afterCounting=await privateState();
 await setMode('required');
 assert.deepEqual(await privateState(),afterCounting);
 const restored=await progress();
 assert.equal(restored.steps.find(step=>step.stage==='count')?.state,'required');
 assert.deepEqual(restored.copies,counted.copies);

 // A single verified component on the other copy can produce a real box transition.
 await writer.update(2,data,{...context,expectedRevision:0,countingMode:'not_required'});
 const boxComponent=await writePhysicalComponent(db,secret,actor,'mode-box-component',{
  action:'create',collectionId:2,name:'Box token',type:'token',unit:'piece',expected:1,confirmed:true,
 });
 await writePhysicalComponent(db,secret,actor,'mode-box-count',{
  action:'count',definitionId:boxComponent.id,definitionRevision:1,copyId:3,revision:0,actual:1,countedOn:'2026-11-01',
 });
 const history=await readBoxHistory(db,[3]);
 assert.deepEqual(history[0].transitions.map(event=>event.kind),['achieved']);
 const boxBefore= evaluateBoxCompletion((await readBoxWrite(db,2,secret)).input);
 assert.equal(boxBefore[0].status,'complete');
 await writer.update(2,data,{...context,expectedRevision:1,countingMode:'required'});
 assert.deepEqual(await readBoxHistory(db,[3]),history);
 assert.deepEqual(evaluateBoxCompletion((await readBoxWrite(db,2,secret)).input),boxBefore);
});
