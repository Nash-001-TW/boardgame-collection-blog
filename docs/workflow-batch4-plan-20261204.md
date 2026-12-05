# 操作流程第四批：待辦工作台與導覽｜規劃（2026-12-04，決策已採納）

狀態：Q365～Q371 **已採納**（2026-12-04 全採 A，DECISION_LOG WF4-Q365～Q371）。Q365 於同日依使用者設計圖修訂為「待辦放在概況下方」（WF4-Q365-REV），Q372 採 A（§9.7）。WF4-A 工作命令 `WF4A-20261205-01`（§10）已授權本機實作（2026-12-05）。只做靜態閱讀，沒有讀取正式 D1，也沒有修改程式。四批的順序「一 → 二 → 三 → 四」已採納（[第一批規劃 §1](workflow-batch1-plan-20261201.md)），第三批已於 2026-12-03 全部上線。

## 1. 目標

1. **一眼看到還有哪些事沒做**：不必逐一打開收藏，就能知道哪些收藏缺副本、封膜未知、要清點、要套卡套，哪些預購還沒到、哪些副本借出中。
2. **一鍵到處理的地方**：每筆待辦直接連到可以處理它的頁面與區塊（沿用 WF1-B 收藏進度引導已有的連結）。
3. **不增加讀取風險**：2026-11-27 曾因 D1 每日讀取上限造成公開站 503（DECISION_LOG D1-READ-LIMIT、API-READ-AUTH），工作台的讀取量必須先量測、設上限。

非目標：新的資料表或 Migration、通知與提醒、行事曆、借出歸還期限、收藏套組（#32）、公開網站。

## 2. 現況核對（2026-12-04，靜態閱讀）

### 2.1 後台首頁 `/admin`（`src/pages/admin/index.astro`，標題已經是「管理工作台」）

由上到下：快捷操作 5 格 → 警示（BGG 同步失敗、卡套庫存不足）→ 收藏與資料概況（4 張統計卡、3 張採購卡、3 張狀況卡）→ **待處理項目**。

- 「待處理項目」目前**只有兩類**：BGG 同步失敗、卡套庫存不足／資料不完整。收藏、副本、清點相關的待辦都沒有。
- 資料由 `src/lib/admin-dashboard-summary.ts` 的 `readAdminDashboardSummary()` 讀取，各區塊各自失敗關閉（顯示「—」加「無法取得」）。
- 待處理項目放在頁面最下方，手機上要捲很久才看得到。

### 2.2 側欄（`src/lib/admin-shell-controller.ts` 的 `adminNavigation`）

| 群組 | 項目 |
| --- | --- |
| 總覽 | 總覽 |
| 收藏 | 全部收藏、已收藏、願望清單、預購中、收藏組合（連到 BGG 關聯頁）、組件分類查詢 |
| 卡套 | 卡套管理 |
| 採購 | 採購管理、登錄新購入 |
| 遊戲資料 | BGG 同步與快取、NotBGG 清單、遊戲關聯 |

觀察到的導覽問題（候選，§6 再處理）：

- 「新增收藏」不在側欄，只在首頁快捷操作與收藏清單頁首。
- 「登錄新購入」（WF2，同時建收藏、副本、採購）放在採購群組，但它也是新增收藏的主要入口。
- 副本頁、組件頁只能從收藏詳細頁的分頁進入。
- 「收藏組合」與「遊戲關聯」連到同一個 BGG 管理頁的不同篩選，名稱容易混淆。

### 2.3 單一收藏的進度判定已經存在（WF1-B）

`src/lib/collection-progress.ts`：

- `readCollectionProgress(db, id, scope)` 對**一個收藏**送出 8 個查詢（收藏、副本、採購、組件、已清點、不適用例外、卡套需求、卡套套用）。
- `evaluateCollectionProgress()` 把結果轉成 7 個階段：副本、採購、封膜、拆封、組件、清點、卡套。每個階段的狀態是 `done`／`required`／`optional`／`blocked`／`irrelevant`／`unavailable`，`required` 與部分 `optional` 帶有處理動作（到貨、新增副本、記採購、設定封膜、建組件、清點、套卡套）。
- 免清點（WF3-B，`counting_mode='not_required'`）的收藏，組件與清點階段已經是 `irrelevant`。

**不能直接重用來做清單**：逐收藏呼叫一次就是「收藏數 × 8」個查詢（以 266 筆收藏計算約 2,128 個查詢）。工作台需要一組**跨收藏的聚合查詢**，但判定規則要與 `evaluateCollectionProgress()` 一致，不能另寫一套。

### 2.4 其他可判斷的待辦來源

| 來源 | 判斷依據 | 處理的地方 | 現有查詢 |
| --- | --- | --- | --- |
| 預購待到貨 | `v2_collection_items.acquisition_status='preordered'` | 收藏詳細頁的到貨（WF2-B） | 首頁統計卡已有數量 |
| 借出中 | `v2_owned_copies.inventory_status='loaned'`；借出日期在 `v2_copy_inventory_events.occurred_on`（0032） | 副本頁「變更狀態」→ 歸還（WF3-C） | 無；沒有歸還期限欄位 |
| 採購待核、不一致、未分攤、超額 | `admin-dashboard-summary.ts` 的 `readPurchases()` | 採購管理 | 已有，首頁採購卡 |
| BGG 同步失敗 | `bgg_games` 失敗且不在租約內 | BGG 管理 `state=failed` | 已有 |
| 卡套庫存不足／資料不完整 | 卡套摘要 | 卡套管理 | 已有 |
| R2 孤兒照片 | `v2_component_photo_orphans` | 沒有處理工具（#42） | 不列入：使用者無法在網站上處理 |

### 2.5 不知道的事（Unknown）

- 正式環境目前各類待辦的筆數（例如多少收藏「封膜未知」或「待清點」）。要知道得讀正式 D1，依 API-READ-AUTH 需要另外授權；本規劃不讀。這會影響 Q367 的清單長度與 Q370 的讀取量，工作命令會要求在本機以接近正式規模的合成資料量測。

## 3. 方案比較：工作台放在哪裡

