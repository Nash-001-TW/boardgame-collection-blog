import assert from 'node:assert/strict';
import test, {type TestContext} from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { readdirSync,readFileSync } from 'node:fs';
import { sqliteD1 } from './helpers/sqlite-d1.ts';
import { isolatedNotBggD1,migrateIsolatedD1 } from './helpers/notbgg-local-d1.ts';
import { accessFixture } from './helpers/notbgg-access-fixture.ts';
import { readPurchaseArrival, writePurchaseArrival, removeArrivalOwned } from '../src/lib/purchase-arrival.ts';
import { readPurchase,readPurchases,writePurchase } from '../src/lib/purchase-admin.ts';
import { getGames } from '../src/lib/games.ts';
import { readPublicGameCollection } from '../src/lib/public-game-collection.ts';
import { readCollectionHeader } from '../src/lib/collection-v2-management.ts';
import { readSeriesSpending } from '../src/lib/series-spending.ts';
import { readCollectionProgress,evaluateCollectionProgress } from '../src/lib/collection-progress.ts';
import { writePurchaseEntry } from '../src/lib/purchase-entry.ts';
import { handlePurchaseAdminRequest } from '../src/lib/purchase-admin-api.ts';

const item=(id:number)=>({id,revision:0,language:'en',edition:'Retail',seal:'sealed',trade:'new'});
const orderLine=(collectionId:number,quantity=1)=>({collectionId,description:'Fixture',quantity,price:100,discount:0,allocated:100*quantity});
const writeOrder=(db:D1Database,key:string,status:string,lines:ReturnType<typeof orderLine>[])=>writePurchase(db,'fixture',key,{
 id:0,revision:0,date:'',merchant:'',reference:'',currency:'TWD',shipping:0,tax:0,fee:0,discount:0,refunded:0,
 status,notes:'',method:'direct',lines,confirmDuplicate:true,
});
const arrival=(db:D1Database,collections=[item(1)],orders:{id:number;revision:number}[]=[],key='arrival-fixture',actor='fixture')=>
 writePurchaseArrival(db,actor,key,{collections,orders});
function fixture(t:TestContext) {
 const sqlite=new DatabaseSync(':memory:');
 t.after(()=>sqlite.close());
 sqlite.exec('PRAGMA foreign_keys=ON');
 for(const name of readdirSync('migrations').filter(name=>name.endsWith('.sql')).sort())
  sqlite.exec(readFileSync('migrations/'+name,'utf8').replace(/^\uFEFF/,''));
 const db=sqliteD1(sqlite);
 sqlite.exec("INSERT INTO v2_games(id,bgg_id,primary_name) VALUES(1,900001,'Fixture')");
 const insert=sqlite.prepare("INSERT INTO v2_collection_items(id,game_id,display_name,notes,acquisition_status) VALUES(?,1,?,?,'preordered')");
 for(let id=1;id<=11;id++)insert.run(id,'Fixture '+id,null);
 return {db,sqlite};
}
const tables=['v2_collection_items','v2_collection_events','v2_collection_management','v2_owned_copies',
 'v2_collection_copy_commands','v2_purchase_orders','v2_purchase_order_lines','v2_purchase_allocations',
 'v2_purchase_admin_commands','v2_acquisitions'];
function graph(sqlite:DatabaseSync){
 return tables.map(table=>sqlite.prepare('SELECT * FROM '+table).all());
}
const exact=(value:unknown)=>JSON.parse(JSON.stringify(value));

