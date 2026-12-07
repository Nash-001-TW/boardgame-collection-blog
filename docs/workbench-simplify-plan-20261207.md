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

## 8. 工作命令 `WB50-20261207-01` 缺副本一列摘要＋收藏清單「缺副本」篩選（2026-12-07 起草，候選，待使用者授權本機實作）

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

（待填）
