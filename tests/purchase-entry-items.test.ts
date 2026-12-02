import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { accessFixture } from './helpers/notbgg-access-fixture.ts';
import { isolatedNotBggD1,migrateIsolatedD1 } from './helpers/notbgg-local-d1.ts';
import { sqliteD1 } from './helpers/sqlite-d1.ts';
import { handlePurchaseAdminRequest } from '../src/lib/purchase-admin-api.ts';
import { NotBggRepository } from '../src/lib/notbgg-repository.ts';
import { readSeriesSpending } from '../src/lib/series-spending.ts';
import { readPurchase,readPurchases } from '../src/lib/purchase-admin.ts';
import { writePurchaseEntry } from '../src/lib/purchase-entry.ts';

const actor='wf2c-fixture';
const order={received:true,currency:'TWD',amount:100};
const gameTypes=['boardgame','boardgameexpansion','boardgameaccessory'];
const fixtureIds=Array.from({length:12},(_,index)=>99000101+index);
const makeNew=(index:number,extra:Record<string,unknown>={})=>({
 action:'new',ref:{source:'bgg',bggId:fixtureIds[index]},displayName:'Fixture '+index,...extra,
});
const bundle={...order,main:0,items:[makeNew(0),makeNew(1,{allocation:20}),makeNew(2,{allocation:0})]};
const beforeState=(sqlite:DatabaseSync)=>Object.fromEntries([
 'v2_games','v2_collection_items','v2_collection_management','v2_collection_events','v2_owned_copies',
 'v2_collection_copy_commands','v2_collection_relations','v2_purchase_orders','v2_purchase_order_lines',
 'v2_purchase_allocations','v2_purchase_admin_commands','v2_acquisitions',
].map(table=>[table,sqlite.prepare('SELECT * FROM '+table).all()]));

function fixture(){
 const sqlite=new DatabaseSync(':memory:');
 sqlite.exec('PRAGMA foreign_keys=ON');
 for(const name of readdirSync('migrations').filter(name=>name.endsWith('.sql')).sort())
  sqlite.exec(readFileSync('migrations/'+name,'utf8').replace(/^\uFEFF/,''));
 const insert=sqlite.prepare('INSERT INTO bgg_games(bgg_id,name,last_success_at,cache_json) VALUES(?,?,CURRENT_TIMESTAMP,?)');
 fixtureIds.forEach((id,index)=>{
  const name='Fixture '+index;
  insert.run(id,name,JSON.stringify({bggId:id,name,gameType:gameTypes[index]??'boardgame'}));
 });
 return {sqlite,db:sqliteD1(sqlite)};
}