| 方案 | 內容 | 優點 | 缺點 |
| --- | --- | --- | --- |
| **A 首頁就是工作台** | 首頁把「待處理項目」移到快捷操作下方的第一區，擴充成分組的待辦清單；統計與概況往下移 | 不多一頁；首頁標題本來就是「管理工作台」；進後台第一眼就是待辦 | 首頁一次讀取的量變大；概況統計被往下推 |
| B 獨立的待辦頁 | 新增 `/admin/todo`，側欄「總覽」群組加一項；首頁只顯示各類計數並連過去 | 首頁不變；待辦頁可以做篩選與分頁 | 多一頁、多一次點擊；首頁與待辦頁的計數要讀兩次 |
| C 收藏清單加「待辦」分頁 | 在收藏清單現有的分頁（全部、已收藏、願望清單、預購中）旁加「待辦」 | 沿用清單的分頁與搜尋 | 只能表達「收藏」層級；借出、採購、BGG 這類待辦放不進去；要改清單 API |

建議 **A**。

## 4. 待辦的分組與內容（以方案 A 說明）

| 組 | 項目 | 每筆顯示 | 連到 |
| --- | --- | --- | --- |
| **收藏與副本** | 缺副本、封膜未知、待清點、待套卡套（`evaluateCollectionProgress()` 的 `required` 階段） | 遊戲名稱、階段、副本標籤（若有） | 收藏進度引導已有的動作連結（副本頁、組件頁、卡套） |
| **到貨與借出** | 預購待到貨；借出中（顯示借出日期與已借出天數） | 遊戲名稱、副本、日期 | 到貨；副本頁 |
| **採購** | 待核、不一致、未分攤、超額 | 沿用首頁採購卡的內容 | 採購管理 |
| **資料維護** | BGG 同步失敗、卡套庫存不足／資料不完整 | 沿用現有內容 | BGG 管理、卡套管理 |

- `optional` 的階段（記採購、建組件）**不列**：大部分舊收藏都沒有組件定義，列出來會讓清單變得很長，反而看不到真正要處理的事（Q366）。
- 每組沒有待辦時顯示「沒有待辦」；讀取失敗時顯示「無法取得」，不能顯示成 0（失敗關閉）。

## 5. 讀取量

- 工作台的收藏待辦必須用**固定數量的聚合查詢**（例如一個 `db.batch`，每類一句），不得逐收藏查詢。
- 判定規則抽成可共用的純函式，單一收藏的進度引導與工作台共用；以測試確認兩者對同一份資料的結論相同。
- 驗收時在本機以合成資料（收藏 300 筆、副本 400 份、組件定義 3,000 筆，數字在工作命令定案）量測 D1 回傳的 `meta.rows_read` 總和，必須低於 Q370 決定的上限，並與目前首頁的讀取量一起列出（照 READ-OPT 的做法提供改動前後的數據）。
- 不加側欄徽章（Q369）：徽章會讓**每一頁**都多讀一次。

## 6. 分階段

| 階段 | 內容 | Migration |
| --- | --- | --- |
| **WF4-A 工作台** | §3～§5：首頁重排、四組待辦、共用判定規則、讀取量量測 | 不需要（預期） |
| **WF4-B 導覽整理** | §2.2 的觀察：側欄加入「新增收藏」與「登錄新購入」的位置、「收藏組合」與「遊戲關聯」的命名、副本與組件頁的入口 | 不需要 |

WF4-B 的細節等 WF4-A 上線、使用者實際用過工作台後再決定（Q371），因為工作台本身會改變大家怎麼找到各頁。

## 7. 待使用者決策

| # | 問題 | A | B | 建議 |
| --- | --- | --- | --- | --- |
| Q365 | 工作台放在哪裡 | 首頁就是工作台：待辦移到快捷操作下方第一區，概況統計往下移（§3 方案 A） | 獨立的待辦頁 `/admin/todo`，首頁只放計數（方案 B） | **A**：首頁本來就叫「管理工作台」，進後台第一眼就是待辦；少讀一次 |
| Q366 | 收藏待辦列哪些階段 | 只列 `required`：缺副本、封膜未知、待清點、待套卡套 | 也列 `optional`：記採購、建組件 | **A**：`optional` 會讓舊收藏全部進清單，淹沒真正要做的事 |
| Q367 | 每組顯示多少筆 | 每組先顯示 5 筆，按「顯示全部」在同一頁展開（最多 50 筆，超過時提示筆數） | 全部直接列出 | **A**：手機上也能看到每一組；筆數未知（§2.5）時比較安全 |
| Q368 | 借出中要不要列入 | 列入，顯示借出日期與已借出天數；沒有期限，所以不標逾期 | 不列入 | **A**：WF3-C 剛上線，借出最容易忘記 |
| Q369 | 側欄要不要顯示待辦數量徽章 | 不加 | 加在「總覽」旁 | **A**：每一頁都要多讀一次，違反讀取量的原則 |
| Q370 | 首頁一次載入的讀取上限 | 本機合成資料量測 `rows_read` 總和 ≤ 20,000 列（D1 免費方案每日 500 萬列，約可載入 250 次） | 不設上限，只記錄數字 | **A**：11-27 讀取額度用完的教訓；超過就要改查詢或改成按需載入 |
| Q371 | WF4-B 導覽整理什麼時候決定 | WF4-A 上線並使用一陣子後，再依實際使用整理 | 現在就和 WF4-A 一起設計 | **A**：工作台會改變找頁面的方式，先用再改比較準 |

## 8. 決策後的下一步

1. Claude 依決策寫 WF4-A 的設計細節：聚合查詢草稿、共用判定函式的切分、首頁新版面（中英、1280／768／375 的版面比較圖給使用者確認）。
2. 使用者確認版面後，寫工作命令 `WF4A-YYYYMMDD-01`（允許修改範圍、驗收、讀取量量測方法），使用者授權後交 Codex 實作。
3. 照慣例：Claude 審查並在本機重跑 → 使用者確認截圖 → 提交 → 推送部署 → Claude 用內建瀏覽器驗收（需要登入時通知使用者）。

