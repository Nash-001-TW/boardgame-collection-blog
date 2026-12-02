import { eligibleCache, gameFromCache } from './bgg-d1-catalog';
import { collectionCopyStatements } from './collection-copies';
import { collectionBggStatement, collectionCreateStatements, collectionIdentitySql, CollectionWriteError,
 isCreateCopyCondition, validateCollectionInput } from './collection-v2-management';
import { getCatalogGameType } from './game-content';
import { gameCatalogKey, parseGameRef } from './game-identity';
import { getGames } from './games';
import { HttpError } from './notbgg-admin-api';
import { fields, purchaseCountStatement, purchaseDate, purchaseInteger, purchaseLineStatements,
 purchaseOrderStatement, purchaseReceiptStatement, purchaseDuplicateStatement, PurchaseDuplicateError,
 receipt, text, type DuplicatePurchase } from './purchase-admin';
import { isRelationDirectionAllowed, symmetric } from './relation-admin';

export class ExistingPurchaseCollectionsError extends HttpError {
 constructor(public readonly items:number[]) { super(409,'EXISTING_COLLECTION_CONFIRM_REQUIRED'); }
}

const relations=['expansion_of','requires_base','accessory_for','standalone_related','same_series','integrates_with'];
const invalid=()=>new HttpError(400,'INVALID_PURCHASE_INPUT');
const identifier=(value:unknown)=>purchaseInteger(value,1,Number.MAX_SAFE_INTEGER);
const target='(SELECT result_id FROM v2_purchase_admin_commands WHERE request_key=?)';
const existingSql=(source:'bgg'|'notbgg')=>`EXISTS(SELECT 1 FROM (${collectionIdentitySql(source)}) g
 JOIN v2_collection_items c ON c.game_id=g.id LEFT JOIN v2_collection_management m ON m.collection_item_id=c.id
 WHERE c.record_scope='production' AND m.archived_at IS NULL)`;

function parseItem(input:unknown,received:boolean){
 if(!input||typeof input!=='object'||Array.isArray(input))throw invalid();
 const item=input as Record<string,unknown>;
 fields(item,['action','ref','displayName','collectionId','revision','createCopy','seal','trade','language','edition','comment',
  'confirmExisting','allocation','relation']);
 const {action,seal,trade}=item;
 if(action!=='new'&&action!=='copy'&&action!=='only')throw invalid();
 const isNew=action==='new', createCopy=action==='copy'||(isNew&&item.createCopy===true);
 if((item.createCopy!==undefined&&typeof item.createCopy!=='boolean')||
  (item.confirmExisting!==undefined&&typeof item.confirmExisting!=='boolean'))throw invalid();
 if((!isNew&&['ref','displayName','comment','createCopy','confirmExisting'].some(k=>k in item))||
  (isNew&&('collectionId' in item||'revision' in item))||(action==='only'&&'revision' in item)||
  (!createCopy&&('seal' in item||'trade' in item)))throw new HttpError(400,'INVALID_PURCHASE_COMBINATION');
 if(!createCopy&&('language' in item||'edition' in item))throw new HttpError(400,'COPY_REQUIRED');
 const language=text(item.language??'',40)||null,edition=text(item.edition??'',300)||null;
 const relation=item.relation===undefined?undefined:item.relation;
 if(relation!==undefined&&relation!==null&&(typeof relation!=='string'||!relations.includes(relation)))throw invalid();
 let ref, collection;
 if(isNew){
  try{ref=parseGameRef(item.ref);}catch{throw new HttpError(400,'INVALID_REFERENCE');}
  try{collection=validateCollectionInput({displayName:item.displayName,acquisitionStatus:received?'owned':'preordered',language,edition,comment:item.comment});}
  catch(error){if(error instanceof CollectionWriteError)throw new HttpError(400,error.code);throw error;}
 }
 return {action,ref,collection,collectionId:isNew?null:identifier(item.collectionId),
  revision:action==='copy'?purchaseInteger(item.revision,0,Number.MAX_SAFE_INTEGER-1):null,
  createCopy,seal,trade,language,edition,confirmExisting:item.confirmExisting===true,
  allocation:item.allocation==null?null:purchaseInteger(item.allocation),relation};
}

type Current={
 id:number; game_id:number; display_name:string; item_type:string; revision:number; acquisition_status:string;
 record_scope:string; archived_at:string|null; resolved:number|null; source_archived:string|null;
};
type StoredRelation={source_item_id:number;target_item_id:number;relation_type:string};
type NewSource={existing:number; bgg_id:number; cache_json:string|null; last_success_at:string|null;
 game_id:number|null; type:string|null; revision:number|null};
