import assert from 'node:assert/strict';
import test from 'node:test';
import { readAdminWorkbench, workbenchSql } from '../src/lib/admin-workbench.ts';
import { readAdminDashboardSummary } from '../src/lib/admin-dashboard-summary.ts';
import { evaluateCollectionProgress, readCollectionProgress, type ProgressAction } from '../src/lib/collection-progress.ts';
import { CollectionV2Writer } from '../src/lib/collection-v2-management.ts';
import { collectionProgressHref } from '../src/lib/collection-progress-links.ts';
import { isolatedNotBggD1, migrateIsolatedD1 } from './helpers/notbgg-local-d1.ts';
import { accessFixture } from './helpers/notbgg-access-fixture.ts';
import { dashboardPreview, r01Fixture } from './helpers/admin-dashboard-preview.ts';
import { sqliteD1 } from './helpers/sqlite-d1.ts';

test('B01 and W01–W06 progress parity, collection boundaries, ordering, links and Taipei loan dates', async t => {
 const {sqlite} = r01Fixture('empty');
 t.after(() => sqlite.close());
 t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-04T16:01:00Z') });
 sqlite.exec(`
  INSERT INTO v2_collection_items(id,display_name,acquisition_status,record_scope,updated_at,counting_mode) VALUES
   (1,'Seal and sleeves','owned','production','2026-12-01','required'),
   (2,'Missing copy','owned','production','2026-12-02','required'),
   (3,'Archive','owned','production','2026-12-01','required'),
   (4,'Test','owned','test','2026-12-01','required'),
   (5,'New preorder','preordered','production','2026-12-02','required'),
   (6,'Old preorder','preordered','production','2026-12-01','required'),
   (7,'Loan','owned','production','2026-12-01','required'),
   (8,'Sold','sold','production','2026-12-01','required'),
   (9,'Unknown','unknown','production','2026-12-02','required'),
   (10,'No count','owned','production','2026-12-01','not_required'),
   (11,'Old sleeves','owned','production','2026-12-01','required');
  INSERT INTO v2_collection_management(collection_item_id,archived_at) VALUES(3,'2026-12-01');
  INSERT INTO v2_owned_copies(id,collection_item_id,copy_label,inventory_status,seal_status) VALUES
   (1,1,'Small','in_collection','unsealed'),(2,1,NULL,'in_collection','unknown'),
   (3,1,NULL,'in_collection','sealed'),(7,7,'First','loaned','unsealed'),
   (8,8,NULL,'sold','unsealed'),(10,10,NULL,'in_collection','unsealed'),
   (11,11,NULL,'in_collection','unsealed'),(12,7,NULL,'loaned','unknown');
  INSERT INTO v2_component_definitions(id,collection_item_id,component_name,physical_creation_token)
   VALUES(1,1,'One','wf4a-1'),(2,1,'Two','wf4a-2'),(3,10,'Other','wf4a-3');
  INSERT INTO v2_sleeve_sizes(id,width_tenth_mm,height_tenth_mm) VALUES(1,630,880);
  INSERT INTO v2_sleeve_requirements(collection_item_id,size_id,quantity_sheets) VALUES(1,1,30),(11,1,30);
  DROP TRIGGER v2_copy_inventory_events_insert;
  INSERT INTO v2_copy_inventory_events(copy_id,collection_id,seq,from_status,to_status,occurred_on,recorded_at,counterparty,note,actor,request_key,request_hash) VALUES
   (7,7,1,'in_collection','loaned','2026-11-01',1,'private fixture','private fixture','fixture','1','1'),
   (7,7,2,'loaned','in_collection','2026-11-02',2,NULL,NULL,'fixture','2','2'),
   (7,7,3,'in_collection','loaned','2026-12-05',3,NULL,NULL,'fixture','3','3');
  -- Model a malformed legacy check using only the disposable database.
  DROP TRIGGER d1_generation_count_insert;
  INSERT INTO v2_copy_components(owned_copy_id,component_definition_id,actual_quantity,inspection_status,counted_on)
   VALUES(1,3,1,'checked','2026-12-01'),(1,2,1,'checked','2026-12-01');
  DROP TRIGGER v2_component_applicability_event_admit;
  INSERT INTO v2_component_applicability_events(copy_id,definition_id,collection_id,revision,
   before_not_applicable,after_not_applicable,actor,origin,before_generation)
   SELECT 1,2,1,1,0,1,'fixture','change',generation FROM d1_quantity_collection_generation WHERE collection_id=1;
  INSERT INTO v2_sleeve_products(id,size_id,product_name,sheets_per_pack) VALUES(1,1,'Fixture',100);
  INSERT INTO v2_sleeve_inventory_transactions(id,product_id,transaction_type,transaction_date,quantity_sheets,collection_item_id,owned_copy_id)
   VALUES(1,1,'OPENING_BALANCE','2026-12-01',100,NULL,NULL),(2,1,'USE','2026-12-01',-5,11,11);
  INSERT INTO v2_sleeve_applications(owned_copy_id,inventory_transaction_id,quantity_sheets) VALUES(11,2,5);
 `);
 sqlite.exec(`
  INSERT INTO v2_collection_items(id,display_name,acquisition_status,notes) VALUES
   (12,'Owned override false','owned','{"owned":false}'),
   (13,'Wishlist','wishlist','{"owned":false}'),
   (14,'Wishlist override true','wishlist','{"owned":true}'),
   (15,'Gifted','gifted_away','{}'),
   (16,'Not owned','not_owned','{}'),
   (17,'Owned with sold copy','owned','{}'),
   (18,'Owned flag outside 0 and 1','owned','{"owned":2}');
  INSERT INTO v2_owned_copies(collection_item_id,inventory_status) VALUES (17,'sold');
 `);
 const db = sqliteD1(sqlite);
 const workbench = await readAdminWorkbench(db);
 assert.ok(workbench);
 type Item = NonNullable<Awaited<ReturnType<typeof readAdminWorkbench>>>['collections']['items'][number];
 const missingIds: number[] = [];
 for (const id of [1,2,5,6,7,8,9,10,11,12,13,14,15,16,17,18]) {
  const data = await readCollectionProgress(db,id,'production');
  assert.ok(data);
  const expected = evaluateCollectionProgress(data);
  const stages = expected.steps.filter(step => step.state === 'required').map(step => step.stage);
  const actual: Item | undefined = workbench.collections.items.find(item => item.collection_item_id === id);
  if (stages[0] === 'copy') {
   missingIds.push(id);
   assert.equal(actual, undefined);
  } else if (stages.length) {
   assert.deepEqual(actual?.stages, stages);
   assert.deepEqual(actual?.primary, expected.primary);
  } else assert.equal(actual, undefined);
 }
 assert.deepEqual(missingIds, [2,9,14,17]);
 assert.equal(workbench.collections.missingCopies, missingIds.length);
 const listOptions = {view:'records', query:'', source:null, status:null, archive:'active',
  page:1, limit:20, sort:'id', tab:'all', players:null, copies:'missing'};
 const workbenchIds: number[] = [];
 for (const row of sqlite.prepare('SELECT id FROM v2_collection_items ORDER BY id').all()) {
  // Isolate the candidate in the unchanged batch so its aggregate count identifies its classification.
  const singleCandidate = {
   ...db,
   async batch<T>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    const results = await db.batch<T>(statements);
    results[0].results = results[0].results.filter(candidate =>
     (candidate as {collection_item_id: number}).collection_item_id === row.id);
    return results;
   },
  } as D1Database;
  const single = await readAdminWorkbench(singleCandidate);
  assert.ok(single);
  if (single.collections.missingCopies) workbenchIds.push(Number(row.id));
 }
 assert.deepEqual(workbenchIds, missingIds);
 const list = await new CollectionV2Writer(db).listNumbered('production', listOptions);
 assert.deepEqual(list.list?.groups.flatMap(group => group.items.map(item => item.id)), workbenchIds);
 assert.deepEqual(workbench.collections.items.map(item => item.collection_item_id), [1]);
 assert.deepEqual(workbench.collections.items.find(item => item.collection_item_id === 1)?.stages, ['seal','count','sleeve']);
 const {results: checked} = await db.prepare(workbenchSql[4]).all<{owned_copy_id:number;total:number}>();
 assert.equal(checked.find(row => row.owned_copy_id === 1)?.total, 1);
 assert.deepEqual(workbench.deliveries.preorders.map(row=>row.collection_item_id),[6,5]);
 assert.deepEqual(workbench.deliveries.loans.map(row=>[row.copy_id,row.loaned_on,row.days]),[[7,'2026-12-05',0],[12,null,null]]);
 assert.doesNotMatch(JSON.stringify(workbench), /counterparty|note|private fixture/);
 for (const lang of ['zh-TW','en']) {
  const action: ProgressAction = workbench.collections.items[0].primary;
  assert.equal(collectionProgressHref('1','production',lang,action), `/admin/collection/1/components?scope=production&lang=${lang}&copy=1`);
  assert.equal(collectionProgressHref('6','production',lang,{kind:'arrival'}), `/admin/purchases/arrival?collection=6&lang=${lang}`);
 }
});

