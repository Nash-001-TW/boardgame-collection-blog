import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import path from 'node:path';
import test from 'node:test';
import {build} from 'esbuild';
import {getGameDetails} from '../src/lib/games.ts';
import {NotBggRepository} from '../src/lib/notbgg-repository.ts';
import {publicBggRoute,readPublicBgg,readPublicSitemapPaths} from '../src/lib/public-site-data.ts';
import {publicSitemap} from '../src/lib/public-sitemap.ts';
import {isolatedNotBggD1,migrateIsolatedD1} from './helpers/notbgg-local-d1.ts';

// Pin the pre-change commit so the comparison stays meaningful after this change is committed.
const baseline='cba1efe53557fc94fbd5c7a4f97a1c21df399bc0';
async function loadHead() {
 const modules = new Map(['public-site-data','public-sitemap'].map(name => [
  name, execFileSync('git',['show',baseline+':src/lib/'+name+'.ts'],{encoding:'utf8'}),
 ]));
 const result = await build({
  stdin:{contents:"export {publicBggRoute} from './public-site-data'; export {publicSitemap} from './public-sitemap';"},
  bundle:true,write:false,platform:'node',format:'cjs',packages:'external',
  plugins:[{name:'head-public-readers',setup(builder){
   builder.onResolve({filter:/^\.\/public-(site-data|sitemap)(\.ts)?$/},args=>({
    path:args.path.replace(/^\.\//,'').replace(/\.ts$/,''),namespace:'git-head',
   }));
   builder.onLoad({filter:/.*/,namespace:'git-head'},args=>({
    contents:modules.get(args.path)!,loader:'ts',resolveDir:path.resolve('src/lib'),
   }));
  }}],
 });
 const module={exports:{}};
 new Function('require','module','exports',result.outputFiles[0].text)(createRequire(import.meta.url),module,module.exports);
 return module.exports as {publicBggRoute:typeof publicBggRoute;publicSitemap:typeof publicSitemap};
}

function measure(db:D1Database) {
 let rows=0;
 function track(statement:D1PreparedStatement):D1PreparedStatement {
  return new Proxy(statement,{get(target,key,receiver){
   if(key==='bind')return (...values:unknown[])=>track(target.bind(...values));
   // For the old first() calls use the equivalent SELECT via all() to recover D1 metadata.
   if(key==='all'||key==='first')return async()=>{
    const result=await target.all();
    assert.ok(result.success);
    assert.ok(Number.isSafeInteger(result.meta.rows_read));
    rows+=result.meta.rows_read;
    return key==='all'?result:result.results[0]??null;
   };
   return Reflect.get(target,key,receiver);
  }});
 }
 return {db:{prepare:(sql:string)=>track(db.prepare(sql))} as D1Database,take:()=>{
  const count=rows;
  rows=0;
  return count;
 }};
}

const origin='https://example.test';
const locations=(xml:string)=>Array.from(xml.matchAll(/<loc>(.*?)<\/loc>/g),match=>match[1]);
async function sitemapResponse(reader:typeof publicSitemap,db:D1Database|undefined,page?:number) {
 const response=await reader(db,origin,page);
 return {status:response.status,body:await response.text(),cache:response.headers.get('Cache-Control')};
}

test('HEAD parity and public read budgets on isolated D1',async t=>{
 const head=await loadHead(),local=await isolatedNotBggD1();
 try{
  const {db}=local;
  await migrateIsolatedD1(db);
  const staticGames=getGameDetails();
  assert.equal(staticGames.length,815);
  const [cachedStatic,noSuccessStatic,missingCacheStatic]=staticGames;
  const [live,cacheOnly,testOnly,archived,linkedBgg,linkedNotBgg,linkedArchived,linkedEmptyArchive,uncachedLink,pending,
   corrupt,blankName,missingName,archivedEmpty,hiddenCorrupt,hiddenByLink]=Array.from({length:16},(_,i)=>900001+i);
  const cache=(id:number,json:string|null|undefined=undefined,success:string|null='2026-11-30')=>
   db.prepare("INSERT INTO bgg_games(bgg_id,name,cache_json,last_success_at) VALUES(?,'Fixture',?,?)")
    .bind(id,json===undefined?JSON.stringify({...cachedStatic.bgg,bggId:id,name:'Live '+id,editorNotes:'Private'}):json,success);
  const cachedIds=[cachedStatic,...staticGames.slice(3,211)].map(game=>game.bggId);
  const validLive=[live,cacheOnly,testOnly,archived,linkedBgg,linkedNotBgg,linkedArchived,linkedEmptyArchive,pending,corrupt,archivedEmpty];
  await db.batch([
   ...cachedIds.map(id=>cache(id)),...validLive.map(id=>cache(id)),
   cache(noSuccessStatic.bggId,'{',null),cache(missingCacheStatic.bggId,null),
   cache(blankName,JSON.stringify({...cachedStatic.bgg,bggId:blankName,name:''})),
   cache(missingName,'{}'),cache(hiddenCorrupt,'{'),cache(hiddenByLink,'{'),
   cache(uncachedLink,'{',null),
  ]);
  const catalogIds=[...staticGames.slice(0,246).map(game=>game.bggId),...validLive,blankName,missingName,uncachedLink,hiddenByLink];
  await db.batch(catalogIds.map(id=>db.prepare("INSERT INTO v2_games(id,bgg_id,primary_name) VALUES(?,?,'Fixture')").bind(id,id)));
  const held=[...catalogIds.slice(0,246),live,testOnly,archived,corrupt,blankName,missingName,archivedEmpty];
  await db.batch(held.map(id=>db.prepare("INSERT INTO v2_collection_items(id,game_id,display_name,record_scope) VALUES(?,?,'Fixture',?)")
   .bind(id,id,id===testOnly?'test':'production')));
  for(const [id,marker] of [[archived,'2026-11-30'],[archivedEmpty,'']] as const){
   await db.prepare('INSERT INTO v2_collection_management(collection_item_id,archived_at) VALUES(?,?)').bind(id,marker).run();
  }
  const repository=new NotBggRepository(db);
  async function create(name:string){
   const {game}=await repository.create({name,type:'boardgame'},{actor:'fixture',idempotencyKey:name});
   return Number(game.notBggId.slice(7));
  }
  const standalone=await create('Standalone NotBGG');
  const notbggReplaced=await create('BGG primary');
  const notbggPrimary=await create('NotBGG primary');
  const archivedSeq=await create('Archived linked game');
  const emptyArchiveSeq=await create('Empty archive marker');
  const noCacheSeq=await create('Link to unavailable BGG');
  const pendingSeq=await create('Pending link');
  const hiddenByLinkSeq=await create('Primary over corrupt cache');
  const link=(seq:number,id:number,primary:'bgg'|'notbgg')=>db.prepare(`INSERT INTO notbgg_bgg_links
   (seq,candidate_bgg_id,bgg_game_id,status,primary_source,created_by,confirmed_by,linked_at)
   VALUES(?,?,?,'linked',?,'fixture','fixture',CURRENT_TIMESTAMP)`).bind(seq,id,id,primary);
  await db.batch([
   link(notbggReplaced,linkedBgg,'bgg'),link(notbggPrimary,linkedNotBgg,'notbgg'),
   link(archivedSeq,linkedArchived,'notbgg'),link(emptyArchiveSeq,linkedEmptyArchive,'notbgg'),
   link(noCacheSeq,uncachedLink,'bgg'),link(hiddenByLinkSeq,hiddenByLink,'notbgg'),
   db.prepare("INSERT INTO notbgg_bgg_links(seq,candidate_bgg_id,status,created_by) VALUES(?,?,'pending','fixture')").bind(pendingSeq,pending),
  ]);
  await assert.rejects(link(standalone,linkedBgg,'notbgg').run(),/UNIQUE/);
  // Fixture-only changes bypass the revision guard to exercise legacy archive marker values.
  await db.batch([
   db.prepare('DROP TRIGGER notbgg_profile_requires_revision'),
   db.prepare('DROP TRIGGER notbgg_games_revision_step'),
  ]);
  await db.prepare("UPDATE notbgg_games SET archived_at=CASE WHEN seq=? THEN '' ELSE '2026-11-30' END WHERE seq IN (?,?)")
   .bind(emptyArchiveSeq,emptyArchiveSeq,archivedSeq).run();

  const before=measure(db),after=measure(db);
  const detailReads={before:0,after:0};
  async function compareDetail(id:number,status?:number,redirectSeq?:number){
   for(const lang of ['zh-TW','en'] as const){
    const prefix=lang==='en'?'/en':'';
    const url=new URL(prefix+'/games/bgg/'+id+'?ref=test',origin);
    const old=await head.publicBggRoute(before.db,url,id,lang);
    const current=await publicBggRoute(after.db,url,id,lang);
    assert.deepEqual(current,old,`BGG ${id} (${lang})`);
    if(status!==undefined)assert.equal(current.status,status,`BGG ${id} (${lang})`);
    if(redirectSeq!==undefined)assert.equal(current.redirect,prefix+'/games/notbgg/'+String(redirectSeq).padStart(6,'0')+'?ref=test');
    const oldRead=before.take(),newRead=after.take();
    assert.ok(newRead<=50,`BGG ${id} read ${newRead} rows`);
    detailReads.before=Math.max(detailReads.before,oldRead);
    detailReads.after=Math.max(detailReads.after,newRead);
   }
  }
  for(const id of [live,linkedBgg,corrupt])await compareDetail(id,200);
  await compareDetail(linkedNotBgg,404,notbggPrimary);
  await compareDetail(hiddenByLink,404,hiddenByLinkSeq);
  for(const id of [cacheOnly,testOnly,archived,archivedEmpty,linkedArchived,linkedEmptyArchive,uncachedLink,pending,hiddenCorrupt,999999,0,-1,1.5,NaN,Number.MAX_SAFE_INTEGER+1]){
   await compareDetail(id,404);
  }
  for(const id of [blankName,missingName])await compareDetail(id,503);

  const oldIndex=await sitemapResponse(head.publicSitemap,before.db);
  const legacyFirstPage=await sitemapResponse(head.publicSitemap,db,1);
  const capped=await readPublicSitemapPaths(db,20);
  assert.deepEqual(capped,locations(legacyFirstPage.body).slice(10).filter((_,i)=>i%2===0).map(url=>url.slice(origin.length)));
  const newIndex=await sitemapResponse(publicSitemap,after.db);
  assert.equal(newIndex.status,200);
  assert.deepEqual(newIndex,oldIndex);
  const sitemapReads={before:before.take(),after:after.take()};
  assert.ok(sitemapReads.after<=2000);
  const oldUrls:string[]=[],newUrls:string[]=[];
  const pages=locations(newIndex.body).length;
  for(let page=1;page<=pages;page++){
   const oldPage=await sitemapResponse(head.publicSitemap,before.db,page);
   const newPage=await sitemapResponse(publicSitemap,after.db,page);
   assert.equal(newPage.status,200);
   assert.equal(newPage.cache,'no-store');
   assert.equal(locations(newPage.body).length,locations(oldPage.body).length);
   if(page<pages)assert.equal(locations(newPage.body).length,page===1?50:40);
   oldUrls.push(...locations(oldPage.body));
   newUrls.push(...locations(newPage.body));
   sitemapReads.before=Math.max(sitemapReads.before,before.take());
   const rows=after.take();
   assert.ok(rows<=2000,`Sitemap page ${page} read ${rows} rows`);
   sitemapReads.after=Math.max(sitemapReads.after,rows);
  }
  assert.deepEqual([...new Set(newUrls)].sort(),[...new Set(oldUrls)].sort());
  assert.equal(new Set(newUrls).size,newUrls.length);
  for(const locale of ['','/en']){
   for(const id of [live,linkedBgg,blankName,missingName])assert.ok(newUrls.includes(origin+locale+'/games/bgg/'+id));
   for(const id of [cacheOnly,linkedNotBgg,linkedArchived,linkedEmptyArchive,uncachedLink,hiddenByLink])assert.ok(!newUrls.includes(origin+locale+'/games/bgg/'+id));
   for(const seq of [standalone,notbggPrimary,noCacheSeq,pendingSeq,hiddenByLinkSeq])assert.ok(newUrls.includes(origin+locale+'/games/notbgg/'+String(seq).padStart(6,'0')));
   for(const seq of [notbggReplaced,archivedSeq,emptyArchiveSeq])assert.ok(!newUrls.includes(origin+locale+'/games/notbgg/'+String(seq).padStart(6,'0')));
  }
  for(const page of [pages+1,1000,1001,0,1.5]){
   const current=await sitemapResponse(publicSitemap,after.db,page);
   assert.equal(current.status,404);
   assert.deepEqual(current,await sitemapResponse(head.publicSitemap,before.db,page));
   sitemapReads.before=Math.max(sitemapReads.before,before.take());
   const rows=after.take();
   assert.ok(rows<=2000);
   sitemapReads.after=Math.max(sitemapReads.after,rows);
  }
  await db.prepare("UPDATE bgg_games SET cache_json='{' WHERE bgg_id=?").bind(corrupt).run();
  await compareDetail(corrupt,503);
  for(const page of [undefined,1,pages,pages+1]){
   const current=await sitemapResponse(publicSitemap,db,page);
   assert.equal(current.status,503);
   assert.deepEqual(current,await sitemapResponse(head.publicSitemap,db,page));
  }
  const thrown={prepare:()=>{throw new Error('fixture failure');}} as unknown as D1Database;
  const unsuccessful={prepare:()=>({bind(){return this;},all:async()=>({success:false,results:[]})})} as unknown as D1Database;
  for(const lang of ['zh-TW','en'] as const){
   for(const broken of [undefined,thrown]){
    const url=new URL('/games/bgg/'+live,origin);
    const current=await publicBggRoute(broken,url,live,lang);
    assert.equal(current.status,503);
    assert.deepEqual(current,await head.publicBggRoute(broken,url,live,lang));
   }
   await assert.rejects(readPublicBgg(unsuccessful,live,lang),{status:503});
   for(const id of [0,-1,1.5,NaN,Number.MAX_SAFE_INTEGER+1])await assert.rejects(readPublicBgg(db,id,lang),{status:404});
  }
  for(const broken of [undefined,thrown,unsuccessful]){
   const current=await sitemapResponse(publicSitemap,broken,1);
   assert.equal(current.status,503);
   assert.deepEqual(current,await sitemapResponse(head.publicSitemap,broken,1));
  }
  for(const game of staticGames)await compareDetail(game.bggId,200);
  t.diagnostic(`815 static games × 2 languages; ${pages} sitemap pages; ${newUrls.length} URLs`);
  t.diagnostic(`max rows_read: BGG ${detailReads.before} -> ${detailReads.after}; sitemap ${sitemapReads.before} -> ${sitemapReads.after}`);
 }finally{await local.dispose();}
});