test('Y01 notes and multi-item arrival, Y08 no purchase, Y09 progress',async t=>{
 const {db,sqlite}=fixture(t);
 const inputs=[null,'plain text','{"owned":true}','{"owned":false}','[{"owned":false}]',
  ' { "keep" : [ 1, {"owned":false} ], "o\\u0077ned": 0, "other": 1e2 } ',
  '{"owned":0,"owned":1,"a": 3}', '{"other": 1}', '{invalid'];
 const expected=[null,'plain text','{}','{}','[{"owned":false}]',
  ' { "keep" : [ 1, {"owned":false} ], "other": 1e2 } ','{"a": 3}','{"other": 1}','{invalid'];
 for(const [index,note] of inputs.entries()){
  sqlite.prepare('UPDATE v2_collection_items SET notes=? WHERE id=?').run(note,index+1);
  assert.equal(removeArrivalOwned(note),expected[index]);
 }
 const initial=await readCollectionProgress(db,1,'production');
 assert(initial);
 assert.equal(evaluateCollectionProgress(initial).primary?.kind,'purchase');
 assert.equal(evaluateCollectionProgress(initial).secondary[0]?.kind,'arrival');
 const result=await arrival(db,inputs.map((_,index)=>item(index+1)));
 assert(result.collections.every(({hasPurchase,copyId})=>!hasPurchase&&copyId>0));
 assert.deepEqual(sqlite.prepare('SELECT notes FROM v2_collection_items WHERE id<=9 ORDER BY id').all().map(row=>row.notes),expected);
 assert.equal(sqlite.prepare("SELECT count(*) n FROM v2_collection_items WHERE acquisition_status='owned'").get()?.n,9);
 assert.equal(sqlite.prepare('SELECT count(*) n FROM v2_collection_events WHERE revision=1').get()?.n,9);
 assert.equal(sqlite.prepare("SELECT count(*) n FROM v2_owned_copies WHERE language_code='en' AND edition='Retail' AND seal_status='sealed' AND trade_condition='new'").get()?.n,9);
 const after=await readCollectionProgress(db,1,'production');
 assert(after);
 assert.equal(after.owned,true);
 assert.equal((await readCollectionHeader(db,6,'production'))?.owned,1);
 assert.equal(evaluateCollectionProgress(after).steps[0].state,'done');
});

test('Y02 inject failure at every write statement',async t=>{
 const {db,sqlite}=fixture(t);
 const {id}=await writeOrder(db,'seed-paid','paid',[orderLine(1),orderLine(2)]);
 const baseline=graph(sqlite);
 const batch=db.batch.bind(db);
 let size=1;
 for(let index=0;index<size;index++){
  db.batch=<T>(statements:D1PreparedStatement[])=>{
   if(statements.length===2)return batch<T>(statements);
   size=statements.length;
   const injected=statements.slice();
   injected[index]=db.prepare('SELECT * FROM deliberately_missing_arrival_fixture');
   return batch<T>(injected);
  };
  await assert.rejects(arrival(db,[item(1),item(2)],[{id,revision:1}]),/deliberately_missing/);
  assert.deepEqual(graph(sqlite),baseline);
 }
 assert.equal(size,18);
});

test('Y03 parallel, replay, actor isolation, conflict and lost response',async t=>{
 const {db,sqlite}=fixture(t);
 const batch=db.batch.bind(db);
 let lose=true;
 db.batch=async<T>(statements:D1PreparedStatement[])=>{
  const rows=await batch<T>(statements);
  if(statements.length>2&&lose){lose=false;throw Error('Simulated loss after commit');}
  return rows;
 };
 const results=await Promise.all([arrival(db),arrival(db)]);
 assert.deepEqual(results[0].collections,results[1].collections);
 assert.deepEqual(await arrival(db),results[0]);
 await assert.rejects(arrival(db,[item(2)]),/IDEMPOTENCY_CONFLICT/);
 const other=await arrival(db,[item(2)],[],'arrival-fixture','second-admin');
 assert(!other.replayed);
 assert.equal(sqlite.prepare('SELECT count(*) n FROM v2_owned_copies').get()?.n,2);
});

