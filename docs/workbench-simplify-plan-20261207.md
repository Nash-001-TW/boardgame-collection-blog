# #50 WF4-A 工作台降低讀取量｜規劃（2026-12-07，決策已採納）

狀態：Q383～Q386 **已採納**（2026-12-07 全採 A，DECISION_LOG WF4-Q383～Q386）。這次只讀了程式碼，沒有讀正式 D1，也沒有修改程式。來源：CURRENT_TASK #50、[第四批規劃 §10.7～§10.11](workflow-batch4-plan-20261204.md)、DECISION_LOG WF4-Q370-REV。

## 1. 目標

1. **降低後台首頁每次載入的 `rows_read`**。目前本機合成資料（收藏 300 筆）一次載入是 29,271 列，上限是 30,000 列，只剩 729 列的空間。D1 免費方案每天 500 萬列，以 29,271 列計算，大約載入 170 次就會用完一天的額度。2026-11-27 曾因為額度用完，讓公開站回 503。
2. **處理「缺副本」把清單淹沒的問題**。正式環境 266 筆收藏中有 256 筆列為缺副本（2026-12-06 驗收），其他種類的待辦被擠到後面。

非目標：改變 `evaluateCollectionProgress()` 的判定規則（收藏詳細頁也用它）、公開網站、WF4-B 導覽。

## 2. 現況核對（2026-12-07，只讀程式碼）

### 2.1 讀取量分布（本機合成資料，收藏 300 筆，§10.9）

| 來源 | `rows_read` | 說明 |
| --- | ---: | --- |
| 首頁摘要 `readAdminDashboardSummary()` | 14,215 | 收藏統計、卡套不足、組件數、資料來源、BGG 同步、採購 6 句。各句的細項沒有量過 |
| 工作台第 5 句（已清點） | 9,479 | 掃過所有在藏副本的清點紀錄 |
| 工作台第 4 句（組件定義） | 3,000 | 整張表 |
| 工作台其他 8 句 | 2,577 | |
| **合計** | **29,271** | |

### 2.2 合成資料和正式環境不一樣

- 合成資料假設 300 筆收藏有 400 份副本、6,000 筆清點紀錄。正式環境 266 筆收藏中，**只有約 10 筆有副本**。
- 最貴的第 5 句只掃「在藏副本」的清點紀錄，所以正式環境實際的讀取量**可能遠低於 29,271 列**。但沒有實際量過，這是推測（Unknown）。
- 正式環境首頁一次實際讀多少，只有在正式 D1 量一次才知道（見 Q383）。

### 2.3 缺副本的性質

- 沒有副本的收藏，後面的封膜、清點、卡套階段都不可能變成 `required`。所以這 256 筆的待辦**只有「缺副本」一種**。
- 收藏清單**沒有**「缺副本」篩選（查過 `src/`）。目前「另有 206 筆，請從收藏清單查看」連過去後，使用者無法在清單上找出這些收藏。
- 這些收藏大多是從 BGG 匯入的舊收藏，本來就沒有建副本紀錄。這是資料問題，不是待辦清單的問題。

## 3. 方向比較

| 方向 | 做法 | 省多少（推測） | 代價與風險 |
| --- | --- | --- | --- |
| **A 查詢調整** | 第 5 句只算「需要清點」的收藏（已收藏、清點模式需要清點）的副本；摘要的組件數改成跟工作台共用一次讀取，或改讀較小的範圍 | 合成資料約 10～30%；正式環境效果不明 | 不改畫面，但要重跑 W01～W12 的等價測試；省得不多 |
| **B 工作台延後讀取** | 首頁只讀摘要。工作台改成看到或點開時，才呼叫新的唯讀 API 讀取 | 沒打開工作台的載入約省一半 | 要新增 Admin API（介面契約）、多一次請求、改 UI（需確認版面）、失敗關閉要重新設計 |
| **C 缺副本改成一列摘要** | 「收藏與副本」組不再逐筆列出缺副本，改成一列「N 個收藏沒有副本 →」，連到收藏清單新增的「缺副本」篩選；其他階段照舊逐筆列出 | 讀取量**不變**（判定仍要讀全部） | 解決淹沒問題；收藏清單要新增篩選（新查詢，要量讀取量）；改 UI |
| **D 快取／快照** | KV 快取工作台結果（例如 10 分鐘），或用 D1 快照表 | 最多 | 會顯示過時資料；KV 要改 binding 用法或要 Migration；§10.8 已規定「不自行改成快取」，需要使用者決定 |
| **E 補建副本（資料修正）** | 替 256 筆已收藏、沒有副本的收藏批次補建一份副本 | 不省讀取量，反而會讓清點／卡套階段開始出現 | 正式環境大量寫入；要另外設計、另外授權。補完後會出現 256 筆「封膜未知」，等於把淹沒換到下一階段 |

## 4. 建議

1. **先量正式環境（Q383）**：用 `wrangler d1 execute --remote` 對正式 D1 執行首頁摘要與工作台的讀取 SQL 各一次（約 17 句唯讀），記錄每句的 `rows_read`。預估總讀取少於 30,000 列，不到每日額度的 1%。
2. 依量到的結果決定：
   - 正式環境一次少於約 10,000 列：讀取量暫時不是問題，只做 **C**（解決淹沒），**A** 列為技術債。
   - 一次超過約 10,000 列：做 **C＋A**；如果還是太高，再評估 **B**。
3. **D、E 暫不做**。E 是資料整理，跟工作台無關，如果需要另外列一項待辦。

## 5. 待使用者決策

| # | 問題 | A | B | 建議 |
| --- | --- | --- | --- | --- |
| Q383 | 是否授權在正式 D1 執行一次唯讀量測 | 授權：首頁摘要＋工作台 SQL 各執行一次（約 17 句），只讀、記錄 `rows_read` | 不授權：只依本機合成資料規劃 | **A**：不量就不知道正式環境是否真的有讀取壓力 |
| Q384 | 缺副本在工作台怎麼顯示 | 改成一列摘要「N 個收藏沒有副本 →」，連到收藏清單新增的「缺副本」篩選；其他階段照舊逐筆列出 | 照舊逐筆列出，排序改成把缺副本放到最後 | **A**：一列就夠，其他待辦不會被淹沒 |
| Q385 | 讀取量的處理範圍 | 依 Q383 的量測結果決定（§4 第 2 點） | 不管量測結果，先做 A 查詢調整 | **A** |
| Q386 | 256 筆沒有副本的舊收藏要不要補建副本 | 另列一項待辦，之後再設計 | 不處理，維持現狀 | **A**：先記下來，不跟本工作綁在一起 |

## 6. 決策後的下一步

1. Q383 授權後，Claude 執行正式唯讀量測，結果寫進本文件 §7。
2. 依 Q384、Q385 起草工作命令（候選），列出允許修改的檔案與驗收。收藏清單的篩選和工作台的新版面，都要先給使用者看截圖確認（AGENTS.md §5 UI）。

## 7. 正式環境唯讀量測（2026-12-07，WF4-Q383）

- 方法：用模擬 D1 擷取首頁實際送出的 SQL（摘要 16 句、工作台 10 句，共 **26 句**；規劃時估約 17 句，是少算了卡套不足的 6 句和採購的 6 句）。確認全部是 `SELECT`／`WITH`，沒有綁定參數後，以 `wrangler d1 execute boardgame-collection-db --remote --json --command` 逐句執行一次，只記錄 `rows_read`、回傳筆數和耗時，不保存資料內容。正式環境沒有寫入。
- 結果：**首頁一次 8,270 列**（摘要 5,827＋工作台 2,443），全部成功。以每日 500 萬列計算，約可載入 600 次。本次量測本身也讀了 8,270 列。

| 句 | 來源 | `rows_read` | 回傳筆數 |
| --- | --- | ---: | ---: |
| 摘要 收藏統計 | `v2_collection_items` | 266 | 1 |
| 摘要 卡套不足 6 句 | 尺寸、需求、副本、庫存、套用、例外 | 116／2,112／295／1／0／1 | 116／796／10／0／0／0 |
| 摘要 組件數 | 定義＋清點紀錄 | 1,347 | 1 |
| 摘要 資料來源 | BGG、NotBGG | 450 | 1 |
| 摘要 BGG 同步失敗 | `bgg_games` | 802 | 1 |
| 摘要 採購 6 句 | | 137／28／28／125／117／2 | 1／0／0／0／0／0 |
| 工作台 1 收藏 | | 766 | 266 |
| 工作台 2 副本 | | 10 | 10 |
| 工作台 3 採購 | | 51 | 10 |
| 工作台 4 組件定義 | | 201 | 3 |
| 工作台 5 已清點 | | 58 | 10 |
| 工作台 6 不適用例外 | | 1 | 0 |
| 工作台 7 卡套需求 | | 796 | 796 |
| 工作台 8 卡套套用 | | 2 | 0 |
| 工作台 9 預購 | | 272 | 2 |
| 工作台 10 借出 | | 286 | 0 |
| **合計** | | **8,270** | |

- 觀察：
  - 正式環境只有 10 份副本，所以本機合成資料最貴的「已清點」在正式環境只讀 58 列。
  - 目前最大的單句是摘要的卡套需求（2,112 列），其次是收藏清單（工作台 1，766 列）和工作台的卡套需求（796 列）。卡套需求有 796 筆，摘要和工作台各讀一次，是重複讀取。
  - 讀取量會隨副本與清點紀錄增加。如果 #51 補建 256 份副本，第 2、5、6、8 句會變大，那時要重量。
- 依 WF4-Q385：一次少於約 10,000 列，**本次只做 Q384**（缺副本一列摘要＋收藏清單「缺副本」篩選）。查詢調整（卡套需求重複讀取等）列為技術債，等副本數變多或 #51 處理後再評估。

## 8. 工作命令 `WB50-20261207-01` 缺副本一列摘要＋收藏清單「缺副本」篩選（2026-12-07 起草；2026-12-07 使用者授權本機實作，含 §8.3 第 4 點介面契約）

範圍：依 WF4-Q384、WF4-Q385，只改工作台「收藏與副本」組的缺副本顯示，並在收藏清單新增「缺副本」篩選。**不需要 Migration，沒有任何寫入**；工作台的 10 句 SQL 不變，讀取量不變。執行者：Codex（本機、不連網）；Claude 審查並重跑測試。

### 8.1 核對到的事實（2026-12-07，靜態閱讀）