## 9. WF4-A 設計細節（2026-12-04，候選，待版面確認）

### 9.1 首頁新順序

1. 頁首（標題、更新時間、重新整理）— 不變。
2. 快捷操作 — 不變。
3. **待辦**（新）：四組，順序為「收藏與副本」→「到貨與借出」→「採購」→「資料維護」。
4. 收藏與資料概況（統計卡、採購卡、狀況卡）— 內容不變，整區往下移。
5. 原本的「警示」區（BGG 同步失敗、卡套庫存不足）與最下方的「待處理項目」**移除**，內容併入「資料維護」組，避免同一件事出現兩次。

### 9.2 每組的共同規則

- 組標題旁顯示筆數；沒有待辦時顯示「沒有待辦」；讀取失敗時顯示「無法取得」（不能顯示 0）。
- 先顯示 5 筆；超過時有「顯示全部（N）」按鈕，在同一頁展開到最多 50 筆，超過 50 筆時提示「另有 N 筆，請從收藏清單查看」（Q367）。展開不重新讀取資料：伺服器一次回傳最多 50 筆與總數。
- 每筆都是連結，連到處理它的頁面與區塊。

### 9.3 收藏與副本（Q366）

- 每個收藏一列，列出該收藏所有 `required` 階段的標籤（缺副本、封膜未知、待清點、待套卡套）；整列連到第一個要處理的動作，與收藏進度引導的主要按鈕相同。（版面 A）
- 另一種排法是依階段分小節（版面 B），同一個收藏可能出現在兩個小節。兩種排法見 §9.6 的版面比較頁。
- 排序：先依第一個要處理的階段（副本 → 封膜 → 清點 → 卡套），同階段依收藏最後更新時間由新到舊。

### 9.4 到貨與借出（Q368）

- 預購待到貨：遊戲名稱，連到收藏詳細頁的到貨。收藏沒有預購日期欄位，所以不顯示等待天數（靜態閱讀未找到；若採購單日期可用，由工作命令另議）。
- 借出中：遊戲名稱、副本標籤、借出日期（最新一筆 `to_status='loaned'` 事件的 `occurred_on`）、已借出天數（以台北日期計算），連到副本頁。不顯示借給誰（`counterparty` 只在副本頁出現）。

### 9.5 讀取方式（Q370）

- 新增 `src/lib/admin-workbench.ts`：一個 `db.batch`，用 `collectionProgressSql` 的同一組條件，但把 `c.id=?` 換成「所有未封存的正式收藏」，每列多回傳 `collection_item_id`；在程式裡依收藏分組後，逐一交給**既有的** `evaluateCollectionProgress()`。判定規則因此只有一份。
- 預購與借出各一句查詢；採購、BGG、卡套沿用 `readAdminDashboardSummary()` 已有的讀取，不重複讀。
- 量測：本機合成資料（收藏 300、副本 400、組件定義 3,000、清點紀錄 6,000、卡套需求 300，數字在工作命令定案），列出改動前後首頁每次載入的 `rows_read` 總和；新版必須 ≤ 20,000。超過時先停下回報，不自行改成快取。
- 失敗關閉：工作台讀取逾時或失敗時，「收藏與副本」與「到貨與借出」顯示「無法取得」，其他區塊照常顯示。

### 9.6 版面比較頁

[UI/WF4A-workbench-options.html](UI/WF4A-workbench-options.html)（本機靜態 HTML，合成資料，不改專案程式）。可切換：

- **版面 A**：收藏待辦每個收藏一列，列出階段標籤。
- **版面 B**：收藏待辦依階段分小節。
- 寬度 1280／768／375，中文／英文。
- 截圖（無頭 Edge，`?shot=1` 隱藏切換列）：`docs/WF4A-screenshots/` 的 `A-zh-1280`、`B-zh-1280`、`A-zh-768`、`A-zh-375`、`B-zh-375`、`A-en-375`。
- 觀察：手機 375 寬時快捷操作占約 230px（5 格排成三列），待辦從約 430px 開始；這是 Q365 A「待辦放在快捷操作下方」的結果。
- 待使用者決定：收藏待辦採版面 A 或 B（Q372）。

| # | 問題 | A | B | 建議 |
| --- | --- | --- | --- | --- |
| Q372 | 收藏待辦的排法 | 每個收藏一列，列出所有待辦階段的標籤，整列連到第一個要處理的動作 | 依階段分小節（缺副本、封膜未知、待清點、待套卡套），每小節先顯示 3 筆 | **A**：一個收藏只出現一次，手機上短很多；要依階段處理時，B 比較順手 |

### 9.7 使用者設計圖定案（2026-12-04，Q365 修訂、Q372 已採納）

- 定稿設計圖：[UI/WF4A-approved-design.webp](UI/WF4A-approved-design.webp)（使用者提供；待辦內容是合成資料，與上方概況的真實數字不必一致）。
- **首頁順序（取代 §9.1 第 3、4 點的順序）**：總覽大圖（`AdminLayout` 只在總覽頁顯示，不變）→ 頁首 → 快捷操作 → 收藏與資料概況（內容不變）→ 分隔線 → **待辦**。原「警示」區與最下方的「待處理項目」移除，內容併入「資料維護」組（§9.1 第 5 點不變）。DECISION_LOG WF4-Q365-REV。
- 已知取捨：手機版待辦在概況之後才出現，使用者已知並接受。
- **待辦區版面（依設計圖）**：
  - 電腦版：左欄「收藏與副本」；右欄上方「到貨與借出」，下方「採購」與「資料維護」並排。768 以下改為單欄，順序同 §4。
  - 每組標題左邊有圖示、旁邊是筆數徽章；組卡片右上角有現有插畫（沿用 `public/images/admin/` 的圖，不新增圖檔）。
  - 收藏與副本每列：第一行遊戲名稱；第二行副本編號，後面接階段標籤；右側是動作連結（例如「設定封膜 ›」）。缺副本的列沒有副本編號，只有標籤。
  - 「顯示全部（N）」放在組卡片最下方。
- 比較頁最下方的虛線說明框只是比較頁用的，不實作。
- 下一步：寫工作命令 `WF4A-20261204-01`（或實際日期）。

