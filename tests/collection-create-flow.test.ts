import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { sqliteD1 } from './helpers/sqlite-d1.ts';
import { isolatedNotBggD1, migrateIsolatedD1 } from './helpers/notbgg-local-d1.ts';
import { CollectionV2Writer } from '../src/lib/collection-v2-management.ts';
import { NotBggRepository } from '../src/lib/notbgg-repository.ts';
import { validateCreateNotBggGame } from '../src/lib/notbgg-validation.ts';
import { writeCollectionCopy } from '../src/lib/collection-copies.ts';
import { deserializeGameRef } from '../src/lib/game-identity.ts';

const ref = deserializeGameRef('NotBGG:000001');
const bgg = deserializeGameRef('BGG:900001');
const data = {displayName:'WF1 fixture', acquisitionStatus:'owned'};
const context = {actor:'fixture', scope:'production' as const, idempotencyKey:'wf1-legacy', createCopy:true};
async function seed(db:D1Database) {
 await new NotBggRepository(db).create({name:'Local fixture',type:'boardgame'},{actor:'fixture',idempotencyKey:'wf1-seed'});
}
async function fixture() {
 const sqlite = new DatabaseSync(':memory:');
 for (const file of readdirSync('migrations').filter(file => file.endsWith('.sql')).sort()) {
  sqlite.exec(readFileSync('migrations/'+file,'utf8').replace(/^\uFEFF/,''));
 }
 const db=sqliteD1(sqlite);
 await seed(db);
 return {sqlite, db};
}

test('V01/V02 collection creation: every batch statement rolls back; old and new receipts', async () => {
 const {sqlite, db} = await fixture();
 try {
  const batch = db.batch.bind(db);
  let failAt = 0;
  let size = 0;
  db.batch = <T>(statements:D1PreparedStatement[]) => {
   size = statements.length;
   return batch<T>(statements.map((statement,index)=>index===failAt
    ? db.prepare('INSERT INTO wf1_injected_failure VALUES (1)') : statement));
  };
  const writer = new CollectionV2Writer(db);
  const withCondition = {...context, seal:'sealed', trade:'new'};
  sqlite.prepare(`INSERT INTO bgg_games(bgg_id,name,last_success_at,cache_json)
   VALUES(900001,'BGG fixture',CURRENT_TIMESTAMP,?)`)
   .run(JSON.stringify({bggId:900001,name:'BGG fixture',gameType:'boardgame'}));
  for (const target of [ref,bgg]) {
   failAt=0;
   do {
    await assert.rejects(writer.create(target,data,withCondition), /STORAGE/);
    for (const table of ['v2_collection_items','v2_owned_copies','v2_collection_events','v2_collection_management']) {
     assert.equal(sqlite.prepare('SELECT count(*) AS n FROM '+table).get()?.n,0);
    }
    assert.equal(sqlite.prepare('SELECT count(*) AS n FROM v2_games WHERE bgg_id=900001').get()?.n,0);
   } while (++failAt<size);
  }
  await assert.rejects(writer.create(ref,data,{...context,createCopy:false,seal:'sealed'}), /COPY_REQUIRED/);
  await assert.rejects(writer.create(ref,data,{...context,createCopy:false,trade:'new'}), /COPY_REQUIRED/);
  await assert.rejects(writer.create(ref,data,{...context,seal:'bogus'}), /VALIDATION/);
  const created = await writer.create(ref,data,withCondition);
  assert.deepEqual({...sqlite.prepare('SELECT seal_status,trade_condition FROM v2_owned_copies').get()},
   {seal_status:'sealed',trade_condition:'new'});
  assert.deepEqual(await writer.create(ref,data,withCondition), {...created,replayed:true});
  await assert.rejects(writer.create(ref,data,{...withCondition,seal:'unknown'}), /IDEMPOTENCY_CONFLICT/);
  const legacy = {...context,idempotencyKey:'wf1-pre-upgrade'};
  const old = await writer.create(ref,data,legacy);
  const originalInput = {displayName:data.displayName,acquisitionStatus:'owned',wishlist:false,
   personalRating:null,playCount:null,comment:null,storageNotes:null,accessoryNotes:null,sleeveNotes:null,language:null,edition:null,purchaseDate:null,priceMinor:null,currency:'TWD',merchant:null};
  const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([
   'NotBGG:000001',originalInput,'production',true,
  ])));
  const hash = Buffer.from(digest).toString('hex');
  assert.equal(sqlite.prepare('SELECT request_hash FROM v2_collection_management WHERE collection_item_id=?').get(old.collectionId)?.request_hash,hash);
  assert.deepEqual(await writer.create(ref,data,legacy), {...old,replayed:true});
 } finally {sqlite.close();}
});