- 缺副本的判定在 `evaluateCollectionProgress()`（`src/lib/collection-progress.ts` 第 115、145～151 行）：
  - 持有副本是 `inventory_status` 為 `in_collection` 或 `loaned` 的副本。
  - 判為 `copy` `required` 的條件：沒有持有副本、`acquisition_status` 不是 `preordered`，而且不是「`owned` 為 0 且狀態屬於 `owned`、`wishlist`、`not_owned`、`sold`、`gifted_away`」。
  - 沒有持有副本時，封膜、清點、卡套都不會是 `required`，所以缺副本收藏的待辦只有 `copy` 一種。
- 工作台的收錄範圍是 `record_scope='production' AND m.archived_at IS NULL`（`src/lib/admin-workbench.ts` 第 12 行）。
- 收藏清單 `listNumbered()`（`src/lib/collection-v2-management.ts` 第 357 行起）的 `identified` CTE 已經算好 `copies`（`in_collection`、`loaned` 副本數）、`owned`、`acquisition_status`、`archived_at`。新篩選只要在 `filtered` 加條件，不用多讀資料表。
- 清單的參數由 `src/lib/collection-admin-api.ts` 第 44～49 行解析；前端篩選欄位寫在 `src/components/admin/CollectionList.astro` 的 `advanced`，以及 `src/lib/collection-admin-controller.ts` 第 28 行的 `filters`。
- 工作台的列由 `src/pages/admin/index.astro` 第 104～108 行組成，交給 `src/components/admin/WorkbenchCard.astro`。

### 8.2 已批准規格

DECISION_LOG WF4-Q384（缺副本一列摘要＋清單篩選）、WF4-Q385（量測 8,270 列，只做 Q384）。

### 8.3 規格

1. **工作台資料**（`admin-workbench.ts`）：
   - `collections` 拆成兩部分：
     - `missingCopies`：第一個 `required` 階段是 `copy` 的收藏數。
     - `items`／`total`：其餘有 `required` 階段的收藏，排序與 50 筆上限照舊。
   - 判定仍只用 `evaluateCollectionProgress()`，SQL 不改。
2. **工作台顯示**（`index.astro`、必要時 `WorkbenchCard.astro`）：
   - `missingCopies > 0` 時，「收藏與副本」組的**第一列**是摘要列：
     - 標題「N 個收藏沒有副本」／「N collections have no copies」。
     - 標籤「缺副本」。
     - 動作「查看清單 ›」／「View list ›」，整列連到收藏清單：`/admin/collection?lang=<lang>&copies=missing&archive=active&scope=production`。
   - 摘要列不算進「先顯示 5 筆」，也不受 50 筆上限影響。其他收藏照原規則逐筆列出。
   - 徽章顯示逐筆列出的收藏數加上缺副本收藏數，與改動前相同，表示還有多少收藏要處理。
   - 只要有摘要列或逐筆列，就不顯示「沒有待辦」。讀取失敗照舊顯示「無法取得」。
   - 以上是版面候選，**要先給使用者看截圖確認**（AGENTS.md §5 UI）。
3. **收藏清單篩選**：
   - 進階篩選新增「副本」欄位：選項「全部」（空值）與「缺副本」（`missing`）。URL 參數是 `copies`，已套用條件的標籤照既有方式顯示，「清除全部」會一起清掉。
   - API：`collection-admin-api.ts` 把 `copies` 傳給 `listNumbered()`；只接受空值或 `missing`，其他值回 400（沿用 `VALIDATION`）。
   - SQL：`copies='missing'` 時，`filtered` 加上與 §8.1 相同的條件：
     - `copies = 0`
     - `acquisition_status <> 'preordered'`
     - `NOT (owned = 0 AND acquisition_status IN ('owned','wishlist','not_owned','sold','gifted_away'))`
   - 這個條件要在程式註解寫明「與 `evaluateCollectionProgress()` 的 `copy` `required` 相同」。
   - 分組檢視（`view=grouped`）、分頁、排序、分頁標籤的計數照舊。分頁標籤的數字是全部收藏的數，不受篩選影響（與現有其他篩選相同）。
4. **介面契約**：`listNumbered()` 的選項新增選填的 `copies`，API 新增選填的查詢參數 `copies`。回傳格式不變；沒有帶 `copies` 時結果與改動前相同。呼叫端只有 `collection-admin-api.ts` 和測試。
5. **不得改變**：
   - `evaluateCollectionProgress()`、`readCollectionProgress()`、`collectionProgressSql`。
   - 工作台的 10 句 SQL、其他三組。
   - 收藏詳細頁的進度引導。
   - `readAdminDashboardSummary()`、側欄、公開網站、任何寫入。

### 8.4 允許修改

| 檔案 | 範圍 |
| --- | --- |
| `src/lib/admin-workbench.ts` | 第 1 點 |
| `src/pages/admin/index.astro`、`src/components/admin/WorkbenchCard.astro` | 第 2 點 |
| `src/lib/collection-v2-management.ts` | 只有 `listNumbered()` 的 `copies` 驗證與 `filtered` 條件 |
| `src/lib/collection-admin-api.ts` | 只有傳遞 `copies` |
| `src/components/admin/CollectionList.astro`、`src/lib/collection-admin-controller.ts` | 只有新增篩選欄位（`advanced`、`filters`） |
| 測試：`tests/admin-workbench.test.ts`、`tests/admin-workbench-browser.mjs`、`tests/admin-collection-list.test.ts`、`tests/admin-collection-list-browser.mjs`、`tests/helpers/` | 驗收；既有斷言只在受本工作影響時調整，每一處在回報中列出 |
| `docs/WF4A-screenshots/`（檔名前綴 `wb50-`）、本文件 §8.7 | 截圖、回報 |

不得修改：`collection-progress.ts`、`admin-dashboard-summary.ts`、`migrations/`、`wrangler.json`、`astro.config.mjs`、授權、限流、依賴、公開端。發現非改不可時停下來回報。

### 8.5 驗收

| 編號 | 情境 |
| --- | --- |
| B01 | 一致性：用合成資料涵蓋各種狀態（已收藏有副本／沒副本、`owned` 旗標與狀態不一致、預購、售出、贈出、願望、未知、只有已售出副本、只有借出副本、封存、`record_scope='test'`）。工作台的 `missingCopies` 必須等於「`evaluateCollectionProgress()` 第一個 `required` 是 `copy`」的收藏數。收藏清單用 `copies=missing&archive=active&scope=production` 查到的收藏 ID，必須與工作台判為缺副本的 ID **完全相同** |
| B02 | 逐筆清單：缺副本收藏不在 `items`；其他收藏的排序、50 筆上限、`total` 照舊 |
| B03 | 顯示：缺副本 0 筆時沒有摘要列；1 筆以上時摘要列在第一列，連結正確（中英文）；摘要列不佔「先顯示 5 筆」的名額；只有缺副本時不顯示「沒有待辦」；徽章數字等於逐筆數加缺副本數 |
| B04 | 失敗關閉：工作台讀取失敗時照舊顯示「無法取得」，沒有摘要列，也不顯示 0 |
| B05 | 收藏清單篩選：選「缺副本」後網址帶 `copies=missing`，顯示已套用的標籤，「清除全部」會清掉；分組檢視、分頁、排序正常；`copies=abc` 回 400 |
| B06 | 不帶 `copies` 時，`listNumbered()` 的結果與改動前相同（既有 `admin-collection-list.test.ts` 不改斷言而通過） |
| B07 | 讀取量：W09 的 300 筆合成資料下，首頁 `rows_read` 與改動前相同（工作台 SQL 沒改）；收藏清單帶 `copies=missing` 的讀取量與不帶時相近（列出兩者） |
| B08 | 版面：中英文、1280／768／375；鍵盤可以 Tab 到摘要列；44px；無水平溢出 |

基準：Node `--test-concurrency=4` 0 失敗（`p3-stage1` 照舊排除；Miniflare 並行 `ECONNRESET` 的檔案單獨重跑確認並列出）；`npm run astro -- check` 0 錯誤。瀏覽器：`admin-workbench-browser.mjs`、`admin-collection-list-browser.mjs`、`admin-dashboard-browser.mjs`、`collection-progress-browser.mjs`。

截圖放 `docs/WF4A-screenshots/`，檔名前綴 `wb50-`，不覆蓋既有截圖：
- 工作台：中文 1280、375，英文 375；中文 1280「只有缺副本」。
- 收藏清單：套用「缺副本」篩選後的中文 1280、375。

### 8.6 限制

不連網、不碰正式 D1、不提交、不推送、不部署。不用 worktree、`reset`、`checkout --`、`clean`、`stash`。不讀 `.env`、`.dev.vars`、`backups/`、`*.sql` 備份。不跑 `npm run build`。`counting-mode-browser.mjs` 會覆寫 `docs/WF3B-screenshots`，本工作不需要跑。

### 8.7 Codex 執行回報

2026-12-07（Asia/Taipei）｜已實作於本機。以下為合成資料驗證結果。

**修改檔案**

- `src/lib/admin-workbench.ts`：將第一個 required 階段為 copy 的收藏計入 `missingCopies`，逐筆清單維持原排序及上限。工作台 10 句 SQL 未變更。
- `src/pages/admin/index.astro`、`src/components/admin/WorkbenchCard.astro`：呈現摘要列、徽章、連結、空狀態和獨立展開計數。
- `src/lib/collection-v2-management.ts`、`src/lib/collection-admin-api.ts`：新增選填 `copies` 及查詢條件。帶非空 `copies` 時走既有分頁清單，省略 `page` 時取第 1 頁。
- `src/components/admin/CollectionList.astro`、`src/lib/collection-admin-controller.ts`：新增進階篩選、URL 參數及標籤。
- `tests/admin-workbench.test.ts`、`tests/admin-workbench-browser.mjs`、`tests/admin-collection-list.test.ts`、`tests/admin-collection-list-browser.mjs`、`tests/helpers/admin-workbench-preview.ts`：加入驗收與合成資料。
- 本文件只填 §8.7，保留原有未提交變更。新增下列六張截圖，無刪除檔案。

**調整的既有斷言**

