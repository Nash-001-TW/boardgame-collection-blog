import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { relative } from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';
import { adminGameTypeLabel, adminScopeLabel, adminSealLabel, adminStatusLabel, adminTradeLabel } from '../src/lib/admin-labels.ts';
import { collectionProgressSql, evaluateCollectionProgress, readCollectionProgress, type CollectionProgressData } from '../src/lib/collection-progress.ts';
import { readCollectionHeader } from '../src/lib/collection-v2-management.ts';
import { purchaseCostStatusSql, purchaseCountsTowardCost } from '../src/lib/purchase-status.ts';
import { readPurchases } from '../src/lib/purchase-admin.ts';
import { sleeveApplyReasons } from '../src/lib/sleeve-apply-reasons.ts';
import { dashboardPreview } from './helpers/admin-dashboard-preview.ts';
import { isolatedNotBggD1, migrateIsolatedD1 } from './helpers/notbgg-local-d1.ts';
import { accessFixture } from './helpers/notbgg-access-fixture.ts';

const copy = (id:number, seal_status='unsealed', inventory_status='in_collection') =>
 ({id,copy_label:null,seal_status,inventory_status});
const data = (changes:Partial<CollectionProgressData>={}):CollectionProgressData => ({
 status:'owned', counting_mode:'required', owned:true, copies:[], components:0, checked:[], excluded:[], purchases:0, requirements:[], applications:[], ...changes,
});

test('W01–W03/W11 主要動作使用所有副本，清點使用適用組件，借出與預購維持各自的待辦狀態', () => {
 const evaluate = (changes:Partial<CollectionProgressData>={}) => evaluateCollectionProgress(data(changes));
 assert.equal(evaluate().primary?.kind,'copy');
 assert.deepEqual(evaluate({status:'preordered'}).primary,{kind:'purchase'});
 assert.equal(evaluate({status:'preordered'}).steps[0].reason,'delivery');
 assert.deepEqual(evaluate({status:'preordered',purchases:1}).primary,{kind:'arrival'});
 for (const status of ['wishlist','not_owned','sold','gifted_away','owned']) {
  const result=evaluate({status,owned:false});
  assert.equal(result.steps[0].state,'irrelevant',status);
  assert.equal(result.primary,undefined,status);
  assert.deepEqual(result.secondary,[{kind:'purchase'}],status);
  assert.equal(evaluate({status,owned:true}).primary?.kind,'copy',status+' with the owned override');
  assert.equal(evaluate({status,owned:false,copies:[copy(1,'unknown')]}).primary?.kind,'seal',status+' with a held copy');
  assert.equal(evaluate({status,owned:false,copies:[copy(1,'unknown','sold')]}).primary,undefined,status+' with only a sold copy');
 }
 assert.equal(evaluate({status:'unknown',owned:false}).primary?.kind,'copy');
 assert.deepEqual(evaluate({status:'preordered',owned:false}).primary,{kind:'purchase'});
 assert.equal(evaluate({copies:[copy(1,'unknown')]}).primary?.kind,'seal');
 assert.equal(evaluate({copies:[copy(1,'sealed')],components:2}).primary?.kind,'purchase');
 assert.equal(evaluate({copies:[copy(1)],purchases:1}).primary?.kind,'component');
 assert.equal(evaluate({copies:[copy(1,'sealed'), copy(2)],components:1}).primary?.copyId,2);
 assert.equal(evaluate({copies:[copy(1,'unsealed','sold')]}).primary?.kind,'copy');
 assert.equal(evaluate({copies:[copy(1,'unsealed','loaned')]}).primary?.kind,'purchase');
 const copies=Array.from({length:15},(_,index)=>copy(index+1,index<10?'sealed':'unsealed'));
 assert.deepEqual(evaluate({copies,components:1}).primary,{kind:'count',copyId:11});
 const requirements=[{id:5,owned_copy_id:null,quantity_sheets:50}];
 const ready={copies:[copy(1)],components:2,excluded:[{owned_copy_id:1,total:1}],checked:[{owned_copy_id:1,total:1}],requirements};
 assert.equal(evaluate(ready).primary?.kind,'sleeve');
 assert.equal(evaluate(ready).steps.find(step=>step.stage==='count')?.reason,'recorded');
 assert.equal(evaluate({...ready,applications:[{owned_copy_id:1,requirement_id:5,total:50}]}).primary?.kind,'purchase');
 assert.equal(evaluate({...ready,applications:[{owned_copy_id:1,requirement_id:null,total:50}]}).steps.at(-1)?.reason,'legacy');
 assert.equal(evaluate({copies:[copy(1)]}).steps.find(step=>step.stage==='count')?.state,'irrelevant');
 for (const label of [adminGameTypeLabel,adminScopeLabel,adminSealLabel,adminStatusLabel,adminTradeLabel]) {
  for (const en of [true,false]) assert.equal(label('constructor',en),'constructor');
 }
});

