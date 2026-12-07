# 收藏套組 S2：成本與採購整合｜規劃（2026-12-07，決策已採納：SET-Q401～Q408）

> 對應 CURRENT_TASK #32。上游：[套組規劃 §5](collection-sets-plan-20261126.md)（S2＝套組小計與父層去重加總、依幣別、標示估算；收藏頁顯示所屬套組；登錄流程加「歸屬套組」）、[S1 設計](collection-sets-s1-design-20261206.md)（已上線，Worker `a9e19fab`）。
>
> 狀態：Q401～Q408 **已採納**（2026-12-07 全採 A，DECISION_LOG SET-Q401～Q408）。本文件只靜態閱讀程式碼，沒有讀正式 D1、沒有執行 SQL、沒有改程式。預期**不需要 Migration**。

## 1. 現況核對（2026-12-07，Claude 唯讀）

| # | 項目 | 結論 | 證據 |
| --- | --- | --- | --- |
| 1 | 成本的唯一身分 | `v2_purchase_allocations` 一列；歸屬到收藏或副本（二擇一），金額 `allocated_minor` | `migrations/0008_v2_purchase_costs.sql:72-84` |
| 2 | 哪些訂單計入 | 系列花費與工作台都只計 `paid`、`partially_received`、`completed`；`open`、`cancelled` 不計 | [series-spending.ts:148-156](../src/lib/series-spending.ts:148)、[admin-dashboard-summary.ts:37-42](../src/lib/admin-dashboard-summary.ts:37) |
| 3 | 副本層分攤怎麼歸回收藏 | `COALESCE(a.collection_item_id, 副本.collection_item_id)` | 同上 |
| 4 | 估算的辨識 | `allocation_method`：`weighted`＝按金額比例分攤（估算）；`manual`、`direct`＝逐筆填寫；`equal` 在資料表允許，但目前 API 只接受 `manual`／`direct`／`weighted` | `0008:79-80`、[purchase-admin.ts:115-127](../src/lib/purchase-admin.ts:115) |
| 5 | 幣別 | 依 `currency_code` 分組，系統沒有匯率 | `series-spending.ts:sumCosts` |
| 6 | 套組成員 → 收藏 | S1 已用 `game_id`（BGG 經 `v2_games.bgg_id`、NotBGG 經 `notbgg_games.game_id`）對應正式、未封存的收藏，只取「最高狀態的第一筆」與筆數 | [collection-sets.ts:21-60](../src/lib/collection-sets.ts:21) |
| 7 | 跨套組重複 | Q378：API 擋下同一身分出現在兩個未封存套組，所以父層合計時不會因成員重複而重算；仍以分攤列 id 去重作為防線 | DECISION_LOG SET-Q377～Q381 |
| 8 | 系列花費 | 收藏詳細頁「相關採購」分頁已有「系列花費合計」（Q64-REV-01、Q65）；套組小計是**另一個獨立統計**，不改系列花費 | [CollectionPurchasesPanel.astro:83-140](../src/components/admin/CollectionPurchasesPanel.astro:83) |
| 9 | 收藏詳細頁頁首 | `readCollectionHeader` 已讀出 `source_id`（`BGG:n`／`NotBGG:n`），可直接對應套組成員身分 | [collection-v2-management.ts:199-224](../src/lib/collection-v2-management.ts:199) |
| 10 | 正式資料 | 2026-12-06 S1 上線時套組 0 筆；之後是否已建立套組未讀取 | S1 設計 §12 |

## 2. S2 範圍（候選）

1. **套組頁的花費**：右側詳細區顯示「本套組」與「含子套組」兩個小計，依幣別分列，標示其中估算的金額；直屬成員列顯示各自金額。
2. **收藏詳細頁的「所屬套組」**：顯示套組路徑（例如「詭鎮奇談 › 循環一」），連到 `/admin/collection/sets?set=`。
3. **登錄流程的「歸屬套組」**：依 Q406 決定是否延後。

不做：S3 完成度、S4 版本替代、公開網站顯示（Q381）、換匯、維修等其他費用（同 Q67）。

## 3. 成本規則（候選）