## 10. 工作命令 `WF4A-20261205-01` 首頁待辦工作台（2026-12-05 起草；2026-12-05 使用者授權本機實作）

範圍：後台首頁 `/admin` 在「收藏與資料概況」下方加入四組待辦，移除原「警示」與「待處理項目」（§4、§9、§9.7；DECISION_LOG WF4-Q365～Q372、WF4-Q365-REV）。執行者：Codex（本機、不連網）；Claude 審查並以原 `tsx` 重跑。**不需要 Migration，沒有任何寫入**；只新增讀取。

### 10.1 核對到的事實（2026-12-05，靜態閱讀）

- `src/pages/admin/index.astro`（197 行）：快捷操作 → 警示（`AlertBanner`）→ 概況（`StatCard`、採購卡、`StatusListCard`）→ 待處理項目（`PendingList`，只有 BGG 失敗、卡套不足／不完整）。資料全部來自 `readAdminDashboardSummary(env.DB)`，各區塊各自失敗關閉。
- `src/lib/collection-progress.ts`：`collectionProgressSql` 是 8 句 SQL 的常數陣列，每句都內嵌 `active`（`WHERE c.id=? AND c.record_scope=? AND m.archived_at IS NULL`），綁定 `(id, scope)`。`evaluateCollectionProgress(data, scope)` 是純函式，回傳 `{steps, copies, primary, secondary}`；`required` 的動作只有 `copy`、`seal`、`count`、`sleeve` 四種（`arrival` 是 `blocked`，`purchase`、`component` 是 `optional`）。
- 動作連結 `href()` 寫在 `src/components/admin/CollectionProgress.astro` 第 37～47 行，沒有匯出。
- `v2_collection_items` 有 `updated_at`。借出日期在 `v2_copy_inventory_events`（0032）`to_status='loaned'` 的 `occurred_on`。
- `rows_read` 量測的前例：`tests/box-completion.test.ts` B15（Miniflare，`result.meta.rows_read` 加總）、`tests/public-read-budget.test.ts`。
- 既有測試：`tests/admin-dashboard-summary.test.ts`、`tests/admin-dashboard.test.ts`、`tests/admin-dashboard-browser.mjs`（需要輸出目錄參數）、`tests/collection-progress.test.ts`、`tests/collection-progress-browser.mjs`。
- 插畫：`public/images/admin/` 已有 `fn-collection`、`fn-purchases`、`fn-dashboard`、`fn-alerts`、`fn-sleeves`、`fn-components`、`fn-game-data`、`empty-*` 等 webp。

### 10.2 已批准規格

DECISION_LOG：WF4-Q365（經 WF4-Q365-REV 修訂為待辦放在概況下方）、WF4-Q366～Q371、WF4-Q372（A）。版面依據 [UI/WF4A-approved-design.webp](UI/WF4A-approved-design.webp) 與 §9.7；比較頁最下方的虛線說明框不實作。

### 10.3 規格

1. **共用判定**（只有一份規則）：
   - 把 `collectionProgressSql` 改成由「目標收藏」條件產生的函式（例如 `progressSql(target)`），單一收藏版本仍匯出為 `collectionProgressSql`，**語意不變**、綁定參數不變，`readCollectionProgress` 與 `evaluateCollectionProgress` 的行為不變。
   - 工作台版本的目標是「`record_scope='production'` 且未封存的所有收藏」，每列多回傳 `collection_item_id`；不帶參數。
   - 注意第 5 句（已清點）的子查詢：跨收藏時必須限定在**同一個收藏**的組件定義（例如以 `c.collection_item_id` 關聯），不能因為目標變成多個收藏而算進別的收藏的組件。
   - 動作連結抽到新檔 `src/lib/collection-progress-links.ts`（輸入收藏 id、scope、lang、動作），`CollectionProgress.astro` 改為呼叫它，產生的網址不變。
2. **讀取**：新增 `src/lib/admin-workbench.ts`，`readAdminWorkbench(db)`：
   - 一個 `db.batch`：工作台版的 8 句 + 預購 1 句 + 借出 1 句（共 10 句，數量固定，不隨收藏數增加）。遊戲名稱的取法沿用收藏清單既有的顯示名稱規則（`display_name`／遊戲名稱，實作前先找出既有寫法，不另訂規則）。
   - 在程式裡依 `collection_item_id` 分組，組成每個收藏的 `CollectionProgressData`，逐一交給**既有的** `evaluateCollectionProgress(data, 'production')`。
   - 8 秒逾時（與 `readCollectionProgress` 相同）；batch 失敗、結果不完整、逾時都回傳 `undefined`（失敗關閉），並以 `console.error` 記錄錯誤名稱，不吞例外。
   - 採購、BGG、卡套**不重讀**，沿用 `readAdminDashboardSummary()` 的結果。
3. **收藏與副本組**（Q366、Q372 A）：
   - 收錄條件：`evaluateCollectionProgress()` 有任何 `required` 階段的收藏（缺副本、封膜未知、待清點、待套卡套）。`optional`、`blocked`、`unavailable` 不列。
   - 每個收藏一列：第一行遊戲名稱；第二行 `primary` 動作的副本標籤（`copy_label`，沒有時用既有副本頁的預設標示；缺副本的列沒有副本），後面接該收藏所有 `required` 階段的標籤；右側是 `primary` 的動作文字加「›」，整列連到 `primary` 的連結（與收藏進度引導的主要按鈕相同）。
   - 排序：先依第一個 `required` 階段（副本 → 封膜 → 清點 → 卡套），同階段依 `updated_at` 由新到舊，再依 id 由大到小。
4. **到貨與借出組**（Q368）：
   - 預購待到貨：`acquisition_status='preordered'`、正式、未封存的收藏；顯示遊戲名稱，連到到貨頁（與 `href()` 的 `arrival` 相同）。不顯示等待天數。
   - 借出中：`inventory_status='loaned'` 的副本（正式、未封存的收藏）；顯示遊戲名稱、副本標籤、借出日期（該副本最新一筆 `to_status='loaned'` 事件的 `occurred_on`）、已借出天數（以台北今天計算；當天為 0 天）；沒有事件的借出副本日期顯示「—」，不推算。連到副本頁該副本（`#copy-<id>`）。**不讀、不顯示** `counterparty` 與 `note`。
   - 排序：借出依借出日期由舊到新（最久的在前），預購依 `updated_at` 由舊到新。兩類在同一組內分兩小段，各自計數。