test('W07 窮舉套用條件，所有原因與基準 canApply 等價', () => {
 for (const products of [[],[1]])
 for (const legacy of [true,false])
 for (const eligible of [true,false])
 for (const count of [undefined,...['unchecked','checked','needs_review'].map(inspection_status=>({inspection_status}))])
 for (const inventory_status of ['unknown','in_collection','loaned','sold','gifted_away','lost'])
 for (const seal_status of ['unknown','sealed','unsealed'])
 for (const used of [0,1,2,NaN]) {
  const quantity=1;
  const c={inventory_status,seal_status};
  const original=products.length>0&&!legacy&&eligible&&count?.inspection_status==='checked'&&c.inventory_status==='in_collection'&&c.seal_status!=='sealed'&&used<quantity;
  assert.equal(sleeveApplyReasons(products,legacy,eligible,count,c,used,quantity).length===0,original);
 }
 assert.deepEqual(sleeveApplyReasons([],true,false,undefined,{inventory_status:'loaned',seal_status:'sealed'},1,1),
  ['product','legacy','component','count','inventory','sealed','applied']);
});

test('W04 進度讀取失敗及逾時回傳 undefined', async t => {
 const failing = {prepare:()=>({bind:()=>null}),batch:async()=>{throw new Error('fixture');}} as unknown as D1Database;
 assert.equal(await readCollectionProgress(failing,1,'production'),undefined);
 t.mock.timers.enable({apis:['setTimeout']});
 const pending = readCollectionProgress({prepare:failing.prepare,batch:()=>new Promise(()=>{})} as unknown as D1Database,1,'production');
 t.mock.timers.tick(8000);
 assert.equal(await pending,undefined);
});

async function baselinePreview() {
 // Resolve the original source in memory. Git remains read-only and the fixture is shared.
 const baseline = new Map<string,string>();
 const changed = execFileSync('git',['diff','--name-only','--diff-filter=M','588c7ae','--','src'],{encoding:'utf8'}).trim().split(/\r?\n/).filter(Boolean);
 for (const filename of changed) {
  baseline.set(filename,execFileSync('git',['show','588c7ae:'+filename],{encoding:'utf8'}));
 }
 const helper = readFileSync('tests/helpers/admin-dashboard-preview.ts','utf8');
 const source = helper.replaceAll("await readFile(args.path, 'utf8')","await readBaseline(args.path)")
  .replace("builder.onLoad({ filter: /\\.css$/ }", "builder.onLoad({ filter: /\\.ts$/ }, args => ({contents:readBaseline(args.path),loader:'ts'}));\n                builder.onLoad({ filter: /\\.css$/ }");
 const bundled = await build({
  stdin:{contents:source,resolveDir:'tests/helpers',loader:'ts'},bundle:true,write:false,platform:'node',format:'cjs',packages:'external',
  define:{'import.meta.url':JSON.stringify(new URL('./helpers/admin-dashboard-preview.ts',import.meta.url).href)},
 });
 const loaded={exports:{} as {dashboardPreview:typeof dashboardPreview}};
 const readBaseline = (path:string) => baseline.get(relative(process.cwd(),path).replaceAll('\\','/')) ?? readFileSync(path,'utf8');
 new Function('require','module','exports','readBaseline',bundled.outputFiles[0].text)(
  createRequire(import.meta.url),loaded,loaded.exports,readBaseline,
 );
 return loaded.exports.dashboardPreview;
}

