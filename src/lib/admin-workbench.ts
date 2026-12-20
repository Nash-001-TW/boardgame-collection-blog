import {
 evaluateCollectionProgress,
 type CollectionProgressData, type ProgressAction, type Stage,
} from './collection-progress';
import { adminOwnedSql } from './admin-dashboard-summary';

const limit = 50;
const target = `FROM v2_collection_items c
 LEFT JOIN v2_collection_management m ON m.collection_item_id=c.id`;
const names = `LEFT JOIN v2_games g ON g.id=c.game_id LEFT JOIN notbgg_games n ON n.game_id=g.id`;
const name = 'COALESCE(n.name,g.primary_name,c.display_name) AS game_name';
const workbenchCollectionCondition = "c.record_scope='production' AND m.archived_at IS NULL";

// The first statement defines the eligible collection IDs for the progress rows.
// Reading the child tables directly avoids repeating the collection/management join.
export const workbenchSql = [
 `SELECT c.id AS collection_item_id,c.acquisition_status,c.counting_mode,${adminOwnedSql} AS owned,
    ${name},c.updated_at ${target} ${names} WHERE ${workbenchCollectionCondition}`,
 `SELECT collection_item_id,id,copy_label,inventory_status,seal_status FROM v2_owned_copies`,
 `WITH orders AS (
   SELECT collection_item_id,purchase_order_id FROM v2_purchase_order_lines WHERE collection_item_id IS NOT NULL
   UNION SELECT collection_item_id,purchase_order_id FROM v2_purchase_allocations WHERE collection_item_id IS NOT NULL
   UNION SELECT c.collection_item_id,a.purchase_order_id FROM v2_purchase_allocations a
    CROSS JOIN v2_owned_copies c ON c.id=a.owned_copy_id WHERE a.collection_item_id IS NULL
  ) SELECT orders.collection_item_id,count(*) AS total FROM orders CROSS JOIN v2_purchase_orders o
   ON o.id=orders.purchase_order_id WHERE o.status<>'cancelled' GROUP BY orders.collection_item_id`,
 `SELECT collection_item_id,count(*) AS total FROM v2_component_definitions
   WHERE physical_creation_token IS NOT NULL AND voided_at IS NULL GROUP BY collection_item_id`,
 // Count checked records in each copy's index range. Building the membership set
 // once avoids looking up the same definition and copy again for every check.
 `SELECT c.collection_item_id,c.id AS owned_copy_id,(
    SELECT count(*) FROM v2_copy_components k
    WHERE k.owned_copy_id=c.id AND k.inspection_status='checked'
     AND (c.collection_item_id,+k.component_definition_id) IN (
      SELECT collection_item_id,id FROM v2_component_definitions WHERE physical_creation_token IS NOT NULL AND voided_at IS NULL
     )
   ) AS total
   FROM v2_owned_copies c WHERE c.inventory_status='in_collection'`,
 `SELECT e.collection_id AS collection_item_id,e.copy_id AS owned_copy_id,count(*) AS total,
    count(CASE WHEN k.inspection_status='checked' THEN 1 END) AS checked
   FROM v2_component_applicability_current e
   CROSS JOIN v2_owned_copies c ON c.id=e.copy_id AND c.collection_item_id=e.collection_id
   CROSS JOIN v2_component_definitions d ON d.id=e.definition_id AND d.collection_item_id=e.collection_id
   LEFT JOIN v2_copy_components k ON k.owned_copy_id=e.copy_id AND k.component_definition_id=e.definition_id
   WHERE e.not_applicable=1 AND d.physical_creation_token IS NOT NULL AND d.voided_at IS NULL AND c.inventory_status='in_collection'
   GROUP BY e.collection_id,e.copy_id`,
 `SELECT collection_item_id,id,owned_copy_id,quantity_sheets FROM v2_sleeve_requirements`,
 `SELECT c.collection_item_id,a.owned_copy_id,a.requirement_id,sum(a.quantity_sheets) AS total
   FROM v2_sleeve_applications a CROSS JOIN v2_owned_copies c ON c.id=a.owned_copy_id
   WHERE c.inventory_status='in_collection' GROUP BY c.collection_item_id,a.owned_copy_id,a.requirement_id`,
 `SELECT c.id AS collection_item_id,${name} ${target} ${names}
  WHERE ${workbenchCollectionCondition} AND c.acquisition_status='preordered'
  ORDER BY c.updated_at,c.id`,
 `SELECT c.id AS collection_item_id,${name},k.id AS copy_id,k.copy_label,
    (SELECT e.occurred_on FROM v2_copy_inventory_events e
     WHERE e.copy_id=k.id AND e.collection_id=c.id AND e.to_status='loaned'
     ORDER BY e.seq DESC LIMIT 1) AS loaned_on
  FROM v2_owned_copies k JOIN v2_collection_items c ON c.id=k.collection_item_id
  LEFT JOIN v2_collection_management m ON m.collection_item_id=c.id ${names}
  WHERE ${workbenchCollectionCondition} AND k.inventory_status='loaned'
  ORDER BY loaned_on IS NULL,loaned_on,k.id`,
];