test('W07 workbench caps both lists at 50 with full totals', async t => {
 for (const size of [0,5,6,50,51]) {
  const {sqlite} = r01Fixture('empty');
  t.after(() => sqlite.close());
  const db = sqliteD1(sqlite);
  const insert = sqlite.prepare("INSERT INTO v2_collection_items(display_name,acquisition_status) VALUES (?,?)");
  for (let i=0; i<size; i++) { insert.run('Owned '+i,'owned'); insert.run('Preorder '+i,'preordered'); }
  sqlite.exec(`
   INSERT INTO v2_owned_copies(collection_item_id,seal_status)
    SELECT id,'unknown' FROM v2_collection_items WHERE acquisition_status='owned';
   INSERT INTO v2_collection_items(display_name,acquisition_status)
    SELECT 'Missing '||id,'owned' FROM v2_collection_items WHERE acquisition_status='owned';
  `);
  const data = await readAdminWorkbench(db);
  assert.ok(data);
  assert.equal(data.collections.missingCopies,size);
  assert.equal(data.collections.total,size);
  assert.deepEqual(data.collections.items.map(item => item.collection_item_id),
   Array.from({length:Math.min(50,size)}, (_, i) => (size-i)*2-1));
  assert.equal(data.collections.items.length,Math.min(50,size));
  assert.equal(data.deliveries.total,size);
  assert.equal(data.deliveries.preorders.length,Math.min(50,size));
 }
});

