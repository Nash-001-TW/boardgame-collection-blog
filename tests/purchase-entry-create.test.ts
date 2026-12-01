import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync,readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { build } from 'esbuild';
import { sqliteD1 } from './helpers/sqlite-d1.ts';
import { isolatedNotBggD1,migrateIsolatedD1 } from './helpers/notbgg-local-d1.ts';
import { accessFixture } from './helpers/notbgg-access-fixture.ts';
import { deserializeGameRef } from '../src/lib/game-identity.ts';
import { NotBggRepository } from '../src/lib/notbgg-repository.ts';
import { CollectionV2Writer } from '../src/lib/collection-v2-management.ts';
import { writeCollectionCopy } from '../src/lib/collection-copies.ts';
import { readPurchase,readPurchases,writePurchase } from '../src/lib/purchase-admin.ts';
import { handlePurchaseAdminRequest } from '../src/lib/purchase-admin-api.ts';
import { writePurchaseEntry } from '../src/lib/purchase-entry.ts';
import { readSeriesSpending } from '../src/lib/series-spending.ts';
import { evaluateCollectionProgress,readCollectionProgress } from '../src/lib/collection-progress.ts';

const ref=deserializeGameRef('NotBGG:000001');
if(ref.source!=='notbgg')throw new Error('Expected NotBGG fixture');
const order={currency:'TWD',amount:1500,received:true};
const fresh={...order,action:'new',ref,displayName:'Purchase fixture',createCopy:true,seal:'sealed',trade:'new'};
const context={actor:'fixture',scope:'production' as const,idempotencyKey:'legacy-create',createCopy:true,seal:'sealed',trade:'new'};
const createData={displayName:'Purchase fixture',acquisitionStatus:'owned'};
const tables=['v2_collection_items','v2_collection_events','v2_collection_management','v2_owned_copies',
 'v2_collection_copy_commands','v2_purchase_orders','v2_purchase_order_lines','v2_purchase_allocations',
 'v2_purchase_admin_commands','v2_acquisitions'];
const count=(db:DatabaseSync)=>tables.map(table=>Number(db.prepare('SELECT count(*) n FROM '+table).get()?.n));
const command=(sqlite:DatabaseSync)=>sqlite.prepare('SELECT request_key,request_hash,result_id FROM v2_purchase_admin_commands ORDER BY request_key').all();

async function seed(db:D1Database){
 await new NotBggRepository(db).create({name:'Purchase fixture',type:'boardgame'},{actor:'fixture',idempotencyKey:'notbgg-seed'});
}
async function fixture(){
 const sqlite=new DatabaseSync(':memory:');
 sqlite.exec('PRAGMA foreign_keys=ON');
 for(const name of readdirSync('migrations').filter(name=>name.endsWith('.sql')).sort()){
  sqlite.exec(readFileSync('migrations/'+name,'utf8').replace(/^\uFEFF/,''));
 }
 const db=sqliteD1(sqlite);
 await seed(db);
 return {sqlite,db,writer:new CollectionV2Writer(db)};
}
const legacyOrder=(collectionId:number)=>({id:0,revision:0,date:'',merchant:'',reference:'',currency:'TWD',
 shipping:0,tax:0,fee:0,discount:0,refunded:0,status:'paid',notes:'',method:'direct',
 lines:[{collectionId,description:'Fixture',quantity:1,price:1500,discount:0,allocated:1500}]});
const legacyCopy={expectedRevision:1,label:'',language:'',edition:'',seal:'unsealed',trade:'secondhand_used'};

