import { deserializeGameRef, gameCatalogKey, type GameRef } from './game-identity';
import { adminGameTypeLabel, adminStatusLabel } from './admin-labels';

export function initializeGamePicker(root:HTMLElement,{en,scope,api,run,message,onInput,onSelect,setConfirmation,onOverride,onExisting,existingLabel,exclude}:{
 en:boolean;scope:string;
 api:(url:string,method?:string,body?:unknown,key?:string|null,timeoutMs?:number)=>Promise<any>;
 run:(action:()=>Promise<void>)=>Promise<void>;message:(text:string)=>void;onInput:()=>void;
 onSelect:(row:{ref:GameRef;name:string;type?:string})=>void;setConfirmation:(required:boolean)=>void;onOverride:()=>void;
 /** A page that can use an existing record itself handles the link instead of leaving the form. */
 onExisting?:(item:{id:number;display_name:string})=>void;existingLabel?:string;
 /** A page that picks several games leaves out the ones it already has; a picked result then leaves the list. */
 exclude?:(ref:GameRef)=>boolean;
}){
 const t=(zh:string,english:string)=>en?english:zh;
 const find=<T=HTMLElement>(selector:string)=>root.querySelector(selector) as T|null;
 const path=(suffix='')=>`/api/admin/collection${suffix}?scope=${scope}`;
 const node=(tag:string,text:string)=>{const el=document.createElement(tag);el.textContent=text;return el;};
 const existingPanel=find<HTMLElement>('[data-existing]');
 const existingStatus=find('[data-existing-status]') as HTMLParagraphElement|null;
 const existingItems=find<HTMLUListElement>('[data-existing-items]');
 const override=find<HTMLButtonElement>('[data-existing-override]');
 override?.addEventListener('click',()=>{
  setConfirmation(false);
  override.hidden=true;
  onOverride();
 });
 find<HTMLFormElement>('[data-picker-form]')?.addEventListener('submit',event=>{event.preventDefault();void run(search);});
 async function search() {
  const q = find<HTMLInputElement>('[data-picker-form] [name=q]')!.value;
  const list = find<HTMLElement>('[data-game-results]')!;
  const empty = find<HTMLElement>('[data-game-search-empty]')!;
  empty.hidden = true;
  list.replaceChildren();
  const rows: {ref: GameRef; name: string; type: string; synced?: true}[] = await api(path('/search')+'&q='+encodeURIComponent(q));
  const shown = exclude ? rows.filter(row => !exclude(row.ref)) : rows;
  for (const row of shown) {
   const button = node('button', `${row.name} · ${adminGameTypeLabel(row.type,en)} · ${gameCatalogKey(row.ref)}`) as HTMLButtonElement;
   button.type = 'button';
   if (row.synced) {
    const badge = node('span', t('已同步', 'Synced'));
    badge.dataset.gameSynced = '';
    button.appendChild(document.createTextNode(' '));
    button.appendChild(badge);
   }
   button.onclick = () => void run(async()=>{await selectGame(row);if(exclude)button.remove();});
   list.appendChild(button);
  }
  empty.hidden = rows.length !== 0;
  message('');
 }
 type GameRow = {ref: GameRef; name: string; type: string; synced?: true};
 async function catalogSearch(query:string):Promise<GameRow[]> {
  return api(path('/search')+'&q='+encodeURIComponent(query));
 }
 let lastRow:{ref:GameRef;name:string;type?:string}|null=null;
 async function selectGame(row:{ref:GameRef;name:string;type?:string}) {
  lastRow=row;
  onSelect(row);
  message(t('已選擇 ', 'Selected ')+gameCatalogKey(row.ref));
  if (!existingPanel || !existingStatus || !existingItems || !override) return;
  existingPanel.hidden=false;
  existingItems.replaceChildren();
  override.hidden=true;
  const guidance=find<HTMLElement>('[data-existing-guidance]')!;
  guidance.hidden=true;
  setConfirmation(true);
  existingStatus.textContent=t('正在確認既有收藏…','Checking existing collection records…');
  try {
   const result: {items: {id:number;display_name:string;acquisition_status:string;copies:number;held:number;
    versions:{language:string|null;edition:string|null;quantity:number}[];hasMoreVersions:boolean}[];hasMore:boolean} =
    await api(path()+'&action=existing&ref='+encodeURIComponent(gameCatalogKey(row.ref)),'GET',undefined,null,15000);
   const saveNeedsConfirmation=result.items.length>0;
   setConfirmation(saveNeedsConfirmation);
   existingPanel.hidden=!saveNeedsConfirmation;
   existingStatus.textContent=result.hasMore
    ?t('已有收藏，顯示前 20 筆。','Showing up to 20 existing collection records.')
    :t('此遊戲已有收藏。','This game already has collection records.');
   const template=find<HTMLTemplateElement>('[data-existing-copy]')!;
   const versionTemplate=find<HTMLTemplateElement>('[data-existing-version]')!;
   for (const item of result.items) {
    const li=node('li','');
    li.appendChild(node('strong',`#${item.id} · ${item.display_name}`));
    li.appendChild(node('span',`${adminStatusLabel(item.acquisition_status,en)} · ${t(`持有副本 ${item.held} 份`,`${item.held} held`)} · ${t(`全部紀錄 ${item.copies} 份`,`${item.copies} in total`)}`));
    if (item.versions?.length) {
     const versions=versionTemplate.content.firstElementChild!.cloneNode(true) as HTMLUListElement;
     const more=versions.querySelector<HTMLElement>('[data-versions-more]')!;
     for (const version of item.versions) {
      const name=[version.language,version.edition].filter(Boolean).join(' / ')||t('未填語言／版本','No language / edition');
      versions.insertBefore(node('li',`${name} × ${version.quantity}`),more);
     }
     more.hidden=!item.hasMoreVersions;
     li.appendChild(versions);
    }
    const link=template.content.firstElementChild!.cloneNode(true) as HTMLAnchorElement;
    link.href=`/admin/collection/${item.id}/copies?`+new URLSearchParams({scope,lang:en?'en':'zh-TW',add:'1'})+'#add-copy';
    if (onExisting) {
     if (existingLabel) link.textContent=existingLabel;
     link.setAttribute('role','button');
     link.addEventListener('click',event=>{event.preventDefault();onExisting(item);});
     link.addEventListener('keydown',event=>{if(event.key===' '){event.preventDefault();onExisting(item);}});
    }
    li.appendChild(link);
    existingItems.appendChild(li);
   }
   override.hidden=!saveNeedsConfirmation;
   guidance.hidden=!saveNeedsConfirmation;
  } catch {
   setConfirmation(false);
   existingStatus.textContent=t('無法確認是否已有收藏','Could not check for existing collection records');
  }
 }
 const bggCommands=new Map<number,string>();
 const notBggCommands=new Map<string,string>();
 const bggForm=find<HTMLFormElement>('[data-bgg-create]');
 const notBggForm=find<HTMLFormElement>('[data-notbgg-create]');
 const duplicate=find<HTMLParagraphElement>('[data-notbgg-duplicate]');
 const accessoryHelp=find<HTMLParagraphElement>('[data-notbgg-accessory]');
 const notBggType=notBggForm?.elements.namedItem('type') as HTMLSelectElement|null|undefined;
 const showAccessoryHelp=()=>{if(accessoryHelp)accessoryHelp.hidden=notBggType?.value!=='boardgameaccessory';};
 notBggType?.addEventListener('change',showAccessoryHelp);
 showAccessoryHelp();
 let acknowledgedName='';
 find<HTMLFormElement>('[data-picker-form]')?.addEventListener('input',()=>{onInput();});
 bggForm?.addEventListener('input',()=>{onInput();});
 notBggForm?.addEventListener('input',()=>{
  onInput();
  if (duplicate) duplicate.hidden=true;
  acknowledgedName='';
 });
 bggForm?.addEventListener('submit',event=>{
  event.preventDefault();
  void run(async()=>{
   const raw=String(new FormData(bggForm).get('bggId')??'').trim();
   const id=Number(raw);
   if (!/^\d+$/.test(raw)||!Number.isSafeInteger(id)||id<1||id>2147483647)
    throw new Error(t('請輸入一個有效的 BGG ID。','Enter one valid BGG ID.'));
   const query='BGG:'+id;
   const cached=(await catalogSearch(query)).find(row=>row.synced&&gameCatalogKey(row.ref)===query);
   if (cached) { await selectGame(cached); return; }
   const commandKey=bggCommands.get(id)??crypto.randomUUID();
   bggCommands.set(id,commandKey);
   message(t('正在同步 BGG…','Syncing BGG…'));
   const button=bggForm.querySelector('button')!;
   button.disabled=true;
   try {
    const result: {results:{bggId:number;status:string;code:string|null}[]} =
     await api('/api/admin/bgg','POST',{action:'sync',ids:[id]},commandKey,20000);
    const synced=result.results.find(row=>row.bggId===id);
    // Only a recorded per-ID failure ends this command; busy, timeout and lost responses keep the
    // key so a retry confirms the original request instead of starting another one.
    if (synced?.status==='failed') {
     bggCommands.delete(id);
     throw new Error(t('BGG 同步失敗','BGG sync failed')+' · '+(synced.code??'BGG_FETCH_FAILED')+t('。再按一次會重新抓取。','. Select again to fetch it again.'));
    }
    if (synced?.status!=='success') throw new Error(t('無法確認 BGG 同步結果','Could not confirm the BGG sync result'));
    const row=(await catalogSearch(query)).find(candidate=>gameCatalogKey(candidate.ref)===query);
    if (!row) throw new Error(t('無法讀取同步後的遊戲。','Could not load the synced game.'));
    bggCommands.delete(id);
    await selectGame(row);
   } catch (error) {
    if (error instanceof Error && error.name==='TimeoutError')
     throw new Error(t('BGG 同步逾時，可使用相同 ID 重試。','BGG sync timed out. Retry with the same ID.'));
    if (error instanceof Error && error.message.endsWith('BGG_SYNC_BUSY'))
     throw new Error(t('BGG 同步忙碌中，請稍後重試。','BGG sync is busy. Retry shortly.'));
    throw error;
   } finally { button.disabled=false; }
  });
 });
 notBggForm?.addEventListener('submit',event=>{
  event.preventDefault();
  void run(async()=>{
   const fields=new FormData(notBggForm);
   const name=String(fields.get('name')??'').trim(), type=String(fields.get('type')??'');
   if (!name) throw new Error(t('請輸入遊戲名稱。','Enter the game name.'));
   if (type==='boardgameaccessory') throw new Error(t('配件必須填寫分類，請前往 NotBGG 建立配件。','Accessories require a category. Use the NotBGG editor to create one.'));
   const body={name,type}, serialized=JSON.stringify(body), normalized=name.toLowerCase();
   if (duplicate && acknowledgedName!==normalized && !notBggCommands.has(serialized)) {
    const page:{items:{notBggId:string;name:string}[];nextCursor:string|null} =
     await api('/api/admin/notbgg?'+new URLSearchParams({q:name,limit:'20'}));
    const matches=page.items.filter(row=>row.name.toLowerCase()===normalized);
    if (matches.length || page.nextCursor) {
     duplicate.hidden=false;
     duplicate.textContent=matches.length
      ?t('已有同名 NotBGG。若確定要另建，請再按一次建立。','A NotBGG game with this name exists. Select Create again to continue.')
       +' '+matches.map(row=>row.notBggId).join(', ')
      :t('名稱搜尋超過 20 筆，無法確認是否同名。若要繼續，請再按一次建立。','The name search returned over 20 results. Select Create again to continue.');
     acknowledgedName=normalized;
     message('');
     return;
    }
   }
   const commandKey=notBggCommands.get(serialized)??crypto.randomUUID();
   notBggCommands.set(serialized,commandKey);
   const button=notBggForm.querySelector('button')!;
   button.disabled=true;
   try {
    const result:{admin:{notBggId:string;name:string}}=await api('/api/admin/notbgg','POST',body,commandKey);
    const ref=deserializeGameRef(result.admin.notBggId);
    const link=find<HTMLAnchorElement>('[data-notbgg-edit]')!;
    link.href='/admin/notbgg/'+encodeURIComponent(result.admin.notBggId.slice(7))+'?lang='+(en?'en':'zh-TW');
    link.hidden=false;
    if (duplicate) duplicate.hidden=true;
    await selectGame({ref,name:result.admin.name,type});
   } finally {button.disabled=false;}
  });
 });
 /** Asks again whether the selected game already has records, for example after the server refused. */
 async function recheck(){if(lastRow)await selectGame(lastRow);}
 return {search,recheck};
}
