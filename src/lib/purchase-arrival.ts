import { collectionCopyStatements } from './collection-copies';
import { isCreateCopyCondition } from './collection-v2-management';
import { HttpError } from './notbgg-admin-api';
import { fields, purchaseInteger, purchaseUnlockedSql, receipt, text } from './purchase-admin';

type CollectionRow = {id:number; name:string; revision:number; held:number; notes:string|null};
type OrderLine = {id:number; collectionId:number|null; quantity:number; status:string|null; valid:number};
type OrderRow = {id:number; revision:number; status:string; managed:number; unlocked:number; lines:string; signature:string; related:string};
type Selection = {collection:number}|{order:number};

const maxId = Number.MAX_SAFE_INTEGER;
const arrivalError = () => new HttpError(409,'ARRIVAL_STATE_CHANGED');
const heldSql = `FROM v2_owned_copies cp WHERE cp.collection_item_id=c.id
 AND cp.inventory_status IN ('in_collection','loaned')`;
const eligibleSql = `c.record_scope='production' AND c.acquisition_status='preordered' AND m.archived_at IS NULL`;
const orderLines = 'FROM v2_purchase_order_lines l WHERE l.purchase_order_id=v2_purchase_orders.id';
const lineSignature = `(SELECT json_group_array(json_array(l.id,l.line_number,l.collection_item_id,l.quantity) ORDER BY l.id) ${orderLines})`;
// The editor also checks that the line numbers form a contiguous sequence starting at 1.
const unlockedSql = `${purchaseUnlockedSql} AND NOT EXISTS(
 SELECT 1 ${orderLines} AND l.line_number NOT BETWEEN 1 AND (SELECT count(*) ${orderLines}))`;

function parseSelection(params:URLSearchParams):Selection {
 const collection=params.getAll('collection'), order=params.getAll('order');
 if(collection.length+order.length!==1)throw new HttpError(400,'INVALID_ARRIVAL_INPUT');
 const raw=(collection[0]??order[0]);
 if(!/^[1-9]\d*$/.test(raw))throw new HttpError(400,'INVALID_ARRIVAL_INPUT');
 const id=purchaseInteger(Number(raw),1,maxId);
 return collection.length?{collection:id}:{order:id};
}

async function snapshot(db:D1Database, ids:number[]|null, order:number|null) {
 const selected=JSON.stringify(ids??[]);
 const targets=ids ? 'SELECT value FROM json_each(?)' :
  'SELECT collection_item_id FROM v2_purchase_order_lines WHERE purchase_order_id=?';
 const [collections, orders]=await db.batch([
  db.prepare(`SELECT c.id,c.display_name name,COALESCE(m.revision,0) revision,c.notes,
   (SELECT count(*) ${heldSql}) held
   FROM v2_collection_items c LEFT JOIN v2_collection_management m ON m.collection_item_id=c.id
   WHERE c.id IN (${targets}) AND ${eligibleSql} ORDER BY c.id`).bind(ids?selected:order),
  db.prepare(`WITH target(id) AS (${targets}),
   related(order_id,collection_id) AS (
    SELECT l.purchase_order_id,l.collection_item_id FROM v2_purchase_order_lines l WHERE l.collection_item_id IN (SELECT id FROM target)
    UNION SELECT a.purchase_order_id,a.collection_item_id FROM v2_purchase_allocations a WHERE a.collection_item_id IN (SELECT id FROM target)
    UNION SELECT a.purchase_order_id,c.collection_item_id FROM v2_owned_copies c
     JOIN v2_purchase_allocations a ON a.owned_copy_id=c.id WHERE c.collection_item_id IN (SELECT id FROM target)
   )
   SELECT id,admin_revision revision,status,admin_managed managed,(${unlockedSql}) unlocked,
    ${lineSignature} signature,
    (SELECT json_group_array(collection_id) FROM related WHERE order_id=v2_purchase_orders.id) related,
    (SELECT json_group_array(json_object('id',l.id,'collectionId',l.collection_item_id,'quantity',l.quantity,
     'status',c.acquisition_status,'valid',c.id IS NOT NULL AND c.record_scope='production' AND m.archived_at IS NULL))
     FROM v2_purchase_order_lines l LEFT JOIN v2_collection_items c ON c.id=l.collection_item_id
     LEFT JOIN v2_collection_management m ON m.collection_item_id=c.id WHERE l.purchase_order_id=v2_purchase_orders.id) lines
   FROM v2_purchase_orders WHERE ${ids?'id IN (SELECT order_id FROM related)':'id=?'} ORDER BY id`)
    .bind(...(ids?[selected]:[order,order])),
 ]);
 if(!collections.success||!orders.success)throw new HttpError(503,'DATABASE_UNAVAILABLE');
 return {collections:collections.results as CollectionRow[],orders:(orders.results as OrderRow[]).map(row=>{
  const lines=JSON.parse(row.lines) as OrderLine[];
  const related=JSON.parse(row.related) as number[];
  const reason=row.status==='open'?'open':row.status==='cancelled'?'cancelled':
   !row.managed?'readonly':!lines.length||lines.some(line=>!line.valid)?'unavailable':!row.unlocked?'locked':
   !['paid','partially_received'].includes(row.status)?'status':null;
  return {...row,lines,related,reason};
 })};
}

