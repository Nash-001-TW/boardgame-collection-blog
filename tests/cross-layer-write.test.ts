import assert from 'node:assert/strict';
import {test} from 'node:test';
import {writeCrossLayerRelation} from '../src/lib/cross-layer-write.ts';
import {handleBggAdminRequest} from '../src/lib/bgg-admin-api.ts';
import {digest,writeRelation} from '../src/lib/relation-admin.ts';
import {readPublicLiveRelations} from '../src/lib/public-live-relations.ts';
import {isolatedNotBggD1,migrateIsolatedD1} from './helpers/notbgg-local-d1.ts';
import {sleeveWorkflowFixture} from './helpers/sleeve-workflow-fixture.ts';
import {seedXrelB} from './helpers/xrel-b-fixture.ts';
import {parseBggGameXml} from '../src/lib/bgg-parser.ts';
import {bggXml} from './helpers/bgg-sync-fixture.ts';
import {accessFixture} from './helpers/notbgg-access-fixture.ts';

const save={action:'save-with-game',domain:'collection',id:0,revision:0,sourceId:264,targetId:262,
 type:'accessory_for',notes:'',sourceGameId:229,targetGameId:231,confirmed:false};
const add={action:'add-game',domain:'collection',id:2,revision:1,sourceGameId:229,targetGameId:231,confirmed:false};
const actor='cross-layer-test';
const write=(db:D1Database,body:Record<string,unknown>=save,key='cross-test-001')=>writeCrossLayerRelation(db,actor,key,body);
const statements=(db:D1Database,sql:string[])=>db.batch(sql.map(query=>db.prepare(query)));
const counts=async(db:D1Database)=>Promise.all(['v2_collection_relations','v2_game_relations','v2_relation_admin_commands']
 .map(table=>db.prepare('SELECT COUNT(*) n FROM '+table).first<number>('n')));
const failure=(status:number,code:string)=>({status,code});

async function local(t:import('node:test').TestContext,keepCollection=false){
 const f=await sleeveWorkflowFixture();
 t.after(()=>f.sqlite.close());
 seedXrelB(f.sqlite,true);
 f.sqlite.exec(keepCollection?'UPDATE v2_collection_relations SET admin_revision=1':
  'DELETE FROM v2_collection_relations');
 f.sqlite.exec("DELETE FROM v2_game_relations");
 return f;
}

test('D01 D02 D25 create both layers with independent public confirmation',async t=>{
 for(const confirmed of [false,true]){
  const f=await local(t);
  const result=await write(f.db,{...save,confirmed});
  assert.equal(result.game.state,'created');
  assert.deepEqual(await counts(f.db),[1,1,2]);
  assert.deepEqual({...f.sqlite.prepare('SELECT relation_source,admin_confirmed,notes FROM v2_game_relations').get()},
   {relation_source:'manual',admin_confirmed:Number(confirmed),notes:''});
  const commandIds=f.sqlite.prepare('SELECT result_id FROM v2_relation_admin_commands WHERE request_key=?');
  assert.equal(commandIds.get(await digest(['relation-admin',actor,'cross-test-001']))?.result_id,result.id);
  assert.equal(commandIds.get(await digest(['relation-admin-game',actor,'cross-test-001']))?.result_id,
   result.game.state==='created'&&result.game.id);
  const publicView=await readPublicLiveRelations(f.db,'BGG:404893','en');
  assert.equal(publicView.relations.some(row=>row.kind==='accessory_for'&&row.source==='manual'),confirmed);
 }
});

test('D03 D04 D12 save existing BGG or manual evidence and replay after its removal',async t=>{
 const f=await local(t);
 const bgg={...save,sourceId:263,sourceGameId:228,type:'expansion_of',confirmed:true};
 const result=await write(f.db,bgg,'existing-bgg-001');
 assert.equal(result.game.state,'existing');
 assert.deepEqual(await counts(f.db),[1,0,1]);
 f.sqlite.exec(`UPDATE bgg_games SET cache_json=NULL WHERE bgg_id=404893`);
 assert.deepEqual(await write(f.db,bgg,'existing-bgg-001'),{...result,replayed:true});
 f.sqlite.exec(`UPDATE bgg_games SET cache_json='{"bggId":404893,"gameType":"boardgame"}' WHERE bgg_id=404893;
  INSERT INTO v2_game_relations(source_game_id,target_game_id,relation_type,relation_source,admin_confirmed)
  VALUES(229,231,'accessory_for','manual',0)`);
 assert.equal((await write(f.db,{...save,confirmed:true})).game.state,'existing');
 assert.deepEqual(await counts(f.db),[2,1,2]);
 assert.equal(f.sqlite.prepare('SELECT admin_confirmed FROM v2_game_relations').get()?.admin_confirmed,0);
});

