import test from 'node:test';
import assert from 'node:assert/strict';
import {sleeveWorkflowFixture} from './helpers/sleeve-workflow-fixture.ts';
import {accessFixture} from './helpers/notbgg-access-fixture.ts';
import {handlePurchaseAdminRequest} from '../src/lib/purchase-admin-api.ts';
import {handleCollectionCopiesRequest} from '../src/lib/collection-copies-api.ts';
import {proportionalAllocation,readPurchase,readPurchases} from '../src/lib/purchase-admin.ts';
import {readPublicGameCollection} from '../src/lib/public-game-collection.ts';
import {readCollectionCovers} from '../src/lib/collection-cover-catalog.ts';
import {allocationState} from '../src/lib/purchase-allocation-state.ts';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';

test('0021 adds empty command storage without importing historical purchases or copy notes',()=>{
 const sqlite=new DatabaseSync(':memory:');
 try{
  for(const file of readdirSync('migrations').filter(f=>f.endsWith('.sql')&&f<'0021').sort())sqlite.exec(readFileSync('migrations/'+file,'utf8').replace(/^\uFEFF/,''));
  sqlite.exec(`INSERT INTO v2_collection_items(id,display_name,notes) VALUES(1,'Historical','{"price":9999}');
   INSERT INTO v2_owned_copies(id,collection_item_id,notes) VALUES(1,1,'Old private notes');
   INSERT INTO v2_purchase_orders(id,item_subtotal_minor,notes) VALUES(1,123,'Old order');`);
  const before=sqlite.prepare('SELECT * FROM v2_purchase_orders WHERE id=1').get();
  sqlite.exec(readFileSync('migrations/0021_purchase_and_copy_admin.sql','utf8'));
  const {admin_managed,admin_revision,...after}=sqlite.prepare('SELECT * FROM v2_purchase_orders WHERE id=1').get()!;
  assert.equal(admin_managed,0);assert.equal(admin_revision,0);assert.deepEqual(after,{...before});
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM v2_purchase_orders').get()?.n,1);assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM v2_purchase_admin_commands').get()?.n,0);
  const copy=sqlite.prepare('SELECT * FROM v2_owned_copies WHERE id=1').get()!;assert.equal(copy.notes,'Old private notes');assert.equal(copy.condition_details,null);assert.equal(copy.condition_revision,0);
 }finally{sqlite.close();}
});

