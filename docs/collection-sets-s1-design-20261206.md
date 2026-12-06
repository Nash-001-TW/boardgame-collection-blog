# 收藏套組 S1：階層與歸屬｜設計（2026-12-06，決策已採納：SET-Q377～Q382；版面 B+）

> 對應 CURRENT_TASK #32。上游規劃：[collection-sets-plan-20261126.md](collection-sets-plan-20261126.md)（SET-Q104～Q106、Q108、Q109 已採納；Q107 未決）。本文件只做靜態閱讀，沒有讀正式資料、沒有執行 SQL。**需要 Migration（候選 0033）**；版面要先做比較頁給使用者確認（Q109）。

## 1. 規劃之後的現況核對（2026-12-06，Claude 唯讀）

| # | 項目 | 結論 | 證據 |
| --- | --- | --- | --- |
| 1 | 最新 Migration | 0032（`copy_inventory_events`）；S1 會是 **0033** | `migrations/` |
| 2 | 遊戲身分的驗證方式 | BGG：靜態資料 `getGames()` 或 `bgg_games` 同步快取（`readSyncedBggGame`）；NotBGG：`notbgg_games.seq` 且未封存。BGG 靜態資料不在 D1，**資料庫無法單獨驗證 BGG 身分**，要由 API 驗證 | [collection-v2-management.ts:698-700](../src/lib/collection-v2-management.ts:698) |
| 3 | 未收藏的遊戲在 D1 有沒有列 | `v2_games` 只在建立收藏時寫入，所以成員**不能**以 `v2_games.id` 當外鍵，要直接存 `bgg_id`／`notbgg_seq` | 同上；`0007` |
| 4 | 「是否已收藏」怎麼推導 | `v2_collection_items.acquisition_status`（owned／preordered／wishlist…）＋ `record_scope='production'` ＋ `v2_collection_management.archived_at IS NULL`，經 `game_id → v2_games.bgg_id` 或 `notbgg_games.game_id` 對應 | `0007:38-50`、`0013`、`0015:53` |
| 5 | 防循環寫法 | 0022 已有遞迴 CTE 觸發器 `RAISE(ABORT,'RELATION_CYCLE')`，可沿用寫法 | `0022:20-47` |
| 6 | 寫入慣例 | `Idempotency-Key` 標頭 ＋ `request_key UNIQUE`／`request_hash` ＋ 每筆 `revision` 遞增 ＋ 不可修改的事件表 | `0015:53-70`、`0028`、`0032` |
| 7 | 遊戲搜尋 | 已有 `game-picker-controller.ts`（呼叫 `/api/admin/collection/search`），可搜尋未收藏的 BGG／NotBGG 遊戲；新增成員可沿用 | [game-picker-controller.ts](../src/lib/game-picker-controller.ts) |
| 8 | 側欄 | `adminNavigation` 的「收藏」群組目前有 6 項；WF4-B 導覽整理尚未決定（Q371），S1 只依 Q109 加一項，不重排 | [admin-shell-controller.ts](../src/lib/admin-shell-controller.ts) |
| 9 | #31 套組精靈 | 已由操作流程第二批（WF2-A～C）取代並完成；規劃 §6 的「精靈加歸屬套組」改為 S2 再評估是否在 WF2 登錄流程加選項 | CURRENT_TASK #31 |

## 2. 資料模型（Migration 0033 候選）

### 2.1 `v2_collection_sets`

| 欄位 | 說明 |
| --- | --- |
| `id` | INTEGER PK AUTOINCREMENT |
| `parent_set_id` | 可空；REFERENCES `v2_collection_sets(id)` ON DELETE RESTRICT；最上層為 NULL |
| `depth` | 1～3，由觸發器檢查「父層 depth＋1」，不由 API 自行計算 |
| `name` | 去頭尾空白後 1～80 字 |
| `notes` | 可空，最多 2,000 字 |
| `sort_order` | INTEGER，同一父層內排序 |
| `revision` | 從 1 起，每次修改＋1（樂觀併發） |
| `archived_at` | 可空；封存不刪除 |
| `created_at`、`updated_at` | 時間 |

觸發器（INSERT／UPDATE）：

- **深度**：父層必須存在、未封存，且 `depth = 父層 depth + 1 ≤ 3`；移動時整個子樹的最大深度也不能超過 3。
- **防循環**：移動時，新父層不能是自己或自己的後代（遞迴 CTE，同 0022 寫法）。
- **封存**：依 Q377。