test('Z01/Z05/Z06 order, default collection relations, allocations, zero, and item count',async()=>{
 const {sqlite,db}=fixture();
 try{
  const result=await writePurchaseEntry(db,actor,'bundle-001',bundle);
  assert.equal(result.items.length,3);
  assert(result.items.every(item=>item.copyId===null));
  const relations=sqlite.prepare('SELECT source_item_id,target_item_id,relation_type FROM v2_collection_relations ORDER BY id').all();
  assert.deepEqual(relations.map(row=>[row.source_item_id,row.target_item_id,row.relation_type]),[
   [result.items[1].collectionId,result.items[0].collectionId,'expansion_of'],
   [result.items[2].collectionId,result.items[0].collectionId,'accessory_for'],
  ]);
  const saved=await readPurchase(db,result.orderId);
  assert.equal(saved.order.paid_minor,100);
  assert.deepEqual(saved.lines.map(row=>row.unit_price_minor),[80,20,0]);
  assert.deepEqual(saved.allocations.map(row=>row.allocated_minor),[80,20,0]);
  const current=result.items[0].collectionId;
  const costs=await readPurchases(db,new URLSearchParams({collection:String(current)}));
  assert(costs.costs.some(row=>row.allocated_minor===80));
  const series=await readSeriesSpending(db,current);
  assert.deepEqual(series.totals,[{currency_code:'TWD',allocated_minor:100}]);
  const mix=await writePurchaseEntry(db,actor,'mixed-001',{...order,main:0,confirmDuplicate:true,items:[
   {action:'copy',collectionId:current,revision:1,seal:'unknown',trade:'unknown'},
   {action:'only',collectionId:result.items[1].collectionId},
   makeNew(3,{createCopy:true,seal:'sealed',trade:'new'}),
  ]});
  assert(mix.items[0].copyId);
  assert.equal(mix.items[1].copyId,null);
  assert(mix.items[2].copyId);
  const awaited=await writePurchaseEntry(db,actor,'awaited-001',{...order,received:false,confirmDuplicate:true,items:[
   {action:'only',collectionId:current,allocation:100},makeNew(4,{allocation:0}),
  ]});
  assert.equal(sqlite.prepare('SELECT acquisition_status FROM v2_collection_items WHERE id=?').get(awaited.items[1].collectionId)?.acquisition_status,'preordered');
  const ten=await writePurchaseEntry(db,actor,'ten-items-001',{...order,main:0,amount:1_000_000_000_000,
   items:fixtureIds.slice(0,10).map((_,index)=>makeNew(index,{confirmExisting:true,relation:null}))});
  assert.equal(ten.items.length,10);
  for(const invalid of [
   {...bundle,items:[]},{...bundle,items:[makeNew(0)]},{...bundle,items:fixtureIds.slice(0,11).map((_,index)=>makeNew(index))},
   {...bundle,items:[makeNew(0),makeNew(0)]},
   {...bundle,items:[{action:'only',collectionId:current},{action:'only',collectionId:current}]},
   {...bundle,main:null},{...bundle,amount:19},
   {...bundle,main:null,items:[makeNew(0,{allocation:90}),makeNew(1,{allocation:9})]},
  ])await assert.rejects(writePurchaseEntry(db,actor,'invalid-case',invalid),/INVALID_PURCHASE_INPUT/);
  const {game}=await new NotBggRepository(db).create({name:'Linked game',type:'boardgame'},{actor,idempotencyKey:'link-source'});
  sqlite.prepare(`INSERT INTO notbgg_bgg_links(seq,candidate_bgg_id,bgg_game_id,status,created_by,confirmed_by,linked_at)
   SELECT 1,?,id,'linked',?,?,CURRENT_TIMESTAMP FROM v2_games WHERE bgg_id=?`).run(fixtureIds[0],actor,actor,fixtureIds[0]);
  const linked={action:'new',ref:{source:'notbgg',notBggId:game.notBggId},displayName:'Linked game',confirmExisting:true};
  await assert.rejects(writePurchaseEntry(db,actor,'duplicate-alias',{...order,main:0,items:[
   linked,makeNew(0,{confirmExisting:true}),
  ]}),/INVALID_PURCHASE_INPUT/);
  const mixedSources=await writePurchaseEntry(db,actor,'mixed-sources',{...order,main:0,items:[linked,makeNew(11)]});
  assert.equal(mixedSources.items.length,2);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM v2_acquisitions').get()?.n,0);
 }finally{sqlite.close();}
});

test('Z02 write batch rolls back when any statement fails',async()=>{
 const {sqlite,db}=fixture();
 try{
  const batch=db.batch.bind(db);
  const prepare=db.prepare.bind(db);
  const writes=new WeakSet<D1PreparedStatement>();
  db.prepare=sql=>{
   const statement=prepare(sql);
   const bind=statement.bind.bind(statement);
   return Object.assign(statement,{bind:(...args:unknown[])=>{
    const prepared=bind(...args);
    if(/^\s*INSERT/i.test(sql))writes.add(prepared);
    return prepared;
   }});
  };
  const before=beforeState(sqlite);
  let count=1;
  const input={...bundle,items:[makeNew(0,{createCopy:true,seal:'sealed',trade:'new'}),...bundle.items.slice(1)]};
  for(let failAt=0;failAt<count;failAt++){
   db.batch=<T>(statements:D1PreparedStatement[])=>{
    if(!writes.has(statements[0]))return batch<T>(statements);
    count=statements.length;
    return batch<T>(statements.map((statement,index)=>index===failAt?prepare('SELECT * FROM wf2c_injected_failure'):statement));
   };
   await assert.rejects(writePurchaseEntry(db,actor,'failure-every',input),/wf2c_injected_failure/);
   assert.deepEqual(beforeState(sqlite),before);
  }
 }finally{sqlite.close();}
});