test('purchase allocations and private copy conditions in isolated SQLite',async t=>{
 const f=await sleeveWorkflowFixture(),auth=await accessFixture();
 try{
 f.sqlite.exec(`INSERT INTO v2_purchase_orders(id,merchant_name,item_subtotal_minor,status,notes) VALUES(31,'Legacy merchant',100,'paid','PRIVATE_LEGACY_ORDER');
 INSERT INTO v2_purchase_order_lines(id,purchase_order_id,line_number,description,collection_item_id,unit_price_minor) VALUES(31,31,1,'Historical line',1,100);
 INSERT INTO v2_purchase_allocations(id,purchase_order_id,owned_copy_id,allocated_minor) VALUES(31,31,1,100);
 INSERT INTO v2_owned_copies(id,collection_item_id,notes) VALUES(4,1,'PRIVATE_EXISTING_NOTES');
 UPDATE v2_collection_items SET notes='{"price":999999,"purchase_date_hint":"2000-01-01"}' WHERE id=1;`);
 const oldOrder=f.sqlite.prepare('SELECT * FROM v2_purchase_orders WHERE id=31').get(),oldAllocation=f.sqlite.prepare('SELECT * FROM v2_purchase_allocations WHERE id=31').get();
 const jwt=await auth.token(),bindings={...auth.bindings,DB:f.db,NOTBGG_WRITE_LIMITER:{limit:async()=>({success:true})}};
 let sequence=0;
 const request=(path:string,body:unknown,key:string,token:string|null,method='POST')=>new Request('http://localhost'+path,{method,headers:{'Content-Type':'application/json',Origin:'http://localhost','X-NotBGG-Request':'1','Idempotency-Key':key,...(token?{'Cf-Access-Jwt-Assertion':token}:{})},body:JSON.stringify(body)});
 const send=(body:unknown,key='purchase-test-'+(++sequence),token:string|null=jwt)=>handlePurchaseAdminRequest(request('/api/admin/purchases',body,key,token),bindings);
 const line=(collectionId=1,price=100)=>({collectionId,description:'PRIVATE_PRODUCT',quantity:1,price,discount:0,allocated:0});
 const body={id:0,revision:0,date:'2026-11-12',merchant:'PRIVATE_MERCHANT',reference:'PRIVATE_ORDER_NUMBER',currency:'TWD',shipping:1,tax:0,fee:0,discount:0,refunded:0,status:'paid',notes:'PRIVATE_ORDER_NOTE',method:'weighted',confirmDuplicate:true,lines:[line(),line(2,200)]};
 let id=0;
 await t.test('auth, integer precision, limits, dates and proportional remainder',async()=>{
  assert.equal((await send(body,undefined,null)).status,401);assert.equal((await send(body,undefined,await auth.token({email:'viewer@example.test'}))).status,403);
  assert.deepEqual(proportionalAllocation(100,[1,1,1]),[34,33,33]);assert.deepEqual(proportionalAllocation(301,[100,200]),[100,201]);
  assert.equal((await send({...body,shipping:0.1})).status,400);assert.equal((await send({...body,date:'2026-02-30'})).status,400);
  assert.equal((await send({...body,method:'manual',lines:[{...line(),allocated:102}]})).status,400);
  assert.equal((await send({...body,lines:[{...line(),quantity:10000,price:1e12}]})).status,400);
  assert.equal((await send({...body,classification:'trusted'})).status,400);
 });
 await t.test('multi-item order, exact allocation, replay and no automatic copies',async()=>{
  const count=f.sqlite.prepare('SELECT COUNT(*) n FROM v2_owned_copies').get()?.n;
  const response=await send(body,'purchase-create-001');assert.equal(response.status,201);id=(await response.json() as any).data.id;
  assert.equal((await send(body,'purchase-create-001')).status,200);assert.equal((await send({...body,fee:1},'purchase-create-001')).status,409);
  const detail=await readPurchase(f.db,id);assert.equal(detail.order.paid_minor,301);assert.equal(detail.order.unallocated_minor,0);assert.deepEqual(detail.allocations.map(a=>a.allocated_minor),[100,201]);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM v2_owned_copies').get()?.n,count);
 });
 await t.test('atomic edit, incomplete allocation, stable lines and historical graphs preserved',async()=>{
  const before=await readPurchase(f.db,id),edit={...body,id,revision:1,method:'manual',shipping:5,lines:[{...line(),allocated:50},{...line(2,200),allocated:100}]};
  assert.equal((await send(edit)).status,201);const after=await readPurchase(f.db,id);
  assert.deepEqual(after.lines.map(l=>l.id),before.lines.map(l=>l.id));assert.equal(after.order.unallocated_minor,155);
  assert.equal((await send(edit)).status,409);assert.equal((await send({...body,id:31,revision:0})).status,409);
  assert.deepEqual(f.sqlite.prepare('SELECT * FROM v2_purchase_orders WHERE id=31').get(),oldOrder);assert.deepEqual(f.sqlite.prepare('SELECT * FROM v2_purchase_allocations WHERE id=31').get(),oldAllocation);
 });
 await t.test('currencies and filters, repeat purchases, legacy hints never double counted',async()=>{
  assert.equal((await send({...body,currency:'USD',shipping:0,lines:[line()]})).status,201);
  assert.equal((await send({...body,status:'open',lines:[line()]})).status,201);
  const data=await readPurchases(f.db,new URLSearchParams({collection:'1'}));
  const reads:string[]=[];
  const recordedDb={
   prepare(sql:string){
    return {bind(...args:unknown[]){
     const statement=f.db.prepare(sql).bind(...args);
     return {all:()=>{reads.push(sql);return statement.all();}};
    }};
   }
  } as unknown as D1Database;
  const filtered=await readPurchases(recordedDb,new URLSearchParams({collection:'1'}));
  assert.deepEqual(filtered,data);
  assert.equal(reads.length,4);
  for(const row of data.totals){
   const matched=data.orders.filter(order=>order.status===row.status&&order.currency_code===row.currency_code);
   assert.deepEqual([row.net_minor,row.unallocated_minor,row.order_count],[
    matched.reduce((sum,order)=>sum+Number(order.paid_minor),0),
    matched.reduce((sum,order)=>sum+Number(order.unallocated_minor),0),matched.length
   ]);
  }
  assert.deepEqual(data.costs.map(row=>row.collection_name),['Synthetic collection','Synthetic collection']);
  const response=await handlePurchaseAdminRequest(new Request('http://localhost/api/admin/purchases?collection=1',{
   headers:{'Cf-Access-Jwt-Assertion':jwt}
  }),bindings);
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{success:true,data:JSON.parse(JSON.stringify(data))});
  assert.deepEqual(data.costs.map(r=>[r.currency_code,r.allocated_minor]).sort(),[['TWD',150],['USD',100]]);
  assert.ok(!JSON.stringify(data.costs).includes('999999'));
  const year=await readPurchases(f.db,new URLSearchParams({year:'2026',merchant:'PRIVATE_MERCHANT'}));assert.equal(year.orders.length,3);
  assert.equal((await readPurchases(f.db,new URLSearchParams({year:'2025'}))).orders.length,0);
 });
 await t.test('invalid target and late transaction failure rollback entire order',async()=>{
  const n=f.sqlite.prepare('SELECT COUNT(*) n FROM v2_purchase_orders').get()?.n;
  assert.equal((await send({...body,lines:[line(),line(999)]})).status,409);assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM v2_purchase_orders').get()?.n,n);
  f.sqlite.exec("CREATE TRIGGER fixture_purchase_failure BEFORE INSERT ON v2_purchase_admin_commands WHEN NEW.request_hash='guard' BEGIN SELECT RAISE(ABORT,'fixture failure'); END");
  assert.equal((await send(body)).status,503);assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM v2_purchase_orders').get()?.n,n);f.sqlite.exec('DROP TRIGGER fixture_purchase_failure');
 });
 const condition={action:'condition',copyId:4,revision:0,seal:'sealed',inspection:'unchecked',trade:'new',date:'',details:'PRIVATE_DAMAGE_NOTE',tags:['sealed']};
 const saveCondition=(input:unknown,key='condition-test-'+(++sequence),token:string|null=jwt)=>handleCollectionCopiesRequest(request('/api/admin/collection/1/copies',input,key,token,'PATCH'),bindings);
 await t.test('copy conditions, dates, missing/damaged tags, replay and counts stay independent',async()=>{
  const counts=f.sqlite.prepare('SELECT * FROM v2_copy_components ORDER BY id').all(),status=f.sqlite.prepare('SELECT acquisition_status FROM v2_collection_items WHERE id=1').get();
  assert.equal((await saveCondition(condition,'condition-sealed')).status,200);assert.equal((await saveCondition(condition,'condition-sealed')).status,200);
  assert.equal((await saveCondition({...condition,revision:1,seal:'unsealed',inspection:'checked',date:'2026-11-12',tags:['missing_parts','moisture_damage']})).status,200);
  assert.equal(f.sqlite.prepare('SELECT condition_checked_at FROM v2_owned_copies WHERE id=4').get()?.condition_checked_at,'2026-11-12');
  assert.equal((await saveCondition({...condition,revision:1})).status,409);
  assert.equal((await saveCondition({...condition,revision:2,seal:'unsealed'})).status,400);
  assert.equal((await saveCondition({...condition,copyId:3})).status,409);
  assert.equal((await saveCondition({...condition,copyId:1})).status,409);
  assert.deepEqual(f.sqlite.prepare('SELECT * FROM v2_copy_components ORDER BY id').all(),counts);assert.deepEqual(f.sqlite.prepare('SELECT acquisition_status FROM v2_collection_items WHERE id=1').get(),status);
  assert.equal(f.sqlite.prepare('SELECT notes FROM v2_owned_copies WHERE id=4').get()?.notes,'PRIVATE_EXISTING_NOTES');
  assert.equal((await saveCondition(condition,undefined,null)).status,401);
  assert.equal((await saveCondition(condition,undefined,await auth.token({email:'viewer@example.test'}))).status,403);
 });
 await t.test('condition rollback and public privacy',async()=>{
  const before=f.sqlite.prepare('SELECT * FROM v2_owned_copies WHERE id=4').get(),tags=f.sqlite.prepare('SELECT * FROM v2_copy_condition_tags WHERE owned_copy_id=4').all();
  f.sqlite.exec("CREATE TRIGGER fixture_condition_failure BEFORE UPDATE OF condition_details ON v2_owned_copies BEGIN SELECT RAISE(ABORT,'fixture failure'); END");
  assert.equal((await saveCondition({...condition,revision:2,seal:'unsealed',tags:[]})).status,503);
  assert.deepEqual(f.sqlite.prepare('SELECT * FROM v2_owned_copies WHERE id=4').get(),before);assert.deepEqual(f.sqlite.prepare('SELECT * FROM v2_copy_condition_tags WHERE owned_copy_id=4').all(),tags);f.sqlite.exec('DROP TRIGGER fixture_condition_failure');
  const json=JSON.stringify(await readPublicGameCollection(f.db,'BGG:'+f.bggId,f.secret));for(const term of ['PRIVATE','merchant_name','order_reference','allocated_minor','condition_details','condition_checked_at'])assert.ok(!json.includes(term),term);
 });
 await t.test('referenced order graphs stay read only and currency cancellation does not inflate costs',async()=>{
  const detail=await readPurchase(f.db,id),lineId=detail.lines[0].id;
  f.sqlite.prepare("INSERT INTO v2_acquisitions(owned_copy_id,purchase_order_line_id) VALUES(1,?)").run(lineId as number);
  assert.equal((await readPurchase(f.db,id)).locked,true);
  assert.equal((await send({...body,id,revision:2})).status,409);
  const before=await readPurchases(f.db,new URLSearchParams({collection:'1'}));
  assert.equal((await send({...body,status:'cancelled'})).status,201);
  const after=await readPurchases(f.db,new URLSearchParams({collection:'1'}));assert.deepEqual(after.costs,before.costs);
 });
 }finally{f.sqlite.close();auth.restore();}
});