test('W08 closes failed, incomplete and timed-out workbench batches', async t => {
 const prepare = () => ({} as D1PreparedStatement);
 const error = t.mock.method(console,'error',()=>{});
 assert.equal(await readAdminWorkbench({prepare,batch:async()=>{throw new TypeError('private');}} as unknown as D1Database),undefined);
 assert.equal(await readAdminWorkbench({prepare,batch:async()=>[]} as unknown as D1Database),undefined);
 assert.equal(await readAdminWorkbench({prepare,batch:async()=>Array(10).fill({success:false,results:[]})} as unknown as D1Database),undefined);
 t.mock.timers.enable({apis:['setTimeout']});
 const timed = readAdminWorkbench({prepare,batch:()=>new Promise(()=>{})} as unknown as D1Database);
 t.mock.timers.tick(8000);
 assert.equal(await timed,undefined);
 assert.deepEqual(error.mock.calls.map(call=>call.arguments[1]),['TypeError','Error','Error','TimeoutError']);
});

async function seedBudget(db:D1Database, size:number) {
 const owners = size === 300 ? 200 : 15;
 const statements = [
  `WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<${size})
   INSERT INTO v2_collection_items(id,display_name,acquisition_status)
   SELECT i,'Game '||i,CASE WHEN i>${size}-15 THEN 'preordered' ELSE 'owned' END FROM n`,
  `WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<${size+100})
   INSERT INTO v2_owned_copies(id,collection_item_id,inventory_status,seal_status)
   SELECT i,(i-1)%${owners}+1,CASE WHEN i<=20 THEN 'loaned' ELSE 'in_collection' END,'unsealed' FROM n`,
  `WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<${size*10})
   INSERT INTO v2_component_definitions(id,collection_item_id,component_name,physical_creation_token)
   SELECT i,(i-1)%${owners}+1,'Definition '||i,'wf4a-budget-'||i FROM n`,
  `INSERT INTO v2_copy_components(owned_copy_id,component_definition_id,inspection_status,actual_quantity,counted_on)
   SELECT c.id,d.id,'checked',1,'2026-12-04'
   FROM v2_owned_copies c JOIN v2_component_definitions d ON d.collection_item_id=c.collection_item_id`,
  "INSERT INTO v2_sleeve_sizes(id,width_tenth_mm,height_tenth_mm) VALUES(1,630,880)",
  "INSERT INTO v2_sleeve_requirements(collection_item_id,size_id,quantity_sheets) SELECT id,1,30 FROM v2_collection_items",
 ];
 await db.batch(statements.map(sql=>db.prepare(sql)));
}