test('Z03 replay, same key in parallel, lost response and single format conflict',async()=>{
 const {sqlite,db}=fixture();
 try{
  const [one,two]=await Promise.all([1,2].map(()=>writePurchaseEntry(db,actor,'replay-shared',bundle)));
  assert.deepEqual(two,{...one,replayed:two.replayed});
  assert.notEqual(one.replayed,two.replayed);
  assert.deepEqual(await writePurchaseEntry(db,actor,'replay-shared',bundle),{...one,replayed:true});
  const single={...order,...makeNew(4),action:'new'};
  await assert.rejects(writePurchaseEntry(db,actor,'replay-shared',single),/IDEMPOTENCY_CONFLICT/);
  await assert.rejects(writePurchaseEntry(db,actor,'replay-shared',{...bundle,amount:101}),/IDEMPOTENCY_CONFLICT/);
  const legacy=await writePurchaseEntry(db,actor,'single-shared',single);
  assert.deepEqual(await writePurchaseEntry(db,actor,'single-shared',single),{...legacy,replayed:true});
  await assert.rejects(writePurchaseEntry(db,actor,'single-shared',bundle),/IDEMPOTENCY_CONFLICT/);
  const batch=db.batch.bind(db);
  let calls=0;
  db.batch=async <T>(statements:D1PreparedStatement[])=>{
   const result=await batch<T>(statements);
   if(++calls===2)throw new Error('Simulated loss after the commit');
   return result;
  };
  const lost={...bundle,items:bundle.items.map(item=>({...item,confirmExisting:true}))};
  const recovered=await writePurchaseEntry(db,actor,'replay-lost',lost);
  assert.equal(recovered.replayed,true);
  assert.deepEqual(await writePurchaseEntry(db,actor,'replay-lost',lost),recovered);
 }finally{sqlite.close();}
});