test('Review 1 live BGG evidence survives an archived manual equivalent in both write actions',async t=>{
 const f=await local(t);
 f.sqlite.exec(`INSERT INTO v2_game_relations(source_game_id,target_game_id,relation_type,archived_at)
  VALUES(228,231,'expansion_of',CURRENT_TIMESTAMP)`);
 const result=await write(f.db,{...save,sourceId:263,sourceGameId:228,type:'expansion_of'});
 assert.deepEqual(result.game,{state:'existing'});
 await assert.rejects(write(f.db,{...add,id:result.id,sourceGameId:228},'bgg-archive-add'),failure(409,'RELATION_GAME_EXISTS'));
 assert.deepEqual(await counts(f.db),[1,1,1]);
});

test('Review 2 add-game accepts an active symmetric row with an archived reverse',async t=>{
 const f=await local(t);
 f.sqlite.exec(`INSERT INTO v2_collection_relations(id,source_item_id,target_item_id,relation_type,admin_revision,archived_at)
  VALUES(1,262,264,'same_series',1,CURRENT_TIMESTAMP),(2,264,262,'same_series',1,NULL)`);
 assert.equal((await write(f.db,add)).game.state,'created');
 assert.deepEqual(await counts(f.db),[2,1,1]);
});

test('D05 D06 D22 add-game guards the existing revision and keeps the layers independent',async t=>{
 const f=await local(t,true);
 const result=await write(f.db,add);
 assert.equal(result.id,2);
 assert.equal(result.game.state,'created');
 assert.equal(f.sqlite.prepare('SELECT admin_revision FROM v2_collection_relations WHERE id=2').get()?.admin_revision,1);
 assert.deepEqual(await write(f.db,add),{...result,replayed:true});
 await assert.rejects(write(f.db,add,'add-again-01'),failure(409,'RELATION_GAME_EXISTS'));
 assert.deepEqual(await counts(f.db),[3,1,1]);
 const game=f.sqlite.prepare('SELECT * FROM v2_game_relations').get();
 await writeRelation(f.db,actor,'edit-holding-01',{action:'save',domain:'collection',id:2,revision:1,
  sourceId:264,targetId:262,type:'other',notes:'edit',confirmed:false});
 await writeRelation(f.db,actor,'archive-holding-01',{action:'archive',domain:'collection',id:2,revision:2});
 assert.deepEqual(f.sqlite.prepare('SELECT * FROM v2_game_relations').get(),game);
 const holding=f.sqlite.prepare('SELECT * FROM v2_collection_relations WHERE id=2').get();
 await writeRelation(f.db,actor,'archive-game-01',{action:'archive',domain:'game',id:game?.id,revision:1});
 assert.deepEqual(f.sqlite.prepare('SELECT * FROM v2_collection_relations WHERE id=2').get(),holding);
});

test('D07 D11 D14 D15 D18 stale preview, conflicting key, invalid game and scope fail closed',async t=>{
 const f=await local(t);
 await assert.rejects(write(f.db,{...save,sourceGameId:230}),failure(409,'RELATION_PREVIEW_STALE'));
 await assert.rejects(write(f.db,{...save,sourceId:2,sourceGameId:0,type:'other'}),failure(400,'RELATION_GAME_BLOCKED'));
 for(const type of ['bundle_contains','compilation_of'])
  await assert.rejects(write(f.db,{...save,type}),failure(400,'INVALID_RELATION'));
 f.sqlite.exec(`INSERT INTO v2_collection_items(id,game_id,display_name,item_type,record_scope)
  VALUES(666,229,'Test accessory','accessory','test'),(667,231,'Same game','base','production')`);
 await assert.rejects(write(f.db,{...save,sourceId:666}),failure(400,'INVALID_RELATION_REFERENCE'));
 await assert.rejects(write(f.db,{...save,sourceId:667,sourceGameId:231,type:'other'}),failure(400,'RELATION_GAME_BLOCKED'));
 f.sqlite.exec("UPDATE v2_games SET game_type='base' WHERE id=229");
 await assert.rejects(write(f.db),failure(400,'RELATION_GAME_BLOCKED'));
 f.sqlite.exec(`UPDATE v2_games SET game_type='accessory' WHERE id=229;
  INSERT INTO v2_game_relations(source_game_id,target_game_id,relation_type,relation_source) VALUES(231,229,'accessory_for','manual')`);
 await assert.rejects(write(f.db),failure(400,'RELATION_GAME_BLOCKED'));
 f.sqlite.exec("DELETE FROM v2_game_relations; UPDATE bgg_games SET last_success_at=NULL WHERE bgg_id=466375");
 await assert.rejects(write(f.db),failure(503,'RELATION_GAME_UNAVAILABLE'));
 const broken={
  prepare(sql:string){
   if(sql.includes('FROM bgg_games WHERE last_success_at IS NOT NULL'))throw new Error('test cache read failure');
   return f.db.prepare(sql);
  },
  batch:f.db.batch,
 } as unknown as D1Database;
 await assert.rejects(write(broken),failure(503,'RELATION_GAME_UNAVAILABLE'));
 assert.deepEqual(await counts(f.db),[0,0,0]);
 f.sqlite.exec("UPDATE bgg_games SET last_success_at=CURRENT_TIMESTAMP WHERE bgg_id=466375");
 const result=await write(f.db);
 assert.deepEqual(await write(f.db),{...result,replayed:true});
 await assert.rejects(write(f.db,{...save,confirmed:true}),failure(409,'IDEMPOTENCY_CONFLICT'));
});

