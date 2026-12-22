import { initializeGamePicker } from './game-picker-controller';
import { gameCatalogKey, type GameRef } from './game-identity';
import { watchCollectionCover } from './collection-cover';

type ApiError = { code: string; set?: { id: number; name: string } };
type Command = { body: Record<string, unknown>; url: string; method: string };
class SetRequestError extends Error {
    constructor(public detail: ApiError) { super(detail.code); }
}

export function connectCollectionSets(root: HTMLElement) {
    const en = root.dataset.lang === 'en';
    const t = (zh: string, english: string) => en ? english : zh;
    const find = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
    const findAll = <T extends HTMLElement>(selector: string) => Array.from(root.querySelectorAll<T>(selector));
    const notice = find('[data-set-message]');
    const pageUrl = (id: number) => {
        const url = new URL(location.href);
        url.searchParams.set('set', String(id));
        return url;
    };
    const setBranch = (button: HTMLButtonElement, open: boolean) => {
        button.setAttribute('aria-expanded', String(open));
        button.textContent = open ? '▾' : '▸';
        button.closest('[data-set-node]')!.querySelector<HTMLElement>(':scope > [data-branch-children]')!.hidden = !open;
    };
    // The phone sheet opens only through this script, so its directory is a copy of the server-rendered
    // desktop tree. Copy before wiring the navs below; cloned nodes carry no listeners.
    const tree = root.querySelector('nav[data-set-nav] > .set-tree-list');
    if (tree) root.querySelector<HTMLElement>('[data-sheet-tree]')?.appendChild(tree.cloneNode(true));
    for (const nav of findAll('[data-set-nav]')) {
        const branches = Array.from(nav.querySelectorAll<HTMLButtonElement>('[data-branch]'));
        branches.forEach(button => button.addEventListener('click', () => setBranch(button, button.getAttribute('aria-expanded') !== 'true')));
        nav.querySelectorAll<HTMLButtonElement>('[data-branches]').forEach(button => {
            button.addEventListener('click', () => branches.forEach(branch => setBranch(branch, button.dataset.branches === 'open')));
        });
        const search = nav.querySelector<HTMLInputElement>('[data-set-search]')!;
        const nodes = Array.from(nav.querySelectorAll<HTMLElement>('[data-set-node]')).reverse();
        const manuallyOpen = new Map<HTMLButtonElement, boolean>();
        search.addEventListener('input', () => {
            const query = search.value.trim().toLocaleLowerCase();
            if (query && manuallyOpen.size === 0) {
                branches.forEach(branch => manuallyOpen.set(branch, branch.getAttribute('aria-expanded') === 'true'));
            }
            for (const node of nodes) {
                const matches = node.dataset.name!.toLocaleLowerCase().includes(query);
                const hasMatch = Array.from(node.querySelectorAll<HTMLElement>('[data-set-node]')).some(child => !child.hidden);
                node.hidden = !matches && !hasMatch;
                const branch = node.querySelector<HTMLButtonElement>(':scope > div > [data-branch]');
                if (branch && query) setBranch(branch, hasMatch);
            }
            if (!query) {
                manuallyOpen.forEach((open, branch) => setBranch(branch, open));
                manuallyOpen.clear();
            }
        });
    }
    // A broken cover URL falls back to the placeholder icon underneath it.
    findAll<HTMLImageElement>('.set-cover img').forEach(image => watchCollectionCover(image, () => image.remove()));
    // SET-Q410: the phone set switcher is a bottom sheet sharing the desktop tree markup and search.
    const sheet = root.querySelector<HTMLDialogElement>('[data-set-sheet]');
    root.querySelector('[data-sheet-open]')?.addEventListener('click', () => sheet?.showModal());
    sheet?.querySelector('[data-sheet-close]')?.addEventListener('click', () => sheet.close());
    sheet?.addEventListener('click', event => { if (event.target === sheet) sheet.close(); });
    const members = findAll('[data-member-status]');
    const filter = root.querySelector('[data-member-filter]') as HTMLSelectElement | null;
    filter?.addEventListener('change', () => {
        // SET-Q418/Q433: the server marks the missing required members: required members outside alternatives
        // that are not owned now, plus the unowned members of the nearest option of each unsatisfied alternative.
        const matches = (row: HTMLElement) => !filter.value || (filter.value === 'missing_required'
            ? row.dataset.memberMissing === '1'
            : filter.value === row.dataset.memberStatus);
        members.forEach(row => { row.hidden = !matches(row); });
        const empty = find('[data-filter-empty]');
        empty.textContent = (filter.value === 'missing_required' ? empty.dataset.missingText : empty.dataset.text) ?? '';
        empty.hidden = !filter.value || members.some(row => !row.hidden);
    });

    const dialog = root.querySelector<HTMLDialogElement>('[data-set-dialog]');
    if (!dialog) return;
    const form = find<HTMLFormElement>('[data-set-form]');
    const picker = find('[data-picker-wrap]');
    const pendingList = find<HTMLUListElement>('[data-pending-games]');
    const pendingStatus = find('[data-selected-game]');
    const save = find<HTMLButtonElement>('[data-set-save]');
    const confirm = find('[data-confirmation]');
    const message = find('[data-set-dialog-message]');
    let active: HTMLButtonElement;
    // 「＋ 成員」: every picked game joins a pending list that can be trimmed before saving all of them.
    let pending: { ref: GameRef; name: string }[] = [];
    let addedAny = false;
    const memberIdentities = new Set<string>(JSON.parse(root.dataset.memberIdentities ?? '[]') as string[]);
    let busy = false;
    const retries = new Map<string, string>();

    async function api(url: string, method = 'GET', body?: unknown, key?: string | null, timeoutMs = 15000) {
        const response = await fetch(url, {
            method, mode: 'same-origin', signal: AbortSignal.timeout(timeoutMs),
            headers: method === 'GET' ? undefined : {
                'Content-Type': 'application/json', 'X-NotBGG-Request': '1', 'Idempotency-Key': key!,
            },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        const payload = await response.json() as { success?: boolean; error?: ApiError; data?: unknown };
        if (!response.ok || payload.success !== true) throw new SetRequestError(payload.error ?? { code: 'SERVICE_UNAVAILABLE' });
        return payload.data;
    }
    const showError = (error: unknown, area: HTMLElement) => {
        const detail = error instanceof SetRequestError ? error.detail : { code: 'SERVICE_UNAVAILABLE' };
        const labels: Record<string, string> = {
            SET_HAS_CHILDREN: t('請先移走或封存子套組，再封存此套組。', 'Move or archive the child sets before archiving this set.'),
            SET_PARENT_ARCHIVED: t('請先還原父層套組。', 'Restore the parent set first.'),
            SET_DEPTH: t('套組最多三層。', 'Sets can have at most three levels.'),
            SET_CYCLE: t('無法移到自己或自己的子套組。', 'A set cannot be moved under itself or its descendants.'),
            SET_MEMBER_DUPLICATE: t('此遊戲已在此套組。', 'This game already belongs to this set.'),
            SET_MEMBER_INVALID: t('找不到可用的遊戲身分。', 'This game identity is unavailable.'),
            SET_ARCHIVED: t('套組的封存狀態已變更，請重新載入。', 'The archive status changed. Reload the page.'),
            REVISION_CONFLICT: t('套組已變更，請重新載入頁面。', 'The set changed. Reload the page.'),
            SET_ORDER_BOUNDARY: t('已到排序邊界。', 'The entry is already at the end of the order.'),
            SET_MEMBER_IN_ALTERNATIVE: t('這個成員屬於替代組，請先從方案移除。', 'This member belongs to an alternative. Remove it from the option first.'),
            INVALID_ALTERNATIVE: t('替代組至少要有 2 個方案，每個方案至少 1 名成員，方案標籤不可重複。',
                'An alternative needs at least 2 options, each with at least 1 member and its own label.'),
            ALTERNATIVE_NOT_FOUND: t('替代組已不存在，請重新載入。', 'The alternative no longer exists. Reload the page.'),
            ALTERNATIVE_IMMUTABLE: t('替代組已不存在，請重新載入。', 'The alternative no longer exists. Reload the page.'),
            SET_MEMBER_ROLE_UNCHANGED: t('成員角色已經變更，請重新載入。', 'The member role already changed. Reload the page.'),
            INVALID_TEXT: t('請確認套組名稱及備註長度。', 'Check the set name and notes length.'),
            RATE_LIMITED: t('操作過於頻繁，請稍後再試。', 'Too many requests. Try again later.'),
        };
        area.replaceChildren();
        if (detail.code === 'SET_MEMBER_ELSEWHERE' && detail.set) {
            area.append(t('此遊戲已在其他套組 ', 'This game already belongs to '));
            const link = document.createElement('a');
            link.href = pageUrl(detail.set.id).href;
            link.textContent = detail.set.name;
            area.insertAdjacentElement('beforeend', link);
        } else {
            area.textContent = labels[detail.code] ?? t('無法完成操作，請稍後再試。', 'The operation could not be completed. Try again later.');
        }
        area.hidden = false;
        if (area === notice) area.focus();
    };
    async function run(action: () => Promise<void>) {
        if (busy) return;
        busy = true;
        message.hidden = true;
        save.disabled = true;
        try {
            await action();
        } catch (error) {
            showError(error, dialog!.open ? message : notice);
        } finally {
            busy = false;
            save.disabled = active?.dataset.setAction === 'member_add' && !pending.length;
        }
    }
    const renderPending = () => {
        pendingList.replaceChildren(...pending.map(game => {
            const item = document.createElement('li');
            const label = document.createElement('span');
            label.textContent = game.name + ' · ' + gameCatalogKey(game.ref);
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.className = 'admin-kit-button';
            remove.dataset.variant = 'danger';
            remove.textContent = t('刪除', 'Remove');
            remove.setAttribute('aria-label', t('刪除 ', 'Remove ') + game.name);
            remove.addEventListener('click', () => {
                if (busy) return;
                pending = pending.filter(entry => entry !== game);
                renderPending();
            });
            item.appendChild(label);
            item.appendChild(remove);
            return item;
        }));
        pendingList.hidden = !pending.length;
        pendingStatus.textContent = pending.length ? t(`待加入 ${pending.length} 個`, `${pending.length} to add`) : '';
        if (active?.dataset.setAction === 'member_add') {
            save.disabled = busy || !pending.length;
            save.textContent = pending.length ? t(`加入 ${pending.length} 個`, `Add ${pending.length}`) : t('儲存', 'Save');
        }
    };
    initializeGamePicker(picker, {
        en, scope: 'production', api, run,
        message: () => {},
        onInput: () => {},
        // Games already in this set or already picked are left out of the results.
        exclude: ref => memberIdentities.has(gameCatalogKey(ref))
            || pending.some(game => gameCatalogKey(game.ref) === gameCatalogKey(ref)),
        onSelect: row => {
            const key = gameCatalogKey(row.ref);
            if (!pending.some(game => gameCatalogKey(game.ref) === key)) pending.push({ ref: row.ref, name: row.name });
            renderPending();
        },
        setConfirmation: () => {}, onOverride: () => {},
    });

    // SET-S4: the alternative dialog builds one fieldset per option from the server-rendered template.
    const optionList = root.querySelector<HTMLElement>('[data-alternative-options]');
    const optionTemplate = root.querySelector<HTMLTemplateElement>('[data-option-template]');
    const OPTION_LIMIT = { min: 2, max: 6 };
    const optionRows = () => Array.from(optionList?.querySelectorAll<HTMLFieldSetElement>('[data-option]') ?? []);
    const renumberOptions = () => {
        const rows = optionRows();
        rows.forEach((row, index) => {
            row.querySelector('[data-option-legend]')!.textContent = t(`方案 ${index + 1}`, `Option ${index + 1}`);
            row.querySelector<HTMLButtonElement>('[data-option-remove]')!.disabled = rows.length <= OPTION_LIMIT.min;
        });
        root.querySelector<HTMLButtonElement>('[data-option-add]')!.disabled = rows.length >= OPTION_LIMIT.max;
    };
    const addOption = (option?: { label: string; memberIds: number[] }) => {
        if (!optionList || !optionTemplate) return;
        const row = optionTemplate.content.firstElementChild!.cloneNode(true) as HTMLFieldSetElement;
        row.querySelector<HTMLInputElement>('[name=optionLabel]')!.value = option?.label ?? '';
        row.querySelectorAll<HTMLInputElement>('[data-option-member]').forEach(box => {
            box.checked = option?.memberIds.includes(Number(box.value)) ?? false;
        });
        row.querySelector('[data-option-remove]')!.addEventListener('click', () => { row.remove(); renumberOptions(); });
        optionList.appendChild(row);
        renumberOptions();
    };
    root.querySelector('[data-option-add]')?.addEventListener('click', () => addOption());
    const alternativeOptions = () => optionRows().map(row => ({
        label: row.querySelector<HTMLInputElement>('[name=optionLabel]')!.value,
        memberIds: Array.from(row.querySelectorAll<HTMLInputElement>('[data-option-member]:checked'), box => Number(box.value)),
    }));
    // Same rules as the server (INVALID_ALTERNATIVE), checked before sending.
    const alternativeValid = () => {
        const options = alternativeOptions();
        const labels = options.map(option => option.label.trim());
        return options.length >= OPTION_LIMIT.min && options.every(option => option.memberIds.length > 0)
            && new Set(labels).size === labels.length;
    };

    function command(button: HTMLButtonElement): Command {
        const action = button.dataset.setAction!;
        const id = Number(button.dataset.id ?? root.dataset.id);
        const revision = action === 'create' ? 0 : Number(button.dataset.revision ?? root.dataset.revision);
        const fields = new FormData(form);
        const body: Record<string, unknown> = { action, revision };
        if (action === 'create' || action === 'update') {
            body.name = fields.get('name');
            body.notes = fields.get('notes');
        }
        if (action === 'create') body.parentSetId = button.dataset.parent ? Number(button.dataset.parent) : null;
        if (action === 'move') body.parentSetId = fields.get('parentSetId') === 'root' ? null : Number(fields.get('parentSetId'));
        if (action === 'reorder') body.direction = fields.get('direction');
        if (button.dataset.member) body.memberId = Number(button.dataset.member);
        if (action === 'member_reorder') body.direction = button.dataset.direction;
        if (action === 'member_role') body.role = button.dataset.role;
        if (action === 'alternative_save' || action === 'alternative_delete') {
            body.alternativeId = button.dataset.alternative ? Number(button.dataset.alternative) : null;
        }
        if (action === 'alternative_save') {
            body.name = fields.get('alternativeName');
            body.options = alternativeOptions();
        }
        if (action === 'member_move') {
            const option = (root.querySelector('[name=targetId]') as HTMLSelectElement | null)!.selectedOptions[0];
            body.targetId = Number(option.value);
            body.targetRevision = Number(option.dataset.revision);
        }
        if (action === 'member_add' && pending.length) {
            const game = pending[0].ref;
            if (game.source === 'bgg') body.bggId = game.bggId;
            else body.notbggSeq = Number(game.notBggId.slice('NotBGG:'.length));
        }
        return {
            body, url: '/api/admin/collection-sets' + (action === 'create' ? '' : '/' + id)
                + (action.startsWith('member_') ? '/members' : ''),
            method: action === 'create' || action === 'member_add' ? 'POST' : 'PATCH',
        };
    }
    async function send(request: Command) {
        const signature = JSON.stringify([request.url, request.body]);
        const key = retries.get(signature) ?? crypto.randomUUID();
        retries.set(signature, key);
        return await api(request.url, request.method, request.body, key) as { id: number; revision: number };
    }
    // Each add bumps the set revision, so the games go one at a time with the revision the last add returned.
    // A failure stops the run: the games already added leave the list and the rest stay for another try.
    async function submitMembers(button: HTMLButtonElement) {
        while (pending.length) {
            const result = await send(command(button));
            root.dataset.revision = String(result.revision);
            addedAny = true;
            pending.shift();
            renderPending();
        }
        location.assign(pageUrl(Number(root.dataset.id)).href);
    }
    async function submit(button: HTMLButtonElement) {
        if (button.dataset.setAction === 'member_add') return submitMembers(button);
        const request = command(button);
        const signature = JSON.stringify([request.url, request.body]);
        const key = retries.get(signature) ?? crypto.randomUUID();
        retries.set(signature, key);
        const result = await api(request.url, request.method, request.body, key) as { id: number };
        const action = request.body.action;
        const selected = action === 'create' || action === 'restore' ? result.id : Number(root.dataset.id);
        location.assign(pageUrl(selected).href);
    }
    const fieldsByAction: Record<string, string> = {
        create: 'name', update: 'name', move: 'parent', reorder: 'direction', member_move: 'target',
        alternative_save: 'alternative',
    };
    findAll<HTMLButtonElement>('[data-set-action]').forEach(button => {
        button.addEventListener('click', () => {
            if (busy) return;
            active = button;
            const action = button.dataset.setAction!;
            const menu = button.closest<HTMLDetailsElement>('.set-menu');
            if (menu) menu.open = false;
            if (action === 'restore' || action === 'member_reorder' || action === 'member_role') {
                void run(() => submit(button));
                return;
            }
            form.reset();
            findAll<HTMLFieldSetElement>('[data-fields]').forEach(fieldset => {
                fieldset.hidden = fieldset.disabled = fieldset.dataset.fields !== fieldsByAction[action];
            });
            if (action === 'create') {
                find<HTMLInputElement>('[name=name]').value = '';
                find<HTMLTextAreaElement>('[name=notes]').value = '';
            }
            if (action === 'alternative_save') {
                const current = button.dataset.alternativeJson
                    ? JSON.parse(button.dataset.alternativeJson) as { name: string; options: { label: string; memberIds: number[] }[] }
                    : { name: '', options: [{ label: '', memberIds: [] }, { label: '', memberIds: [] }] };
                find<HTMLInputElement>('[name=alternativeName]').value = current.name;
                optionList?.replaceChildren();
                current.options.forEach(addOption);
            }
            picker.hidden = action !== 'member_add';
            pending = [];
            addedAny = false;
            renderPending();
            find<HTMLInputElement>('[data-picker-form] [name=q]').value = '';
            find('[data-game-results]').replaceChildren();
            find('[data-game-search-empty]').hidden = true;
            message.hidden = true;
            notice.hidden = true;
            confirm.hidden = action !== 'archive' && action !== 'member_remove' && action !== 'alternative_delete';
            confirm.textContent = action === 'archive'
                ? t('要封存這個套組嗎？直屬成員會隨套組封存。', 'Archive this set and its direct members?')
                : action === 'alternative_delete'
                ? t('要刪除這個替代組嗎？成員會留在套組裡，改依各自的必要或選購計算。',
                    'Delete this alternative? Its members stay in the set and count by their own required or optional role.')
                : t('要從此套組移除這個成員嗎？只會移除套組關係，不會刪除收藏、副本或採購紀錄。',
                    'Remove this member from the set? Only the set link is removed; the collection, its copies and purchases stay.');
            save.textContent = confirm.hidden ? t('儲存', 'Save') : t('確認', 'Confirm');
            save.disabled = action === 'member_add';
            find('[data-set-dialog-title]').textContent = action === 'alternative_save'
                ? (button.dataset.alternative ? t('編輯替代組', 'Edit alternative') : t('新增替代組', 'Add alternative'))
                : button.textContent?.trim() ?? '';
            dialog.showModal();
        });
    });
    form.addEventListener('submit', event => {
        event.preventDefault();
        if (save.disabled) return;
        if (active?.dataset.setAction === 'alternative_save' && !alternativeValid()) {
            showError(new SetRequestError({ code: 'INVALID_ALTERNATIVE' }), message);
            return;
        }
        void run(() => submit(active));
    });
    find('[data-set-cancel]').addEventListener('click', () => { if (!busy) dialog.close(); });
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
    // Some games may have been added before a failure: show them once the dialog closes.
    dialog.addEventListener('close', () => { if (addedAny) location.assign(pageUrl(Number(root.dataset.id)).href); });
}