### 2.2 `v2_collection_set_members`

| 欄位 | 說明 |
| --- | --- |
| `id` | INTEGER PK |
| `set_id` | REFERENCES `v2_collection_sets(id)` |
| `bgg_id`、`notbgg_seq` | **恰好一個**非空（CHECK）；遊戲身分，和 #30 規則一致 |
| `sort_order` | 套組內排序 |
| `archived_at` | 移除成員＝封存，不刪除 |
| `created_at` | 時間 |

- 部分唯一索引：同一套組內，同一身分只能有一筆未封存的成員。
- 觸發器：`notbgg_seq` 必須對應未封存的 `notbgg_games`；所屬套組必須未封存。BGG 身分由 API 驗證（§1 第 2 項）。
- 跨套組重複：依 Q378。
- **不存**「是否已收藏」、成本、角色（必要／選購是 S3）。

### 2.3 `v2_collection_set_events`（不可修改的稽核）

`set_id`、`revision`、`operation`（create／update／move／archive／restore／member_add／member_remove／member_reorder）、`actor`、`occurred_at`、`request_key UNIQUE`、`request_hash`；禁止 UPDATE／DELETE（同 0028）。成員異動也會讓所屬套組的 `revision`＋1，所以一個套組的所有變更都有順序，也能擋下兩個分頁同時編輯。

### 2.4 不動的部分

收藏、副本、採購、分攤、收藏關係（含 `bundle_contains`、Q64／Q65）、實體清點、卡套規則都不改。封存或移除套組**不會**影響任何收藏或採購。

## 3. API（候選）

`/api/admin/collection-sets`，沿用既有 Admin 授權（Access JWT、同源、輸入與限流），所有寫入都要 `Idempotency-Key` 與目前的 `revision`。

| 方法 | 用途 |
| --- | --- |
| GET | 整棵樹（未封存；`?archived=1` 含已封存）＋各成員的名稱、類型、身分與推導出的收藏狀態 |
| POST | 建立套組（名稱、父層、備註） |
| PATCH `/{id}` | 改名／備註、移動父層、調整排序、封存、還原 |
| POST `/{id}/members` | 加入成員（遊戲身分；API 驗證身分存在） |
| PATCH `/{id}/members` | 移除成員、調整成員排序 |

錯誤碼沿用既有格式；觸發器錯誤（`SET_CYCLE`、`SET_DEPTH`、`SET_PARENT_ARCHIVED`、`SET_MEMBER_DUPLICATE`…）轉成 409，revision 不符回 409 `REVISION_CONFLICT`。

讀取量：一次 GET 讀全部套組與成員，加上依成員身分對應收藏狀態；以 50 個套組、500 個成員估算約數千列，遠低於工作台的 30,000 上限。Codex 實作時要實測並回報。

## 4. 畫面（S1 範圍，版面待比較頁確認）

- 新頁 `/admin/collection/sets`，側欄「收藏」群組新增「收藏套組」（Q109）。
- 樹狀列表：每個套組可展開或收合，顯示名稱、成員數、已收藏數（例如「5／7 已收藏」，只是計數，不是 S3 的完成度）。
- 成員列：遊戲名稱、類型、收藏狀態標籤（依 Q379），已有收藏時連到收藏詳細頁。
- 操作：新增子套組、改名、移動、封存／還原、加入成員（沿用遊戲搜尋）、移除成員、上下移動排序。
- 收藏詳細頁顯示「所屬套組」是 S2，不在 S1。
- 版面比較頁：Claude 依決策結果做 2～3 個靜態版面（例如「樹＋右側詳細」與「單欄可收合」），使用者選定後才寫工作命令。

## 5. 待決問題

| 編號 | 問題 | A | B | 建議 |
| --- | --- | --- | --- | --- |
| Q377 | 封存還有未封存子套組或成員的套組 | 擋下：要先移走或封存子套組；成員隨套組一起標記為封存 | 連同整個子樹一併封存（確認視窗列出數量） | **A**：一次只動一層，不會誤封整個系列；還原也單純 |
| Q378 | S1 是否允許同一款遊戲屬於多個套組（Q107 未決） | 資料表允許，**API 先擋**（錯誤碼 `SET_MEMBER_ELSEWHERE`，並告知在哪個套組）；Q107 決定後只改 API，不需要 Migration | 現在就允許 | **A**：照原規劃保留可能，但在共用配件（#33）討論前不產生需要去重的資料 |
| Q379 | 成員的收藏狀態怎麼顯示 | 依該身分所有正式、未封存的收藏，取最高的一個：已收藏 ＞ 預購中 ＞ 願望清單 ＞ 未收藏；有多筆收藏時顯示筆數 | 只分「已收藏／未收藏」 | **A**：預購與願望清單對「還差哪幾盒」有意義，而且推導成本相同 |
| Q380 | 已封存的套組能不能還原 | 可以：父層未封存且深度允許時還原，成員一併還原 | 不能還原，只能重建 | **A** |
| Q381 | 套組要不要在公開網站顯示 | 不顯示：S1 只在 Admin | 公開網站也顯示 | **A**：公開投影是高敏感區，等 S2／S3 穩定後另議 |

