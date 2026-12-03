export {};
const root=document.querySelector<HTMLElement>('[data-copies-admin]');
if(root){
    const en=root.dataset.lang==='en',t=(zh:string,english:string)=>en?english:zh;
    const status=root.querySelector<HTMLElement>('[data-copy-status]')!;
    const endpoint='/api/admin/collection/'+root.dataset.collectionId+'/copies?scope='+root.dataset.scope;
    const savedKey='copies-saved:'+location.pathname+':'+root.dataset.scope;
    try {
        const saved=sessionStorage.getItem(savedKey);
        if (saved) {
            sessionStorage.removeItem(savedKey);
            const {copyId, inventory, noHeld}=JSON.parse(saved);
            status.textContent=inventory ? t('副本狀態已儲存。','Copy status saved.') : t('副本已儲存。','Copy saved.');
            status.dataset.tone='success';
            root.querySelector<HTMLElement>('[data-inventory-warning]')!.hidden=!noHeld;
            const card=document.getElementById('copy-'+copyId);
            if (card) {
                const heading=card.querySelector(':scope > .copy-heading') ?? card.querySelector('h3')!;
                card.insertBefore(status,heading.nextSibling);
                requestAnimationFrame(() => {
                    card.scrollIntoView({block:'start'});
                    status.focus({preventScroll:true});
                });
            }
        }
    } catch (error) {
        console.warn('Copy save feedback unavailable', error);
    }

    const commands=new WeakMap<HTMLFormElement,{body:string;key:string}>();
    const openers=new WeakMap<HTMLDialogElement,HTMLButtonElement>();
    const initialFields=new WeakMap<HTMLFormElement,string>();
    const snapshot=(form:HTMLFormElement) => JSON.stringify([...new FormData(form)]);
    const unsaved=(form:HTMLFormElement) => initialFields.get(form)!==snapshot(form);
    let busy=false;

    function openDialog(button:HTMLButtonElement) {
        const dialog=document.getElementById(button.dataset.openCopy ?? '');
        if (!(dialog instanceof HTMLDialogElement) || dialog.open) return;
        const form=dialog.querySelector('form');
        if (form) initialFields.set(form,snapshot(form));
        openers.set(dialog,button);
        dialog.showModal();
        dialog.querySelector<HTMLElement>('input:not([type=hidden]), select, textarea, [data-close-copy]')?.focus();
    }

    function closeDialog(dialog:HTMLDialogElement) {
        if (busy) return;
        const form=dialog.querySelector('form');
        if (form && unsaved(form) && !window.confirm(t('要捨棄未儲存的變更嗎？','Discard unsaved changes?'))) return;
        if (form) {
            form.reset();
            form.querySelector('[name=to]')?.dispatchEvent(new Event('change',{bubbles:true}));
            const feedback=form.querySelector<HTMLElement>('[data-dialog-status]')!;
            feedback.textContent='';
            delete feedback.dataset.tone;
        }
        dialog.close();
    }

    root.addEventListener('click',event => {
        if (!(event.target instanceof HTMLElement)) return;
        const opener=event.target.closest<HTMLButtonElement>('[data-open-copy]');
        if (opener) openDialog(opener);
        const dialog=event.target.closest('[data-close-copy]')?.closest('dialog');
        if (dialog) closeDialog(dialog);
    });

    for (const dialog of root.querySelectorAll('dialog')) {
        dialog.addEventListener('cancel',event => {
            event.preventDefault();
            closeDialog(dialog);
        });
        dialog.addEventListener('close',() => {
            if (!root.querySelector('dialog[open]')) openers.get(dialog)?.focus();
        });
    }
    const addButton=root.querySelector<HTMLButtonElement>('#add-copy');
    if (root.dataset.openAdd==='1' && addButton) openDialog(addButton);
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
        const form=root.querySelector<HTMLFormElement>('dialog[open] form');
        if (form && unsaved(form)) {
            event.preventDefault();
        }
    });
    root.addEventListener('submit',async event=>{
        const form=event.target;
        if(!(form instanceof HTMLFormElement)||!form.dataset.copyAction)return;
        event.preventDefault();if(busy)return;
        const feedback=form.querySelector<HTMLElement>('[data-dialog-status]')!;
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
        if (condition && body.seal==='sealed' && form.dataset.sealBlocked==='1') {
            feedback.textContent=t('這份副本已有清點或卡套紀錄，不能設為未拆封。','This copy has counting or sleeve records and cannot be marked sealed.');
            feedback.dataset.tone='error';
            feedback.focus();
            return;
        }

        const serialized=JSON.stringify(body);
        let command=commands.get(form);
        if(command?.body!==serialized){command={body:serialized,key:crypto.randomUUID()};commands.set(form,command);}
        busy=true;
        const buttons=form.querySelectorAll('button');
        buttons.forEach(button=>button.disabled=true);
        feedback.textContent=t('儲存中…','Saving…');
        feedback.dataset.tone='info';
        try{
            const response=await fetch(endpoint,{method:form.dataset.copyAction==='create'?'POST':'PATCH',
                headers:{'Content-Type':'application/json','X-NotBGG-Request':'1','Idempotency-Key':command.key},body:serialized});
            const result=await response.json() as {success?:boolean;error?:{code?:string};data?:{copyId?:number;id?:number;heldAfter?:number}};
            if(!response.ok||!result.success){
                feedback.textContent=inventory&&result.error?.code==='COPY_STATE_CHANGED'
                    ?t('副本已被更新，請重新整理。','This copy has changed. Reload the page.')
                    :condition&&response.status===409
                    ?t('無法儲存：副本資料可能已被更新、收藏已封存，或副本已有清點／卡套紀錄。請重新載入後確認。',
                        'Could not save: the copy may have changed, the collection may be archived, or the copy may have counting or sleeve records. Reload to check.')
                    :response.status===409
                    ?t('收藏或副本已更新或封存。請重新載入後再試。','The collection or copy changed or was archived. Reload before retrying.')
                    :t('無法儲存副本。請檢查輸入與權限。','Could not save the copy. Check your input and access.');
                feedback.dataset.tone='error';
                feedback.focus();
                return;
            }

            const copyId=result.data?.copyId ?? result.data?.id ?? body.copyId;
            const url=new URL(location.href);
            url.searchParams.delete('add');
            if (typeof copyId==='number') {
                url.hash='copy-'+copyId;
                // New IDs sort last. Open a page containing the new card if the current page is full.
                if (form.dataset.copyAction==='create' &&
                    (root.querySelectorAll('[data-copy-id]').length>=20 || copyId<=Number(url.searchParams.get('after')))) {
                    url.searchParams.set('after',String(copyId-1));
                }
            }
            try {
                sessionStorage.setItem(savedKey,JSON.stringify({copyId,inventory,noHeld:result.data?.heldAfter===0}));
            } catch (error) {
                console.warn('Copy save feedback unavailable',error);
            }
            initialFields.set(form,snapshot(form));
            history.replaceState(history.state,'',url);
            location.reload();
        }catch{
            feedback.textContent=t('無法確認儲存結果，請重試或重新載入。','Could not confirm the save. Retry or reload.');
            feedback.dataset.tone='error';
            feedback.focus();
        }finally{
            busy=false;
            buttons.forEach(button=>button.disabled=false);
        }
    });
}
