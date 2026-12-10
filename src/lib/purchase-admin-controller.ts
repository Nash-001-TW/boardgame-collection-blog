import {collectionPickerNumeric,collectionPickerOutcome,collectionPickerRequests,mergeCollectionPickerPages} from './collection-picker';
import type {DuplicatePurchase} from './purchase-admin';
import {watchCollectionCover} from './collection-cover';
const root=document.querySelector<HTMLElement>('[data-purchase-admin]');
if(root){
 const en=root.dataset.lang==='en',t=(zh:string,english:string)=>en?english:zh,status=root.querySelector<HTMLElement>('[data-purchase-status]')!;
 const saved='purchase-saved:'+location.pathname;try{if(sessionStorage.getItem(saved)){status.textContent=t('採購已儲存。','Purchase saved.');sessionStorage.removeItem(saved);}}catch{}
 const form=root.querySelector<HTMLFormElement>('[data-purchase-form]');
 if(form){
  const lines=form.querySelector<HTMLElement>('[data-purchase-lines]')!;
  const warning=form.querySelector<HTMLElement>('[data-duplicate-warning]')!;
  const confirmation=form.querySelector<HTMLInputElement>('[name=confirmDuplicate]')!;
  const saveButton=form.querySelector<HTMLButtonElement>('[data-save-purchase]')!;
  const statusNames=JSON.parse(root.dataset.statusNames??'{}') as Record<string,string>;
  let autoAllocate=form.querySelector<HTMLInputElement>('[name=id]')!.value==='0';
  let duplicateTargets='';
  let command:{body:string;key:string}|undefined,busy=false;
  let pickerNumber=0;
  function setupPicker(picker:HTMLElement){
   const query=picker.querySelector<HTMLInputElement>('[data-picker-query]')!;
   const id=picker.querySelector<HTMLInputElement>('[name=collectionId]')!;
   const search=picker.querySelector<HTMLElement>('[data-picker-search]')!;
   const results=picker.querySelector<HTMLElement>('[data-picker-results]')!;
   const selection=picker.querySelector<HTMLElement>('[data-picker-selection]')!;
   const feedback=picker.querySelector<HTMLElement>('[data-picker-status]')!;
   const manual=picker.querySelector<HTMLButtonElement>('[data-picker-manual]')!;
   const change=picker.querySelector<HTMLButtonElement>('[data-picker-change]')!;
   results.id='purchase-collection-results-'+(++pickerNumber);
   query.setAttribute('aria-controls',results.id);
   let active=-1, options:HTMLElement[]=[];
   let timer:ReturnType<typeof setTimeout>|undefined, pending:AbortController|undefined;
   const selectionRequired=t('請先選擇收藏。','Select a collection first.');
   query.setCustomValidity(selectionRequired);
   function close(){
    clearTimeout(timer);
    pending?.abort();
    pending=undefined;
    active=-1;
    results.hidden=true;
    query.setAttribute('aria-expanded','false');
    query.removeAttribute('aria-activedescendant');
    options.forEach(option=>option.setAttribute('aria-selected','false'));
   }
   function select(value:number,name?:string){
    close();
    id.value=String(value);
    picker.querySelector('[data-picker-label]')!.textContent=name?`${name} (#${value})`:`#${value}`;
    const description=picker.closest('[data-purchase-line]')!.querySelector<HTMLInputElement>('[name=description]')!;
    if(name&&!description.value.trim())description.value=name.slice(0,description.maxLength);
    query.disabled=true;
    search.hidden=true;
    selection.hidden=false;
    change.focus();
    preview();
   }
   function message(value:string){
    feedback.textContent=value;
    feedback.hidden=!value;
   }
   function schedule(){
    close();
    results.replaceChildren();
    options=[];
    manual.hidden=true;
    message('');
    const value=query.value.trim();
    if(!value)return;
    const request=new AbortController();
    pending=request;
    timer=setTimeout(async()=>{
     const timeout=setTimeout(()=>request.abort('timeout'),8000);
     try{
      const pages=await Promise.all(collectionPickerRequests(value,0).map(async requestSpec=>{
       const response=await fetch(requestSpec.url,{signal:request.signal});
       return {request:requestSpec,page:collectionPickerOutcome(response.ok,await response.json())};
      }));
      if(pending!==request||!picker.isConnected)return;
      const {rows}=mergeCollectionPickerPages(pages);
      for(const row of rows){
       const option=document.createElement('div');
       option.id=results.id+'-'+row.id;
       option.setAttribute('role','option');
       option.setAttribute('aria-selected','false');
       option.textContent=`${row.name} (#${row.id})`;
       if(row.archived){
        option.setAttribute('aria-disabled','true');
        option.textContent+=' · '+t('已封存，不能記採購','Archived, unavailable for purchases');
       }else{
        options.push(option);
        option.addEventListener('click',()=>select(row.id,row.name));
       }
       results.appendChild(option);
      }
      results.hidden=!rows.length;
      query.setAttribute('aria-expanded',String(!!rows.length));
      if(!rows.length)message(t('找不到符合的收藏。','No matching collections.'));
     }catch{
      if(pending!==request||!picker.isConnected)return;
      request.abort();
      message(t('暫時無法搜尋。你可以直接輸入收藏 ID。','Search is temporarily unavailable. You can enter a collection ID directly.'));
      manual.hidden=!collectionPickerNumeric(value)||!Number.isSafeInteger(Number(value))||Number(value)<1;
     }finally{
      clearTimeout(timeout);
     }
    },200);
   }
   query.addEventListener('input',schedule);
   query.addEventListener('focus',schedule);
   results.addEventListener('mousedown',event=>event.preventDefault());
   picker.addEventListener('focusout',event=>{
    if(!(event.relatedTarget instanceof Node)||!picker.contains(event.relatedTarget))close();
   });
   query.addEventListener('keydown',event=>{
    if(event.isComposing)return;
    if(event.key==='Escape'){
     event.preventDefault();
     close();
    }else if(event.key==='Enter'){
     event.preventDefault();
     if(!results.hidden)options[Math.max(0,active)]?.click();
     else if(!manual.hidden)manual.click();
    }else if((event.key==='ArrowDown'||event.key==='ArrowUp')&&options.length){
     event.preventDefault();
     results.hidden=false;
     query.setAttribute('aria-expanded','true');
     const step=event.key==='ArrowDown'?1:-1;
     active=(active<0?(step>0?0:options.length-1):(active+step+options.length)%options.length);
     options.forEach((option,index)=>option.setAttribute('aria-selected',String(index===active)));
     query.setAttribute('aria-activedescendant',options[active].id);
     options[active].scrollIntoView({block:'nearest'});
    }
   });
   manual.addEventListener('click',()=>select(Number(query.value.trim())));
   change.addEventListener('click',()=>{
    id.value='';
    query.value='';
    selection.hidden=true;
    search.hidden=false;
    query.disabled=false;
    query.focus();
    preview();
   });
  }
  lines.querySelectorAll<HTMLElement>('[data-purchase-picker]').forEach(setupPicker);
  form.querySelector('[data-add-line]')?.addEventListener('click',()=>{
   if(lines.children.length>=30)return;
   const line=form.querySelector<HTMLTemplateElement>('[data-line-template]')!.content.cloneNode(true) as DocumentFragment;
   setupPicker(line.querySelector<HTMLElement>('[data-purchase-picker]')!);
   lines.appendChild(line);
   refreshRemoval();
   preview();
  });
  const lastLineHint=form.querySelector<HTMLElement>('[data-last-line-hint]');
  const keptRows=()=>[...lines.querySelectorAll<HTMLElement>('[data-purchase-line]')].filter(row=>!row.hasAttribute('data-removed'));
  // PLR-Q422: an order keeps at least one line, so the last kept saved line cannot be marked.
  function refreshRemoval(){
   const last=keptRows().length<=1;
   lines.querySelectorAll<HTMLButtonElement>('[data-delete-saved-line]').forEach(button=>{if(!button.hidden)button.disabled=busy||last;});
   lines.querySelectorAll<HTMLElement>('[data-purchase-line][data-removed]').forEach(row=>row.querySelectorAll<HTMLButtonElement>('.fields button').forEach(button=>button.disabled=true));
   if(lastLineHint)lastLineHint.hidden=!last||!lines.querySelector('[data-delete-saved-line]');
  }
  function markRemoved(row:HTMLElement,removed:boolean){
   row.toggleAttribute('data-removed',removed);
   row.querySelectorAll<HTMLInputElement|HTMLButtonElement>('.fields input, .fields button').forEach(field=>{
    // Picker query stays disabled while a collection is selected; restore only what marking disabled.
    if(removed){if(!field.disabled){field.disabled=true;field.dataset.disabledByRemoval='';}}
    else if(field.hasAttribute('data-disabled-by-removal')){field.disabled=false;delete field.dataset.disabledByRemoval;}
   });
   row.querySelector<HTMLButtonElement>('[data-delete-saved-line]')!.hidden=removed;
   row.querySelector<HTMLElement>('[data-removed-notice]')!.hidden=!removed;
   const restore=row.querySelector<HTMLButtonElement>('[data-restore-line]')!;restore.hidden=!removed;
   refreshRemoval();preview();
   (removed?restore:row.querySelector<HTMLButtonElement>('[data-delete-saved-line]')!).focus();
  }
  form.addEventListener('click',event=>{const target=event.target;if(!(target instanceof HTMLElement))return;
   const row=target.closest<HTMLElement>('[data-purchase-line]');
   if(target.closest('[data-remove-line]')){row?.remove();refreshRemoval();preview();}
   else if(row&&target.closest('[data-delete-saved-line]')&&keptRows().length>1)markRemoved(row,true);
   else if(row&&target.closest('[data-restore-line]'))markRemoved(row,false);
  });
  function input(){
   const body:Record<string,unknown>={};const data=new FormData(form!);
   for(const name of ['date','merchant','reference','currency','status','notes','method'])body[name]=String(data.get(name)??'');
   for(const name of ['id','revision','shipping','tax','fee','discount','refunded'])body[name]=Number(data.get(name));
   if(!warning.hidden&&confirmation.checked)body.confirmDuplicate=true;
   const removedLineNumbers=[...lines.querySelectorAll<HTMLElement>('[data-purchase-line][data-removed]')].map(row=>Number(row.dataset.lineNumber));
   if(removedLineNumbers.length)body.removedLineNumbers=removedLineNumbers;
   body.lines=keptRows().map(row=>{const value=(name:string)=>(row.querySelector('[name='+name+']') as HTMLInputElement).value;return {collectionId:Number(value('collectionId')),description:value('description'),quantity:Number(value('quantity')),price:Number(value('price')),discount:Number(value('discount')),allocated:Number(value('allocated'))};});return body;
  }
  function targets(body:Record<string,unknown>){
   const rows=body.lines as {collectionId:number}[];
   return JSON.stringify([body.status,[...new Set(rows.map(row=>row.collectionId))].sort()]);
  }
  function preview(){
   const display=form!.querySelector<HTMLElement>('[data-money-preview]')!;
   const b=input(),rows=b.lines as {quantity:number;price:number;discount:number;allocated:number}[];
   if(!warning.hidden&&duplicateTargets!==targets(b)){
    warning.hidden=true;
    confirmation.checked=false;
    saveButton.disabled=busy;
   }
   if(rows.length!==1||b.method==='weighted')autoAllocate=false;
   const allocation=autoAllocate?lines.querySelector<HTMLInputElement>('[name=allocated]'):null;
   try{
    const subtotal=rows.reduce((sum,r)=>sum+BigInt(r.quantity)*BigInt(r.price)-BigInt(r.discount),0n),total=subtotal+BigInt(b.shipping as number)+BigInt(b.tax as number)+BigInt(b.fee as number)-BigInt(b.discount as number)-BigInt(b.refunded as number);
    if(allocation){
     const valid=[...form!.querySelectorAll<HTMLInputElement>('input[type=number]')].every(field=>field===allocation||field.validity.valid);
     allocation.value=valid&&subtotal>=0n&&subtotal<=1_000_000_000_000n&&total>=0n&&total<=1_000_000_000_000n?String(total):'';
     rows[0].allocated=Number(allocation.value);
    }
    const allocated=b.method==='weighted'?total:rows.reduce((sum,r)=>sum+BigInt(r.allocated),0n);
    display.textContent=t('商品淨額／淨支付額／尚未分攤：','Item subtotal / net payment / unallocated: ')+[subtotal,total,total-allocated].join(' / ')+' '+String(b.currency);
   }catch{
    if(allocation)allocation.value='';
    display.textContent=t('請填寫整數金額。','Enter integer amounts.');
   }
  }
  function changed(event:Event){
   if(event.target instanceof HTMLInputElement&&event.target.name==='allocated')autoAllocate=false;
   preview();
  }
  form.addEventListener('input',changed);form.addEventListener('change',changed);
  confirmation.addEventListener('change',()=>{saveButton.disabled=busy||!confirmation.checked;});
  refreshRemoval();
  preview();
  form.addEventListener('submit',async event=>{event.preventDefault();if(busy||(!warning.hidden&&!confirmation.checked))return;
   const removing=lines.querySelectorAll('[data-purchase-line][data-removed]').length;
   if(removing&&!confirm(t(`將刪除 ${removing} 筆已儲存的明細，刪除後無法復原。確定要儲存嗎？`,`${removing} saved ${removing===1?'line':'lines'} will be deleted. This cannot be undone. Save now?`)))return;
   const serialized=JSON.stringify(input());if(command?.body!==serialized)command={body:serialized,key:crypto.randomUUID()};
   busy=true;form.querySelectorAll('button').forEach(b=>b.disabled=true);status.textContent=t('儲存中…','Saving…');
   try{const response=await fetch('/api/admin/purchases',{method:'POST',headers:{'Content-Type':'application/json','X-NotBGG-Request':'1','Idempotency-Key':command.key},body:serialized});const result=await response.json() as {success?:boolean;data?:{id:number};error?:{code:string;duplicates?:DuplicatePurchase[]}};
    if(result.error?.code==='PURCHASE_DUPLICATE_CONFIRM_REQUIRED'){
     duplicateTargets=targets(JSON.parse(serialized));
     const list=warning.querySelector('[data-duplicate-orders]')!;
     list.replaceChildren();
     for(const order of result.error.duplicates??[]){
      const item=document.createElement('li'),link=document.createElement('a');
      link.href='/admin/purchases?id='+order.id+(en?'&lang=en':'');
      link.target='_blank';
      link.rel='noopener';
      link.textContent='#'+order.id;
      const details=[order.date,order.merchant,order.currency+' '+order.amount,statusNames[order.status]].filter(Boolean);
      item.appendChild(link);
      item.appendChild(document.createTextNode(' '+details.join(' · ')));
      list.appendChild(item);
     }
     warning.hidden=false;
     confirmation.checked=false;
     status.textContent=t('請確認這是另一筆採購。','Confirm that this is a separate purchase.');
     status.dataset.tone='error';
     preview();
     (warning.hidden?status:confirmation).focus();
     return;
    }
    if(!response.ok||!result.success||!result.data)throw new Error(result.error?.code??'SERVICE_UNAVAILABLE');
    try{sessionStorage.setItem(saved,'1');}catch{}
    location.href='/admin/purchases?id='+result.data.id+'&lang='+(en?'en':'zh-TW');
   }catch(error){const code=error instanceof Error?error.message:'';status.textContent=code==='ALLOCATION_EXCEEDS_TOTAL'?t('分攤合計超過訂單淨額。','Allocations exceed the order net amount.')
    :code==='PURCHASE_LINE_REMOVAL_MISMATCH'||code==='PURCHASE_LINES_RETAINED'?t('明細與已儲存的內容對不上，請重新載入後再刪除。','The lines no longer match the saved order. Reload before deleting lines.')
    :code==='PURCHASE_READ_ONLY'||code==='PURCHASE_STATE_CHANGED'?t('採購已變更或已有引用，請重新載入；歷史資料維持唯讀。','Purchase changed or has dependencies. Reload; historical data is read only.')
    :t('無法儲存。請檢查整數金額、日期、收藏歸屬、權限及分攤比例。','Could not save. Check integer amounts, dates, collection targets, access and allocation weights.');status.dataset.tone='error';status.focus();
   }finally{busy=false;form.querySelectorAll('button').forEach(b=>b.disabled=false);saveButton.disabled=!warning.hidden&&!confirmation.checked;refreshRemoval();}
  });
 }
}
// PUI-Q442: a cover that fails to load (deleted image, blocked host) becomes the empty placeholder box.
for(const image of document.querySelectorAll<HTMLImageElement>('[data-purchase-admin] img.purchase-cover'))watchCollectionCover(image,()=>{
 const box=document.createElement('span');
 // Keep the class and Astro's scope attribute so the placeholder gets the same box styles.
 for(const {name,value} of image.attributes)if(name==='class'||name.startsWith('data-astro-cid'))box.setAttribute(name,value);
 box.setAttribute('aria-hidden','true');image.replaceWith(box);
});
