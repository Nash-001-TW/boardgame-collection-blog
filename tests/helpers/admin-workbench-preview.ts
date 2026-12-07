import { r01Fixture } from './admin-dashboard-preview';
import { sqliteD1 } from './sqlite-d1';

export function workbenchPreviewFixture(count: number, state: string) {
 const { sqlite } = r01Fixture('empty');
 const insert = sqlite.prepare("INSERT INTO v2_collection_items(display_name,acquisition_status) VALUES (?,'owned')");
 for (let i = 1; i <= count; i++) insert.run('桌遊 / Game ' + i);
 if (state === 'normal' && count >= 6) sqlite.exec(`
  INSERT INTO v2_owned_copies(id,collection_item_id,seal_status,copy_label) VALUES
   (1,1,'unknown','Deluxe'),(2,2,'unsealed','Standard');
  INSERT INTO v2_component_definitions(collection_item_id,component_name,physical_creation_token)
   VALUES(2,'Cards','wf4a-preview');
  INSERT INTO v2_collection_items(id,display_name,acquisition_status) VALUES
   (101,'預購桌遊 / Preorder game','preordered'),(102,'借出的桌遊 / Loaned game','owned');
  INSERT INTO v2_owned_copies(id,collection_item_id,inventory_status,copy_label) VALUES
   (3,102,'loaned','Family copy');
  INSERT INTO v2_purchase_orders(id,currency_code,item_subtotal_minor,status) VALUES (1,'TWD',12000,'paid');
  INSERT INTO bgg_games(bgg_id,name,sync_status) VALUES(1,'Synthetic failure','failed');
 `);
 if (state === 'long-deliveries') {
  const preorder = sqlite.prepare("INSERT INTO v2_collection_items(display_name, acquisition_status) VALUES (?, 'preordered')");
  for (let i = 1; i <= 6; i++) {
   preorder.run('跨越好幾個地區的桌遊收藏測試名稱 / An extended board game title for the delivery queue ' + i);
  }
 }
 if (state === 'counts' || state === 'summary-failure') sqlite.exec(`
  INSERT INTO v2_owned_copies(collection_item_id,seal_status)
   SELECT id,'unknown' FROM v2_collection_items;
 `);
 if (state === 'normal' && count >= 6) sqlite.exec(`
  INSERT INTO v2_owned_copies(collection_item_id,seal_status)
   SELECT id,'unknown' FROM v2_collection_items WHERE id BETWEEN 3 AND 6;
 `);
 const db = sqliteD1(sqlite);
 const batch = db.batch.bind(db);
 db.batch = statements => {
  if (state === 'failure' && statements.length === 10) return Promise.reject(new Error('Synthetic workbench failure'));
  return batch(statements);
 };
 const prepare = db.prepare.bind(db);
 db.prepare = sql => {
  if (state === 'summary-failure' && sql.includes('WITH imported AS')) throw new Error('Synthetic summary failure');
  return prepare(sql);
 };
 return { sqlite, db };
}
