// 清理佇列中的 R2 孤兒照片，預設只預覽。正式使用前由使用者執行 wrangler login。
// 正式 --apply 每次需使用者授權。R2 刪除可重試，成功後才移除 D1 佇列列。
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

type Row = Record<string, unknown>;
type Executors = {
    queryD1(sql: string): Promise<Row[]>;
    deleteR2(key: string): Promise<void>;
};
type RunWrangler = (file: string, args: string[], options: {
    encoding: 'utf8';
    stdio: ['ignore', 'pipe', 'pipe'];
    timeout: number;
}) => string;

const uuidGroups = [8, 4, 4, 4, 12];
const uuidPattern = new RegExp('^' + uuidGroups.map(size => `[0-9a-f]{${size}}`).join('-') + '$', 'i');
const uuidGlob = uuidGroups.map(size => '[0-9a-fA-F]'.repeat(size)).join('-');

// 只輸出錯誤類別與外部命令結束碼，不輸出 wrangler 原始訊息（可能含帳號或路徑）。
function errorKind(error: unknown) {
    const status = (error as { status?: unknown } | null)?.status;
    const name = error instanceof Error ? error.name : typeof error;
    return typeof status === 'number' ? `${name} (exit ${status})` : name;
}

function parseArgs(args: readonly string[]) {
    let apply = false;
    let limit = 50;
    let graceHours = 24;
    for (let index = 0; index < args.length; index++) {
        const flag = args[index];
        if (flag === '--apply') {
            apply = true;
            continue;
        }
        if (flag !== '--limit' && flag !== '--grace-hours') return '未知參數';
        const max = flag === '--limit' ? 200 : 720;
        const value = args[++index] ?? '';
        if (value === '' || /[^0-9]/.test(value) || Number(value) < 1 || Number(value) > max) {
            return `${flag} 只接受 1～${max} 的整數`;
        }
        if (flag === '--limit') limit = Number(value);
        else graceHours = Number(value);
    }
    return { apply, limit, graceHours };
}

function listSql(limit: number, graceHours: number) {
    // 篩選先於 LIMIT，避免較舊的異常鍵占滿批次。統計涵蓋整個佇列，各條件可重疊。
    return `WITH classified AS (
        SELECT orphan.object_key, orphan.queued_at,
            (orphan.object_key IN (SELECT object_key FROM v2_component_photos)
                OR orphan.object_key IN (SELECT thumb_key FROM v2_component_photos)) AS referenced,
            datetime(orphan.queued_at) < datetime('now', '-${graceHours} hours') AS aged,
            (length(CAST(orphan.object_key AS BLOB)) = 36
                AND orphan.object_key GLOB '${uuidGlob}') AS valid_key
        FROM v2_component_photo_orphans AS orphan
    ), totals AS (
        SELECT count(*) AS queued, count(CASE WHEN referenced THEN 1 END) AS referenced,
            count(CASE WHEN NOT aged THEN 1 END) AS within_grace,
            count(CASE WHEN NOT valid_key THEN 1 END) AS invalid_format
        FROM classified
    ), candidates AS (
        SELECT object_key, queued_at FROM classified
        WHERE aged AND NOT referenced AND valid_key
        ORDER BY queued_at, object_key LIMIT ${limit}
    )
    SELECT totals.*, candidates.object_key, candidates.queued_at
    FROM totals LEFT JOIN candidates ON 1
    ORDER BY candidates.queued_at, candidates.object_key`;
}

export async function cleanupPhotoOrphans(args: readonly string[], executors: Executors) {
    const options = parseArgs(args);
    if (typeof options === 'string') return { exitCode: 1, error: options };

    let rows: Row[];
    try {
        rows = await executors.queryD1(listSql(options.limit, options.graceHours));
    } catch (error) {
        return { exitCode: 1, error: `D1 查詢失敗：${errorKind(error)}` };
    }
    const totals = rows[0];
    const candidates: { key: string; queuedAt: string }[] = [];
    for (const { object_key: key, queued_at: queuedAt } of rows) {
        if (rows.length === 1 && key === null && queuedAt === null) continue;
        if (typeof key !== 'string' || key.length !== 36 || !uuidPattern.test(key) || typeof queuedAt !== 'string') {
            return { exitCode: 1, error: 'D1 候選資料格式異常' };
        }
        candidates.push({ key, queuedAt });
    }
    if (!totals || candidates.length > options.limit) return { exitCode: 1, error: 'D1 查詢結果異常' };

    const summary = {
        mode: options.apply ? 'apply' : 'dry-run',
        queued: totals.queued,
        eligible: candidates.length,
        referenced: totals.referenced,
        withinGrace: totals.within_grace,
        invalidFormat: totals.invalid_format,
        oldestQueuedAt: candidates[0]?.queuedAt ?? null,
        newestQueuedAt: candidates.at(-1)?.queuedAt ?? null,
        r2Deleted: 0,
        r2Failed: 0,
        queueRemoved: 0,
    };
    const keys = candidates.map(({ key }) => key);
    const failedKeys: string[] = [];
    const failureKinds: string[] = [];
    if (!options.apply) return { exitCode: 0, summary, keys, failedKeys };

    const deleted: string[] = [];
    for (const key of keys) {
        try {
            await executors.deleteR2(key);
            deleted.push(key);
        } catch (error) {
            failedKeys.push(key);
            failureKinds.push(errorKind(error));
        }
    }
    summary.r2Deleted = deleted.length;
    summary.r2Failed = failedKeys.length;
    if (deleted.length > 0) {
        try {
            // UUID 已驗證。只移除 R2 成功的鍵，並在寫入當下再次檢查兩種參照。
            const removed = await executors.queryD1(`DELETE FROM v2_component_photo_orphans
                WHERE object_key IN (${deleted.map(key => `'${key}'`).join(', ')})
                AND object_key NOT IN (SELECT object_key FROM v2_component_photos)
                AND object_key NOT IN (SELECT thumb_key FROM v2_component_photos)
                RETURNING 1 AS removed`);
            summary.queueRemoved = removed.length;
        } catch (error) {
            return { exitCode: 1, summary, keys, failedKeys, failureKinds,
                error: `D1 刪除失敗（${errorKind(error)}）。R2 已刪、佇列未移除，可安全重跑` };
        }
    }
    return { exitCode: failedKeys.length > 0 ? 1 : 0, summary, keys, failedKeys, failureKinds };
}

export function createWranglerExecutors(run: RunWrangler = execFileSync): Executors {
    function wrangler(args: string[]) {
        return run(process.execPath, ['node_modules/wrangler/bin/wrangler.js', ...args], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
            timeout: 60_000,
        });
    }
    return {
        async queryD1(sql) {
            const response = JSON.parse(wrangler([
                'd1', 'execute', 'boardgame-collection-db', '--remote', '--json', '--command', sql,
            ]));
            if (!Array.isArray(response) || response.length !== 1 ||
                response[0]?.success !== true || !Array.isArray(response[0].results)) {
                throw new Error('D1 response unavailable');
            }
            return response[0].results;
        },
        async deleteR2(key) {
            wrangler(['r2', 'object', 'delete', `boardgame-component-photos/${key}`, '--remote']);
        },
    };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const { exitCode, ...output } = await cleanupPhotoOrphans(process.argv.slice(2), createWranglerExecutors());
    process.stdout.write(JSON.stringify(output, null, 2) + '\n');
    process.exitCode = exitCode;
}