test('PLR-20261209-01 saved lines are deleted only when named, renumbered and never below one line',async t=>{
 const f=await sleeveWorkflowFixture(),auth=await accessFixture();
 try{
  f.sqlite.exec(`INSERT INTO v2_collection_items(id,display_name,acquisition_status,record_scope) VALUES(3,'Third collection','owned','production')`);
  const jwt=await auth.token(),bindings={...auth.bindings,DB:f.db,NOTBGG_WRITE_LIMITER:{limit:async()=>({success:true})}};
  let sequence=0;
  const send=(body:unknown,key='plr-request-key-'+(++sequence))=>handlePurchaseAdminRequest(new Request('http://localhost/api/admin/purchases',{method:'POST',
   headers:{'Content-Type':'application/json',Origin:'http://localhost','X-NotBGG-Request':'1','Idempotency-Key':key,'Cf-Access-Jwt-Assertion':jwt},body:JSON.stringify(body)}),bindings);
  const code=async(response:Response)=>((await response.json()) as {error?:{code:string}}).error?.code;
  const line=(collectionId:number,price:number,allocated=price)=>({collectionId,description:'Line '+collectionId,quantity:1,price,discount:0,allocated});
  const base={date:'2026-12-09',merchant:'Shop',reference:'',currency:'TWD',shipping:0,tax:0,fee:0,discount:0,refunded:0,status:'paid',notes:'',confirmDuplicate:true};
  const create=async(method:string,lines:unknown[])=>{const response=await send({...base,id:0,revision:0,method,lines});assert.equal(response.status,201,JSON.stringify(await response.clone().json()));return ((await response.json()) as any).data.id as number;};
  const rows=(id:number)=>f.sqlite.prepare('SELECT id,line_number,collection_item_id FROM v2_purchase_order_lines WHERE purchase_order_id=? ORDER BY line_number').all(id);
  const allocations=(id:number)=>f.sqlite.prepare('SELECT purchase_order_line_id,collection_item_id,allocated_minor FROM v2_purchase_allocations WHERE purchase_order_id=? ORDER BY id').all(id);

  await t.test('manual: deleting the middle line renumbers the rest and drops its amount from the order',async()=>{
   const id=await create('manual',[line(1,100),line(2,200),line(3,300)]);
   const response=await send({...base,id,revision:1,method:'manual',removedLineNumbers:[2],lines:[line(1,100),line(3,300)]});
   assert.equal(response.status,201);
   assert.deepEqual(rows(id).map(row=>[row.line_number,row.collection_item_id]),[[1,1],[2,3]]);
   const lineIds=rows(id).map(row=>row.id);
   assert.deepEqual(allocations(id).map(a=>[a.purchase_order_line_id,a.collection_item_id,a.allocated_minor]),[[lineIds[0],1,100],[lineIds[1],3,300]]);
   const detail=await readPurchase(f.db,id);
   assert.equal(detail.locked,false);assert.equal(detail.order.paid_minor,400);assert.equal(detail.order.unallocated_minor,0);
  });

  await t.test('weighted: deleting a line reallocates the order total over the kept lines; replay is stable',async()=>{
   const id=await create('weighted',[line(1,100),line(2,300)]);
   const edit={...base,id,revision:1,method:'weighted',shipping:40,removedLineNumbers:[1],lines:[line(2,300)]};
   assert.equal((await send(edit,'plr-request-weighted')).status,201);
   assert.equal((await send(edit,'plr-request-weighted')).status,200);
   assert.deepEqual(rows(id).map(row=>[row.line_number,row.collection_item_id]),[[1,2]]);
   assert.deepEqual(allocations(id).map(a=>[a.collection_item_id,a.allocated_minor]),[[2,340]]);
  });

  await t.test('kept and new lines together, mismatches and the last line',async()=>{
   const id=await create('manual',[line(1,100),line(2,200)]);
   // A dropped line without a removal list is still rejected, as before.
   assert.equal(await code(await send({...base,id,revision:1,method:'manual',lines:[line(1,100)]})),'PURCHASE_LINES_RETAINED');
   // Naming a line that does not exist, or dropping more lines than named, is rejected.
   assert.equal(await code(await send({...base,id,revision:1,method:'manual',removedLineNumbers:[3],lines:[line(1,100),line(2,200)]})),'PURCHASE_LINE_REMOVAL_MISMATCH');
   assert.equal(await code(await send({...base,id,revision:1,method:'manual',removedLineNumbers:[2],lines:[]})),'INVALID_PURCHASE_INPUT');
   assert.equal(await code(await send({...base,id,revision:1,method:'manual',removedLineNumbers:[1,2],lines:[]})),'INVALID_PURCHASE_INPUT');
   assert.equal(await code(await send({...base,id,revision:1,method:'manual',removedLineNumbers:[2,2],lines:[line(1,100)]})),'INVALID_PURCHASE_INPUT');
   assert.equal(await code(await send({...base,id:0,revision:0,method:'manual',removedLineNumbers:[1],lines:[line(1,100)]})),'INVALID_PURCHASE_INPUT');
   assert.deepEqual(rows(id).map(row=>row.collection_item_id),[1,2]);
   // Delete line 1 and add a new line in the same save.
   assert.equal((await send({...base,id,revision:1,method:'manual',removedLineNumbers:[1],lines:[line(2,200),line(3,50)]})).status,201);
   assert.deepEqual(rows(id).map(row=>[row.line_number,row.collection_item_id]),[[1,2],[2,3]]);
  });

  await t.test('cancelled orders follow the same rule; locked orders stay read only',async()=>{
   const id=await create('manual',[line(1,100),line(2,200)]);
   assert.equal((await send({...base,id,revision:1,status:'cancelled',method:'manual',lines:[line(1,100),line(2,200)]})).status,201);
   assert.equal((await send({...base,id,revision:2,status:'cancelled',method:'manual',removedLineNumbers:[2],lines:[line(1,100)]})).status,201);
   assert.deepEqual(rows(id).map(row=>row.collection_item_id),[1]);

   const locked=await create('manual',[line(1,100),line(2,200)]);
   f.sqlite.prepare('INSERT INTO v2_acquisitions(owned_copy_id,purchase_order_line_id) VALUES(1,?)').run(rows(locked)[1].id as number);
   assert.equal(await code(await send({...base,id:locked,revision:1,method:'manual',removedLineNumbers:[1],lines:[line(2,200)]})),'PURCHASE_READ_ONLY');
   assert.deepEqual(rows(locked).map(row=>row.collection_item_id),[1,2]);
  });

  await t.test('an arrival recorded after the read rolls the whole delete back',async()=>{
   const id=await create('manual',[line(1,100),line(2,200)]);
   const before={lines:rows(id),allocations:allocations(id)};
   const batch=f.db.batch.bind(f.db);
   f.db.batch=(<T>(statements:D1PreparedStatement[])=>{
    f.sqlite.prepare('INSERT INTO v2_acquisitions(owned_copy_id,purchase_order_line_id) VALUES(2,?)').run(before.lines[0].id as number);
    return batch<T>(statements);
   }) as typeof f.db.batch;
   try{assert.equal((await send({...base,id,revision:1,method:'manual',removedLineNumbers:[2],lines:[line(1,100)]})).status,409);}
   finally{f.db.batch=batch;}
   assert.deepEqual({lines:rows(id),allocations:allocations(id)},before);
  });
 }finally{f.sqlite.close();auth.restore();}
});

