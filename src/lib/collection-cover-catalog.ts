import { eligibleCache, gameFromCache } from './bgg-d1-catalog';
import { getGames } from './games';
import { componentPhotoKey } from './collection-cover';
import { safeImage } from './notbgg-public';

// PUI-Q442: purchase rows show the collection's cover by the same rules as the set page (SET-Q410):
// the static catalog, then the eligible bgg_games cache, then the NotBGG record; only without one,
// the first language-neutral component photo (the collection list's componentPhotoSql pick).
// No BGG API call is ever made. Server-only: keeps the catalog out of client bundles.

/** Raw cover columns for the collection item whose id is the SQL expression `id`. */
export const collectionCoverSql = (id: string) => `
 (SELECT g.bgg_id FROM v2_collection_items ci JOIN v2_games g ON g.id = ci.game_id
   WHERE ci.id = ${id} AND NOT EXISTS (SELECT 1 FROM notbgg_games n WHERE n.game_id = g.id)) AS cover_bgg_id,
 (SELECT coalesce(n.thumbnail_url, n.image_url) FROM v2_collection_items ci JOIN notbgg_games n ON n.game_id = ci.game_id
   WHERE ci.id = ${id} ORDER BY n.seq LIMIT 1) AS cover_notbgg_image,
 (SELECT count(*) FROM v2_collection_items ci JOIN notbgg_games n ON n.game_id = ci.game_id WHERE ci.id = ${id}) AS cover_notbgg,
 (SELECT b.cache_json FROM v2_collection_items ci JOIN v2_games g ON g.id = ci.game_id
   JOIN bgg_games b ON b.bgg_id = g.bgg_id AND ${eligibleCache.replace(/\bbgg_id\b/g, 'b.bgg_id')}
   WHERE ci.id = ${id}) AS cover_cache_json,
 (SELECT photo.thumb_key FROM v2_component_definitions d
   JOIN v2_component_photos photo ON photo.definition_id = d.id AND COALESCE(photo.language_code, '') = ''
   WHERE d.collection_item_id = ${id} AND d.voided_at IS NULL ORDER BY d.id LIMIT 1) AS cover_photo`;

type CoverColumns = {
 cover_bgg_id?: unknown; cover_notbgg_image?: unknown; cover_notbgg?: unknown; cover_cache_json?: unknown; cover_photo?: unknown;
};
export type CollectionCover = { cover: string | null; cover_is_component_photo: boolean };

let catalog: Map<number, ReturnType<typeof getGames>[number]> | undefined;

/** Replaces the raw cover columns (never returned, cache JSON included) with one checked URL. */
export function withCollectionCover<T extends object>(row: T): Omit<T, keyof CoverColumns> & CollectionCover {
 const { cover_bgg_id, cover_notbgg_image, cover_notbgg, cover_cache_json, cover_photo, ...rest } = row as T & CoverColumns;
 catalog ??= new Map(getGames().filter(game => game.bgg).map(game => [game.bggId, game]));
 let image: string | null = null;
 if (Number(cover_notbgg) > 0) image = safeImage(typeof cover_notbgg_image === 'string' ? cover_notbgg_image : null);
 else if (typeof cover_bgg_id === 'number') {
  const game = catalog.get(cover_bgg_id) ??
   (typeof cover_cache_json === 'string' ? gameFromCache({ bgg_id: cover_bgg_id, cache_json: cover_cache_json }) : null);
  image = safeImage(game?.bgg?.thumbnail || game?.bgg?.image);
 }
 const key = image ? null : componentPhotoKey(cover_photo);
 return { ...rest, cover: image ?? (key ? '/api/admin/collection/component-photos/' + key : null), cover_is_component_photo: key !== null };
}

/** PUI-Q449: covers for the order summary card. A separate read so readPurchase (also used by writes) stays unchanged. */
export async function readCollectionCovers(db: D1Database, ids: number[]): Promise<Map<number, CollectionCover>> {
 const unique = [...new Set(ids.filter(id => Number.isSafeInteger(id) && id > 0))].slice(0, 100);
 if (!unique.length) return new Map();
 const rows = await db.prepare(`SELECT i.id, ${collectionCoverSql('i.id')} FROM v2_collection_items i
  WHERE i.id IN (${unique.map(() => '?').join(',')})`).bind(...unique).all<{ id: number }>();
 if (!rows.success) throw new Error('Collection cover read failed');
 return new Map(rows.results.map(row => { const { id, ...cover } = withCollectionCover(row); return [id, cover]; }));
}
