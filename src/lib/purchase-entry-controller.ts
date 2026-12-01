import { gameCatalogKey,type GameRef } from './game-identity';
import { initializeGamePicker } from './game-picker-controller';
import { collectionPickerOutcome, collectionPickerRequests, mergeCollectionPickerPages } from './collection-picker';
import type { DuplicatePurchase } from './purchase-admin';

export function initializePurchaseEntry(root:HTMLElement){
 const find=<T extends HTMLElement=HTMLElement>(selector:string)=>root.querySelector<T>(selector)!;
 const form=find<HTMLFormElement>('[data-entry-form]');
 if(!form)return;
 const field=(name:string)=>form.elements.namedItem(name) as HTMLInputElement;
 const feedback=find('[data-entry-feedback]'), pickerStatus=find('[data-entry-status]');
 const selection=find('[data-entry-selection]'), query=find<HTMLInputElement>('[data-entry-query]');
 const copyChoice=field('createCopy'), confirmDuplicate=field('confirmDuplicate');
 const duplicate=find('[data-entry-duplicate]'), matches=find('[data-entry-matches]');
 const save=find<HTMLButtonElement>('[data-entry-save]');
 const lang=root.dataset.lang==='en'?'en':'zh-TW';
 const strings=root.dataset;
 let busy=false, dirty=false, confirmExisting=false, existingRequired=false, preorderSet=false;
 let game:GameRef|null=null, gameName='';
 let target:{id:number;name:string;revision:number;preordered:boolean}|null=null;
 let command:{snapshot:string;key:string}|null=null;
 const toggle=(selector:string,show:boolean)=>{
  const el=find<HTMLFieldSetElement>(selector);
  el.hidden=!show;
  el.disabled=!show;
 };
 const message=(value:string)=>{pickerStatus.textContent=value;};
 async function fetchJson(url:string,method='GET',body?:unknown,key?:string|null,timeoutMs=15000){
  const response=await fetch(url,{method,signal:AbortSignal.timeout(timeoutMs),headers:{
   'Content-Type':'application/json','X-NotBGG-Request':'1',...(key?{'Idempotency-Key':key}:{}),
  },body:body===undefined?undefined:JSON.stringify(body)});
  const result=await response.json() as {data:any;error?:{code?:string;duplicates?:DuplicatePurchase[]}};
  if(!response.ok)throw Object.assign(new Error(response.status+' · '+(result.error?.code??'SERVICE_UNAVAILABLE')),{
   status:response.status,duplicates:result.error?.duplicates as DuplicatePurchase[]|undefined,
  });
  return result.data;
 }
 function refresh(){
  const received=field('received').value==='yes';
  const copyRadio=find<HTMLInputElement>('[name=action][value=copy]');
  const preorder=!!target?.preordered&&field('action').value!=='new';
  const arrival=find<HTMLAnchorElement>('[data-entry-arrival]');
  arrival.hidden=!preorder;
  if(target)arrival.href='/admin/purchases/arrival?'+new URLSearchParams({collection:String(target.id),lang});
  copyRadio.disabled=!received||!!target?.preordered;
  if(copyRadio.disabled&&copyRadio.checked)find<HTMLInputElement>('[name=action][value=only]').checked=true;
  const action=field('action').value, isNew=action==='new';
  const createsCopy=action==='copy'||(isNew&&received&&copyChoice.checked);
  find('[data-entry-game]').hidden=!isNew;
  toggle('[data-entry-existing]',!isNew);
  toggle('[data-entry-new]',isNew);
  toggle('[data-entry-copy]',createsCopy);
  find('[data-entry-copy-choice]').hidden=!received;
  copyChoice.disabled=!received;
  find('[data-entry-comment]').hidden=!isNew;
  field('comment').disabled=!isNew;
  duplicate.hidden=(!isNew&&duplicate.dataset.active==='true')?false:true;
  find('[data-entry-acquisition]').textContent=(received?strings.owned:strings.preordered)??'';
  const item=isNew?field('displayName').value.trim():target?.name;
  find('[data-entry-summary]').textContent=[
   item,isNew?strings.newRecord:strings.existingRecord,createsCopy?strings.oneCopy:strings.noCopy,
   field('amount').value?field('amount').value+' TWD':null,
  ].filter(Boolean).join(' · ');
  const missing=[
   isNew&&!game&&strings.missGame,isNew&&!!game&&!item&&strings.missName,isNew&&existingRequired&&strings.missConfirm,
   !isNew&&!target&&strings.missCollection,
   (!field('amount').value||!field('amount').validity.valid)&&strings.missAmount,
   createsCopy&&!field('seal').value&&strings.missSeal,createsCopy&&!field('trade').value&&strings.missTrade,
   !duplicate.hidden&&!confirmDuplicate.checked&&strings.missDuplicate,
  ].filter(Boolean);
  find('[data-entry-missing]').hidden=!missing.length;
  find('[data-entry-missing-list]').textContent=missing.join(strings.separator??', ');
  save.disabled=busy||missing.length>0;
 }
 async function run(action:()=>Promise<void>){
  if(busy)return;
  busy=true;
  refresh();
  message(strings.working??'');
  try{await action();}
  catch(error){message(error instanceof Error?error.message:strings.unavailable??'');pickerStatus.focus();}
  finally{busy=false;refresh();}
 }
 const {recheck}=initializeGamePicker(root,{en:lang==='en',scope:'production',api:fetchJson,run,message,
  onInput:()=>{dirty=true;},
  onSelect:row=>{
   game=row.ref;
   const picked=find('[data-entry-picked]');
   picked.querySelector('span')!.textContent=row.name+' · '+gameCatalogKey(row.ref);
   picked.hidden=false;
   confirmExisting=false;
   const name=field('displayName');
   if(!name.value.trim()||name.value===gameName)name.value=row.name;
   gameName=row.name;
   dirty=true;
  },
  setConfirmation:required=>{existingRequired=required;refresh();},
  onOverride:()=>{confirmExisting=true;refresh();field('displayName').focus();},
  existingLabel:strings.useExisting,
  onExisting:item=>void run(async()=>{
   await select(item.id);
   // Received goods add a copy to that record; goods not yet here only add the purchase.
   find<HTMLInputElement>(`[name=action][value=${field('received').value==='yes'?'copy':'only'}]`).checked=true;
   query.value=String(item.id);
   dirty=true;
   refresh();
   field('amount').focus();
  }),
 });
 function resetDuplicate(){
  delete duplicate.dataset.active;
  confirmDuplicate.checked=false;
 }
 async function select(id:number){
  const {item:row}=await fetchJson('/api/admin/collection/'+id+'?scope=production');
  if(row.archived_at)throw new Error('ARCHIVED');
  if(!row.resolved_game||row.source_archived)throw new Error('INVALID_REFERENCE');
  target={id,revision:Number(row.revision),name:String(row.display_name),preordered:row.acquisition_status==='preordered'};
  if(target.preordered){
   preorderSet=preorderSet||field('received').value==='yes';
   find<HTMLInputElement>('[name=received][value=no]').checked=true;
  }else if(preorderSet){
   // Undo only the default this page chose for a preorder, never the person's own choice.
   preorderSet=false;
   find<HTMLInputElement>('[name=received][value=yes]').checked=true;
  }
  selection.textContent='#'+id+' · '+target.name;
  matches.replaceChildren();
  resetDuplicate();
  message('');
 }
 async function search(){
  matches.replaceChildren();
  const value=query.value.trim();
  if(!value){message(strings.noResults??'');return;}
  const pages=await Promise.all(collectionPickerRequests(value,0).map(async request=>{
   const response=await fetch(request.url,{signal:AbortSignal.timeout(8000)});
   return {request,page:collectionPickerOutcome(response.ok,await response.json())};
  }));
  const {rows}=mergeCollectionPickerPages(pages);
  for(const row of rows.filter(row=>!row.archived)){
   const button=document.createElement('button');
   button.type='button';
   button.textContent='#'+row.id+' · '+row.name;
   button.onclick=()=>void run(async()=>{await select(row.id);dirty=true;query.focus();});
   matches.appendChild(button);
  }
  message(matches.childElementCount?'':strings.noResults??'');
 }
 find('[data-entry-search]').onclick=()=>void run(search);
 query.addEventListener('keydown',event=>{
  if(event.key==='Enter'){event.preventDefault();void run(search);}
 });
 query.addEventListener('input',()=>{
  target=null;
  selection.textContent='';
  matches.replaceChildren();
  resetDuplicate();
 });
 form.addEventListener('input',event=>{
  if((event.target as HTMLInputElement).name==='received')preorderSet=false;
  dirty=true;refresh();
 });
 window.addEventListener('beforeunload',event=>{if(dirty){event.preventDefault();}});
 form.addEventListener('submit',async event=>{
  event.preventDefault();
  if(busy||save.disabled)return;
  const raw=new FormData(form), action=String(raw.get('action')), received=raw.get('received')==='yes';
  const makeCopy=action==='copy'||(action==='new'&&received&&raw.has('createCopy'));
  const body={
   action,received,currency:'TWD',amount:Number(raw.get('amount')),status:raw.get('status'),date:raw.get('date'),
   merchant:raw.get('merchant'),reference:raw.get('reference'),notes:raw.get('notes'),
   ...(action==='new'?{ref:game,displayName:raw.get('displayName'),comment:raw.get('comment'),createCopy:makeCopy,confirmExisting}
    :{collectionId:target!.id,...(action==='copy'?{revision:target!.revision}:{}),confirmDuplicate:!duplicate.hidden&&confirmDuplicate.checked}),
   ...(makeCopy?{seal:raw.get('seal'),trade:raw.get('trade'),language:raw.get('language'),edition:raw.get('edition')}:{}),
  };
  const snapshot=JSON.stringify(body);
  if(command?.snapshot!==snapshot)command={snapshot,key:crypto.randomUUID()};
  busy=true;
  refresh();
  feedback.textContent=strings.working??'';
  try{
   const result=await fetchJson('/api/admin/purchases/entry','POST',body,command.key);
   const collection=find<HTMLAnchorElement>('[data-entry-collection]');
   const order=find<HTMLAnchorElement>('[data-entry-order]');
   collection.href='/admin/collection/'+result.collectionId+'?lang='+lang;
   order.href='/admin/purchases?id='+result.orderId+'&lang='+lang;
   find('[data-entry-work]').hidden=true;
   const links=find('[data-entry-result]');
   links.hidden=false;
   dirty=false;
   message(strings.saved??'');
   links.focus();
  }catch(error){
   if(error instanceof Error){
    const failure=error as Error & {status?:number;duplicates?:DuplicatePurchase[]};
    if(failure.duplicates){
     const list=find('[data-entry-duplicates]');
     list.replaceChildren();
     const statusLabels=Array.from(form.querySelectorAll('select[name=status] option'));
     for(const row of failure.duplicates){
      const li=document.createElement('li'),link=document.createElement('a');
      link.href='/admin/purchases?id='+row.id+'&lang='+lang;
      const orderStatus=statusLabels.find(option=>option.getAttribute('value')===row.status)?.textContent;
      link.textContent=['#'+row.id,row.date,row.merchant,row.currency+' '+row.amount,orderStatus].filter(Boolean).join(' · ');
      li.appendChild(link);list.appendChild(li);
     }
     duplicate.dataset.active='true';
     confirmDuplicate.checked=false;
    }
    const code=failure.message.split(' · ')[1]??'';
    const known:Record<string,string|undefined>={
     EXISTING_COLLECTION_CONFIRM_REQUIRED:strings.errorExisting,COPY_STATE_CHANGED:strings.errorChanged,
     ARRIVAL_REQUIRED:strings.errorArrival,
     PURCHASE_STATE_CHANGED:strings.errorChanged,ARCHIVED:strings.errorArchived,
     INVALID_REFERENCE:strings.errorReference,NOT_FOUND:strings.errorReference,RATE_LIMITED:strings.errorBusy,
     PURCHASE_DUPLICATE_CONFIRM_REQUIRED:strings.errorDuplicate,
    };
    feedback.textContent=failure.status&&failure.status<500
     ?(known[code]?known[code]+' ('+code+')':failure.message):strings.unknown??'';
    if(code==='EXISTING_COLLECTION_CONFIRM_REQUIRED'){
     // The lookup may have failed or a record may have appeared since, so show what can be confirmed.
     existingRequired=true;
     await recheck().catch(()=>undefined);
     existingRequired=true;
    }
    // A stale revision can never succeed; asking for the record again reads the current one.
    if(code==='ARRIVAL_REQUIRED'&&target){
     target.preordered=true;
     find<HTMLInputElement>('[name=received][value=no]').checked=true;
    }
    if(code==='COPY_STATE_CHANGED'){target=null;selection.textContent='';}
   }else feedback.textContent=strings.unknown??'';
   if(action!=='new'&&duplicate.dataset.active==='true'&&!confirmDuplicate.checked){
    duplicate.hidden=false;
    confirmDuplicate.focus();
   }else feedback.focus();
  }finally{busy=false;refresh();}
 });
 refresh();
 if(strings.prefill)void run(()=>select(Number(strings.prefill)));
}