test('PUI-V2-20261210-01 newest-first cursor, filters, product summary, collection costs and covers',async t=>{
 const f=await sleeveWorkflowFixture();
 try{
  f.sqlite.exec(`INSERT INTO v2_collection_items(id,display_name,acquisition_status,item_type,record_scope) VALUES
    (3,'Gift deck','owned','promo','production'),(4,'Archived owned','owned','base','production'),(5,'Test scope','owned','base','test'),(6,'Never bought','owned','base','production');
   INSERT OR IGNORE INTO v2_collection_management(collection_item_id) VALUES(1),(2),(3),(5),(6);
   INSERT OR IGNORE INTO v2_collection_management(collection_item_id,archived_at) VALUES(4,'2026-12-01');
   INSERT INTO v2_purchase_orders(id,merchant_name,ordered_at,item_subtotal_minor,status,acquisition_channel) VALUES
    (201,'Shop A','2026-12-01',300,'completed','purchase'),(202,'Shop B','2026-12-01',100,'paid','purchase'),
    (203,'Shop A','2026-12-03',0,'completed','gift'),(204,'Shop C',NULL,50,'open','purchase'),(205,'Shop B','2026-11-01',80,'cancelled','purchase');
   INSERT INTO v2_purchase_order_lines(id,purchase_order_id,line_number,description,collection_item_id,unit_price_minor) VALUES
    (201,201,1,'Big box',1,200),(202,201,2,'Extra',2,100),(203,202,1,'Loose item',NULL,100),(204,203,1,'Promo',3,0),(205,204,1,'Pending',2,50),(206,205,1,'Cancelled',6,80);
   INSERT INTO v2_purchase_allocations(purchase_order_id,purchase_order_line_id,collection_item_id,allocated_minor) VALUES
    (201,201,1,200),(201,202,2,100),(202,203,2,40),(203,204,3,0),(205,206,6,80);`);
  const read=(query:Record<string,string>={})=>readPurchases(f.db,new URLSearchParams(query));
  await t.test('newest first with a two-column cursor that keeps the order id format',async()=>{
   const all=await read({showCancelled:'1'});
   assert.deepEqual(all.orders.map(o=>o.id),[203,202,201,205,204]);
   assert.equal(all.nextCursor,null);
   // Same date: higher id first, then continue strictly below (date, id); a null date sorts last.
   for(let i=0;i<21;i++)f.sqlite.prepare("INSERT INTO v2_purchase_orders(merchant_name,ordered_at,status) VALUES('Bulk','2026-12-01','open')").run();
   const first=await read({merchant:'Bulk'});assert.equal(first.orders.length,20);assert.equal(first.nextCursor,first.orders[19].id);
   const second=await read({merchant:'Bulk',after:String(first.nextCursor)});assert.equal(second.orders.length,1);assert.ok(Number(second.orders[0].id)<Number(first.orders[19].id));
   const mixed=await read({year:'2026'});const page=await read({year:'2026',after:String(mixed.nextCursor)});
   assert.equal(page.orders.length,4);assert.deepEqual(page.orders.slice(2).map(o=>o.id),[202,201]);
   await assert.rejects(read({after:'999999'}),/INVALID_PURCHASE_INPUT/);
   f.sqlite.exec("DELETE FROM v2_purchase_orders WHERE merchant_name='Bulk'");
  });
  await t.test('status, keyword and incomplete filters; invalid values are rejected',async()=>{
   assert.deepEqual((await read({status:'paid'})).orders.map(o=>o.id),[202]);
   assert.deepEqual((await read({status:'cancelled'})).orders.map(o=>o.id),[205]);
   assert.deepEqual((await read({q:'big'})).orders.map(o=>o.id),[201]);
   assert.deepEqual((await read({q:'other collection'})).orders.map(o=>o.id),[201,204]);
   assert.deepEqual((await read({incomplete:'1'})).orders.map(o=>o.id),[202,204]);
   for(const query of [{status:'shipped'},{q:'x'.repeat(101)}] as Record<string,string>[])await assert.rejects(read(query),/INVALID_PURCHASE_INPUT/);
  });
  await t.test('product summary, incomplete counts and unfiltered uncosted count',async()=>{
   const data=await read({showCancelled:'1'});
   const row=(id:number)=>data.orders.find(o=>o.id===id)!;
   assert.deepEqual([row(201).first_item_name,row(201).line_count],['Synthetic collection',2]);
   assert.deepEqual([row(202).first_item_name,row(202).line_count],['Loose item',1]);
   assert.deepEqual(data.totals.map(r=>[r.status,r.incomplete_count]).sort(),[['cancelled',0],['completed',0],['open',1],['paid',1]]);
   // Owned, production, unarchived, with no allocation from a non-cancelled order: only #6 (its one allocation is cancelled).
   assert.equal(data.uncosted,1);
   assert.equal((await read({merchant:'Shop A'})).uncosted,1);
  });
  await t.test('collection cost rows: largest first, extra columns, gifts and covers',async()=>{
   const {costs}=await read();
   assert.deepEqual(costs.map(c=>[c.collection_item_id,c.allocated_minor,c.order_count,c.last_ordered_at,c.merchants,c.all_gift,c.item_type]),[
    [1,200,1,'2026-12-01',['Shop A'],false,'unknown'],[2,140,2,'2026-12-01',['Shop A','Shop B'],false,'unknown'],[3,0,1,'2026-12-03',['Shop A'],true,'promo']]);
   assert.ok(costs[0].cover?.startsWith('http'),'static catalog cover');
   assert.equal(costs[1].cover,null);assert.equal(costs[1].cover_is_component_photo,false);
   for(const row of costs)for(const key of Object.keys(row))assert.ok(!key.startsWith('cover_')||key==='cover_is_component_photo',key);
   assert.ok(!JSON.stringify(costs).includes('merchants_json'));
  });
  await t.test('order card covers: catalog image first, component photo only without one; readPurchase unchanged',async()=>{
   const key='12345678-1234-4123-8123-123456789abc';
   f.sqlite.exec("INSERT INTO v2_component_definitions(id,collection_item_id,component_name,component_type) VALUES(901,2,'Photo box','other'),(902,1,'Photo board','other')");
   f.sqlite.prepare("INSERT INTO v2_component_photos(definition_id,object_key,thumb_key,content_type,width,height,byte_size) VALUES(?,?,?,'image/webp',10,10,10)").run(901,'o/'+key,key);
   f.sqlite.prepare("INSERT INTO v2_component_photos(definition_id,object_key,thumb_key,content_type,width,height,byte_size) VALUES(?,?,?,'image/webp',10,10,10)").run(902,'o/x','22345678-1234-4123-8123-123456789abc');
   const covers=await readCollectionCovers(f.db,[1,2,2,3,0]);
   assert.deepEqual([...covers.keys()].sort(),[1,2,3]);
   assert.ok(covers.get(1)!.cover!.startsWith('http'));assert.equal(covers.get(1)!.cover_is_component_photo,false);
   assert.deepEqual(covers.get(2),{cover:'/api/admin/collection/component-photos/'+key,cover_is_component_photo:true});
   assert.deepEqual(covers.get(3),{cover:null,cover_is_component_photo:false});
   assert.ok(!Object.keys((await readPurchase(f.db,201)).lines[0]).some(name=>name.startsWith('cover')));
  });
 }finally{f.sqlite.close();}
});

