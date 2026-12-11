import {crossLayerReasonLabel, crossLayerStateLabel, relationTypeLabel} from './relation-labels';
import type {CrossLayerCheck, CrossLayerSuggestion} from './cross-layer-relations';

const root = document.querySelector<HTMLElement>('[data-bgg-admin]');
if (root) connect(root);

function connect(root: HTMLElement) {
  const lang = root.dataset.lang === 'en' ? 'en' : 'zh-TW';
  const en = lang === 'en';
  const t = (zh: string, english: string) => en ? english : zh;
  const status = root.querySelector<HTMLElement>('[data-bgg-status]')!;
  const toolbar = root.querySelector<HTMLFormElement>('[data-game-relation-toolbar]');
  const filterToggle = toolbar?.querySelector<HTMLButtonElement>('[data-relation-filter-toggle]');
  function setFilterOpen(open: boolean) {
    toolbar?.toggleAttribute('data-filter-open', open);
    filterToggle?.setAttribute('aria-expanded', String(open));
  }
  filterToggle?.addEventListener('click', () => setFilterOpen(!toolbar?.hasAttribute('data-filter-open')));
  toolbar?.querySelector('[data-relation-search]')?.addEventListener('input', () => setFilterOpen(true));
  const url = new URL(location.href);
  const readError = root.querySelector('p[role=alert]');
  if (readError && url.searchParams.get('view') === 'relations' &&
      url.searchParams.get('domain') !== 'collection' &&
      ['bgg', 'all'].includes(url.searchParams.get('origin') ?? '')) {
    url.searchParams.set('origin', 'manual');
    url.searchParams.delete('after');
    const manual = document.createElement('a');
    manual.href = url.href;
    manual.textContent = t('回到手動關聯以縮小篩選範圍', 'Return to Manual to narrow the filter');
    readError.appendChild(document.createTextNode(' '));
    readError.appendChild(manual);
  }
  const saved = 'bgg-admin-saved:' + location.href;
  try {
    const value = sessionStorage.getItem(saved);
    if (value) {
      status.textContent = value;
      sessionStorage.removeItem(saved);
    }
  } catch {
    // Storage can be unavailable. The current page still supports all operations.
  }

  const commands = new Map<string, {body: string; key: string; unconfirmed?: boolean}>();
  let busy = false;
  const rejectionsBeforeReplay = new Set([
    'INVALID_RELATION', 'UNAUTHENTICATED', 'FORBIDDEN', 'ORIGIN_REJECTED', 'RATE_LIMITED',
    'RATE_LIMITER_UNAVAILABLE', 'DATABASE_UNAVAILABLE', 'INVALID_BODY', 'INVALID_JSON',
    'JSON_REQUIRED', 'INVALID_CONTENT_LENGTH', 'BODY_TOO_LARGE', 'BODY_COMPLEXITY', 'TOO_MANY_FIELDS',
  ]);
  const definiteRejections = new Set([
    ...rejectionsBeforeReplay,
    'INVALID_RELATION_REFERENCE', 'RELATION_DIRECTION_UNVERIFIED',
    'RELATION_GAME_BLOCKED', 'RELATION_GAME_UNAVAILABLE', 'RELATION_GAME_EXISTS', 'RELATION_PREVIEW_STALE',
    'RELATION_GAME_STATE_CHANGED', 'RELATION_COLLECTION_STATE_CHANGED', 'RELATION_STATE_CHANGED',
    'IDEMPOTENCY_CONFLICT',
  ]);

  function errorMessage(code: string, relation: boolean) {
    switch (code) {
      case 'INVALID_BGG_IGNORE': return t('請填寫忽略原因（最多 500 字）。', 'Enter a reason to ignore (max 500 characters).');
      case 'BGG_IGNORE_STATE_CHANGED': return t('這筆的同步狀態已變更，請重新整理後再試。', 'The sync state changed. Refresh and try again.');
      case 'BGG_SYNC_BUSY': return t('另一同步正在執行或冷卻中，請稍後重試。', 'A sync is active or cooling down. Retry shortly.');
      case 'BGG_AUTH_UNAVAILABLE': return t('伺服器尚未設定 BGG 認證。', 'BGG server authentication is not configured.');
      case 'RELATION_GAME_BLOCKED': return t('遊戲層不可建立。','The game relation is blocked.');
      case 'RELATION_GAME_UNAVAILABLE': return t('遊戲層暫時無法判定。','The game relation cannot be checked right now.');
      case 'RELATION_GAME_EXISTS': return t('遊戲層已有等價關聯。','An equivalent game relation exists.');
      case 'RELATION_PREVIEW_STALE': return t('收藏的對應遊戲已變更，請重新預覽。','The games assigned to the collection have changed. Refresh the preview.');
      case 'RELATION_GAME_STATE_CHANGED': return t('遊戲層狀態已變更。','The game relation state changed.');
      case 'RELATION_COLLECTION_STATE_CHANGED': return t('收藏層狀態已變更。','The collection relation state changed.');
      case 'RELATION_DIRECTION_UNVERIFIED': return t('無法驗證關聯方向或角色，請確認主遊戲、擴充、配件或合輯身份。', 'Relation direction or roles cannot be verified. Check base, expansion, accessory or bundle identities.');
      case 'RELATION_CYCLE': return t('此關聯會形成依賴循環。', 'This relation would create a dependency cycle.');
      case 'INVALID_RELATION_REFERENCE': return t('無法使用所選端點。請確認資料仍有效、收藏範圍一致，且遊戲端點沒有指向同一個已連結身分。', 'The selected endpoints are unavailable, outside the same collection scope, or already linked as one game identity.');
      case 'RELATION_STATE_CHANGED': return t('關聯狀態已變更或已有相同關聯。請核對後重試。', 'The relation changed or a duplicate exists. Check the current records and retry.');
      case 'INVALID_RELATION': return t('無法完成。請選擇兩個不同的端點並核對關聯類型。', 'Could not complete. Select two different endpoints and check the relation type.');
      default: return relation
        ? t('無法完成關聯操作，請稍後重試。', 'Could not complete the relation operation. Retry later.')
        : t('無法完成。請檢查最多 3 筆不同 ID 及權限後重試。', 'Could not complete. Check the limit of 3 distinct IDs and access.');
    }
  }

  async function send(body: Record<string, unknown>, scope: string, form?: HTMLFormElement) {
    if (busy) return;
    const crossWrite = body.action === 'save-with-game' || body.action === 'add-game';
    const serialized = JSON.stringify(body);
    let command = commands.get(scope);
    if (command?.body !== serialized) {
      command = {body: serialized, key: crypto.randomUUID()};
      commands.set(scope, command);
    }
    const localError = form?.querySelector<HTMLElement>('[data-relation-error]');
    const buttons = [...root.querySelectorAll('button:enabled')] as HTMLButtonElement[];
    busy = true;
    buttons.forEach(button => button.disabled = true);
    if (localError) localError.hidden = true;
    status.textContent = t('處理中…', 'Working…');
    let responseCode: string | undefined;
    try {
      const response = await fetch('/api/admin/bgg', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', 'X-NotBGG-Request': '1', 'Idempotency-Key': command.key},
        body: serialized,
      });
      const mediaType = response.headers.get('Content-Type')?.split(';', 1)[0]?.trim().toLowerCase();
      if (crossWrite && (response.redirected || mediaType !== 'application/json')) {
        throw new Error('Cross-layer response unavailable');
      }
      const result = await response.json() as {
        success?: boolean;
        error?: {code: string};
        data?: {game?: {state:string}; results?: {bggId: number; status: string; code: string | null}[]};
      };
      if (!response.ok || !result.success) {
        responseCode = result.error?.code;
        throw new Error(responseCode ?? 'BGG_SERVICE_UNAVAILABLE');
      }
      const message = result.data?.results?.map(item =>
        'BGG ' + item.bggId + ' · ' + (item.status === 'success' ? t('成功', 'Succeeded') : t('失敗', 'Failed')) +
        (item.code ? ' · ' + item.code : '')).join(' / ') ??
        (body.action === 'ignore' ? t('已註記忽略。', 'Marked as ignored.') :
          body.action === 'unignore' ? t('已取消忽略。', 'No longer ignored.') :
          body.action === 'add-game' ? t('已補建遊戲關聯','Game relation added.') :
          body.action === 'save-with-game' ? (result.data?.game?.state === 'existing'
            ? t('已建立收藏組合；遊戲關聯原本就存在','Collection combination created. The game relation already existed.')
            : t('已建立收藏組合與遊戲關聯','Collection combination and game relation created.')) :
          body.action === 'archive' ? t('關聯已封存。', 'Relation archived.') : t('關聯已儲存。', 'Relation saved.'));
      const next = new URL(location.href);
      if ((body.action === 'save' || body.action === 'save-with-game') && body.domain === 'collection' && body.id === 0) {
        next.searchParams.set('relationTarget', String(body.targetId));
      }
      try {
        sessionStorage.setItem('bgg-admin-saved:' + next.href, message);
      } catch {
        // Navigation still refreshes the saved relation when storage is unavailable.
      }
      if (next.href === location.href) location.reload();
      else location.assign(next.href);
    } catch (error) {
      const code = crossWrite ? responseCode ?? '' : error instanceof Error ? error.message : '';
      let message = errorMessage(code, Boolean(localError));
      if (crossWrite && definiteRejections.has(code) && !(command.unconfirmed && rejectionsBeforeReplay.has(code))) {
        if (['INVALID_RELATION_REFERENCE','RELATION_DIRECTION_UNVERIFIED'].includes(code))
          message = t('收藏層。','Collection relation. ') + message;
        message += t('兩層都沒有寫入。',' Neither layer was written.');
      } else if (crossWrite) {
        command.unconfirmed = true;
        message = t('尚無法確認結果。請使用相同內容重試，或查看關聯清單。',
          'The result is unconfirmed. Retry with the same content or check the relation list.');
      }
      const refresh = form?.querySelector<HTMLButtonElement>('[data-cross-refresh]');
      if (refresh) refresh.hidden = code !== 'RELATION_PREVIEW_STALE';
      if (localError) {
        status.textContent = '';
        localError.hidden = false;
        localError.textContent = message + (/^[A-Z][A-Z_]+$/.test(code) ? ' (' + code + ')' : '');
        localError.focus();
      } else {
        status.textContent = message;
        status.dataset.tone = 'error';
        status.focus();
      }
      buttons.forEach(button => button.disabled = false);
      busy = false;
      if (code === 'RELATION_PREVIEW_STALE') {
        const submit = form?.querySelector<HTMLButtonElement>('[data-relation-submit]');
        if (submit) submit.disabled = true;
      } else if (form === editor) updateSubmit();

    }
  }

  const editor = root.querySelector<HTMLFormElement>('[data-bgg-action=relation]');
  const editorSelect = (name: string) => {
    const field = editor?.elements.namedItem(name);
    return field instanceof HTMLSelectElement ? field : undefined;
  };
  const source = editorSelect('sourceId');
  const target = editorSelect('targetId');
  const type = editorSelect('type');
  const preview = editor?.querySelector<HTMLElement>('[data-relation-preview]');
  const hint = editor?.querySelector<HTMLElement>('[data-relation-hint]');
  const crossPreview = editor?.querySelector<HTMLElement>('[data-cross-preview]');
  const crossOptions = editor?.querySelector<HTMLElement>('[data-cross-options]');
  const crossCreate = editor?.querySelector<HTMLInputElement>('[data-cross-create]');
  const crossConfirmed = editor?.querySelector<HTMLInputElement>('[data-cross-confirmed]');
  const crossConfirmation = editor?.querySelector<HTMLElement>('[data-cross-confirmation]');
  const crossSummary = editor?.querySelector<HTMLElement>('[data-cross-summary]');
  const editorSubmit = editor?.querySelector<HTMLButtonElement>('[data-relation-submit]');
  const addForm = root.querySelector<HTMLFormElement>('[data-bgg-action=add-game]');
  let assessment: CrossLayerCheck | undefined;
  let addition: {id:number;revision:number;sourceId:number;targetId:number;type:string;
    sourceGameId:number;targetGameId:number;sourceName:string;targetName:string} | undefined;
  const suggestionPanel = editor?.querySelector<HTMLElement>('[data-relation-suggestions]');
  const suggestionItems = suggestionPanel?.querySelector('[data-relation-suggestion-items]');
  const suggestionData = suggestionPanel?.querySelector('[data-relation-suggestion-data]');
  const suggestions: Record<string,CrossLayerSuggestion[]> | null = suggestionData ? JSON.parse(suggestionData.textContent ?? '{}') : null;
  let previewRequest: AbortController | undefined;
  let additionRequest: AbortController | undefined;
  let adding = false;
  let suggestType = false;

  function updateSuggestions() {
    if (!suggestionPanel || !suggestionItems || !source) return;
    const entries = suggestions?.[source.value] ?? [];
    suggestionPanel.hidden = !adding || !source.value || (suggestions !== null && !entries.length);
    suggestionItems.replaceChildren(...entries.map(entry => {
      const row = document.createElement('div');
      const label = document.createElement('span');
      label.textContent = '#' + entry.target + ' ' + entry.name + ' · ' + relationTypeLabel(entry.type, lang) +
        (entry.confirmation === 'unconfirmed' ? ' · ' + t('未確認','Unconfirmed') : '');
      const button = document.createElement('button');
      button.className = 'admin-button';
      button.type = 'button';
      button.dataset.suggestionTarget = String(entry.target);
      button.dataset.suggestionType = entry.type;
      button.textContent = t('使用此建議','Use suggestion');
      row.appendChild(label);
      row.appendChild(button);
      return row;
    }));
  }

  async function fetchPreview(sourceId: string, targetId: string, relationType: string, signal: AbortSignal): Promise<CrossLayerCheck> {
    const address = new URL(location.pathname,location.origin);
    address.search = new URLSearchParams({view:'relations',domain:'collection',lang,
      previewRelation:'1',previewSource:sourceId,previewTarget:targetId,previewType:relationType}).toString();
    const response = await fetch(address,{signal});
    if (!response.ok) throw new Error('Relation check unavailable');
    return response.json();
  }

  function updateSubmit() {
    if (editorSubmit) editorSubmit.disabled = busy || Boolean(adding && crossOptions && !assessment);
  }

  function updateCrossOptions() {
    if (!crossCreate || !crossConfirmation || !crossSummary) return;
    crossConfirmation.hidden = !crossCreate.checked;
    const count = Number(crossCreate.checked);
    crossSummary.textContent = t(`本次建立：收藏組合 1 筆、遊戲關聯 ${count} 筆`,
      `Creates 1 collection combination and ${count} game relation${count === 1 ? '' : 's'}`);
  }

  function updateCrossPreview(preserve = false) {
    if (!crossPreview || !crossOptions || !crossCreate || !crossConfirmed || !source || !target || !type) return;
    previewRequest?.abort();
    const checked = crossCreate.checked;
    crossOptions.hidden = !adding;
    crossPreview.textContent = '';
    assessment = undefined;
    crossCreate.checked = false;
    crossCreate.disabled = true;
    if (!preserve) crossConfirmed.checked = false;
    updateSubmit();
    updateCrossOptions();
    if (!adding || !source.value || !target.value) return;
    if (source.value === target.value) {
      crossPreview.textContent = t('請選擇不同的來源與目標收藏。','Select different source and target collections.');
      return;
    }
    const request = new AbortController();
    previewRequest = request;
    const render = (result: CrossLayerCheck) => {
      if (request.signal.aborted) return;
      assessment = result;
      crossPreview.textContent = t('對應遊戲關聯','Matching game relation') + ' · ' + crossLayerStateLabel(result.state,lang) +
        (result.reason ? ' · ' + crossLayerReasonLabel(result.reason,lang) : '');
      crossCreate.disabled = result.state !== 'addable';
      crossCreate.checked = !crossCreate.disabled && (preserve ? checked : ['requires_base','expansion_of','accessory_for'].includes(type.value));
      updateSubmit();
      updateCrossOptions();
    };
    crossPreview.textContent = t('正在判定對應遊戲關聯…','Checking matching game relation…');
    void fetchPreview(source.value,target.value,type.value,request.signal).then(render)
      .catch(() => render({state:'unavailable',reason:'read_failed',sources:[],confirmation:null}));
  }

  function showAddition(form: HTMLFormElement) {
    const direction = form.querySelector<HTMLElement>('[data-game-add-direction]')!;
    if (addition) direction.textContent = addition.sourceName + ' → ' + addition.targetName + ' · ' + relationTypeLabel(addition.type,lang);
  }

  async function refreshAddition(form: HTMLFormElement) {
    if (!addition) return;
    additionRequest?.abort();
    const request = new AbortController();
    additionRequest = request;
    const submit = form.querySelector<HTMLButtonElement>('[data-relation-submit]')!;
    const refresh = form.querySelector<HTMLButtonElement>('[data-cross-refresh]')!;
    submit.disabled = true;
    refresh.disabled = true;
    const error = form.querySelector<HTMLElement>('[data-relation-error]')!;
    try {
      const result = await fetchPreview(String(addition.sourceId),String(addition.targetId),addition.type,request.signal);
      if (request.signal.aborted) return;
      if (result.state === 'addable' && result.sourceGame && result.targetGame && result.sourceName && result.targetName) {
        Object.assign(addition,{sourceGameId:result.sourceGame,targetGameId:result.targetGame,
          sourceName:result.sourceName,targetName:result.targetName});
        showAddition(form);
        submit.disabled = false;
        refresh.hidden = true;
        submit.focus();
      } else {
        error.textContent = crossLayerStateLabel(result.state,lang) + (result.reason ? ' · ' + crossLayerReasonLabel(result.reason,lang) : '');
        error.hidden = false;
        error.focus();
      }
    } catch {
      if (request.signal.aborted) return;
      error.textContent = crossLayerReasonLabel('read_failed',lang);
      error.hidden = false;
      error.focus();
    } finally {
      if (!request.signal.aborted) refresh.disabled = false;
    }
  }

  function updatePreview() {
    if (!source || !target || !type || !preview || !hint) return;
    const label = (field: HTMLSelectElement) => field.value ? field.selectedOptions[0]?.textContent?.trim() : '—';
    preview.textContent = label(source) + ' → ' + label(target);
    const rule = type.selectedOptions[0]?.dataset.hint;
    hint.textContent = rule ? t('方向限制', 'Direction rule') + ' · ' + rule : '';
    updateCrossPreview();
  }

  function updateSuggestedType() {
    if (!suggestType || !source || !type) return;
    const itemType = source.selectedOptions[0]?.dataset.itemType;
    type.value = itemType === 'expansion' ? 'expansion_of' : itemType === 'accessory' ? 'accessory_for' : 'other';
  }

  function filterPicker(search: HTMLInputElement) {
    const picker = search.closest('[data-relation-picker]')!;
    const select = picker.querySelector('select')!;
    const message = picker.querySelector<HTMLElement>('[data-relation-no-matches]')!;
    const terms = search.value.trim().toLocaleLowerCase().split(/\s+/);
    let match = false;
    for (const option of select.options) {
      const text = option.textContent?.toLocaleLowerCase() ?? '';
      const matches = terms.every(term => text.includes(term));
      if (option.value && matches) match = true;
      option.hidden = Boolean(option.value && !matches && !option.selected);
    }
    message.hidden = !search.value.trim() || match;
  }

  root.addEventListener('input', event => {
    if (event.target instanceof HTMLInputElement && event.target.matches('[data-relation-search]')) filterPicker(event.target);
  });
  root.addEventListener('change', event => {
    const field = event.target;
    if (field === crossCreate) { updateCrossOptions(); return; }
    if (!(field instanceof HTMLSelectElement)) return;
    const search = field.closest('[data-relation-picker]')?.querySelector<HTMLInputElement>('[data-relation-search]');
    if (search) filterPicker(search);
    if (field === type) suggestType = false;
    if (field === source) { updateSuggestedType(); updateSuggestions(); }
    if (field.form === editor) updatePreview();
  });

  function setFields(form: HTMLFormElement, values: Record<string, unknown>) {
    for (const [name, value] of Object.entries(values)) {
      const field = form.elements.namedItem(name);
      if (field instanceof HTMLInputElement && field.type === 'checkbox') field.checked = Boolean(value);
      else if (field instanceof HTMLInputElement || field instanceof HTMLSelectElement || field instanceof HTMLTextAreaElement) {
        const string = String(value);
        // An older row can reference an archived endpoint. Require an active selection before saving.
        field.value = field instanceof HTMLSelectElement && !Array.from(field.options).some(option => option.value === string) ? '' : string;
      }
    }
  }

  function openDialog(opener: HTMLElement) {
    const dialog = document.getElementById(opener.dataset.relationOpen ?? '');
    if (!(dialog instanceof HTMLDialogElement) || dialog.open || busy) return;
    const error = dialog.querySelector<HTMLElement>('[data-relation-error]');
    if (error) { error.hidden = true; error.textContent = ''; }
    if (dialog.id === 'relation-editor' && editor) {
      // Hidden inputs reflect the value attribute, so reset the command fields explicitly.
      editor.reset();
      const edit = opener.dataset.relationEdit;
      setFields(editor, edit ? JSON.parse(edit) : {id: 0, revision: 0, notes: ''});
      const title = dialog.querySelector<HTMLElement>('h2')!;
      title.textContent = (edit ? title.dataset.edit : title.dataset.add) ?? '';
      adding = !edit;
      suggestType = adding && editor.hasAttribute('data-collection-editor');
      updateSuggestedType();
      if (adding && opener.dataset.relationPrefill) {
        setFields(editor,{type:opener.dataset.relationPrefill});
        suggestType = false;
      }
      editor.querySelectorAll<HTMLInputElement>('[data-relation-search]').forEach(filterPicker);
      updateSuggestions();
      updatePreview();
    }
    const refresh = dialog.querySelector<HTMLButtonElement>('[data-cross-refresh]');
    if (refresh) { refresh.hidden = true; refresh.disabled = false; }
    if (dialog.id === 'relation-add-game' && addForm) {
      addForm.reset();
      addition = JSON.parse(opener.dataset.gameAdd ?? 'null');
      showAddition(addForm);
      addForm.querySelector<HTMLButtonElement>('[data-relation-submit]')!.disabled = !addition;
    }
    if (dialog.id === 'relation-archive') {
      setFields(dialog.querySelector('form')!, JSON.parse(opener.dataset.relationArchive ?? '{}'));
      dialog.querySelector('[data-relation-archive-description]')!.textContent = opener.dataset.relationDescription ?? '';
    }
    dialog.showModal();
  }

  root.querySelectorAll('dialog').forEach(dialog => {
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
    dialog.addEventListener('close', () => {
      if (!dialog.open && dialog.id === 'relation-editor') previewRequest?.abort();
      if (!dialog.open && dialog.id === 'relation-add-game') additionRequest?.abort();
    });
  });
  const prefill = root.querySelector<HTMLElement>('[data-relation-prefill]');
  if (prefill) openDialog(prefill);
  root.addEventListener('submit', event => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || !form.dataset.bggAction) return;
    event.preventDefault();
    const data = new FormData(form);
    const action = form.dataset.bggAction;
    if (action === 'ignore') {
      void send({action: 'ignore', bggId: Number(form.dataset.bggId), reason: String(data.get('reason') ?? '')}, 'ignore:' + form.dataset.bggId);
      return;
    }
    if (action === 'sync') {
      void send({action: 'sync', ids: String(data.get('ids')).split(',').map(value => Number(value.trim()))}, 'sync');
      return;
    }
    if (form.querySelector<HTMLButtonElement>('[data-relation-submit]')?.disabled) return;
    if (action === 'add-game' && addition) {
      const {id,revision,sourceGameId,targetGameId} = addition;
      void send({action,domain:'collection',id,revision,sourceGameId,targetGameId,confirmed:data.has('confirmed')},action+':'+id,form);
      return;
    }
    const body: Record<string, unknown> = {action: action === 'archive' ? 'archive' : 'save'};
    for (const [name, value] of data) body[name] = value;
    for (const name of ['id', 'revision', 'sourceId', 'targetId']) if (data.has(name)) body[name] = Number(data.get(name));
    if (action !== 'archive') body.confirmed = data.has('confirmed');
    if (form === editor && adding && crossCreate?.checked && assessment?.state === 'addable') {
      body.action = 'save-with-game';
      body.sourceGameId = assessment.sourceGame;
      body.targetGameId = assessment.targetGame;
      body.confirmed = Boolean(crossConfirmed?.checked);
    }
    void send(body, action + ':' + String(body.id), form);
  });

  root.addEventListener('click', event => {
    const element = event.target;
    if (!(element instanceof Element)) return;
    const opener = element.closest<HTMLElement>('[data-relation-open]');
    const single = element.closest<HTMLElement>('[data-sync-id]');
    const unignore = element.closest<HTMLElement>('[data-bgg-unignore]');
    const suggestion = element.closest<HTMLElement>('[data-suggestion-target]');
    const refresh = element.closest<HTMLButtonElement>('[data-cross-refresh]');
    if (unignore) void send({action: 'unignore', bggId: Number(unignore.dataset.bggUnignore)}, 'unignore:' + unignore.dataset.bggUnignore);
    else if (opener) openDialog(opener);
    else if (refresh?.form && !busy) {
      const error = refresh.form.querySelector<HTMLElement>('[data-relation-error]')!;
      error.hidden = true;
      if (refresh.form === editor) {
        refresh.hidden = true;
        updateCrossPreview(true);
        source?.focus();
      } else void refreshAddition(refresh.form);
    }
    else if (suggestion && editor && target) {
      setFields(editor,{targetId:suggestion.dataset.suggestionTarget,type:suggestion.dataset.suggestionType});
      suggestType = false;
      target.dispatchEvent(new Event('change',{bubbles:true}));
    }
    else if (element.closest('[data-relation-close]')) element.closest('dialog')?.close();
    else if (element.closest('[data-relation-swap]') && source && target && editor) {
      [source.value, target.value] = [target.value, source.value];
      editor.querySelectorAll<HTMLInputElement>('[data-relation-search]').forEach(search => {
        search.value = '';
        filterPicker(search);
      });
      updateSuggestions();
      updatePreview();
    } else if (single) void send({action: 'sync', ids: [Number(single.dataset.syncId)]}, 'sync');
    else if (element.closest('[data-sync-selected]')) {
      void send({action: 'sync', ids: [...root.querySelectorAll<HTMLInputElement>('[data-sync-select]:checked')].map(input => Number(input.value))}, 'sync');
    }
  });
}