1. `admin-workbench.test.ts` W01～W06：第一階段為 copy 時，原先比對逐筆階段與 primary，改為斷言該 ID 不在逐筆清單，並逐筆核對工作台判定、共用進度規則及篩選清單的 ID。原排序期望由 `[9,2,1]` 改為 `[1]`，既有進度連結改取索引 0（原索引 2），目標仍為同一收藏。
2. `admin-workbench.test.ts` W07：原 total 和 50 筆上限斷言保留，合成資料改為同量的缺副本收藏與副本封膜未知收藏，以分別核對摘要計數、逐筆排序及上限。
3. `admin-workbench.test.ts` W09：300 筆首頁讀取上限斷言由 ≤30,000 收緊為等於既有基準 29,271，新增清單兩種讀取量。
4. `admin-workbench-browser.mjs`：混合情境初始可見列由 5 改為 6（摘要加五筆），並增加徽章、雙語連結、Tab、只有摘要、無摘要及失敗檢查。既有 0／5／6／50／51 的展開斷言保留，合成資料改為有副本但封膜未知。
5. `admin-collection-list.test.ts`、`admin-collection-list-browser.mjs` 的既有斷言未修改。新增空值、非法值、分組、排序、分頁、計數、篩選標籤及清除驗收。

**本機驗證**

- B01：在合成資料中，工作台逐筆隔離驗證、共用規則及清單篩選得到完全相同的 ID，為 `[2,9,14,17]`。
- B02～B06：逐筆清單、兩種空狀態、摘要與徽章、中英文連結、失敗關閉、篩選與非法值 400 均通過。收藏清單測試原有 5 項通過，新增 1 項通過。
- B07：沿用 300 筆 W09 合成資料，首頁摘要 14,215 列、工作台 15,056 列，合計 29,271 列，與原基準相同。清單在相同範圍與排序的第 1 頁（20 筆上限，含分頁標籤計數），未帶 `copies` 為 4,603 列，帶 `copies=missing` 為 3,208 列。
- B08：工作台中英文 1280／768／375 無水平溢出，摘要列可 Tab 聚焦，連結高度至少 44px。
- Node 全量（`--test-concurrency=4`，排除 `p3-stage1`）833 項，832 通過、1 失敗、0 跳過。`public-read-budget.test.ts` 在 Miniflare 平行執行時出現 `ECONNRESET`。依 §8.5 單獨重跑為 1 通過、0 失敗。最終受影響測試兩檔另跑，共 11 通過、0 失敗。
- `npm run astro -- check` 最終 0 錯誤、0 警告、31 個提示。初次檢查的新增測試型別錯誤已修正。
- 瀏覽器四支通過，`admin-workbench-browser.mjs` 13、`admin-collection-list-browser.mjs` 16、`admin-dashboard-browser.mjs` 7 項通過，`collection-progress-browser.mjs` 的 WF1-B 斷言通過。首次 Edge 啟動遇到 GPU 子程序失敗，進度腳本首次也缺本機測試模式變數。以腳本既有的 `D1_A3_EDGE_LOCAL_TEST_MODE=1` 重跑，工作台混合情境的徽章預期值隨後由 52 更正為 51。
- 原始 tsx 啟動因 Windows `uv_os_get_passwd ENOMEM`，針對性測試的兩個檔案皆未載入。重跑使用暫存 preload，僅於該錯誤時代入測試帳戶資料。Astro 檢查使用暫存讀取攔截略過環境機密檔，並將工具記錄指向暫存目錄。
- 依工作命令未執行 `p3-stage1`、`npm run build`、`tests/counting-mode-browser.mjs`，沒有正式 D1 操作、提交、推送或部署。版面截圖待使用者確認。

**新增截圖**

- [工作台中文 1280](WF4A-screenshots/wb50-workbench-zh-1280.png)
- [工作台中文 375](WF4A-screenshots/wb50-workbench-zh-375.png)
- [工作台英文 375](WF4A-screenshots/wb50-workbench-en-375.png)
- [工作台中文 1280，只有缺副本](WF4A-screenshots/wb50-workbench-zh-1280-missing-only.png)
- [收藏清單中文 1280](WF4A-screenshots/wb50-collection-zh-1280.png)
- [收藏清單中文 375](WF4A-screenshots/wb50-collection-zh-375.png)

### 8.8 Claude 審查（2026-12-07，本機）：通過，待使用者確認版面

- 程式：工作台在 `evaluateCollectionProgress()` 之後才分出缺副本，SQL 沒改。摘要列不佔前 5 筆名額，徽章等於逐筆數加缺副本數。清單篩選的條件與 §8.1 相同。
- **Claude 修正一處**（`collection-v2-management.ts`）：清單篩選原本寫 `owned = 0`。工作台以 `owned === 1` 判斷，所以 `notes` 的 `owned` 是 2 之類的其他值時，兩邊結果會不同。改為 `owned IS NOT 1`，並在 `tests/admin-workbench.test.ts` 的 B01 加入收藏 18（`{"owned":2}`）。
- 接受 Codex 的一處偏離：API 帶 `copies` 但沒帶 `page` 時，也改走 `listNumbered()`（`page` 預設 1）。原本這種請求會走舊的游標清單，並默默忽略篩選。前端一律帶 `page`；沒帶 `copies` 的請求行為不變。
- Node 全量（排除 `p3-stage1`，`--test-concurrency=4`，95 個檔）：833 通過、0 失敗，這次沒有出現 `ECONNRESET`。`npm run astro -- check`：0 錯誤、0 警告、31 提示。
- 瀏覽器（截圖輸出到暫存目錄）：
  - `admin-workbench-browser.mjs`：13 項通過。
  - `admin-collection-list-browser.mjs`：16 項通過。
  - `admin-dashboard-browser.mjs`：7 項通過。
  - `collection-progress-browser.mjs`：通過。
- 讀取量（B07）：首頁 29,271 列，與改動前相同；收藏清單沒篩選 4,603 列，套用缺副本篩選 3,208 列。
- `docs/WF4A-screenshots/wb50-*` 是 Codex 在 Claude 修正前拍的。這次修正只影響 `owned` 是異常值的收藏，畫面相同。工作台截圖中摘要列的橘色框是鍵盤焦點（測試在截圖前用 Tab 移到該列），不是樣式。

## 9. WB50-R1 版面修正（2026-12-07，決策已採納：Q387～Q393 全採 A，DECISION_LOG WF4-Q387～Q393）

來源：使用者提供的外部審查意見，以及兩份設計原型（`WB50_dashboard.html`、`WB50_collection.html`，放在使用者的下載資料夾，未放進 repo）。外部審查第七點的 Codex 命令依使用者指示不採用；本節由 Claude 依原始碼核對後重寫。**WB50 先不提交**，與 R1 一起確認版面後再提交（AGENTS.md §5 UI）。

### 9.1 技術核對（回覆外部審查第六點）

| 編號 | 核對結果（2026-12-07，靜態閱讀） |
| --- | --- |
| R01 | 屬實。徽章 51 是缺副本 45＋逐筆 6；「顯示全部（6）」只算逐筆。改文案見 Q391 |
| R02 | 缺副本沿用 WF1-B 既有規則（`evaluateCollectionProgress()`，已採納）：預購不算（到貨組處理）；願望、未收藏、售出、贈出在 `owned` 不是 1 時不算；`notes.owned=true` 覆寫的收藏會算。截圖的 45 筆是本機合成資料。正式環境的 256 筆是已收藏、沒有副本的舊收藏，要不要補建副本屬於 #51，不在本工作 |
| R03 | `owned` 來自 `adminOwnedSql`：`notes.owned` 由 BGG 匯入時以布林寫入（`bgg-collection-parser.ts` 的 `toBoolean`），正常只有 0／1。收藏詳細頁頁首（`collection-admin-controller.ts` 第 123 行）、進度引導（`collection-progress.ts` 第 92 行）、工作台都以 `owned === 1` 判斷。所以 `owned IS NOT 1` 是照既有契約對齊，不是新規則；0／1 以外的值只是防禦 |
| R04 | 沒帶 `page` 的呼叫端只有 `collection-picker.ts`（新增採購等處選收藏），它不帶 `copies`，行為與回傳格式不變。只有「帶 `copies`、不帶 `page`」的請求會改走頁碼清單；這種請求原本會默默忽略篩選，目前沒有呼叫端 |
| R05、R06 | 截圖是全頁截圖（超過視窗高度）。側欄是 sticky，「跳至內容」是 `position:fixed` 且平時移出畫面，只在取得焦點時出現；全頁截圖時兩者都畫在捲動後的位置，**推測**是截圖產生的假象。R1 驗收時改用一般視窗高度的截圖，並用 Tab 實測「跳至內容」確認 |
| R07 | 29,271 列是本機合成資料（300 筆）；正式環境實測 8,270 列（§7）。不在 R1 處理，維持技術債 |

### 9.2 與已採納決策的關係

R1 有四項會改到已採納的規格，需要使用者明確批准（依「改已採納規則須先批准」）：

| 項目 | 原決策 | 改成 | 原因 | 影響 |
| --- | --- | --- | --- | --- |
| Q387 待辦位置 | WF4-Q365-REV：待辦放在「收藏與資料概況」整區下方（使用者設計圖） | 四張收藏核心統計之後就是待辦；採購三卡與狀況三卡移到待辦之後 | 每天登入要先看到要處理的事；目前 1280 寬時待辦要捲到約 1,500px 才出現 | 採購與狀況卡往下移，內容不變 |
| Q389 採購卡格式 | WF4A §10.3 第 9 點：「概況各卡內容不變」 | 改成與卡套狀況相同的「名稱靠左、數值靠右」資訊列（WF4A 已採納設計圖本來就是這個樣子，但工作命令限定不改，所以沒做） | 三種卡片格式不一致，手機上特別長 | 只改排版；數字、幣別、說明文字、連結不變 |
| Q390 採購與資料維護 | WF4A §10.3 第 8 點：1280 時兩組並排 | 改成上下排列 | 視窗縮小時兩張卡片太窄 | 右欄變長 |
| Q393 收藏清單手機篩選 | UI-S4-Q44：搜尋與人數常駐，其餘收進「更多篩選」；套用條件時自動展開 | 手機（小於 768px）搜尋與按鈕同一列；人數移進「更多篩選」；即使已有條件也預設收合，按鈕顯示「篩選（N）」 | 目前 375 寬時，套用缺副本後整個畫面都是篩選欄，看不到任何一筆收藏 | 只限手機；桌機不變 |

### 9.3 待使用者決策