test('Z04/Z05 concurrent relations, endpoint types, archive, revision, preorder and cache races',async()=>{
 const {sqlite,db}=fixture();
 try{
  const seeded=await writePurchaseEntry(db,actor,'seed-items',{...bundle,items:bundle.items.map(item=>({...item,relation:null}))});
  const [base,expansion,accessory]=seeded.items.map(item=>item.collectionId);
  const existing={...order,main:0,confirmDuplicate:true,items:[
   {action:'only',collectionId:base},{action:'only',collectionId:expansion,relation:'same_series'},
  ]};
  const batch=db.batch.bind(db);
  const race=(mutate:()=>void|Promise<unknown>)=>{
   let calls=0;
   db.batch=async <T>(statements:D1PreparedStatement[])=>{
    if(++calls===2)await mutate();
    return batch<T>(statements);
   };
  };
  race(()=>{sqlite.prepare("INSERT INTO v2_collection_relations(source_item_id,target_item_id,relation_type) VALUES(?,?,'same_series')").run(expansion,base);});
  await writePurchaseEntry(db,actor,'relation-race',existing);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM v2_collection_relations').get()?.n,1);
  sqlite.prepare("UPDATE v2_collection_relations SET source_item_id=?,target_item_id=?").run(base,expansion);
  db.batch=batch;
  await writePurchaseEntry(db,actor,'relation-reverse',existing);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM v2_collection_relations').get()?.n,1);
  await assert.rejects(writePurchaseEntry(db,actor,'relation-invalid',{...existing,main:1,items:[
   {...existing.items[0],relation:'expansion_of'}, {...existing.items[1],relation:null},
  ]}),/RELATION_DIRECTION_UNVERIFIED/);
  race(()=>{sqlite.prepare("UPDATE v2_collection_items SET item_type='unknown' WHERE id=?").run(base);});
  await assert.rejects(writePurchaseEntry(db,actor,'relation-type-race',existing),/RELATION_STATE_CHANGED/);
  db.batch=batch;
  await assert.rejects(writePurchaseEntry(db,actor,'unknown-type',{...existing,items:[
   existing.items[0],{...existing.items[1],relation:'expansion_of'},
  ]}),/RELATION_DIRECTION_UNVERIFIED/);
  await writePurchaseEntry(db,actor,'unknown-symmetric',existing);
  const copy={...existing,items:[{action:'copy',collectionId:base,revision:1,seal:'sealed',trade:'new'},existing.items[1]]};
  race(()=>{sqlite.prepare("UPDATE v2_collection_items SET acquisition_status='preordered' WHERE id=?").run(base);});
  await assert.rejects(writePurchaseEntry(db,actor,'preorder-race',copy),/ARRIVAL_REQUIRED/);
  sqlite.prepare("UPDATE v2_collection_items SET acquisition_status='owned' WHERE id=?").run(base);
  race(()=>{sqlite.prepare('UPDATE v2_collection_management SET revision=revision+1 WHERE collection_item_id=?').run(base);});
  await assert.rejects(writePurchaseEntry(db,actor,'revision-race',copy),/COPY_STATE_CHANGED/);
  race(()=>{sqlite.prepare('UPDATE v2_collection_management SET archived_at=CURRENT_TIMESTAMP WHERE collection_item_id=?').run(base);});
  await assert.rejects(writePurchaseEntry(db,actor,'archive-race',existing),/ARCHIVED/);
  race(()=>{sqlite.prepare('UPDATE bgg_games SET last_success_at=NULL WHERE bgg_id=?').run(fixtureIds[3]);});
  await assert.rejects(writePurchaseEntry(db,actor,'bgg-race',{...order,main:0,items:[makeNew(3),makeNew(4)]}),/INVALID_REFERENCE/);
  db.batch=batch;
  const notBgg=new NotBggRepository(db);
  const {game:notBggGame}=await notBgg.create({name:'NotBGG race',type:'boardgame'},{actor,idempotencyKey:'notbgg-fixture'});
  race(()=>notBgg.archive(notBggGame.notBggId,{actor,expectedRevision:notBggGame.revision}));
  await assert.rejects(writePurchaseEntry(db,actor,'notbgg-race',{...order,main:0,items:[
   {action:'new',ref:{source:'notbgg',notBggId:'NotBGG:000001'},displayName:'NotBGG race'},makeNew(4),
  ]}),/INVALID_REFERENCE/);
  // The precheck sees no duplicate for a new target; a concurrent committed order must still stop the write.
  db.batch=batch;
  const unpurchased=await writePurchaseEntry(db,actor,'seed-cancelled',{...order,status:'cancelled',...makeNew(5)});
  let caughtOrder=0, calls=0;
  db.batch=async <T>(statements:D1PreparedStatement[])=>{
   if(++calls===2){
    db.batch=batch;
    caughtOrder=(await writePurchaseEntry(db,actor,'concurrent-duplicate',{
     ...order,action:'only',collectionId:unpurchased.collectionId,
    })).orderId;
   }
   return batch<T>(statements);
  };
  await assert.rejects(writePurchaseEntry(db,actor,'duplicate-race',{...order,main:0,items:[
   {action:'only',collectionId:unpurchased.collectionId},makeNew(6),
  ]}),error=>{
   assert.deepEqual((error as {duplicates?:{id:number}[]}).duplicates?.map(row=>row.id),[caughtOrder]);
   return true;
  });
  db.batch=batch;
  sqlite.prepare("UPDATE v2_collection_items SET item_type='base' WHERE id=?").run(accessory);
  // Use a reverse requires_base edge already permitted by storage. The insert trigger catches the resulting cycle.
  sqlite.prepare("INSERT INTO v2_collection_relations(source_item_id,target_item_id,relation_type) VALUES(?,?,'requires_base')").run(accessory,expansion);
  await assert.rejects(writePurchaseEntry(db,actor,'relation-cycle',{...order,main:0,confirmDuplicate:true,items:[
   {action:'only',collectionId:accessory},{action:'only',collectionId:expansion,relation:'requires_base'},
  ]}),/RELATION_STATE_CHANGED/);
 }finally{sqlite.close();}
});