## 6. 決策後的下一步

1. Claude 依決策做版面比較頁，使用者選定。
2. Claude 寫 S1 工作命令（Migration 0033 候選檔、API、頁面、測試），使用者授權後交 Codex。
3. 照慣例：Claude 審查 → 使用者確認截圖 → 提交 → Migration 正式套用（另需授權）→ 推送部署 → 驗收。

## 7. 版面定案（2026-12-06，SET-Q382）

採 [比較頁](UI/SET-S1-layout-options.html) 的 **B+**。§4 的「樹狀列表」改為：桌面左側導覽（搜尋、收合、全部展開／收合）＋右側詳細；手機頂端「切換套組」選擇器。統計只寫「已收藏 n／m」與進度條，不稱完成度。網址 `?set=` 記住目前套組。成員「移到其他套組」為單一原子操作。

## 8. 工作命令 `SET-S1-20261206-01`（已授權本機實作，2026-12-06）

### 8.1 目標

依 §2～§5、§7 實作收藏套組 S1：Migration 0033 候選檔、資料存取、Admin API、`/admin/collection/sets` 頁面、側欄一項、測試與截圖。**只在本機實作與驗證**；不套用正式 Migration、不部署。

### 8.2 規格

**A. Migration `migrations/0033_collection_sets.sql`（候選檔，只能前向新增）**

1. `v2_collection_sets`：欄位同 §2.1；`name` CHECK 去頭尾空白後 1～80 字；`notes` 最多 2,000 字；`depth` CHECK 1～3；`revision` ≥1。
2. `v2_collection_set_members`：欄位同 §2.2；CHECK `bgg_id`／`notbgg_seq` 恰好一個非空且為正整數；部分唯一索引「同一套組、同一身分、未封存」只能一筆。**不加**跨套組唯一（Q378：資料表允許，API 擋）。
3. `v2_collection_set_events`：同 §2.3，`request_key UNIQUE`；禁止 UPDATE／DELETE。
4. 觸發器（INSERT 與 UPDATE 都要）：
   - 父層存在、未封存，`depth = 父層 depth + 1`；最上層 `depth = 1`。錯誤 `SET_DEPTH`、`SET_PARENT_ARCHIVED`。
   - 移動時：新父層不能是自己或後代（遞迴 CTE，同 0022 寫法），錯誤 `SET_CYCLE`；移動後整個子樹最大深度 ≤3，錯誤 `SET_DEPTH`。子樹各列的 `depth` 由同一批次的寫入更新，觸發器只檢查一致性。
   - 封存：仍有未封存子套組時擋下，錯誤 `SET_HAS_CHILDREN`（Q377）。
   - 成員：所屬套組必須未封存；`notbgg_seq` 必須對應未封存的 `notbgg_games`。錯誤 `SET_ARCHIVED`、`SET_MEMBER_INVALID`。
5. 不改任何既有資料表、觸發器或資料。

**B. 資料存取 `src/lib/collection-sets.ts`**

