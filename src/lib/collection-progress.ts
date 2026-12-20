import type { CountingMode } from './collection-v2-management';
import { adminOwnedSql } from './admin-dashboard-summary';

type Scope = 'production' | 'test';
type Copy = { id: number; copy_label: string | null; inventory_status: string; seal_status: string };
type Requirement = { id: number; owned_copy_id: number | null; quantity_sheets: number };
type CopyTotal = { owned_copy_id: number; total: number };
type Application = CopyTotal & { requirement_id: number | null };

export interface CollectionProgressData {
 status: string;
 counting_mode: CountingMode;
 /** Same rule as the detail header, including the imported notes.owned override. */
 owned: boolean;
 copies: Copy[];
 purchases: number;
 components: number;
 checked: CopyTotal[];
 excluded: CopyTotal[];
 requirements: Requirement[];
 applications: Application[];
}

const active = `SELECT c.id FROM v2_collection_items c
 LEFT JOIN v2_collection_management m ON m.collection_item_id=c.id
 WHERE c.id=? AND c.record_scope=? AND m.archived_at IS NULL`;

export const collectionProgressSql = [
 `SELECT acquisition_status,counting_mode,${adminOwnedSql} AS owned FROM v2_collection_items WHERE id IN (${active})`,
 `SELECT id,copy_label,inventory_status,seal_status FROM v2_owned_copies
  WHERE collection_item_id IN (${active}) ORDER BY id`,
 `WITH target AS (${active}), orders AS (
   SELECT l.purchase_order_id FROM v2_purchase_order_lines l WHERE l.collection_item_id IN (SELECT id FROM target)
   UNION SELECT a.purchase_order_id FROM v2_purchase_allocations a WHERE a.collection_item_id IN (SELECT id FROM target)
   UNION SELECT a.purchase_order_id FROM v2_owned_copies c
    CROSS JOIN v2_purchase_allocations a ON a.owned_copy_id=c.id
    WHERE c.collection_item_id IN (SELECT id FROM target) AND a.collection_item_id IS NULL
  ) SELECT count(*) AS total FROM orders CROSS JOIN v2_purchase_orders o
  ON o.id=orders.purchase_order_id WHERE o.status<>'cancelled'`,
 `SELECT count(*) AS total FROM v2_component_definitions
  WHERE collection_item_id IN (${active}) AND physical_creation_token IS NOT NULL AND voided_at IS NULL`,
 // One indexed subquery per copy avoids the GROUP BY sort, which read every count row twice. The
 // membership list has no reference to the copy, so SQLite evaluates it once per statement.
 `WITH target AS (${active})
  SELECT c.id AS owned_copy_id,(
   SELECT count(*) FROM v2_copy_components k
   WHERE k.owned_copy_id=c.id AND k.inspection_status='checked'
   AND +k.component_definition_id IN (
    SELECT id FROM v2_component_definitions
    WHERE collection_item_id IN (SELECT id FROM target) AND physical_creation_token IS NOT NULL AND voided_at IS NULL
   )
  ) AS total
  FROM v2_owned_copies c
  WHERE c.collection_item_id IN (SELECT id FROM target) AND c.inventory_status='in_collection'`,
 `SELECT e.copy_id AS owned_copy_id,count(*) AS total,
  count(CASE WHEN k.inspection_status='checked' THEN 1 END) AS checked
  FROM v2_component_applicability_current e
  CROSS JOIN v2_owned_copies c ON c.id=e.copy_id AND c.collection_item_id=e.collection_id
  CROSS JOIN v2_component_definitions d ON d.id=e.definition_id AND d.collection_item_id=e.collection_id
  LEFT JOIN v2_copy_components k ON k.owned_copy_id=e.copy_id AND k.component_definition_id=e.definition_id
  WHERE e.collection_id IN (${active}) AND e.not_applicable=1 AND d.physical_creation_token IS NOT NULL AND d.voided_at IS NULL
  AND c.inventory_status='in_collection' GROUP BY e.copy_id`,
 `SELECT id,owned_copy_id,quantity_sheets FROM v2_sleeve_requirements WHERE collection_item_id IN (${active})`,
 `SELECT a.owned_copy_id,a.requirement_id,sum(a.quantity_sheets) AS total
  FROM v2_owned_copies c CROSS JOIN v2_sleeve_applications a ON a.owned_copy_id=c.id
  WHERE c.collection_item_id IN (${active}) AND c.inventory_status='in_collection'
  GROUP BY a.owned_copy_id,a.requirement_id`,
] as const;

