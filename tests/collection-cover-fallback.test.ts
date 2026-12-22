import assert from 'node:assert/strict';
import test from 'node:test';
import type { SQLInputValue } from 'node:sqlite';
import { collectionCover } from '../src/lib/collection-cover';
import { CollectionV2Writer, readCollectionHeader } from '../src/lib/collection-v2-management';
import { getGames } from '../src/lib/games';
import { r02Fixture } from './helpers/admin-dashboard-preview';
import { isolatedNotBggD1, migrateIsolatedD1 } from './helpers/notbgg-local-d1';

const options = {view:'records', query:'', source:null, status:null, archive:null,
 page:1, limit:20, sort:'id', tab:'all', players:null};
const key = (id: number) => '00000000-0000-4000-8000-' + String(id).padStart(12, '0');
const snapshotTables = ['v2_collection_items', 'v2_games', 'bgg_games', 'notbgg_games',
 'notbgg_game_revisions', 'v2_collection_management', 'v2_collection_game_changes',
 'v2_component_definitions', 'v2_component_photos', 'v2_component_photo_orphans', 'v2_component_photo_commands'];

test('the list and header choose the first photographed definition of each collection', async t => {
 const {db, sqlite} = r02Fixture();
 t.after(() => sqlite.close());
 sqlite.exec(`
  INSERT INTO notbgg_game_revisions(seq,revision,snapshot_json,actor) VALUES (1,2,'{}','fixture');
  UPDATE notbgg_games SET image_url='', revision=revision+1 WHERE seq=1;
  INSERT INTO v2_component_definitions(id,collection_item_id,component_name) VALUES
   (1,3,'No photo'),(2,3,'First photo'),(3,3,'Second photo'),(4,1,'Game has image'),
   (5,5,'Invalid key'),(6,5,'Later valid key'),(7,6,'Test collection'),(8,11,'Other collection photo');
 `);
 const insert = sqlite.prepare(`INSERT INTO v2_component_photos
  (definition_id,object_key,thumb_key,content_type,width,height,byte_size,is_public)
  VALUES (?, ?, ?, 'image/webp', 1, 1, 1, 0)`);
 for (const id of [3,2,4,5,6,7,8]) insert.run(id, key(id + 100), id === 5 ? 'https://example.invalid' : key(id));
 const snapshot = () => snapshotTables.map(table => sqlite.prepare('SELECT * FROM ' + table)
  .all().map(row => JSON.stringify(row)).sort());
 const before = snapshot();
 const writer = new CollectionV2Writer(db);
 const items = async (view = 'records') => (await writer.listNumbered('production', {...options, view}))
  .list!.groups.flatMap(group => group.items);
 const header = async (id: number) => (await readCollectionHeader(db, id, 'production'))!;
 assert.equal((await header(1)).image, 'https://example.invalid/cover.webp');
 assert.equal((await header(1)).component_photo, null);
 assert.equal((await header(5)).component_photo, null);
 assert.equal((await header(3)).component_photo, key(2));
 assert.equal((await header(3)).component_photo, key(2));
 for (const view of ['records', 'grouped']) {
  const rows = await items(view);
  for (const [id, expected] of [[1,null],[3,key(2)],[5,null],[10,null],[11,key(8)]] as const) {
   assert.equal(rows.find(row => row.id === id)?.component_photo, expected);
  }
 }
 assert.equal((await readCollectionHeader(db, 6, 'test'))?.component_photo, key(7));
 assert.deepEqual(snapshot(), before);

 sqlite.prepare('UPDATE v2_component_photos SET thumb_key=? WHERE definition_id=2').run(key(20));
 assert.equal((await header(3)).component_photo, key(20));
 sqlite.exec('DELETE FROM v2_component_photos WHERE definition_id=2');
 assert.equal((await header(3)).component_photo, key(3));
 sqlite.exec('DELETE FROM v2_component_definitions WHERE id=3');
 assert.equal((await header(3)).component_photo, null);
 sqlite.exec(`INSERT INTO notbgg_game_revisions(seq,revision,snapshot_json,actor) VALUES (1,3,'{}','fixture');
  UPDATE notbgg_games SET image_url='https://example.invalid/new.webp', revision=revision+1 WHERE seq=1`);
 assert.equal((await header(3)).image, 'https://example.invalid/new.webp');
 assert.equal((await items()).find(row => row.id === 3)?.component_photo, null);
});