6. `readCollectionSets(db, {archived})`：一次讀出全部套組、成員，並推導每個成員的收藏狀態（Q379：正式 `record_scope='production'`、未封存收藏中取最高：已收藏 ＞ 預購中 ＞ 願望清單 ＞ 未收藏，回傳最高狀態、筆數與第一筆收藏 ID 供連結）。成員名稱與類型：BGG 取靜態資料或 `bgg_games` 快取，NotBGG 取 `notbgg_games`；取不到時顯示身分字串，不失敗。每個套組回傳直屬與整棵子樹的「不重複身分數」與「已收藏數」。讀取失敗時拋出，頁面顯示 503（失敗關閉，不顯示部分資料）。
7. 寫入函式：每個操作一個 D1 batch，包含主表寫入、`revision`＋1 的條件式更新（`WHERE id=? AND revision=?`）與事件列；`changes()` 不符時回 `REVISION_CONFLICT`。`Idempotency-Key` 重送同內容回原結果，不同內容回 `IDEMPOTENCY_CONFLICT`（沿用既有 `request_key`／`request_hash` 寫法）。
8. 操作：`create`、`update`（名稱、備註）、`move`（新父層，或 NULL 移到最上層；同批更新子樹 `depth`）、`reorder`（同一父層內上移／下移）、`archive`、`restore`（Q380：父層未封存且深度允許；成員一併還原）、`member_add`、`member_remove`、`member_reorder`、`member_move`（Q382：同一 batch 內封存原成員、在目標套組新增，兩個套組的 revision 都要符合並＋1）。
9. `member_add` 與 `member_move`：API 驗證身分存在（BGG：靜態資料或 `bgg_games`；NotBGG：未封存）。同一身分已在**其他**未封存套組時回 409 `SET_MEMBER_ELSEWHERE`，並附該套組 ID 與名稱（Q378）。

**C. API `src/lib/collection-sets-api.ts` ＋ `src/pages/api/admin/collection-sets/…`**

10. 沿用 [collection-copies-api.ts](../src/lib/collection-copies-api.ts) 的授權、同源（`Origin`、`X-NotBGG-Request`、`Sec-Fetch-Site`）、`requireAdminWriteLimit`、`readJson`、錯誤格式。GET 讀取；POST／PATCH 寫入，以 body `action` 區分操作，必帶 `Idempotency-Key` 與 `revision`。
11. 觸發器錯誤轉成 409 並保留錯誤碼；非預期錯誤 503 並記一行去敏紀錄（同 TD16 寫法）。

**D. 頁面 `src/pages/admin/collection/sets.astro`（B+）**

12. 依比較頁 B+ 的結構與文案實作，沿用 Admin 既有樣式元件與設計規範；中英文（`?lang=en`）。不使用比較頁的模擬資料。
13. 伺服器端渲染整棵樹與目前套組（`?set=` 指定；無效或已封存時顯示最上層第一個並提示）。左側搜尋、展開收合、全部展開／收合、成員狀態篩選在瀏覽器端完成，不另打 API。
14. 寫入用 controller（`src/lib/collection-sets-controller.ts`）呼叫 API，成功後重新載入並保留 `?set=`；錯誤以頁面訊息顯示對應文案（含 `SET_MEMBER_ELSEWHERE` 的套組名稱連結）。
15. 新增成員沿用 [game-picker-controller.ts](../src/lib/game-picker-controller.ts)（不改它的既有行為；若需要新選項，只能新增可選參數）。
16. 封存、從套組移除需要確認；封存被 `SET_HAS_CHILDREN` 擋下時說明要先處理子套組。
17. 手機（<768px）：左側導覽隱藏，改為頂端「切換套組」選擇器；375 寬無水平溢出；觸控目標 ≥44px（「⋯」可 ≥36px，與既有小按鈕一致）。
18. 側欄：`adminNavigation` 的「收藏」群組在「預購中」之後新增「收藏套組」（`/admin/collection/sets`），`currentAdminItem` 對應；其他項目不動（WF4-B 另議）。

**E. 測試**

19. `tests/migration-0033.test.ts`：深度、循環、封存擋下、還原、成員唯一、NotBGG 驗證、事件表不可修改、0001～0033 依序套用。
20. `tests/collection-sets.test.ts`：每個操作的成功、revision 衝突、冪等重送、`SET_MEMBER_ELSEWHERE`、`member_move` 原子性（任一套組 revision 不符時兩邊都不變）、收藏狀態推導（四級與筆數、測試範圍與已封存收藏不計）、子樹不重複計數、API 授權與同源拒絕。
21. 讀取量：以合成資料（50 套組、500 成員、300 收藏）實測 GET 的 `rows_read` 並回報。
22. `tests/collection-sets-browser.mjs`：桌面與 375 的中英文頁面；建立 3 層、移動、封存擋下、加入成員、移到其他套組、篩選、`?set=` 保留；截圖存到 `docs/SET-S1-screenshots/`（腳本以參數或環境變數指定目錄）。

### 8.3 允許修改

