# #42 R2 孤兒照片清理

> 建立：2026-12-06（Asia/Taipei），Claude。狀態：**設計已採納**（2026-12-06，Q373～Q376 全部照建議，DECISION_LOG PHOTO-Q373～Q376）。來源：[CURRENT_TASK.md](../CURRENT_TASK.md) #42；[0027_component_photos.sql](../migrations/0027_component_photos.sql) 第 18 行 TODO。

## 1. 現況核對（2026-12-06，Claude 唯讀，未讀正式資料）

| 項目 | 現況 |
| --- | --- |
| 佇列表 | `v2_component_photo_orphans(object_key TEXT PRIMARY KEY, queued_at TEXT DEFAULT CURRENT_TIMESTAMP)`，只有鍵值與排入時間 |
| 自動排入（觸發器） | 刪除照片列時排入舊的原圖與縮圖鍵；更新照片列且鍵值改變時排入舊鍵（[0027:23-33](../migrations/0027_component_photos.sql:23)） |
| 程式排入 | [component-photo-api.ts](../src/lib/component-photo-api.ts:77) `queueOrphan()`：R2 上傳逾時（上傳可能晚到）或補償刪除失敗時排入 |
| 鍵值格式 | 原圖與縮圖鍵都是 `crypto.randomUUID()`，每次上傳都是新鍵，**不會重複使用** |
| R2 | binding `COMPONENT_PHOTOS`，bucket `boardgame-component-photos`（[wrangler.json](../wrangler.json:30)） |
| 清理工具 | 不存在；沒有任何程式刪除佇列列或處理佇列鍵 |
| 正式佇列筆數 | **0 筆**（2026-12-06 讀取，見第 5 節） |
| 本機工具 | wrangler 4.149.0：`wrangler r2 object delete <bucket>/<key> --remote`、`wrangler d1 execute <db> --remote --json --command` 都可用 |

## 2. 風險與守衛

1. **誤刪使用中的照片**：理論上鍵值不會重用，但寫入逾時的照片「結果未知」時，鍵值可能同時在佇列和照片表裡。→ 刪除前必須確認鍵值**不在** `v2_component_photos.object_key／thumb_key`；有的話不刪，列為異常。
2. **晚到的上傳**：上傳逾時後物件可能稍後才出現在 R2。太早刪除，物件會在刪除後才寫入，又變成無人追蹤的孤兒。→ 只處理排入超過**寬限期**的鍵。
3. **部分失敗**：R2 刪除成功但 D1 佇列列沒刪掉。→ R2 刪除對不存在的物件也成功（冪等），下次重跑即可；佇列列只在 R2 刪除成功後才移除，且移除條件再檢查一次「仍未被照片表參照」。
4. **命令注入**：鍵值會傳給外部命令。→ 只接受 UUID 格式；以參數陣列呼叫（不經 shell 字串）。

## 3. 設計（候選）

### 3.1 形式（Q373 待決）

| 選項 | 說明 | 評估 |
| --- | --- | --- |
| **A 本機維運腳本（建議）** | `scripts/cleanup-photo-orphans.ts`，以使用者本機的 wrangler 登入執行；預設只列出（dry-run），加 `--apply` 才刪除 | 不新增網站路由與授權面，不改 `wrangler.json`；每次正式刪除都由使用者授權、Claude 執行並記錄 |
| B Admin 頁按鈕 | 新 API 與頁面 | 新 UI 需逐頁確認；增加可寫入 R2 的 API 面 |
| C Cron 排程 | Worker `scheduled` 自動清理 | 要改 `wrangler.json`（高敏感）；無人監督的自動刪除，與「正式刪除需授權」不合 |

### 3.2 腳本流程（以選項 A 為前提）