/** Null means the progress is hidden. Undefined means the optional read failed. */
export async function readCollectionProgress(db: D1Database, id: number, scope: Scope): Promise<CollectionProgressData | null | undefined> {
 let timer: ReturnType<typeof setTimeout> | undefined;
 try {
  const deadline = new Promise<never>((_, reject) => {
   // Match the 8-second deadline in readCollectionSection.
   timer = setTimeout(() => reject(new DOMException('Collection read timed out', 'TimeoutError')), 8000);
  });
  const results = await Promise.race([
   db.batch(collectionProgressSql.map(sql => db.prepare(sql).bind(id, scope))),
   deadline,
  ]);
  if (results.length !== collectionProgressSql.length || results.some(result => !result.success || !Array.isArray(result.results))) {
   throw new Error('Incomplete progress batch');
  }
  const [collection, copies, purchases, components, checked, excluded, requirements, applications] = results.map(result => result.results);
  if (!collection.length) return null;
  const exceptions = excluded as (CopyTotal & { checked: number })[];
  const checkedByCopy = new Map(exceptions.map(row => [row.owned_copy_id, row.checked]));
  return {
   counting_mode: (collection[0] as { counting_mode: CountingMode }).counting_mode,
   status: (collection[0] as { acquisition_status: string }).acquisition_status,
  owned: (collection[0] as { owned: number }).owned === 1,
   copies: copies as Copy[],
   purchases: (purchases[0] as { total: number }).total,
   components: (components[0] as { total: number }).total,
   checked: (checked as CopyTotal[]).map(row => ({...row, total: row.total - (checkedByCopy.get(row.owned_copy_id) ?? 0)})),
   excluded: exceptions,
   requirements: requirements as Requirement[],
   applications: applications as Application[],
  };
 } catch (error) {
  console.error('Admin collection section unavailable', 'progress', error instanceof Error ? error.name : 'Unknown error');
  return undefined;
 } finally {
  clearTimeout(timer);
 }
}

export type Stage = 'copy' | 'purchase' | 'seal' | 'unbox' | 'component' | 'count' | 'sleeve';
type State = 'required' | 'optional' | 'done' | 'irrelevant' | 'blocked' | 'unavailable';
export type ProgressAction = { kind: 'arrival' | 'copy' | 'purchase' | 'seal' | 'component' | 'count' | 'sleeve'; copyId?: number };
type Step = { stage: Stage; state: State; reason?: 'delivery' | 'loaned' | 'unbox' | 'none' | 'legacy' | 'noCopies' | 'recorded' | 'seal' | 'noComponents' | 'notRequired'; action?: ProgressAction };