- **成員 → 收藏**：該身分所有正式（`record_scope='production'`）、未封存的收藏都計入，不只 S1 顯示用的那一筆（Q401）。
- **收藏 → 分攤**：收藏層與副本層的分攤都計入；只計已付款、部分到貨、完成的訂單，和系列花費、工作台一致。
- **去重**：小計以分攤列 `id` 去重後，依幣別加總。父層「含子套組」＝整棵子樹的成員收藏，同樣去重（Q402）。
- **估算**：`weighted` 的金額另外加總，顯示為「其中估算 …」（Q403）。
- **沒有成本**：已收藏或預購中、但沒有任何分攤的成員，顯示「n 款尚未記錄成本」；願望清單與未收藏不算缺漏（Q404）。
- **訂單層未分攤的金額**：不歸屬任何收藏，不進套組小計（工作台已另列「未分攤金額」）。

## 4. 畫面（版面待比較頁確認）

依 B+ 既有結構，只加不改：

- **右側詳細區**：「已收藏 n／m」進度條下方新增「採購花費」小區，兩欄「本套組／含子套組」，每個幣別一行，例如 `TWD 12,800（其中估算 3,200）`，底下一行「2 款尚未記錄成本」。沒有任何成本時顯示「尚未記錄採購成本」。
- **成員列**：狀態標籤右側顯示金額（多幣別時以「・」分隔）；沒有成本時不顯示數字。
- **手機**：小區改為上下排列；成員列金額換到第二行。
- **收藏詳細頁**：頁首資訊列（或「相關採購」分頁頂端，依 Q405）顯示「所屬套組：系列 › 循環」連結；不屬於任何套組時不顯示。
- 依 AGENTS.md，版面要先做比較頁給使用者確認，再寫工作命令。

## 5. 讀取量

- 套組頁：在 S1 既有的兩個查詢之外加一個成本查詢（成員 → 收藏 → 分攤 → 訂單，依分攤列輸出 id、幣別、金額、方式），在伺服器端組合各套組與子樹的小計。S1 實測 50 套組、500 成員、300 收藏為 5,498 列；成本查詢預估再加數千列（依分攤筆數），遠低於 30,000 上限。實作時要以合成資料實測並回報。
- 收藏詳細頁：加一個依身分查所屬套組與祖先的小查詢（最多 3 層），預估數十列。
- 正式環境的分攤筆數本規劃**沒有讀取**；如需估算，可另行授權一次唯讀 `COUNT(*)`。

## 6. 待決問題

| 編號 | 問題 | A | B | 建議 |
| --- | --- | --- | --- | --- |
| Q401 | 成員對應哪些收藏的成本 | 該身分所有正式、未封存的收藏（含已售出、已送出的收藏，錢已經花了） | 只計狀態為已收藏、預購中的收藏 | **A**：小計回答「這個套組花了多少」；已售出的成本仍是實際支出。售出收入不在系統內，不扣除 |
| Q402 | 父層合計 | 本套組與含子套組分開顯示，含子套組以分攤列去重 | 只顯示含子套組一個數字 | **A**：兩個數字都有用（例如循環本身 vs 整個系列），去重已確認可行 |
| Q403 | 估算怎麼標示 | `weighted` 金額另行加總，顯示「其中估算 …」 | 不標示 | **A**：S1 規劃 §1 已決定要標示；資料已有 `allocation_method` |
| Q404 | 「尚未記錄成本」算哪些 | 已收藏、預購中但沒有任何分攤的成員 | 所有沒有分攤的成員（含願望清單、未收藏） | **A**：沒買的本來就沒有成本，不算缺漏 |
| Q405 | 收藏詳細頁「所屬套組」放哪裡 | 頁首資訊列，所有分頁都看得到 | 只放在「相關採購」分頁頂端 | **A**：套組是收藏組織資訊，不只和採購有關；版面依比較頁確認 |
| Q406 | 登錄流程（WF2）加「歸屬套組」 | **S2 不做**，之後依實際使用情況另議；目前在套組頁加成員即可 | S2 一併做（WF2 單項、一次登錄都加選項） | **A**：WF2 已上線穩定，加入選項會碰到登錄的原子寫入（要跨收藏與套組兩個模組），風險和工作量都比 S2 本身大 |
| Q407 | 能不能從收藏詳細頁直接加入或移出套組 | 不能，只顯示連結；增減成員一律在套組頁 | 可以 | **A**：S2 維持純讀取、不需要新的寫入路徑 |
| Q408 | 版面 | Claude 依決策做比較頁（2 個方案），使用者選定後寫工作命令 | 直接寫工作命令 | **A**：依 AGENTS.md 的 Admin UI 規則 |

## 7. 決策後的下一步