test('Y04 collection and order changes between snapshot and batch',async t=>{
 const races=[
  "INSERT INTO v2_collection_management(collection_item_id,archived_at) VALUES(1,CURRENT_TIMESTAMP)",
  "UPDATE v2_collection_items SET acquisition_status='owned' WHERE id=1",
  "INSERT INTO v2_collection_events(collection_item_id,revision,operation,actor) VALUES(1,1,'update','race'); INSERT INTO v2_collection_management(collection_item_id,revision) VALUES(1,1)",
  "UPDATE v2_purchase_orders SET admin_revision=admin_revision+1 WHERE id=1",
  "UPDATE v2_purchase_orders SET status='cancelled' WHERE id=1",
  "INSERT INTO v2_owned_copies(collection_item_id) VALUES(4); INSERT INTO v2_acquisitions(owned_copy_id,purchase_order_line_id) VALUES(1,1)",
  "INSERT INTO v2_purchase_order_lines(purchase_order_id,line_number,collection_item_id,description,quantity,unit_price_minor) VALUES(1,2,4,'Race',1,0); INSERT INTO v2_purchase_allocations(purchase_order_id,purchase_order_line_id,collection_item_id,allocated_minor) VALUES(1,2,4,0)",
 ];
 for(const race of races){
  const {db,sqlite}=fixture(t);
  const {id}=await writeOrder(db,'seed-paid','paid',[orderLine(1)]);
  const batch=db.batch.bind(db);
  let expected:unknown;
  db.batch=<T>(statements:D1PreparedStatement[])=>{
   if(statements.length>2){sqlite.exec(race);expected=graph(sqlite);}
   return batch<T>(statements);
  };
  await assert.rejects(arrival(db,[item(1),item(2)],[{id,revision:1}]),/ARRIVAL_STATE_CHANGED/);
  assert(expected,race);
  assert.deepEqual(graph(sqlite),expected,race);
 }
});