test('D19 API validates exact fields and retains write authorization and rate limiting',async t=>{
 const f=await local(t,true),auth=await accessFixture();
 t.after(auth.restore);
 const jwt=await auth.token();
 let limited=false;
 const call=(body:Record<string,unknown>,headers:Record<string,string>={})=>handleBggAdminRequest(
  new Request('http://localhost/api/admin/bgg',{method:'POST',body:JSON.stringify(body),headers:{
   Origin:'http://localhost','Content-Type':'application/json','X-NotBGG-Request':'1',
   'Idempotency-Key':'cross-api-001','Cf-Access-Jwt-Assertion':jwt,...headers,
  }}),
  {...auth.bindings,DB:f.db,NOTBGG_WRITE_LIMITER:{limit:async()=>({success:!limited})}});
 for(const body of [save,add]){
  for(const field of Object.keys(body)){
   const missing=Object.fromEntries(Object.entries(body).filter(([name])=>name!==field));
   assert.equal((await call(missing)).status,400,field);
  }
  for(const invalid of [{extra:true},{confirmed:0},{sourceGameId:'229'}])
   assert.equal((await call({...body,...invalid})).status,400);
 }
 assert.equal((await call(add,{Origin:'http://other.test'})).status,403);
 assert.equal((await call(add,{'Cf-Access-Jwt-Assertion':''})).status,401);
 assert.equal((await call(add,{'Cf-Access-Jwt-Assertion':await auth.token({email:'viewer@example.test'})})).status,403);
 limited=true;
 assert.equal((await call(add)).status,429);
 assert.deepEqual(await counts(f.db),[3,0,0]);
 limited=false;
 const created=await call(add);
 assert.equal(created.status,201);
 const payload=await created.json() as {success:boolean;data:{id:number;game:{state:string;id:number};replayed:boolean}};
 assert.deepEqual(payload,{success:true,data:{id:2,game:{state:'created',id:payload.data.game.id},replayed:false}});
 const replay=await call(add);
 assert.equal(replay.status,200);
 assert.deepEqual(await replay.json(),{success:true,data:{...payload.data,replayed:true}});
});

const seedSql=[
 `INSERT INTO v2_games(id,bgg_id,primary_name,game_type) VALUES(229,466375,'Accessory','accessory'),(231,404893,'Base','base'),(230,466374,'Other accessory','accessory')`,
 `INSERT INTO v2_collection_items(id,game_id,display_name,item_type) VALUES(264,229,'Accessory','accessory'),(262,231,'Base','base')`,
 `INSERT INTO bgg_games(bgg_id,name,cache_json,last_success_at) VALUES
 (466375,'Accessory','{"bggId":466375,"gameType":"boardgameaccessory"}',CURRENT_TIMESTAMP),
 (404893,'Base','{"bggId":404893,"gameType":"boardgame"}',CURRENT_TIMESTAMP),
 (466374,'Other accessory','{"bggId":466374,"gameType":"boardgameaccessory"}',CURRENT_TIMESTAMP)`,
];
const aliasesSql=[
 `INSERT INTO v2_games(id,primary_name,game_type,catalog_source) VALUES(500,'Accessory alias','accessory','manual'),(501,'Base alias','base','manual')`,
 `INSERT INTO notbgg_ids(seq,request_key,request_hash) VALUES(1,'alias-1','fixture'),(2,'alias-2','fixture')`,
 `INSERT INTO notbgg_games(seq,game_id,name,type) VALUES(1,500,'Accessory alias','boardgameaccessory'),(2,501,'Base alias','boardgame')`,
 `INSERT INTO notbgg_game_revisions(seq,revision,snapshot_json,actor) VALUES(1,1,'{}','fixture'),(2,1,'{}','fixture')`,
 `INSERT INTO notbgg_bgg_links(seq,candidate_bgg_id,bgg_game_id,status,created_by,confirmed_by,linked_at)
 VALUES(1,466375,229,'linked','fixture','fixture',CURRENT_TIMESTAMP),(2,404893,231,'linked','fixture','fixture',CURRENT_TIMESTAMP)`,
];
const manualAlias="INSERT INTO v2_game_relations(source_game_id,target_game_id,relation_type,relation_source) VALUES(500,501,'accessory_for','manual')";
const siteAlias="INSERT INTO site_game_relations(source_game_id,target_game_id,relation_type,created_by) VALUES(500,501,'accessory_for','fixture')";
const revoke="UPDATE notbgg_bgg_links SET status='revoked',revoked_by='fixture',revoked_at=CURRENT_TIMESTAMP,revoke_reason='fixture' WHERE seq=1";