test('W04/W05/W08/W11 本機 D1 索引、去重、五頁一致性與基準讀取量', async t => {
 const {db,dispose}=await isolatedNotBggD1();
 try {
  await migrateIsolatedD1(db);
  const seed = [
   "INSERT INTO v2_collection_items(id,display_name,record_scope) VALUES (1,'One','production'),(2,'Three','production'),(3,'Fifteen','production'),(4,'Large','production'),(5,'Archived','production'),(6,'Test','test')",
   "INSERT INTO v2_collection_management(collection_item_id,archived_at) VALUES (5,'2026-12-01')",
   "INSERT INTO v2_sleeve_sizes(id,width_tenth_mm,height_tenth_mm) VALUES (1,630,880)",
  ];
  for (const [id,copies,components] of [[1,1,2],[2,3,2],[3,15,2],[4,3,100]]) {
   for (let index=1;index<=copies;index++) {
    const seal=id===3&&index<=10?'sealed':'unsealed';
    seed.push(`INSERT INTO v2_owned_copies(id,collection_item_id,seal_status) VALUES (${id*100+index},${id},'${seal}')`);
   }
   for(let index=1;index<=components;index++) {
    const definition=id*200+index;
    seed.push(`INSERT INTO v2_component_definitions(id,collection_item_id,component_name,physical_creation_token)
     VALUES (${definition},${id},'Fixture ${index}','wf1b-${definition}')`);
   }
   // Leave the final applicable definition unchecked on every open copy.
   seed.push(`INSERT INTO v2_copy_components(owned_copy_id,component_definition_id,actual_quantity,inspection_status,counted_on)
    SELECT c.id,d.id,1,'checked','2020-01-01' FROM v2_owned_copies c CROSS JOIN v2_component_definitions d
    WHERE c.collection_item_id=${id} AND c.seal_status='unsealed'
    AND d.collection_item_id=${id} AND d.id<${id*200+components}`);
  }
  seed.push(
   "INSERT INTO v2_purchase_orders(id,status,item_subtotal_minor) VALUES (1,'open',10),(2,'paid',10),(3,'partially_received',10),(4,'completed',10),(5,'cancelled',10)",
   "INSERT INTO v2_purchase_order_lines(purchase_order_id,line_number,description,collection_item_id) VALUES (1,1,'Fixture',1)",
   "INSERT INTO v2_purchase_allocations(purchase_order_id,collection_item_id,allocated_minor) VALUES (1,1,10),(2,1,10),(5,1,10)",
   "INSERT INTO v2_purchase_allocations(purchase_order_id,owned_copy_id,allocated_minor) VALUES (3,101,10)",
   "INSERT INTO v2_purchase_allocations(purchase_order_id,collection_item_id,allocated_minor) VALUES (4,2,10)",
  );
  await db.batch(seed.map(sql=>db.prepare(sql)));
  for (const sql of collectionProgressSql) {
   const result=await db.prepare('EXPLAIN QUERY PLAN '+sql).bind(4,'production').all<{detail:string}>();
   const details=result.results.map(row=>row.detail);
   assert(!details.some(detail=>/^SCAN (?:a|c|d|e|k|l|o|m|v2_\w+)(?:\s|$)/.test(detail)),details.join(' | '));
  }
  assert.equal((await readCollectionProgress(db,1,'production'))?.purchases,3);
  assert.equal(await readCollectionProgress(db,6,'production'),null);
  assert.equal(await readCollectionProgress(db,5,'production'),null);
  assert.equal((await readCollectionProgress(db,6,'test'))?.status,'unknown');
  const costs=await db.prepare(`SELECT status,status IN ${purchaseCostStatusSql} AS included FROM v2_purchase_orders`).all<{status:string;included:number}>();
  assert.equal(costs.results.length,5);
  for (const row of costs.results) assert.equal(Boolean(row.included),purchaseCountsTowardCost(row.status));
  const actualCosts=(await readPurchases(db,new URLSearchParams())).costs;
  assert.deepEqual(actualCosts.map(row=>[row.collection_item_id,row.allocated_minor]),[[1,20],[2,10]]);

  let rowsRead=0, classify=0;
  const track = (result:D1Result) => { rowsRead+=result.meta.rows_read; return result; };
  const raw = new WeakMap<D1PreparedStatement,D1PreparedStatement>();
  const wrap = (statement:D1PreparedStatement):D1PreparedStatement => {
   const result = {
    bind:(...values:unknown[])=>wrap(statement.bind(...values)),
    all:async()=>track(await statement.all()),
    first:async(column?:string)=>{
     const row=track(await statement.all()).results[0] as Record<string,unknown>|undefined;
     return (column ? row?.[column] : row) ?? null;
    },
   } as D1PreparedStatement;
   raw.set(result,statement);
   return result;
  };
  let failProgress=false;
  const measured = {
   prepare(sql:string) {
    if (sql.includes('WITH evidence(kind, payload)')) classify++;
    if (failProgress && sql===collectionProgressSql[0]) throw new Error('Synthetic progress read failure');
    return wrap(db.prepare(sql));
   },
   async batch(statements:D1PreparedStatement[]) {
    const results=await db.batch(statements.map(statement=>raw.get(statement)!));
    return results.map(track);
   },
  };
  const fixture=await accessFixture();
  const headers={'Cf-Access-Jwt-Assertion':await fixture.token()};
  const bindings={...fixture.bindings,DB:measured};
  const before=await (await baselinePreview())(bindings);
  const after=await dashboardPreview(bindings);
  const tabs=['','/copies','/components','/sleeves','/purchases'];
  const request=(id:number,tab:string,query='')=>new Request('http://localhost/admin/collection/'+id+tab+query,{headers});
  for (const id of [1,2,3,4]) {
   let stages:string[]|undefined;
   for (const tab of tabs) {
    rowsRead=classify=0;
    const previous=await before(request(id,tab));
    const baseline=rowsRead, previousClassify=classify;
    rowsRead=classify=0;
    const current=await after(request(id,tab));
    t.diagnostic(`rows_read ${id} ${tab||'/details'} ${baseline} ${rowsRead} ${rowsRead-baseline}`);
    assert.equal(current.status,previous.status);
    assert.equal(classify,previousClassify);
    if(tab==='/components') assert.equal(classify,1);
    const html=await current.text();
    const currentStages=html.match(/data-stage="[^"]+" data-state="[^"]+"|data-progress-primary="[^"]+"/g)??[];
    assert.equal(currentStages.length,8);
    if (stages) assert.deepEqual(currentStages,stages);
    stages=currentStages;
    if(id===3) {
     assert.match(html,/目前顯示 10／15 份/);
     assert.match(html,/components\?scope=production&amp;lang=zh-TW&amp;copy=311/);
    }
   }
  }
  for (const tab of tabs) {
   for (const id of [5,6,9999]) {
    assert.doesNotMatch(await (await after(request(id,tab))).text(),/data-collection-progress/);
   }
   assert.match(await (await after(request(6,tab,'?scope=test'))).text(),/data-collection-progress/);
   failProgress=true;
   const failed=await after(request(1,tab));
   const previous=await before(request(1,tab));
   assert.equal(failed.status,previous.status);
   assert.match(await failed.text(),/收藏進度無法取得/);
   failProgress=false;
  }
 } finally { await dispose(); }
});