test('Y05 complete, partial and skipped orders; Y06 financial graph unchanged',async t=>{
 const {db,sqlite}=fixture(t);
 sqlite.exec("UPDATE v2_collection_items SET acquisition_status='owned' WHERE id=3");
 const partial=await writeOrder(db,'seed-partial','paid',[orderLine(1,2),orderLine(2),orderLine(3)]);
 const full=await writeOrder(db,'seed-full','paid',[orderLine(1),orderLine(1)]);
 const unpaid=await writeOrder(db,'seed-open','open',[orderLine(1)]);
 const cancelled=await writeOrder(db,'seed-cancel','cancelled',[orderLine(1)]);
 const readOnly=await writeOrder(db,'seed-readonly','paid',[orderLine(1)]);
 const locked=await writeOrder(db,'seed-locked','paid',[orderLine(1)]);
 const archived=await writeOrder(db,'seed-archive','paid',[orderLine(1),orderLine(4)]);
 const deleted=await writeOrder(db,'seed-deleted','paid',[orderLine(1),orderLine(5)]);
 sqlite.exec("DELETE FROM v2_purchase_allocations WHERE collection_item_id=5; DELETE FROM v2_collection_items WHERE id=5");
 sqlite.prepare('UPDATE v2_purchase_orders SET admin_managed=0 WHERE id=?').run(readOnly.id);
 sqlite.prepare('UPDATE v2_purchase_order_lines SET line_number=2 WHERE purchase_order_id=?').run(locked.id);
 sqlite.exec("INSERT INTO v2_collection_management(collection_item_id,archived_at) VALUES(4,CURRENT_TIMESTAMP)");
 const before=await readPurchaseArrival(db,new URLSearchParams('collection=1'));
 assert(before.collections[0].multiple);
 assert.deepEqual(before.orders.map(order=>order.reason),[null,null,'open','cancelled','readonly','locked','unavailable','unavailable']);
 assert((await readPurchase(db,locked.id)).locked);
 const finance=()=>[
  ...['v2_purchase_order_lines','v2_purchase_allocations','v2_acquisitions'].map(table=>sqlite.prepare('SELECT * FROM '+table).all()),
  sqlite.prepare('SELECT * FROM v2_purchase_orders').all().map(({status,admin_revision,...row})=>row),
 ];
 const initial=finance();
 const costs=async()=>[
  // PUI-V2: covers follow the game link changed below; only the financial columns must stay the same.
  (await readPurchases(db,new URLSearchParams('collection=1'))).costs.map(({cover,cover_is_component_photo,...row})=>row),
  await readSeriesSpending(db,1),
 ];
 const initialCosts=exact(await costs());
 const bggId=getGames().find(game=>game.bggId&&game.bgg)!.bggId;
 sqlite.prepare('UPDATE v2_games SET bgg_id=? WHERE id=1').run(bggId!);
 const publicRead=()=>readPublicGameCollection(db,'BGG:'+bggId,undefined);
 const publicBefore=await publicRead();
 assert.equal(publicBefore.collections.find(row=>row.id===1)?.preordered,true);
 const result=await arrival(db,[item(1)],[{id:partial.id,revision:1},{id:full.id,revision:1}]);
 assert.deepEqual(result.orders.map(row=>[row.id,row.status,row.updated]),[
  [partial.id,'partially_received',true],[full.id,'completed',true],[unpaid.id,'open',false],
  [cancelled.id,'cancelled',false],[readOnly.id,'paid',false],[locked.id,'paid',false],[archived.id,'paid',false],[deleted.id,'paid',false],
 ]);
 assert.deepEqual(finance(),initial);
 assert.deepEqual(exact(await costs()),initialCosts);
 const publicAfter=await publicRead();
 assert.deepEqual(publicAfter.collections.find(row=>row.id===1),{
  ...publicBefore.collections.find(row=>row.id===1),status:'owned',owned:true,preordered:false,
  copyCount:1,inCollectionCopyCount:1,versions:[{language:'en',edition:'Retail',count:1}],
 });
 assert.doesNotMatch(JSON.stringify(publicAfter),/minor|purchase|allocated|currency/i);
 const last=await arrival(db,[item(2)],[{id:partial.id,revision:2}],'second-arrival');
 assert.equal(last.orders[0].status,'completed');
 const changed=await writeOrder(db,'seed-recomputed','paid',[orderLine(6),orderLine(7)]);
 const batch=db.batch.bind(db);
 db.batch=<T>(statements:D1PreparedStatement[])=>{
  if(statements.length>2)sqlite.exec("UPDATE v2_collection_items SET acquisition_status='owned' WHERE id=7");
  return batch<T>(statements);
 };
 const recomputed=await arrival(db,[item(6)],[{id:changed.id,revision:1}],'recomputed-arrival');
 assert.equal(recomputed.orders[0].status,'completed');

});

test('Y07 invalid targets and fields; Y10 existing purchase entry behavior',async t=>{
 const {db,sqlite}=fixture(t);
 sqlite.exec(`UPDATE v2_collection_items SET acquisition_status='owned' WHERE id=2;
  INSERT INTO v2_collection_management(collection_item_id,archived_at) VALUES(3,CURRENT_TIMESTAMP);
  UPDATE v2_collection_items SET record_scope='test' WHERE id=4;
  INSERT INTO v2_owned_copies(collection_item_id) VALUES(5);
  INSERT INTO v2_owned_copies(collection_item_id,inventory_status) VALUES(6,'loaned')`);
 const before=graph(sqlite);
 for(const items of [[],Array.from({length:11},(_,i)=>item(i+1)),[item(1),item(1)],
  [item(2)],[item(3)],[item(4)],[item(5)],[item(6)],[{...item(1),seal:''}],[{...item(1),trade:''}]]){
  await assert.rejects(arrival(db,items),/INVALID|ARRIVAL_STATE_CHANGED/);
  assert.deepEqual(graph(sqlite),before);
 }
 const base={action:'copy',received:true,currency:'TWD',amount:1,collectionId:1,revision:0,seal:'sealed',trade:'new'};
 await assert.rejects(writePurchaseEntry(db,'fixture','entry-preorder',base),{status:409,code:'ARRIVAL_REQUIRED'});
 await assert.rejects(writePurchaseEntry(db,'fixture','entry-preorder',{...base,received:false}),{status:409,code:'ARRIVAL_REQUIRED'});
 assert.deepEqual(graph(sqlite),before);
 const {copyId}=await writePurchaseEntry(db,'fixture','entry-owned',{...base,collectionId:2});
 assert(copyId);
});

