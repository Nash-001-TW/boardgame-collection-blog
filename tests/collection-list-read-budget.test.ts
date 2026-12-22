import assert from 'node:assert/strict';
import test from 'node:test';
import { CollectionV2Writer } from '../src/lib/collection-v2-management';
import { getGames } from '../src/lib/games';
import { isolatedNotBggD1, migrateIsolatedD1 } from './helpers/notbgg-local-d1';

const options = {view:'records', query:'', source:null, status:null, archive:null, page:1, limit:20, sort:'updated', tab:'all', players:null};
const collections = 400;

// LIST-READ: D1 bills every row a scan touches. The list used to read about 26 rows per collection on
// every load and send the whole static registry; covers and links now belong to the visible page only.
test('the numbered list reads a few rows per collection and keeps the static registry in the Worker', async t => {
 const {db, dispose} = await isolatedNotBggD1();
 t.after(dispose);
 await migrateIsolatedD1(db);
 const games = getGames().filter(game => game.bgg).slice(0, collections);
 assert.equal(games.length, collections);
 const cached = JSON.stringify({thumbnail:'https://example.invalid/cached.webp', minPlayers:20, maxPlayers:20});
 const rows = JSON.stringify(games.map((game, index) => ({id:index + 1, bgg:game.bggId, name:game.name})));
 const from = `FROM json_each(?)`, field = (name: string) => `json_extract(value,'$.${name}')`;
 await db.batch([
  db.prepare(`INSERT INTO v2_games(id,bgg_id,primary_name) SELECT ${field('id')},${field('bgg')},${field('name')} ${from}`).bind(rows),
  db.prepare(`INSERT INTO v2_collection_items(id,game_id,display_name) SELECT ${field('id')},${field('id')},${field('name')} ${from}`).bind(rows),
  // Every fourth game has a successful D1 cache; the others use the static registry.
  db.prepare(`INSERT INTO bgg_games(bgg_id,name,last_success_at,cache_json)
   SELECT ${field('bgg')},${field('name')},'2026-12-01',? FROM json_each(?) WHERE ${field('id')}%4=0`).bind(cached, rows),
 ]);

 let reads = 0, sent = 0;
 const measure = (statement: D1PreparedStatement): D1PreparedStatement => ({
  bind: (...args: unknown[]) => { sent = Math.max(sent, JSON.stringify(args).length); return measure(statement.bind(...args)); },
  all: async () => { const result = await statement.all(); reads = result.meta.rows_read; return result; },
  first: () => statement.first(),
 }) as unknown as D1PreparedStatement;
 const repo = new CollectionV2Writer({prepare: (sql: string) => measure(db.prepare(sql))} as unknown as D1Database);
 const read = async (extra: object) => {
  reads = 0;
  const {list} = await repo.listNumbered('production', {...options, ...extra});
  assert.ok(list);
  t.diagnostic(`${JSON.stringify(extra)}: ${list.total} matches, rows_read ${reads}`);
  return {list, items: list.groups.flatMap(group => group.items), reads};
 };

 for (const extra of [{}, {sort:'name'}, {archive:'active'}, {view:'grouped'}]) {
  assert.ok((await read(extra)).reads <= collections * 10, JSON.stringify(extra));
 }
 for (const extra of [{query:'no such collection'}, {tab:'preordered'}]) {
  assert.ok((await read(extra)).reads <= collections * 5, JSON.stringify(extra));
 }
 assert.ok(sent < 10_000, `list request binds ${sent} characters`);

 const range = (index: number): [unknown, unknown] => (index + 1) % 4 === 0 ? [20, 20]
  : [games[index].bgg!.minPlayers, games[index].bgg!.maxPlayers];
 for (const players of [1, 5, 20]) {
  const expected = games.map((_, index) => index + 1).filter(id => {
   const [min, max] = range(id - 1);
   return typeof min === 'number' && typeof max === 'number' && min > 0 && min <= players && max >= players;
  });
  const {list, items} = await read({players, sort:'id', limit:100});
  assert.equal(list.total, expected.length);
  assert.deepEqual(items.map(item => item.id), expected.slice(0, 100));
  for (const item of items) assert.deepEqual([item.min_players, item.max_players], range(item.id - 1));
 }
});
