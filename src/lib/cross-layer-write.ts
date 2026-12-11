import {checkedRelationRead} from './effective-game-relations';
import {readCrossLayerCollections,readCrossLayerRelations,readRelationCycle} from './cross-layer-relations';
import {formatNotBggId} from './game-identity';
import {HttpError} from './notbgg-admin-api';
import {collectionRelationTypes,digest,endpoints,isRelationDirectionAllowed,relationEndpointCondition,relationInsert} from './relation-admin';

const saveFields=['action','domain','id','revision','sourceGameId','targetGameId','confirmed','sourceId','targetId','type','notes'];
const addFields=saveFields.slice(0,7);
const types=new Set<string>(collectionRelationTypes.filter(type=>type!=='bundle_contains'));
const symmetric=new Set(['standalone_related','same_series','integrates_with']);
const nonnegative=(value:unknown): value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0;
const invalid=()=>new HttpError(400,'INVALID_RELATION');
const unavailable=()=>new HttpError(503,'RELATION_GAME_UNAVAILABLE');
const blocked=()=>new HttpError(400,'RELATION_GAME_BLOCKED');

function parse(body:Record<string,unknown>,key:string|null){
 const save=body.action==='save-with-game';
 const fields=save?saveFields:addFields;
 const {id,revision,sourceGameId,targetGameId,sourceId,targetId,type,confirmed}=body;
 if(!key||!/^[A-Za-z0-9_-]{8,128}$/.test(key)||Object.keys(body).length!==fields.length||
  !fields.every(field=>Object.hasOwn(body,field))||body.domain!=='collection'||!nonnegative(id)||!nonnegative(revision)||
  !nonnegative(sourceGameId)||!nonnegative(targetGameId)||typeof confirmed!=='boolean')throw invalid();
 if(save){
  if(id||revision||!nonnegative(sourceId)||!nonnegative(targetId)||!sourceId||!targetId||sourceId===targetId||
   typeof type!=='string'||!types.has(type)||body.notes!=='')throw invalid();
  return {save,id,revision,sourceGameId,targetGameId,sourceId,targetId,type,confirmed,key};
 }
 if(body.action!=='add-game'||!id)throw invalid();
 return {save,id,revision,sourceGameId,targetGameId,sourceId:0,targetId:0,type:'',confirmed,key};
}

// Capture both the direct endpoint and the active link, including the linked BGG cache.
// A NULL link is evidence too: a link added between assessment and INSERT invalidates the decision.
const gameSnapshot=`SELECT json_object('gameType',g.game_type,'bggId',g.bgg_id,'seq',n.seq,'notBggType',n.type,
 'archivedAt',n.archived_at,'cache',b.cache_json,'cacheSuccess',b.last_success_at,
 'linkId',l.id,'linkedSeq',l.seq,'linkedBggId',l.candidate_bgg_id,'linkedBggGame',l.bgg_game_id,
 'primarySource',l.primary_source,'linkedNotBggGame',ln.game_id,'linkedNotBggArchived',ln.archived_at,
 'linkedCache',lb.cache_json,'linkedCacheSuccess',lb.last_success_at) snapshot
 FROM v2_games g LEFT JOIN notbgg_games n ON n.game_id=g.id
 LEFT JOIN bgg_games b ON b.bgg_id=g.bgg_id
 LEFT JOIN notbgg_bgg_links l ON l.status='linked' AND (l.seq=n.seq OR l.candidate_bgg_id=g.bgg_id)
 LEFT JOIN notbgg_games ln ON ln.seq=l.seq
 LEFT JOIN bgg_games lb ON lb.bgg_id=l.candidate_bgg_id
 WHERE g.id=?`;

async function snapshot(db:D1Database,id:number){
 const rows=await checkedRelationRead(db.prepare(gameSnapshot).bind(id).all<{snapshot:string}>(),1);
 return rows[0]?.snapshot;
}

function equivalent(source:string,target:string,reverse:boolean){
 return `relation_type=? AND ((${source} IN (SELECT value FROM json_each(?)) AND ${target} IN (SELECT value FROM json_each(?)))`+
  (reverse?` OR (${target} IN (SELECT value FROM json_each(?)) AND ${source} IN (SELECT value FROM json_each(?)))`:'')+')';
}

function matchArgs(type:string,source:number[],target:number[]){
 const ids=[JSON.stringify(source),JSON.stringify(target)];
 return [type,...ids,...(symmetric.has(type)?ids:[])];
}