test('Y11 request guards',async t=>{
 const auth=await accessFixture();
 t.after(auth.restore);
 const token=await auth.token(),{db}=fixture(t);
 const bindings={...auth.bindings,DB:db,NOTBGG_WRITE_LIMITER:{limit:async()=>({success:true})}};
 const path='https://fixture.test/api/admin/purchases/arrival';
 const headers={'Cf-Access-Jwt-Assertion':token,Origin:'https://fixture.test','X-NotBGG-Request':'1',
  'Content-Type':'application/json','Idempotency-Key':'fixture-idempotency'};
 const run=(overrides:Record<string,string>={},custom=bindings,url=path,method='POST')=>
  handlePurchaseAdminRequest(new Request(url,{method,headers:{...headers,...overrides},
   body:method==='POST'?JSON.stringify({collections:[item(1)],orders:[]}):undefined}),custom,writePurchaseArrival,readPurchaseArrival);
 assert.equal((await run({'Cf-Access-Jwt-Assertion':''})).status,401);
 assert.equal((await run({'Cf-Access-Jwt-Assertion':await auth.token({email:'outsider@example.invalid'})})).status,403);
 assert.equal((await run({Origin:'https://other.test'})).status,403);
 assert.equal((await run({}, {...bindings,NOTBGG_WRITE_LIMITER:{limit:async()=>({success:false})}})).status,429);
 assert.equal((await run({'Content-Length':'262145'})).status,413);
 assert.equal((await run({},bindings,path+'?scope=test')).status,404);
 assert.equal((await run({},bindings,path+'?collection=1','GET')).status,200);
 assert.equal((await run()).status,201);
 assert.equal((await run()).status,200);
});

test('Y11 local D1 metadata for 1 and 10 collections',async t=>{
 const {db,dispose}=await isolatedNotBggD1();
 try{
  await migrateIsolatedD1(db);
  const counts:{reads:number;writes:number;statements:number}[]=[];
  const record=(rows:D1Result[])=>counts.push({
   reads:rows.reduce((n,row)=>n+row.meta.rows_read,0),writes:rows.reduce((n,row)=>n+row.meta.rows_written,0),statements:rows.length,
  });
  const wrapped={
   prepare(sql:string){
    return {bind(...args:unknown[]){
     const raw=db.prepare(sql).bind(...args);
     return {raw,async all(){const result=await raw.all();record([result]);return result;}};
    }};
   },
   async batch(statements:{raw:D1PreparedStatement}[]){
    const result=await db.batch(statements.map(row=>row.raw));
    record(result);
    return result;
   },
  } as unknown as D1Database;
  for(const size of [1,10]){
   const ids=Array.from({length:size},(_,i)=>size*100+i);
   await db.batch(ids.map(id=>db.prepare("INSERT INTO v2_collection_items(id,display_name,acquisition_status) VALUES(?,'Fixture','preordered')").bind(id)));
   const {id}=await writeOrder(db,'order-fixture-'+size,'paid',ids.map(id=>orderLine(id)));
   counts.length=0;
   await arrival(wrapped,ids.map(item),[{id,revision:1}],'arrival-'+size);
   assert.equal(counts.length,4);
   assert.equal(counts[2].statements,7*size+4);
   assert(counts[2].writes>0);
   t.diagnostic(JSON.stringify({size,counts}));
  }
 }finally{await dispose();}
});