5. **採購組**：待核、不一致、未分攤、超額，沿用首頁採購卡已有的數字與連結；為 0 的類別不列。
6. **資料維護組**：BGG 同步失敗、卡套庫存不足、卡套資料不完整，沿用原「警示」與「待處理項目」的數字與連結；為 0 的類別不列。原「警示」區與「待處理項目」區移除，同一件事不出現兩次。
7. **共同規則**（§9.2、Q367）：
   - 組標題：圖示、名稱、筆數徽章；沒有待辦顯示「沒有待辦」；讀取失敗顯示「無法取得」，徽章不顯示 0。
   - 收藏與副本、到貨與借出：伺服器最多輸出 50 筆與總數；先顯示 5 筆，「顯示全部（N）」在同一頁展開，不再讀取；超過 50 筆時顯示「另有 N 筆，請從收藏清單查看」。沒有 JavaScript 時也要能看到前 5 筆（展開可以用 `<details>` 或漸進增強）。
   - 工作台讀取失敗時，只有收藏與副本、到貨與借出顯示「無法取得」；概況、採購、資料維護照常顯示（各自沿用 `readAdminDashboardSummary()` 的失敗關閉）。
8. **版面**（§9.7、設計圖）：
   - 順序：總覽大圖（`AdminLayout`，不改）→ 頁首 → 快捷操作 → 收藏與資料概況 → 分隔線 → 待辦。
   - 1280：左欄收藏與副本；右欄上方到貨與借出，下方採購與資料維護並排。768 以下單欄，順序為收藏與副本 → 到貨與借出 → 採購 → 資料維護。
   - 組卡片右上角用 `public/images/admin/` 既有插畫（裝飾用，`alt=""`），不新增圖檔。沿用現有 admin-kit 樣式與元件，不引入新套件。
   - 中英文、1280／768／375、鍵盤可操作、點擊目標 44px、無水平溢出。
9. **不得改變**：概況各卡的數字與失敗關閉、`readAdminDashboardSummary()`、側欄（WF4-B 另議）、其他頁面、公開網站、任何寫入。

### 10.4 允許修改

| 檔案 | 範圍 |
| --- | --- |
| 新增 `src/lib/admin-workbench.ts` | 第 2～6 點的讀取與整理 |
| `src/lib/collection-progress.ts` | 只做第 1 點的 SQL 產生函式；`evaluateCollectionProgress`、`readCollectionProgress` 的行為不變 |
| 新增 `src/lib/collection-progress-links.ts`；`src/components/admin/CollectionProgress.astro` | 第 1 點，只把 `href()` 換成共用函式 |
| `src/pages/admin/index.astro` | 第 7、8 點 |
| 新增 `src/components/admin/` 下的工作台元件（需要時）、`src/lib/admin-labels.ts`（需要時） | 第 3～8 點 |
| 測試：新增 `tests/admin-workbench.test.ts`、`tests/admin-workbench-browser.mjs`、`tests/helpers/` 下的合成資料；`tests/admin-dashboard*.{test.ts,mjs}` 中**只針對被移除的警示與待處理項目**調整斷言，其餘不變，每一處在回報中列出 | 驗收 |
| `docs/WF4A-screenshots/`、本文件 §10.6 | 截圖、回報 |

不得修改：`admin-dashboard-summary.ts`、`AdminLayout.astro`、`admin-shell-controller.ts`、`collection-v2-management.ts`、清點、卡套、採購、副本的寫入檔、公開端、授權、限流、`migrations/`、`wrangler.json`、`astro.config.mjs`、依賴。原有元件（`AlertBanner`、`PendingList` 等）不再使用時**保留檔案**，在回報中列出。發現非改不可時停下來回報。

### 10.5 驗收

| 編號 | 情境 |
| --- | --- |
| W01 | 判定一致：合成資料涵蓋 7 個階段的各種狀態（含免清點、借出、售出、未知、封膜未知、部分拆封、舊卡套紀錄、不適用例外），對每一個收藏，工作台得到的 `required` 階段與 `primary` 等於 `readCollectionProgress` + `evaluateCollectionProgress` 的結果 |
| W02 | 單一收藏的 `collectionProgressSql` 重構前後，`readCollectionProgress` 對 `collection-progress.test.ts` 既有資料的輸出相同；既有測試不改斷言而通過 |
| W03 | 跨收藏隔離：兩個收藏的組件、清點、卡套需求、不適用例外互不影響（特別是第 5 句已清點） |
| W04 | 收錄條件：只有 `required` 進清單；封存、`record_scope='test'` 的收藏不出現；預購（`blocked` 的 `arrival`）不在收藏與副本組，而在到貨組 |
| W05 | 排序與連結：依第 3、4 點排序；每列連結等於 `CollectionProgress.astro` 的主要按鈕連結（中英文都測） |
| W06 | 借出：日期取最新一筆借出事件；歸還後再借出取新的那筆；沒有事件顯示「—」；天數以台北日期計算（測跨午夜）；輸出不含對象與備註 |
| W07 | 筆數：0、5、6、50、51 筆的顯示、展開與「另有 N 筆」；展開不發出新請求 |
| W08 | 失敗關閉：工作台 batch 失敗、結果不完整、逾時時兩組顯示「無法取得」且不顯示 0；概況、採購、資料維護照常；反過來概況失敗時工作台照常 |
| W09 | 讀取量（門檻依 WF4-Q370-REV 改為 30,000，見 §10.8）：合成資料「收藏 300、副本 400、組件定義 3,000、清點紀錄 6,000、卡套需求 300、借出 20、預購 15」在 Miniflare 量測首頁一次載入的 `rows_read` 總和（摘要＋工作台），列出改動前後；新版 ≤ **30,000**。另以收藏 30 筆與 300 筆比較：工作台送出的 SQL 句數相同。超過上限時停下回報，不自行改成快取 |
| W10 | 移除：首頁不再有「警示」與「待處理項目」區；BGG 失敗、卡套不足／不完整只出現在資料維護組 |
| W11 | 版面：1280 兩欄（右欄上下、下方兩組並排）、768 與 375 單欄；中英文；鍵盤 Tab 可到每一列與「顯示全部」；44px；無水平溢出；沒有 JavaScript 時可看到前 5 筆 |
| W12 | 收藏詳細頁的進度引導在改動前後輸出相同（`collection-progress-browser.mjs` 通過） |