test('Q279 已收藏的判定與收藏頁首一致，含 notes.owned 覆寫', async () => {
 const {db,dispose}=await isolatedNotBggD1();
 try {
  await migrateIsolatedD1(db);
  const statuses=['owned','preordered','wishlist','not_owned','sold','gifted_away','unknown'];
  const notes=[null,'{"owned":true}','{"owned":false}','{"owned":1}','{}','not json'];
  const rows=statuses.flatMap(status=>notes.map(note=>[status,note] as const));
  await db.batch(rows.map(([status,note],index)=>db.prepare(`INSERT INTO v2_collection_items
   (id,display_name,record_scope,acquisition_status,notes) VALUES (?,'Fixture','production',?,?)`).bind(index+1,status,note)));
  for (const [index,[status,note]] of rows.entries()) {
   const header=await readCollectionHeader(db,index+1,'production');
   const progress=await readCollectionProgress(db,index+1,'production');
   assert(header&&progress);
   assert.equal(progress.owned,header.owned===1,status+' '+note);
   assert.equal(progress.status,status);
  }
 } finally { await dispose(); }
});

// The grouped query this replaced; kept only to prove the results did not change.
const groupedCheckedSql=`WITH target AS (SELECT c.id FROM v2_collection_items c
 LEFT JOIN v2_collection_management m ON m.collection_item_id=c.id
 WHERE c.id=? AND c.record_scope=? AND m.archived_at IS NULL)
 SELECT k.owned_copy_id,count(*) AS total
 FROM v2_owned_copies c CROSS JOIN v2_copy_components k ON k.owned_copy_id=c.id
 WHERE c.collection_item_id IN (SELECT id FROM target) AND c.inventory_status='in_collection'
 AND +k.component_definition_id IN (SELECT id FROM v2_component_definitions
  WHERE collection_item_id IN (SELECT id FROM target) AND physical_creation_token IS NOT NULL)
 AND k.inspection_status='checked' GROUP BY k.owned_copy_id`;