| # | 問題 | A | B | 建議 |
| --- | --- | --- | --- | --- |
| Q387 | 待辦的位置 | 移到四張核心統計之後；採購概況、資料管理概況放在待辦之後 | 維持 WF4-Q365-REV（待辦在全部概況之後） | **A** |
| Q388 | 待辦之後的詳細統計要不要收合 | 包在「採購與資料管理概況」可收合區塊，**預設展開**（不用 JavaScript，不會藏資訊） | 不收合 | **A** |
| Q389 | 採購三卡的格式 | 改成與卡套狀況相同的資訊列 | 維持現狀 | **A** |
| Q390 | 右欄「採購」「資料維護」 | 上下排列 | 維持並排 | **A** |
| Q391 | 「收藏與副本」的計數文案 | 徽章維持 51；標題下加一行小字「缺副本 45・其他 6」；展開按鈕改為「顯示全部其他待辦（6）」 | 徽章改成只算逐筆的 6，缺副本數只出現在摘要列 | **A**：徽章仍代表全部要處理的收藏數 |
| Q392 | 手機工作台緊湊化 | 快捷操作與核心統計都是兩欄；統計卡的圖示和標題同一列；統一區塊間距；觸控目標維持 44px；中英文自然換行，不截斷 | 維持現狀 | **A** |
| Q393 | 收藏清單手機篩選區 | 照 §9.2 修改（只限手機） | 維持 UI-S4-Q44 | **A** |

不採用的部分：
- 外部意見把手機版「到貨與借出」壓成一行摘要。原型圖其實仍逐筆列出；逐筆列出才能直接連到處理頁面，所以維持逐筆。
- 原型把收藏清單改成卡片式。目前手機版本來就是卡片，不另外改。

### 9.4 決策後

Claude 起草工作命令 `WB50-R1-20261207-01`（只改版面與文案，不改 SQL、判定、API），交 Codex 本機實作。驗收包括：
- 中英文；寬度 1280、768、430、390、375、320。
- 無待辦、少量待辦、大量待辦；長遊戲名稱、多幣別、尚未記錄。
- 缺副本篩選的帶入與清除；鍵盤焦點。
- 改版前後用同一組資料、同一寬度截圖比較，並列出工作台和收藏清單篩選區的實際高度。
- WB50 和 R1 確認版面後一起提交。

### 9.5 工作命令 `WB50-R1-20261207-01` 工作台與收藏清單版面修正（2026-12-07 起草；2026-12-07 使用者授權本機實作）

範圍：依 WF4-Q387～Q393 只改版面與文案。**不改 SQL、判定、API、讀取次數**，不需要 Migration，沒有寫入。WB50（§8）的程式仍在工作樹、未提交，本工作接著在上面修改。執行者：Codex（本機、不連網）；Claude 審查並重跑。

#### 9.5.1 核對到的事實（2026-12-07，靜態閱讀）

- `src/pages/admin/index.astro`：`<section class="dashboard-overview">` 內依序是四張 `StatCard`（`data-grid="stats"`）、採購三卡（`StatCard` 加自訂 `dl.purchase-values`，名稱與數值上下排列）、狀況三卡（`StatusListCard`）。之後是 `<section class="workbench">`；右欄的 `.workbench-secondary` 在 769px 以上兩欄並排。
- `StatusListCard.astro` 是要對齊的格式：`h3.admin-kit-row`（圖示＋標題同列）＋`dl.admin-kit-list`（名稱靠左、數值靠右、細分隔線），插圖用 `admin-kit-watermark`，`dl` 右側預留 `min(25%, 72px)`。
- 採購第一卡另有「不一致」「待核」兩個 `<details>` 訂單清單，第二卡有「超額分攤」小段。這些都要保留。
- `StatCard` 只有首頁和 `/dev/ui-kit` 使用；`admin-theme.css` 是全後台共用樣式。
- `WorkbenchCard.astro` 的「顯示全部（N）」三組都會用到。
- `CollectionList.astro`：`.admin-r02-search` 一列裡有搜尋框、人數、搜尋按鈕、`<details>` 更多篩選。`collection-admin-controller.ts` 第 62～63 行：任何進階欄位有值，就把 `<details>` 設成展開。
- 手機 375 的 WB50 截圖：套用缺副本後，第一筆收藏在第一個畫面裡看不到。

#### 9.5.2 規格

1. **工作台順序**（Q387、Q388）：
   - 頁首 → 快捷操作 → 「收藏概況」（四張核心統計；標題由「收藏與資料概況」改為「收藏概況」）→ 待辦 → 可收合區塊。
   - 可收合區塊用 `<details open>`，`summary` 為「採購與資料管理概況」／「Purchase and data overview」。裡面依序是「採購概況」（採購三卡）和「資料管理概況」（狀況三卡），各有 `h3` 小標。不需要 JavaScript，預設展開。
   - 只搬位置，各卡的資料、失敗關閉和連結都不變。
2. **採購三卡格式**（Q389）：
   - 改成與 `StatusListCard` 相同的外觀：圖示和標題同一列；名稱靠左、數值靠右；細分隔線；插圖在右下且不遮字。
   - 優先直接改用 `StatusListCard` 的樣式類別（`admin-kit-list`）；不適合直接共用時，只在首頁範圍內寫樣式。
   - 「已記錄採購成本」：未封存收藏、已封存收藏兩列。多幣別時，數值欄逐行列出各幣別。
   - 「未分攤金額」：每個幣別一列（名稱是幣別，數值是金額）；沒有時一列「無正數餘額」。「超額分攤」接在後面，每個幣別一列，附筆數。
   - 「採購訂單狀態」：待處理、已取消兩列。
   - 說明文字（「僅含採購分攤……也不代表估值」）**全文保留**，用較小、較淡的字。「不一致」「待核」的 `<details>` 和「查看採購清單」連結保留。
   - 不能用固定高度撐高卡片。
3. **右欄**（Q390）：「到貨與借出」「採購」「資料維護」上下排列。
4. **收藏與副本的計數**（Q391）：
   - 徽章照舊（缺副本＋逐筆）。
   - 有缺副本摘要列時，標題下加一行小字「缺副本 N・其他 M」／「Missing copies N · Other M」。
   - 這組的展開按鈕改為「顯示全部其他待辦（M）」／「Show all other tasks (M)」。另外兩組的按鈕文字不變。
5. **手機緊湊化**（Q392，寬度小於 768px，只寫在首頁範圍）：
   - 快捷操作兩欄，第五個按鈕跨兩欄。
   - 核心統計兩欄，圖示和標題同一列。
   - 區塊間距統一，消除多餘留白；觸控目標維持至少 44px。
   - 中英文長字自然換行，不截斷、不水平溢出。
   - 不修改 `admin-theme.css` 的共用規則；真的必須改時停下回報。
6. **收藏清單手機篩選區**（Q393，寬度小於 768px；桌機外觀與行為完全不變）：
   - 搜尋框與搜尋按鈕同一列。
   - 人數移進「更多篩選」：同一個 `name="players"` 欄位不能重複出現。可以用 `matchMedia` 在 controller 裡搬移同一個元素，或其他不重複欄位的做法。都不可行時停下回報。
   - 「更多篩選」按鈕顯示已套用的進階條件數：「篩選（N）」／「Filters (N)」，人數也算在內。
   - 已有條件時**不自動展開**（第 62～63 行只在桌機生效）。
   - 已套用條件的標籤、「清除全部」、顯示方式、排序、每頁筆數照舊。
7. **無障礙與截圖檢查**（R05、R06）：
   - 用一般視窗高度（例如 1280×900、375×812）截圖，並用 Tab 確認「跳至內容」只在取得焦點時出現在左上角。
   - 側欄在捲動前後位置正確。
   - 只有確認是實際錯誤時才修改；不得為了截圖好看移除焦點框。
8. **不得改變**：
   - `admin-workbench.ts`、`admin-dashboard-summary.ts`、`collection-v2-management.ts`、`collection-admin-api.ts` 的邏輯與 SQL。
   - 任何計數規則；側欄；其他頁面；公開網站；寫入。

#### 9.5.3 允許修改

| 檔案 | 範圍 |
| --- | --- |
| `src/pages/admin/index.astro` | 第 1～5 點 |
| `src/components/admin/WorkbenchCard.astro` | 第 4 點（小字與按鈕文案的選填參數） |
| `src/components/admin/StatCard.astro`、`StatusListCard.astro` | 只限加入選填參數或樣式類別，讓採購卡能共用格式；不能改變 `/dev/ui-kit` 現有的呈現 |
| `src/components/admin/CollectionList.astro`、`src/lib/collection-admin-controller.ts` | 第 6 點 |
| `src/styles/admin-theme.css` | 只限 `.admin-r02-` 開頭的手機規則（第 6 點） |
| 測試：`tests/admin-workbench-browser.mjs`、`tests/admin-dashboard-browser.mjs`、`tests/admin-collection-list-browser.mjs`、`tests/admin-dashboard.test.ts`、`tests/helpers/` | 驗收；既有斷言只在受版面調整影響時修改，逐項列出 |
| `docs/WF4A-screenshots/`（前綴 `wb50r1-`）、本文件 §9.6 | 截圖、回報 |

不得修改：§9.5.2 第 8 點列的檔案、`collection-progress.ts`、`migrations/`、`wrangler.json`、`astro.config.mjs`、依賴、美術素材（不新增、不替換插圖和 Banner）。

#### 9.5.4 驗收

| 編號 | 情境 |
| --- | --- |
| R1-01 | 順序：收藏概況 → 待辦 → 「採購與資料管理概況」（預設展開，可用鍵盤收合）；1280 與 375 都一樣 |
| R1-02 | 採購三卡：名稱與數值同一列；尚未記錄、單幣別、多幣別、超額、不一致與待核、讀取失敗（顯示「—」）都正確；說明全文還在；插圖不遮字；與狀況三卡的列高和分隔線一致 |
| R1-03 | 右欄三組上下排列；1280 時左右欄各自依內容高度，不互相拉伸 |
| R1-04 | 計數文案：有缺副本時出現「缺副本 N・其他 M」，按鈕為「顯示全部其他待辦（M）」；沒有缺副本時不出現小字，按鈕為原文案；到貨與借出的按鈕不變；中英文都測 |
| R1-05 | 手機寬度 320、375、390、430：沒有水平溢出、觸控目標至少 44px、長遊戲名稱與英文標題換行不截斷；資料情境包含無待辦、少量待辦、大量待辦（51 筆以上） |
| R1-06 | 收藏清單手機：從工作台的缺副本連結進入時，「更多篩選」收合、按鈕顯示「篩選（2）」、標籤顯示、第一筆收藏出現在第一個畫面（375×812）；人數在更多篩選裡且可正常篩選；整個表單只有一個 `players` 欄位；清除全部、排序、分頁、顯示方式正常；桌機 1280 外觀與行為和改動前相同 |
| R1-07 | 無障礙：Tab 順序合理；「跳至內容」只在取得焦點時出現；焦點框保留；側欄位置正確（一般視窗高度截圖） |
| R1-08 | 高度比較：同一組資料、同一寬度，改動前後的「待辦區頂端位置」與「整頁高度」（工作台 1280、375），以及「第一筆收藏的頂端位置」（收藏清單 375），列表比較 |
| R1-09 | 回歸：WB50 的 B01～B08 與 WF4A W01～W12 照舊通過；讀取量和 SQL 句數與改動前相同 |