test('X01/X05/X10 receive, preorder, existing copy, only, integer TWD and collection progress',async()=>{
 const {db,sqlite,writer}=await fixture();
 try{
  for(const received of [true,false]){
   const input={...fresh,received,createCopy:received,confirmExisting:true,
    ...(received?{}:{seal:undefined,trade:undefined})};
   const result=await writePurchaseEntry(db,'fixture','create-'+received,input);
   assert.equal(result.copyId!==null,received);
   assert.equal((await writer.get(result.collectionId,'production'))?.acquisition_status,received?'owned':'preordered');
   const orderRead=await readPurchase(db,result.orderId);
   assert.equal(orderRead.order.paid_minor,1500);
   assert.equal(orderRead.lines[0].quantity,1);
   assert.equal(orderRead.lines[0].unit_price_minor,1500);
   assert.equal(orderRead.allocations[0].allocated_minor,1500);
   assert.equal(orderRead.allocations[0].allocation_method,'direct');
   assert.equal(orderRead.locked,false);
   if(!received){
    const progress=await readCollectionProgress(db,result.collectionId,'production');
    assert(progress);
    const {steps}=evaluateCollectionProgress(progress);
    assert.deepEqual(steps.find(step=>step.stage==='copy'),{stage:'copy',state:'blocked',reason:'delivery',action:{kind:'arrival'}});
    assert.deepEqual(steps.find(step=>step.stage==='purchase'),{stage:'purchase',state:'done'});
   }
   const only=await writePurchaseEntry(db,'fixture','only-'+received+'-key',{...order,action:'only',received,
    collectionId:result.collectionId,confirmDuplicate:true});
   assert.equal(only.copyId,null);
  }
  const target=await writer.create(ref,createData,{...context,createCopy:false,seal:undefined,trade:undefined});
  const copy={...order,action:'copy',collectionId:target.collectionId,revision:1,seal:'unsealed',trade:'unknown'};
  for(const bad of [{...copy,received:false},{...copy,seal:undefined},{...copy,trade:undefined},
   {...fresh,received:false},{...fresh,createCopy:false},{...fresh,currency:'USD'}]){
   const before=count(sqlite);
   await assert.rejects(writePurchaseEntry(db,'fixture','invalid-key',bad),/INVALID/);
   assert.deepEqual(count(sqlite),before);
  }
  const added=await writePurchaseEntry(db,'fixture','valid-copy',copy);
  assert(added.copyId);
  assert.equal((await writer.get(target.collectionId,'production'))?.revision,2);
  for(const amount of [0,1,1500,1_000_000_000_000]){
   const result=await writePurchaseEntry(db,'fixture','amount-'+amount,{...order,amount,
    action:'only',collectionId:target.collectionId,confirmDuplicate:true});
   const saved=await readPurchase(db,result.orderId);
   assert.equal(saved.order.paid_minor,amount);
   assert.equal(saved.allocations[0].allocated_minor,amount);
  }
  for(const amount of [-1,0.1,'',null,1_000_000_000_001]){
   await assert.rejects(writePurchaseEntry(db,'fixture','invalid-money',{...fresh,amount}),/INVALID_PURCHASE_INPUT/);
  }
  const purchases=await readPurchases(db,new URLSearchParams({collection:String(target.collectionId)}));
  assert(purchases.costs.some(row=>row.allocated_minor===1_000_000_003_001));
  const series=await readSeriesSpending(db,target.collectionId);
  assert.equal(series.status,'ready');
  assert.deepEqual(series.totals,[{currency_code:'TWD',allocated_minor:1_000_000_003_001}]);
  assert.equal(count(sqlite).at(-1),0);
 }finally{sqlite.close();}
});

test('X02 failure at every statement rolls back all graph rows',async()=>{
 const {db,sqlite,writer}=await fixture();
 try{
  const current=await writer.create(ref,createData,{...context,createCopy:false,seal:undefined,trade:undefined});
  const original=db.batch.bind(db);
  for(const body of [
   {...fresh,confirmExisting:true},
   {...fresh,confirmExisting:false,ref:{source:'bgg',bggId:900001}},
   {...order,action:'copy',collectionId:current.collectionId,revision:1,seal:'sealed',trade:'new'},
   {...order,action:'only',collectionId:current.collectionId},
  ]){
   sqlite.prepare('INSERT OR IGNORE INTO bgg_games(bgg_id,name,last_success_at,cache_json) VALUES (900001,?,CURRENT_TIMESTAMP,?)')
    .run('Synced fixture',JSON.stringify({bggId:900001,name:'Synced fixture',gameType:'boardgame'}));
   let size=1;
   for(let failAt=0;failAt<size;failAt++){
    const before=count(sqlite), receipts=command(sqlite);
    db.batch=<T>(statements:D1PreparedStatement[])=>{
     size=statements.length;
     return original<T>(statements.map((statement,index)=>index===failAt?db.prepare('SELECT * FROM injected_failure'):statement));
    };
    await assert.rejects(writePurchaseEntry(db,'fixture','fail-every-statement',body),/injected_failure/);
    assert.deepEqual(count(sqlite),before);
    assert.deepEqual(command(sqlite),receipts);
    assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM v2_games WHERE bgg_id=900001').get()?.n,0);
   }
  }
 }finally{sqlite.close();}
});