1. **列出**：一句唯讀 SELECT 取出符合條件的佇列鍵（排入超過寬限期、UUID 格式、未被照片表參照），依 `queued_at` 由舊到新，最多 N 筆；另計「被參照」與「格式不符」的異常筆數。
2. **dry-run（預設）**：只輸出摘要（可刪筆數、異常筆數、最舊／最新排入時間）與鍵值清單，不做任何寫入。
3. **`--apply`**：逐一執行 `wrangler r2 object delete boardgame-component-photos/<key> --remote`；成功的鍵收集起來，最後一句 D1 刪除：
   `DELETE FROM v2_component_photo_orphans WHERE object_key IN (…) AND object_key NOT IN (SELECT object_key FROM v2_component_photos) AND object_key NOT IN (SELECT thumb_key FROM v2_component_photos)`。
   R2 刪除失敗的鍵留在佇列，下次重跑。
4. 參數：`--limit`（預設 50，上限 200）、`--grace-hours`（預設依 Q374）。不提供「略過守衛」的參數。
5. 可測性：外部命令透過注入的執行器呼叫，測試用假執行器與本機 SQLite，不連網。

### 3.3 不做

- 不掃描整個 R2 bucket 找「沒進佇列的孤兒」（Q375）。
- 不新增 Migration、不改網站程式或 UI、不改 `wrangler.json`。

## 4. 待決問題

| 編號 | 問題 | 建議 |
| --- | --- | --- |
| Q373 | 清理工具的形式 | **A 本機維運腳本** |
| Q374 | 寬限期 | **24 小時**（遠大於 R2 上傳逾時，足以讓晚到的上傳落地或被延遲補償處理） |
| Q375 | 要不要另做「整個 bucket 與照片表比對」的稽核 | **先不做**：要列出整個 bucket，讀取量隨照片數成長；佇列清完後若懷疑有漏網，再另案評估 |
| Q376 | 實作前是否先讀一次正式佇列（1 句唯讀 `SELECT count(*)、min/max(queued_at)`）以了解規模 | **讀**：單句、讀取量等於佇列筆數；需你授權 |

## 5. 正式佇列規模（2026-12-06，Q376 授權，1 句唯讀）

- `SELECT count(*), min/max(queued_at), 超過 24 小時筆數 FROM v2_component_photo_orphans`（`wrangler d1 execute --remote`，`rows_read` 1、`rows_written` 0）。
- 結果：**0 筆**，佇列目前是空的；也就是正式環境至今沒有照片被替換或刪除後遺留的 R2 檔案需要處理。

## 6. 工作命令 `PHOTO-20261206-01`（已授權本機實作，2026-12-06）

### 6.1 目標

依第 3.2 節（PHOTO-Q373～Q376 已採納）新增可重試的 R2 孤兒照片清理腳本。**只新增腳本與測試；不改網站程式、Schema、UI、`wrangler.json`、`package.json`。**

### 6.2 規格

1. 新增 `scripts/cleanup-photo-orphans.ts`，以 `node --import tsx scripts/cleanup-photo-orphans.ts [--apply] [--limit N] [--grace-hours H]` 執行。
2. 核心邏輯放在可匯入的純函式（同檔匯出或 `scripts/lib/photo-orphan-cleanup.ts`），外部命令透過**注入的執行器**呼叫：
   - `queryD1(sql: string): Promise<rows>`、`deleteR2(key: string): Promise<void>`。
   - 正式執行器沿用 [audit-component-classification-readonly.ts](../scripts/audit-component-classification-readonly.ts:21) 的寫法：`execFileSync(process.execPath, ['node_modules/wrangler/bin/wrangler.js', ...])`，參數陣列、不經 shell。D1 用 `d1 execute boardgame-collection-db --remote --json --command <sql>`；R2 用 `r2 object delete boardgame-component-photos/<key> --remote`。