基準：Node `--test-concurrency=4` 0 失敗（`p3-stage1` 照舊排除；Miniflare 並行 `ECONNRESET` 的檔案單獨重跑確認並列出），`npm run astro -- check` 0 錯誤。瀏覽器：新腳本、`admin-dashboard-browser.mjs`、`collection-progress-browser.mjs`。

截圖放 `docs/WF4A-screenshots/`（檔名前綴 `impl-`，不覆蓋既有比較圖）：正常資料的中文 1280、768、375，英文 1280、375；中文 1280 的「全部沒有待辦」「工作台讀取失敗」「展開後」各一張。**版面要先給使用者看截圖確認**（AGENTS.md §5 UI），確認前不提交。

### 10.6 限制

不連網、不碰正式 D1、不提交、不推送、不部署；不用 worktree、`reset`、`checkout --`、`clean`、`stash`；不讀 `.env`、`.dev.vars`、`backups/`、`*.sql` 備份；不跑 `npm run build`。`counting-mode-browser.mjs` 會覆寫 `docs/WF3B-screenshots`，本工作不需要跑；若要跑，先備份、跑完還原。

### 10.7 Codex 執行回報

2026-12-05（Asia/Taipei）。**已實作於本機，W09 未通過，工作單尚未驗收。** 依 §10.5 的停止條件保留實作供審查，停止效能修改。

- 新增 `src/lib/admin-workbench.ts`（10 句單批讀取、分組、排序與逾時失敗關閉）、`src/lib/collection-progress-links.ts`（共用動作網址）、`src/components/admin/WorkbenchCard.astro`（待辦卡和原生展開）。
- 修改 `src/lib/collection-progress.ts`（共用 SQL 產生器，工作台清點只計副本所屬收藏的組件）、`src/components/admin/CollectionProgress.astro`（改用共用網址）、`src/pages/admin/index.astro`（概況下方四組待辦）。保留 `AlertBanner.astro`、`PendingList.astro`，沒有刪除檔案。
- 新增 `tests/admin-workbench.test.ts`、`tests/admin-workbench-browser.mjs`、`tests/helpers/admin-workbench-preview.ts`，以及下列八張截圖。本文件僅補 §10.7，依 §10.4 的白名單保留獨立交接文件原狀。
- 既有測試調整逐項如下。
  - `tests/admin-dashboard.test.ts` 將中英文「待處理項目」標題預期更新成「待辦」，正常情境的可用性斷言改檢查概況和資料維護，早期 Schema 情境則將原待處理區的無法取得斷言移到資料維護。既有 R01 fixture 的複合查詢限制會使兩組新工作台讀取失敗，正常與失敗的工作台讀取由新測試的隔離 fixture 驗證。
  - `tests/admin-dashboard-browser.mjs` 將中英文標題預期更新成「待辦」，將警示文字斷言改為警示已移除，將 BGG 失敗文字與連結移到資料維護斷言，將空狀態文字改為「沒有待辦」。採購警告、概況與導覽斷言保留。
- 顯示沿用收藏清單分組名稱的 NotBGG 名稱、遊戲主名稱、收藏顯示名稱依序回退。無借出事件的副本排在有日期者之後，日期相同用副本 ID 由小到大。展開與收合使用原生 `<details>`。

#### 本機驗證

- `node --import tsx --test --test-concurrency=4 <91 個 tests/*.test.ts，排除 p3-stage1>` 的原始執行為 0 通過、91 個檔案啟動失敗。Windows 的 `os.userInfo()` 在 tsx 載入時回傳 `uv_os_get_passwd ENOMEM`。以僅在帳戶查詢失敗時提供測試用帳戶資料的暫時 preload 重跑，816 項中 814 通過、2 失敗、0 跳過。兩項失敗為 W09 超額，以及 `relation-import-plan.test.ts` 的 CLI 子程序未繼承 preload。經 `NODE_OPTIONS` 將同一 preload 傳給子程序後，單獨重跑 `node --import tsx --test tests/relation-import-plan.test.ts`，17 通過、0 失敗。全量相容性重跑未觀察到 Miniflare `ECONNRESET`。既有 `collection-progress.test.ts` 隨全量相容性重跑通過，未修改其斷言。
- `npm run astro -- check` 關閉 Astro 與 Wrangler 遙測後通過，458 個檔案，0 錯誤、0 警告、31 提示。第一次未停用 Astro 遙測的執行嘗試建立使用者目錄設定，因 `EPERM` 未進入檢查。
- `node tests/admin-workbench-browser.mjs` 通過 11 項，產出 8 張截圖。涵蓋筆數 0／5／6／50／51、無 JavaScript 的首五列與鍵盤展開、無新頁面請求、中英文桌機與手機版面，以及兩種讀取故障隔離。
- `node tests/admin-dashboard-browser.mjs <暫存輸出目錄>` 通過 7 項，暫存目錄產出 7 張既有測試截圖。
- `node tests/collection-progress-browser.mjs <暫存輸出目錄>` 通過 WF1-B 瀏覽器斷言。三支腳本均使用本機 Edge 測試模式。
- 未執行 `p3-stage1`、`npm run build`、`tests/counting-mode-browser.mjs`，均依工作單排除。驗證使用隔離合成資料，未查正式 D1、未提交、未推送、未部署。

#### W09 Miniflare 讀取量