- 新增：`migrations/0033_collection_sets.sql`、`src/lib/collection-sets.ts`、`src/lib/collection-sets-api.ts`、`src/lib/collection-sets-controller.ts`、`src/pages/api/admin/collection-sets/` 下的路由檔、`src/pages/admin/collection/sets.astro`、必要的新元件（`src/components/admin/CollectionSet*.astro`）、上述測試、`docs/SET-S1-screenshots/`。
- 修改：`src/lib/admin-shell-controller.ts`（只加一項與對應）、`src/lib/game-picker-controller.ts`（只能新增可選參數）、既有側欄測試中與項目數有關的斷言、本文件第 9 節以後（回報）。

### 8.4 驗收

| 編號 | 條件 |
| --- | --- |
| S01 | 0033 在乾淨資料庫與既有 0001～0032 之後都能套用；既有測試不受影響 |
| S02 | 觸發器擋下：第 4 層、循環、父層已封存、有子套組時封存、成員重複、無效 NotBGG |
| S03 | 每個寫入都有事件列與 revision＋1；revision 不符 409；冪等重送正確 |
| S04 | `SET_MEMBER_ELSEWHERE` 生效並附套組名稱；`member_move` 原子 |
| S05 | 收藏狀態四級與筆數正確；只計正式、未封存收藏；子樹計數不重複 |
| S06 | 未授權 401／403、跨來源 403；非預期錯誤 503 且有去敏紀錄 |
| S07 | 封存或移除套組／成員後，收藏、副本、採購、分攤、收藏關係各表筆數與內容不變 |
| S08 | 頁面 B+ 桌面與 375 中英文截圖；375 無水平溢出；`?set=` 保留 |
| S09 | 讀取量實測回報（第 21 項的合成資料） |
| S10 | Node 全量測試通過；`npm run astro -- check` 0 錯誤 |
| S11 | 沒有修改 8.3 以外的檔案 |

### 8.5 限制

- 不連網；不碰正式 D1／R2；不套用正式 Migration；不部署；不提交。
- 不改既有資料表、公開網站、工作台、其他 Admin 頁面（側欄一項除外）。
- 照慣例：Claude 審查並重跑 → 使用者確認截圖 → 提交 → 正式 Migration 0033（另需授權）→ 推送部署（另需授權）→ 驗收。

## 9. Codex 執行回報

2026-12-06（Asia/Taipei）。工作命令 `SET-S1-20261206-01` 已授權本機實作與驗證。0033 仍為候選 Migration。

### 9.1 檔案

| 變更 | 檔案與摘要 |
| --- | --- |
| 新增 | [migrations/0033_collection_sets.sql](../migrations/0033_collection_sets.sql) 建立套組、成員、不可修改的事件及其索引與守衛。 |
| 新增 | [src/lib/collection-sets.ts](../src/lib/collection-sets.ts)、[src/lib/collection-sets-api.ts](../src/lib/collection-sets-api.ts) 及 [src/pages/api/admin/collection-sets/](../src/pages/api/admin/collection-sets/) 下的 `index.ts`、`[id].ts`、`[id]/members.ts` 實作樹狀讀取、寫入批次及 Admin API。 |
| 新增 | [src/pages/admin/collection/sets.astro](../src/pages/admin/collection/sets.astro)、[src/components/admin/CollectionSetTree.astro](../src/components/admin/CollectionSetTree.astro)、[src/lib/collection-sets-controller.ts](../src/lib/collection-sets-controller.ts) 實作中英文 B+ 頁面及操作。 |
| 修改 | [src/lib/admin-shell-controller.ts](../src/lib/admin-shell-controller.ts) 在「預購中」後加入「收藏套組」。既有路徑比對涵蓋此項。 |
| 新增 | [tests/migration-0033.test.ts](../tests/migration-0033.test.ts)、[tests/collection-sets.test.ts](../tests/collection-sets.test.ts)、[tests/collection-sets-browser.mjs](../tests/collection-sets-browser.mjs)。 |
| 修改 | [tests/admin-shell-browser.mjs](../tests/admin-shell-browser.mjs) 更新收藏群組的導覽斷言。本文追加第 9 節。 |
| 新增 | [docs/SET-S1-screenshots/](SET-S1-screenshots/) 四張本機瀏覽器截圖，清單見 §9.4。 |
| 刪除 | 無。 |

### 9.2 驗收對照