type Resolved={type:string; name:string; current?:Current; source?:NewSource; bgg?:{name:string}; cached?:boolean};

function relationProof(db:D1Database,source:string,destination:string,type:string,sourceType:string,targetType:string){
 const endpoints=`FROM v2_collection_items s JOIN v2_collection_items t ON t.id=${target}
  LEFT JOIN v2_collection_management sm ON sm.collection_item_id=s.id
  LEFT JOIN v2_collection_management tm ON tm.collection_item_id=t.id
  WHERE s.id=${target} AND s.record_scope='production' AND t.record_scope='production'
  AND sm.archived_at IS NULL AND tm.archived_at IS NULL AND s.item_type=? AND t.item_type=?`;
 const exists=`EXISTS(SELECT 1 FROM v2_collection_relations r WHERE r.archived_at IS NULL AND r.relation_type=?
  AND ((r.source_item_id=s.id AND r.target_item_id=t.id) OR (?=1 AND r.source_item_id=t.id AND r.target_item_id=s.id)))`;
 const args=[destination,source,sourceType,targetType,type,Number(symmetric.includes(type))];
 return {
  insert:db.prepare(`INSERT INTO v2_collection_relations(source_item_id,target_item_id,relation_type,notes,admin_revision)
   SELECT s.id,t.id,?,'',1 ${endpoints} AND NOT ${exists}`).bind(type,...args),
  proof:`EXISTS(SELECT 1 ${endpoints} AND ${exists})`,
  args,
 };
}

