import test from 'node:test';
import assert from 'node:assert/strict';
import {d7aBuiltPreview} from './helpers/d7a-built-preview.ts';
import {migrateIsolatedD1} from './helpers/notbgg-local-d1.ts';

test('live catalog SSR reports the full filtered total and renders up to 20 records per page',async t=>{
 const preview=await d7aBuiltPreview();
 try{
  await migrateIsolatedD1(preview.db);
  const cases=[
   {path:'/games?filter=all',summary:'符合條件: 815 · 第 1 · 每頁最多 20 筆',cards:20,next:true},
   {path:'/en/games?filter=all&view=list&page=2',summary:'Matches: 815 · Page 2 · Up to 20 records per page',cards:20,next:true,previous:true},
   {path:'/games?filter=all&q=NO_MATCH_R3_984671',summary:'符合條件: 0 · 第 1 · 每頁最多 20 筆',cards:0,empty:'沒有符合條件的資料'},
   {path:'/en/games?type=accessory',summary:'Matches: 1 · Page 1 · Up to 20 records per page',cards:1},
  ];
  let secondPage:string[]|undefined;
  for(const {path,summary,cards,next,previous,empty} of cases)await t.test(path,async()=>{
   const response=await preview.httpFetch(path);assert.equal(response.status,200);
   const html=await response.text();
   assert.equal(html.match(/<p role="status">([^<]*)<\/p>/)?.[1],summary);
   const keys=Array.from(html.matchAll(/<article\b[^>]*data-public-card[^>]*data-key="([^"]+)"/g),match=>match[1]);
   assert.equal(keys.length,cards);assert.equal(new Set(keys).size,cards);
   assert.equal(/<a\b[^>]*rel="next"/.test(html),Boolean(next));
   assert.equal(/<a\b[^>]*rel="prev"/.test(html),Boolean(previous));
   if(empty)assert.ok(html.includes(empty));
   if(path.includes('view=list'))assert.match(html,/class="public-card-grid" data-view="list"/);
   if(previous)secondPage=keys;
  });
  await t.test('successive pages have distinct record identities in the same locale',async()=>{
   const response=await preview.httpFetch('/en/games?filter=all&view=list');
   assert.equal(response.status,200);
   const first=Array.from((await response.text()).matchAll(/<article\b[^>]*data-public-card[^>]*data-key="([^"]+)"/g),match=>match[1]);
   const second=secondPage;
   assert.equal(first.length,20);assert.ok(second);
   assert.deepEqual(first.filter(key=>second.includes(key)),[]);
  });
 }finally{await preview.dispose();}
});