1. 依 Q401～Q408 做版面比較頁（`docs/UI/SET-S2-layout-options.html`），使用者選定。
2. 寫 S2 工作命令（`src/lib/collection-sets.ts` 讀取加成本、收藏頁頭部查詢、`sets.astro`／`CollectionSetTree.astro`、收藏詳細頁、測試與截圖），本機實作與驗證。
3. 照慣例：Claude 審查 → 使用者確認截圖 → 提交 → 推送部署（另需授權）→ 內建瀏覽器驗收。沒有 Migration。

## 8. 版面比較頁（2026-12-07，Q408）

[docs/UI/SET-S2-layout-options.html](UI/SET-S2-layout-options.html)，以 S1 的 B+ 為底，只加 S2 的部分；資料是模擬的。

- **A 獨立花費區＋成員金額**：「已收藏」下方另開「採購花費」一區，「本套組」與「含子套組」並排、每個幣別一行，標示其中估算；底下「n 款已收藏但尚未記錄成本」。子套組卡片與直屬成員列直接顯示金額。
- **B 併入統計卡＋明細收合**：花費併進「已收藏」同一張統計卡，只顯示含子套組合計；本套組、估算與缺成本名單收在「花費明細」（預設收合）。子套組卡片與成員列不顯示金額，維持 S1 樣子。
- **收藏詳細頁頁首**（兩案共用，Q405、Q407）：標題下方一行「所屬套組：系列 › 循環」連結；不屬於任何套組時不顯示。
- 內建瀏覽器檢查：1280 與 375 兩種寬度、A／B 兩案都沒有水平溢出。
- **2026-12-07 使用者選定 A**（DECISION_LOG SET-Q409）。

## 9. 工作命令 `SET-S2-20261207-01`（候選，待授權本機實作）

### 9.1 目標

依 §3 與 SET-Q401～Q409 實作 S2：套組頁採購花費（版面 A）與收藏詳細頁「所屬套組」。**只在本機實作與驗證**；不需要 Migration，不碰正式 D1，不部署，不提交。

### 9.2 規格

**A. 套組花費 `src/lib/collection-sets.ts`**

1. `readCollectionSets` 的同一個 `db.batch` 加第三個查詢，成員篩選條件與 S1 的 `visible` 相同（含 `?archived=1` 的已封存套組）。對每個成員，取該身分（`game_id`）**所有**正式（`record_scope='production'`）、管理列未封存的收藏（Q401：不論 `acquisition_status`，已售出、已送出也計入），再取分攤：`COALESCE(a.collection_item_id, 副本.collection_item_id)` 落在這些收藏，且訂單狀態為 `paid`／`partially_received`／`completed`。輸出每列：`member_id`、`allocation_id`、`currency_code`、`allocated_minor`、`allocation_method`。訂單狀態條件與 `series-spending.ts` 的 `costQuery` 一致，並在註解寫明要和 `readPurchases` 同步。
2. 在伺服器端組合（不在 SQL 裡加總，避免重複列）：
   - **成員**：依幣別加總，回傳 `costs: {currency, amount, estimated}[]`（`estimated` 為 `allocation_method='weighted'` 的部分）。
   - **套組 `directCosts`／`subtreeCosts`**：先把直屬成員或子樹成員的分攤列以 `allocation_id` 去重，再依幣別加總（Q402）。子樹範圍與 S1 `subtree()` 相同。
   - **缺成本 `directMissing`／`subtreeMissing`**：狀態為已收藏或預購中、但沒有任何分攤列的成員，以身分去重計數（Q404）。
   - 金額以 `BigInt` 累加，超過安全整數時拋出（同 `series-spending.ts` 的 `exact`）。幣別依字母排序。
3. 讀取失敗沿用 S1：拋出，頁面顯示 503，不顯示部分資料。

**B. 所屬套組路徑**

4. 新增 `readCollectionSetPaths(db, collectionId)`（放在 `collection-sets.ts`）：由收藏的 `game_id` 對應 BGG／NotBGG 身分，找出未封存套組中的未封存成員，回傳每一筆的祖先路徑 `[{id, name}]`（由最上層到所屬套組，最多 3 層；祖先也要未封存）。資料表允許多筆（Q378 只在 API 擋），多筆時全部回傳，依路徑名稱排序。收藏不是正式範圍時回傳空陣列。
5. **不改** `readCollectionHeader` 的查詢與回傳格式。`[id].astro`（經 `CollectionAdmin.astro`）、`copies.astro`、`components.astro`、`purchases.astro`、`sleeves.astro` 各自呼叫 `readCollectionSetPaths`，把結果以新的可選 prop `setPaths` 傳給 `CollectionDetailHeader.astro`。
6. 讀取失敗時，頁首這一行顯示「所屬套組：無法取得」，並記一行去敏紀錄。頁面其餘部分照常顯示，因為這一行只是導覽資訊。不屬於任何套組時整行不顯示。
7. 換對應遊戲（relink）後，頁首由 controller 就地更新，所屬套組不會跟著更新，要重新載入後才會正確。可以接受，但要在 §10 回報中註明；不要為此修改 relink 的 API。