test('X03/X06 replay, parallel requests, response loss, actor and duplicate confirmations',async()=>{
 const {db,sqlite}=await fixture();
 try{
  const original=db.batch.bind(db);
  let drop=true;
  db.batch=async<T>(statements:D1PreparedStatement[])=>{
   const result=await original<T>(statements);
   if(drop){drop=false;throw new Error('Fixture response lost after commit');}
   return result;
  };
  const first=await writePurchaseEntry(db,'fixture','lost-reply',fresh);
  assert(first.replayed);
  assert.deepEqual(await writePurchaseEntry(db,'fixture','lost-reply',fresh),first);
  await assert.rejects(writePurchaseEntry(db,'fixture','lost-reply',{...fresh,amount:1}),/IDEMPOTENCY_CONFLICT/);
  await assert.rejects(writePurchaseEntry(db,'other','lost-reply',fresh),/EXISTING_COLLECTION_CONFIRM_REQUIRED/);
  const another=await writePurchaseEntry(db,'other','lost-reply',{...fresh,confirmExisting:true});
  assert.notEqual(another.orderId,first.orderId);
  const input={...order,action:'copy',collectionId:first.collectionId,revision:1,seal:'sealed',trade:'new'};
  await assert.rejects(writePurchaseEntry(db,'fixture','parallel-key',input),error=>{
   assert.deepEqual((error as {duplicates?:{id:number}[]}).duplicates?.map(o=>o.id),[first.orderId]);return true;
  });
  const confirmed={...input,confirmDuplicate:true};
  const [a,b]=await Promise.all([writePurchaseEntry(db,'fixture','parallel-key',confirmed),
   writePurchaseEntry(db,'fixture','parallel-key',confirmed)]);
  assert.deepEqual({...a,replayed:true},{...b,replayed:true});
  assert.notEqual(a.replayed,b.replayed);
  assert.equal((await writePurchaseEntry(db,'fixture','parallel-key',confirmed)).copyId,a.copyId);
 }finally{sqlite.close();}
});

test('X04 races after preflight: archive, revision, relink, duplicate, NotBGG archive and BGG sync',async()=>{
 for(const race of ['archive','revision','relink','duplicate','game archive','bgg sync']){
  const {db,sqlite,writer}=await fixture();
  try{
   const target=await writer.create(ref,createData,{...context,createCopy:false,seal:undefined,trade:undefined});
   if(race==='bgg sync')sqlite.prepare(`INSERT INTO bgg_games(bgg_id,name,last_success_at,cache_json)
    VALUES(900001,'BGG fixture',CURRENT_TIMESTAMP,?)`).run(JSON.stringify({bggId:900001,name:'BGG fixture',gameType:'boardgame'}));
   const original=db.batch.bind(db);
   db.batch=async<T>(statements:D1PreparedStatement[])=>{
    db.batch=original;
    if(race==='archive')await writer.update(target.collectionId,null,{actor:'fixture',scope:'production',expectedRevision:1},true);
    if(race==='revision')await writer.update(target.collectionId,createData,{actor:'fixture',scope:'production',expectedRevision:1});
    if(race==='relink')sqlite.prepare('UPDATE v2_collection_items SET game_id=NULL WHERE id=?').run(target.collectionId);
    if(race==='duplicate')await writePurchase(db,'fixture','race-legacy',legacyOrder(target.collectionId));
    if(race==='game archive')await new NotBggRepository(db).archive(ref.notBggId,{actor:'fixture',expectedRevision:1});
    if(race==='bgg sync')sqlite.exec("UPDATE bgg_games SET cache_json=json_set(cache_json,'$.year',2026) WHERE bgg_id=900001");
    return original<T>(statements);
   };
   const body=race==='bgg sync'?{...fresh,ref:{source:'bgg',bggId:900001}}
    :race==='game archive'?{...fresh,confirmExisting:true}
    :{...order,action:'copy',collectionId:target.collectionId,revision:1,seal:'sealed',trade:'new'};
   await assert.rejects(writePurchaseEntry(db,'fixture','race-entry',body),
    race==='duplicate'?/PURCHASE_DUPLICATE_CONFIRM_REQUIRED/:/PURCHASE_STATE_CHANGED/);
   assert.equal(count(sqlite)[3],0);
   assert.equal(count(sqlite)[5],race==='duplicate'?1:0);
   assert.equal(count(sqlite)[0],1);
  }finally{sqlite.close();}
 }
});