async function isolated(t:import('node:test').TestContext,aliases=false){
 const f=await isolatedNotBggD1();
 t.after(f.dispose);
 await migrateIsolatedD1(f.db,'0022_bgg_sync_and_relations.sql');
 await statements(f.db,aliases?[...seedSql,...aliasesSql]:seedSql);
 return f.db;
}

function intercept(db:D1Database,beforeBatch:()=>Promise<unknown>,onRead?:(rows:number)=>void):D1Database{
 const read=<T>(result:D1Result<T>)=>{onRead?.(result.meta.rows_read);return result;};
 const originals=new WeakMap<D1PreparedStatement,D1PreparedStatement>();
 return {
  prepare(sql:string){
   const wrap=(stmt:D1PreparedStatement):D1PreparedStatement=>{
    const proxy=new Proxy(stmt,{get(target,key){
     if(key==='bind')return (...values:unknown[])=>wrap(target.bind(...values));
     if(key==='all')return async<T>()=>read(await target.all<T>());
     const value=Reflect.get(target,key);
     return typeof value==='function'?value.bind(target):value;
    }});
    originals.set(proxy,stmt);
    return proxy;
   };
   return onRead?wrap(db.prepare(sql)):db.prepare(sql);
  },
  async batch<T>(batch:D1PreparedStatement[]){
   await beforeBatch();
   const result=await db.batch<T>(batch.map(statement=>originals.get(statement)??statement));
   return onRead?result.map(read):result;
  },
 } as unknown as D1Database;
}

test('D08 D09 local D1 rolls back both inserts and commands after a pre-batch race',async t=>{
 for(const [label,sql,code] of [
  ['relink','UPDATE v2_collection_items SET game_id=230 WHERE id=264','RELATION_COLLECTION_STATE_CHANGED'],
  ['type',"UPDATE v2_games SET game_type='base' WHERE id=229",'RELATION_GAME_STATE_CHANGED'],
  ['cache',"UPDATE bgg_games SET last_success_at=NULL WHERE bgg_id=466375",'RELATION_GAME_STATE_CHANGED'],
  ['collection archive',"INSERT INTO v2_collection_management(collection_item_id,archived_at) VALUES(264,CURRENT_TIMESTAMP)",'RELATION_COLLECTION_STATE_CHANGED'],
  ['cycle',"INSERT INTO v2_game_relations(source_game_id,target_game_id,relation_type,relation_source) VALUES(231,229,'accessory_for','manual')",'RELATION_GAME_STATE_CHANGED'],
 ]){
  await t.test(label,async t=>{
   const db=await isolated(t);
   let batchReached=false;
   const guarded=intercept(db,async()=>{batchReached=true;await db.prepare(sql).run();});
   await assert.rejects(write(guarded),failure(409,code));
   assert.ok(batchReached);
   assert.deepEqual(await counts(db),[0,Number(label==='cycle'),0]);
  });
 }
 await t.test('all existing game evidence is archived after assessment',async t=>{
  const db=await isolated(t,true);
  await statements(db,[manualAlias,siteAlias]);
  let batchReached=false;
  const guarded=intercept(db,async()=>{
   batchReached=true;
   await statements(db,['UPDATE v2_game_relations SET archived_at=CURRENT_TIMESTAMP',
    'UPDATE site_game_relations SET archived_at=CURRENT_TIMESTAMP']);
  });
  await assert.rejects(write(guarded),failure(409,'RELATION_GAME_STATE_CHANGED'));
  assert.ok(batchReached);
  assert.deepEqual(await counts(db),[0,1,0]);
 });
 await t.test('add-game revision changes after assessment',async t=>{
  const db=await isolated(t);
  await db.prepare("INSERT INTO v2_collection_relations(id,source_item_id,target_item_id,relation_type,admin_revision) VALUES(2,264,262,'accessory_for',1)").run();
  await assert.rejects(write(intercept(db,()=>db.prepare('UPDATE v2_collection_relations SET admin_revision=2 WHERE id=2').run()),add),
   failure(409,'RELATION_COLLECTION_STATE_CHANGED'));
  assert.deepEqual(await counts(db),[1,0,0]);
 });
});

test('D10 D13 local D1 simultaneous submissions with same and different keys',async t=>{
 for(const same of [true,false]){
  await t.test(same?'same key':'different keys',async t=>{
   const db=await isolated(t);
   let reached=0,release!:()=>void;
   const barrier=new Promise<void>(resolve=>{release=resolve;});
   const guarded=intercept(db,async()=>{if(++reached===2)release();await barrier;});
   const keys=['concurrent-one',same?'concurrent-one':'concurrent-two'];
   const outcomes=await Promise.allSettled(keys.map(key=>write(guarded,save,key)));
   assert.equal(reached,2);
   const first=outcomes.find(outcome=>outcome.status==='fulfilled'&&!outcome.value.replayed);
   assert.ok(first&&first.status==='fulfilled');
   assert.deepEqual(await counts(db),[1,1,2]);
   if(same){
    const replay=outcomes.find(outcome=>outcome.status==='fulfilled'&&outcome.value.replayed);
    assert.deepEqual(replay,{status:'fulfilled',value:{...first.value,replayed:true}});
   }else{
    const loser=outcomes.findIndex(outcome=>outcome.status==='rejected');
    assert.ok(loser>=0);
    const rejected=outcomes[loser];
    assert.ok(rejected.status==='rejected');
    assert.equal(rejected.reason.status,409);
    for(const space of ['relation-admin','relation-admin-game']){
     const hashed=await digest([space,actor,keys[loser]]);
     assert.equal(await db.prepare('SELECT result_id FROM v2_relation_admin_commands WHERE request_key=?').bind(hashed).first(),null);
    }
   }
  });
 }
});