test('Z06/Z09 maximum text request, request limits, confirmation indices, and duplicate orders',async()=>{
 const {sqlite,db}=fixture();
 try{
  const auth=await accessFixture();
  const token=await auth.token();
  const bindings={...auth.bindings,DB:db,NOTBGG_WRITE_LIMITER:{limit:async()=>({success:true})}};
  const send=(body:unknown,key:string,headers:Record<string,string>={},limited=false)=>handlePurchaseAdminRequest(
   new Request('https://admin.example/api/admin/purchases/entry',{method:'POST',
    headers:{'Cf-Access-Jwt-Assertion':token,Origin:'https://admin.example','X-NotBGG-Request':'1',
     'Content-Type':'application/json','Idempotency-Key':key,...headers},body:JSON.stringify(body)}),
   limited?{...bindings,NOTBGG_WRITE_LIMITER:{limit:async()=>({success:false})}}:bindings,writePurchaseEntry);
  const max={...order,main:0,merchant:'店'.repeat(200),reference:'參'.repeat(200),notes:'註'.repeat(3000),date:'2026-12-02',
   items:fixtureIds.slice(0,10).map((_,index)=>makeNew(index,{displayName:'品'.repeat(300),comment:'評'.repeat(10000),
    createCopy:true,seal:'sealed',trade:'secondhand_incomplete',language:'語'.repeat(40),edition:'版'.repeat(300),relation:null}))};
  // Use ASCII for long fields so every character limit can be reached within the 256 KiB byte cap.
  max.items=max.items.map(item=>({...item,comment:'c'.repeat(10000)}));
  const response=await send(max,'max-request');
  assert.equal(response.status,201,await response.clone().text());
  const saved=(await response.json() as {data:{items:{collectionId:number}[]}}).data.items;
  const required=await send({...bundle,items:[makeNew(3),makeNew(4,{confirmExisting:true}),makeNew(5)]},'existing-items');
  assert.deepEqual(await required.json(),{success:false,error:{code:'EXISTING_COLLECTION_CONFIRM_REQUIRED',items:[0,2]}});
  const only=saved.slice(0,2).map(row=>({action:'only',collectionId:row.collectionId,allocation:50}));
  await writePurchaseEntry(db,actor,'more-duplicate',{...order,confirmDuplicate:true,items:only});
  const duplicate=await send({...order,items:only},'duplicate-test');
  assert.equal(duplicate.status,409);
  assert.equal((await duplicate.json() as {error:{duplicates:unknown[]}}).error.duplicates.length,2);
  assert.equal((await send({...max,notes:'a'.repeat(270000)},'oversize-test')).status,413);
  assert.equal((await send(max,'cross-origin',{Origin:'https://other.example'})).status,403);
  assert.equal((await send(max,'unauthenticated',{'Cf-Access-Jwt-Assertion':''})).status,401);
  const nonAdmin=await auth.token({email:'viewer@example.test'});
  assert.equal((await send(max,'non-admin',{'Cf-Access-Jwt-Assertion':nonAdmin})).status,403);
  assert.equal((await send(max,'limited-test',{},true)).status,429);
  auth.restore();
 }finally{sqlite.close();}
});

test('Z08 offline measurements for 1, 3 and 10 items',async t=>{
 for(const n of [1,3,10]){
  const {sqlite,db}=fixture();
  try{
   let reads=0, readStatements=0, returnedRows=0, writes=0, batchTime=0, maxParams=0;
   const prepare=db.prepare.bind(db), batch=db.batch.bind(db);
   const query=new WeakMap<D1PreparedStatement,string>();
   const observe=(statement:D1PreparedStatement,sql:string,params:number)=>{
    query.set(statement,sql);
    maxParams=Math.max(maxParams,params);
    const first=statement.first.bind(statement) as (column?:string)=>Promise<unknown>;
    const all=statement.all.bind(statement);
    statement.first=async <T>(column?:string)=>{
     const result=await first(column) as T|null;
     reads++;readStatements++;returnedRows+=Number(result!==null);return result;
    };
    statement.all=async <T>()=>{
     const result=await all<T>();
     reads++;readStatements++;returnedRows+=result.results.length;return result;
    };
    return statement;
   };
   db.prepare=sql=>{
    const statement=prepare(sql);
    const bind=statement.bind.bind(statement);
    statement.bind=(...args:unknown[])=>observe(bind(...args),sql,args.length);
    return observe(statement,sql,0);
   };
   db.batch=async <T>(statements:D1PreparedStatement[])=>{
    const start=performance.now(), results=await batch<T>(statements);
    if(statements.every(statement=>/^SELECT/.test(query.get(statement)??''))){
     reads++;readStatements+=statements.length;returnedRows+=results.reduce((sum,row)=>sum+row.results.length,0);
    }else{writes=statements.length;batchTime=performance.now()-start;}
    return results;
   };
   const input=n===1?{...order,...makeNew(0)}:{...order,main:0,items:fixtureIds.slice(0,n).map((_,index)=>makeNew(index,index>=3?{relation:'same_series'}:{}))};
   await writePurchaseEntry(db,actor,'metrics-'+n,input);
   assert.equal(reads,n===1?4:3);
   assert(maxParams<=100);
   const insertedRows=Object.values(beforeState(sqlite)).reduce((sum,rows)=>sum+rows.length,0);
   t.diagnostic(JSON.stringify({n,reads,readStatements,returnedRows,writes,insertedRows,maxParams,batchTimeMs:Number(batchTime.toFixed(3))}));
  }finally{sqlite.close();}
 }
});

