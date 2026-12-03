import { findComponentKind, resolveComponentKind, componentUnits, maxComponentQuantity } from './physical-component-values';

export const batchLimit = 50;
export const batchSpacingMs = 2_500;
export type BatchFields = { name: string; expected: string; type: string; unit: string };
type Defaults = Pick<BatchFields, 'type' | 'unit'>;
type State = 'pending' | 'success' | 'failed' | 'unknown';
export type BatchRow = {
    fields: BatchFields;
    state: State;
    malformed?: boolean;
    request?: { key: string; body: string };
    reason?: string;
    id?: number;
};

export const nameKey = (name: string) => name.trim().toLowerCase();

export function batchRow(fields: BatchFields, malformed = false): BatchRow {
    return { fields, state: 'pending', malformed };
}

export function parseBatchPaste(value: string) {
    return value.split(/\r\n|\r|\n/).filter(line => line.includes('\t') || line.trim()).map(line => {
        const [name, expected = '', type = '', unit = '', ...extra] = line.split('\t').map(cell => cell.trim());
        return batchRow({ name, expected, type: resolveComponentKind(type)?.code ?? type, unit }, !line.includes('\t') || extra.length > 0);
    });
}

// Mirrors the server rule (Q337): cards need the card unit; the card unit is allowed for any type.
function compatible(type: string, unit: string) {
    return type !== 'card' || unit === 'card';
}

function attributes(row: BatchRow, defaults: Defaults) {
    const { name, expected, type, unit } = row.fields;
    return {
        name: name.trim(), expected: expected.trim() === '' ? null : Number(expected),
        type: type || defaults.type, unit: unit || (type && findComponentKind(type)?.default_unit) || defaults.unit,
    };
}

export function validateBatch(rows: BatchRow[], defaults: Defaults, existing: ReadonlySet<string>) {
    const names = new Map<string, number>();
    for (const row of rows) {
        const key = nameKey(row.fields.name);
        names.set(key, (names.get(key) ?? 0) + 1);
    }
    return {
        defaultsInvalid: !compatible(defaults.type, defaults.unit),
        rows: rows.map(row => {
            const { name, expected, type, unit } = attributes(row, defaults);
            const key = nameKey(name);
            const errors: string[] = [];
            if (row.malformed) errors.push('columns');
            if (!name || name.length > 160) errors.push('name');
            if (expected !== null && (!/^\d+$/.test(row.fields.expected.trim())
                || !Number.isSafeInteger(expected) || expected < 1 || expected > maxComponentQuantity)) errors.push('expected');
            const knownType = Boolean(findComponentKind(type));
            const knownUnit = (componentUnits as readonly string[]).includes(unit);
            if (!knownType) errors.push('type');
            if (!knownUnit) errors.push('unit');
            if (knownType && knownUnit && !compatible(type, unit)) errors.push('pair');
            if (key && (names.get(key) ?? 0) > 1) errors.push('duplicate');
            return { errors, warning: existing.has(key) };
        }),
    };
}

export function retryAfterMs(value: string | null, now: number) {
    const header = value?.trim() ?? '';
    if (/^\d+$/.test(header)) {
        const ms = Number(header) * 1000;
        return Number.isSafeInteger(ms) && Number.isSafeInteger(now + ms) ? ms : 60_000;
    }
    if (/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)/i.test(header)) {
        const date = Date.parse(header);
        if (Number.isFinite(date)) return Math.max(0, date - now);
    }
    return 60_000;
}

type BatchTiming = {
    now: () => number;
    sleep: (ms: number, signal: AbortSignal) => Promise<void>;
    timeout: () => AbortSignal;
};

const timing: BatchTiming = {
    now: Date.now,
    sleep: (ms, signal) => new Promise(resolve => {
        const finish = () => {
            clearTimeout(timer);
            signal.removeEventListener('abort', finish);
            resolve();
        };
        const timer = setTimeout(finish, ms);
        signal.addEventListener('abort', finish, { once: true });
        if (signal.aborted) finish();
    }),
    timeout: () => AbortSignal.timeout(20_000),
};