test('D16 local D1 alias equivalents, racing alias links, cache and equivalent inserts',async t=>{
 for(const [label,sql,count] of [
  ['revoke alias',revoke,0],
  ['alias cache',"UPDATE bgg_games SET cache_json=NULL WHERE bgg_id=466375",0],
  ['insert equivalent manual',manualAlias,1],
  ['insert equivalent NotBGG',siteAlias,0],
 ] as const){
  await t.test(label,async t=>{
   const db=await isolated(t,true);
   // Put the NotBGG side on the request for the alias-cache race.
   if(label==='alias cache')await db.prepare('UPDATE v2_collection_items SET game_id=500 WHERE id=264').run();
   const body=label==='alias cache'?{...save,sourceGameId:500}:save;
   let injected=false;
   await assert.rejects(write(intercept(db,async()=>{await db.prepare(sql).run();injected=true;}),body),
    failure(409,'RELATION_GAME_STATE_CHANGED'));
   assert.ok(injected);
   assert.deepEqual(await counts(db),[0,count,0]);
   if(label.startsWith('insert equivalent')){
    assert.equal((await write(db)).game.state,'existing');
    assert.deepEqual(await counts(db),[1,count,1]);
   }
  });
 }
});

test('D10 replays the original result after the batch committed and its response was lost',async t=>{
 const f=await local(t);
 const lost={
  prepare:f.db.prepare,
  async batch(batch:D1PreparedStatement[]){
   await f.db.batch(batch);
   throw new Error('fixture lost batch response');
  },
 } as unknown as D1Database;
 const replayed=await write(lost);
 assert.equal(replayed.replayed,true);
 assert.equal(replayed.game.state,'created');
 assert.deepEqual(await write(f.db),replayed);
 assert.deepEqual(await counts(f.db),[1,1,2]);
});

test('Review 3 a committed batch with a lost response and unreadable replay has an unknown outcome',async t=>{
 const f=await local(t,true),auth=await accessFixture();
 t.after(auth.restore);
 const jwt=await auth.token();
 let committed=false;
 const lost={
  prepare(sql:string){
   if(committed&&sql.includes('FROM v2_relation_admin_commands'))throw new Error('fixture replay unavailable');
   return f.db.prepare(sql);
  },
  async batch(batch:D1PreparedStatement[]){
   await f.db.batch(batch);
   committed=true;
   throw new Error('fixture lost batch response');
  },
 } as unknown as D1Database;
 const call=(db:D1Database)=>handleBggAdminRequest(new Request('http://localhost/api/admin/bgg',{
  method:'POST',headers:{'Content-Type':'application/json',Origin:'http://localhost','X-NotBGG-Request':'1',
   'Idempotency-Key':'lost-batch-replay','Cf-Access-Jwt-Assertion':jwt},body:JSON.stringify(add),
 }),{...auth.bindings,DB:db,NOTBGG_WRITE_LIMITER:{limit:async()=>({success:true})}});
 const unknown=await call(lost);
 assert.equal(unknown.status,503);
 assert.deepEqual(await counts(f.db),[3,1,1]);
 assert.deepEqual(await unknown.json(),{success:false,error:{code:'BGG_SERVICE_UNAVAILABLE'}});
 const retry=await call(f.db);
 assert.equal(retry.status,200);
 assert.deepEqual(await retry.json(),{success:true,data:{
  id:2,game:{state:'created',id:f.sqlite.prepare('SELECT id FROM v2_game_relations').get()?.id},replayed:true,
 }});
 assert.deepEqual(await counts(f.db),[3,1,1]);
});