export async function readPurchaseArrival(db:D1Database,params:URLSearchParams) {
 const selection=parseSelection(params);
 const {collections,orders}=await snapshot(db,'collection' in selection?[selection.collection]:null,'order' in selection?selection.order:null);
 if(('collection' in selection&&!collections.length)||('order' in selection&&!orders.length))throw new HttpError(404,'NOT_FOUND');
 const available=collections.filter(row=>!row.held).map(({notes,...row})=>row);
 const arriving=new Set(available.map(row=>row.id));
 return {
  collections:available.map(row=>({...row,multiple:orders.some(order=>
   order.lines.filter(line=>line.collectionId===row.id).reduce((n,line)=>n+line.quantity,0)>1)})),
  orders:orders.map(({id,revision,status,reason,lines,related})=>({id,revision,status,reason,
   editable:!reason&&lines.some(line=>line.collectionId!==null&&arriving.has(line.collectionId)),
   related,
   pending:lines.filter(line=>line.status==='preordered').map(line=>line.collectionId),
   nextStatus:reason?status:lines.some(line=>line.status==='preordered'&&!arriving.has(line.collectionId!))?'partially_received':'completed',
  })),
 };
}

// Remove complete top-level members while retaining the original spelling and whitespace
// of every remaining member, including nested values and duplicate keys.
export function removeArrivalOwned(notes:string|null):string|null {
 if(notes===null||!/^\s*\{/.test(notes))return notes;
 try{JSON.parse(notes);}catch{return notes;}
 const tokens=notes.matchAll(/"(?:[^"\\]|\\[\s\S])*"|[{}\[\],]/g);
 const members:{start:number;end:number;owned:boolean}[]=[];
 let depth=0, start=0, owned=false, key=false;
 for(const {0:token,index} of tokens){
  if(token==='{'||token==='['){
   if(depth++===0){start=index+1;key=true;}
  }else if(token==='}'||token===']'||token===','){
   if(depth===1){members.push({start,end:index,owned});start=index+1;owned=false;key=true;}
   if(token!==',')depth--;
  }else if(depth===1&&key){
   owned=JSON.parse(token)==='owned';
   key=false;
  }
 }
 if(!members.some(member=>member.owned))return notes;
 return notes.slice(0,members[0].start)+members.filter(member=>!member.owned)
  .map(member=>notes.slice(member.start,member.end)).join(',')+notes.slice(members.at(-1)!.end);
}

type ArrivalResult = {
 collections:{id:number;copyId:number;hasPurchase:boolean}[];
 orders:{id:number;status:string;reason:string|null;updated:boolean}[];
};