**C. 畫面（版面 A，依 [比較頁](UI/SET-S2-layout-options.html)）**

8. `sets.astro` 詳細區：在 `.set-stats` 之後新增「採購花費」一區，包含：
   - 說明「只計已付款、部分到貨、完成的訂單」；
   - 「本套組（直屬 n 項）」與「含子套組（n 項）」兩欄，每個幣別一行，格式為 `TWD 12,800` 加上「其中估算 3,200」（估算為 0 時不顯示）；
   - 缺成本時顯示「⚠ n 款已收藏或預購中，但尚未記錄成本」（Q404 含預購，所以比比較頁的「已收藏但…」多寫「或預購中」）。
   - 沒有任何金額時顯示「尚未記錄採購成本」。
9. 子套組卡片：第三行顯示子樹花費，例如 `TWD 8,400・USD 45`；沒有金額時不顯示這一行。
10. 直屬成員列：狀態標籤左側加一欄金額（多幣別以「・」分隔；沒有金額顯示「—」）。手機寬度（<768px）時金額換到第二行。既有的狀態篩選與「⋯」選單不變。
11. 金額格式：整數千分位；小數位依幣別（沿用既有採購頁的金額格式函式，若沒有共用函式，回報後再決定，不要自行新增匯率或換算）。
12. `CollectionDetailHeader.astro`：標題資訊之下加一行「所屬套組」，路徑各段連到 `/admin/collection/sets?set={id}&lang=`，以「›」分隔，最後一段加粗。
13. 中英文（`?lang=en`）都要有。英文文案：`Purchase spending`、`This set`、`Including child sets`、`of which estimated`、`n owned or preordered without recorded costs`、`No purchase costs recorded`、`Sets`。
14. 不改套組的寫入 API、controller、左側導覽樹、S1 的其他畫面與文案。

**D. 測試**

15. `tests/collection-sets.test.ts` 新增：
    - 訂單狀態：`open`、`cancelled` 不計；
    - 收藏層與副本層的分攤都計入；
    - 已售出的收藏計入（Q401）；測試範圍、已封存的收藏不計；
    - 直接在資料庫插入同一身分屬於父子兩個套組的資料，確認含子套組以 `allocation_id` 去重；
    - `weighted` 計入估算；多幣別分開；
    - 缺成本只計已收藏、預購中（Q404）；
    - 金額超過安全整數時拋出；
    - `readCollectionSetPaths`：路徑順序、多筆、已封存套組或成員不計、祖先已封存不計、測試範圍回傳空陣列。
16. 讀取量：沿用 S1 合成資料（50 套組、500 成員、300 收藏），再加 600 筆分攤（含副本層），實測套組頁 GET 的 `rows_read` 並回報，必須低於 30,000。收藏頁的路徑查詢也要實測。
17. `tests/collection-sets-browser.mjs` 擴充：
    - 桌面 1440 與 375 中英文的花費區截圖；
    - 375 寬度無水平溢出；
    - 收藏詳細頁頁首「所屬套組」連結可以導到正確的 `?set=`；
    - 截圖存到 `docs/SET-S2-screenshots/`。
18. 既有測試（含 `admin-collection-detail.test.ts`、`admin-collection-detail-browser.mjs`、側欄腳本）全部通過；Node 全量、`npm run astro -- check` 0 錯誤。

### 9.3 允許修改

- `src/lib/collection-sets.ts`
- `src/pages/admin/collection/sets.astro`
- `src/components/admin/CollectionDetailHeader.astro`
- `src/components/CollectionAdmin.astro`（只傳 prop）
- `src/pages/admin/collection/[id].astro`，以及 `[id]/copies.astro`、`components.astro`、`purchases.astro`、`sleeves.astro`（只加讀取與傳 prop）
- `tests/collection-sets.test.ts`、`tests/collection-sets-browser.mjs`、與頁首有關的既有測試斷言
- 新增 `docs/SET-S2-screenshots/`
- 本文件 §10 以後（回報）