test('only UUID v4 values can form a component photo URL', () => {
 for (const invalid of ['https://example.invalid/img', '../img', key(2).replace('4000', '5000'),
  key(2).replace('8000', '7000'), key(2) + '/original', key(2) + '?x']) {
  assert.equal(collectionCover({image:null, component_photo:invalid}, true), null);
 }
 assert.deepEqual(collectionCover({image:null, component_photo:key(2)}, false),
  {src:'/api/admin/collection/component-photos/' + key(2), label:'組件照片'});
 assert.deepEqual(collectionCover({image:'https://example.invalid/game', component_photo:key(2)}, true),
  {src:'https://example.invalid/game', label:null});
});

test('paged list and header use both indexes and report isolated D1 reads against baseline', async t => {
 const {db, sqlite} = r02Fixture();
 t.after(() => sqlite.close());
 const captured: {sql: string; args: SQLInputValue[]}[] = [];
 const prepare = db.prepare.bind(db);
 db.prepare = sql => {
  const statement = prepare(sql);
  const bind = statement.bind.bind(statement);
  statement.bind = (...args: SQLInputValue[]) => { captured.push({sql,args}); return bind(...args); };
  return statement;
 };
 for (const limit of [20,100]) await new CollectionV2Writer(db).listNumbered('production', {...options,limit});
 await readCollectionHeader(db, 1, 'production');
 assert.equal(captured.length, 5, 'two statements per list and one header statement');
 const covers = captured.filter(({sql}) => sql.includes('AS component_photo'));
 assert.equal(covers.length, 3);
 for (const {sql,args} of covers) {
  const steps = sqlite.prepare('EXPLAIN QUERY PLAN ' + sql).all(...args).map(row => row.detail).join('\n');
  assert.match(steps, /SEARCH d USING COVERING INDEX idx_v2_component_definitions_item/);
  assert.match(steps, /SEARCH photo USING INDEX idx_v2_component_photo_language/);
  t.diagnostic(steps.split('\n').filter(step => /SEARCH (d|photo) USING/.test(step)).join('; '));
 }

 const local = await isolatedNotBggD1();
 t.after(local.dispose);
 await migrateIsolatedD1(local.db);
 await local.db.batch([
  local.db.prepare(`WITH RECURSIVE ids(id) AS (SELECT 1 UNION ALL SELECT id+1 FROM ids WHERE id<120)
   INSERT INTO v2_collection_items(id,display_name) SELECT id,'Cover ' || id FROM ids`),
  local.db.prepare(`INSERT INTO v2_component_definitions(id,collection_item_id,component_name)
   SELECT id,id,'Cards' FROM v2_collection_items WHERE id % 2 = 1`),
  local.db.prepare(`INSERT INTO v2_component_photos(definition_id,object_key,thumb_key,content_type,width,height,byte_size)
   SELECT id,printf('original-%d',id),printf('00000000-0000-4000-8000-%012d',id),'image/webp',1,1,1
   FROM v2_component_definitions`),
 ]);
 const counts = captured.find(({sql}) => sql.includes('COUNT(*) AS "all"'))!;
 const countResult = await local.db.prepare(counts.sql).bind(...counts.args).all();
 t.diagnostic(`unchanged list counts statement D1 rows_read ${countResult.meta.rows_read}, duration ms ${countResult.meta.duration}`);
 for (const [index,{sql,args}] of covers.entries()) {
  // Removing the sole added projection recovers the pre-change statement and keeps the same binds.
  const baseline = sql.replace(/, CASE WHEN (?:c|f)\.id IS NOT NULL AND NULLIF\([\s\S]+?\) END AS component_photo/, '');
  assert.notEqual(baseline, sql);
  const before = await local.db.prepare(baseline).bind(...args).all();
  const after = await local.db.prepare(sql).bind(...args).all<Record<string, unknown>>();
  assert.deepEqual(after.results.map(({component_photo, ...rest}) => rest), before.results);
  assert.equal(after.meta.rows_written, 0);
  assert.ok(after.results[0].component_photo);
  t.diagnostic(`${['20','100','header'][index]} D1 rows_read ${before.meta.rows_read} -> ${after.meta.rows_read}, duration ms ${before.meta.duration} -> ${after.meta.duration}`);
 }
});