export class ComponentBatch {
    rows: BatchRow[] = [];
    defaults: Defaults = { type: 'card', unit: 'card' };
    current = -1;
    remaining = 0;
    pauseUntil = 0;
    outcome: 'idle' | 'complete' | 'stopped' | 'limited' = 'idle';
    private stopSignal?: AbortController;
    private nextSend = 0;

    constructor(
        private collectionId: number,
        private existing: ReadonlySet<string>,
        private changed: () => void = () => {},
        private send: typeof fetch = (...args) => fetch(...args),
        private clock: BatchTiming = timing,
        private key: () => string = () => crypto.randomUUID(),
    ) {}

    get running() { return this.stopSignal !== undefined; }
    get stopping() { return this.stopSignal?.signal.aborted ?? false; }
    get warnOnLeave() {
        return this.rows.some(row => row.state === 'unknown' || row.state === 'pending');
    }

    add(rows: BatchRow[]) {
        if (this.running || this.rows.length + rows.length > batchLimit) return false;
        this.rows.push(...rows);
        return true;
    }

    private body(row: BatchRow) {
        return JSON.stringify({ action: 'create', collectionId: this.collectionId, ...attributes(row, this.defaults), confirmed: true });
    }

    candidates() {
        return this.rows.filter(row => row.state === 'pending' || row.state === 'unknown'
            || (row.state === 'failed' && row.request?.body !== this.body(row)));
    }

    validation() { return validateBatch(this.rows, this.defaults, this.existing); }
    stop() { this.stopSignal?.abort(); }

    waitMs() {
        return Math.max(0, this.pauseUntil - this.clock.now());
    }

    etaMs(count: number) {
        return count ? Math.max(0, this.nextSend - this.clock.now(), this.waitMs()) + count * batchSpacingMs : 0;
    }

    async run() {
        if (this.running) return false;
        const validation = this.validation();
        const queue = this.candidates();
        if (!queue.length || validation.defaultsInvalid || validation.rows.some(row => row.errors.length)) return false;

        const stop = new AbortController();
        this.stopSignal = stop;
        this.outcome = 'idle';
        this.remaining = queue.length;
        let limits = 0;
        try {
            for (const row of queue) {
                if (stop.signal.aborted) break;
                this.current = this.rows.indexOf(row);
                for (;;) {
                    const wait = Math.max(this.nextSend - this.clock.now(), this.waitMs());
                    this.changed();
                    if (stop.signal.aborted) break;
                    if (wait > 0) {
                        await this.clock.sleep(Math.min(wait, 1000), stop.signal);
                        continue;
                    }

                    if (!row.request || row.state === 'failed') {
                        // Freeze effective defaults with the exact body used by the first request.
                        const { type, unit } = attributes(row, this.defaults);
                        Object.assign(row.fields, { type, unit });
                        row.request = { key: this.key(), body: this.body(row) };
                        row.state = 'pending';
                    }
                    this.nextSend = this.clock.now() + batchSpacingMs;
                    const retry = await this.submit(row);
                    if (retry === null) {
                        this.remaining--;
                        limits = 0;
                        break;
                    }
                    // Keep the same request and honor the cooldown even across a manual stop.
                    this.pauseUntil = this.clock.now() + retry;
                    limits += 1;
                    if (limits === 3) {
                        this.outcome = 'limited';
                        return true;
                    }
                }
            }
            this.outcome = stop.signal.aborted ? 'stopped' : 'complete';
            return true;
        } finally {
            this.current = -1;
            this.stopSignal = undefined;
            this.changed();
        }
    }