export async function writePurchaseArrival(db:D1Database,actor:string,key:string|null,body:Record<string,unknown>) {
 fields(body,['collections','orders']);
 if(!Array.isArray(body.collections)||body.collections.length<1||body.collections.length>10||!Array.isArray(body.orders))
  throw new HttpError(400,'INVALID_ARRIVAL_INPUT');
 const record=(value:unknown)=>{
  if(!value||typeof value!=='object'||Array.isArray(value))throw new HttpError(400,'INVALID_ARRIVAL_INPUT');
  return value as Record<string,unknown>;
 };
 const collections=body.collections.map(value=>{
  const item=record(value);
  fields(item,['id','revision','language','edition','seal','trade']);
  const {seal,trade}=item;
  if(seal==null||trade==null||!isCreateCopyCondition(seal,trade))throw new HttpError(400,'INVALID_COPY_INPUT');
  return {id:purchaseInteger(item.id,1,maxId),revision:purchaseInteger(item.revision,0,maxId-1),
   language:text(item.language??'',40)||null,edition:text(item.edition??'',300)||null,seal,trade};
 });
 const orders=body.orders.map(value=>{
  const item=record(value);
  fields(item,['id','revision']);
  return {id:purchaseInteger(item.id,1,maxId),revision:purchaseInteger(item.revision,0,maxId-1)};
 });
 const ids=collections.map(item=>item.id), selectedOrders=new Map(orders.map(item=>[item.id,item.revision]));
 if(new Set(ids).size!==ids.length||selectedOrders.size!==orders.length)throw new HttpError(400,'INVALID_ARRIVAL_INPUT');
 const command=await receipt(db,actor,key,{collections,orders},'purchase-arrival');
 const token=command.requestKey;
 const replay=async()=>{
  const saved=await db.prepare('SELECT request_hash FROM v2_purchase_admin_commands WHERE request_key IN (?,?) ORDER BY length(request_key)')
   .bind(token,token+':result').all<{request_hash:string}>();
  if(!saved.success)throw new HttpError(503,'DATABASE_UNAVAILABLE');
  if(!saved.results.length)return null;
  if(saved.results[0].request_hash!==command.hash)throw new HttpError(409,'IDEMPOTENCY_CONFLICT');
  if(saved.results.length!==2)throw new HttpError(503,'DATABASE_UNAVAILABLE');
  return JSON.parse(saved.results[1].request_hash) as ArrivalResult;
 };
 const previous=await replay();
 if(previous)return {...previous,replayed:true};
 const current=await snapshot(db,ids,null);
 const byId=new Map(current.collections.map(row=>[row.id,row]));
 const orderById=new Map(current.orders.map(row=>[row.id,row]));
 const usable=collections.every(({id,revision})=>byId.get(id)?.revision===revision&&!byId.get(id)?.held)
  &&orders.every(({id,revision})=>{
   const row=orderById.get(id);
   return row?.revision===revision&&!row.reason&&row.lines.some(line=>line.collectionId!==null&&ids.includes(line.collectionId));
  });
 if(!usable){
  const saved=await replay();
  if(saved)return {...saved,replayed:true};
  throw arrivalError();
 }
 const results=collections.map(({id})=>({id,key:token+':copy:'+id,hasPurchase:current.orders.some(order=>order.status!=='cancelled'&&order.related.includes(id))}));
 const statements=[db.prepare('INSERT INTO v2_purchase_admin_commands(request_key,request_hash,actor,result_id) VALUES(?,?,?,0)')
  .bind(token,command.hash,actor)];
 const guard=(suffix:string)=>db.prepare(`INSERT INTO v2_purchase_admin_commands(request_key,request_hash,actor,result_id)
  VALUES(?,'arrival-guard',?,CASE WHEN changes()=1 THEN 0 END)`).bind(token+suffix,actor);
 for(const [index,item] of collections.entries()){
  const {id,revision,language,edition,seal,trade}=item, notes=byId.get(id)!.notes;
  const [event,management,...copy]=collectionCopyStatements(db,id,'production',actor,revision,
   {label:null,language,edition},results[index].key,command.hash,false,null,seal,trade);
  statements.push(event,management,db.prepare(`UPDATE v2_collection_items AS c
   SET acquisition_status='owned',notes=?,updated_at=CURRENT_TIMESTAMP
   WHERE c.id=? AND c.record_scope='production' AND c.acquisition_status='preordered' AND c.notes IS ?
    AND EXISTS(SELECT 1 FROM v2_collection_management m WHERE m.collection_item_id=c.id AND m.archived_at IS NULL AND m.revision=?)
    AND NOT EXISTS(SELECT 1 ${heldSql})`).bind(removeArrivalOwned(notes),id,notes,revision+1),
   guard(':collection:'+id),...copy);
 }
 for(const {id,revision} of orders){
  statements.push(db.prepare(`UPDATE v2_purchase_orders
   SET status=CASE WHEN EXISTS(SELECT 1 ${orderLines}
    AND EXISTS(SELECT 1 FROM v2_collection_items c WHERE c.id=l.collection_item_id AND c.acquisition_status='preordered'))
    THEN 'partially_received' ELSE 'completed' END,admin_revision=admin_revision+1
   WHERE id=? AND admin_revision=? AND admin_managed=1 AND status IN ('paid','partially_received')
    AND ${unlockedSql} AND ${lineSignature}=?
    AND NOT EXISTS(SELECT 1 ${orderLines} AND NOT EXISTS(
     SELECT 1 FROM v2_collection_items c LEFT JOIN v2_collection_management m ON m.collection_item_id=c.id
     WHERE c.id=l.collection_item_id AND c.record_scope='production' AND m.archived_at IS NULL))`)
   .bind(id,revision,orderById.get(id)!.signature),guard(':order:'+id));
 }
 // The immutable receipt stores the actual in-batch outcomes, including skipped orders.
 statements.push(db.prepare(`INSERT INTO v2_purchase_admin_commands(request_key,request_hash,actor,result_id)
  SELECT ?,json_object(
   'collections',json((SELECT json_group_array(json_object('id',json_extract(j.value,'$.id'),
    'copyId',cp.copy_id,'hasPurchase',json(j.value -> '$.hasPurchase')))
    FROM json_each(?) j JOIN v2_collection_copy_commands cp ON cp.request_key=json_extract(j.value,'$.key'))),
   'orders',json((SELECT json_group_array(json_object('id',o.id,'status',o.status,
    'reason',json_extract(j.value,'$.reason'),'updated',json(j.value -> '$.updated')))
    FROM json_each(?) j JOIN v2_purchase_orders o ON o.id=json_extract(j.value,'$.id')))),?,0`)
  .bind(token+':result',JSON.stringify(results),JSON.stringify(current.orders.map(row=>({
   id:row.id,reason:row.reason,updated:selectedOrders.has(row.id),
  }))),actor));
 try{
  await db.batch(statements);
 }catch(error){
  const saved=await replay();
  if(saved)return {...saved,replayed:true};
  if(/COLLECTION_REVISION_CONFLICT|constraint failed/i.test(String(error)))throw arrivalError();
  throw error;
 }
 const saved=await replay();
 if(!saved)throw new HttpError(503,'DATABASE_UNAVAILABLE');
 return {...saved,replayed:false};
}