| 編號 | 狀態 | 本機驗證結果 |
| --- | --- | --- |
| S01 | 已驗證 | 隔離 SQLite 與 Miniflare D1 依序套用 0001～0033。以含既有資料的 0001～0032 資料庫驗證 0033 保留原有 Schema 與資料。既有回歸結果見 S10。 |
| S02 | 已驗證 | 觸發器拒絕第四層、子樹超深、循環、封存父層、新增至已封存套組、重複成員及無效 NotBGG；並驗證事件不可更新／刪除。 |
| S03 | 已驗證 | 全部寫入動作經測試。revision 衝突與不同內容重用冪等鍵回 409，同內容重送回原結果。套組異動、成員異動及排序受影響的套組皆有 revision 及事件紀錄。 |
| S04 | 已驗證 | 跨套組重複回報衝突套組的 ID 與名稱。SQLite 和 Miniflare D1 均驗證目標 revision 在讀取後變更時，來源寫入與事件一起回滾。 |
| S05 | 已驗證 | 核對四級狀態、最高狀態下第一筆收藏 ID、收藏筆數、測試／封存／未受管理資料排除、身分降級顯示及子樹去重。 |
| S06 | 已驗證 | 驗證 Access 401／403、跨來源 403、非預期讀取錯誤的 503、單行去敏紀錄。 |
| S07 | 已驗證 | 以含收藏、副本、訂單、明細、分攤與收藏關係的隔離資料，逐表比較操作前後內容。 |
| S08 | 已驗證 | B+ 四種畫面、375 無水平溢出、操作目標高度、語系、側欄選取、`?set=`、搜尋與篩選。 |
| S09 | 已驗證 | 隔離 D1 的真實 GET 回應含 50 套組、500 成員及 300 筆已收藏，兩個查詢合計 **5,498 rows_read**。 |
| S10 | 已驗證 | 最終全量 832／832 通過。Astro check 為 0 錯誤。 |
| S11 | 已驗證 | 工作命令的改動均在 §8.3 範圍。工作開始前已存在的 `DECISION_LOG.md` 變更及 B+ 設計比較頁保留原狀。 |

### 9.3 讀取量與測試紀錄

- 以本機 Miniflare D1 建立 50 套組、500 成員及 300 筆有管理列的正式收藏。以實際受 Access 保護的 GET 記錄 D1 `meta.rows_read`。套組查詢 100 列，成員與收藏狀態查詢 5,398 列，合計 5,498 列，低於 30,000 列上限。
- Node 專屬測試 6／6 通過。全量以並行度 4 執行根層 `tests/*.test.ts`，排除 `p3-stage1`。最終為 832 通過、0 失敗、0 跳過。前兩輪各為 831 通過、1 失敗，均在既有 `tests/public-read-budget.test.ts` 建立隔離 D1 測試資料時出現 `ECONNRESET`。該檔單獨重跑通過，之後全量單獨執行亦通過。
- `npm run astro -- check` 檢查 472 個檔案，0 錯誤、0 警告、31 個提示。
- 套組瀏覽器測試 7／7 通過，涵蓋三層建立、移動、封存守衛、確認移除與封存、還原、遊戲搜尋、成員搬移與狀態篩選。四組畫面均通過目標高度及抽驗文字對比。
- 既有側欄瀏覽器測試 9／9 通過，含 16 組 WCAG AA 對比檢查。
- Windows 沙盒出現 `uv_os_get_passwd returned ENOMEM`。驗證程序使用暫存 CJS preload，僅在該錯誤時提供測試用 `os.userInfo`；專案設定保持原樣。各項資料庫驗證使用隔離資料。

### 9.4 截圖清單

- 1440 繁體中文 [collection-sets-1440-zh-TW.png](SET-S1-screenshots/collection-sets-1440-zh-TW.png)
- 1440 英文 [collection-sets-1440-en.png](SET-S1-screenshots/collection-sets-1440-en.png)
- 375 繁體中文 [collection-sets-375-zh-TW.png](SET-S1-screenshots/collection-sets-375-zh-TW.png)
- 375 英文 [collection-sets-375-en.png](SET-S1-screenshots/collection-sets-375-en.png)

### 9.5 實作細節與邊界

- 新建使用 `revision: 0` 表示尚無既有套組，建立後 revision 為 1。沿用單套組 revision 作樂觀併發守衛。成員搬移在同一批次檢查兩個套組的 revision，並各自寫入事件。事件以 `result_json` 保存原始結果，讓冪等重送回傳提交當時的 ID 與 revision。
- 0033 以 `archived_with_set` 辨識隨套組封存的成員，還原時保持先前手動移除的紀錄。如果當初一併封存的成員已加入另一個有效套組，還原會回報該套組並保持封存狀態，以維持 Q378。
- 搬移套組時由同一批次依父層至子層修正衍生深度。收藏狀態由 GET 即時計算；同狀態連結取最小收藏 ID。
- 交接資訊集中於本節，依 §8.3 的檔案範圍保存。正式套用、部署與提交保持待另行授權。

