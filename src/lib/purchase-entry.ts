import { writePurchaseEntryItems } from './purchase-entry-items';
import { getGames } from './games';
import { getCatalogGameType } from './game-content';
import { parseGameRef } from './game-identity';
import { readSyncedBggGame } from './bgg-d1-catalog';
import { collectionBggStatement, collectionCreateStatements, collectionIdentitySql, CollectionWriteError,
 isCountingMode, isCreateCopyCondition, validateCollectionInput } from './collection-v2-management';
import { collectionCopyStatements } from './collection-copies';
import { HttpError } from './notbgg-admin-api';
import { fields, text, receipt, purchaseDate, purchaseInteger, purchaseOrderStatement, purchaseReceiptStatement,
 purchaseLineStatements, purchaseCountStatement, purchaseDuplicates } from './purchase-admin';

type SingleEntryResult={orderId:number;collectionId:number;copyId:number|null;replayed:boolean};
type MultiEntryResult=Awaited<ReturnType<typeof writePurchaseEntryItems>>;
export function writePurchaseEntry(db:D1Database,actor:string,key:string|null,body:Record<string,unknown>&{items:unknown[]}):Promise<MultiEntryResult>;
export function writePurchaseEntry(db:D1Database,actor:string,key:string|null,body:Record<string,unknown>&{action:unknown}):Promise<SingleEntryResult>;
export function writePurchaseEntry(db:D1Database,actor:string,key:string|null,body:Record<string,unknown>):Promise<SingleEntryResult|MultiEntryResult>;
export async function writePurchaseEntry(db:D1Database,actor:string,key:string|null,body:Record<string,unknown>){
 if ('items' in body || 'main' in body) return writePurchaseEntryItems(db,actor,key,body);
 fields(body,['action','received','ref','displayName','collectionId','revision','createCopy','seal','trade','countingMode',
  'language','edition','comment','currency','amount','status','date','merchant','reference','notes','confirmExisting','confirmDuplicate']);
 const {action,received,seal,trade,countingMode}=body;
 if (countingMode !== undefined && (action !== 'new' || !isCountingMode(countingMode)))
  throw new HttpError(400,'INVALID_PURCHASE_INPUT');
 if(typeof action!=='string'||!['new','copy','only'].includes(action)||typeof received!=='boolean'||body.currency!=='TWD'
  ||(body.createCopy!==undefined&&typeof body.createCopy!=='boolean')
  ||(body.confirmExisting!==undefined&&typeof body.confirmExisting!=='boolean')
  ||(body.confirmDuplicate!==undefined&&typeof body.confirmDuplicate!=='boolean'))
  throw new HttpError(400,'INVALID_PURCHASE_INPUT');
 const isNew=action==='new', createCopy=action==='copy'||(isNew&&body.createCopy===true);
 const needsArrival=async(id:unknown)=>{
  if(typeof id!=='number'||!Number.isSafeInteger(id)||id<1)return false;
  return !!await db.prepare(`SELECT 1 FROM v2_collection_items c
   LEFT JOIN v2_collection_management m ON m.collection_item_id=c.id
   WHERE c.id=? AND c.record_scope='production' AND c.acquisition_status='preordered' AND m.archived_at IS NULL`)
   .bind(id).first();
 };
 if((createCopy&&!received)||(action!=='new'&&body.createCopy!==undefined)
  ||(!createCopy&&(seal!==undefined||trade!==undefined))){
  if(action==='copy'&&!received&&await needsArrival(body.collectionId))throw new HttpError(409,'ARRIVAL_REQUIRED');
  throw new HttpError(400,'INVALID_PURCHASE_COMBINATION');
 }
 if(createCopy&&(seal==null||trade==null||!isCreateCopyCondition(seal,trade)))
  throw new HttpError(400,'INVALID_COPY_INPUT');

 if(!createCopy&&(body.language!==undefined||body.edition!==undefined))throw new HttpError(400,'COPY_REQUIRED');
 if(!isNew&&(body.ref!==undefined||body.displayName!==undefined||body.comment!==undefined)
  ||isNew&&(body.collectionId!==undefined||body.revision!==undefined)
  ||action==='only'&&body.revision!==undefined)throw new HttpError(400,'INVALID_PURCHASE_COMBINATION');
 const language=text(body.language??'',40)||null,edition=text(body.edition??'',300)||null;
 const amount=purchaseInteger(body.amount), status=body.status??'paid';
 if(typeof status!=='string'||!['open','paid','partially_received','completed','cancelled'].includes(status))
  throw new HttpError(400,'INVALID_PURCHASE_INPUT');
 const date=purchaseDate(body.date??''),merchant=text(body.merchant??'',200),
  reference=text(body.reference??'',200),notes=text(body.notes??'',3000);
 let ref, collection;
 if(isNew){
  try{ref=parseGameRef(body.ref);}catch{throw new HttpError(400,'INVALID_REFERENCE');}
  try{collection=validateCollectionInput({displayName:body.displayName,acquisitionStatus:received?'owned':'preordered',language,edition,comment:body.comment});}
  catch(error){if(error instanceof CollectionWriteError)throw new HttpError(400,error.code);throw error;}
 }
 const collectionId=isNew?null:purchaseInteger(body.collectionId,1,Number.MAX_SAFE_INTEGER);
 const revision=action==='copy'?purchaseInteger(body.revision,0,Number.MAX_SAFE_INTEGER-1):null;
 const confirmExisting=body.confirmExisting===true,confirmDuplicate=body.confirmDuplicate===true;
 const command=await receipt(db,actor,key,{action,received,ref,collection,collectionId,revision,createCopy,seal,trade,
  amount,status,date,merchant,reference,notes,language,edition,confirmExisting,confirmDuplicate,
  ...(countingMode === undefined ? {} : {countingMode})},'purchase-entry');
 const token=command.requestKey, collectionToken=token+':collection', copyToken=token+':copy';
 // Reserve a key prefix the standalone create validator cannot produce.
 const createKey='!purchase-entry:'+token;
 const result=async(replayed:boolean)=>{
  const saved=await db.prepare(`SELECT o.request_hash,o.result_id orderId,c.result_id collectionId,p.result_id copyId
   FROM v2_purchase_admin_commands o
   JOIN v2_purchase_admin_commands c ON c.request_key=?
   LEFT JOIN v2_purchase_admin_commands p ON p.request_key=?
   WHERE o.request_key=?`).bind(collectionToken,copyToken,token)
   .first<{request_hash:string;orderId:number;collectionId:number;copyId:number|null}>();
  if(!saved)return null;
  const {request_hash,...ids}=saved;
  if(request_hash!==command.hash)throw new HttpError(409,'IDEMPOTENCY_CONFLICT');
  return {...ids,replayed};
 };
 const previous=await result(true);
 if(previous)return previous;
 const statements:D1PreparedStatement[]=[];
 // The companion rows record immutable IDs for replay even if the editor later changes
 // the order lines. A missing target produces NULL in the required result_id column.
 const saveTarget=(target:string,sql:string,args:(string|number|null)[])=>
  db.prepare(`INSERT INTO v2_purchase_admin_commands(request_key,request_hash,actor,result_id)
   SELECT ?, 'entry-result', ?, (${sql})`).bind(target,actor,...args);
 let description:string;
 if(ref&&collection){
  description=collection.displayName;
  const arg=ref.source==='bgg'?ref.bggId:Number(ref.notBggId.slice(7));
  const identity=collectionIdentitySql(ref.source);
  const existing=`EXISTS(SELECT 1 FROM (${identity}) g JOIN v2_collection_items c ON c.game_id=g.id
   LEFT JOIN v2_collection_management m ON m.collection_item_id=c.id
   WHERE c.record_scope='production' AND m.archived_at IS NULL)`;
  // Confirm before inserting the new collection, which would otherwise match its own identity.
  if(!confirmExisting)statements.push(db.prepare(`INSERT INTO v2_purchase_admin_commands(request_key,request_hash,actor,result_id)
   VALUES(?,CASE WHEN ${existing} THEN NULL ELSE 'guard' END,?,0)`).bind(token+':existing',arg,arg,actor));
  let gameSql:string, type:string;
  if(ref.source==='bgg'){
   const staticGame=getGames().find(g=>g.bggId===arg&&g.bgg);
   // Capture the local cache version before resolving the game. A sync between either
   // read and the batch must leave the exact same source row for the write to proceed.
   const snapshot=staticGame?null:await db.prepare('SELECT last_success_at,cache_json FROM bgg_games WHERE bgg_id=?')
    .bind(arg).first<{last_success_at:string|null;cache_json:string|null}>();
   const game=staticGame??(snapshot?await readSyncedBggGame(db,arg):null);
   if(!game)throw new HttpError(404,'INVALID_REFERENCE');
   type=getCatalogGameType(game.bgg!.gameType);
   statements.push(collectionBggStatement(db,arg,game.name,type));
   gameSql='SELECT id FROM v2_games WHERE bgg_id=?';
   if(snapshot){
    statements.push(saveTarget(token+':game',`SELECT g.id FROM v2_games g JOIN bgg_games b ON b.bgg_id=g.bgg_id
     WHERE b.bgg_id=? AND b.last_success_at=? AND b.cache_json=?`,
     [arg,snapshot.last_success_at,snapshot.cache_json]));
   }
  }else{
   const game=await db.prepare('SELECT game_id,type,revision FROM notbgg_games WHERE seq=? AND archived_at IS NULL')
    .bind(arg).first<{game_id:number;type:string;revision:number}>();
   if(!game)throw new HttpError(404,'INVALID_REFERENCE');
   type=getCatalogGameType(game.type);
   statements.push(saveTarget(token+':game','SELECT game_id FROM notbgg_games WHERE seq=? AND archived_at IS NULL AND game_id=? AND revision=?',[arg,game.game_id,game.revision]));
   gameSql='SELECT game_id FROM notbgg_games WHERE seq=? AND archived_at IS NULL';
  }
  statements.push(...collectionCreateStatements(db,collection,{gameSql,gameArg:arg,type,scope:'production',actor,
   key:createKey,fingerprint:command.hash,createCopy,seal,trade,countingMode}));
  statements.push(saveTarget(collectionToken,'SELECT collection_item_id FROM v2_collection_management WHERE request_key=?',[createKey]));
  if(createCopy)statements.push(saveTarget(copyToken,'SELECT managed_copy_id FROM v2_collection_management WHERE request_key=?',[createKey]));
 }else{
  const current=await db.prepare(`SELECT c.acquisition_status,c.display_name,c.game_id,c.record_scope,m.archived_at,COALESCE(m.revision,0) revision,
    g.id resolved,n.archived_at source_archived
   FROM v2_collection_items c LEFT JOIN v2_collection_management m ON m.collection_item_id=c.id
   LEFT JOIN v2_games g ON g.id=c.game_id LEFT JOIN notbgg_games n ON n.game_id=c.game_id WHERE c.id=?`)
   .bind(collectionId).first<{acquisition_status:string;display_name:string;game_id:number;record_scope:string;archived_at:string|null;
    revision:number;resolved:number|null;source_archived:string|null}>();
  if(!current||current.record_scope!=='production')throw new HttpError(404,'NOT_FOUND');
  if(current.archived_at)throw new HttpError(409,'ARCHIVED');
  if(action==='copy'&&current.acquisition_status==='preordered'){
   const saved=await result(true);
   if(saved)return saved;
   throw new HttpError(409,'ARRIVAL_REQUIRED');
  }
  if(!current.resolved||current.source_archived)throw new HttpError(409,'INVALID_REFERENCE');
  if(revision!==null&&current.revision!==revision){
   const saved=await result(true);
   if(saved)return saved;
   throw new HttpError(409,'COPY_STATE_CHANGED');
  }
  description=current.display_name;
  statements.push(saveTarget(collectionToken,`SELECT c.id FROM v2_collection_items c
   JOIN v2_games g ON g.id=c.game_id
   LEFT JOIN v2_collection_management m ON m.collection_item_id=c.id
   LEFT JOIN notbgg_games n ON n.game_id=c.game_id
   WHERE c.id=? AND c.record_scope='production' AND c.game_id=? AND COALESCE(m.revision,0)=?
    AND m.archived_at IS NULL AND n.archived_at IS NULL${action==='copy'?" AND c.acquisition_status<>'preordered'":''}`,[collectionId,current.game_id,current.revision]));
  if(revision!==null&&collectionId!==null){
   statements.push(...collectionCopyStatements(db,collectionToken,'production',actor,revision,
    {label:null,language,edition},copyToken,command.hash,false,null,seal,trade));
   statements.push(saveTarget(copyToken,'SELECT copy_id FROM v2_collection_copy_commands WHERE request_key=?',[copyToken]));
  }
 }
 const targets=JSON.stringify(!isNew&&status!=='cancelled'&&!confirmDuplicate?[collectionId]:[]);
 statements.push(purchaseOrderStatement(db,{reference,merchant,date,currency:'TWD',subtotal:amount,
  shipping:0,tax:0,fee:0,discount:0,refunded:0,status,notes}),
  purchaseReceiptStatement(db,token,command.hash,actor,0,targets),
  ...purchaseLineStatements(db,token,1,{description:[...description].slice(0,200).join(''),quantity:1,price:amount,discount:0},
   collectionToken,amount,'direct'),
  purchaseCountStatement(db,token,actor,1));
 try{
  await db.batch(statements);
 }catch(error){
  const saved=await result(true);
  if(saved)return saved;
  const detail=String(error);
  if(/NOT NULL constraint failed: v2_purchase_admin_commands\.request_hash/i.test(detail)){
   if(isNew)throw new HttpError(409,'EXISTING_COLLECTION_CONFIRM_REQUIRED');
   throw await purchaseDuplicates(db,0,targets);
  }
  if(action==='copy'&&/NOT NULL constraint failed: v2_purchase_admin_commands\.result_id/i.test(detail)
   &&await needsArrival(collectionId))throw new HttpError(409,'ARRIVAL_REQUIRED');
  if(/constraint|allocation|order net|COLLECTION_REVISION_CONFLICT/i.test(detail))throw new HttpError(409,'PURCHASE_STATE_CHANGED');
  throw error;
 }
 const saved=await result(false);
 if(!saved)throw new HttpError(503,'SERVICE_UNAVAILABLE');
 return saved;
}