function record(db:D1Database,trace:unknown[]){
 const original=db.prepare.bind(db);
 const originalBatch=db.batch.bind(db);
 const prepared=new WeakMap<D1PreparedStatement,[string,unknown[]]>();
 db.prepare=(sql:string)=>{
  const statement=original(sql);
  trace.push(sql);
  prepared.set(statement,[sql,[]]);
  const bind=statement.bind.bind(statement);
  statement.bind=(...args:unknown[])=>{
   trace.push(args);
   const bound=bind(...args);
   prepared.set(bound,[sql,args]);
   return bound;
  };
  return statement;
 };
 db.batch=<T>(statements:D1PreparedStatement[])=>{
  trace.push(statements.map(statement=>prepared.get(statement)));
  return originalBatch<T>(statements);
 };
}
for(const revision of ['1086568','716d209'])test(`X07 exact ${revision} SQL, positional arguments and existing receipts`,async t=>{
 const baselineFiles=new Set<string>();
 const {outputFiles}=await build({stdin:{contents:`
  export {CollectionV2Writer} from './src/lib/collection-v2-management';
  export {writeCollectionCopy} from './src/lib/collection-copies';
  export {writePurchase} from './src/lib/purchase-admin';
 `,resolveDir:process.cwd()},platform:'node',format:'cjs',bundle:true,packages:'external',write:false,
 define:{'import.meta.env':'undefined'},plugins:[{name:'baseline-legacy-service',setup(builder){
  builder.onLoad({filter:/[\\/](collection-v2-management|collection-copies|purchase-admin)\.ts$/},args=>{
   const name=args.path.replaceAll('\\','/').split('/').at(-1);
   assert(name);
   baselineFiles.add(name);
   return {contents:execFileSync('git',['show',revision+':src/lib/'+name],{encoding:'utf8'}),loader:'ts'};
  });
 }}]});
 assert.deepEqual([...baselineFiles].sort(),['collection-copies.ts','collection-v2-management.ts','purchase-admin.ts']);
 const module={exports:{}};
 new Function('require','module','exports',outputFiles[0].text)(createRequire(import.meta.url),module,module.exports);
 const baseline=module.exports as {CollectionV2Writer:typeof CollectionV2Writer;writeCollectionCopy:typeof writeCollectionCopy;writePurchase:typeof writePurchase};
 const current={CollectionV2Writer,writeCollectionCopy,writePurchase};
 const [oldDb,newDb]=await Promise.all([fixture(),fixture()]);
 let uuid=0;
 const run=async(implementation:typeof current,db:D1Database,update=true)=>{
  uuid=0;
  const writer=new implementation.CollectionV2Writer(db);
  const created=await writer.create(ref,createData,context);
  const bgg=await writer.create({source:'bgg',bggId:900001},createData,
   {...context,idempotencyKey:'legacy-bgg-create',seal:undefined,trade:undefined});
  const copy=await implementation.writeCollectionCopy(db,created.collectionId,'production','fixture','legacy-copy',legacyCopy,false);
  const copyEdit=await implementation.writeCollectionCopy(db,created.collectionId,'production','fixture','legacy-edit-copy',
   {expectedRevision:2,copyId:copy.copyId,label:'Updated',language:'en',edition:''},true);
  const purchase=await implementation.writePurchase(db,'fixture','legacy-order',legacyOrder(created.collectionId));
  const purchaseEdit=await implementation.writePurchase(db,'fixture','legacy-edit-order',
   {...legacyOrder(created.collectionId),id:purchase.id,revision:1,merchant:'Edited'});
  if(update&&revision==='716d209')await writer.update(bgg.collectionId,
   {displayName:'Updated fixture',acquisitionStatus:'owned',language:'en',edition:'Retail'},
   {actor:'fixture',scope:'production',expectedRevision:1});
  return {created,bgg,copy,copyEdit,purchase,purchaseEdit};
 };
 try{
  for(const {sqlite} of [oldDb,newDb]){
   sqlite.prepare(`INSERT INTO bgg_games(bgg_id,name,last_success_at,cache_json)
    VALUES(900001,'BGG fixture',CURRENT_TIMESTAMP,?)`)
    .run(JSON.stringify({bggId:900001,name:'BGG fixture',gameType:'boardgame'}));
  }
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-01T00:00:00Z')});
  t.mock.method(crypto,'randomUUID',()=> 'f0000000-0000-4000-8000-'+String(++uuid).padStart(12,'0'));
  const oldTrace:unknown[]=[],newTrace:unknown[]=[];
  record(oldDb.db,oldTrace);record(newDb.db,newTrace);
  const original=await run(baseline,oldDb.db);
  assert.deepEqual(await run(current,newDb.db),original);
  assert.deepEqual(newTrace,oldTrace);
  const replayed=await run(current,oldDb.db,false);
  for(const key of Object.keys(original) as (keyof typeof original)[]){
   assert.deepEqual(replayed[key],{...original[key],replayed:true});
  }
 }finally{oldDb.sqlite.close();newDb.sqlite.close();}
});

