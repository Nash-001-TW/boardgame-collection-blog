import assert from 'node:assert/strict';
import test from 'node:test';
import {CollectionV2Repository} from '../src/lib/collection-v2-repository.ts';
import {handleCollectionAdminRequest} from '../src/lib/collection-admin-api.ts';
import {handlePurchaseAdminRequest} from '../src/lib/purchase-admin-api.ts';
import {readPurchases, writePurchase} from '../src/lib/purchase-admin.ts';
import {accessFixture} from './helpers/notbgg-access-fixture.ts';
import {isolatedNotBggD1, migrateIsolatedD1} from './helpers/notbgg-local-d1.ts';

const body = (collectionId: number) => ({
 id: 0, revision: 0, date: '2026-11-30', merchant: 'Fixture shop', reference: '', currency: 'TWD',
 shipping: 10, tax: 0, fee: 0, discount: 0, refunded: 0, status: 'paid', notes: '', method: 'direct',
 lines: [{collectionId, description: 'Fixture', quantity: 1, price: 100, discount: 0, allocated: 110}],
});

test('PUR collection rejection, legacy replay, and purchase concurrency on isolated Miniflare D1', async () => {
 const local = await isolatedNotBggD1(), {db} = local;
 const auth = await accessFixture();
 try {
  await migrateIsolatedD1(db);
  const jwt = await auth.token();
  const origin = 'https://example.test';
  const bindings = {...auth.bindings, DB: db, NOTBGG_WRITE_LIMITER: {limit: async () => ({success: true})}};
  const request = (path: string, input: unknown, key: string, method = 'POST') => new Request(origin + path, {
   method, headers: {Origin: origin, 'Content-Type': 'application/json', 'X-NotBGG-Request': '1',
    'Cf-Access-Jwt-Assertion': jwt, 'Idempotency-Key': key}, body: JSON.stringify(input),
  });
  const tables = ['v2_collection_items', 'v2_collection_management', 'v2_owned_copies', 'v2_collection_events',
   'v2_purchase_orders', 'v2_purchase_order_lines', 'v2_acquisitions', 'v2_purchase_allocations', 'v2_purchase_admin_commands'];
  const snapshot = () => Promise.all(tables.map(async table => (await db.prepare(`SELECT * FROM ${table}`).all()).results));
  const ref = {source: 'bgg', bggId: 194655};
  const data = {displayName: 'Fixture', acquisitionStatus: 'owned'};
  const create = (input: object, key: string, createCopy = false) =>
   handleCollectionAdminRequest(request('/api/admin/collection', {ref, data: input, createCopy}, key), bindings);
  const initial = await snapshot();
  for (const legacy of [{priceMinor: 0}, {purchaseDate: ''}, {merchant: false}]) {
   const result = await create({...data, ...legacy}, 'legacy-rejected');
   assert.equal(result.status, 400);
   assert.deepEqual(await result.json(), {success: false, error: {code: 'PURCHASE_ENTRY_MOVED'}});
  }
  assert.deepEqual(await snapshot(), initial);
  const created = await create({...data, currency: 'ignored value'}, 'currency-create', true);
  assert.equal(created.status, 201, await created.clone().text());
  const {data: {collectionId}} = await created.json() as {data:{collectionId:number}};
  assert.equal((await create({...data, currency: 'USD'}, 'currency-create', true)).status, 200);
  const edit = (input: object, expectedRevision: number, id = collectionId) => handleCollectionAdminRequest(
   request('/api/admin/collection/' + id, {data: input, expectedRevision}, 'collection-edit', 'PATCH'), bindings);
  const beforeEdit = await snapshot();
  assert.equal((await edit({...data, merchant: 'Legacy'}, 1)).status, 400);
  assert.deepEqual(await snapshot(), beforeEdit);
  assert.equal((await edit({...data, displayName: 'Updated'}, 1)).status, 200);
  assert.deepEqual((await snapshot()).slice(4), initial.slice(4));

  const normalized = {...data, wishlist: false, personalRating: null, playCount: null, comment: null,
   storageNotes: null, accessoryNotes: null, sleeveNotes: null, language: null, edition: null,
   purchaseDate: '2026-11-30', priceMinor: 100, currency: 'USD', merchant: 'Legacy'};
  const bytes = new TextEncoder().encode(JSON.stringify(['BGG:194655', normalized, 'production', true]));
  const hash = Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex');
  await db.batch([
   db.prepare("INSERT INTO v2_purchase_orders(id,item_subtotal_minor) VALUES(900,100)"),
   db.prepare("INSERT INTO v2_collection_items(id,game_id,display_name) SELECT 900,game_id,'Historical fixture' FROM v2_collection_items WHERE id=?").bind(collectionId),
   db.prepare("INSERT INTO v2_collection_management(collection_item_id,revision,request_key,request_hash,managed_order_id) VALUES(900,1,'verified-admin-subject:production:legacy-replay',?,900)").bind(hash),
  ]);
  const history = await snapshot();
  const replay = await create(normalized, 'legacy-replay', true);
  assert.equal(replay.status, 200, await replay.clone().text());
  assert.deepEqual(await replay.json(), {success:true,visibility:'admin',data:{collectionId:900,replayed:true}});
  assert.deepEqual(await snapshot(), history);
  assert.equal((await edit(data, 1, 900)).status, 200);
  assert.deepEqual((await snapshot()).slice(4), history.slice(4));
  assert.equal((await new CollectionV2Repository(db).management.get(900, 'production'))?.managed_order_id, 900);

  let entered = 0;
  let release!: () => void;
  const ready = new Promise<void>(resolve => {release = resolve;});
  const racing = {prepare: db.prepare.bind(db), batch: async (statements: D1PreparedStatement[]) => {
   if (++entered === 2) release();
   await ready;
   return db.batch(statements);
  }} as D1Database;
  const order = body(collectionId);
  const send = (input: object, key: string, binding = db) => handlePurchaseAdminRequest(
   request('/api/admin/purchases', input, key), {...bindings, DB: binding});
  const keys = ['purchase-left', 'purchase-right'];
  const responses = await Promise.all(keys.map(key => send(order, key, racing)));
  assert.equal(entered, 2);
  assert.deepEqual(responses.map(response => response.status).sort(), [201, 409]);
  const winning = responses.findIndex(response => response.status === 201), losing = 1 - winning;
  const {data: {id}} = await responses[winning].json() as {data:{id:number}};
  assert.deepEqual(await responses[losing].json(), {success:false,error:{
   code:'PURCHASE_DUPLICATE_CONFIRM_REQUIRED',
   duplicates:[{id,date:order.date,merchant:order.merchant,amount:110,currency:'TWD',status:'paid'}],
  }});
  assert.equal((await send({...order, confirmDuplicate:false}, keys[winning])).status, 200);
  assert.equal((await send({...order, confirmDuplicate:true}, keys[winning])).status, 409);
  assert.equal((await send({...order, confirmDuplicate:true}, keys[losing])).status, 201);
  assert.equal((await send({...order, confirmDuplicate:true}, keys[losing])).status, 200);
  assert.equal((await send({...order,id,revision:1}, 'retained-collection')).status, 201);
  assert.equal((await send({...order,id,revision:2,status:'cancelled'}, 'cancel-purchase')).status, 201);
  assert.equal((await send({...order,id,revision:3}, 'restore-purchase')).status, 409);
  const stale = await send({...order,id,revision:2}, 'stale-purchase');
  assert.deepEqual(await stale.json(), {success:false,error:{code:'PURCHASE_READ_ONLY'}});
  const params = new URLSearchParams({collection:String(collectionId), year:'2026', merchant:'Fixture'});
  const filtered = await readPurchases(db, params);
  assert.equal(filtered.orders.length, 1);
  assert.equal(filtered.costs[0].allocated_minor, 110);
  assert.ok(filtered.totals.some(row => row.status === 'cancelled' && row.net_minor === 110));
  params.set('showCancelled','1');
  assert.equal((await readPurchases(db, params)).orders.length, 2);
  await db.prepare("INSERT INTO v2_collection_items(id,display_name) VALUES(899,'Separate fixture')").run();
  const separate = body(899);
  await writePurchase(db,'fixture','cancelled-first',{...separate,status:'cancelled'});
  await writePurchase(db,'fixture','same-order-lines',{...separate,shipping:20,lines:[...separate.lines,...separate.lines]});
  const active = (await writePurchase(db,'fixture','active-order',{...order,confirmDuplicate:true})).id;
  await assert.rejects(writePurchase(db,'fixture','new-edit-target',{...order,id:active,revision:1,shipping:20,
   lines:[...order.lines,...separate.lines]}), {code:'PURCHASE_DUPLICATE_CONFIRM_REQUIRED'});
  const compete = {...order,id:active,revision:1,notes:'Concurrent edit'};
  let attempted = false;
  const concurrentEdit = {prepare:db.prepare.bind(db), batch:async (statements:D1PreparedStatement[])=>{
   attempted = true;
   await writePurchase(db,'fixture','parallel-revision',compete);
   return db.batch(statements);
  }} as D1Database;
  await assert.rejects(writePurchase(concurrentEdit,'fixture','parallel-loser',
   {...compete,shipping:20,lines:[...order.lines,...separate.lines]}), {code:'PURCHASE_STATE_CHANGED'});
  assert.equal(attempted,true);
 } finally {
  auth.restore();
  await local.dispose();
 }
});