    private async submit(row: BatchRow): Promise<number | null> {
        const { key, body } = row.request!;
        try {
            const response = await this.send('/api/admin/collection/components', {
                method: 'POST', redirect: 'error', signal: this.clock.timeout(),
                headers: { 'Content-Type': 'application/json', 'X-NotBGG-Request': '1', 'Idempotency-Key': key },
                body,
            });
            if (response.status === 429) return retryAfterMs(response.headers.get('Retry-After'), this.clock.now());
            if (response.status >= 400 && response.status < 500) {
                const payload = await response.json().catch(() => null) as { error?: { code?: unknown } } | null;
                row.state = 'failed';
                const code = payload?.error?.code;
                row.reason = typeof code === 'string' && code ? code : `HTTP ${response.status}`;
                return null;
            }
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const payload = await response.json() as { success?: unknown; data?: { id?: unknown } } | null;
            const id = payload?.data?.id;
            if (payload?.success !== true || typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) {
                throw new Error('Missing component ID');
            }
            row.id = id;
            row.state = 'success';
            row.reason = undefined;
        } catch {
            // The server may already have committed. The next run uses the frozen request.
            row.state = 'unknown';
            row.reason = undefined;
        }
        return null;
    }
}

export function mountComponentBatch(root: HTMLDetailsElement, clock?: BatchTiming) {
    type Choice = 'type' | 'unit';
    const get = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
    const t = (zh: string, en: string) => root.dataset.en === 'true' ? en : zh;
    const single = root.parentElement?.querySelector('[data-physical-action="create"]');
    if (!single) return;

    const choices = (field: Choice) => Array.from(single.querySelectorAll<HTMLOptionElement>(`[name="${field}"] option`));
    const options = { type: choices('type'), unit: choices('unit') };
    const editor = get<HTMLFieldSetElement>('[data-batch-editor]');
    const start = get<HTMLButtonElement>('[data-start]');
    const stop = get<HTMLButtonElement>('[data-stop]');
    const reload = get<HTMLButtonElement>('[data-reload]');
    const add = get<HTMLButtonElement>('[data-add]');
    const paste = get<HTMLTextAreaElement>('[data-paste]');
    const inputStatus = get('[data-input-status]');
    const progress = get('[data-progress]');
    const defaultsError = get('[data-default-error]');
    const tbody = get<HTMLTableSectionElement>('[data-rows]');
    const template = get<HTMLTemplateElement>('[data-row-template]');
    const existing = new Set<string>((JSON.parse(root.dataset.existingNames!) as string[]).map(nameKey));
    const batch = new ComponentBatch(Number(root.dataset.collectionId), existing, refresh, undefined, clock);
    const defaults = {
        type: get('[data-default="type"]') as unknown as HTMLSelectElement,
        unit: get('[data-default="unit"]') as unknown as HTMLSelectElement,
    };
    const status = {
        pending: t('尚未送出', 'Pending'), failed: t('失敗', 'Failed'),
        success: t('成功', 'Succeeded'), unknown: t('結果不明', 'Unknown result'),
    };
    const errors: Record<string, string> = {
        columns: t('請使用 2～4 個 Tab 分隔欄位，或刪除此列後重新貼上。', 'Use 2–4 tab-separated cells, or remove this row and paste it again.'),
        name: t('名稱必填，最多 160 個字元。', 'Enter a name of up to 160 characters.'),
        expected: t('數量須留空或輸入 1～100,000 的整數。', 'Leave quantity blank or enter a whole number from 1 to 100,000.'),
        type: t('無法辨識類型，或名稱符合多種類型。', 'Unrecognized or ambiguous type.'),
        unit: t('無法辨識單位。', 'Unrecognized unit.'),
        pair: t('卡牌類型與「張」單位必須搭配使用。', 'The card type and card unit must be used together.'),
        duplicate: t('同批有重複名稱。', 'This name appears more than once in the batch.'),
    };
    const errorFields: Record<string, string[]> = {
        columns: ['name'], name: ['name'], expected: ['expected'], type: ['type'],
        unit: ['unit'], pair: ['type', 'unit'], duplicate: ['name'],
    };
    const blank = () => batchRow({ name: '', expected: '', type: '', unit: '' });
    let reviewed = false;
    let listening = false;

    function beforeLeave(event: BeforeUnloadEvent) {
        event.preventDefault();
        event.returnValue = true;
    }

    function duration(ms: number) {
        const seconds = Math.ceil(ms / 1000);
        return t(`${seconds} 秒`, `${seconds} s`);
    }

    function refresh() {
        if (batch.warnOnLeave !== listening) {
            listening = batch.warnOnLeave;
            if (listening) window.addEventListener('beforeunload', beforeLeave);
            else window.removeEventListener('beforeunload', beforeLeave);
        }
        const validation = batch.validation();
        const counts = { pending: 0, failed: 0, success: 0, unknown: 0 };
        const defaultMessage = validation.defaultsInvalid ? errors.pair : '';
        if (defaultsError.textContent !== defaultMessage) defaultsError.textContent = defaultMessage;
        for (const select of Object.values(defaults)) select.setAttribute('aria-invalid', String(validation.defaultsInvalid));
        batch.rows.forEach((row, index) => {
            counts[row.state]++;
            const tr = tbody.rows[index];
            const result = validation.rows[index];
            const message = status[row.state] + (row.id ? ` #${row.id}` : '') + (row.reason ? ` · ${row.reason}` : '');
            const rowStatus = tr.querySelector('[data-row-status]')!;
            if (rowStatus.textContent !== message) rowStatus.textContent = message;
            const feedback = tr.querySelector('[data-row-feedback]')!;
            const notes = result.errors.filter(code => reviewed || row.malformed || code === 'type' || code === 'unit')
                .map(code => errors[code]);
            if (row.state === 'failed') notes.push(t('修改此列後可重送。', 'Edit this row to retry.'));
            if (row.state === 'unknown') notes.push(t('再次送出即可查回結果。', 'Submit again to recover the result.'));
            if (result.warning) notes.push(t('與既有組件同名，仍可新增。', 'An existing component has this name. You can still add it.'));
            const note = notes.join(' ');
            if (feedback.textContent !== note) feedback.textContent = note;
            const locked = Boolean(row.request) && row.state !== 'failed';
            for (const field of rowFields(tr)) {
                field.disabled = locked;
                field.setAttribute('aria-invalid', String(result.errors.some(code =>
                    (reviewed || row.malformed || code === 'type' || code === 'unit')
                    && errorFields[code].includes(field.dataset.field!))));
            }
            tr.querySelector<HTMLButtonElement>('[data-remove]')!.disabled = locked;
        });
        editor.disabled = batch.running;
        add.disabled = batch.rows.length >= batchLimit;
        start.disabled = !batch.candidates().length;
        stop.hidden = !batch.running;
        stop.disabled = batch.stopping;
        reload.hidden = batch.outcome === 'idle' && !counts.success;
        const total = batch.rows.length;
        const done = counts.success + counts.failed + counts.unknown;
        const state = {
            idle: '', complete: t('本次執行結束。', 'Batch run finished.'),
            stopped: t('批次已停止。', 'Batch stopped.'),
            limited: t('連續三次受到限流，批次已停止。可再次送出以繼續。', 'Batch stopped after three consecutive rate limits. Submit again to resume.'),
        }[batch.outcome];
        const current = batch.current + 1;
        const wait = batch.waitMs();
        const summary = [
            state,
            t(`已處理 ${done}/${total} 列`, `Processed ${done}/${total} rows`),
            ...Object.entries(counts).map(([key, count]) => `${status[key as State]} ${count}`),
            batch.running ? t(`第 ${current} 列，預估剩餘 ${duration(batch.etaMs(batch.remaining))}`,
                `Row ${current}, estimated time remaining ${duration(batch.etaMs(batch.remaining))}`) : '',
            batch.running && wait > 0 ? t(`限流暫停，${duration(wait)}後自動繼續`,
                `Rate limited. Resuming in ${duration(wait)}`) : '',
            batch.stopping ? t('正在等待已送出的請求結束。', 'Waiting for the submitted request to finish.') : '',
        ].filter(Boolean).join(' · ');
        if (progress.textContent !== summary) progress.textContent = summary;
    }

    function rowFields(tr: HTMLTableRowElement) {
        return Array.from(tr.querySelectorAll('[data-field]')) as unknown as (HTMLInputElement | HTMLSelectElement)[];
    }

    function renderRows() {
        tbody.replaceChildren();
        batch.rows.forEach((row, index) => {
            const tr = template.content.firstElementChild!.cloneNode(true) as HTMLTableRowElement;
            const feedback = tr.querySelector('[data-row-feedback]')!;
            feedback.id = `batch-row-${root.dataset.collectionId}-${index + 1}`;
            for (const field of rowFields(tr)) {
                const name = field.dataset.field as keyof BatchFields;
                const value = row.fields[name];
                if (field instanceof HTMLSelectElement) {
                    const list = options[name as Choice];
                    field.add(new Option(t('使用預設', 'Use default'), ''));
                    for (const option of list) field.add(new Option(option.text, option.value));
                    if (value && !list.some(option => option.value === value)) field.add(new Option(value, value));
                }
                field.value = value;
                field.setAttribute('aria-describedby', feedback.id);
                field.addEventListener('input', () => {
                    row.fields[name] = field.value;
                    refresh();
                });
            }
            tr.querySelector('[data-remove]')!.addEventListener('click', () => {
                batch.rows.splice(index, 1);
                renderRows();
                focusRow(Math.min(index, batch.rows.length - 1));
            });
            tbody.appendChild(tr);
        });
        refresh();
    }

    function focusRow(index: number) {
        (tbody.rows[index]?.querySelector<HTMLInputElement>('[data-field="name"]:enabled') ?? add).focus();
    }

    function append(rows: BatchRow[]) {
        if (!batch.add(rows)) {
            inputStatus.textContent = t('最多 50 列。請刪除部分列或縮短貼上內容。', 'The limit is 50 rows. Remove rows or paste fewer rows.');
            return false;
        }
        inputStatus.textContent = '';
        renderRows();
        focusRow(batch.rows.length - rows.length);
        return true;
    }

    let manualDefaultUnit: string | undefined;
    for (const field of ['type', 'unit'] as const) {
        for (const option of options[field]) defaults[field].add(new Option(option.text, option.value));
        defaults[field].value = batch.defaults[field];
        defaults[field].addEventListener('change', () => {
            batch.defaults[field] = defaults[field].value;
            if (field === 'unit') manualDefaultUnit = defaults.unit.value;
            if (field === 'type') {
                const kind = findComponentKind(defaults.type.value);
                if (kind) defaults.unit.value = batch.defaults.unit = kind.code === 'card'
                    ? 'card' : manualDefaultUnit ?? kind.default_unit;
            }
            refresh();
        });
    }
    add.addEventListener('click', () => append([blank()]));
    get('[data-import]').addEventListener('click', () => {
        const rows = parseBatchPaste(paste.value);
        if (!rows.length) {
            inputStatus.textContent = t('請先貼上試算表內容。', 'Paste spreadsheet rows first.');
            return;
        }
        for (const row of rows) {
            const value = row.fields.unit;
            row.fields.unit = options.unit.find(option =>
                nameKey(option.value) === nameKey(value) || nameKey(option.text) === nameKey(value))?.value ?? value;
        }
        if (append(rows)) {
            reviewed = true;
            paste.value = '';
            refresh();
        }
    });
    start.addEventListener('click', async () => {
        if (batch.running) return;
        reviewed = true;
        refresh();
        const validation = batch.validation();
        if (validation.defaultsInvalid || validation.rows.some(row => row.errors.length)) {
            inputStatus.textContent = t('請修正預設值及有錯誤的列再送出。', 'Correct the defaults and invalid rows before submitting.');
            get<HTMLElement>('[aria-invalid="true"]:enabled')?.focus();
            return;
        }
        inputStatus.textContent = '';
        const count = batch.candidates().length;
        const estimate = duration(batch.etaMs(count));
        if (!count || !window.confirm(t(
            `確認這 ${count} 列組件皆屬於本收藏？預估需 ${estimate}，回應時間與限流可能延長作業。`,
            `Confirm that these ${count} components belong to this collection? Estimated time: ${estimate}. Responses and rate limits may extend the run.`,
        ))) return;
        const run = batch.run();
        stop.focus();
        await run;
        renderRows();
        (start.disabled ? reload : start).focus();
    });
    stop.addEventListener('click', () => {
        batch.stop();
        refresh();
    });
    reload.addEventListener('click', () => window.location.reload());
    renderRows();
}