test('X08 Miniflare D1 read/write row metadata and statement counts',async t=>{
 const {db,dispose}=await isolatedNotBggD1();
 try{
  await migrateIsolatedD1(db);await seed(db);
  const bgg={bggId:900001,name:'Synced fixture',gameType:'boardgame'};
  await db.prepare(`INSERT INTO bgg_games(bgg_id,name,last_success_at,cache_json)
   VALUES(900001,?,CURRENT_TIMESTAMP,?)`).bind(bgg.name,JSON.stringify(bgg)).run();
  const counts:{phase:string;reads:number;writes:number;statements:number}[]=[];
  const save=(phase:string,rows:D1Result[])=>counts.push({phase,reads:rows.reduce((sum,row)=>sum+row.meta.rows_read,0),
   writes:rows.reduce((sum,row)=>sum+row.meta.rows_written,0),statements:rows.length});
  const wrapped={
   prepare(sql:string){
    const statement=db.prepare(sql);
    return {...statement,bind(...args:unknown[]){
     const bound=statement.bind(...args);
     return {raw:bound,async first(){
      const rows=await bound.all();
      save('read',[rows]);return rows.results[0]??null;
     }};
    }};
   },
   async batch(statements:{raw:D1PreparedStatement}[]){
    const result=await db.batch(statements.map(s=>s.raw));
    save('batch',result);return result;
   },
  } as unknown as D1Database;
  let existing=0;
  for(const action of ['new','copy','only','new-bgg']){
   counts.length=0;
   const body=action==='new'?fresh:action==='new-bgg'?{...fresh,ref:{source:'bgg',bggId:bgg.bggId}}:{...order,action,collectionId:existing,confirmDuplicate:true,
    ...(action==='copy'?{revision:1,seal:'unsealed',trade:'unknown'}:{})};
   const result=await writePurchaseEntry(wrapped,'fixture','measure-'+action,body);
   existing=result.collectionId;
   assert.equal(counts.filter(row=>row.phase==='batch').length,1);
   assert(counts.findIndex(row=>row.phase==='batch')<=4);
   t.diagnostic(JSON.stringify({action,counts}));
  }
 }finally{await dispose();}
});

test('X11 authentication, administrator, origin, quota, request size and scope',async t=>{
 const auth=await accessFixture();
 t.after(auth.restore);
 const token=await auth.token();
 const db={} as D1Database;
 const bindings={...auth.bindings,DB:db,NOTBGG_WRITE_LIMITER:{limit:async()=>({success:true})}};
 const path='https://fixture.test/api/admin/purchases/entry';
 const headers={'Cf-Access-Jwt-Assertion':token,Origin:'https://fixture.test','X-NotBGG-Request':'1',
  'Content-Type':'application/json','Idempotency-Key':'fixture-idempotency'};
 let called=0;
 const writer=async()=>{called++;return {replayed:false};};
 const run=(overrides:Record<string,string>,custom=bindings,url=path)=>
  handlePurchaseAdminRequest(new Request(url,{method:'POST',headers:{...headers,...overrides},body:'{}'}),custom,writer);
 assert.equal((await run({'Cf-Access-Jwt-Assertion':''})).status,401);
 assert.equal((await run({'Cf-Access-Jwt-Assertion':await auth.token({email:'outsider@example.invalid'})})).status,403);
 assert.equal((await run({Origin:'https://other.test'})).status,403);
 assert.equal((await run({}, {...bindings,NOTBGG_WRITE_LIMITER:{limit:async()=>({success:false})}})).status,429);
 assert.equal((await run({'Content-Length':'262145'})).status,413);
 assert.equal((await run({},bindings,path+'?scope=test')).status,404);
 assert.equal(called,0);
 assert.equal((await run({})).status,201);
 assert.equal(called,1);
});