基準：Node `--test-concurrency=4` 0 失敗（排除 `p3-stage1`；Miniflare 並行 `ECONNRESET` 的檔案單獨重跑並列出），`npm run astro -- check` 0 錯誤。瀏覽器：`admin-workbench-browser.mjs`、`admin-dashboard-browser.mjs`、`admin-collection-list-browser.mjs`、`collection-progress-browser.mjs`、`admin-shell-browser.mjs`。

截圖放 `docs/WF4A-screenshots/`，前綴 `wb50r1-`，不覆蓋既有檔，都用一般視窗高度，另附整頁一張：
- 工作台：中文 1280（一般高度與整頁）、中文 375、英文 375、中文 320。
- 工作台：「沒有待辦」中文 1280。
- 採購卡多幣別中文 1280。
- 收藏清單：缺副本帶入後中文 375，以及展開篩選後中文 375。

**版面要先給使用者看截圖確認，確認前不提交。**

#### 9.5.5 限制

與 §8.6 相同：不連網、不碰正式 D1、不提交、不推送、不部署；不用 worktree、`reset`、`checkout --`、`clean`、`stash`；不讀 `.env`、`.dev.vars`、`backups/`、`*.sql` 備份；不跑 `npm run build` 和 `counting-mode-browser.mjs`。

#### 9.5.6 不在本工作

- 收藏清單手機版的顯示方式、排序、每頁筆數一列（原型把它們收進篩選面板）：沒有決策，維持現狀。R1-08 量測後再看是否需要另議。
- 首頁讀取量（R07）。

### 9.6 Codex 執行回報

2026-12-07（Asia/Taipei）｜WB50-R1-20261207-01 已於本機實作，截圖待使用者確認。

**修改／新增／刪除**

- `src/pages/admin/index.astro`：將待辦移至收藏核心統計之後，右欄三組直排。採購與資料管理概況以預設展開的原生區塊呈現，採購三卡沿用資訊列樣式。首頁手機版使用兩欄快捷操作與統計卡，第五個快捷操作跨欄。
- `src/components/admin/WorkbenchCard.astro`：新增選填的計數小字和展開文案。
- `src/components/admin/CollectionList.astro`、`src/lib/collection-admin-controller.ts`、`src/styles/admin-theme.css`：手機搜尋同列、人數欄位在斷點切換時移動、顯示已套用進階條件數。共用樣式檔只增加 `.admin-r02-` 手機規則。
- `tests/admin-workbench-browser.mjs`、`tests/admin-dashboard-browser.mjs`、`tests/admin-collection-list-browser.mjs`、`tests/admin-dashboard.test.ts`、`tests/helpers/admin-workbench-preview.ts`：加入 R1 瀏覽器驗收、高度量測、截圖與長名稱測試資料。
- 本文件只填 §9.6。新增下列九張截圖，無刪除。

**調整的既有斷言**

1. `admin-workbench-browser.mjs` 的 1280px 右欄座標由「採購、資料維護並排」改為「同一左緣且依序向下」。保留左右欄對齊、右欄間距、逐筆與徽章斷言。
2. `admin-dashboard-browser.mjs` 與 `admin-dashboard.test.ts` 的中英文首頁標題各改為「收藏概況」與「Collection overview」。
3. `admin-dashboard.test.ts` 的狀況卡、資料來源列及採購卡斷言改在新的概況區塊查找。保留收藏核心卡原有斷言，另核對其餘兩張採購卡失敗時的破折號與讀取失敗文字。
4. `admin-collection-list-browser.mjs` 保留既有斷言，新增從工作台點連結進入、首屏、人數欄位唯一性、套用數量與桌機展開行為。

**本機驗證**

- R1-01～R1-05、R1-07：核對區塊順序、原生鍵盤收合、三張採購資訊列、多幣別、空值、超額與訂單連結、兩欄各自高度、雙語待辦計數、320／375／390／430 無水平溢出、長名稱換行、至少 44px 的可見操作目標、Tab 焦點及側欄捲動定位。
- R1-06：從工作台點擊缺副本連結，在 375×812 核對收合狀態、「篩選（2）」、條件標籤及首筆收藏。整個表單只有一個 `players`；手機可套用該欄位，跨回 1280px 後值、欄位位置與自動展開正常。桌機以瀏覽器行為與既有版面斷言核對，未做逐像素比較。
- R1-09：W09 的 300 筆合成資料合計 29,271 列（摘要 14,215、工作台 15,056），工作台 10 句 SQL。收藏清單未帶缺副本參數為 4,603 列，帶參數為 3,208 列，均與 WB50 相同。
- Node 全量 95 檔、833 項，832 通過、1 失敗、0 跳過。唯一失敗為 `public-read-budget.test.ts` 的 Miniflare `ECONNRESET`。依工作命令單獨重跑，1 通過、0 失敗。
- Astro 最終檢查 0 錯誤、0 警告、31 個提示。首次檢查的兩個 DOM 型別錯誤已修正。最終受影響的三個 Node 測試檔共 16 通過、0 失敗。
- 五支瀏覽器腳本通過。工作台 17 項、收藏清單 17 項、管理首頁 7 項、Admin shell 9 項、收藏進度 WF1-B 斷言通過。輸出先寫入暫存目錄，再將指定截圖以新檔名複製到專案。
- 依工作命令未執行 `p3-stage1`、`npm run build`、`tests/counting-mode-browser.mjs`。本機驗證使用隔離合成資料、回環服務及暫存環境檔讀取攔截。未執行正式 D1 操作、提交、推送或部署。

**R1-08 高度**

同一組瀏覽器合成資料，頂端位置以文件頂端為起點。單位為 CSS px，取小數點後兩位。

| 頁面與視窗 | 量測 | WB50 | WB50-R1 | 差值 |
| --- | --- | ---: | ---: | ---: |
| 工作台 1280×900 | 待辦區頂端 | 1,459.83 | 883.83 | −576.00 |
| 工作台 1280×900 | 整頁高度 | 2,050 | 2,211 | +161 |
| 工作台 375×812 | 待辦區頂端 | 2,484.78 | 784.78 | −1,700.00 |
| 工作台 375×812 | 整頁高度 | 3,636 | 3,292 | −344 |
| 收藏清單 375×812 | 第一筆收藏頂端 | 1,081.19 | 744.19 | −337.00 |

桌機整頁高度增加 161px。手機收藏清單的第一筆在首屏內可見，篩選及工具列的其餘位置依 §9.5.6 保留。

**新增截圖**

- [工作台中文 1280](WF4A-screenshots/wb50r1-workbench-zh-1280.png)
- [工作台中文 1280 整頁](WF4A-screenshots/wb50r1-workbench-zh-1280-full.png)
- [工作台中文 375](WF4A-screenshots/wb50r1-workbench-zh-375.png)
- [工作台英文 375](WF4A-screenshots/wb50r1-workbench-en-375.png)
- [工作台中文 320](WF4A-screenshots/wb50r1-workbench-zh-320.png)
- [工作台中文 1280，沒有待辦](WF4A-screenshots/wb50r1-workbench-zh-1280-empty.png)
- [採購多幣別中文 1280](WF4A-screenshots/wb50r1-purchases-zh-1280.png)
- [收藏清單缺副本中文 375](WF4A-screenshots/wb50r1-collection-zh-375.png)
- [收藏清單展開篩選中文 375](WF4A-screenshots/wb50r1-collection-zh-375-filters.png)

### 9.7 Claude 審查（2026-12-07，本機）：通過，待使用者確認版面

- 程式：
  - 首頁只搬區塊位置和改排版。採購三卡改用 `admin-kit-list`；「不一致」「待核」訂單清單、「超額分攤」、說明全文、三個「查看採購清單」連結都保留。
  - 手機規則只寫在首頁範圍；`admin-theme.css` 只增加 `.admin-r02-` 手機規則。
  - 人數欄位用 `matchMedia` 搬移同一個元素，表單裡只有一個 `players`。
  - `admin-workbench.ts`、`collection-v2-management.ts`、`collection-admin-api.ts` 與 WB50 相同，SQL 和判定沒有改。
- 小地方（不擋驗收）：視窗跨過 768px 時，`arrangeFilters()` 會依條件重設桌機「更多篩選」的展開狀態，使用者手動的開關會被覆蓋。只有在調整視窗大小時才會發生。
- Node 全量（排除 `p3-stage1`）：833 通過、0 失敗。`npm run astro -- check`：0 錯誤、0 警告。
- 瀏覽器（截圖輸出到暫存目錄）：
  - 工作台 17 項、收藏清單 17 項、首頁 7 項、Admin shell 9 項，全部通過。
  - 收藏進度引導通過。
- 截圖核對：
  - 1280 整頁：側欄在頂端，沒有出現「跳至內容」，R05、R06 確認是全頁截圖造成的。
  - 375：待辦標題在第一個畫面的底部。
  - 收藏清單 375：套用缺副本後，第一筆收藏出現在第一個畫面內。

## 10. WB50-R2 最後一輪版面修正（2026-12-07，決策已採納：Q399 採 B、其餘採 A，DECISION_LOG WF4-Q394～Q400）

來源：使用者提供的第二輪外部審查意見，以及兩份設計原型（`WB50_R2_dashboard.html`、`WB50_R2_collection.html`，放在使用者的下載資料夾，未放進 repo）。外部審查第七點的 Codex 命令依使用者指示不採用。WB50＋R1 仍未提交。

### 10.1 核對（2026-12-07，靜態閱讀與 R1 截圖）