| 收藏筆數 | 改動前（首頁摘要） | 改動後（摘要＋工作台） | 工作台 SQL 句數 |
| ---: | ---: | ---: | ---: |
| 30 | 3,780 | 8,780 | 10 |
| 300 | 14,215 | 41,560 | 10 |

300 筆情境驗證了 400 份副本、3,000 筆組件定義、6,000 筆清點紀錄、300 筆卡套需求、20 份借出副本、15 筆預購。新版工作台增加 27,345 `rows_read`，其中第 5 句的已清點讀取為 11,677。首頁合計比 20,000 上限多 21,560。W09 單獨重跑同樣失敗，未引入快取。

#### 版面審查截圖

- 中文 [1280](WF4A-screenshots/impl-zh-1280.png)、[768](WF4A-screenshots/impl-zh-768.png)、[375](WF4A-screenshots/impl-zh-375.png)
- 英文 [1280](WF4A-screenshots/impl-en-1280.png)、[375](WF4A-screenshots/impl-en-375.png)
- 中文 1280 [空狀態](WF4A-screenshots/impl-zh-1280-empty.png)、[工作台失敗](WF4A-screenshots/impl-zh-1280-failure.png)、[展開](WF4A-screenshots/impl-zh-1280-expanded.png)

### 10.8 Claude 審查（2026-12-05，第一輪）與補充（使用者授權「優化並放寬到30000」）

**審查**：W09 以外的實作與測試沒有發現實質缺陷；Claude 單獨重跑 W09，結果與 §10.7 相同（300 筆：14,215 → 41,560）。工作台 10 句在 300 筆時的 `rows_read` 依序為 1,200、1,899、3,302、4,099、11,677、900、1,499、1,500、330、939。浪費主要來自兩處：

- 第 2～8 句每句都重新以 `active`（收藏＋管理表）篩選目標收藏，每句多讀約 600 列。
- 第 5 句（已清點）以 `(collection_item_id, id) IN (組件定義)` 判斷，讀了全部組件定義加全部清點紀錄。

**決策**：DECISION_LOG WF4-Q370-REV，上限改為 **30,000**。§10.5 W09 的門檻同步改為 30,000，其餘不變。

**補充工作（`WF4A-20261205-01` 第二輪，同一授權範圍與限制）**：

1. **優化工作台查詢**，目標是在 300 筆合成資料下整頁 ≤ 30,000，並盡量壓低：
   - 工作台的子表查詢（副本、採購、組件、清點、例外、卡套需求、卡套套用）可以不再各自重篩 `active`，改為讀全部或只以簡單條件篩選，再在程式裡只保留第 1 句回傳的收藏（正式、未封存）。
   - 第 5 句改寫成以清點紀錄為起點（例如 `v2_copy_components` 只取 `checked`，關聯副本與同收藏、有 `physical_creation_token` 的組件定義，依副本分組）。沒有清點的副本不必回傳，`evaluateCollectionProgress` 對缺少的副本已以 0 計。
   - 工作台的 SQL 可以不再由 `collectionProgressSql` 的產生器產生（可留在 `admin-workbench.ts`）；**判定仍只用 `evaluateCollectionProgress()`**，W01、W03 的等價測試必須通過。若改回，`collectionProgressSql` 要與重構前**完全相同的語意**，`collection-progress.test.ts` 不改斷言。
   - 不得用快取、不得減少待辦的種類或改變收錄條件。
2. **W09 回報**：列出每一句優化前後的 `rows_read`、30 與 300 筆的總數、句數。
3. **版面小修**：1280 寬時右欄「到貨與借出」與下方「採購」「資料維護」之間不要有被拉伸的空白（右欄上下兩區緊接，左右兩欄各自依內容高度，不互相拉伸）。重拍 `impl-` 截圖。
4. 其餘照 §10.3～§10.6；回報寫入 §10.9。

後續（使用者指示「之後後續再簡化」，不在本工作命令內）：WF4-A 上線後再評估進一步簡化工作台的讀取或內容，另行規劃。

### 10.9 Codex 執行回報（第二輪）

2026-12-05（Asia/Taipei）。**已於本機實作，W09 通過修訂後的 30,000 列門檻。** 300 筆收藏的首頁讀取量為 29,271 列，較第一輪減少 12,289 列，低於上限 729 列。

- 修改 `src/lib/admin-workbench.ts`。工作台查詢移到此檔，第 1 句決定正式且未封存的收藏集合，第 2～8 句直接讀取子表，再以第 1 句的 ID 過濾結果。第 5 句按在藏副本的索引範圍計算已清點紀錄，一次建立同收藏且有實體建立 token 的定義配對集合，以免每筆清點都重查副本和定義。採此計數方式，保留每個在藏副本的零值結果。待辦判定繼續使用 `evaluateCollectionProgress()`。
- `src/lib/collection-progress.ts` 的單筆查詢還原，整份檔案與 Git HEAD 相同。`tests/collection-progress.test.ts` 未修改。
- 修改 `src/pages/admin/index.astro` 與 `src/components/admin/WorkbenchCard.astro`，讓 1280 版面的左右欄各自依照內容定高，並覆寫工作台卡片繼承的通用區塊外距。右欄兩排間距等於格線間距，已用瀏覽器斷言驗證。
- 修改 `tests/admin-workbench.test.ts` 的工作台 SQL 引用與 W09 門檻。修改 `tests/admin-workbench-browser.mjs`，加入右欄間距斷言，允許指定暫存截圖目錄。八張驗證後的 `impl-` 截圖已替換回 `docs/WF4A-screenshots/`。本文件同步修正 §10.5 殘留的舊門檻並新增本節。

#### W09 Miniflare 讀取量

使用同一組合成資料與摘要讀取基準。300 筆情境含 400 份副本、3,000 筆組件定義、6,000 筆清點紀錄、300 筆卡套需求、20 份借出副本及 15 筆預購。

| 收藏筆數 | 原始首頁摘要 | 第一輪首頁合計 | 第二輪首頁合計 | 工作台 SQL 句數（第一輪 → 第二輪） |
| ---: | ---: | ---: | ---: | ---: |
| 30 | 3,780 | 8,780 | 7,321 | 10 → 10 |
| 300 | 14,215 | 41,560 | 29,271 | 10 → 10 |