### 9.4 驗收

| 編號 | 條件 |
| --- | --- |
| S2-01 | 成本規則符合 §3、Q401～Q404：訂單狀態、收藏與副本分攤、已售出計入、測試與封存不計 |
| S2-02 | 本套組與含子套組各自以分攤列去重；多幣別分開；估算正確 |
| S2-03 | 缺成本計數只含已收藏、預購中，以身分去重 |
| S2-04 | 收藏頁首所屬套組路徑正確，連結到 `?set=`；不屬於任何套組時不顯示；讀取失敗時顯示「無法取得」且頁面照常 |
| S2-05 | 版面符合比較頁 A；桌面與 375 中英文截圖；375 無水平溢出 |
| S2-06 | 讀取量實測回報，套組頁低於 30,000 列 |
| S2-07 | 收藏、副本、採購、分攤、套組各表在測試前後不變（純讀取） |
| S2-08 | Node 全量測試通過；`astro check` 0 錯誤 |
| S2-09 | 沒有修改 9.3 以外的檔案 |

### 9.5 限制

- 不連網；不碰正式 D1／R2；沒有 Migration；不部署；不提交。
- 不改寫入 API、系列花費、工作台、公開網站。
- 照慣例：Claude 審查並重跑 → 使用者確認截圖 → 提交 → 推送部署（另需授權）→ 內建瀏覽器驗收。

## 10. 實作回報（2026-12-07，Claude 本機實作，SET-S2-AUTH）

### 10.1 檔案

| 變更 | 檔案與摘要 |
| --- | --- |
| 修改 | [src/lib/collection-sets.ts](../src/lib/collection-sets.ts)：`readCollectionSets` 的 batch 加第三個成本查詢；伺服器端以分攤列 id 去重後依幣別加總，回傳成員 `costs`、套組 `directSpending`／`subtreeSpending`（`costs`、`missing`）。新增 `readCollectionSetPaths`、`loadCollectionSetPaths`（失敗回 `null` 並記去敏紀錄）。 |
| 修改 | [src/pages/admin/collection/sets.astro](../src/pages/admin/collection/sets.astro)：版面 A 的「採購花費」區、子套組卡片金額、成員金額欄；金額格式與工作台採購卡相同（依幣別小數位、以整數精確輸出）。 |
| 修改 | [src/components/admin/CollectionDetailHeader.astro](../src/components/admin/CollectionDetailHeader.astro)：新增可選 prop `setPaths`，標題資訊下方顯示「所屬套組」路徑連結；`null` 顯示「無法取得」。 |
| 修改 | [CollectionAdmin.astro](../src/components/CollectionAdmin.astro) 只傳 prop；[[id].astro](../src/pages/admin/collection/[id].astro) 與 `[id]/` 下的 `copies`、`components`、`purchases`、`sleeves` 只加讀取與傳 prop。 |
| 修改 | [tests/collection-sets.test.ts](../tests/collection-sets.test.ts)：新增 S2-01～S2-04 兩項測試；S09 讀取量加入 300 個副本與 600 筆分攤，並量測頁首路徑查詢。 |
| 修改 | [tests/collection-sets-browser.mjs](../tests/collection-sets-browser.mjs)：種入採購資料；四種畫面都檢查花費區文字；新增收藏頁首的路徑、連結、觸控高度與截圖。 |
| 新增 | [docs/SET-S2-screenshots/](SET-S2-screenshots/) 六張截圖（套組頁 1440／375 中英文、收藏頁首 1440 中文與 375 英文）。 |

沒有 Migration；沒有修改寫入 API、系列花費、工作台與公開網站。

### 10.2 實作中的決定

1. **查詢計畫**：成本查詢第一版讓 SQLite 自選順序，副本分支變成「每個成員掃一遍所有已付款訂單的分攤」，合成資料讀 665,698 列。改用 `CROSS JOIN` 固定「成員 → 收藏 → 副本 → 分攤 → 訂單」順序，每一步都走索引，降到 6,795 列。
2. **頁首路徑查詢**：成員表沒有「身分在前」的索引（0033 只有 `(set_id, 身分)` 的部分唯一索引），直接以身分查會掃整個成員表（500 成員讀 503 列）。改為逐一套組探查部分唯一索引，讀取量隨套組數而不是成員數成長（51 個套組讀 57 列）。§5 原估「數十列」在套組數多時會略高，仍遠低於上限；如果以後套組數到上千，再考慮以 Migration 加索引。
3. **金額格式**：工作台的格式函式是 `admin/index.astro` 內的區域函式，不在允許修改範圍，所以在 `sets.astro` 依同一寫法另寫一份並加註解；兩處日後應抽成共用函式。
4. **缺成本文案**：依 §9.2 第 8 點改為「n 款已收藏或預購中，但尚未記錄成本」。
5. **桌面成員列**：金額欄固定寬度上限 `10rem`，避免各列金額長短不同讓類型欄錯位；手機版金額固定在名稱下的第二行，類型、狀態、選單在第三行。
6. **換對應遊戲後**：頁首的「所屬套組」不會就地更新，要重新載入才會正確（§9.2 第 7 點）。