- **間距**：
  - 現有間距變數是 `--space-1`～`--space-8`（4、8、12、16、20、24、32、40px，`admin-theme.css`）。外部建議的 24／20／12／16px 都有對應的變數，不必另訂規則。
  - R1 的 1280 截圖中，快捷操作、收藏概況、待辦之間的空白約 60～70px，明顯大於 `.dashboard` 的 `gap`（16px）。推測是共用的區塊或標題外距疊加，實作時要找出來源，只在首頁範圍覆寫。
- **卡片等高**：`.admin-kit-grid` 是 grid，預設 `align-items: stretch`，所以同一列的卡片會被最高的那張拉長。
- **頁首**：`PageHeader.astro` 有 3 個頁面使用，手機調整只能寫在首頁範圍。
- **統計卡**：`StatCard` 只有首頁和 `/dev/ui-kit` 使用。目前百分比在數值下方。
- **收藏清單手機版**（R1 截圖）：篩選按鈕下方依序是兩個條件標籤（各佔一列）、「清除全部」加顯示方式、排序加每頁筆數，第一筆在 744px。
- **R1 已知小問題**：視窗跨過 768px 時，會覆蓋使用者手動開關「更多篩選」的狀態（§9.7）。這是程式錯誤，直接修正，不需要決策。

### 10.2 待使用者決策

| # | 問題 | A | B | 建議 |
| --- | --- | --- | --- | --- |
| Q394 | 工作台間距 | 沿用現有變數：主要區塊之間桌機 24px（`--space-6`）、手機 20px（`--space-5`）；區塊標題與內容 12px（`--space-3`）；卡片之間桌機 16px、手機 12px。只寫在首頁範圍 | 維持現狀 | **A** |
| Q395 | 詳細統計的排列 | 合併成一個區塊（「採購與資料管理」，不再分「採購概況」「資料管理概況」兩個小標）。桌機三欄，各欄依內容高度：左欄已記錄採購成本；中欄未分攤金額＋採購訂單狀態；右欄卡套、組件、資料來源。手機單欄，順序同上 | 維持兩個小標和三欄兩列，只取消等高（各卡依內容高度） | **A**：使用者原型的排法，桌機較短。這會修改 WF4-Q388 的兩個小標 |
| Q396 | 手機頁首（小於 768px，只限首頁） | 圖示、標題、重新整理同一列，重新整理只顯示圖示（保留無障礙名稱，44px）；說明文字保留；更新時間改成一行小字；中英文自然換行 | 維持現狀 | **A** |
| Q397 | 收藏概況四張卡 | 四張結構一致：標題一列；數值和百分比同一列（空間不夠時百分比換到下一列）。桌機四欄、手機兩欄；插圖不壓到數字 | 維持現狀 | **A** |
| Q398 | 收藏清單手機工具列（小於 768px；桌機不變） | 搜尋列下方只有兩個按鈕「篩選（N）」「排序與顯示」。顯示方式、排序、每頁筆數收進「排序與顯示」面板，預設收合。條件標籤與「清除全部」排在同一區、可換行。清單上方一行小字顯示目前設定（例如「逐筆收藏・最後更新・每頁 20 筆」）。選項、網址參數、分頁、套用方式都不變 | 維持 R1 現狀 | **A** |
| Q399 | 條件標籤的文字 | 只顯示值（「缺副本 ×」），無障礙名稱保留「移除條件 副本 缺副本」 | 保留「欄位・值」，只把樣式改緊湊（較小的內距、可換行） | **B**：有些值單看會誤解，例如願望清單旗標的「已勾選」、資料範圍的「正式」 |
| Q400 | 這輪的定位 | WB50-R2 是本輪最後一次集中的版面修正。之後只要沒有功能錯誤、資料語意錯誤或明顯的操作障礙，就進入本機提交 | 之後仍可再提版面修正 | **A** |

目標（不是硬性限制）：375×812 從工作台缺副本連結進入收藏清單，第一筆收藏在 600px 以內，但不能因此犧牲功能或可讀性。

### 10.3 決策後

Claude 起草工作命令 `WB50-R2-20261207-01`（只改版面、文案和前端開關狀態；不改 SQL、判定、API、網址參數），交給 Codex 在本機實作。驗收範圍：
- 1280、1440、320、375、390、430；中英文。
- 無待辦、少量待辦、大量待辦；多幣別、不一致、待核、超額。
- 長名稱；篩選帶入、移除、清除；排序、顯示方式、分頁。
- 鍵盤焦點；視窗縮放後手動開關狀態保留。
- 與 R1 用同一組資料比較截圖和高度。

### 10.4 工作命令 `WB50-R2-20261207-01` 最後一輪版面修正（2026-12-07 起草；2026-12-07 使用者授權本機實作）

範圍：依 WF4-Q394～Q400 只改版面、文案和前端開關狀態。**不改 SQL、判定、API、網址參數、讀取量**；不需要 Migration，沒有寫入。WB50＋R1 的程式仍在工作樹、未提交，本工作接著修改。執行者：Codex（本機、不連網）；Claude 審查並重跑。

#### 10.4.1 核對到的事實（2026-12-07，靜態閱讀）

- 間距變數：`--space-3`＝12px、`--space-4`＝16px、`--space-5`＝20px、`--space-6`＝24px（`admin-theme.css`）。
- `.admin-kit-grid` 預設等高（grid 的 `align-items: stretch`）。
- `StatCard.astro`：數值 `p.admin-kit-number`，百分比是後面另一個 `p`（`detail`）。只有首頁和 `/dev/ui-kit` 使用。
- `PageHeader.astro` 有 3 個頁面使用。
- 收藏清單 `CollectionList.astro`：
  - `.admin-r02-toolbar` 一列裡有條件標籤區（`data-r02-chips`，標籤是 `a.admin-kit-chip`，文字「欄位・值・×」）、「清除全部」、顯示方式、排序、每頁筆數。
  - `collection-admin-controller.ts` 第 306 行：下拉選單一改就套用（`applyFilters()`）。
- R1 的 `arrangeFilters()` 在視窗跨過 768px 時，會重設「更多篩選」的 `open`（§9.7）。

#### 10.4.2 規格

1. **工作台間距**（Q394，只寫在首頁範圍）：
   - 找出快捷操作、收藏概況、待辦、詳細統計之間多出的外距來源，在首頁範圍覆寫。
   - 主要區塊之間：桌機 `--space-6`、手機 `--space-5`。
   - 區塊標題與內容：`--space-3`。
   - 卡片之間：桌機 `--space-4`、手機 `--space-3`。
   - 不能影響其他後台頁面。
2. **詳細統計**（Q395）：
   - `<details open>` 的 `summary` 改為「採購與資料管理」／「Purchases and data management」，拿掉「採購概況」「資料管理概況」兩個 `h3`。
   - 桌機（768px 以上）三欄，各欄由上而下堆疊、依內容高度、不互相拉伸：
     - 左欄：已記錄採購成本。
     - 中欄：未分攤金額、採購訂單狀態。
     - 右欄：卡套狀況、組件狀況、遊戲資料來源。
   - 手機單欄，順序同上：成本 → 未分攤 → 訂單 → 卡套 → 組件 → 來源。
   - DOM 順序要等於閱讀順序（不能只用 CSS `order` 讓視覺順序與 Tab 順序不同）。
   - 各卡的內容、連結、「不一致」「待核」展開、多幣別、超額、說明全文、插圖照舊，插圖不遮字。
3. **手機頁首**（Q396，小於 768px，只限首頁）：
   - 圖示、標題、重新整理同一列；重新整理只顯示圖示，無障礙名稱仍是「重新整理」／「Refresh」，觸控區至少 44px。
   - 說明文字保留。更新時間在標題下方一行小字，時間格式不變。
   - 中英文標題自然換行，不縮小字到難讀，不水平溢出。
   - 只能用首頁範圍的樣式（必要時加首頁專用的類別或屬性），不能改變另外兩個使用 `PageHeader` 的頁面。
4. **收藏概況四張卡**（Q397）：
   - 結構一致：標題一列；數值和百分比同一列，以基線對齊；空間不夠時百分比換到下一列。
   - 「收藏總數」沒有百分比，但數值位置要與其他三張對齊。
   - 桌機四欄、手機兩欄；插圖不壓到數值。
   - 優先只用首頁範圍的樣式；需要改 `StatCard.astro` 時，只能加選填參數或類別，`/dev/ui-kit` 的呈現不能變。
5. **收藏清單手機工具列**（Q398、Q399，小於 768px；桌機外觀與行為完全不變）：
   - 搜尋列下方同一列兩個按鈕：「篩選（N）」（沿用 R1）、「排序與顯示」／「Sort & view」。
   - 顯示方式、排序、每頁筆數收進「排序與顯示」面板，預設收合；下拉選單一改就套用（同現行）。
   - 每個欄位在表單裡只能出現一次（不能複製一份給手機）。
   - 條件標籤與「清除全部」在同一區、可換行。標籤文字保留「欄位・值」，只把內距和間距改緊湊，觸控區仍至少 44px。
   - 清單上方一行小字顯示目前設定，例如「逐筆收藏・最後更新・每頁 20 筆」／「Individual records · Last updated · 20 per page」，文字取自目前選項的顯示文字。
   - 網址參數、分頁、排序、套用方式、「清除全部」的行為都不變。
6. **開關狀態**（R1 的小問題）：
   - 初次載入：桌機有進階條件時展開「更多篩選」；手機一律收合（同 R1）。
   - 使用者手動開或關之後，視窗跨過 768px 不再覆蓋他的選擇（在同一次頁面裡記住即可，不需要跨頁保存）。
   - 「排序與顯示」面板同樣適用。
7. **不得改變**：
   - `admin-workbench.ts`、`admin-dashboard-summary.ts`、`collection-v2-management.ts`、`collection-admin-api.ts`、`collection-progress.ts`。
   - 任何計數規則；側欄；其他頁面；公開網站；寫入。

#### 10.4.3 允許修改