test('V04 indexed D1 lookup: aliases, scope, archive, limits and read counts', async t => {
 const {db,dispose} = await isolatedNotBggD1();
 try {
  await migrateIsolatedD1(db);
  await seed(db);
  const prepare = db.prepare.bind(db);
  const rowsRead: number[] = [];
  const plans: string[] = [];
  const lookup=new CollectionV2Writer({
   prepare(sql:string){
    assert.match(sql,/^WITH matches AS/);
    assert.match(sql,/LIMIT 21/);
    return {
     bind(...args:unknown[]){
      return {async all<T>(){
       const plan=await prepare('EXPLAIN QUERY PLAN '+sql).bind(...args).all<{detail:string}>();
       plans.push(...plan.results.map(row=>row.detail));
       const result=await prepare(sql).bind(...args).all<T>();
       rowsRead.push(result.meta.rows_read);
       return result;
      }};
     },
    };
   },
  } as D1Database);
  const writer=new CollectionV2Writer(db);
  assert.deepEqual(await lookup.existing(ref,'production'),{items:[],hasMore:false});
  const first=await writer.create(ref,data,context);
  assert.equal((await lookup.existing(ref,'production')).items[0].copies,1);
  await writer.create(ref,data,{...context,scope:'test'});
  const archived=await writer.create(ref,data,{...context,idempotencyKey:'wf1-archive'});
  await writer.update(archived.collectionId,null,{actor:'fixture',scope:'production',expectedRevision:1},true);
  await db.batch([
   prepare("INSERT INTO v2_games(id,bgg_id,primary_name,game_type,catalog_source) VALUES(2,900001,'BGG fixture','base','bgg')"),
   prepare("INSERT INTO notbgg_bgg_links(seq,candidate_bgg_id,bgg_game_id,status,created_by,confirmed_by,linked_at) VALUES(1,900001,2,'linked','fixture','fixture',CURRENT_TIMESTAMP)"),
   prepare("INSERT INTO v2_collection_items(game_id,display_name,record_scope) VALUES(2,'BGG fixture','production')"),
  ]);
  const linked=await lookup.existing(bgg,'production');
  assert.equal(linked.items.length,2);
  assert.deepEqual(await lookup.existing(ref,'production'),linked);
  assert.equal((await lookup.existing(ref,'test')).items.length,1);
  assert.equal(linked.items[0].id,first.collectionId);
  for (let index=0;index<25;index++) await writer.create(ref,data,{...context,createCopy:false,idempotencyKey:'wf1-extra-'+index});
  const capped=await lookup.existing(bgg,'production');
  assert.equal(capped.items.length,20);
  assert.equal(capped.hasMore,true);
  assert(plans.some(detail=>detail.includes('idx_v2_collection_game')), plans.join(' | '));
  assert(plans.some(detail=>detail.includes('idx_v2_copies_item')));
  assert(!plans.some(detail=>/SCAN (?:c|v2_collection_items|v2_owned_copies)\b/.test(detail)));
  assert.equal(rowsRead.length,6);
  assert(rowsRead.every(Number.isFinite));
  t.diagnostic('D1 rows_read (zero, one, linked BGG, linked NotBGG, test, capped): '+rowsRead.join(', '));
  await db.prepare('DROP INDEX idx_v2_collection_game').run();
  await assert.rejects(lookup.existing(ref,'production'));
 } finally {await dispose();}
});

test('V05 copy create preserves revision, condition and idempotency; edit rejects new fields', async () => {
 const {sqlite,db}=await fixture();
 try {
  const writer=new CollectionV2Writer(db);
  const {collectionId}=await writer.create(ref,data,{...context,createCopy:false});
  const input={expectedRevision:1,label:null,language:null,edition:null,seal:'unsealed',trade:'secondhand_used'};
  const send=(body:Record<string,unknown>,key='wf1-copy',edit=false)=>writeCollectionCopy(db,collectionId,'production','fixture',key,body,edit);
  const created=await send(input);
  assert.deepEqual({...sqlite.prepare('SELECT seal_status,trade_condition FROM v2_owned_copies').get()},
   {seal_status:'unsealed',trade_condition:'secondhand_used'});
  assert.deepEqual(await send(input),{...created,replayed:true});
  await assert.rejects(send({...input,seal:'sealed'}), /IDEMPOTENCY_CONFLICT/);
  await assert.rejects(send(input,'wf1-stale'), /COPY_STATE_CHANGED/);
  await assert.rejects(send({...input,copyId:created.copyId},'wf1-edit',true), /UNKNOWN_FIELD/);
 } finally {sqlite.close();}
});