## 10. Claude 審查（2026-12-06，本機）：通過，待使用者確認截圖

- **Migration 0033**：只新增三表與觸發器；深度、循環、封存擋下、成員唯一、NotBGG 驗證、事件不可修改都在資料庫層。`archived_with_set` 讓還原只帶回隨套組封存的成員（優於規格）。以 NULL 作為批次內錯誤信號（revision 不符、跨套組重複），避免「先查再寫」的空檔。
- **資料存取／API**：每個寫入一個 batch，revision 條件更新＋事件；冪等重送與 `IDEMPOTENCY_CONFLICT` 正確；`member_move` 兩邊 revision 都守衛；還原遇跨套組衝突回 `SET_MEMBER_ELSEWHERE` 並維持封存；移動時由上而下更新子樹深度。授權、同源、限流、錯誤格式沿用既有寫法；非預期錯誤 503 並有去敏紀錄。
- **頁面**：符合 B+；側欄只加一項。
- **本機重跑**：Node 全量 832 項通過、0 失敗；`astro check` 0 錯誤、0 警告、31 提示；`collection-sets-browser.mjs` 全部 PASS（含 4 張截圖）；`admin-shell-browser.mjs` 9 項通過（WCAG AA 16 組）。
- **小地方（不阻擋，留待後續）**：
  1. `v2_collection_set_events.actor` 沒有「不可空白」CHECK（其他事件表有）。若要補，須在 0033 正式套用前修改候選檔。
  2. `update` 操作未帶 `notes` 時會清空備註；目前畫面一律送出備註，屬 API 契約，記錄於此。
  3. 成員對應的 NotBGG 遊戲在套組封存期間也被封存時，套組無法還原，畫面顯示「找不到可用的遊戲身分」。
  4. 讀取查詢以字串取代重用 `eligibleCache` 的 SQL 片段，日後修改 `bgg-d1-catalog.ts` 時要一併確認。

## 11. 正式套用 0033（2026-12-06，Claude 執行，使用者授權「授權 A1～A4」）：通過

流程比照 0029／0032。檔案在 scratchpad `apply0033/`（不加入 Git）：

- **套用檔** `0033-apply.sql`：Git `3a058a4` 的 0033（LF，SHA-256 `1f82fb64…3351`；工作樹為 CRLF／LF 混合，去掉 CR 後雜湊相同），再加上 `INSERT INTO d1_migrations(name) VALUES ('0033_collection_sets.sql');`。合併後 SHA-256 `5433853a0aedecd276e7d1d2203dab01c3411fa35dcc2f34ea9aca1c00261484`。
- **演練腳本** `rehearse0033.mjs`：只輸出計數與 PASS／FAIL，不輸出資料內容。
- **查詢** `q33.sql`，包括：
  - ledger；
  - schema 物件、資料表、觸發器；
  - 0033 物件；
  - 收藏、副本、NotBGG、副本事件；
  - 世代列與總和。

### 11.1 本機驗證（以 Git HEAD 的 0001～0032 建庫）：18／18 通過

- 套用後只改變 ledger（+1）與 schema 物件（+18：3 張表、2 個自動索引、4 個索引、9 個觸發器）。
- 既有物件定義的雜湊與既有資料表的資料雜湊都不變，新表 0 筆。
- 重複套用被拒（`table v2_collection_sets already exists`），且沒有留下變更。
- 外鍵檢查 0 筆，完整性檢查 ok。

### 11.2 A1 唯讀預檢（台北 05:2x）：通過

- 遠端操作：Metadata 1 次、SELECT 1 次（讀 2,504 列）、`PRAGMA foreign_key_check` 1 次；寫入 0。

| 項目 | 結果 |
| --- | --- |
| 流量 | 100% `179f8b47` |
| ledger／最後一筆／0033 筆數 | 32／`0032_copy_inventory_events.sql`／0 |
| schema 物件／資料表／觸發器 | 326／63／160 |
| 0033 物件 | 0 |
| 收藏／副本／NotBGG／副本事件 | 266／10／1／0 |
| 世代列／世代總和 | 266／630 |
| 外鍵違反 | 0 |

### 11.3 A2 備份與本機預演：通過