3. **參數驗證**：`--limit` 預設 50，只接受 1～200 的整數；`--grace-hours` 預設 24，只接受 1～720 的整數；未知參數直接報錯結束。沒有略過守衛的參數。
4. **列出（唯讀 SELECT，一句）**：取排入超過寬限期、未被 `v2_component_photos.object_key／thumb_key` 參照的佇列鍵，依 `queued_at`、`object_key` 由舊到新，最多 `limit` 筆。同一句或另一句唯讀查詢回報：佇列總數、被參照筆數、未滿寬限期筆數。寬限期在 SQL 中用 `datetime('now', '-<H> hours')`，H 已驗證為整數後才組進字串。
5. **鍵值格式**：只處理符合 UUID（`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`，不分大小寫）的鍵；不符合的計為「格式異常」，不刪除、不移出佇列。
6. **dry-run（預設）**：只輸出摘要與待刪鍵清單，不呼叫 `deleteR2`，不做任何 D1 寫入。
7. **`--apply`**：依序對每個鍵呼叫 `deleteR2`；任一個失敗只記錄並繼續下一個。結束後若有成功的鍵，送出**一句** D1 刪除：
   `DELETE FROM v2_component_photo_orphans WHERE object_key IN (<成功鍵>) AND object_key NOT IN (SELECT object_key FROM v2_component_photos) AND object_key NOT IN (SELECT thumb_key FROM v2_component_photos)`。
   鍵值以 SQL 字串常值帶入前已通過 UUID 驗證（UUID 不含引號）。D1 刪除失敗時以非 0 結束碼結束並說明「R2 已刪、佇列未移除，可安全重跑」。
8. **輸出**：摘要列出模式（dry-run／apply）、佇列總數、可處理、被參照、未滿寬限、格式異常、R2 刪除成功／失敗、佇列移除筆數。不輸出 Token、帳號或 wrangler 原始錯誤全文（錯誤只輸出類別名稱或結束碼）。有任何失敗時結束碼非 0。
9. 檔頭註解說明：用途、需先 `wrangler login`、正式 `--apply` 每次需使用者授權、可安全重跑的理由。

### 6.3 允許修改

- 新增 `scripts/cleanup-photo-orphans.ts`（及選用的 `scripts/lib/photo-orphan-cleanup.ts`）
- 新增 `tests/photo-orphan-cleanup.test.ts`
- 本文件第 7 節以後（回報）

### 6.4 驗收

測試用本機 SQLite（套用 repo 內 migrations 到 0027 以上）實作假 `queryD1`，用記錄呼叫的假 `deleteR2`；不得連網。

| 編號 | 條件 |
| --- | --- |
| P01 | dry-run：不呼叫 `deleteR2`，佇列列數不變，摘要數字正確 |
| P02 | `--apply`：只刪超過寬限期且未被參照的 UUID 鍵；R2 與佇列都移除 |
| P03 | 未滿寬限期的鍵不刪、留在佇列 |
| P04 | 被 `object_key` 或 `thumb_key` 參照的鍵不刪、留在佇列，計為被參照 |
| P05 | 非 UUID 鍵（含引號、空白、路徑字元）不傳給 `deleteR2`、留在佇列 |
| P06 | 某個鍵 `deleteR2` 失敗：其他鍵照常處理；失敗鍵留在佇列；結束碼非 0 |
| P07 | D1 移除失敗：結束碼非 0；重跑後（`deleteR2` 對已刪鍵仍成功）佇列被清除 |
| P08 | `limit` 生效且依 `queued_at` 由舊到新；`--limit`、`--grace-hours` 非法值與未知參數報錯 |
| P09 | 正式執行器以參數陣列呼叫 `execFileSync`（測試以注入檢查參數，不實際執行 wrangler） |
| P10 | Node 全量測試全數通過；`npm run astro -- check` 0 錯誤 |
| P11 | 沒有修改 6.3 以外的檔案 |

### 6.5 限制