### 10.3 驗收對照

| 編號 | 狀態 | 證據 |
| --- | --- | --- |
| S2-01 | 已驗證 | `S2-01/02/03` 測試：`open`、`cancelled` 不計；收藏層與副本層都計入；已售出計入；測試範圍、已封存收藏不計 |
| S2-02 | 已驗證 | 同上：父子兩個套組放同一身分時，含子套組只算一次；`weighted` 計入估算；TWD／USD 分開；安全整數溢位時拋出 |
| S2-03 | 已驗證 | 同上：已收藏、預購中沒有分攤才算缺；願望清單不算 |
| S2-04 | 已驗證 | `S2-04` 測試（三層路徑、多筆排序、NotBGG、封存套組與成員不計、測試範圍、讀取失敗回 `null` 並記 `Collection set paths unavailable`）；瀏覽器腳本確認連結 `?set=`、44px 觸控高度、點擊後開到對應套組 |
| S2-05 | 已驗證 | 瀏覽器腳本 1440／375 中英文四種畫面的花費文字斷言、無水平溢出、觸控高度、對比；截圖見 §10.1 |
| S2-06 | 已驗證 | 套組頁 GET：100＋5,398＋6,795＝**12,293 列**（50 套組、500 成員、300 收藏、300 副本、600 分攤）；頁首路徑查詢 **57 列** |
| S2-07 | 已驗證 | `S2-01/02/03` 測試讀取前後分攤筆數不變；成本與路徑讀取都只有 SELECT |
| S2-08 | 已驗證 | 見 §10.4 |
| S2-09 | 已驗證 | `git status` 的變更都在 §9.3 範圍內（另有本輪的 DECISION_LOG、CURRENT_TASK 與本文件） |

### 10.4 測試紀錄

- Node 全量（並行度 4，排除 `p3-stage1`）：**835／835 通過**，0 失敗。
- `npm run astro -- check`：472 個檔案，0 錯誤、0 警告、31 個提示。
- `tests/collection-sets-browser.mjs`：全部 PASS（S1 既有項目＋S2 花費與頁首）。
- `tests/admin-collection-detail-browser.mjs`：74 項通過（頁首改動不影響既有收藏詳細頁）。
- `tests/admin-shell-browser.mjs`：9 項通過（含 16 組 WCAG AA 對比）。
- 尚未做：使用者確認截圖、提交、推送部署、正式環境驗收。

## 11. 版面修正 SET-S2-R1（2026-12-07，Claude 本機實作，SET-Q410）

依使用者提供的設計審查與設計整合包（候選版 HTML／PNG）修改。成本規則、資料契約、寫入 API 都不變；沒有 Migration。

### 11.1 修改項目