test('Second review: save-with-game lost response stays unknown when a retry cannot read replay',async t=>{
 const f=await local(t),auth=await accessFixture();
 t.after(auth.restore);
 const jwt=await auth.token();
 let committed=false;
 const lost={
  prepare(sql:string){
   if(committed&&sql.includes('FROM v2_relation_admin_commands'))throw new Error('fixture replay unavailable');
   return f.db.prepare(sql);
  },
  async batch(batch:D1PreparedStatement[]){
   await f.db.batch(batch);
   committed=true;
   throw new Error('fixture lost batch response');
  },
 } as unknown as D1Database;
 const call=(db:D1Database,body=save)=>handleBggAdminRequest(new Request('http://localhost/api/admin/bgg',{
  method:'POST',headers:{'Content-Type':'application/json',Origin:'http://localhost','X-NotBGG-Request':'1',
   'Idempotency-Key':'save-lost-retry','Cf-Access-Jwt-Assertion':jwt},body:JSON.stringify(body),
 }),{...auth.bindings,DB:db,NOTBGG_WRITE_LIMITER:{limit:async()=>({success:true})}});

 for(let attempt=0;attempt<2;attempt++){
  const unknown=await call(lost);
  assert.equal(unknown.status,503);
  assert.deepEqual(await unknown.json(),{success:false,error:{code:'BGG_SERVICE_UNAVAILABLE'}});
  assert.deepEqual(await counts(f.db),[1,1,2]);
 }
 const invalid=await call(lost,{...save,notes:'invalid'});
 assert.equal(invalid.status,400);
 assert.deepEqual(await invalid.json(),{success:false,error:{code:'INVALID_RELATION'}});
 const retry=await call(f.db);
 assert.equal(retry.status,200);
 assert.deepEqual(await retry.json(),{success:true,data:{
  id:f.sqlite.prepare('SELECT id FROM v2_collection_relations').get()?.id,
  game:{state:'created',id:f.sqlite.prepare('SELECT id FROM v2_game_relations').get()?.id},replayed:true,
 }});
 const conflict=await call(f.db,{...save,confirmed:true});
 assert.equal(conflict.status,409);
 assert.deepEqual(await conflict.json(),{success:false,error:{code:'IDEMPOTENCY_CONFLICT'}});
 assert.deepEqual(await counts(f.db),[1,1,2]);
});

test('Second review: an unreadable outer replay overrides a definite preflight failure',async t=>{
 const f=await local(t),auth=await accessFixture();
 t.after(auth.restore);
 const jwt=await auth.token();
 let lookups=0;
 const broken={
  prepare(sql:string){
   if(sql.includes('FROM v2_relation_admin_commands')&&++lookups===2)throw new Error('fixture replay unavailable');
   return f.db.prepare(sql);
  },
  batch:f.db.batch,
 } as unknown as D1Database;
 const result=await handleBggAdminRequest(new Request('http://localhost/api/admin/bgg',{
  method:'POST',headers:{'Content-Type':'application/json',Origin:'http://localhost','X-NotBGG-Request':'1',
   'Idempotency-Key':'outer-replay-failed','Cf-Access-Jwt-Assertion':jwt},
  body:JSON.stringify({...save,sourceGameId:230}),
 }),{...auth.bindings,DB:broken,NOTBGG_WRITE_LIMITER:{limit:async()=>({success:true})}});
 assert.equal(lookups,2);
 assert.equal(result.status,503);
 assert.deepEqual(await result.json(),{success:false,error:{code:'BGG_SERVICE_UNAVAILABLE'}});
 assert.deepEqual(await counts(f.db),[0,0,0]);
});

test('D01 records Miniflare D1 rows_read for one save-with-game',async t=>{
 const db=await isolated(t);
 let rowsRead=0;
 const result=await write(intercept(db,async()=>{},rows=>{assert.ok(Number.isFinite(rows));rowsRead+=rows;}));
 assert.equal(result.game.state,'created');
 assert.ok(rowsRead>0);
 t.diagnostic('save-with-game rows_read='+rowsRead);
});