export function evaluateCollectionProgress(data: CollectionProgressData, scope: string = 'production') {
 const held = data.copies.filter(copy => ['in_collection', 'loaned'].includes(copy.inventory_status));
 const checked = new Map(data.checked.map(row => [row.owned_copy_id, row.total]));
 const excluded = new Map(data.excluded.map(row => [row.owned_copy_id, row.total]));
 const applied = new Map(data.applications.map(row => [`${row.owned_copy_id}:${row.requirement_id}`, row.total]));
 const common = data.requirements.filter(row => row.owned_copy_id === null);
 const specific = new Map<number, Requirement[]>();
 for (const row of data.requirements) {
  if (row.owned_copy_id === null) continue;
  const rows = specific.get(row.owned_copy_id) ?? [];
  rows.push(row);
  specific.set(row.owned_copy_id, rows);
 }
 const copies = [...data.copies].sort((a, b) => a.id - b.id).map(copy => {
  const counted = checked.get(copy.id) ?? 0;
  const applicable = data.components - (excluded.get(copy.id) ?? 0);
  const requirements = [...common, ...(specific.get(copy.id) ?? [])];
  let needed = 0;
  let used = 0;
  let remaining = 0;
  for (const row of requirements) {
   const quantity = applied.get(`${copy.id}:${row.id}`) ?? 0;
   needed += row.quantity_sheets;
   used += quantity;
   remaining += Math.max(0, row.quantity_sheets - quantity);
  }
  const legacy = applied.has(`${copy.id}:null`);
  return {...copy, counted, applicable, needed, used, remaining, legacy};
 });
 const inCollection = copies.filter(copy => copy.inventory_status === 'in_collection');
 // Without a held copy these records are not expected to have one; "owned" follows the detail header.
 const notHeld = !held.length && !data.owned
  && ['owned', 'wishlist', 'not_owned', 'sold', 'gifted_away'].includes(data.status);
 const steps: Step[] = [
  held.length ? {stage: 'copy', state: 'done'} : data.status === 'preordered'
   ? {stage: 'copy', state: 'blocked', reason: 'delivery', ...(scope==='production'?{action:{kind:'arrival' as const}}:{})}
   : notHeld ? {stage: 'copy', state: 'irrelevant'}
   : {stage: 'copy', state: 'required', action: {kind: 'copy'}},
  // A preorder is recorded as a purchase before any copy exists, so delivery never blocks this step.
  data.purchases ? {stage: 'purchase', state: 'done'} : {stage: 'purchase', state: 'optional', action: {kind: 'purchase'}},
 ];
 const fallback = !held.length ? 'noCopies' : 'loaned';
 const unknownSeal = inCollection.find(copy => copy.seal_status === 'unknown');
 if (unknownSeal) steps.push({stage: 'seal', state: 'required', action: {kind: 'seal', copyId: unknownSeal.id}});
 else steps.push(inCollection.length ? {stage: 'seal', state: 'done'} : {stage: 'seal', state: 'blocked', reason: fallback});
 const opened = inCollection.filter(copy => copy.seal_status === 'unsealed');
 const unboxReason = inCollection.some(copy => copy.seal_status === 'sealed') ? 'unbox' : 'seal';
 steps.push(inCollection.length === 0 ? {stage: 'unbox', state: 'blocked', reason: fallback}
  : opened.length === inCollection.length ? {stage: 'unbox', state: 'done'}
  : {stage: 'unbox', state: 'blocked', reason: unboxReason});
 const noCount = data.counting_mode === 'not_required';
 steps.push(noCount ? {stage: 'component', state: 'irrelevant', reason: 'notRequired'}
  : data.components ? {stage: 'component', state: 'done'} : opened.length
  ? {stage: 'component', state: 'optional', action: {kind: 'component'}}
  : {stage: 'component', state: 'blocked', reason: inCollection.length ? unboxReason : fallback});
 const toCount = opened.find(copy => copy.counted < copy.applicable);
 steps.push(noCount ? {stage: 'count', state: 'irrelevant', reason: 'notRequired'}
  : !data.components ? {stage: 'count', state: 'irrelevant', reason: 'noComponents'}
  : toCount ? {stage: 'count', state: 'required', action: {kind: 'count', copyId: toCount.id}}
  : !inCollection.length ? {stage: 'count', state: 'blocked', reason: fallback}
  : !inCollection.some(copy => copy.applicable) ? {stage: 'count', state: 'irrelevant'}
  : opened.length < inCollection.length ? {stage: 'count', state: 'blocked', reason: unboxReason}
  : {stage: 'count', state: 'done', reason: 'recorded'});
 const toSleeve = opened.find(copy => !copy.legacy && copy.remaining > 0);
 steps.push(inCollection.some(copy => copy.legacy) && !toSleeve ? {stage: 'sleeve', state: 'unavailable', reason: 'legacy'}
  : !data.requirements.length ? {stage: 'sleeve', state: 'irrelevant', reason: 'none'}
  : !inCollection.length ? {stage: 'sleeve', state: 'blocked', reason: fallback}
  : toSleeve ? {stage: 'sleeve', state: 'required', action: {kind: 'sleeve', copyId: toSleeve.id}}
  : inCollection.some(copy => copy.remaining > 0) ? {stage: 'sleeve', state: 'blocked', reason: unboxReason}
  : inCollection.some(copy => copy.needed > 0) ? {stage: 'sleeve', state: 'done'}
  : {stage: 'sleeve', state: 'irrelevant', reason: 'none'});
 const required = steps.flatMap(step => step.state === 'required' && step.action ? [step.action] : []);
 // An actionable older copy takes precedence; stage order breaks ties within that copy.
 required.sort((a, b) => (a.copyId ?? 0) - (b.copyId ?? 0));
 const offers = steps.flatMap(step => (step.state === 'optional' || step.action?.kind === 'arrival') && step.action ? [step.action] : []);
 const primary = required[0] ?? (notHeld ? undefined : offers.find(action => action.kind === 'purchase') ?? offers[0]);
 return {steps, copies, primary, secondary: offers.filter(action => action !== primary)};
}