- **官方 Export 1 次（唯讀）**：
  - 位置：`D:/CodexHome/private-0033-backup-3893c26f5aa7/boardgame-collection-db-before-0033.sql`，2,309,915 bytes。
  - SHA-256：`8789b1713437fdcc7d9665ac9cc0b90cf5b3d8d79021595eb90292827411654c`。
  - 資料夾在專案外，已停用權限繼承，只有 `TRANMAX\031202` 有 FullControl；不加入 Git；備份內容沒有輸出。
- **還原後**與 A1 相同。schema 是 325／62，正式環境是 326／63，差的是 D1 內部表 `_cf_KV`。
- **在交易中套用**：18／18 通過，項目與 §11.1 相同。
- **真實資料試寫**（在 savepoint 中執行，之後回滾）：
  - 成功：建立套組、加入一筆真實收藏的 BGG 成員、寫入事件。
  - 被擋：全形空白名稱、刪除事件。
  - 回滾後新表是 0 筆。
- 遠端操作：Export 1 次，寫入 0。

### 11.4 A3 正式套用：成功

- **套用前確認**：套用檔雜湊不變；流量 100% `179f8b47`；A1 查詢結果完全相同（SELECT 1 次）。
- **正式寫入 1 次**（台北 05:32:24～05:32:30）：
  - 指令：`wrangler d1 execute boardgame-collection-db --remote --json --yes --file 0033-apply.sql`，沒有使用 `migrations apply`。
  - 結果：結束碼 0、`success: true`、`changed_db: true`。
  - 執行 17 個查詢，讀 12 列、寫 24 列，`last_row_id` 33，大小 2.18 MB。

### 11.5 A4 套用後唯讀對帳：通過

| 項目 | 結果 | 預期 |
| --- | --- | --- |
| ledger／最後一筆／0033 筆數 | 33／`0033_collection_sets.sql`／1 | 相符 |
| schema 物件／資料表／觸發器 | 344／66／169（A1 +18／+3／+9） | 相符 |
| 0033 物件／觸發器／索引 | 18／9／6 | 相符 |
| 新表筆數（套組／成員／事件） | 0／0／0 | 相符 |
| 收藏／副本／NotBGG／副本事件、世代列／總和 | 與 A1 相同 | 相符 |
| 外鍵違反 | 0 | 相符 |

- **網站抽查**（不登入）：
  - `/`、`/en/`、`/collection/`、`/en/collection/` 回 200。
  - `/admin/`、`/admin/collection/sets`、`/api/admin/collection-sets` 回 302，轉到 Access。
  - 流量仍是 `179f8b47`。舊程式不讀新表，不受影響。
- **A1～A4 遠端操作合計**：Metadata 3、SELECT 6、`foreign_key_check` 2、Export 1、正式寫入 1、HTTP 7。
- **S1 程式尚未推送部署**，需要另行授權。

## 12. 部署與正式驗收（2026-12-06，使用者授權「提交並推送部署」）：通過

- **推送**：`0b4620f..ce8f965`（台北 05:34:15）。Workers Builds 部署後，Worker `a9e19fab` 在 05:35:34 前接手 100% 流量。
- **路由抽查**（不登入）：
  - `/`、`/en/`、`/collection/`、`/en/collection/`、`/games/` 回 200。
  - `/admin/`、`/admin/collection`、`/admin/collection/sets`、`/api/admin/collection-sets` 回 302。
- **登入驗收**：使用者在內建瀏覽器登入，Claude 驗收。沒有送出任何寫入，正式環境沒有新增資料。
  1. `/admin/collection/sets` 正常載入，空狀態顯示「目前沒有套組。請先新增套組。」，Console 沒有錯誤。
  2. 側欄「收藏」群組的「收藏套組」排在「預購中」之後。
  3. `GET /api/admin/collection-sets` 回 200，`{"success":true,"data":[]}`。
  4. 「顯示封存」切換到 `?archived=1` 後，顯示「已封存套組／沒有已封存套組。」，按鈕文字變成「隱藏封存」。
  5. 「＋ 套組」表單有「套組名稱」「備註」兩欄和「取消」「儲存」兩個按鈕；按「取消」關閉，沒有送出。之後 API 仍然回傳 0 筆。
  6. 375×812 手機寬度：沒有水平捲動，標題和按鈕排在同一列，Console 沒有錯誤。
- **未驗證**：
  - 有資料時的樹狀導覽、詳細區、手機選擇器、成員操作與狀態篩選，在正式環境要等使用者建立第一個實際套組才看得到。
  - 這些項目已由本機瀏覽器腳本驗證（§9.4）。