| 檔案 | 範圍 |
| --- | --- |
| `src/pages/admin/index.astro` | 第 1～4 點 |
| `src/components/admin/StatCard.astro`、`src/components/admin/PageHeader.astro` | 只限加選填參數或類別（第 3、4 點）；不能改變其他頁面與 `/dev/ui-kit` 的呈現 |
| `src/components/admin/WorkbenchCard.astro` | 只在間距需要時 |
| `src/components/admin/CollectionList.astro`、`src/lib/collection-admin-controller.ts` | 第 5、6 點 |
| `src/styles/admin-theme.css` | 只限 `.admin-r02-` 開頭的規則（第 5 點） |
| 測試：`tests/admin-workbench-browser.mjs`、`tests/admin-dashboard-browser.mjs`、`tests/admin-dashboard.test.ts`、`tests/admin-collection-list-browser.mjs`、`tests/helpers/` | 驗收；既有斷言只在受版面調整影響時修改，逐項列出 |
| `docs/WF4A-screenshots/`（前綴 `wb50r2-`）、本文件 §10.5 | 截圖、回報 |

不得修改：第 7 點列的檔案、`migrations/`、`wrangler.json`、`astro.config.mjs`、依賴、美術素材。發現非改不可時停下回報。

#### 10.4.4 驗收

| 編號 | 情境 |
| --- | --- |
| R2-01 | 間距：1280、1440、375 量出各主要區塊之間的實際距離，符合第 1 點；其他兩個使用 `PageHeader` 的頁面，以及 `/dev/ui-kit`，改動前後截圖相同 |
| R2-02 | 詳細統計：桌機三欄各自依內容高度（加長左欄時，中、右欄的卡片高度不變）；Tab 順序等於閱讀順序；手機單欄順序正確；多幣別、不一致、待核、超額、讀取失敗都正確 |
| R2-03 | 手機頁首：320、375、390、430 中英文都沒有水平溢出；重新整理按鈕有無障礙名稱、至少 44px |
| R2-04 | 收藏概況：四張卡的數值頂端位置相同（誤差 2px 以內）；百分比與數值同列（寬度足夠時）；插圖不壓數值 |
| R2-05 | 收藏清單手機：「篩選（N）」「排序與顯示」同一列；面板預設收合；在面板改排序、顯示方式、每頁筆數後，網址與清單正確；設定小字正確（中英文）；標籤「欄位・值」可個別移除；清除全部正常；每個欄位名稱在表單裡只出現一次；桌機 1280 外觀與行為和改動前相同 |
| R2-06 | 開關狀態：手機手動打開「更多篩選」後縮放到桌機再回手機，仍是打開；桌機手動關閉後縮放到手機再回桌機，仍是關閉；「排序與顯示」同樣測試 |
| R2-07 | 高度比較：與 R1 用同一組資料，列出工作台 1280、375 的待辦區頂端與整頁高度，以及收藏清單 375 第一筆頂端；收藏清單第一筆以 600px 內為目標，未達成時說明原因 |
| R2-08 | 回歸：WB50 的 B01～B08、R1 的 R1-01～R1-09、WF4A 的 W01～W12 照舊通過；讀取量與 SQL 句數不變 |

基準：Node `--test-concurrency=4` 0 失敗（排除 `p3-stage1`；Miniflare 並行 `ECONNRESET` 的檔案單獨重跑並列出），`npm run astro -- check` 0 錯誤。瀏覽器：`admin-workbench-browser.mjs`、`admin-dashboard-browser.mjs`、`admin-collection-list-browser.mjs`、`collection-progress-browser.mjs`、`admin-shell-browser.mjs`。

截圖放 `docs/WF4A-screenshots/`，前綴 `wb50r2-`，不覆蓋既有檔，用一般視窗高度：
- 工作台：中文 1280（另附整頁）、中文 1440、中文 375（另附整頁）、英文 375、中文 320。
- 詳細統計：多幣別加不一致、待核，中文 1280。
- 收藏清單：缺副本帶入的中文 375、展開「排序與顯示」的中文 375、英文 375、中文 1280。

**版面要先給使用者看截圖確認，確認前不提交。** 依 WF4-Q400，這是本輪最後一次集中的版面修正。

#### 10.4.5 限制

與 §8.6 相同：不連網、不碰正式 D1、不提交、不推送、不部署；不用 worktree、`reset`、`checkout --`、`clean`、`stash`；不讀 `.env`、`.dev.vars`、`backups/`、`*.sql` 備份；不跑 `npm run build` 和 `counting-mode-browser.mjs`。

### 10.5 Codex 執行回報

2026-12-07（Asia/Taipei）｜已實作於本機，以下為合成資料驗證，版面待使用者確認。

**本次修改**

- `src/pages/admin/index.astro`：首頁專屬間距、手機頁首、收藏統計卡、三欄採購與資料管理，手機依相同 DOM 順序單欄呈現。
- `src/components/admin/CollectionList.astro`、`src/lib/collection-admin-controller.ts`、`src/styles/admin-theme.css`：手機雙按鈕、共用欄位、設定摘要、緊湊可換行的條件標籤、同頁縮放保留開關。共用 CSS 只動收藏清單的 `.admin-r02-` 規則。
- `tests/admin-workbench-browser.mjs`、`tests/admin-dashboard-browser.mjs`、`tests/admin-collection-list-browser.mjs`：R2 尺寸、焦點、狀態與截圖驗收。
- 本文件只填 §10.5。新增 20 張 `wb50r2-` 截圖。無刪除檔案。

**調整的既有斷言**

1. `admin-workbench-browser.mjs`：以標題實際文字邊界檢查統計圖示的位置，因首頁標題框現在含圖示的預留內距。原右欄堆疊的斷言擴充至 1440。加入雙語頁首、數值對齊、百分比、防重疊與間距量測。
2. `admin-dashboard-browser.mjs`：768 的統計欄數從 2 改為 4。詳細統計的欄數由兩組改為一組，375 預期一欄、768／1440 預期三欄。採購資訊列的比較基準仍是卡套卡，在新的右欄選取。新增左欄增高時的獨立高度、Tab 順序、手機卡片順序及 UI Kit 截圖比較。
3. `admin-collection-list-browser.mjs`：R1-06 手機斷言從原生 `summary` 改為手機篩選按鈕與其控制區，維持 Enter、搜尋同列、玩家欄唯一、桌機原位及自動展開的檢查。新增所有欄位名稱唯一、兩顆按鈕同列、排序面板三個欄位的 URL／設定摘要，以及兩面板手動開關的跨寬度檢查。既有分頁、排序、篩選移除、清除與錯誤斷言保留。

**R2-01 實測間距**

共用的 `.admin-kit section` 設定了區塊上下各 24 px 外距，和首頁 grid 的間距相加。R2 在首頁用更明確的選擇器將直接子區塊的外距歸零，由 grid 統一決定區塊間距。

| 視窗 | 頁首 → 快捷 | 快捷 → 收藏概況 | 收藏概況 → 待辦 | 待辦 → 詳細統計 | 四區標題 → 內容 | 卡片間距 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1280×900 | 24 px | 24 px | 24 px | 24 px | 各 12 px | 16 px |
| 1440×900 | 24 px | 24 px | 24 px | 24 px | 各 12 px | 16 px |
| 375×812 | 20 px | 20 px | 20 px | 20 px | 各 12 px | 12 px |

實際有三個 `PageHeader` 使用位置，包含首頁、收藏清單與 `/dev/ui-kit`，因此首頁之外共兩處，UI Kit 是其中一處。收藏清單 1280 的主內容（含頁首）逐像素相同，另附一次 1440 整張 PNG 相同的比較。1280 整張比對有側欄字形差異，差異像素均位於側欄，故該寬度提供主內容裁切。UI Kit 1280、375 各有一組相同 PNG，最後在同一份 UI Kit DOM 內切換變更前後的樣式表，兩個寬度皆再次通過。

**R2-07 同資料高度比較**

| 指標 | R1 | R2 | 差值 |
| --- | ---: | ---: | ---: |
| 工作台 1280 待辦頂端 | 883.8 px | 771.8 px | −112.0 px |
| 工作台 1280 整頁 | 2,211 px | 2,080 px | −131 px |
| 工作台 375 待辦頂端 | 784.8 px | 761.3 px | −23.5 px |
| 工作台 375 整頁 | 3,292 px | 3,176 px | −116 px |
| 收藏清單 375 第一筆頂端 | 744.2 px | 581.7 px | −162.5 px |

首頁以相同 51 筆待辦情境量測。收藏清單從同一缺副本連結進入，第一筆達成 600 px 內的目標。

**測試**

- Node 全量 `--test-concurrency=4`，95 檔、833 項，832 通過、1 失敗、0 跳過。`public-read-budget.test.ts` 平行執行時 Miniflare 連線 `ECONNRESET`，第一次單檔重跑在 BGG 321771 英文頁得到 503（預期 200）。第二次單檔重跑通過（1 通過、0 失敗），涵蓋 815 個靜態遊戲雙語及 42 頁 sitemap。
- `npm run astro -- check` 最終 0 錯誤、0 警告、31 提示。首次檢查的 DOM 方法型別及 `hidden` 聯集型別錯誤已修正。
- 五支瀏覽器腳本通過。工作台 21、首頁 7（另有 UI Kit 1 組）、收藏清單 17、Admin shell 9，`collection-progress-browser.mjs` 的 WF1-B 斷言通過。涵蓋中英文 320／375／390／430 頁首、詳細統計警告與錯誤、Tab 順序、窄欄統計及手機工具列。早期瀏覽器重跑曾遇 Edge 禁用的隨機連接埠、進度腳本要求新輸出目錄、英文窄欄位置未對齊、截圖位元差異及本機記憶體不足。
- R2-08：W09 保持工作台 10 句 SQL，300 筆首頁 29,271 列。收藏清單無缺副本條件 4,603 列、有條件 3,208 列。未執行 `p3-stage1`、`npm run build` 及 `counting-mode-browser.mjs`。本機測試與 Astro 檢查使用暫存 preload 避開機密環境檔及外部連線。
- 僅本機作業，無正式 D1 操作、提交、推送或部署。依本工作命令的文件範圍，交接回報收錄於本節。

**截圖**