| 編號 | 狀態 | 實作 |
| --- | --- | --- |
| R1-01 | 已實作、已驗證 | 桌面左欄「套組目錄」寬 `clamp(16.25rem, 22vw, 18.75rem)`（260～300px），黏在畫面上並可獨立捲動；搜尋框與「全部展開／全部收合」 |
| R1-02 | 已實作、已驗證 | 目錄每列有套組圖示、名稱靠左、`已收藏/總數`；選取列有底色；箭頭只展開收合，名稱才切換；葉節點保留箭頭位置讓名稱對齊 |
| R1-03 | 已實作、已驗證 | 頁名與 `<title>` 改「收藏套組管理」／Collection set management；側欄項目名稱不變 |
| R1-04 | 已實作、已驗證 | 套組資訊區：麵包屑、名稱、編輯、⋯；「第 n 層 · x 個子套組 · y 個直屬成員」；三格數字（已收藏、預購中、願望清單）＋收藏進度百分比 |
| R1-05 | 已實作、已驗證 | 花費兩卡改「直屬成員花費（本套組 · n 項）」「整個套組花費（含子套組 · n 項）」；幣別靠左、金額靠右；其中估算在下方；「計算說明」可展開 |
| R1-06 | 已實作、已驗證 | 子套組改摘要卡：整卡是連結、不加底線；層級、已收藏比例、進度條、採購花費 |
| R1-07 | 已實作、已驗證 | 桌面成員改有表頭的表格（桌遊名稱／類型／採購花費／狀態／操作）；1100px 以下隱藏類型欄、改寫在名稱下 |
| R1-08 | 已實作、已驗證 | 767px 以下：麵包屑與名稱合併；「切換套組」開底部滑出面板（`dialog`，點背景或關閉鈕關閉）；成員緊湊兩行 |
| R1-09 | 已實作、已驗證 | 收藏詳細頁「所屬套組」改為區塊，每條路徑一列、每層可點，最後一層標 `aria-current` |
| R1-10 | 已實作、已驗證 | 「從套組移除」確認：「要從此套組移除這個成員嗎？只會移除套組關係，不會刪除收藏、副本或採購紀錄。」 |
| R1-11 | 已核對、已實作 | 成員小封面：BGG 成員用既有靜態資料／`bgg_games` 快取的 `thumbnail`（沒有才用 `image`），NotBGG 成員用 `notbgg_games` 的 `thumbnail_url`／`image_url`（原本成員查詢就已讀取這列，沒有多讀）。網址經 `safeImage` 過濾；延遲載入；載入失敗由 controller 移除圖片、留下盒子圖示。不呼叫 BGG API，讀取量不變 |
| R1-12 | 只核對 | 見 §11.2 |
| R1-13、R1-14 | 另案 | 本輪不處理 |

### 11.2 R1-12 核對：換對應遊戲後「所屬套組」不會更新

`src/lib/collection-relink-controller.ts` 成功後只用 API 回傳的 `result.header` 就地更新標題資訊，沒有路徑資料，所以「所屬套組」區塊會停在舊遊戲的路徑，要重新載入才正確。可選做法（都是候選，未實作）：

- **a. 換遊戲 API 回傳加 `setPaths`，controller 重畫該區塊**：體驗最好；要改 API 回傳格式（介面契約），換遊戲多讀約數十列。
- **b. 換遊戲成功後重新載入頁面**：改動最小、不動 API；會失去目前的捲動位置與成功提示（要改成載入後顯示）。
- **c. 新增唯讀 GET 端點，成功後再抓一次路徑**：不動既有 API；多一個端點和一次請求。

建議 b（最小變更）；若之後要保留提示與捲動位置再改 a。

### 11.3 驗證

- 讀取量不變：套組頁 GET **12,293 列**、頁首路徑 **57 列**（`collection-sets.test.ts` 的 S09 量測）。
- `tests/collection-sets-browser.mjs` 全部 PASS：1440／1280／1024／390／375／320 × 中英文共 12 種畫面（花費文字、金額靠右、成員金額、子套組金額、無水平溢出、觸控高度、對比）；375 開底部面板、搜尋、點選子套組；80 字長名稱＋沒有子套組、沒有成員的空狀態（1440、320）；多幣別（TWD＋USD）；封存套組隱藏與還原；收藏頁首在有套組、沒有套組兩種收藏的顯示與連結。
- Node 全量 **835／835**；`astro check` 0 錯誤、0 警告；`admin-collection-detail-browser.mjs` 74 項通過；`admin-shell-browser.mjs` 9 項通過。
- 截圖：[SET-S2-screenshots](SET-S2-screenshots/) 共 18 張（取代 §10.1 的六張）。
- 2026-12-07 使用者確認版面，本機提交。尚未做：推送部署、正式環境驗收。

### 11.4 部署與正式驗收（2026-12-07）

- 使用者授權「推送部署」：`main` 推送 `c113858..9dc10eb`，部署 Worker `0fd75604`（2026-12-07 16:25 Asia/Taipei）。
- Claude 以內建瀏覽器唯讀驗收（使用者登入），沒有寫入：
  - 套組頁中文 1440：標題「收藏套組管理」，正式環境目前**沒有任何套組**，顯示空狀態「目前沒有套組。請先新增套組。」，沒有水平溢出。
  - 「顯示封存」：顯示「沒有已封存套組。」。
  - 英文 1440：「Collection set management」與英文空狀態；英文 320：標題兩行、按鈕不斷字、寬度 320／320 沒有溢出。
  - 收藏詳細頁（#265）頁首：不屬於任何套組，「所屬套組」區塊不顯示，也沒有出現「無法取得」（路徑查詢成功）。
