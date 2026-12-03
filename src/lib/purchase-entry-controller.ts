import { gameCatalogKey,type GameRef } from './game-identity';
import { initializeGamePicker } from './game-picker-controller';
import { collectionPickerOutcome, collectionPickerRequests, mergeCollectionPickerPages } from './collection-picker';
import type { DuplicatePurchase } from './purchase-admin';

const directions:Record<string,(source:string,target:string)=>boolean>={
 expansion_of:(source,target)=>source==='expansion'&&['base','standalone'].includes(target),
 requires_base:(source,target)=>source==='expansion'&&['base','standalone'].includes(target),
 accessory_for:(source,target)=>source==='accessory'&&['base','standalone','expansion'].includes(target),
};

function normalizeType(type?:string){
 return ({boardgame:'base',boardgameexpansion:'expansion',boardgameaccessory:'accessory'} as Record<string,string>)[type??'']??type??'unknown';
}

export function initializePurchaseEntry(root:HTMLElement){
 const page=<T extends HTMLElement=HTMLElement>(selector:string)=>root.querySelector<T>(selector)!;
 const form=page<HTMLFormElement>('[data-entry-form]');
 if(!form)return;
 const orderField=(name:string)=>form.elements.namedItem(name) as HTMLInputElement;
 const received=()=>orderField('received').value==='yes';
 const feedback=page('[data-entry-feedback]'), pickerStatus=page('[data-entry-status]');
 const duplicate=page('[data-entry-duplicate]'), confirmDuplicate=orderField('confirmDuplicate');
 const save=page<HTMLButtonElement>('[data-entry-save]'), add=page<HTMLButtonElement>('[data-entry-add]');
 const itemLimit=page('#purchase-entry-item-limit');
 const container=page('[data-entry-cards]'), template=page<HTMLTemplateElement>('[data-entry-card-template]');
 const lang=root.dataset.lang==='en'?'en':'zh-TW', strings=root.dataset;
 const t=(zh:string,en:string)=>lang==='en'?en:zh;
 let busy=false, dirty=false;
 let command:{snapshot:string;key:string}|null=null;
 const message=(value:string)=>{pickerStatus.textContent=value;};
 const resetDuplicate=()=>{delete duplicate.dataset.active;confirmDuplicate.checked=false;};
 async function fetchJson(url:string,method='GET',body?:unknown,key?:string|null,timeoutMs=15000){
  const response=await fetch(url,{method,signal:AbortSignal.timeout(timeoutMs),headers:{
   'Content-Type':'application/json','X-NotBGG-Request':'1',...(key?{'Idempotency-Key':key}:{}),
  },body:body===undefined?undefined:JSON.stringify(body)});
  const result=await response.json() as {data:any;error?:{code?:string;duplicates?:DuplicatePurchase[];items?:number[]}};
  if(!response.ok)throw Object.assign(new Error(response.status+' · '+(result.error?.code??'SERVICE_UNAVAILABLE')),{
   status:response.status,items:result.error?.items,duplicates:result.error?.duplicates as DuplicatePurchase[]|undefined,
  });
  return result.data;
 }

 const original=['game','action','new','copy','comment'].map(key=>page('[data-entry-'+key+']'));
 const blank=original.map(node=>node.cloneNode(true) as HTMLElement);
 const slots=original.map(node=>{
  const placeholder=document.createComment('purchase entry field');
  node.parentNode!.insertBefore(placeholder,node);
  return placeholder;
 });
 const cards:ReturnType<typeof createItem>[]=[];
 let active:ReturnType<typeof createItem>|null=null, main:ReturnType<typeof createItem>|null=null;
 let nextCard=0;

 async function run(action:()=>Promise<void>){
  if(busy)return;
  busy=true;
  refresh();
  message(strings.working??'');
  try{await action();}
  catch(error){message(error instanceof Error?error.message:strings.unavailable??'');pickerStatus.focus();}
  finally{
   if(cards.length>1&&pickerStatus.textContent===strings.working)message('');
   busy=false;refresh();
  }
 }

 function createItem(nodes:HTMLElement[],first=false){
  const card=(template.content.firstElementChild!.cloneNode(true) as HTMLElement);
  const control=<T=HTMLElement>(selector:string)=>card.querySelector(selector) as T;
  const toggle=control<HTMLButtonElement>('[data-card-toggle]'), details=control('[data-card-body]');
  const mainButton=control<HTMLButtonElement>('[data-card-main]'), remove=control<HTMLButtonElement>('[data-card-remove]');
  const allocation=control<HTMLInputElement>('[data-card-allocation]');
  const relation=control<HTMLSelectElement>('[data-card-relation]');
  const allocationMissing=()=>!allocation.validity.valid||(!main&&allocation.value==='');
  const id='purchase-entry-item-'+ ++nextCard;
  details.id=id;
  toggle.setAttribute('aria-controls',id);
  const localStatus=control('[data-card-status]');
  const message=(text:string)=>{
   if(cards.length===1)pickerStatus.textContent=text;
   else localStatus.textContent=text;
  };
  const find=<T extends HTMLElement=HTMLElement>(selector:string)=>nodes.find(node=>node.matches(selector)) as T
   ??nodes.map(node=>node.querySelector<T>(selector)).find(Boolean)!;
  const field=(name:string)=>find<HTMLInputElement>('[name='+name+']');
  const actionValue=()=>find<HTMLInputElement>('[name=action]:checked').value;
  const selection=find('[data-entry-selection]'), query=find<HTMLInputElement>('[data-entry-query]');
  const countingMode=field('countingMode');
  let countingModeEdited=false;
  countingMode?.addEventListener('change',()=>{countingModeEdited=true;});
  const matches=find('[data-entry-matches]'), copyChoice=field('createCopy');
  let confirmExisting=false, existingRequired=false, preorderSet=false, touched=false, relationEdited=false;
  let game:GameRef|null=null, gameName='', gameType='unknown';
  let target:{id:number;name:string;revision:number;preordered:boolean;type:string}|null=null;
  const itemType=()=>actionValue()==='new'?gameType:target?.type??'unknown';
  const mark=()=>{dirty=true;touched=true;};
  const setFieldset=(selector:string,show:boolean)=>{
   const element=find<HTMLFieldSetElement>(selector);
   element.hidden=!show;element.disabled=!show;
  };
  function render(){
   const copyRadio=find<HTMLInputElement>('[name=action][value=copy]');
   const arrival=find<HTMLAnchorElement>('[data-entry-arrival]');
   arrival.hidden=!(target?.preordered&&actionValue()!=='new');
   if(target)arrival.href='/admin/purchases/arrival?'+new URLSearchParams({collection:String(target.id),lang});
   copyRadio.disabled=!received()||!!target?.preordered;
   if(copyRadio.disabled&&copyRadio.checked)find<HTMLInputElement>('[name=action][value=only]').checked=true;
   const action=actionValue(), isNew=action==='new';
   const createsCopy=action==='copy'||(isNew&&received()&&copyChoice.checked);
   nodes[0].hidden=!isNew;
   setFieldset('[data-entry-existing]',!isNew);
   setFieldset('[data-entry-new]',isNew);
   if(countingMode){
    const showCountingMode=isNew&&cards.length===1;
    find('[data-entry-counting-mode]').hidden=countingMode.disabled=!showCountingMode;
   }
   setFieldset('[data-entry-copy]',createsCopy);
   find('[data-entry-copy-choice]').hidden=!received();
   copyChoice.disabled=!received();
   find('[data-entry-comment]').hidden=!isNew;
   field('comment').disabled=!isNew;
   find('[data-entry-acquisition]').textContent=(received()?strings.owned:strings.preordered)??'';
   const name=isNew?field('displayName').value.trim():target?.name;
   const missing=[
    isNew&&!game&&strings.missGame,isNew&&!!game&&!name&&strings.missName,isNew&&existingRequired&&strings.missConfirm,
    !isNew&&!target&&strings.missCollection,createsCopy&&!field('seal').value&&strings.missSeal,
    createsCopy&&!field('trade').value&&strings.missTrade,
   ].filter(Boolean);
   return {action,isNew,createsCopy,name,missing};
  }
  const {recheck}=initializeGamePicker(nodes[0],{en:lang==='en',scope:'production',api:fetchJson,run,message,
   onInput:mark,
   onSelect:row=>{
    game=row.ref;
    gameType=normalizeType(row.type);
    if(countingMode&&!countingModeEdited){
     const accessory=row.ref.source==='notbgg'
      ? !['boardgame','boardgameexpansion'].includes(row.type??'')
      : gameType==='accessory';
     countingMode.value=accessory?'not_required':'required';
    }
    const picked=find('[data-entry-picked]');
    picked.querySelector('span')!.textContent=row.name+' · '+gameCatalogKey(row.ref);
    picked.hidden=false;
    confirmExisting=false;
    const name=field('displayName');
    if(!name.value.trim()||name.value===gameName)name.value=row.name;
    gameName=row.name;
    mark();
   },
   setConfirmation:required=>{existingRequired=required;refresh();},
   onOverride:()=>{confirmExisting=true;refresh();field('displayName').focus();},
   existingLabel:strings.useExisting,
   onExisting:item=>void run(async()=>{
    await select(item.id);
    // Received goods add a copy to that record; goods not yet here only add the purchase.
    find<HTMLInputElement>(`[name=action][value=${received()?'copy':'only'}]`).checked=true;
    query.value=String(item.id);
    mark();
    refresh();
    (cards.length===1?orderField('amount'):allocation).focus();
   }),
  });
  async function select(id:number){
   const {item:row}=await fetchJson('/api/admin/collection/'+id+'?scope=production');
   if(row.archived_at)throw new Error('ARCHIVED');
   if(!row.resolved_game||row.source_archived)throw new Error('INVALID_REFERENCE');
   target={id,revision:Number(row.revision),name:String(row.display_name),preordered:row.acquisition_status==='preordered',type:String(row.item_type??'unknown')};
   if(target.preordered&&cards.length===1){
    preorderSet=preorderSet||received();
    page<HTMLInputElement>('[name=received][value=no]').checked=true;
   }else if(preorderSet&&cards.length===1){
    // Undo only the default this page chose for a preorder, never the person's own choice.
    preorderSet=false;
    page<HTMLInputElement>('[name=received][value=yes]').checked=true;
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
    button.onclick=()=>void run(async()=>{await select(row.id);mark();query.focus();});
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

  if(!first){
   const initial=find<HTMLInputElement>('[name=action][value=new]');
   initial.checked=true;
   query.value='';
   nodes[0].querySelector('[data-existing]')?.removeAttribute('id');
  }
  for(const node of nodes)node.addEventListener('input',()=>{
   mark();
   if(!busy)refresh();
  });
  allocation.addEventListener('input',()=>{mark();refresh();});
  relation.addEventListener('change',()=>{relationEdited=true;mark();refresh();});
  control<HTMLFormElement>('[data-card-form]').onsubmit=event=>event.preventDefault();
  toggle.onclick=()=>{active=active===item?null:item;refresh();};
  mainButton.onclick=()=>{if(busy)return;main=main===item?null:item;dirty=true;refresh();};
  remove.onclick=()=>{
   if(busy)return;
   if((touched||game||target)&&!window.confirm(t('移除此項目及其輸入？','Remove this item and its entered values?')))return;
   const index=cards.indexOf(item);
   cards.splice(index,1);
   card.remove();
   if(main===item)main=null;
   if(cards.length===1){cards[0].restore();main=null;}
   resetDuplicate();
   active=cards[Math.min(index,cards.length-1)];
   mark();refresh();
   if(cards.length===1)add.focus();else active?.toggle.focus();
  };

  const item={
   card,toggle,allocation,allocationMissing,relation,itemType,render,
   mount(){
    control('[data-card-picker]').appendChild(nodes[0]);
    nodes.slice(1).forEach(node=>control('[data-card-fields]').appendChild(node));
    container.appendChild(card);
   },
   restore(){nodes.forEach((node,index)=>slots[index].parentNode!.insertBefore(node,slots[index].nextSibling));card.remove();},
   show(index:number,view:ReturnType<typeof render>,amount:number){
    const expanded=active===item, isMain=main===item, related=!!main&&!isMain;
    details.hidden=!expanded;toggle.setAttribute('aria-expanded',String(expanded));
    const source=itemType(), target=main?.itemType()??'unknown';
    control('[data-card-relation-field]').hidden=!related;
    control('[data-card-unknown]').hidden=!related||(source!=='unknown'&&target!=='unknown');
    for(const option of relation.options)option.disabled=!(directions[option.value]?.(source,target)??true);
    if(!related||!relationEdited||relation.selectedOptions[0]?.disabled){
     const suggested=source==='expansion'?'expansion_of':source==='accessory'?'accessory_for':'';
     relation.value=related&&directions[suggested]?.(source,target)?suggested:'';
     relationEdited=false;
    }
    mainButton.setAttribute('aria-pressed',String(isMain));
    mainButton.textContent=isMain?t('取消主遊戲','Clear main game'):t('設為主遊戲','Set as main game');
    const action=find<HTMLInputElement>('[name=action]:checked').nextElementSibling?.firstChild?.textContent;
    const missing=[...view.missing,...(allocationMissing()?[t('分攤','allocation')]:[])];
    toggle.textContent=[String(index+1)+'. '+(view.name||t('品項','Item')),action,isMain&&t('主遊戲','Main game'),
     allocationMissing()?'—':amount+' TWD',missing.length&&missing.join(strings.separator)].filter(Boolean).join(' · ');
   },
   body(duplicateConfirmation?:boolean){
    const {action,isNew,createsCopy}=render();
    return {action,...(isNew?{ref:game,displayName:field('displayName').value,comment:field('comment').value,createCopy:createsCopy,confirmExisting,
     ...(cards.length===1&&countingModeEdited?{countingMode:countingMode.value}:{})}
     :{collectionId:target!.id,...(action==='copy'?{revision:target!.revision}:{}),
       ...(duplicateConfirmation===undefined?{}:{confirmDuplicate:duplicateConfirmation})}),
     ...(createsCopy?{seal:field('seal').value,trade:field('trade').value,language:field('language').value,edition:field('edition').value}:{})};
   },
   async confirm(){
    existingRequired=true;
    await recheck().catch(()=>undefined);
    existingRequired=true;
   },
   recover(code:string){
    if(code==='ARRIVAL_REQUIRED'&&target&&actionValue()==='copy'){
     target.preordered=true;
     if(cards.length===1)page<HTMLInputElement>('[name=received][value=no]').checked=true;
    }
    if(code==='COPY_STATE_CHANGED'&&actionValue()==='copy'){target=null;selection.textContent='';}
   },
   prefill(){if(strings.prefill)void run(()=>select(Number(strings.prefill)));},
   clearPreorderDefault(){preorderSet=false;},
  };
  return item;
 }

 cards.push(createItem(original,true));
 add.onclick=()=>{
  if(busy||cards.length>=10)return;
  if(cards.length===1)cards[0].mount();
  const card=createItem(blank.map(node=>node.cloneNode(true) as HTMLElement));
  cards.push(card);card.mount();active=card;
  dirty=true;resetDuplicate();refresh();card.toggle.focus();
 };

 function refresh(){
  root.dataset.entryBusy=String(busy);
  const multi=cards.length>1, views=cards.map(card=>card.render());
  const amount=orderField('amount'), entered=cards.reduce((sum,card)=>sum+Number(card.allocation.value),0);
  const remaining=Number(amount.value)-entered;
  duplicate.hidden=duplicate.dataset.active!=='true'||!views.some(view=>!view.isNew)||(multi&&orderField('status').value==='cancelled');
  const atItemLimit=cards.length>=10;
  container.hidden=!multi;add.disabled=busy||atItemLimit;
  itemLimit.hidden=!atItemLimit;
  if(atItemLimit)add.setAttribute('aria-describedby',itemLimit.id);
  else add.removeAttribute('aria-describedby');
  const missing=views.flatMap((view,index)=>{
   const needsAllocation=multi&&cards[index].allocationMissing();
   const list=[...view.missing,...(needsAllocation?[t('分攤','allocation')]:[])];
   return list.length&&multi?[t('第 '+(index+1)+' 項','Item '+(index+1))+' · '+list.join(strings.separator)]:list;
  });
  if(!amount.value||!amount.validity.valid){
   if(multi)missing.push(strings.missAmount);
   else{
    const copyIndex=missing.findIndex(value=>value===strings.missSeal||value===strings.missTrade);
    missing.splice(copyIndex<0?missing.length:copyIndex,0,strings.missAmount);
   }
  }
  if(!duplicate.hidden&&!confirmDuplicate.checked)missing.push(strings.missDuplicate);
  if(multi&&(remaining<0||(!main&&remaining!==0)))missing.push(t('分攤合計須符合實付金額','Allocations must match the amount paid'));
  if(multi){
   cards.forEach((card,index)=>card.show(index,views[index],Number(card.allocation.value)+(main===card?Math.max(remaining,0):0)));
   const count=main?cards.filter(card=>card!==main&&card.relation.value).length:0;
   page('[data-entry-summary]').textContent=t(
    cards.length+' 項 · 實付 '+(amount.value||'—')+' · 已分攤 '+entered+' · 剩餘 '+remaining+' · '+count+' 個關係',
    cards.length+' items · Paid '+(amount.value||'—')+' · Allocated '+entered+' · Remaining '+remaining+' · '+count+' relations');
  }else{
   const view=views[0];
   page('[data-entry-summary]').textContent=[view.name,view.isNew?strings.newRecord:strings.existingRecord,
    view.createsCopy?strings.oneCopy:strings.noCopy,amount.value?amount.value+' TWD':null].filter(Boolean).join(' · ');
  }
  page('[data-entry-missing]').hidden=!missing.length;
  page('[data-entry-missing-list]').textContent=missing.join(strings.separator??', ');
  save.disabled=busy||missing.length>0;
 }

 form.addEventListener('input',event=>{
  if((event.target as HTMLInputElement).name==='received')cards.forEach(item=>item.clearPreorderDefault());
  dirty=true;refresh();
 });
 window.addEventListener('beforeunload',event=>{if(dirty)event.preventDefault();});
 form.addEventListener('submit',async event=>{
  event.preventDefault();
  if(busy||save.disabled)return;
  const raw=new FormData(form), multi=cards.length>1;
  const order={received:received(),currency:'TWD',amount:Number(raw.get('amount')),status:raw.get('status'),
   date:raw.get('date'),merchant:raw.get('merchant'),reference:raw.get('reference'),notes:raw.get('notes')};
  const confirmed=!duplicate.hidden&&confirmDuplicate.checked;
  const names=cards.map(card=>card.render().name);
  const {action,...single}=cards[0].body(multi?undefined:confirmed);
  const body=multi?{...order,confirmDuplicate:confirmed,main:main?cards.indexOf(main):null,
   items:cards.map(card=>({...card.body(),allocation:card.allocation.value===''?null:Number(card.allocation.value),
    relation:main&&card!==main?card.relation.value||null:null}))}
   :{action,...order,...single};
  const snapshot=JSON.stringify(body);
  if(command?.snapshot!==snapshot)command={snapshot,key:crypto.randomUUID()};
  busy=true;refresh();
  feedback.textContent=strings.working??'';
  try{
   const result=await fetchJson('/api/admin/purchases/entry','POST',body,command.key);
   const collection=page<HTMLAnchorElement>('[data-entry-collection]');
   const orderLink=page<HTMLAnchorElement>('[data-entry-order]');
   const arrival=page<HTMLAnchorElement>('[data-entry-result-arrival]');
   const list=page('[data-entry-result-items]');
   collection.hidden=multi;
   list.hidden=!multi;
   if(multi){
    list.replaceChildren(...result.items.map((item:{collectionId:number},index:number)=>{
     const li=document.createElement('li'), link=document.createElement('a');
     link.href='/admin/collection/'+item.collectionId+'?lang='+lang;
     link.textContent=names[index]??'#'+item.collectionId;
     li.appendChild(link);return li;
    }));
   }else collection.href='/admin/collection/'+result.collectionId+'?lang='+lang;
   arrival.hidden=order.received;
   arrival.href='/admin/purchases/arrival?order='+result.orderId+'&lang='+lang;
   orderLink.href='/admin/purchases?id='+result.orderId+'&lang='+lang;
   page('[data-entry-work]').hidden=true;
   const links=page('[data-entry-result]');links.hidden=false;
   dirty=false;message(strings.saved??'');links.focus();
  }catch(error){
   if(error instanceof Error){
    const failure=error as Error & {status?:number;duplicates?:DuplicatePurchase[];items?:number[]};
    if(failure.duplicates){
     const list=page('[data-entry-duplicates]');
     const statusLabels=Array.from(form.querySelectorAll('select[name=status] option'));
     list.replaceChildren(...failure.duplicates.map(row=>{
      const li=document.createElement('li'),link=document.createElement('a');
      link.href='/admin/purchases?id='+row.id+'&lang='+lang;
      const orderStatus=statusLabels.find(option=>option.getAttribute('value')===row.status)?.textContent;
      link.textContent=['#'+row.id,row.date,row.merchant,row.currency+' '+row.amount,orderStatus].filter(Boolean).join(' · ');
      li.appendChild(link);return li;
     }));
     duplicate.dataset.active='true';confirmDuplicate.checked=false;
    }
    const code=failure.message.split(' · ')[1]??'';
    const known:Record<string,string|undefined>={
     EXISTING_COLLECTION_CONFIRM_REQUIRED:strings.errorExisting,COPY_STATE_CHANGED:strings.errorChanged,
     ARRIVAL_REQUIRED:strings.errorArrival,PURCHASE_STATE_CHANGED:strings.errorChanged,ARCHIVED:strings.errorArchived,
     RELATION_STATE_CHANGED:t('收藏關係已變更，請重新確認。','Collection relations changed. Review them and retry.'),
     RELATION_DIRECTION_UNVERIFIED:t('此關係不適用於選擇的收藏類型。','This relation does not apply to the selected collection types.'),
     INVALID_REFERENCE:strings.errorReference,NOT_FOUND:strings.errorReference,RATE_LIMITED:strings.errorBusy,
     PURCHASE_DUPLICATE_CONFIRM_REQUIRED:strings.errorDuplicate,
    };
    feedback.textContent=failure.status&&failure.status<500
     ?(known[code]?known[code]+' ('+code+')':failure.message):strings.unknown??'';
    if(code==='EXISTING_COLLECTION_CONFIRM_REQUIRED'){
     const affected=failure.items??[0];
     for(const index of affected)await cards[index]?.confirm();
     if(multi)active=cards[affected[0]]??null;
    }
    cards.forEach(card=>card.recover(code));
   }else feedback.textContent=strings.unknown??'';
   refresh();
   if(!duplicate.hidden&&!confirmDuplicate.checked)confirmDuplicate.focus();else feedback.focus();
  }finally{busy=false;refresh();}
 });
 refresh();
 cards[0].prefill();
}