test('清點查詢改寫與原分組查詢結果相同，讀取量不因副本數重複掃描組件', async t => {
 const {db,dispose}=await isolatedNotBggD1();
 try {
  await migrateIsolatedD1(db);
  const cases=[[1,1,20],[2,1,100],[3,3,100],[4,15,100],[5,6,30]] as const;
  const seed:string[]=[];
  for (const [id,copies,components] of cases) {
   seed.push(`INSERT INTO v2_collection_items(id,display_name,record_scope) VALUES (${id},'Case ${id}','production')`);
   for (let n=1;n<=copies;n++) {
    // Case 5 mixes held, historical and unknown copies, unmanaged components and unchecked counts.
    const status=id===5?['in_collection','loaned','sold','gifted_away','lost','unknown'][n-1]:'in_collection';
    seed.push(`INSERT INTO v2_owned_copies(id,collection_item_id,seal_status,inventory_status) VALUES (${id*100+n},${id},'unsealed','${status}')`);
   }
   if (id===5) seed.push("INSERT INTO v2_owned_copies(id,collection_item_id,seal_status) VALUES (590,5,'unsealed'),(591,5,'unsealed')");
   seed.push(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<${components})
    INSERT INTO v2_component_definitions(id,collection_item_id,component_name,physical_creation_token)
    SELECT ${id*1000}+i,${id},'Fixture '||i,CASE WHEN ${id}=5 AND i%5=0 THEN NULL ELSE 'case-${id}-'||i END FROM n`);
   seed.push(`INSERT INTO v2_copy_components(owned_copy_id,component_definition_id,actual_quantity,inspection_status,counted_on)
    SELECT c.id,d.id,1,CASE WHEN ${id}=5 AND (d.id+c.id)%4=0 THEN 'needs_review' ELSE 'checked' END,'2020-01-01'
    FROM v2_owned_copies c CROSS JOIN v2_component_definitions d
    WHERE c.collection_item_id=${id} AND d.collection_item_id=${id} AND d.id<${id*1000+components} AND c.id<>591`);
  }
  seed.push("INSERT INTO v2_collection_items(id,display_name,record_scope) VALUES (6,'Empty','production')");
  for (const sql of seed) await db.prepare(sql).run();
  const checkedSql=collectionProgressSql[4];
  const reads:Record<number,number>={};
  for (const id of [1,2,3,4,5,6]) {
   const before=await db.prepare(groupedCheckedSql).bind(id,'production').all<{owned_copy_id:number;total:number}>();
   const after=await db.prepare(checkedSql).bind(id,'production').all<{owned_copy_id:number;total:number}>();
   const totals=(rows:{owned_copy_id:number;total:number}[])=>Object.fromEntries(rows.filter(row=>row.total).map(row=>[row.owned_copy_id,row.total]));
   assert.deepEqual(totals(after.results),totals(before.results),'case '+id);
   const all=await db.batch(collectionProgressSql.map(sql=>db.prepare(sql).bind(id,'production')));
   reads[id]=after.meta.rows_read;
   t.diagnostic(`case ${id}: counts ${before.meta.rows_read} -> ${after.meta.rows_read}; whole progress ${all.reduce((sum,row)=>sum+row.meta.rows_read,0)}`);
   const plan=await db.prepare('EXPLAIN QUERY PLAN '+checkedSql).bind(id,'production').all<{detail:string}>();
   const details=plan.results.map(row=>row.detail).join(' | ');
   assert.match(details,/SEARCH k USING INDEX sqlite_autoindex_v2_copy_components_1 \(owned_copy_id=\?\)/);
   assert.doesNotMatch(details,/SCAN (?:c|k|m|v2_)|TEMP B-TREE/);
   if (id===4) t.diagnostic(details);
  }
  // 99 counts per copy; rescanning the 100 definitions for every copy would add about 200 rows each.
  assert((reads[4]-reads[3])/12<110,`rows per added copy: ${(reads[4]-reads[3])/12}`);
 } finally { await dispose(); }
});