test('D21 legacy save/archive SQL, bindings, response and conflict contract',async t=>{
 const f=await local(t);
 const writes:{sql:string;args:unknown[]}[]=[];
 const recorded={
  prepare(sql:string){
   const stmt=f.db.prepare(sql);
   const record={sql,args:[] as unknown[]};
   if(/^(?:INSERT|UPDATE)/.test(sql))writes.push(record);
   return {bind:(...args:unknown[])=>{record.args=args;return stmt.bind(...args);}};
  },
  batch:f.db.batch,
 } as unknown as D1Database;
 for(const domain of ['collection','game'] as const){
  const game=domain==='game';
  const [sourceId,targetId]=game?[229,231]:[264,262];
  const table=game?'v2_game_relations':'v2_collection_relations';
  const source=game?'source_game_id':'source_item_id',target=game?'target_game_id':'target_item_id';
  const guard=game?`EXISTS(SELECT 1 FROM v2_games s JOIN v2_games t ON t.id=? LEFT JOIN notbgg_games sn ON sn.game_id=s.id LEFT JOIN notbgg_games tn ON tn.game_id=t.id WHERE s.id=? AND s.game_type=? AND t.game_type=? AND sn.archived_at IS NULL AND tn.archived_at IS NULL
   AND s.bgg_id IS ? AND t.bgg_id IS ? AND (SELECT cache_json FROM bgg_games WHERE bgg_id=s.bgg_id) IS ? AND (SELECT cache_json FROM bgg_games WHERE bgg_id=t.bgg_id) IS ?)`
   :`EXISTS(SELECT 1 FROM v2_collection_items s JOIN v2_collection_items t ON t.id=? LEFT JOIN v2_collection_management sm ON sm.collection_item_id=s.id LEFT JOIN v2_collection_management tm ON tm.collection_item_id=t.id WHERE s.id=? AND s.record_scope=t.record_scope AND s.item_type=? AND t.item_type=? AND sm.archived_at IS NULL AND tm.archived_at IS NULL)`;
  const duplicate=`NOT EXISTS(SELECT 1 FROM ${table} r WHERE r.id<>? AND r.archived_at IS NULL AND r.relation_type=?
   ${game?"AND r.relation_source='manual'":''} AND ((r.${source}=? AND r.${target}=?) OR (?=1 AND r.${source}=? AND r.${target}=?)))
   ${game?'AND NOT EXISTS(SELECT 1 FROM site_game_relations WHERE source_game_id=? AND target_game_id=? AND relation_type=? AND archived_at IS NULL)':''}`;
  const type='accessory_for';
  const cache=(id:number)=>f.sqlite.prepare('SELECT cache_json FROM bgg_games WHERE bgg_id=?').get(id)?.cache_json;
  const proof=[targetId,sourceId,'accessory','base',...(game?[466375,404893,cache(466375),cache(404893)]:[])];
  const values=[sourceId,targetId,type,'legacy notes',...(game?[1]:[])];
  const duplicateArgs=[type,sourceId,targetId,0,targetId,sourceId,...(game?[sourceId,targetId,type]:[])];
  const assertCommand=async(body:Record<string,unknown>,key:string,id?:number)=>{
   assert.deepEqual(writes.pop(),{
    sql:`INSERT INTO v2_relation_admin_commands(request_key,request_hash,result_id) VALUES(?,?,CASE WHEN changes()=1 THEN ${id?'?':'last_insert_rowid()'} ELSE NULL END)`,
    args:[await digest(['relation-admin',actor,key]),await digest(Object.fromEntries(Object.entries(body).sort(([a],[b])=>a.localeCompare(b)))),...(id?[id]:[])],
   });
  };
  const create={domain,action:'save',id:0,revision:0,sourceId,targetId,type,notes:'legacy notes',confirmed:true};
  const key='legacy-create-'+domain;
  const inserted=await writeRelation(recorded,actor,key,create);
  assert.deepEqual(inserted,{id:inserted.id,replayed:false});
  await assertCommand(create,key);
  assert.deepEqual(writes.pop(),{
   sql:`INSERT INTO ${table}(${source},${target},relation_type,notes,${game?'admin_confirmed,relation_source,':''}admin_revision)
   SELECT ?,?,?,?,${game?"?,'manual',":''}1 WHERE ${guard} AND ${duplicate} RETURNING id`,
   args:[...values,...proof,0,...duplicateArgs],
  });
  assert.deepEqual(await writeRelation(recorded,actor,key,create),{id:inserted.id,replayed:true});
  assert.equal(writes.length,0);
  await assert.rejects(writeRelation(f.db,actor,key,{...create,notes:'different'}),failure(409,'IDEMPOTENCY_CONFLICT'));
  await assert.rejects(writeRelation(f.db,actor,'legacy-duplicate-'+domain,create),failure(409,'RELATION_STATE_CHANGED'));
  await assert.rejects(writeRelation(f.db,actor,'legacy-invalid-'+domain,{...create,extra:1}),failure(400,'INVALID_RELATION'));
  const edit={...create,id:inserted.id,revision:1};
  const editKey='legacy-edit-'+domain;
  assert.deepEqual(await writeRelation(recorded,actor,editKey,edit),{id:inserted.id,replayed:false});
  await assertCommand(edit,editKey,inserted.id);
  assert.deepEqual(writes.pop(),{
   sql:`UPDATE ${table} SET ${source}=?,${target}=?,relation_type=?,notes=?,${game?'admin_confirmed=?,':''}admin_revision=admin_revision+1
   WHERE id=? AND admin_revision=? AND archived_at IS NULL ${game?"AND relation_source='manual'":''} AND ${guard} AND ${duplicate} RETURNING id`,
   args:[...values,inserted.id,1,...proof,inserted.id,...duplicateArgs],
  });
  const archive={domain,action:'archive',id:inserted.id,revision:2};
  const archiveKey='legacy-archive-'+domain;
  assert.deepEqual(await writeRelation(recorded,actor,archiveKey,archive),{id:inserted.id,replayed:false});
  await assertCommand(archive,archiveKey,inserted.id);
  assert.deepEqual(writes.pop(),{
   sql:`UPDATE ${table} SET archived_at=CURRENT_TIMESTAMP,admin_revision=admin_revision+1 WHERE id=? AND admin_revision=? AND archived_at IS NULL ${game?"AND relation_source='manual'":''} RETURNING id`,
   args:[inserted.id,2],
  });
  assert.equal(writes.length,0);
  await assert.rejects(writeRelation(f.db,actor,'legacy-archive-stale-'+domain,archive),failure(409,'RELATION_STATE_CHANGED'));
 }
});