export async function writePurchaseEntryItems(db:D1Database,actor:string,key:string|null,body:Record<string,unknown>){
 fields(body,['items','main','received','currency','amount','status','date','merchant','reference','notes','confirmDuplicate']);
 const {received}=body;
 if(!Array.isArray(body.items)||body.items.length<2||body.items.length>10||typeof received!=='boolean'||body.currency!=='TWD'||
  (body.confirmDuplicate!==undefined&&typeof body.confirmDuplicate!=='boolean'))throw invalid();
 const items=body.items.map(item=>parseItem(item,received));
 const main=body.main==null?null:purchaseInteger(body.main,0,items.length-1);
 const amount=purchaseInteger(body.amount), status=body.status??'paid';
 if(typeof status!=='string'||!['open','paid','partially_received','completed','cancelled'].includes(status))throw invalid();
 const date=purchaseDate(body.date??''), merchant=text(body.merchant??'',200), reference=text(body.reference??'',200),
  notes=text(body.notes??'',3000), confirmDuplicate=body.confirmDuplicate===true;
 const identities=items.map(item=>item.ref?gameCatalogKey(item.ref):'collection:'+item.collectionId);
 if(new Set(identities).size!==items.length)throw invalid();
 const remainder=amount-items.reduce((sum,item)=>sum+(item.allocation??0),0);
 if(remainder<0||(main===null&&(remainder!==0||items.some(item=>item.allocation===null))))throw invalid();
 if(items.some((item,index)=>item.relation&&(main===null||index===main)))throw invalid();
 const command=await receipt(db,actor,key,{format:'multi',items,main,received,amount,status,date,merchant,reference,notes,confirmDuplicate},'purchase-entry');
 const token=command.requestKey;
 // The first companion uses the legacy suffix so legacy replay also detects a cross-format collision.
 const tokens=items.map((_,index)=>{
  const prefix=index===0?token:token+':item:'+index;
  return {prefix,collection:prefix+':collection',copy:prefix+':copy'};
 });
 async function result(replayed:boolean){
  const rows=await db.prepare(`SELECT o.request_hash,o.result_id orderId,c.result_id collectionId,p.result_id copyId
   FROM v2_purchase_admin_commands o CROSS JOIN json_each(?) j
   LEFT JOIN v2_purchase_admin_commands c ON c.request_key=json_extract(j.value,'$.collection')
   LEFT JOIN v2_purchase_admin_commands p ON p.request_key=json_extract(j.value,'$.copy')
   WHERE o.request_key=? ORDER BY j.key`).bind(JSON.stringify(tokens),token)
   .all<{request_hash:string;orderId:number;collectionId:number|null;copyId:number|null}>();
  if(!rows.success)throw new HttpError(503,'DATABASE_UNAVAILABLE');
  if(!rows.results.length)return null;
  if(rows.results[0].request_hash!==command.hash)throw new HttpError(409,'IDEMPOTENCY_CONFLICT');
  const orderId=rows.results[0].orderId;
  const results=rows.results.map(({collectionId,copyId})=>{
   if(collectionId===null)throw new HttpError(503,'SERVICE_UNAVAILABLE');
   return {collectionId,copyId};
  });
  return {orderId,items:results,replayed};
 }
 const previous=await result(true);
 if(previous)return previous;

 const ids=items.map(item=>item.collectionId);
 const targets=JSON.stringify(status==='cancelled'||confirmDuplicate?[]:ids.filter(id=>id!==null));
 const queries=items.map(item=>{
  const ref=item.ref;
  if(!ref)return db.prepare(`SELECT c.id,c.acquisition_status,c.display_name,c.item_type,c.game_id,c.record_scope,
   m.archived_at,COALESCE(m.revision,0) revision,g.id resolved,n.archived_at source_archived
   FROM v2_collection_items c LEFT JOIN v2_collection_management m ON m.collection_item_id=c.id
   LEFT JOIN v2_games g ON g.id=c.game_id LEFT JOIN notbgg_games n ON n.game_id=c.game_id WHERE c.id=?`).bind(item.collectionId);
  const existing=existingSql(ref.source);
  if(ref.source==='bgg')return db.prepare(`SELECT ${existing} existing,b.bgg_id,b.cache_json,b.last_success_at
   FROM (SELECT ? id) x LEFT JOIN bgg_games b ON b.bgg_id=x.id AND ${eligibleCache}`).bind(ref.bggId,ref.bggId,ref.bggId);
  const seq=Number(ref.notBggId.slice(7));
  return db.prepare(`SELECT ${existing} existing,n.game_id,n.type,n.revision
   FROM (SELECT ? seq) x LEFT JOIN notbgg_games n ON n.seq=x.seq AND n.archived_at IS NULL`).bind(seq,seq,seq);
 });
 queries.push(purchaseDuplicateStatement(db,0,targets));
 if(main!==null)queries.push(db.prepare(`SELECT source_item_id,target_item_id,relation_type FROM v2_collection_relations
  WHERE archived_at IS NULL AND ((source_item_id=? AND target_item_id IN (SELECT value FROM json_each(?)))
   OR (target_item_id=? AND source_item_id IN (SELECT value FROM json_each(?))))`)
  .bind(ids[main],JSON.stringify(ids),ids[main],JSON.stringify(ids)));

 const bggIds=items.flatMap(item=>item.ref?.source==='bgg'?[item.ref.bggId]:[]);
 const notBggIds=items.flatMap(item=>item.ref?.source==='notbgg'?[Number(item.ref.notBggId.slice(7))]:[]);
 const aliasSql=`SELECT 1 FROM notbgg_bgg_links WHERE status='linked'
  AND candidate_bgg_id IN (SELECT value FROM json_each(?)) AND seq IN (SELECT value FROM json_each(?))`;
 const aliasArgs=[JSON.stringify(bggIds),JSON.stringify(notBggIds)];
 const checkAliases=bggIds.length>0&&notBggIds.length>0;
 if(checkAliases)queries.push(db.prepare(aliasSql+' LIMIT 1').bind(...aliasArgs));

 async function validate(){
  const rows=await db.batch(queries);
  if(rows.some(row=>!row.success))throw new HttpError(503,'DATABASE_UNAVAILABLE');
  if(checkAliases&&rows.at(-1)!.results.length)throw invalid();
  const existing:number[]=[];
  const resolved=items.map((item,index):Resolved=>{
   const row=rows[index].results[0];
   if(!item.ref){
    const current=row as Current|undefined;
    if(!current||current.record_scope!=='production')throw new HttpError(404,'NOT_FOUND');
    if(current.archived_at)throw new HttpError(409,'ARCHIVED');
    if(item.action==='copy'&&current.acquisition_status==='preordered')throw new HttpError(409,'ARRIVAL_REQUIRED');
    if(!current.resolved||current.source_archived)throw new HttpError(409,'INVALID_REFERENCE');
    if(item.revision!==null&&item.revision!==current.revision)throw new HttpError(409,'COPY_STATE_CHANGED');
    return {current,type:current.item_type,name:current.display_name};
   }
   const source=row as NewSource;
   if(source.existing&&!item.confirmExisting)existing.push(index);
   if(item.ref.source==='notbgg'){
    if(source.game_id==null)throw new HttpError(404,'INVALID_REFERENCE');
    return {source,type:getCatalogGameType(source.type),name:item.collection!.displayName};
   }
   const bggId=item.ref.bggId;
   const staticGame=getGames().find(game=>game.bggId===bggId&&game.bgg);
   const bgg=staticGame??(source.cache_json?gameFromCache({bgg_id:bggId,cache_json:source.cache_json}):null);
   if(!bgg)throw new HttpError(404,'INVALID_REFERENCE');
   return {source,bgg,cached:!staticGame,type:getCatalogGameType(bgg.bgg!.gameType),name:item.collection!.displayName};
  });
  for(const item of items){
   if(item.createCopy&&!received)throw new HttpError(400,'INVALID_PURCHASE_COMBINATION');
   if(item.createCopy&&(item.seal==null||item.trade==null||!isCreateCopyCondition(item.seal,item.trade)))throw new HttpError(400,'INVALID_COPY_INPUT');
  }
  if(existing.length)throw new ExistingPurchaseCollectionsError(existing);
  const duplicates=rows[items.length].results as DuplicatePurchase[];
  if(duplicates.length)throw new PurchaseDuplicateError(duplicates);
  const stored=main===null?[]:rows[items.length+1].results as StoredRelation[];
  return {resolved,stored};
 }

 let snapshot:Awaited<ReturnType<typeof validate>>;
 try{snapshot=await validate();}
 catch(error){const saved=await result(true);if(saved)return saved;throw error;}
 const {resolved,stored}=snapshot;
 const statements:D1PreparedStatement[]=[];
 const saveTarget=(requestKey:string,sql:string,args:unknown[])=>
  db.prepare(`INSERT INTO v2_purchase_admin_commands(request_key,request_hash,actor,result_id)
   SELECT ?,'entry-result',?,(${sql})`).bind(requestKey,actor,...args);
 // Linked BGG and NotBGG references are two identities for the same game.
 if(checkAliases)statements.push(saveTarget(token+':aliases',`SELECT 0 WHERE NOT EXISTS(${aliasSql})`,aliasArgs));
 items.forEach((item,index)=>{
  const ref=item.ref, row=resolved[index], entry=tokens[index];
  if(ref){
   const source=row.source!, arg=ref.source==='bgg'?ref.bggId:Number(ref.notBggId.slice(7));
   if(!item.confirmExisting)statements.push(db.prepare(`INSERT INTO v2_purchase_admin_commands(request_key,request_hash,actor,result_id)
    VALUES(?,CASE WHEN ${existingSql(ref.source)} THEN NULL ELSE 'guard' END,?,0)`).bind(entry.prefix+':existing',arg,arg,actor));
   let gameSql:string;
   if(ref.source==='bgg'){
    statements.push(collectionBggStatement(db,arg,row.bgg!.name,row.type));
    gameSql='SELECT id FROM v2_games WHERE bgg_id=?';
    if(row.cached)statements.push(saveTarget(entry.prefix+':game',`SELECT g.id FROM v2_games g JOIN bgg_games b ON b.bgg_id=g.bgg_id
     WHERE b.bgg_id=? AND b.last_success_at=? AND b.cache_json=?`,[arg,source.last_success_at,source.cache_json]));
   }else{
    gameSql='SELECT game_id FROM notbgg_games WHERE seq=? AND archived_at IS NULL';
    statements.push(saveTarget(entry.prefix+':game',gameSql+' AND game_id=? AND revision=?',[arg,source.game_id,source.revision]));
   }
   const createKey='!purchase-entry:'+entry.prefix;
   statements.push(...collectionCreateStatements(db,item.collection!,{gameSql,gameArg:arg,type:row.type,scope:'production',actor,
    key:createKey,fingerprint:command.hash,createCopy:item.createCopy,seal:item.seal,trade:item.trade}));
   statements.push(saveTarget(entry.collection,'SELECT collection_item_id FROM v2_collection_management WHERE request_key=?',[createKey]));
   if(item.createCopy)statements.push(saveTarget(entry.copy,'SELECT managed_copy_id FROM v2_collection_management WHERE request_key=?',[createKey]));
   return;
  }
  const current=row.current!;
  statements.push(saveTarget(entry.collection,`SELECT c.id FROM v2_collection_items c JOIN v2_games g ON g.id=c.game_id
   LEFT JOIN v2_collection_management m ON m.collection_item_id=c.id LEFT JOIN notbgg_games n ON n.game_id=c.game_id
   WHERE c.id=? AND c.record_scope='production' AND c.game_id=? AND COALESCE(m.revision,0)=?
    AND m.archived_at IS NULL AND n.archived_at IS NULL${item.action==='copy'?" AND c.acquisition_status<>'preordered'":''}`,
   [current.id,current.game_id,current.revision]));
  if(item.revision!==null){
   statements.push(...collectionCopyStatements(db,entry.collection,'production',actor,item.revision,
    {label:null,language:item.language,edition:item.edition},entry.copy,command.hash,false,null,item.seal,item.trade));
   statements.push(saveTarget(entry.copy,'SELECT copy_id FROM v2_collection_copy_commands WHERE request_key=?',[entry.copy]));
  }
 });
 const hasRelation=(rows:StoredRelation[],index:number,type:string)=>{
  const source=ids[index], destination=ids[main!];
  return rows.some(row=>row.relation_type===type&&(
   (row.source_item_id===source&&row.target_item_id===destination)||
   (symmetric.includes(type)&&row.source_item_id===destination&&row.target_item_id===source)
  ));
 };
 const proofs=main===null?[]:items.flatMap((item,index)=>{
  if(index===main)return [];
  const sourceType=resolved[index].type,targetType=resolved[main].type;
  const type=item.relation===undefined?(sourceType==='expansion'?'expansion_of':sourceType==='accessory'?'accessory_for':null):item.relation;
  if(!type)return [];
  if(!isRelationDirectionAllowed(type,sourceType,targetType))throw new HttpError(400,'RELATION_DIRECTION_UNVERIFIED');
  return [{...relationProof(db,tokens[index].collection,tokens[main].collection,type,sourceType,targetType),index,type,existing:hasRelation(stored,index,type)}];
 });
 statements.push(...proofs.filter(proof=>!proof.existing).map(proof=>proof.insert));
 statements.push(purchaseOrderStatement(db,{reference,merchant,date,currency:'TWD',subtotal:amount,
  shipping:0,tax:0,fee:0,discount:0,refunded:0,status,notes}),
  purchaseReceiptStatement(db,token,command.hash,actor,0,targets));
 items.forEach((item,index)=>{
  const price=(item.allocation??0)+(index===main?remainder:0);
  statements.push(...purchaseLineStatements(db,token,index+1,{description:[...resolved[index].name].slice(0,200).join(''),
   quantity:1,price,discount:0},tokens[index].collection,price,'direct'));
 });
 statements.push(purchaseCountStatement(db,token,actor,items.length));
 // Separate the amount proof from the relation proof so relation races have their own error.
 statements.push(saveTarget(token+':amount',`SELECT purchase_order_id FROM v2_purchase_allocations
  WHERE purchase_order_id=${target} GROUP BY purchase_order_id HAVING SUM(allocated_minor)=?`,[token,amount]));
 if(proofs.length)statements.push(db.prepare(`INSERT INTO v2_purchase_admin_commands(request_key,request_hash,actor,result_id)
  SELECT ?,CASE WHEN ${proofs.map(proof=>proof.proof).join(' AND ')} THEN 'guard' ELSE NULL END,?,0`)
  .bind(token+':relations',...proofs.flatMap(proof=>proof.args),actor));

 try{
  const results=await db.batch(statements);
  if(results.some(row=>!row.success))throw new HttpError(503,'DATABASE_UNAVAILABLE');
 }catch(error){
  const saved=await result(true);
  if(saved)return saved;
  const detail=String(error);
  if(/RELATION_CYCLE/i.test(detail))throw new HttpError(409,'RELATION_STATE_CHANGED');
  if(/constraint|allocation|order net|COLLECTION_REVISION_CONFLICT/i.test(detail)){
   const current=await validate();
   if(proofs.some(proof=>current.resolved[proof.index].type!==resolved[proof.index].type||
    current.resolved[main!].type!==resolved[main!].type||(proof.existing&&!hasRelation(current.stored,proof.index,proof.type))))
    throw new HttpError(409,'RELATION_STATE_CHANGED');
   throw new HttpError(409,'PURCHASE_STATE_CHANGED');
  }
  throw error;
 }
 const saved=await result(false);
 if(!saved)throw new HttpError(503,'SERVICE_UNAVAILABLE');
 return saved;
}