- 不連網、不執行正式 D1 或 R2 命令（Codex 本來就不能連網）。
- 不提交；由 Claude 審查後交使用者決定。
- 實作通過後，Claude 可在授權下對正式環境跑 **dry-run**（1～2 句唯讀 SELECT）；**`--apply` 正式執行需另行授權**（目前佇列 0 筆，暫無需要）。

## 7. Codex 執行回報

2026-12-06（Asia/Taipei）。`PHOTO-20261206-01` 已實作、已驗證（本機）。

- 新增 [scripts/cleanup-photo-orphans.ts](../scripts/cleanup-photo-orphans.ts)，含 CLI、可注入執行器與清理流程。
- 新增 [tests/photo-orphan-cleanup.test.ts](../tests/photo-orphan-cleanup.test.ts)，以記憶體 SQLite 套用 0001～0027，使用模擬 D1 和 R2。
- 修改本文件第 7 節。刪除檔案 0 個。

| 驗收 | 本機結果 |
| --- | --- |
| P01 | 通過。預設 dry-run 只送出一筆 SELECT，摘要、時間範圍與鍵清單相符。 |
| P02 | 通過。只刪除符合條件的 UUID，最後以一筆 DELETE 移除佇列列。 |
| P03 | 通過。未滿寬限期的鍵保留。 |
| P04 | 通過。原圖與縮圖參照皆計入摘要並保留。另驗證最後一筆 DELETE 會保留查詢後才新增參照的鍵。 |
| P05 | 通過。含引號、空白、路徑字元、換行或 NUL 的鍵皆保留。 |
| P06 | 通過。R2 單鍵失敗後繼續，保留失敗鍵並回傳非 0。 |
| P07 | 通過。D1 刪除失敗時回傳非 0 並顯示重跑訊息，重跑移除佇列列。 |
| P08 | 通過。批次上限與同時間依鍵排序生效，非法參數在 I/O 前拒絕。 |
| P09 | 通過。以注入測試核對 Wrangler 參數陣列與輸出擷取。 |
| P10 | 通過。全量 Node 測試排除 `p3-stage1`、並行度 4，共 826 項通過、0 失敗、0 略過。Astro 檢查掃描 461 個檔案，0 錯誤、0 警告、31 個提示。 |
| P11 | 通過。工作樹差異符合 §6.3，既有 `DECISION_LOG.md` 變更已保留。 |

- 專項測試 7 項通過、0 項失敗。CLI 的未知參數檢查回傳結束碼 1。
- Windows 沙盒的 `uv_os_get_passwd ENOMEM` 以 repo 外暫存 preload 處理。驗證期間也以 preload 排除 `.env` 和 `.dev.vars`，停用遙測，並將 Astro 檢查的 Wrangler 日誌導向暫存目錄。
- D1 查詢與 R2 刪除是分開的操作。最後的參照檢查保護佇列列，無法回復 R2 已刪物件。正式執行仍依賴每次上傳使用新 UUID 與寬限期；本次僅以本機測試驗證，正式命令執行 0 次，未提交。

## 8. Claude 審查（2026-12-06，本機）：通過

- 規格符合：預設 dry-run、UUID 與寬限期守衛、參照檢查在列出與刪除時各一次、R2 失敗繼續、D1 失敗可重跑、參數陣列呼叫 wrangler、未知與非法參數在 I/O 前拒絕。空佇列時回傳 0 筆、結束碼 0。
- Claude 直接修正一點（AGENTS 4.3）：原本失敗時不保留任何原因。新增 `errorKind()`，D1 錯誤訊息與 `--apply` 輸出的 `failureKinds` 只帶錯誤類別與外部命令結束碼，不帶 wrangler 原始訊息；P06 測試補 `failureKinds` 斷言。
- 本機重跑：Node 全量 826 項通過、0 失敗；`astro check` 0 錯誤、0 警告、31 提示。
- 正式命令執行 0 次。正式 dry-run（唯讀，預期 0 筆）與 `--apply` 均需另行授權。