type Scoped = { collection_item_id: number };
type Named = Scoped & { game_name: string };
type Collection = Named & {
 acquisition_status: string;
 counting_mode: CollectionProgressData['counting_mode'];
 owned: number;
 updated_at: string;
};
type CollectionTask = Named & {
 updated_at: string;
 stages: Stage[];
 primary: ProgressAction;
 copy_label: string | null;
};
type Loan = Named & { copy_id: number; copy_label: string | null; loaned_on: string | null };
type Total = Scoped & { total: number };

function groupByCollection<T extends Scoped>(rows: T[]) {
 const groups = new Map<number, T[]>();
 for (const row of rows) {
  const group = groups.get(row.collection_item_id);
  if (group) group.push(row);
  else groups.set(row.collection_item_id, [row]);
 }
 return groups;
}

const stageOrder: Stage[] = ['copy', 'seal', 'count', 'sleeve'];
const taipeiDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei', dateStyle: 'short' });

interface AdminWorkbench {
 collections: { missingCopies: number; total: number; items: CollectionTask[] };
 deliveries: {
  total: number;
  preorderTotal: number;
  loanTotal: number;
  preorders: Named[];
  loans: (Loan & { days: number | null })[];
 };
}

export async function readAdminWorkbench(db: D1Database | undefined): Promise<AdminWorkbench | undefined> {
 let timer: ReturnType<typeof setTimeout> | undefined;
 try {
  if (!db) throw new Error('Missing workbench database');
  const deadline = new Promise<never>((_, reject) => {
   timer = setTimeout(() => reject(new DOMException('Workbench read timed out', 'TimeoutError')), 8000);
  });
  const results = await Promise.race([db.batch(workbenchSql.map(query => db.prepare(query))), deadline]);
  if (results.length !== workbenchSql.length || results.some(result => !result.success || !Array.isArray(result.results))) {
   throw new Error('Incomplete workbench batch');
  }
  const collections = results[0].results as Collection[];
  const eligible = new Set(collections.map(row => row.collection_item_id));
  const rows = <T extends Scoped>(index: number) =>
   (results[index].results as T[]).filter(row => eligible.has(row.collection_item_id));
  const copies = groupByCollection(rows<Scoped & CollectionProgressData['copies'][number]>(1));
  const purchases = new Map(rows<Total>(2).map(row => [row.collection_item_id, row.total]));
  const components = new Map(rows<Total>(3).map(row => [row.collection_item_id, row.total]));
  const checked = groupByCollection(rows<Scoped & CollectionProgressData['checked'][number]>(4));
  const excluded = groupByCollection(rows<Scoped & CollectionProgressData['excluded'][number] & { checked: number }>(5));
  const requirements = groupByCollection(rows<Scoped & CollectionProgressData['requirements'][number]>(6));
  const applications = groupByCollection(rows<Scoped & CollectionProgressData['applications'][number]>(7));
  const tasks: CollectionTask[] = [];
  let missingCopies = 0;
  for (const collection of collections) {
   const id = collection.collection_item_id;
   const exceptions = excluded.get(id) ?? [];
   const excludedChecks = new Map(exceptions.map(row => [row.owned_copy_id, row.checked]));
   const progress = evaluateCollectionProgress({
    status: collection.acquisition_status,
    counting_mode: collection.counting_mode,
    owned: collection.owned === 1,
    copies: copies.get(id) ?? [],
    purchases: purchases.get(id) ?? 0,
    components: components.get(id) ?? 0,
    checked: (checked.get(id) ?? []).map(row => ({
     ...row, total: row.total - (excludedChecks.get(row.owned_copy_id) ?? 0),
    })),
    excluded: exceptions,
    requirements: requirements.get(id) ?? [],
    applications: applications.get(id) ?? [],
   }, 'production');
   const stages = progress.steps.filter(step => step.state === 'required').map(step => step.stage);
   if (stages[0] === 'copy') {
    missingCopies++;
    continue;
   }
   if (stages.length && progress.primary) tasks.push({
    collection_item_id: id, game_name: collection.game_name, updated_at: collection.updated_at,
    stages, primary: progress.primary,
    copy_label: progress.copies.find(copy => copy.id === progress.primary?.copyId)?.copy_label ?? null,
   });
  }
  tasks.sort((a, b) => stageOrder.indexOf(a.stages[0]) - stageOrder.indexOf(b.stages[0])
   || b.updated_at.localeCompare(a.updated_at) || b.collection_item_id - a.collection_item_id);
  const preorders = rows<Named>(8);
  const loans = rows<Loan>(9);
  const today = Date.parse(taipeiDate.format(new Date()));
  return {
   collections: { missingCopies, total: tasks.length, items: tasks.slice(0, limit) },
   deliveries: {
    total: preorders.length + loans.length,
    preorderTotal: preorders.length,
    loanTotal: loans.length,
    preorders: preorders.slice(0, limit),
    loans: loans.slice(0, Math.max(0, limit - preorders.length)).map(loan => ({
     ...loan,
     days: loan.loaned_on === null ? null : Math.round((today - Date.parse(loan.loaned_on)) / 86_400_000),
    })),
   },
  };
 } catch (error) {
  console.error('Admin workbench unavailable', error instanceof Error ? error.name : 'Unknown error');
  return undefined;
 } finally {
  clearTimeout(timer);
 }
}
