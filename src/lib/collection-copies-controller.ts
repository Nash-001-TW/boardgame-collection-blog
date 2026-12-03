export {};
const root=document.querySelector<HTMLElement>('[data-copies-admin]');
if(root){
    const en=root.dataset.lang==='en',t=(zh:string,english:string)=>en?english:zh;
    const status=root.querySelector<HTMLElement>('[data-copy-status]')!;
    const endpoint='/api/admin/collection/'+root.dataset.collectionId+'/copies?scope='+root.dataset.scope;
    const savedKey='copies-saved:'+location.pathname+location.search;
    try{
        if(sessionStorage.getItem(savedKey)){
            sessionStorage.removeItem(savedKey);status.textContent=t('副本已儲存。','Copy saved.');status.dataset.tone='success';
        }
    }catch{/* Optional success feedback. */}
    const commands=new WeakMap<HTMLFormElement,{body:string;key:string}>();
    let busy=false;
    const dirty=new Set<HTMLFormElement>();
    root.addEventListener('input', event => {
        const form=(event.target as HTMLElement).closest('form');
        if(form)dirty.add(form);
    });
    root.addEventListener('change', event => {
        const target=event.target;
        if(!(target instanceof HTMLSelectElement)||target.name!=='to')return;
        const form=target.closest<HTMLFormElement>('form[data-copy-action="inventory"]');
        if(!form)return;
        const counterparty=form.querySelector<HTMLLabelElement>('[data-counterparty]')!;
        counterparty.hidden=!['loaned','sold','gifted_away'].includes(target.value);
        counterparty.querySelector('input')!.disabled=counterparty.hidden;
        const note=form.querySelector<HTMLTextAreaElement>('[name="note"]')!;
        note.required=target.value==='in_collection'&&['sold','gifted_away','lost'].includes(form.dataset.from??'');
        form.querySelector('[data-note-label]')!.textContent=note.required
            ?t('改回在藏的原因（必填，僅後台可見）','Reason for returning to collection (required, admin only)')
            :t('備註（選填，僅後台可見）','Note (optional, admin only)');
    });
    window.addEventListener('beforeunload', event => {
        if (dirty.size) event.preventDefault();
    });
    root.addEventListener('submit',async event=>{
        const form=event.target;
        if(!(form instanceof HTMLFormElement)||!form.dataset.copyAction)return;
        event.preventDefault();if(busy)return;
        const fields=new FormData(form);
        const condition=form.dataset.copyAction==='condition';
        const inventory=form.dataset.copyAction==='inventory';
        const body:Record<string,unknown>=condition?{action:'condition',revision:Number(fields.get('revision')),tags:fields.getAll('tags')}:{expectedRevision:Number(fields.get('expectedRevision'))};
        if(inventory){
            body.action='inventory';
            for(const name of ['to','occurredOn','counterparty','note'])if(fields.has(name))body[name]=fields.get(name);
        }else{
            for(const name of condition?['seal','inspection','trade','date','details']:['label','language','edition'])body[name]=condition?String(fields.get(name)??''):fields.get(name)||null;
        }
        if(form.dataset.copyAction==='create') for(const name of ['seal','trade']) body[name]=fields.get(name);
        if(fields.has('copyId'))body.copyId=Number(fields.get('copyId'));
        const serialized=JSON.stringify(body);
        let command=commands.get(form);
        if(command?.body!==serialized){command={body:serialized,key:crypto.randomUUID()};commands.set(form,command);}
        busy=true;root.querySelectorAll('button').forEach(button=>button.disabled=true);
        status.textContent=t('儲存中…','Saving…');status.dataset.tone='info';
        try{
            const response=await fetch(endpoint,{method:form.dataset.copyAction==='create'?'POST':'PATCH',
                headers:{'Content-Type':'application/json','X-NotBGG-Request':'1','Idempotency-Key':command.key},body:serialized});
            const result=await response.json() as {success?:boolean;error?:{code?:string};data?:{heldAfter:number}};
            if(!response.ok||!result.success){
                status.textContent=inventory&&result.error?.code==='COPY_STATE_CHANGED'
                    ?t('副本已被更新，請重新整理。','This copy has changed. Reload the page.')
                    :response.status===409
                    ?t('收藏或副本已更新或封存。請重新載入後再試。','The collection or copy changed or was archived. Reload before retrying.')
                    :t('無法儲存副本。請檢查輸入與權限。','Could not save the copy. Check your input and access.');
                status.dataset.tone='error';status.focus();return;
            }
            if(inventory){
                // Refresh this card from the admin page so current status and history come from one read.
                const refresh=await fetch(location.href,{cache:'no-store'});
                if(!refresh.ok)throw new Error('Copy refresh failed');
                const updated=new DOMParser().parseFromString(await refresh.text(),'text/html');
                const article=form.closest('article')!;
                const section=article.querySelector('[data-copy-inventory]')!;
                const replacement=updated.getElementById(article.id)?.querySelector('[data-copy-inventory]');
                if(!replacement)throw new Error('Copy inventory missing from refreshed page');
                if(section.querySelector('details[data-inventory-history][open]'))replacement.querySelector('[data-inventory-history]')?.setAttribute('open','');
                section.replaceWith(replacement);
                dirty.delete(form);
                root.querySelector<HTMLElement>('[data-inventory-warning]')!.hidden=result.data?.heldAfter!==0;
                status.textContent=t('副本狀態已儲存。','Copy status saved.');
                status.dataset.tone='success';
                (replacement.querySelector('summary')??status).focus();
                return;
            }
            try{sessionStorage.setItem(savedKey,'1');}catch{/* Optional success feedback. */}
            dirty.clear();
            location.reload();
        }catch{
            status.textContent=t('無法確認儲存結果，請重試或重新載入。','Could not confirm the save. Retry or reload.');
            status.dataset.tone='error';status.focus();
        }finally{busy=false;root.querySelectorAll('button').forEach(button=>button.disabled=false);}
    });
}