type GameSnapshot={
 gameType:string;bggId:number|null;seq:number|null;notBggType:string|null;archivedAt:string|null;
 cache:string|null;cacheSuccess:string|null;
 linkedBggId:number|null;linkedBggGame:number|null;linkedNotBggGame:number|null;linkedNotBggArchived:string|null;
 linkedCache:string|null;linkedCacheSuccess:string|null;
};

function aliasIds(id:number,snapshot:GameSnapshot){
 // A BGG row can also be represented by the active NotBGG end of its link.
 const {bggId,linkedBggGame,linkedNotBggGame,linkedNotBggArchived}=snapshot;
 const alias=bggId===null?linkedBggGame:linkedNotBggArchived===null?linkedNotBggGame:null;
 return typeof alias==='number'?[id,alias]:[id];
}

function command(db:D1Database,key:string,hash:string){
 return db.prepare(`INSERT INTO v2_relation_admin_commands(request_key,request_hash,result_id)
  VALUES(?,?,CASE WHEN changes()=1 THEN last_insert_rowid() ELSE NULL END)`).bind(key,hash);
}

export async function writeCrossLayerRelation(db:D1Database,actor:string,key:string|null,body:Record<string,unknown>){
 const input=parse(body,key);
 const {save,id,revision,sourceGameId,targetGameId,confirmed}=input;
 const [requestKey,gameKey,hash]=await Promise.all([
  digest(['relation-admin',actor,input.key]),digest(['relation-admin-game',actor,input.key]),
  digest(Object.fromEntries(Object.entries(body).sort(([a],[b])=>a.localeCompare(b)))),
 ]);
 const replay=async()=>{
  type CommandRow={request_key:string;request_hash:string;result_id:number};
  let rows:CommandRow[];
  try{
   rows=await checkedRelationRead(db.prepare(`SELECT request_key,request_hash,result_id FROM v2_relation_admin_commands
    WHERE request_key IN (?,?)`).bind(requestKey,gameKey).all<CommandRow>());
  }catch(cause){
   // An unreadable command store leaves any earlier attempt with this key unconfirmed.
   throw new Error('Cross-layer replay lookup unavailable',{cause});
  }
  const primary=rows.find(row=>row.request_key===requestKey);
  if(!primary)return null;
  if(primary.request_hash!==hash)throw new HttpError(409,'IDEMPOTENCY_CONFLICT');
  const game=rows.find(row=>row.request_key===gameKey);
  if(game&&game.request_hash!==hash)throw new Error('Cross-layer replay records disagree');
  return {id:save?primary.result_id:id,game:!save||game
   ? {state:'created' as const,id:(game??primary).result_id} : {state:'existing' as const},replayed:true};
 };
 const previous=await replay();
 if(previous)return previous;
 let submitted=false;
 try{
  const {source_item_id:sourceId,target_item_id:targetId,relation_type:type}=save
   ? {source_item_id:input.sourceId,target_item_id:input.targetId,relation_type:input.type}
   : await readCombination();
  async function readCombination(){
   const row=(await checkedRelationRead(db.prepare(`SELECT source_item_id,target_item_id,relation_type FROM v2_collection_relations
    WHERE id=? AND admin_revision=? AND archived_at IS NULL`).bind(id,revision).all<{
     source_item_id:number;target_item_id:number;relation_type:string;
    }>()))[0];
   if(!row)throw new HttpError(409,'RELATION_COLLECTION_STATE_CHANGED');
   return row;
  }
  if(!types.has(type))throw invalid();

  const data=await readCrossLayerCollections(db);
  const collectionSource=data.collections.find(row=>row.id===sourceId);
  const collectionTarget=data.collections.find(row=>row.id===targetId);
  const assertPreview=(source:unknown,target:unknown)=>{
   if((source??0)!==sourceGameId||(target??0)!==targetGameId)throw new HttpError(409,'RELATION_PREVIEW_STALE');
  };
  if(!collectionSource||!collectionTarget)throw new HttpError(400,'INVALID_RELATION_REFERENCE');
  assertPreview(collectionSource.game_id,collectionTarget.game_id);
  const collection=await endpoints(db,'collection',sourceId,targetId).catch(error=>{
   if(error instanceof HttpError&&error.status===400&&sourceGameId&&targetGameId)return null;
   throw error;
  });
  if(collection){
   assertPreview(collection.a.game_id,collection.b.game_id);
   if(!isRelationDirectionAllowed(type,collection.sourceType,collection.targetType,collection.targetBundleIsBase))
    throw new HttpError(400,'RELATION_DIRECTION_UNVERIFIED');
  }else if(collectionSource.record_scope!==collectionTarget.record_scope||collectionSource.archived_at!==null||collectionTarget.archived_at!==null){
   throw new HttpError(400,'INVALID_RELATION_REFERENCE');
  }

  const [sourceSnapshot,targetSnapshot,games]=await Promise.all([
   snapshot(db,sourceGameId),snapshot(db,targetGameId),
   checkedRelationRead(db.prepare(`SELECT g.id,g.bgg_id,n.seq FROM v2_games g LEFT JOIN notbgg_games n ON n.game_id=g.id
    WHERE n.archived_at IS NULL AND (g.bgg_id IS NOT NULL OR n.seq IS NOT NULL)`).all<{
     id:number;bgg_id:number|null;seq:number|null;
    }>()),
  ]);
  const sourceEvidence=sourceSnapshot?JSON.parse(sourceSnapshot) as GameSnapshot:null;
  const targetEvidence=targetSnapshot?JSON.parse(targetSnapshot) as GameSnapshot:null;
  // The shared assessment must use the same cache bytes the transaction will pin.
  const expected={caches:new Map<number,string|null>(),identities:new Map<number,string>()};
  for(const [id,evidence] of [[sourceGameId,sourceEvidence],[targetGameId,targetEvidence]] as const){
   if(!evidence)continue;
   if(evidence.bggId!==null)expected.caches.set(evidence.bggId,evidence.cacheSuccess===null?null:evidence.cache);
   if(evidence.linkedBggId!==null)expected.caches.set(evidence.linkedBggId,evidence.linkedCacheSuccess===null?null:evidence.linkedCache);
   if(evidence.archivedAt!==null)continue;
   const bggId=evidence.bggId??evidence.linkedBggId;
   if(bggId!==null)expected.identities.set(id,'bgg:'+bggId);
   else if(evidence.seq!==null)expected.identities.set(id,formatNotBggId(evidence.seq));
  }
  const cross=await readCrossLayerRelations(db,games,data,expected);
  let gamePair:Awaited<ReturnType<typeof endpoints>>|undefined;
  if(sourceEvidence&&targetEvidence&&sourceGameId!==targetGameId){
   gamePair=await endpoints(db,'game',sourceGameId,targetGameId).catch(error=>{
    if(error instanceof HttpError&&error.status===400)return undefined;
    throw error;
   });
   if(gamePair)for(const [row,evidence] of [[gamePair.a,sourceEvidence],[gamePair.b,targetEvidence]] as const){
    if(row.game_type!==evidence.gameType||row.bgg_id!==evidence.bggId||row.seq!==evidence.seq||
     row.notbgg_type!==evidence.notBggType||row.cache_json!==evidence.cache)throw new HttpError(409,'RELATION_GAME_STATE_CHANGED');
   }
  }
  const assessment=await cross.assess(sourceId,targetId,type,gamePair);
  if(assessment.state==='blocked'||assessment.state==='not_applicable')throw blocked();
  if(assessment.state!=='linked'&&assessment.state!=='addable')throw unavailable();
  if(!save&&assessment.state==='linked')throw new HttpError(409,'RELATION_GAME_EXISTS');
  if(!sourceEvidence||!targetEvidence||!collection||!gamePair)throw blocked();

  const game=relationEndpointCondition('game',sourceGameId,targetGameId,gamePair);
  const holding=relationEndpointCondition('collection',sourceId,targetId,collection);
  const collectionCondition=`${holding.guard} AND EXISTS(SELECT 1 FROM v2_collection_items s
   JOIN v2_collection_items t ON t.id=? WHERE s.id=? AND s.game_id=? AND t.game_id=?
   AND s.record_scope=? AND t.record_scope=?
   AND NOT EXISTS(SELECT 1 FROM notbgg_games WHERE game_id IN (s.game_id,t.game_id) AND archived_at IS NOT NULL))`;
  const collectionProof=[...holding.proof,targetId,sourceId,sourceGameId,targetGameId,collection.a.record_scope,collection.b.record_scope];
  const gameCondition=`${game.guard} AND (${gameSnapshot}) IS ? AND (${gameSnapshot}) IS ?`;
  const gameProof=[...game.proof,sourceGameId,sourceSnapshot,targetGameId,targetSnapshot];
  const collectionMatch=equivalent('source_item_id','target_item_id',symmetric.has(type));
  const collectionArgs=matchArgs(type,[sourceId],[targetId]);
  const gameMatch=equivalent('source_game_id','target_game_id',symmetric.has(type));
  const gameArgs=matchArgs(type,aliasIds(sourceGameId,sourceEvidence),aliasIds(targetGameId,targetEvidence));
  const collectionDuplicate=`NOT EXISTS(SELECT 1 FROM v2_collection_relations WHERE ${collectionMatch})`;
  const manualMatch=`SELECT 1 FROM v2_game_relations WHERE relation_source='manual' AND ${gameMatch}`;
  const siteMatch=`SELECT 1 FROM site_game_relations WHERE archived_at IS NULL AND ${gameMatch}`;
  const gameDuplicate=`NOT EXISTS(${manualMatch}) AND NOT EXISTS(${siteMatch})`;
  const additionGuard=`EXISTS(SELECT 1 FROM v2_collection_relations WHERE id=? AND admin_revision=? AND archived_at IS NULL
   AND source_item_id=? AND target_item_id=? AND relation_type=?)`;
  const additionProof=[id,revision,sourceId,targetId,type];

  const linked=assessment.state==='linked';
  const requiresStoredEvidence=linked&&!assessment.sources.includes('bgg');
  const linkedCondition=linked
   ? gameCondition+(requiresStoredEvidence
    ? ` AND (EXISTS(${manualMatch} AND archived_at IS NULL) OR EXISTS(${siteMatch}))`:'')
   : '';
  const linkedProof=linked?[...gameProof,...(requiresStoredEvidence?[...gameArgs,...gameArgs]:[])]:[];
  // Each command must directly follow its INSERT. The NOT NULL constraint makes a
  // zero-row guarded INSERT abort the whole batch, including the other layer.
  const batch:D1PreparedStatement[]=[];
  if(save)batch.push(relationInsert(db,false,[sourceId,targetId,type,''],collectionCondition+(linked?' AND '+linkedCondition:''),collectionDuplicate,
   [...collectionProof,...linkedProof],collectionArgs),command(db,requestKey,hash));
  if(!linked)batch.push(relationInsert(db,true,[sourceGameId,targetGameId,type,'',Number(confirmed)],
   save?gameCondition:`${gameCondition} AND ${collectionCondition} AND ${additionGuard}`,gameDuplicate,
   save?gameProof:[...gameProof,...collectionProof,...additionProof],[...gameArgs,...gameArgs]),command(db,save?gameKey:requestKey,hash));
  try{
   submitted=true;
   const results=await db.batch<{id:number}>(batch);
   if(results.some(result=>!result.success)||!results[0]?.results[0])throw new Error('Cross-layer batch result unavailable');
   return {id:save?results[0].results[0].id:id,
    game:linked?{state:'existing' as const}:{state:'created' as const,id:results[save?2:0].results[0].id},replayed:false};
  }catch(error){
   const saved=await replay();
   if(saved)return saved;
   if(!/constraint|RELATION_CYCLE/i.test(String(error)))throw new Error('Cross-layer batch outcome unavailable',{cause:error});
   // Diagnose the failed conditions after rollback. A transient race may leave no evidence.
   const proof=(condition:string,args:unknown[])=>checkedRelationRead(db.prepare(`SELECT 1 WHERE ${condition}`).bind(...args).all());
   const collectionChanged=async()=>!(await proof(collectionCondition+' AND '+(save?collectionDuplicate:additionGuard),
    [...collectionProof,...(save?collectionArgs:additionProof)])).length;
   const gameChanged=async()=>!(await proof(linked?linkedCondition:gameCondition+' AND '+gameDuplicate,
    linked?linkedProof:[...gameProof,...gameArgs,...gameArgs])).length;
   const cycle=/RELATION_CYCLE/i.test(String(error));
   let code='RELATION_STATE_CHANGED';
   try{
    if(await collectionChanged()||cycle&&save&&await readRelationCycle(db,'collection',sourceId,targetId,type))
     code='RELATION_COLLECTION_STATE_CHANGED';
    else if(await gameChanged()||cycle&&!linked&&await readRelationCycle(db,'game',sourceGameId,targetGameId,type))
     code='RELATION_GAME_STATE_CHANGED';
   }catch{
    // A failed diagnostic cannot identify which guard rejected the transaction.
    throw new HttpError(409,'RELATION_STATE_CHANGED');
   }
   throw new HttpError(409,code);
  }
 }catch(error){
  if(submitted)throw error;
  // A matching request may commit while this request is still doing its preflight.
  const saved=await replay();
  if(saved)return saved;
  if(error instanceof HttpError&&error.code!=='DATABASE_UNAVAILABLE'&&error.code!=='RELATIONS_UNAVAILABLE')throw error;
  throw unavailable();
 }
}