// HEADER-CPU: the header looks up the static cover itself instead of sending the whole registry to D1.
// LIST-READ: the list now does the same for its page, so both must agree and match the states below.
test('the header resolves the same covers as the list without sending the static registry', async t => {
 const {db, sqlite} = r02Fixture();
 t.after(() => sqlite.close());
 const games = getGames().filter(game => game.bgg?.thumbnail).slice(0, 8);
 const cached = 'https://example.invalid/cached.webp';
 const states: ([string | null, string | null] | null)[] = [null, [null, null], [null, JSON.stringify({thumbnail: cached})],
  ['2026-12-01', null], ['2026-12-01', JSON.stringify({thumbnail: cached})], ['2026-12-01', JSON.stringify({image: cached})],
  ['2026-12-01', '{}'], ['2026-12-01', JSON.stringify({thumbnail: '', image: cached})]];
 const photo = sqlite.prepare(`INSERT INTO v2_component_photos
  (definition_id,object_key,thumb_key,content_type,width,height,byte_size,is_public) VALUES (?, ?, ?, 'image/webp', 1, 1, 1, 0)`);
 for (const [index, state] of states.entries()) {
  const id = 5000 + index, {bggId, name} = games[index];
  sqlite.prepare('INSERT INTO v2_games(id,bgg_id,primary_name) VALUES (?,?,?)').run(id, bggId, name);
  sqlite.prepare('INSERT INTO v2_collection_items(id,game_id,display_name) VALUES (?,?,?)').run(id, id, name);
  sqlite.prepare("INSERT INTO v2_component_definitions(id,collection_item_id,component_name) VALUES (?,?,'Cards')").run(id, id);
  photo.run(id, key(id + 1000), key(id));
  if (state) sqlite.prepare('INSERT INTO bgg_games(bgg_id,name,last_success_at,cache_json) VALUES (?,?,?,?)').run(bggId, name, ...state);
 }
 const rows = (await new CollectionV2Writer(db).listNumbered('production', {...options, limit: 100}))
  .list!.groups.flatMap(group => group.items);
 let sent = 0;
 const prepare = db.prepare.bind(db);
 db.prepare = sql => {
  const statement = prepare(sql), bind = statement.bind.bind(statement);
  statement.bind = (...args: SQLInputValue[]) => { sent = JSON.stringify({sql, args}).length; return bind(...args); };
  return statement;
 };
 const pick = (row: {image?: unknown; component_photo?: unknown} | null | undefined) => [row?.image ?? null, row?.component_photo ?? null];
 for (const row of rows) assert.deepEqual(pick(await readCollectionHeader(db, row.id, 'production')), pick(row), String(row.id));
 const covers = await Promise.all(states.map(async (_, index) => pick(await readCollectionHeader(db, 5000 + index, 'production'))));
 for (const index of [0, 1, 2, 3]) assert.deepEqual(covers[index], [games[index].bgg!.thumbnail, null]);
 for (const index of [4, 5]) assert.deepEqual(covers[index], [cached, null]);
 for (const index of [6, 7]) assert.deepEqual(covers[index], [null, key(5000 + index)]);
 assert.ok(sent > 0 && sent < 10_000, `header request is ${sent} characters`);
});
