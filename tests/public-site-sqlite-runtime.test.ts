import test from 'node:test';
import assert from 'node:assert/strict';
import {isolatedNotBggD1,migrateIsolatedD1} from './helpers/notbgg-local-d1.ts';
import {readPublicBggIndex,readPublicBrowse,readPublicOverview} from '../src/lib/public-site-data.ts';
import {readPublicLiveRelations} from '../src/lib/public-live-relations.ts';
import {NotBggRepository} from '../src/lib/notbgg-repository.ts';
import {getGames} from '../src/lib/games.ts';
test('public bounded CTE/JSON queries work with the isolated D1-compatible SQLite runtime',async()=>{
 const local=await isolatedNotBggD1();try{
  await migrateIsolatedD1(local.db);
  const data=await readPublicBrowse(local.db,new URLSearchParams(),'en');assert.equal(data.cards.length,20);assert.ok(data.total>20);
  assert.deepEqual(await readPublicOverview(local.db),{records:0,owned:0,wishlist:0,preordered:0});
  assert.equal((await readPublicBrowse(local.db,new URLSearchParams(),'en',true)).cards.length,0);
 }finally{await local.dispose();}
});
test('public lists keep collection flags, page totals and bounded D1 reads',async()=>{
 const local=await isolatedNotBggD1();try{
  await migrateIsolatedD1(local.db);
  const games=getGames().filter(g=>g.bgg),db=local.db;
  for(let i=0;i<200;i+=40)await db.batch(Array.from({length:40},(_,k)=>db.prepare("INSERT INTO v2_games(id,bgg_id,primary_name) VALUES(?,?,'Game')").bind(i+k+1,games[i+k].bggId)));
  for(let i=0;i<200;i+=40)await db.batch(Array.from({length:40},(_,k)=>db.prepare("INSERT INTO v2_collection_items(game_id,display_name,acquisition_status,wishlist) VALUES(?,'Item',?,?)").bind(i+k+1,i+k<150?'owned':'preordered',Number(i+k>=190))));
  // Two rows for one game: flags come from any row.
  await db.prepare("INSERT INTO v2_collection_items(game_id,display_name,acquisition_status,wishlist) VALUES(1,'Second','preordered',1)").run();
  const total=async(query:string)=>(await readPublicBrowse(db,new URLSearchParams(query),'en')).total;
  assert.equal(await total('status=owned'),150);assert.equal(await total('status=preordered'),51);assert.equal(await total('status=wishlist'),11);
  const beyond=await readPublicBrowse(db,new URLSearchParams('status=owned&page=99'),'en');
  assert.equal(beyond.cards.length,0);assert.equal(beyond.total,150);
  const cached=(id:number)=>db.prepare("INSERT INTO bgg_games(bgg_id,name,cache_json,last_success_at,sync_status) VALUES(?,'Live',?,CURRENT_TIMESTAMP,'success')").bind(id,JSON.stringify({...games[0].bgg,bggId:id}));
  await db.batch([cached(900001),cached(900002),db.prepare("INSERT INTO v2_games(id,bgg_id,primary_name) VALUES(900,900001,'Live')"),db.prepare("INSERT INTO v2_collection_items(game_id,display_name) VALUES(900,'Live item')")]);
  // 900001 is in a collection; 900002 is cache-only and must stay private.
  assert.deepEqual(await readPublicBggIndex(db),[...games.map(g=>g.bggId),900001].sort((a,b)=>a-b));
  let rowsRead=0;
  const measured=(statement:D1PreparedStatement):D1PreparedStatement=>new Proxy(statement,{get(target,key){
   if(key==='bind')return(...args:unknown[])=>measured(target.bind(...args));
   if(key==='all'||key==='first')return async()=>{const result=await target.all();rowsRead+=result.meta.rows_read;return key==='all'?result:result.results[0]??null;};
   const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
  }});
  const probe={prepare:(sql:string)=>measured(db.prepare(sql))} as unknown as D1Database;
  // The past-the-end page also exercises the separate count query.
  for(const query of ['status=owned','status=owned&page=99']){
   rowsRead=0;await readPublicBrowse(probe,new URLSearchParams(query),'en');
   assert.ok(rowsRead>0&&rowsRead<40000,`${query} read ${rowsRead} rows`);
  }
 }finally{await local.dispose();}
});
test('an archived NotBGG relation target stays private even with an empty archive marker',async()=>{
 const local=await isolatedNotBggD1();try{
  await migrateIsolatedD1(local.db);
  const db=local.db,repository=new NotBggRepository(db);
  const create=async(name:string)=>(await repository.create({name,type:'boardgame'},{actor:'fixture',idempotencyKey:'archive-'+name})).game.notBggId;
  const root=await create('Visible'),hidden=await create('Hidden');
  const gameId=async(id:string)=>(await db.prepare('SELECT game_id FROM notbgg_games WHERE seq=?').bind(Number(id.slice(7))).first<number>('game_id'))!;
  await db.prepare("INSERT INTO v2_game_relations(source_game_id,target_game_id,relation_type,relation_source,admin_confirmed) VALUES(?,?,'other','manual',1)").bind(await gameId(root),await gameId(hidden)).run();
  assert.equal((await readPublicLiveRelations(db,root,'en')).relations.length,1);
  const triggers=await db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='notbgg_games'").all<{name:string}>();
  for(const {name} of triggers.results)await db.prepare(`DROP TRIGGER ${name}`).run();
  for(const marker of ['','2026-01-01']){
   await db.prepare('UPDATE notbgg_games SET archived_at=? WHERE seq=?').bind(marker,Number(hidden.slice(7))).run();
   assert.deepEqual((await readPublicLiveRelations(db,root,'en')).relations,[],`archived_at=${JSON.stringify(marker)}`);
  }
 }finally{await local.dispose();}
});