- 正式環境沒有套組資料，花費卡、子套組卡、成員表、底部切換面板與頁首路徑連結**無法在正式環境驗收**；這些已由本機合成資料的瀏覽器腳本驗證（§11.3）。使用者建立第一個套組後可再看一次。

### 11.5 R1-12 就地更新（2026-12-07，SET-Q411，Claude 本機實作）

使用者採用做法 a。

| 變更 | 檔案與摘要 |
| --- | --- |
| 修改 | [src/lib/collection-v2-management.ts](../src/lib/collection-v2-management.ts)：`relink` 回傳新增 `setPaths`（提交後以 `loadCollectionSetPaths` 讀取；`null` 讀取失敗、`[]` 不屬於套組、測試範圍一律 `[]`；重送同一請求也回目前路徑）。原有欄位不變。 |
| 修改 | [src/components/admin/CollectionDetailHeader.astro](../src/components/admin/CollectionDetailHeader.astro)：有讀路徑的頁面一律輸出「所屬套組」區塊，不屬於套組時 `hidden`；加上分隔符號樣板，供前端重畫。 |
| 修改 | [src/lib/collection-relink-controller.ts](../src/lib/collection-relink-controller.ts)：成功後依 `result.setPaths` 就地重畫（名稱只用 `textContent`），不重新載入。 |
| 修改 | [tests/collection-sets.test.ts](../tests/collection-sets.test.ts)：新增「換遊戲回傳新遊戲的套組路徑、重送也一樣」；[tests/collection-game-relink.test.ts](../tests/collection-game-relink.test.ts)：測試範圍回 `[]`。 |
| 修改 | [tests/collection-sets-browser.mjs](../tests/collection-sets-browser.mjs)：頁首頁面載入真正的換遊戲 controller；沒有套組時區塊隱藏；實際換遊戲後同一頁面直接顯示新路徑與連結。 |

**介面契約**：API 只新增欄位；呼叫端只有換遊戲彈出視窗的 controller（收藏基本資料頁與其他分頁共用）。換遊戲多一次路徑查詢（逐套組探查索引，51 個套組約 57 列）。沒有 Migration。

**驗證**
- `collection-sets.test.ts`、`collection-game-relink.test.ts`：9 項通過。
- `tests/collection-sets-browser.mjs`：全部 PASS，含新項目「relink redraws the header set paths in place」。
- `npm run astro -- check`：0 錯誤、0 警告。
- `tests/admin-collection-detail-browser.mjs`（一般模式）：74 項通過。
- Node 全量 836 項：第二次 835 通過、1 項失敗（`public-read-budget.test.ts`，本機連線 `ECONNRESET`）；該檔單獨重跑通過。第一次另有 `notbgg-link.test.ts` 一項失敗，單獨重跑也通過。兩者只涉及公開頁與 NotBGG 連結，與本次修改無關，屬並行時的不穩定。
- **既有問題（非本次造成）**：`admin-collection-detail-browser.mjs --relink` 在第 363 行失敗（送出換遊戲請求等待中按 Esc，彈出視窗沒有保持開啟）。以已提交版本 `06fcca9` 在暫時工作區重跑，同一行同樣失敗，已確認為既有問題，另案處理。
- 2026-12-07 使用者確認後本機提交。尚未做：推送部署、正式驗收。

**部署與正式驗收（2026-12-07）**：使用者授權「推送部署」，`main` 推送 `9dc10eb..104521e`，部署 Worker `d7a54b0d`（2026-12-07 17:18 Asia/Taipei）。Claude 以內建瀏覽器唯讀驗收（使用者登入），沒有寫入：
- 收藏 #265 基本資料頁（中文 1440）與副本頁（英文）：「所屬套組」區塊有輸出、狀態 `ready`、因不屬於套組而隱藏，沒有「無法取得」，沒有水平溢出。
- 換遊戲彈出視窗：開啟、英文名稱搜尋（Cthulhu）有結果、預覽顯示「配件 → 本體」且須勾選才可確認；以「關閉」取消，沒有更換。
- 套組頁 375 寬：空狀態正常，沒有溢出。
- 正式環境沒有套組，且驗收不做寫入，「換遊戲後區塊就地出現」無法在正式環境實測，已由本機瀏覽器腳本驗證。