| 工作台 SQL | 30 筆第一輪 | 30 筆第二輪 | 300 筆第一輪 | 300 筆第二輪 |
| --- | ---: | ---: | ---: | ---: |
| 1 收藏 | 120 | 60 | 1,200 | 600 |
| 2 副本 | 364 | 130 | 1,899 | 400 |
| 3 採購 | 417 | 5 | 3,302 | 5 |
| 4 組件定義 | 404 | 300 | 4,099 | 3,000 |
| 5 已清點 | 2,947 | 2,739 | 11,677 | 9,479 |
| 6 不適用例外 | 90 | 1 | 900 | 1 |
| 7 卡套需求 | 149 | 30 | 1,499 | 300 |
| 8 卡套套用 | 235 | 2 | 1,500 | 2 |
| 9 預購 | 60 | 60 | 330 | 330 |
| 10 借出 | 214 | 214 | 939 | 939 |
| 工作台合計 | 5,000 | 3,541 | 27,345 | 15,056 |

#### 驗證

- `node --import tsx --test --test-concurrency=4 <91 個 tests/*.test.ts，排除 p3-stage1>` 通過 816 項，0 失敗、0 跳過，包含 W01、W03、W09 與原有 `collection-progress.test.ts`。原始 tsx 啟動探測重現 `uv_os_get_passwd ENOMEM`，因此以暫時 preload 僅在帳戶查詢出錯時提供測試用帳戶資料，並透過 `NODE_OPTIONS` 讓子程序繼承。全量執行未發生 Miniflare `ECONNRESET`。
- `npm run astro -- check` 在停用 Astro 與 Wrangler 遙測後通過，458 個檔案，0 錯誤、0 警告、31 提示。
- `node tests/admin-workbench-browser.mjs` 通過 11 項，中英文 1280 版都通過右欄間距驗證。截圖包括中文 [1280](WF4A-screenshots/impl-zh-1280.png)、[768](WF4A-screenshots/impl-zh-768.png)、[375](WF4A-screenshots/impl-zh-375.png)，英文 [1280](WF4A-screenshots/impl-en-1280.png)、[375](WF4A-screenshots/impl-en-375.png)，以及中文 1280 [空狀態](WF4A-screenshots/impl-zh-1280-empty.png)、[失敗](WF4A-screenshots/impl-zh-1280-failure.png)、[展開](WF4A-screenshots/impl-zh-1280-expanded.png)。
- `node tests/admin-dashboard-browser.mjs <暫存目錄>` 通過 7 項。`node tests/collection-progress-browser.mjs <暫存目錄>` 通過 WF1-B 瀏覽器斷言。三支腳本皆使用本機 Edge 測試模式。
- 依工作單排除 `p3-stage1`、`npm run build`、`tests/counting-mode-browser.mjs`。驗證使用本機隔離資料，未查詢正式 D1、未提交、未推送、未部署。

### 10.10 Claude 審查（2026-12-05，第二輪，本機）：通過，待使用者確認版面

- 程式：工作台 SQL 移到 `admin-workbench.ts`，子表查詢以第 1 句的收藏過濾；逐句核對與 HEAD 的 `collectionProgressSql` 語意相同（採購以「收藏＋訂單」去重、已清點只算同收藏且有 `physical_creation_token` 的定義、不適用例外與卡套套用限在藏副本）。`collection-progress.ts` 與 HEAD 相同。判定只用 `evaluateCollectionProgress()`。
- Node 全量（原 `tsx`，排除 `p3-stage1`，`--test-concurrency=4`）：816 通過、0 失敗；本機沒有出現 `uv_os_get_passwd ENOMEM`，不需要 Codex 的暫時 preload。W09：30 筆 3,780 → 7,321；300 筆 14,215 → **29,271**（上限 30,000），工作台 10 句。
- `npm run astro -- check`：0 錯誤、0 警告、31 提示。
- 瀏覽器：`admin-workbench-browser.mjs`（`WF4A_SCREENSHOT_DIR` 指向暫存目錄）11 項通過；`admin-dashboard-browser.mjs` 7 項通過；`collection-progress-browser.mjs`（`D1_A3_EDGE_LOCAL_TEST_MODE=1`）通過。輸出中的「unavailable」是 W08 等失敗注入情境的預期日誌。
- 截圖：1280 右欄空白已修；768、375 為單欄。待使用者確認版面後提交。

### 10.11 推送部署與 Claude 內建瀏覽器驗收（2026-12-06）

- 使用者授權「推送並部署」。`fc39f08` 於 2026-12-06 02:06（台北）推送，Workers Builds 自動部署 Worker `b30ed461`（02:07，流量 100%）。不需要 Migration。
- 使用者在內建瀏覽器登入 Access 後，Claude 只做讀取與點連結，沒有送出任何資料：
  - 中文 `/admin`：順序為快捷操作 → 收藏與資料概況 → 待辦；「警示」「待處理項目」已移除；無水平溢出。
  - 四組筆數：收藏與副本 256、到貨與借出 2（預購待到貨 2、借出 0）、採購 0、資料維護 0（後兩組顯示「沒有待辦」）。
  - 「顯示全部（256）」展開為 50 筆，並顯示「另有 206 筆，請從收藏清單查看」。
  - 一致性：第一筆（收藏 137）的連結 `/admin/collection/137/copies?scope=production&lang=zh-TW&add=1#add-copy` 與收藏詳細頁進度引導主要按鈕（`data-progress-primary="copy"`）完全相同。
  - 英文 375：標題 To-do、四組名稱正確，單欄、無水平溢出。小於 44px 的只有概況區既有的「View purchases」文字連結（本次未改動）。
- **觀察（待使用者決定，屬 CURRENT_TASK #50）**：正式環境 266 筆收藏中有 256 筆列為「缺副本」，因為大部分已收藏的收藏沒有建立副本紀錄（`evaluateCollectionProgress()` 對已收藏、沒有持有副本的收藏判為 `required`，收藏詳細頁也一樣）。待辦清單因此幾乎全是缺副本，其他種類的待辦會被淹沒。