test('Z08 isolated D1 metadata and timing for 1, 3 and 10 items',async t=>{
 const {db,dispose}=await isolatedNotBggD1();
 try{
  await migrateIsolatedD1(db);
  let reads:{statements:number;rows:number}[]=[], writeStats={statements:0,rowsRead:0,rowsWritten:0,timeMs:0};
  let maxParams=0;
  const queries=new WeakMap<D1PreparedStatement,{raw:D1PreparedStatement;sql:string}>();
  const wrap=(raw:D1PreparedStatement,sql:string):D1PreparedStatement=>{
   const statement={
    bind(...values:unknown[]){
     maxParams=Math.max(maxParams,values.length);
     return wrap(raw.bind(...values),sql);
    },
    async first<T>(column?:string){
     // Read the same SQL and bindings through all() to retain the D1 row metadata.
     const result=await raw.all<Record<string,T>>();
     reads.push({statements:1,rows:result.meta.rows_read});
     const first=result.results[0];
     return (column?first?.[column]:first)??null;
    },
    async all<T>(){
     const result=await raw.all<T>();
     reads.push({statements:1,rows:result.meta.rows_read});
     return result;
    },
   } as unknown as D1PreparedStatement;
   queries.set(statement,{raw,sql});
   return statement;
  };
  const instrumented={
   prepare:(sql:string)=>wrap(db.prepare(sql),sql),
   async batch<T>(statements:D1PreparedStatement[]){
    const entries=statements.map(statement=>queries.get(statement)!);
    const start=performance.now();
    const result=await db.batch<T>(entries.map(entry=>entry.raw));
    const rowsRead=result.reduce((sum,row)=>sum+row.meta.rows_read,0);
    if(entries.every(entry=>/^SELECT/.test(entry.sql)))reads.push({statements:entries.length,rows:rowsRead});
    else writeStats={statements:entries.length,rowsRead,
     rowsWritten:result.reduce((sum,row)=>sum+row.meta.rows_written,0),timeMs:performance.now()-start};
    return result;
   },
  } as unknown as D1Database;
  for(const n of [1,3,10]){
   const items=Array.from({length:n},(_,index)=>{
    const bggId=99000400+n*10+index, name='D1 fixture '+index;
    const gameType=gameTypes[index]??'boardgame';
    return {bggId,name,gameType};
   });
   await db.batch(items.map(({bggId,name,gameType})=>db.prepare(
    'INSERT INTO bgg_games(bgg_id,name,last_success_at,cache_json) VALUES(?,?,CURRENT_TIMESTAMP,?)'
   ).bind(bggId,name,JSON.stringify({bggId,name,gameType}))));
   const entries=items.map(({bggId,name},index)=>({
    action:'new',ref:{source:'bgg',bggId},displayName:name,...(index>=3?{relation:'same_series'}:{}),
   }));
   reads=[];maxParams=0;
   await writePurchaseEntry(instrumented,actor,'d1-metrics-'+n,n===1?{...order,...entries[0]}:{...order,main:0,items:entries});
   assert.equal(reads.length,n===1?4:3);
   assert(maxParams<=100);
   assert(writeStats.timeMs<30_000);
   t.diagnostic(JSON.stringify({n,preWrite:reads.slice(0,-1),result:reads.at(-1),...writeStats,maxParams}));
  }
 }finally{await dispose();}
});