test('PUI-Q454 order fees may stay on the order; allocation is complete between the item value and net',async t=>{
 // [item subtotal, shipping, discount, allocated] → expected state
 const cases:[string,number,number,number,number,{itemUnallocated:bigint;orderFee:bigint;excess:bigint;complete:boolean}][]=[
  ['shipping kept on the order',2177,60,0,2177,{itemUnallocated:0n,orderFee:60n,excess:0n,complete:true}],
  ['shipping spread into lines',2000,38,0,2038,{itemUnallocated:0n,orderFee:0n,excess:0n,complete:true}],
  ['items not fully allocated',1000,50,0,900,{itemUnallocated:100n,orderFee:50n,excess:0n,complete:false}],
  ['discount pulls net below items',1000,0,100,900,{itemUnallocated:0n,orderFee:0n,excess:0n,complete:true}],
  ['over-allocation',1000,0,0,1100,{itemUnallocated:0n,orderFee:0n,excess:100n,complete:false}],
 ];
 for(const [name,subtotal,shipping,discount,allocated,expected] of cases){
  const state=allocationState({item_subtotal_minor:subtotal,paid_minor:subtotal+shipping-discount,allocated_minor:allocated});
  assert.deepEqual({itemUnallocated:state.itemUnallocated,orderFee:state.orderFee,excess:state.excess,complete:state.complete},expected,name);
 }
 const f=await sleeveWorkflowFixture();
 try{
  // The first four cases as stored orders (a D1 trigger already rejects over-allocation, so it is unit-tested only).
  f.sqlite.exec(`INSERT INTO v2_purchase_orders(id,merchant_name,ordered_at,item_subtotal_minor,shipping_minor,discount_minor,status) VALUES
    (301,'Fees','2026-12-05',2177,60,0,'completed'),(302,'Fees','2026-12-04',2000,38,0,'completed'),(303,'Fees','2026-12-03',1000,50,0,'paid'),
    (304,'Fees','2026-12-02',1000,0,100,'completed');
   INSERT INTO v2_purchase_allocations(purchase_order_id,collection_item_id,allocated_minor) VALUES(301,1,2177),(302,1,2038),(303,1,900),(304,1,900);`);
  const data=await readPurchases(f.db,new URLSearchParams({merchant:'Fees'}));
  const row=(id:number)=>data.orders.find(o=>o.id===id)!;
  for(const [id,[unallocated,fee,complete]] of Object.entries({301:[0,60,1],302:[0,0,1],303:[100,50,0],304:[0,0,1]}))
   assert.deepEqual([row(Number(id)).item_unallocated_minor,row(Number(id)).order_fee_minor,row(Number(id)).allocation_complete],[unallocated,fee,complete],'order '+id);
  assert.deepEqual((await readPurchases(f.db,new URLSearchParams({merchant:'Fees',incomplete:'1'}))).orders.map(o=>o.id),[303]);
  const totals=Object.fromEntries(data.totals.map(r=>[r.status,[r.item_unallocated_minor,r.order_fee_minor,r.covered_minor,r.target_minor,r.incomplete_count]]));
  // completed: targets 2177 + 2000 + 900 (#304 net is below its items), all covered.
  assert.deepEqual(totals.completed,[0,60,5077,5077,0]);
  assert.deepEqual(totals.paid,[100,50,900,1000,1]);
 }finally{f.sqlite.close();}
});
