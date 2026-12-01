import type { writePurchaseArrival } from './purchase-arrival';

export function initializePurchaseArrival(root:HTMLElement) {
 const form=root.querySelector<HTMLFormElement>('[data-arrival-form]');
 if(!form)return;
 const find=<T extends HTMLElement=HTMLElement>(selector:string)=>root.querySelector<T>(selector)!;
 const work=find('[data-arrival-work]'), save=find<HTMLButtonElement>('[data-arrival-save]');
 const overview=find('.arrival-overview'), feedback=find('[data-arrival-feedback]');
 const status=find('[data-arrival-status]'), result=find('[data-arrival-result]');
 const strings=root.dataset, lang=strings.lang??'zh-TW';
 const statuses=JSON.parse(strings.statuses??'{}') as Record<string,string>;
 const reasons=JSON.parse(strings.reasons??'{}') as Record<string,string>;
 const errors=JSON.parse(strings.errors??'{}') as Record<string,string>;
 const items=Array.from(form.querySelectorAll<HTMLElement>('[data-arrival-item]')).map(card=>({
  id:Number(card.dataset.id),revision:Number(card.dataset.revision),name:card.querySelector('h2')!.textContent??'',
  included:card.querySelector<HTMLInputElement>('[data-arrival-include]')!,
  fields:card.querySelector('fieldset')!,
  value:(name:string)=>(card.querySelector('[name='+name+']') as HTMLInputElement).value,
 }));
 const orders=Array.from(form.querySelectorAll<HTMLElement>('[data-arrival-order]')).map(row=>({
  id:Number(row.dataset.id), revision:Number(row.dataset.revision), status:row.dataset.status!,
  pending:JSON.parse(row.dataset.pending??'[]') as number[],
  included:row.querySelector<HTMLInputElement>('[data-arrival-order-include]'),
 }));
 let busy=false,dirty=false;
 let command:{body:string;key:string}|undefined;
 new ResizeObserver(()=>{
  const height=overview.getBoundingClientRect().height;
  overview.toggleAttribute('data-tall',height>innerHeight*.4);
  document.documentElement.style.setProperty('--arrival-scroll-padding',Math.ceil(height+16)+'px');
 }).observe(overview);

 function refresh(){
  const selected=items.filter(item=>item.included.checked);
  const ids=new Set(selected.map(item=>item.id));
  for(const item of items){
   item.fields.disabled=busy||!item.included.checked;
   item.fields.hidden=!item.included.checked;
  }
  // With several records, say which of them still lacks the value.
  const lacking=(name:string,label:string|undefined)=>{
   const names=selected.filter(item=>!item.value(name)).map(item=>item.name);
   return names.length>0&&(selected.length>1?label+' ('+names.join(lang==='en'?', ':'、')+')':label);
  };
  const missing=[
   (selected.length<1||selected.length>10)&&strings.select,
   lacking('seal',strings.seal),lacking('trade',strings.trade),
  ].filter(Boolean);
  find('[data-arrival-summary]').textContent=strings.summary+' · '+selected.length;
  find('[data-arrival-order-summary]').textContent=orders.map(order=>{
   const applicable=order.pending.some(id=>ids.has(id));
   if(order.included)order.included.disabled=busy||!applicable;
   const updating=applicable&&order.included?.checked;
   const next=updating?(order.pending.every(id=>ids.has(id))?'completed':'partially_received'):order.status;
   const current=statuses[order.status]??order.status;
   return '#'+order.id+' · '+(updating&&next!==order.status?current+' → '+(statuses[next]??next):current+' ('+strings.unchanged+')');
  }).join(lang==='en'?'; ':'；');
  find('[data-arrival-missing]').hidden=!missing.length;
  find('[data-arrival-missing] span').textContent=missing.join(lang==='en'?', ':'、');
  save.disabled=busy||!!missing.length;
  return {selected,ids};
 }
 form.addEventListener('input',()=>{dirty=true;refresh();});
 window.addEventListener('beforeunload',event=>{if(dirty)event.preventDefault();});

 const link=(href:string,label:string)=>{
  const anchor=document.createElement('a');
  anchor.href=href;
  anchor.textContent=label;
  return anchor;
 };
 const addResult=(...nodes:(string|HTMLElement)[])=>{
  const row=document.createElement('li');
  for(const node of nodes)row.appendChild(typeof node==='string'?document.createTextNode(node):node);
  result.appendChild(row);
 };
 form.addEventListener('submit',async event=>{
  event.preventDefault();
  if(busy||save.disabled)return;
  const {selected,ids}=refresh();
  const body=JSON.stringify({
   collections:selected.map(({id,revision,value})=>({id,revision,language:value('language'),edition:value('edition'),seal:value('seal'),trade:value('trade')})),
   orders:orders.filter(order=>order.included?.checked&&order.pending.some(id=>ids.has(id)))
    .map(({id,revision})=>({id,revision})),
  });
  if(command?.body!==body)command={body,key:crypto.randomUUID()};
  busy=true;
  form.inert=true;
  refresh();
  feedback.textContent=strings.working??'';
  try{
   const response=await fetch('/api/admin/purchases/arrival',{
    method:'POST',signal:AbortSignal.timeout(15000),body,headers:{
     'Content-Type':'application/json','X-NotBGG-Request':'1','Idempotency-Key':command.key,
    },
   });
   const payload=await response.json() as {data:Awaited<ReturnType<typeof writePurchaseArrival>>;error?:{code?:string}};
   if(!response.ok){
    const code=payload.error?.code??'SERVICE_UNAVAILABLE';
    feedback.textContent=(errors[code]??errors.SERVICE_UNAVAILABLE)+' ('+code+')';
    // A stale page cannot be saved; the link leaves through the usual unsaved-changes prompt.
    if(code==='ARRIVAL_STATE_CHANGED'){
     feedback.appendChild(document.createTextNode(' '));
     feedback.appendChild(link(location.href,strings.reload??''));
    }
    feedback.focus();
    return;
   }
   for(const item of payload.data.collections){
    addResult(link('/admin/collection/'+item.id+'?lang='+lang,strings.collectionLink+' #'+item.id+' '+(items.find(row=>row.id===item.id)?.name??'')),' · ',
     link('/admin/collection/'+item.id+'/copies?lang='+lang+'&after='+(item.copyId-1)+'#copy-'+item.copyId,strings.copyLink+' #'+item.copyId),
     ...(!item.hasPurchase?[' · ',link('/admin/purchases/entry?collection='+item.id+'&lang='+lang,strings.purchaseLink??'')]:[]));
   }
   for(const order of payload.data.orders){
    addResult(link('/admin/purchases?id='+order.id+'&lang='+lang,strings.orderLink+' #'+order.id),' · ',
     statuses[order.status]??order.status,order.updated?'':' · '+(reasons[order.reason??'']??strings.unchanged));
   }
   work.hidden=true;
   result.hidden=false;
   dirty=false;
   status.textContent=strings.saved??'';
   result.focus();
  }catch{
   feedback.textContent=errors.SERVICE_UNAVAILABLE+' (SERVICE_UNAVAILABLE)';
   feedback.focus();
  }finally{
   busy=false;
   form.inert=false;
   refresh();
  }
 });
 refresh();
}