test('W09 Miniflare rows_read budget and constant statement count', async t => {
 for (const size of [30,300]) {
  const {db,dispose} = await isolatedNotBggD1();
  try {
   await migrateIsolatedD1(db);
   await seedBudget(db,size);
   let reads=0;
   const batches:number[]=[];
   const account=(result:D1Result) => {
    assert.ok(result.success);
    assert.ok(Number.isSafeInteger(result.meta.rows_read));
    reads+=result.meta.rows_read;
   };
   function track(statement:D1PreparedStatement):D1PreparedStatement {
    return new Proxy(statement,{get(target,key,receiver){
     if(key==='bind') return (...args:unknown[])=>track(target.bind(...args));
     if(key==='all'||key==='first') return async(column?:string)=>{
      const result=await target.all();
      account(result);
      const first=result.results[0];
      return key==='all' ? result : column ? (first as Record<string,unknown>)?.[column] ?? null : first ?? null;
     };
     return Reflect.get(target,key,receiver);
    }});
   }
   const measured={
    prepare:(sql:string)=>track(db.prepare(sql)),
    batch:async(statements:D1PreparedStatement[])=>{
     batches.push(statements.length);
     const results=await db.batch(statements);
     t.diagnostic(`batch ${statements.length} reads: ${results.map(result=>result.meta.rows_read).join(', ')}`);
     results.forEach(account);
     return results;
    },
   } as D1Database;
   const summary=await readAdminDashboardSummary(measured);
   assert.ok(Object.values(summary).every(Boolean));
   if (size === 300) {
    assert.equal(await db.prepare('SELECT count(*) FROM v2_component_definitions').first<number>('count(*)'),3000);
    assert.equal(summary.collection?.total,300);
    assert.equal(summary.sleeves?.requirements,300);
    assert.equal((await db.prepare('SELECT count(*) FROM v2_owned_copies').first<number>('count(*)')),400);
   }
   const before=reads;
   batches.length=0;
   const workbench=await readAdminWorkbench(measured);
   assert.ok(workbench);
   assert.equal(workbench.deliveries.loanTotal,20);
   assert.equal(workbench.deliveries.preorderTotal,15);
   assert.deepEqual(batches,[10]);
   t.diagnostic(`${size} collections: ${before} -> ${reads} rows_read, workbench statements ${batches[0]}`);
   if (size === 300) {
    assert.ok(reads <= 20_000, String(reads)); // RB-Q456 ceiling; 2026-12-10 baseline 17,874 (was 29,271 before RB-Q455)
    const repo = new CollectionV2Writer(measured);
    for (const copies of [undefined, 'missing']) {
     reads = 0;
     const result = await repo.listNumbered('production', {
      view:'records', query:'', source:null, status:null, archive:'active',
      page:1, limit:20, sort:'updated', tab:'all', players:null, copies,
     });
     assert.ok(result.counts && result.list);
     t.diagnostic(`list copies=${copies ?? '(omitted)'}: ${reads} rows_read`);
    }
   }
  } finally { await dispose(); }
 }
});


test('W08 and W10 render independent failures and maintenance links in both languages', async t => {
 const {sqlite} = r01Fixture('shortage');
 t.after(() => sqlite.close());
 sqlite.exec("INSERT INTO bgg_games(bgg_id,name,sync_status) VALUES(3,'Fixture failure','failed')");
 const db = sqliteD1(sqlite);
 const batch = db.batch.bind(db);
 let failWorkbench = true;
 db.batch = statements => failWorkbench && statements.length === 10
  ? Promise.reject(new Error('Synthetic workbench failure')) : batch(statements);
 const prepare = db.prepare.bind(db);
 db.prepare = sql => !failWorkbench && sql.includes('WITH imported AS')
  ? (() => { throw new Error('Synthetic summary failure'); })() : prepare(sql);
 const auth = await accessFixture();
 t.after(auth.restore);
 const render = await dashboardPreview({...auth.bindings,DB:db});
 const token = await auth.token();
 const request = (lang:string) => render(new Request('http://localhost/admin?lang='+lang, {
  headers:{'Cf-Access-Jwt-Assertion':token},
 }));
 const section = (html:string,id:string) =>
  html.match(new RegExp('<section[^>]*aria-labelledby="' + id + '"[^>]*>[\\s\\S]*?</section>'))?.[0] ?? '';
 for (const [lang,unavailable] of [['zh-TW','無法取得'],['en','Unavailable']]) {
  failWorkbench = true;
  const failed = await request(lang);
  assert.equal(failed.status,200);
  const html = await failed.text();
  assert.doesNotMatch(html,/aria-labelledby="pending-work"|class="admin-kit-alert/);
  for (const group of ['collections','deliveries']) {
   const body=section(html,'workbench-'+group);
   assert.ok(body.includes(unavailable));
   assert.doesNotMatch(body,/class="workbench-badge"/);
  }
  const maintenance = section(html,'workbench-maintenance');
  assert.doesNotMatch(maintenance+section(html,'workbench-purchases'),new RegExp(unavailable));
  for (const [path,query] of [['bgg','state=failed'],['sleeves','view=sizes&amp;status=shortage'],['sleeves','view=sizes&amp;status=incomplete']]) {
   const link='/admin/'+path+'?'+query;
   assert.ok(maintenance.includes(link),link);
   assert.equal(html.split(link).length-1,1,link);
  }
  failWorkbench = false;
  const opposite = await (await request(lang)).text();
  assert.ok(section(opposite,'dashboard-overview').includes(unavailable));
  assert.doesNotMatch(section(opposite,'workbench-deliveries'),new RegExp(unavailable));
  assert.match(section(opposite,'workbench-deliveries'),/href="\/admin\/purchases\/arrival/);
 }
});