test('D21 legacy sync input, exact SQL and bindings, result and conflict',async t=>{
 const f=await local(t),auth=await accessFixture();
 t.after(auth.restore);
 const jwt=await auth.token();
 const trace:{sql:string;args:unknown[]}[]=[];
 const db={prepare(sql:string){
  const stmt=f.db.prepare(sql);
  return {bind:(...args:unknown[])=>{trace.push({sql,args});return stmt.bind(...args);}};
 }} as unknown as D1Database;
 const key='legacy-sync-contract';
 const call=(body:Record<string,unknown>)=>handleBggAdminRequest(
  new Request('http://localhost/api/admin/bgg',{method:'POST',body:JSON.stringify(body),headers:{
   Origin:'http://localhost','Content-Type':'application/json','X-NotBGG-Request':'1',
   'Idempotency-Key':key,'Cf-Access-Jwt-Assertion':jwt,
  }}),
  {...auth.bindings,DB:db,BGG_API_TOKEN:'fixture-bgg-secret',NOTBGG_WRITE_LIMITER:{limit:async()=>({success:true})}},
  {sleep:async()=>{},fetcher:async input=>new URL(String(input)).searchParams.get('id')==='900001'
   ? new Response(bggXml(900001)) : new Response(null,{status:404})},
 );
 const invalid=await call({action:'sync',ids:[900001],extra:true});
 assert.equal(invalid.status,400);
 assert.deepEqual(await invalid.json(),{success:false,error:{code:'INVALID_BGG_QUERY'}});
 assert.equal(trace.length,0);
 const body={action:'sync',ids:[900001,900002]};
 const create=await call(body);
 const results=[{bggId:900001,status:'success',code:null},{bggId:900002,status:'failed',code:'BGG_HTTP_404'}];
 assert.equal(create.status,201);
 assert.deepEqual(await create.json(),{success:true,data:{results,replayed:false}});
 const requestKey=await digest(['bgg-sync','verified-admin-subject',key]);
 const owner=trace[1]?.args[0];
 assert.match(String(owner),/^[a-f0-9-]{36}$/);
 const read={sql:'SELECT request_hash,results_json FROM v2_bgg_sync_commands WHERE request_key=?',args:[requestKey]};
 const started=(id:number)=>({
  sql:`INSERT INTO bgg_games(bgg_id,name,last_attempt_at,sync_status,sync_owner) SELECT ?,'Pending',CURRENT_TIMESTAMP,'syncing',?
    WHERE EXISTS(SELECT 1 FROM v2_bgg_sync_gate WHERE owner=? AND lease_until>=unixepoch('now')*1000)
    ON CONFLICT(bgg_id) DO UPDATE SET last_attempt_at=CURRENT_TIMESTAMP,sync_status='syncing',sync_owner=excluded.sync_owner RETURNING bgg_id`,
  args:[id,owner,owner],
 });
 const game=parseBggGameXml(bggXml(900001));
 assert.deepEqual(trace,[
  read,
  {sql:`UPDATE v2_bgg_sync_gate SET owner=?,lease_until=unixepoch('now')*1000+120000
 WHERE id=1 AND lease_until<unixepoch('now')*1000 AND next_allowed<=unixepoch('now')*1000 RETURNING id`,args:[owner]},
  started(900001),
  {sql:`UPDATE bgg_games SET name=?,game_type=?,is_expansion=?,cache_json=?,last_success_at=CURRENT_TIMESTAMP,last_error_code=NULL,sync_status='success',ignored_at=NULL,ignored_by=NULL,ignored_reason=NULL,updated_at=CURRENT_TIMESTAMP
    WHERE bgg_id=? AND EXISTS(SELECT 1 FROM v2_bgg_sync_gate WHERE owner=? AND lease_until>=unixepoch('now')*1000) RETURNING bgg_id`,
   args:[game.name,game.gameType,Number(game.isExpansion),JSON.stringify(game),900001,owner]},
  started(900002),
  {sql:`UPDATE bgg_games SET last_error_code=?,sync_status='failed' WHERE bgg_id=? AND EXISTS(SELECT 1 FROM v2_bgg_sync_gate WHERE owner=? AND lease_until>=unixepoch('now')*1000) RETURNING bgg_id`,
   args:['BGG_HTTP_404',900002,owner]},
  {sql:'INSERT INTO v2_bgg_sync_commands(request_key,request_hash,results_json) VALUES(?,?,?)',args:[requestKey,await digest(body.ids),JSON.stringify(results)]},
  {sql:`UPDATE v2_bgg_sync_gate SET owner=NULL,lease_until=0,next_allowed=unixepoch('now')*1000+3000 WHERE id=1 AND owner=?`,args:[owner]},
 ]);
 trace.length=0;
 const replay=await call(body);
 assert.equal(replay.status,200);
 assert.deepEqual(await replay.json(),{success:true,data:{results,replayed:true}});
 const conflict=await call({...body,ids:[900002]});
 assert.equal(conflict.status,409);
 assert.deepEqual(await conflict.json(),{success:false,error:{code:'IDEMPOTENCY_CONFLICT'}});
 assert.deepEqual(trace,[read,read]);
});