- [wb50r2-collection-desktop-after-1440](WF4A-screenshots/wb50r2-collection-desktop-after-1440.png)
- [wb50r2-collection-desktop-before-1440](WF4A-screenshots/wb50r2-collection-desktop-before-1440.png)
- [wb50r2-collection-desktop-main-after-1280](WF4A-screenshots/wb50r2-collection-desktop-main-after-1280.png)
- [wb50r2-collection-desktop-main-before-1280](WF4A-screenshots/wb50r2-collection-desktop-main-before-1280.png)
- [wb50r2-collection-en-375](WF4A-screenshots/wb50r2-collection-en-375.png)
- [wb50r2-collection-zh-1280](WF4A-screenshots/wb50r2-collection-zh-1280.png)
- [wb50r2-collection-zh-375-sort](WF4A-screenshots/wb50r2-collection-zh-375-sort.png)
- [wb50r2-collection-zh-375](WF4A-screenshots/wb50r2-collection-zh-375.png)
- [wb50r2-purchases-zh-1280](WF4A-screenshots/wb50r2-purchases-zh-1280.png)
- [wb50r2-ui-kit-after-1280](WF4A-screenshots/wb50r2-ui-kit-after-1280.png)
- [wb50r2-ui-kit-after-375](WF4A-screenshots/wb50r2-ui-kit-after-375.png)
- [wb50r2-ui-kit-before-1280](WF4A-screenshots/wb50r2-ui-kit-before-1280.png)
- [wb50r2-ui-kit-before-375](WF4A-screenshots/wb50r2-ui-kit-before-375.png)
- [wb50r2-workbench-en-375](WF4A-screenshots/wb50r2-workbench-en-375.png)
- [wb50r2-workbench-zh-1280-full](WF4A-screenshots/wb50r2-workbench-zh-1280-full.png)
- [wb50r2-workbench-zh-1280](WF4A-screenshots/wb50r2-workbench-zh-1280.png)
- [wb50r2-workbench-zh-1440](WF4A-screenshots/wb50r2-workbench-zh-1440.png)
- [wb50r2-workbench-zh-320](WF4A-screenshots/wb50r2-workbench-zh-320.png)
- [wb50r2-workbench-zh-375-full](WF4A-screenshots/wb50r2-workbench-zh-375-full.png)
- [wb50r2-workbench-zh-375](WF4A-screenshots/wb50r2-workbench-zh-375.png)

### 10.6 Claude 審查（2026-12-07，本機）：通過，待使用者確認版面

- 程式：
  - 手機時，人數、進階篩選欄位和顯示方式、排序、每頁筆數都是搬移同一批元素，表單中每個欄位只有一個。
  - 使用者手動開關「更多篩選」後，`advancedChoice` 會記住，縮放視窗不會覆蓋（修正 R1 的小問題）。
  - `admin-workbench.ts`、`collection-v2-management.ts`、`collection-admin-api.ts` 與 WB50 相同，SQL 和判定沒有改。
  - Codex 中途在 §10.5 留下一個佔位符，結束時已補成第二次單檔重跑的結果。
- Node 全量（排除 `p3-stage1`）：833 通過、0 失敗（Claude 重跑時沒有出現 `ECONNRESET`）。`npm run astro -- check`：0 錯誤、0 警告。
- 瀏覽器（截圖輸出到暫存目錄）：
  - 工作台 21 項、收藏清單 17 項、首頁 7 項、Admin shell 9 項，全部通過。
  - 收藏進度引導通過。
- 截圖觀察（不屬於功能錯誤，依 WF4-Q400 交給使用者判斷）：
  1. 收藏概況四張卡的圖示在左上，標題比圖示低約半行，兩者沒有對齊在同一列（1280 與 375 都一樣）。
  2. 收藏概況四張卡的插圖縮得很小（約 40px），比 R1 不明顯很多。
  3. 收藏清單手機的「篩選（2）」「排序與顯示」看起來像純文字，沒有按鈕外框。觸控區有 44px，但外觀不容易看出可以點。

### 10.7 三個小修正（2026-12-07，Claude 本機實作，待使用者確認版面）

使用者指示「先修三個小地方」，對應 §10.6 的三項觀察：

1. 圖示與標題對齊：`src/pages/admin/index.astro` 的統計卡標題改為上緣對齊；30px 圖示用 `margin-block-start: -3px` 上提，讓第一行標題（24px）和圖示中心同高。不加標題上內距，以免疊在 `min-height` 上，讓同一列卡片的數字高低不同。
2. 插圖放大：`--stat-image-space` 從 `min(20%, 46px)` 改成 `min(28%, 72px)`；手機（寬度 < 768px）用 `min(24%, 52px)`，320px 時百分比仍和數字同列。
3. 手機按鈕外框：`src/components/admin/CollectionList.astro` 的「篩選（N）」「排序與顯示」加上 `data-variant="secondary"`，使用既有的次要按鈕樣式（有邊框）。

驗證（截圖先輸出到暫存目錄，再覆蓋 `docs/WF4A-screenshots/wb50r2-workbench-*`、`wb50r2-collection-*`）：
- 工作台 21 項、收藏清單 17 項、首頁 7 項、Admin shell 9 項、收藏進度引導，全部通過。
- `npm run astro -- check`：0 錯誤。
- Node 全量（排除 `p3-stage1`）：833 通過、0 失敗。
- 2026-12-07 使用者確認版面（「版面確認，提交到本機」），WB50＋R1＋R2 本機提交；未推送、未部署。

### 10.8 推送部署與正式驗收（2026-12-07，Claude 內建瀏覽器）

- 使用者授權「推送並部署」：`main` 推送 `ce8f965..187bfd5`，Workers Builds 部署 Worker `570f04eb`（2026-12-07 11:30 Asia/Taipei）。
- 使用者在內建瀏覽器登入 Access 後，Claude 只做讀取檢查，沒有寫入：
  - 首頁 1280：收藏概況四張卡的圖示和標題中心對齊；插圖 63px；百分比和數字同列；四張卡的數字同高；「待辦」標題 top 767px。
  - 首頁 566（手機版面）：圖示和標題對齊，插圖 52px。
  - 待辦「收藏與副本」顯示「254 個收藏沒有副本」，連結到 `copies=missing`。
  - 收藏清單 375：`copies=missing` 結果「共 254 筆」，與摘要相符。「篩選（2）」「排序與顯示」有邊框。
- **發現一項版面問題（候選，尚未修正）**：收藏清單 375 寬時，「全部收藏」分頁的三位數徽章（266）斷成兩行（「26／6」），分頁高 66px。本機合成資料只有兩位數，沒有測到。修正需要使用者確認。

### 10.9 徽章斷行修正（2026-12-07，Claude 本機實作，使用者確認後本機提交，未推送）

- 使用者指示「修正徽章斷行」（§10.8 的版面問題）。
- `src/styles/admin-theme.css`：
  - `.admin-r02-count` 加上 `white-space: nowrap; flex: none`，計數不會拆成兩行。
  - 寬度 < 768px 時，收藏狀態分頁左右內距改成 `--space-2`、圖示間距改成 `--space-1`，並設定 `word-break: keep-all`，讓中文標籤不在字中間斷行；英文仍可在空格換行。
- 正式頁面以暫時注入樣式試算（只讀，沒有寫入）：375 寬時四個分頁高度都是 44px，兩欄排列；計數改成 9999 也放得下。320 寬時本來就是一欄。
- `tests/admin-collection-list-browser.mjs`：中英文 375 寬時把四個計數暫時改成 9999，斷言計數只有一行、分頁沒有溢出。還原舊樣式時這項斷言會失敗，套用修正後通過。
- 驗證：收藏清單 17 項、工作台 21 項、首頁 7 項、Admin shell 9 項、收藏進度引導，全部通過；`npm run astro -- check` 0 錯誤。截圖已更新 `wb50r2-collection-*`、`wb50r2-workbench-*`。
- 附註：本機 375 截圖的「收藏管理」標題列比舊截圖高約 28px；改回舊樣式重跑結果相同，屬本機測試環境的渲染差異，與本次修正無關。正式頁面注入新樣式前後，標題列都是 91px、分頁 top 都是 192px。
- Node 全量（排除 `p3-stage1`）：832 通過、1 失敗。失敗的是 `public-read-budget.test.ts`，原因是本機 miniflare `ECONNRESET`，與樣式無關；單檔重跑 1/1 通過。

### 10.10 徽章修正部署與正式驗收（2026-12-07，Claude 內建瀏覽器）

- 使用者授權「推送並部署」：`main` 推送 `187bfd5..2f1c88a`，部署 Worker `248f005e`（2026-12-07 11:49 Asia/Taipei）。只做讀取檢查，沒有寫入。
- 中文 375 寬：四個分頁都是 44px、兩欄排列，「266」只佔一行，沒有溢出。**通過。**
- 英文 375 寬：計數只佔一行，沒有溢出；但「All records」標籤在空格處換成兩行，分頁高 66px，旁邊的「Owned」是 44px。這是 §10.9 的設計結果（英文可在空格換行），列為候選版面問題，待使用者決定。

### 10.11 英文分頁標籤修正（2026-12-07，Claude 本機實作，使用者確認後本機提交，未推送）

- 使用者指示「也修正英文版」（§10.10 的候選問題）。
- `src/styles/admin-theme.css`：寬度 < 768px 且 `html[lang="en"]` 時，隱藏收藏狀態分頁的裝飾圖示。英文標籤加三到四位數計數放不下圖示；中文版不受影響，保留圖示。
- 正式頁面以暫時注入樣式試算（只讀）：英文 375、400、720 寬時，計數用目前數字或 9999，四個分頁都是 44px，沒有溢出。只在 400px 以下隱藏時，400 寬的四位數仍會換行，所以範圍改成整個手機版面（< 768px）。
- `tests/admin-collection-list-browser.mjs`：計數斷言加上「分頁高度 ≤ 46px」，並在英文 400 寬再檢查一次。套用 §10.9 的樣式時，英文 375 斷言會失敗；套用本次修正後通過。
- 驗證：收藏清單 17 項、工作台 21 項、首頁 7 項、Admin shell 9 項，全部通過；`npm run astro -- check` 0 錯誤。只改樣式和瀏覽器測試（Node 測試不讀這份樣式檔），沒有重跑 Node 全量。截圖已更新 `wb50r2-collection-*`。

### 10.12 英文分頁修正部署與正式驗收（2026-12-07，Claude 內建瀏覽器）

- 使用者授權「推送並部署」：`main` 推送 `2f1c88a..c113858`，部署 Worker `da1fd01d`（2026-12-07 11:56 Asia/Taipei）。只做讀取檢查，沒有寫入。
- 英文 375 寬：四個分頁（All records 266、Owned 264、Wishlist 0、Preordered 2）都是 44px，不顯示圖示，沒有溢出。**通過。**
- 中文 375 寬：四個分頁都是 44px，保留圖示，沒有溢出。**通過。**
- #50（WB50＋R1＋R2 與後續徽章／分頁修正）正式驗收完成。
