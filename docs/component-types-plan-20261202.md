# 組件類型擴充與排序（2026-12-02，決策已採納）

> **2026-12-03 架構改為方案 C（CT-Q338-REV-01）**：§6.2 的 C′、§7～§8 中關於 `component_kind`、一致性觸發器、不回填與 `kindChanged` 的內容、§10、§11、§12 都已被 §13～§14 取代，只保留作為紀錄。分類清單（§9）、排序、建議單位與批次貼上規則仍然有效。現行工作命令是 §14 的 `CT-20261203-01`。

狀態：**Q338 已採納 C′**（2026-12-02，字典表＋新欄位＋一致性觸發器，見 §6.2）；**Q339 已採納 26 種**（2026-12-02，最終清單見 §9，取代 §3）；**Q340～Q343 已採納 A**（2026-12-02，含 §8 的補充）；工作命令 `CT-20261202-01`（§7，§8 與 §9 優先）**已授權本機實作**；正式套用 0030 另行授權。**需要 Migration。**

來源：使用者 2026-12-02 提供 16 個新類別（中英文），要求與既有類型合併，並依「常見程度」決定下拉選單順序（例如說明書每盒都有，所以排第一）。

## 1. 現況核對

| 項目 | 現況 |
| --- | --- |
| 程式允許的類型 | 7 種：卡牌、標記、模型、板塊、圖板、骰子、其他（`physical-component-values.ts` 的 `componentTypes`） |
| 資料庫允許的類型 | Migration 0007 的 `CHECK`：`card`、`tile`、`token`、`miniature`、`die`、`board`、`booklet`、`sheet`、`insert`、`other`，共 10 種，比程式多出 `booklet`、`sheet`、`insert` |
| 更正 | 先前回覆說「資料庫少了 `miniature`」是錯的，資料庫其實有 `miniature`；差別只在資料庫多出 3 種 |
| 修改資料庫約束的難度 | SQLite 無法直接修改 `CHECK`，必須重建整張 `v2_component_definitions`。這張表被 7 張表以外鍵參照（0007、0011、0017、0023、0024、0027、0029），表上約有 11 個觸發器（0017、0023），還有檢視表 `v2_physical_component_candidates` |
| 類型被用在哪裡 | 判斷是否為卡牌：組件分類、卡套、公開網站的卡牌數，一律同時檢查 `component_type='card' AND quantity_unit='card'`。其他類型只用於顯示 |
| 類型能不能改 | 觸發器 `v2_physical_definition_used_type`：組件已有清點紀錄或卡套需求時，不能改類型或單位 |
| 單位 | 9 種：件、張、塊、顆、頁、盒、包、組、其他（資料庫同樣有 `CHECK`）。**沒有「本」**，說明書目前只能用「件」或「頁」 |

## 2. 決策（候選）

| 編號 | 問題 | A（建議） | B | 理由 |
| --- | --- | --- | --- | --- |
| Q338 | 怎麼加入新類型 | 新增一欄 `component_kind`（`ALTER TABLE … ADD COLUMN`，可以為 NULL，附 `CHECK` 列出 23 種）。下拉選單與畫面只看 `component_kind`；原本的 `component_type` 保留為粗分類，由伺服器依固定對應表自動填入（見 Q340），**不重建資料表** | 重建資料表，直接把 `component_type` 的 `CHECK` 換成 23 種 | A 不碰外鍵、觸發器和檢視表；卡牌、卡套、分類邏輯照舊看 `component_type`，完全不用改。B 比較「乾淨」，但要重建 7 個外鍵、約 11 個觸發器和檢視表，正式套用的風險很高 |
| Q339 | 下拉順序 | 見 §3（23 種，「其他」固定在最後） | 依使用者另外指定 | 依「一盒遊戲裡出現的機率」排序 |
| Q340 | 粗分類怎麼對應 | 卡牌→`card`；標記、模型、板塊、圖板、骰子→同名的舊類型；說明書→`booklet`；計分紙→`sheet`；收納盒→`insert`；其他新類型一律→`other` | 每個新類型都各自對應 | 只有「卡牌」會影響功能；其餘對應只是保險，不影響任何判斷 |
| Q341 | 既有資料 | 不回填：`component_kind` 為 NULL 時，用 `component_type` 推出顯示名稱（例如 `card`→卡牌）；使用者編輯時再寫入新欄位 | Migration 一次回填 | 回填會對每一列觸發 0023 的更新觸發器；不回填顯示也正確，風險最低 |
| Q342 | 選類型時要不要帶出建議單位 | 要：選類型後自動帶出建議單位（例如說明書→件、遊戲墊→張、收納盒→盒、卡牌→張），可以再改；卡牌仍然只能用「張」（Q337） | 不帶出 | 減少輸入；「本」這個單位本批不新增（同樣要改資料庫約束），之後有需要再規劃 |

## 3. 建議的合併順序（Q339）

依「一盒遊戲裡出現的機率」由高到低；「其他」固定放最後。★ 是使用者這次新增的類別。

| 順序 | 中文 | 英文 | 代碼（新欄位） | 粗分類（Q340） | 建議單位（Q342） |
| ---: | --- | --- | --- | --- | --- |
| 1 | ★說明書／劇本冊 | Rulebook / Scenario Book | `rulebook` | `booklet` | 件 |
| 2 | 卡牌 | Cards | `card` | `card` | 張（必須） |
| 3 | 標記 | Tokens | `token` | `token` | 件 |
| 4 | 板塊 | Tiles | `tile` | `tile` | 塊 |
| 5 | 圖板 | Boards | `board` | `board` | 件 |
| 6 | 骰子 | Dice | `die` | `die` | 顆 |
| 7 | 模型 | Miniatures | `miniature` | `miniature` | 件 |
| 8 | ★計分紙／紀錄本 | Score Pads / Sheets | `score_pad` | `sheet` | 頁 |
| 9 | ★籌碼／金屬幣／紙幣 | Chips / Metal Coins / Paper Money | `currency` | `other` | 件 |
| 10 | ★擋板 | Player Screens | `player_screen` | `other` | 件 |
| 11 | ★立牌 | Standees | `standee` | `other` | 件 |
| 12 | ★底座 | Bases | `base` | `other` | 件 |
| 13 | ★底座環 | Colored Base Rings | `base_ring` | `other` | 件 |
| 14 | ★抽袋 | Draw Bags | `draw_bag` | `other` | 件 |
| 15 | ★齒輪與轉輪 | Dials / Rondels | `dial` | `other` | 件 |
| 16 | ★轉盤 | Spinners | `spinner` | `other` | 件 |
| 17 | ★砂漏／計時器 | Sand Timers | `timer` | `other` | 件 |
| 18 | ★遊戲墊 | Playmats | `playmat` | `other` | 張 |
| 19 | ★立體建築／地形 | 3D Terrain / Buildings | `terrain` | `other` | 件 |
| 20 | ★電子裝置／App 載具 | Electronic Modules | `electronic` | `other` | 件 |
| 21 | ★收納盒 | Storage Box | `storage` | `insert` | 盒 |
| 22 | ★專屬配件 | Exclusive Accessories | `exclusive` | `other` | 件 |
| 23 | 其他 | Other | `other` | `other` | 件 |

說明：舊的 7 種類型的英文名稱改成複數形，和新類別的寫法一致（卡牌 Cards、標記 Tokens、骰子 Dice 等）。代碼只用在程式與資料庫，畫面上看不到。

## 4. 影響範圍（決策後寫工作命令）

- **Migration**：新增 `component_kind` 欄與 `CHECK`，需要本機演練、正式套用授權與套用後對帳，流程和 0024～0029 相同。
- **伺服器**：新增與編輯組件改為接受 `kind`，並由對應表推出 `type`。舊的 `type` 參數是否保留相容，寫工作命令時列出所有呼叫端。這部分涉及高敏感區 `physical-component-management.ts`。
- **畫面**：單筆新增與編輯、批次新增（含貼上時的中英文名稱與代碼）、組件分類頁、組件清單的顯示名稱。
- **不變**：卡牌判斷、卡套、組件分類規則、公開網站，以及 NotBGG 的配件類別。
- 依 AGENTS.md 第 5 節，下拉選單的實際畫面要先給你看過截圖。

## 5. 非目標

新增單位「本」、修改既有組件的類型、把 NotBGG 配件類別與組件類型合併、重建資料表。

## 6. Q338 重新評估（2026-12-02，候選）

使用者提供的外部審查認為「粗細分類兩個欄位」會留下長期技術債，建議改成單一分類欄位：B 為固定 `CHECK`，C 為分類字典表＋外鍵。下面依程式碼與 Cloudflare D1 官方文件核對。

### 6.1 B、C 都必須「重建 `v2_component_definitions`」，D1 上有具體阻礙

| 事實 | 證據 | 標記 |
| --- | --- | --- |
| SQLite 不能修改既有欄位的 `CHECK`，也不能替既有欄位加外鍵，只能重建資料表 | SQLite `ALTER TABLE` 的限制 | Confirmed |
| D1 在 migration 裡**不能**關閉外鍵檢查 | D1〈Foreign keys〉：「Because D1 runs every query inside an implicit transaction, user queries cannot change this during a query or migration.」 | Confirmed |
| `defer_foreign_keys` 不會擋下 `ON DELETE CASCADE` | 同頁：「Deferring checks does not disable ON DELETE CASCADE. Dropping a parent table can still delete child rows.」 | Confirmed |
| `v2_component_photos.definition_id` 是 `ON DELETE CASCADE` | Migration 0027 | Confirmed |
| 照片刪除時會把 R2 物件鍵排入孤兒清單 | 0027 觸發器 `v2_component_photo_queue_delete` | Confirmed |
| 另外 5 張子表是 `ON DELETE RESTRICT`：`v2_copy_components`（0007）、`v2_sleeve_requirements`（0011）、`v2_physical_component_sources`（0017）、適用性事件（0024）、整盒事件（0029）；D1 文件說 RESTRICT「return errors immediately」 | 各 Migration；D1〈Foreign keys〉 | Confirmed（子表）／Inferred（RESTRICT 會在刪除舊表時立即報錯） |
| 0023 另一張參照表 | `0023_shared_quantity_commit.sql` 第 286 行 | Confirmed |

**結論**：在 D1 上照一般「建新表 → 複製 → 刪舊表 → 改名」的做法重建，刪除舊表時會發生兩件事：所有組件照片被連帶刪除，R2 照片也被排入刪除清單；或者被 RESTRICT 子表擋下而整批失敗。要避開，只能把 7 張子表連同它們的觸發器與檢視表一起重建，等於重做組件、清點、卡套、適用性、整盒事件、照片的整個資料結構。0025 曾在正式環境重建過一張表（`v2_sleeve_inventory_transactions`），但那是沒有被其他表參照的子表，情況不同。

依外部審查的要求「若方案 C 無法安全實作，請提出具體阻礙」：**以目前的 D1 限制，B 與 C（替換原欄位）沒有安全的單次重建路徑**。除非接受一次大規模重建 7 張表，並在正式環境複本上演練。

### 6.2 不重建也能做到「單一事實來源」的做法（C′，候選，供使用者選擇）

保留外部審查最在意的兩點：分類由字典統一管理、不會出現兩個欄位各說各話。同時避開重建：

1. 新增字典表 `v2_component_kinds`，欄位為 `code` 主鍵、中文名、英文名、建議單位、排序（10、20、30…）、`legacy_type`（對應原本的 `component_type`）、是否啟用。初始為 §3 的 23 種，不提供後台自行新增。
2. 在 `v2_component_definitions` 以 `ALTER TABLE … ADD COLUMN component_kind TEXT REFERENCES v2_component_kinds(code)` 新增欄位（SQLite 允許新增帶外鍵、預設為 NULL 的欄位，不用重建）。
3. 新增觸發器：`component_kind` 不為 NULL 時，`component_type` 必須等於字典的 `legacy_type`，否則拒絕。這樣原本的欄位就成為**由資料庫保證一致的相容欄位**，而不是獨立的第二個分類。
4. 卡牌判斷、卡套、分類、公開網站照舊看 `component_type='card' AND quantity_unit='card'`，不用修改。
5. 以後新增分類，只要在字典加一列（加一支小的 Migration），不必重建資料表。
6. 既有資料：先不回填（見 Q341）。之後若要回填，可以另外評估；更新會觸發 0023 的 `AFTER UPDATE` 世代紀錄觸發器，需要先在本機量測寫入量。

| 比較 | A（原建議） | B／C（重建） | C′（字典＋新欄位） |
| --- | --- | --- | --- |
| 需要重建資料表 | 否 | **是，牽涉 7 張子表** | 否 |
| 照片與歷史資料風險 | 無 | 高（CASCADE、RESTRICT） | 無 |
| 分類的事實來源 | 程式常數＋兩個欄位 | 單一欄位 | 字典表；舊欄位由觸發器保證一致 |
| 以後新增分類 | 改程式＋改 `CHECK`（又要重建） | B 要重建；C 加一列字典 | 加一列字典 |
| 名稱、排序、建議單位 | 程式 | 程式或字典 | 字典 |

### 6.3 外部審查中需要更正的地方

- 分類數量是 **23 種**（使用者提供 16 種＋既有 7 種，扣掉重複），不是 26 種。審查表格中的「棋子／米寶」「收納內襯」不在使用者的清單裡；收納內襯對應的是資料庫既有的代碼 `insert`。
- 單位目前只有：件、張、塊、顆、頁、盒、包、組、其他；**沒有**「個」「片」。
- 骰子的既有代碼是 `die`，不是 `dice`；應保留既有代碼。
- 卡套等邏輯不是只看 `type === 'card'`，而是同時檢查類型與單位（見 §1）。

### 6.4 新的待決問題

| 編號 | 問題 | 選項 |
| --- | --- | --- |
| Q338（修訂） | 架構 | **C′（建議）**：字典表＋新增欄位＋一致性觸發器，不重建／**A**：原案的雙欄位，沒有字典／**B／C**：先在正式環境的複本演練「重建 7 張表」，通過後再決定 |

## 7. 工作命令 `CT-20261202-01`（候選，尚未授權；以 Q338＝C′、Q339～Q343 採 A 為前提）

### 7.1 再核對到的事實（影響設計）

- 既有 7 種類型的代碼（`card`、`token`、`miniature`、`tile`、`board`、`die`、`other`）在字典中**沿用同一個代碼**，所以舊的前端、測試與 API 呼叫送出這些代碼時，結果和現在完全相同。
- 預期量更正流程（`quantity-preview`／`quantity-commit`，`shared-quantity-commit.ts`）會把 `type` 寫進 `d1_quantity_changes.component_type`；0023 的觸發器再用它更新 `v2_component_definitions.component_type`（`0023_shared_quantity_commit.sql` 第 390、427 行）。這條路徑屬於高敏感區。
- 卡套管理（`sleeve-admin.ts`）、分類頁（`admin-component-classification.ts`、`classification.astro`）、分類器（`component-classifier.ts` 比對 `legacy_component_type`）只讀 `component_type`。

### 7.2 新增待決

| 編號 | 問題 | A（建議） | B | 理由 |
| --- | --- | --- | --- | --- |
| Q343 | 程式怎麼取得分類清單 | 程式保留一份與字典相同的常數（代碼、中英文、建議單位、排序、`legacy_type`），由測試逐欄比對 Migration 的初始資料，不一致就失敗；資料庫以外鍵與觸發器把關 | 每次載入頁面都從 D1 讀字典 | A 不增加 D1 讀取；兩邊不一致時，測試會立刻抓到 |

### 7.3 規格

1. **Migration 0030**（只新增，不重建）：
   - 建立 `v2_component_kinds`，欄位為 `code` 主鍵、`name_zh`、`name_en`、`default_unit`、`sort_order`、`legacy_type`、`is_active`；`legacy_type` 的 `CHECK` 和 0007 的類型清單相同，`default_unit` 的 `CHECK` 和單位清單相同。
   - 插入 §3 的 23 列，排序為 10、20、…、220，「其他」為 9990。
   - `ALTER TABLE v2_component_definitions ADD COLUMN component_kind TEXT REFERENCES v2_component_kinds(code)`。
   - 新增觸發器（`BEFORE INSERT`、`BEFORE UPDATE OF component_kind, component_type`）：`component_kind` 不為 NULL 時，`component_type` 必須等於該分類的 `legacy_type`，否則以 `RAISE(ABORT,'COMPONENT_KIND_MISMATCH')` 拒絕。
   - 字典表加上「禁止刪除、禁止修改 `code` 與 `legacy_type`」的觸發器。
   - 不回填既有資料（Q341）。
2. **伺服器**（`physical-component-management.ts`，高敏感區）：
   - `create`、`edit` 的 `type` 參數改為接受 23 種分類代碼；伺服器依對照表推出 `component_type` 並寫入 `component_kind`。
   - Q337 規則改為以分類判斷：`card` 必須用張。
   - 既有 7 種代碼的行為不變。
3. **預期量更正流程不改語意**：前端照舊送出既有的 `component_type`；`shared-quantity-commit.ts` 與 0023 觸發器都不修改。因為 `component_type` 沒有變，一致性觸發器會通過。在這條路徑改分類，回 400，請使用一般編輯。
4. **顯示**：組件清單、編輯表單、批次新增、分類頁一律顯示「分類名稱」，取 `component_kind`，為 NULL 時改用 `component_type` 對應的分類；分類頁另外保留原始代碼欄。
5. **下拉選單**：依排序列出 23 種。選擇分類後帶出建議單位（Q342），可以再改；卡牌固定為張。
6. **批次新增**：貼上時，類型欄接受代碼、中文名或英文名（不分大小寫，斜線兩側的任一名稱都可以，例如「說明書」「劇本冊」「Rulebook」）。
7. **不變**：卡牌判斷（`component_type='card' AND quantity_unit='card'`）、卡套、分類器、公開網站、適用性、清點、整盒事件、照片。

### 7.4 允許修改

| 檔案 | 範圍 |
| --- | --- |
| 新增 `migrations/0030_component_kinds.sql` | 第 1 點 |
| `src/lib/physical-component-values.ts` | 新增分類常數與對照（Q343） |
| `src/lib/physical-component-management.ts` | 只限 `create`、`edit` 的驗證與寫入（第 2 點），以及讀取時多選 `component_kind`；預期量更正流程不改 |
| `src/components/PhysicalComponentFields.astro`、`src/components/admin/PhysicalComponentsPanel.astro`、`src/components/admin/ComponentBatchCreate.astro`、`src/lib/component-batch-controller.ts` | 第 4～6 點 |
| `src/lib/admin-component-classification.ts`、`src/pages/admin/collection/components/classification.astro` | 只新增分類名稱的顯示 |
| 測試：新增 `tests/component-kinds.test.ts`、`tests/component-kinds-browser.mjs`；既有組件、批次、分類、卡套、適用性、整盒、照片相關測試 | 只新增斷言；既有斷言只准因顯示名稱改變而修改，並逐條列出 |
| `docs/CT-screenshots/`、本文件 §7.6 | 截圖與回報 |

不得修改：`shared-quantity-commit.ts`、`component-classifier*.ts`、`sleeve-*.ts`、`public-*.ts`、`box-completion*.ts`、`component-applicability.ts`、`component-photo-*.ts`、既有 Migration、授權、`wrangler.json`、依賴。

### 7.5 驗收

| 編號 | 情境 |
| --- | --- |
| K01 | Migration 在本機全新資料庫，以及「套用到 0029 並含各子表資料」的資料庫上都能成功套用；既有每一列的資料完全不變，`component_kind` 全為 NULL；7 張子表的列數不變 |
| K02 | 23 種分類都能新增；伺服器寫入的 `component_type` 等於對照值；直接用 SQL 寫入不一致的組合會被觸發器拒絕；字典不能刪除，也不能改代碼 |
| K03 | 舊代碼（7 種）在新增、編輯、批次、預期量更正流程的結果和改版前逐欄相同 |
| K04 | `card` 一定要用張；遊戲墊用張可以；卡套需求、分類器、公開網站的卡牌數不受新分類影響 |
| K05 | 已有清點或卡套需求的組件：在同一個舊類型內換分類（例如「其他」→「遊戲墊」）可以；換成不同舊類型時，和現在一樣被 `v2_physical_definition_used_type` 擋下 |
| K06 | 預期量更正流程照常運作；在這條路徑改分類回 400 |
| K07 | 顯示：NULL 列顯示舊類型的名稱；新列顯示分類名稱；中英文 |
| K08 | 下拉順序與建議單位；批次貼上中文、英文與代碼；不認得的名稱標示錯誤 |
| K09 | 常數與 Migration 初始資料逐欄一致（Q343） |
| K10 | 整盒事件、照片、適用性、清點既有測試不改斷言即通過；中英文、1280／768／375 |

基準：Node `--test-concurrency=4` 0 失敗（`p3-stage1` 照舊排除），`astro check` 0 錯誤，Migration 在本機 Miniflare D1 演練。截圖：下拉選單展開、遊戲墊用張新增後的清單、批次貼上中英文名稱，各取中文 1280、375 與英文 1280。

### 7.6 限制與回報

不連網、不碰正式 D1、不提交、不推送、不部署；不用 worktree、`reset`、`checkout --`、`clean`、`stash`；不讀 `.env`、`.dev.vars`、`backups/`、`*.sql` 備份（`migrations/` 除外）；不跑 `npm run build`。沙箱無法執行 `tsx` 時先重試；仍失敗就照常實作，並註明「尚未執行測試驗證」，由 Claude 在本機重跑。正式套用 0030 需要另外授權（備份、預檢、套用、對帳）。

Codex 執行回報：（待填）

## 8. 第二輪外部審查補充（2026-12-02，候選；優先於 §7 中衝突的部分）

審查人支持 C′，並建議 Q339～Q343 都採 A。以下逐項核對後的處理；**都還是候選**，等使用者決定。

### 8.1 Q339：23 種或 26 種

審查建議在使用者的 16 個類別之外，再加「棋子／米寶」「紙張／參考表」「收納內襯」，共 26 種。這三種**不在使用者提供的清單中**，所以改列成兩個選項：

| 選項 | 內容 |
| --- | --- |
| Q339-A | 23 種（§3，使用者清單＋既有 7 種） |
| Q339-B | 26 種：在 A 之外，「棋子／米寶」排在骰子之後、「紙張／參考表」排在計分紙之後、「收納內襯」排在收納盒之後 |

選 B 時的對應與單位（**更正審查**：目前沒有「個」「片」兩種單位，改用既有的「件」「塊」）：

| 新分類 | 代碼 | 舊類型 | 建議單位 |
| --- | --- | --- | --- |
| 棋子／米寶 Meeples / Pawns | `meeple` | `token` | 件 |
| 紙張／參考表 Sheets / Reference Cards | `reference_sheet` | `sheet` | 張 |
| 收納內襯 Inserts / Organizers | `insert` | `insert` | 件 |
| 收納盒（改） | `storage` | **`other`**（因為 `insert` 改由收納內襯使用） | 盒 |

說明：「紙張／參考表」的英文用 Reference Cards 容易和卡牌混淆，但它的舊類型是 `sheet`，不是 `card`，所以不會影響卡套。

### 8.2 Q340：舊類型對應的完整核對

- 資料庫允許的 10 種舊類型都要有分類對應：`card`、`token`、`miniature`、`tile`、`board`、`die`、`other` 沿用同名分類；`booklet`→說明書；`sheet`→計分紙（選 B 時，紙張／參考表也對應 `sheet`）；`insert`→選 A 時對應收納盒，選 B 時對應收納內襯。
- 目前程式不接受 `booklet`、`sheet`、`insert`，所以正式資料中應該沒有這三種。實際分布需要讀正式 D1 才能確認，目前標記為 **Unknown**。字典對應會讓這三種在顯示時有正確的名稱。
- 新分類不能繞過 `v2_physical_definition_used_type`：只要舊類型不變，就可以換分類；舊類型改變時，和現在一樣受守衛限制（K05）。

### 8.3 Q341：什麼時候寫入新分類（補進 §7.3 第 2 點）

| 操作 | `component_kind` |
| --- | --- |
| Migration 套用 | 維持 NULL |
| 新增組件 | 寫入所選分類 |
| 編輯時**明確改選**分類 | 寫入所選分類 |
| 編輯名稱、數量、單位，沒有改分類 | 不變（NULL 維持 NULL） |
| 送出的代碼等於目前舊類型，但目前已有細分類（例如舊版前端對「遊戲墊」送 `other`） | **不清除**，維持原分類 |
| 預期量更正、清點、照片、適用性 | 不碰這個欄位 |

實作方式：編輯表單另外送出 `kindChanged`（使用者有沒有動過分類），伺服器只在它為 true 時寫入；沒有送出時，視為沒有改分類。這是 API 的新增欄位，呼叫端只有編輯表單。

### 8.4 Q342：建議單位（補充）

只有在「新增」或「編輯時改選分類」的當下，而且使用者還沒手動改過單位時，才自動帶出建議單位。載入既有組件時，絕不改動原本的單位。單筆新增、批次新增與編輯，共用 `physical-component-values.ts` 的同一份定義。

### 8.5 Q343：一致性測試的做法（修訂 §7.2）

測試要在本機資料庫**實際套用到 0030**，再讀出 `v2_component_kinds`，和程式常數逐欄比較；不能只解析 SQL 文字。

### 8.6 字典的寫入邊界（修訂 §7.3 第 1 點）

- 觸發器擋下：`DELETE`；`UPDATE` `code` 或 `legacy_type`。
- 允許：未來的 Migration 新增分類（`INSERT`），以及修改名稱、排序、建議單位、啟用狀態（`UPDATE` 其他欄位）。這些都要經過正式授權的 Migration。
- 觸發器無法分辨「Migration」和「一般程式」，所以另外規定：產品程式（`src/`）**不得有任何寫入 `v2_component_kinds` 的 SQL**，並以測試掃描原始碼確認。

### 8.7 驗收對照（審查的 K11～K20）

| 審查項目 | 對應 |
| --- | --- |
| K11 字典與常數一致（實際套用） | 修訂 K09（§8.5） |
| K12 無效分類拒絕 | 補入 K02 |
| K13 新舊不一致拒絕 | 已在 K02 |
| K14 舊 API 編輯不清除新分類 | **新增 K11**（§8.3） |
| K15 預期量更正後分類不變 | **新增 K12**：遊戲墊（`playmat`／`other`）更正 2→3 張後，`component_kind`、`component_type`、`id` 都不變 |
| K16 字典寫入限制 | **新增 K13**（§8.6，含原始碼掃描） |
| K17 批次貼上中文、英文、代碼 | 已在 K08 |
| K18 無法辨識或有歧義的分類報錯 | 補入 K08：不認得或同時符合多個分類的列標示錯誤，**不會**自動歸成「其他」 |
| K19 手動單位不被覆蓋 | **新增 K14**（§8.4） |
| K20 換分類後照片、清點、歷史保留 | 補入 K10 |

## 9. 最終分類清單（Q339＝26 種，2026-12-02 已採納；取代 §3）

以 §3 的順序為準，依 §8.1 插入三種，「其他」固定放最後。排序值用 10 的倍數，「其他」為 9990。

| 排序 | 中文 | 英文 | 代碼 | 舊類型 | 建議單位 |
| ---: | --- | --- | --- | --- | --- |
| 10 | 說明書／劇本冊 | Rulebook / Scenario Book | `rulebook` | `booklet` | 件 |
| 20 | 卡牌 | Cards | `card` | `card` | 張（必須） |
| 30 | 標記 | Tokens | `token` | `token` | 件 |
| 40 | 板塊 | Tiles | `tile` | `tile` | 塊 |
| 50 | 圖板 | Boards | `board` | `board` | 件 |
| 60 | 骰子 | Dice | `die` | `die` | 顆 |
| 70 | 棋子／米寶 | Meeples / Pawns | `meeple` | `token` | 件 |
| 80 | 模型 | Miniatures | `miniature` | `miniature` | 件 |
| 90 | 計分紙／紀錄本 | Score Pads / Sheets | `score_pad` | `sheet` | 頁 |
| 100 | 紙張／參考表 | Sheets / Reference Cards | `reference_sheet` | `sheet` | 張 |
| 110 | 籌碼／金屬幣／紙幣 | Chips / Metal Coins / Paper Money | `currency` | `other` | 件 |
| 120 | 擋板 | Player Screens | `player_screen` | `other` | 件 |
| 130 | 立牌 | Standees | `standee` | `other` | 件 |
| 140 | 底座 | Bases | `base` | `other` | 件 |
| 150 | 底座環 | Colored Base Rings | `base_ring` | `other` | 件 |
| 160 | 抽袋 | Draw Bags | `draw_bag` | `other` | 件 |
| 170 | 齒輪與轉輪 | Dials / Rondels | `dial` | `other` | 件 |
| 180 | 轉盤 | Spinners | `spinner` | `other` | 件 |
| 190 | 砂漏／計時器 | Sand Timers | `timer` | `other` | 件 |
| 200 | 遊戲墊 | Playmats | `playmat` | `other` | 張 |
| 210 | 立體建築／地形 | 3D Terrain / Buildings | `terrain` | `other` | 件 |
| 220 | 電子裝置／App 載具 | Electronic Modules | `electronic` | `other` | 件 |
| 230 | 收納盒 | Storage Box | `storage` | `other` | 盒 |
| 240 | 收納內襯 | Inserts / Organizers | `insert` | `insert` | 件 |
| 250 | 專屬配件 | Exclusive Accessories | `exclusive` | `other` | 件 |
| 9990 | 其他 | Other | `other` | `other` | 件 |

舊類型的反向對應（顯示 `component_kind` 為 NULL 的既有資料時使用）：`card`→卡牌、`token`→標記、`miniature`→模型、`tile`→板塊、`board`→圖板、`die`→骰子、`booklet`→說明書／劇本冊、`sheet`→計分紙／紀錄本、`insert`→收納內襯、`other`→其他。

## 10. 範圍補充（2026-12-02，使用者同意）

Codex 開工前發現：組件的一般編輯與預期量更正，都由 `src/lib/physical-component-admin-controller.ts`（約第 972～991 行）送出；預期數量有改時，會把**同一份**表單內容轉送給 `quantity-preview`。不改這支程式，就無法做到 §8.3。因此在 §7.4 的允許範圍加入這個檔案，只限以下兩項：

1. 一般編輯（`action:'edit'`）送出時，多帶 `kindChanged`：分類選單的值和載入時不同，才是 true。
2. 轉送給 `quantity-preview` 之前先檢查：分類有改時就不送出，在表單上提示「請先單獨儲存分類，再更正預期數量」（英文 `Save the kind change first, then correct the expected quantity.`），並把焦點移到分類欄。分類沒改時，照舊送出既有的 `component_type`。

不得修改這支程式的其他邏輯（清點、適用性、照片、預期量更正的對話框與重送）。驗收新增 **K15**：只改分類→一般編輯成功；只改數量→照舊進入預期量更正；兩者同時改→出現提示，不送出任何請求。


## 11. Claude 審查（2026-12-03，本機，未提交、未部署）

Codex 已依 §7～§10 實作（Codex 執行回報欄未填）。Claude 逐檔對照規格審查，修正兩個缺陷後重跑。

### 11.1 修正的缺陷

| # | 問題 | 影響 | 修正 |
| --- | --- | --- | --- |
| R1 | 編輯時 `preserveKind` 在 `kindChanged: true` 也會生效：送出的分類代碼等於目前舊類型時（遊戲墊→其他、棋子／米寶→標記），伺服器回成功但分類沒有改 | 使用者明確改選分類卻被靜默忽略，違反 §8.3「編輯時明確改選分類→寫入」。原測試把這個行為當成正確結果 | `physical-component-management.ts`：只有 `kindChanged === true` 才寫入；沒送 `kindChanged` 的舊呼叫端照舊由「舊類型不變就保留」的分支保護（K11 不變） |
| R2 | 預期量更正路徑的 `editAttributes` 仍只接受 7 種舊類型，但前端會送出儲存的舊類型 `booklet`／`sheet`／`insert` | 說明書／劇本冊、計分紙、紙張／參考表、收納內襯四種分類的組件，更正預期數量一律 400 | `editAttributes` 改為接受字典中出現的全部舊類型（10 種）；Q337 規則不變 |

測試：`tests/component-kinds.test.ts` 第 137～138 行原本斷言「遊戲墊送 other＋kindChanged 仍為遊戲墊」，改為「棋子／米寶→標記會寫入」；新增四種分類的預期量更正（2→3，分類與舊類型不變）。依原程式邏輯推導，兩項新斷言在修正前都會失敗。

### 11.2 審查通過的部分

- Migration 0030：只新增，不重建；26 列與 §9 一致；一致性觸發器（INSERT、UPDATE OF kind／type）、字典刪除／改代碼／改舊類型／`INSERT OR REPLACE` 皆擋下；K01 以「套用到 0029 並含 7 張子表資料」驗證資料不變、`foreign_key_check` 為空。
- 建立：寫入 `component_kind`；舊 7 種代碼的建立指紋不變，0030 之前的請求仍可重播。
- 編輯：舊呼叫端在已有細分類時改舊類型回 400／409（已使用）；跨舊類型改分類仍受 `v2_physical_definition_used_type` 限制。
- 前端：儲存成功會重新載入，`data-initial-kind`／`data-legacy-type` 不會過期；分類與數量同時改時不送出（K15）；建議單位只在改分類且未手動選單位時帶出（K14）。
- 批次：中文、英文、代碼與斜線分隔名稱皆可；「Sheets」同時符合兩種分類時標示錯誤，不歸為其他。
- 範圍：只動 §7.4 與 §10 允許的檔案。

### 11.3 驗證（Claude 重跑）

- Node（並行 4，排除 p3-stage1）：790 項中 789 通過；唯一失敗為 `public-read-budget`（Miniflare ECONNRESET，與本命令無關），單獨重跑通過。
- `astro check`：0 錯誤、0 警告。
- `tests/component-kinds-browser.mjs`（本機合成資料、Edge）：中英文 × 1280／768／375、K14、K15 三種分支通過；`docs/CT-screenshots/` 9 張已重新產生。
- 未執行：`npm run build`、正式 D1（0030 未套用）。

### 11.4 觀察（候選，不在本命令範圍）

1. 批次新增：列的單位顯示「使用預設」，但該列有自己的分類時，實際會用該分類的建議單位（例如說明書會存成「件」，不是預設的「張」），畫面容易誤解。
2. 批次貼上不再接受舊的英文單數名稱（Card、Token、Die），會標示錯誤，不會誤存。
3. 組件管理區的「預期數量 2 (card)」仍顯示單位代碼（既有行為）。
4. 預期量更正路徑若被直接呼叫並送出與細分類不一致的舊類型，會在提交時被一致性觸發器擋下（失敗關閉）；前端不會送出這種組合。

### 11.5 待辦

截圖待使用者確認 → 本機提交 → 0030 正式套用另行授權（備份、預檢、套用、對帳）→ 推送部署（程式依賴 0030，正式套用前不得推送）→ 正式驗收。

## 12. 正式套用 0030（C′ 版，已被 §15 取代，只保留作為紀錄）

前提：程式已本機提交 `cfdcc6a`，**未推送**。新程式依賴 0030，0030 套用並對帳通過前不得推送 `main`（推送即自動部署）。

### 12.1 0030 的性質

- 只新增：1 張表（`v2_component_kinds`，26 列）、1 個自動索引、5 個觸發器，加上 `v2_component_definitions` 新增一欄 `component_kind`（可為 NULL、不回填）。本機演練 schema 物件 +7。
- `ALTER TABLE … ADD COLUMN` 會改寫 `v2_component_definitions` 在 `sqlite_schema` 的定義文字，所以這一張表的 schema 雜湊**預期會變**；其他既有物件的 schema 與所有既有資料應不變。
- 套用後、部署前，現行 Worker `d42121cf` 的寫入都明列欄位、不寫 `component_kind`，一致性觸發器只在 `component_kind` 不為 NULL 時檢查，所以舊程式照常運作。
- 回退：回退程式即可，0030 的表與欄位保留。已寫入的細分類在舊程式中顯示為舊類型名稱。
- 套用檔：Git 內的 0030（LF，SHA-256 `3866c0e939e3bc04174a90bb76b8861a8b1457f2f62d581ea656bb267152facd`）＋ `INSERT INTO d1_migrations(name) VALUES ('0030_component_kinds.sql');`。工作樹的檔案是 CRLF，雜湊不同，一律從 Git 取。

### 12.2 B1 唯讀預檢（需授權）

遠端：Metadata 1 次（`wrangler deployments status`）、唯讀 SELECT 約 2 次（用 `--command`），預估各讀數千列以內，寫入 0。

| 項目 | 預期 |
| --- | --- |
| 流量版本 | `d42121cf`，100% |
| `d1_migrations` | 29 筆，最後 0029，沒有 0030 |
| 0030 物件 | `v2_component_kinds` 不存在；`v2_component_definitions` 沒有 `component_kind` |
| 舊類型分布 | 記錄 `component_type` 各值筆數，確認是否有 `booklet`／`sheet`／`insert`（§8.2 的 Unknown） |
| 基準值 | schema 物件數；定義數；7 張子表筆數（`v2_copy_components`、`v2_sleeve_requirements`、`v2_physical_component_sources`、0023 參照表、適用性事件、整盒事件、照片）；收藏數 |
| 外鍵違反 | 0 |

### 12.3 B2 備份與本機預演（需授權）

- 官方 Export 1 次（唯讀），存到專案外 `D:/CodexHome/private-0030-backup-*`，限目前使用者存取，不加入 Git，不輸出內容。
- 在本機還原備份，確認與 B1 基準一致；在交易中套用套用檔：ledger 30、schema +7、既有表資料雜湊不變（`v2_component_definitions` 只多一欄、全為 NULL）、新表 26 列；重複套用被拒；`foreign_key_check` 0、`integrity_check` ok。
- 寫入測試（記憶體資料庫，結束即丟棄）：舊版建立語句可寫入；一致與不一致的分類組合；字典刪除、改代碼、`INSERT OR REPLACE` 被拒。

### 12.4 B3 正式套用（需授權）

- 套用前再確認：套用檔雜湊、流量版本、B1 基準未變（SELECT 1 次）。
- `wrangler d1 execute boardgame-collection-db --remote --json --yes --file <套用檔>`，**正式寫入只有這 1 次**，不用 `migrations apply`。

### 12.5 B4 套用後唯讀對帳（與 B3 一起授權）

| 項目 | 預期 |
| --- | --- |
| `d1_migrations` | 30，最後 0030，0030 共 1 筆 |
| schema 物件 | B1 值 +7 |
| `v2_component_kinds` | 26 列，內容與程式常數逐欄相同 |
| `component_kind` | 全部為 NULL |
| 定義數、7 張子表筆數、收藏數 | 與 B1 相同 |
| 外鍵違反 | 0 |

網站抽查：公開頁 200、Admin 302。流量仍是 `d42121cf`。

### 12.6 之後

推送 `cfdcc6a`（Workers Builds 自動部署；未觸發時比照 2026-12-02 改用 wrangler，需另行授權）→ 路由抽查 → 使用者登入後正式驗收：#265 用「遊戲墊」＋「張」編輯（WF3-A 遺留的驗收）、下拉 26 種、批次貼上中文名稱。

### 12.7 使用者需要準備

- 期間不要另外修改 D1 或部署。
- 若 `wrangler` 認證過期，請在自己的終端執行 `npx wrangler login` 完成登入；不需要網站 Access 登入（B1～B4 不碰後台頁面）。

## 13. 方案 C（原地替換類型欄位）評估（2026-12-03，候選；Q338 仍為 C′）

來源：使用者提供的外部審查建議「ADD COLUMN → 回填 → DROP COLUMN → RENAME COLUMN」，讓 `component_type` 直接存 26 種分類代碼，只留一個欄位。Claude 在本機以原型驗證；原型 SQL 與探針都在 scratchpad，未加入 repo。

### 13.1 本機實測結果

| 項目 | 結果 | 標記 |
| --- | --- | --- |
| 直接刪除 `component_type` | 失敗：`error in trigger v2_physical_definition_used_type after drop column` | Confirmed |
| 必須先刪除、再重建的物件 | **7 個**：檢視表 `v2_physical_component_candidates`、`d1_quantity_admission`；觸發器 `v2_physical_definition_used_type`（0017）、`d1_quantity_definition_guard`、`d1_quantity_apply`、`d1_quantity_change_admission`（0023）、`v2_component_applicability_event_admit`（0024）。後兩個檢視表是來源證據簽章、預期量更正准入與適用性事件准入的基礎 | Confirmed |
| 新欄位同時要外鍵與 `NOT NULL DEFAULT 'other'` | SQLite 拒絕：`Cannot add a REFERENCES column with non-NULL default value` | Confirmed |
| 可行寫法（C2） | 新欄位 `TEXT NOT NULL DEFAULT 'other'`（不加外鍵），另加兩個觸發器檢查代碼必須在字典中 | Confirmed（本機） |
| node:sqlite，含清點、適用性、預期量更正、卡套需求、照片的資料 | 套用成功；schema +7；除了類型欄位與世代表外，所有表資料不變；`foreign_key_check` 0、`integrity_check` ok | Confirmed |
| 隔離 Miniflare D1（workerd，D1 batch） | 套用成功，`booklet` 回填為 `rulebook`，外鍵檢查 0 | Confirmed（本機）；正式 D1 為 Inferred |
| 守衛 | 已使用組件：卡牌→標記被擋；標記→棋子、其他→遊戲墊可以；遊戲墊→卡牌被擋（`used_type` 改為比對字典的舊類型，維持 K05）。空值與未知代碼被擋；省略類型時預設 `other` | Confirmed |
| 預期量更正 | 套用後以 `card` 更正成功；以新代碼（遊戲墊）更正，現行程式回 400（需改程式） | Confirmed |
| 回填的副作用 | 回填 `UPDATE` 觸發 0023 的世代觸發器，每個組件讓所屬收藏的世代 +1（本機 15→19）。世代只在寫入當下作准入守衛，整盒判定不比對舊世代；影響是套用前開著的預期量更正預覽會失效 | Confirmed（觸發）／Inferred（影響） |
| 欄位順序 | `component_type` 移到最後一欄。產品程式沒有依欄位位置的寫法；測試 `public-collection-fixture.ts` 有依位置的 `INSERT`，要改 | Confirmed |

### 13.2 改走方案 C 需要的工作

1. **重寫 0030**（尚未套用到正式環境，可以直接改）：字典表＋C2 的換欄位流程，7 個物件除了 `used_type` 都逐字重建。另加測試，比對重建後的 `sqlite_schema` 定義和 0029 完全相同（`used_type` 除外）。
2. **程式**：`create`／`edit` 直接把分類代碼寫進 `component_type`；移除 `component_kind`、`kindChanged`、保留細分類分支與 `data-legacy-type` 轉送；預期量更正路徑改為接受 26 種代碼。卡牌判斷（`component_type='card'`）、卡套、分類器、公開網站不用改，因為 `card` 代碼不變；分類器比對的是 V1 產品類型（base／expansion／promo），不受影響。
3. **測試**：重寫 `component-kinds` 測試；修改依欄位位置的測試資料；全部重跑，重新截圖。
4. **正式套用**：比照 §12，但 B2 演練要逐一核對 7 個重建物件，以及套用後的預期量更正、清點、適用性、卡套、照片都能照常運作。

### 13.3 比較

| | C′（現行 0030，已提交 `cfdcc6a`） | 方案 C（C2 寫法） |
| --- | --- | --- |
| 最終欄位 | `component_type`（舊類型）＋`component_kind`（細分類），由觸發器保證一致 | 只有 `component_type`，存細分類 |
| 動到的高敏感物件 | 0 | 7 個（6 個逐字重建、1 個改寫） |
| 既有資料 | 不變 | 類型欄位重寫（`booklet`→`rulebook`、`sheet`→`score_pad`），世代 +1 |
| 程式複雜度 | 較高：`kindChanged`、保留細分類、轉送舊類型。這次審查找到的兩個缺陷都出在這裡 | 較低：一個欄位，沒有雙欄位同步 |
| 套用後、部署前，現行程式 | 照常運作 | 照常運作（舊 7 種代碼不變） |
| 部署後回退程式 | 安全：舊程式看不到細分類，只顯示舊類型 | 有風險：舊程式的下拉選單沒有新代碼，編輯有新分類的組件時，可能把類型改回選單第一項 |
| 以後新增分類 | 字典加一列 | 字典加一列 |
| 剩餘工作 | 直接進 §12 B1 | 重寫 0030、程式與測試，再審查一次（估計和 CT 原工作量相當），然後才進 §12 |

### 13.4 待決

改走方案 C 等於修改已採納的 Q338（C′），要先由使用者批准，批准前不寫工作命令。

| 選項 | 內容 |
| --- | --- |
| 維持 C′ | 照 §12 進行。之後如果想要單一欄位，0030 的字典表可以沿用，另開 Migration 做 13.2 的第 1 點 |
| 改走 C | Q338 改為 C（C2 寫法），撤回 `cfdcc6a` 的做法（另開提交，不改寫歷史），重寫工作命令交 Codex |

## 14. 工作命令 `CT-20261203-01`：改走方案 C 並清除 C′（2026-12-03，已授權本機實作）

依據：CT-Q338-REV-01（DECISION_LOG）、§13 的本機原型。分類清單、排序、建議單位、批次貼上規則沿用 §9、§7.3 第 5～6 點、§8.4。以 `cfdcc6a` 為起點，用新的提交取代 C′ 的做法，不改寫 Git 歷史。

### 14.1 Migration 0030（重寫，取代目前的 0030；正式環境尚未套用）

依序：

1. 建立 `v2_component_kinds`、插入 26 列、三個字典保護觸發器（刪除、改代碼或舊類型、`INSERT OR REPLACE`）。內容與目前 0030 相同。
2. `ALTER TABLE v2_component_definitions ADD COLUMN component_kind TEXT NOT NULL DEFAULT 'other';`（不加外鍵：SQLite 不允許外鍵欄位同時有非空預設值，見 §13.1）。這是暫時的欄位名稱。
3. 回填：`booklet`→`rulebook`、`sheet`→`score_pad`，其他代碼照抄（`card`、`token`、`tile`、`board`、`die`、`miniature`、`insert`、`other` 都與分類代碼相同）。
4. 依序刪除 5 個觸發器（`v2_physical_definition_used_type`、`d1_quantity_definition_guard`、`d1_quantity_apply`、`d1_quantity_change_admission`、`v2_component_applicability_event_admit`），再刪除 2 個檢視表（先 `d1_quantity_admission`，再 `v2_physical_component_candidates`）。
5. `DROP COLUMN component_type`，再 `RENAME COLUMN component_kind TO component_type`。
6. 重建：2 個檢視表與 4 個觸發器的定義**逐字等於 0029 之後的 `sqlite_schema.sql`**；`v2_physical_definition_used_type` 改為比對字典的 `legacy_type`（同一個舊類型內換分類可以，跨舊類型或改單位時，和現在一樣被擋）。
7. 新增兩個觸發器（INSERT、UPDATE OF component_type）：代碼不在字典中就 `RAISE(ABORT,'COMPONENT_TYPE_UNKNOWN')`。
8. 不再有 `v2_component_kind_check_insert`／`_update` 與 `COMPONENT_KIND_MISMATCH`。

### 14.2 程式

| 檔案 | 改成 |
| --- | --- |
| `physical-component-values.ts` | `componentKinds`、`findComponentKind`、`resolveComponentKind` 保留；`displayedComponentKind` 改為只收一個代碼，找不到時顯示「其他」；刪除舊類型的對應（`booklet`、`sheet`）；刪除 `componentTypes`（`component-batch.test.ts` 改用 `componentKinds`） |
| `physical-component-management.ts` | `create`、`edit` 把分類代碼直接寫入 `component_type`；`card` 必須用張（Q337）；`edit` 只依送出的代碼寫入，刪除 `kindChanged` 欄位、`writeKind`、保留細分類與「已使用」的額外查詢分支；預期量更正路徑接受 26 種代碼。建立的請求指紋 `{name,type,unit,expected}` 與 0030 之前相同（舊 7 種代碼的重播不受影響） |
| `physical-component-admin-controller.ts` | 刪除 `kindChanged`、`body.type = legacyType` 轉送；保留「分類與預期數量同時改時，請先單獨儲存分類」的提示與 `invalid` 處理（K15 不變） |
| `PhysicalComponentFields.astro` | 刪除 `data-legacy-type` 與 `component_kind`；`data-initial-kind` 保留（K14、K15 用）；建議單位邏輯不變 |
| `PhysicalComponentsPanel.astro`、`admin-component-classification.ts`、`classification.astro` | 只讀 `component_type`，刪除 `component_kind`；分類頁保留「類型名稱」與原始代碼兩欄，刪除額外的細分類代碼顯示 |
| `component-batch-controller.ts`、`ComponentBatchCreate.astro` | 不變 |

不得修改：`shared-quantity-commit.ts`、`shared-quantity-preview.ts`、`component-classifier*.ts`、`sleeve-*.ts`、`public-*.ts`、`box-completion*.ts`、`component-applicability.ts`、`component-photo-*.ts`、0029 以前的 Migration、授權、`wrangler.json`、依賴。

### 14.3 清除清單（C′ 的痕跡必須全部移除）

完成後在 `src/`、`tests/`、`migrations/` 搜尋以下字串，結果必須為 0（本文件與 HANDOFF 的歷史紀錄除外）：

`component_kind`、`kindChanged`、`writeKind`、`legacyType`、`data-legacy-type`、`COMPONENT_KIND_MISMATCH`、`v2_component_kind_check`、`displayedComponentKind(` 的兩參數呼叫、`componentTypes`。

另外刪除：`tests/component-kinds.test.ts` 中 K11（舊呼叫端保留細分類）、`kindChanged` 相關斷言；`docs/CT-screenshots/` 的舊截圖由新截圖覆蓋。

### 14.4 測試

- **Migration**：全新資料庫，以及「套用到 0029 並含 7 張子表資料、0023 預期量更正紀錄」的資料庫都能套用；除了類型欄位與世代表，所有表資料不變；類型回填正確；6 個逐字重建的物件定義與 0029 完全相同；`foreign_key_check` 0、`integrity_check` ok；重複套用失敗且不留變更；隔離 Miniflare D1 也能套用（§13.1 原型的做法）。
- **世代**：回填後每個收藏的世代增加量等於該收藏的組件數，記入測試，正式對帳用同一個算法。
- **舊程式相容**：以 Git 固定版本 `f460dc1`（現行正式 Worker）的 `physical-component-management.ts` 編譯後，在已套 0030 的資料庫上新增、編輯、清點、預期量更正、適用性都正常（比照 P0-C2 的 E17）。
- **守衛**：已使用組件同舊類型內換分類可以、跨舊類型被擋；空值、未知代碼被擋；省略類型預設 `other`。
- **功能**：26 種都能新增與編輯；遊戲墊、說明書、計分紙、參考表、收納內襯都能更正預期數量；卡牌判斷、卡套、分類器、公開網站不受影響。
- **既有測試**：依欄位位置寫入的測試資料（`tests/helpers/public-collection-fixture.ts`）與 `SELECT *` 比對可以改，逐條列出；其他既有斷言不改。
- **基準**：Node `--test-concurrency=4` 0 失敗（排除 p3-stage1），`astro check` 0 錯誤，`component-kinds-browser.mjs` 中英文 × 1280／768／375 通過並重新截圖。

### 14.5 限制與回報

同 §7.6：不連網、不碰正式 D1、不提交、不推送、不部署；不用 `reset`、`checkout --`、`clean`、`stash`；不讀 `.env`、`.dev.vars`、`backups/`、`*.sql` 備份（`migrations/` 除外）；不跑 `npm run build`。回報附 14.3 的搜尋結果。

### 14.6 對 §12 正式套用的影響（之後更新執行單）

- 套用檔改為新的 0030；schema 物件預期 +7（字典表、自動索引、3 個保護觸發器、2 個代碼檢查觸發器；重建的 7 個物件數量不變）。
- B1 多記錄：各收藏的組件數與世代總和；B4 預期世代總和增加量等於組件總數。
- B1 的 `component_type` 分布決定回填範圍（`booklet`、`sheet` 的筆數）。
- 部署後若要回退程式，舊程式的下拉選單沒有新分類，編輯有新分類的組件可能改掉類型；回退期間不要編輯組件，或改用修正後再部署。


### 14.7 Codex 執行回報

2026-12-03（Asia/Taipei）｜CT-20261203-01 已實作於本機工作樹。0030 以原型的換欄位方式儲存 26 種分類，保留字典、同舊類型的使用中守衛，以及既有建立請求指紋。建立、編輯、預期量更正、表單與分類頁共用 `component_type`。K14 建議單位與 K15 先儲存分類的流程仍通過瀏覽器驗證。

#### 檔案

- 修改 `migrations/0030_component_kinds.sql`，以 LF 寫入。兩個檢視表、四個觸發器與 0029 的 `sqlite_schema.sql` 逐字相同。
- 修改 `src/lib/physical-component-values.ts`、`src/lib/physical-component-management.ts`、`src/lib/physical-component-admin-controller.ts`、`src/lib/admin-component-classification.ts`、`src/components/PhysicalComponentFields.astro`、`src/components/admin/PhysicalComponentsPanel.astro`、`src/pages/admin/collection/components/classification.astro`。
- 修改 `tests/component-kinds.test.ts`、`tests/component-kinds-browser.mjs`、`tests/component-batch.test.ts`、`tests/helpers/public-collection-fixture.ts`，並在本文件末尾新增回報。
- `docs/CT-screenshots/` 原有 9 張 PNG 已重新產生，兩次產物的 Git 位元組內容相同。
- 新增或刪除檔案各 0 個。本次授權與執行限於本機工作樹及隔離測試。

#### 原有測試調整

- `tests/component-kinds.test.ts` K01/K09 資料快照比較改為允許預期的類型回填與每收藏世代增量，刪除雙欄位為空的斷言，保留 7 張子表、外鍵、字典一致與建立重播斷言。補上 6 個物件的逐字比對、完整性與重複套用檢查。
- 同檔 K02–K06/K12 將新增、編輯、已使用守衛與預期量更正後的資料列斷言改為單欄位。移除 K11 舊呼叫端保留細分類與顯式切換旗標斷言。以 INSERT／UPDATE 的空字串、NULL、未知代碼以及省略類型預設值驗證新守衛。原先遊戲墊更正回 400 的斷言改為更正成功，五種指定分類均核對代碼、單位與新數量。保留拒絕無效請求、卡牌單位限制、跨舊類型拒絕與清點紀錄斷言。
- 同檔 K07–K09 以未知代碼回退「其他」取代雙欄位及舊代碼顯示斷言。中英文標籤斷言改為單一參數。批次貼上與字典保護斷言沿用。
- `tests/component-kinds-browser.mjs` 更正預覽送出的 `type` 從 `other` 改為 `playmat`，改查 `component_type` 驗證普通編輯，並核對送出的 `currency`。移除兩條切換旗標斷言。
- `tests/component-batch.test.ts` A02 改為迭代字典全部 26 個代碼，現有斷言原樣保留。
- `tests/helpers/public-collection-fixture.ts` 的位置式 INSERT 改為明列欄名，測試資料與斷言原樣保留。其餘既有測試的 `SELECT *` 比較共修改 0 條。

#### 驗證與未決事項

- CT 專項 6/6 通過，包括全新 SQLite、有 7 張子表及 0023 更正紀錄的 0029 資料、各收藏世代增量、逐字重建、重複套用、隔離 Miniflare D1，以及從 Git 編譯的 `f460dc1` 作業（新增、編輯、清點、更正、適用性）。
- Node 完整基準依指定使用 `--test-concurrency=4` 並排除 `p3-stage1`。原始啟動遇到沙箱 `os.userInfo()` ENOMEM，以程序內相容設定重跑後為 792 項，784 通過、8 失敗。當中的 6 項屬既有 fixture 與工作單規格衝突，見下列說明。
- `tests/d1-0023-review.test.ts` 5 項在只套到 0022 或 0023 的歷史 fixture 直接執行 0030，因此缺少 0030 必須刪除的觸發器。`tests/box-completion.test.ts` 1 項將歷史 writer 與現行常數編譯，找不到本次明定要移除的舊常數。修正需另外授權調整歷史 fixture 的 Migration 邊界與舊 writer 的相依版本。完整基準的 0 失敗門檻仍未達成。
- 另兩項初次失敗為 `public-read-budget.test.ts` 的本機 D1 連線 `ECONNRESET`，以及 `relation-import-plan.test.ts` 的 CLI 子程序 `os.userInfo()` ENOMEM。以序列方式重跑兩檔，並用 `NODE_OPTIONS` 將相容設定傳給子程序，18/18 通過。
- `npm run astro -- check` 關閉遙測後通過，445 個檔案，0 錯誤、0 警告、31 提示。瀏覽器使用腳本既有本機測試模式，中文與英文各 1280／768／375 共 6 組通過，K14 與 K15 三個分支通過。`git diff --check` 通過。

#### §14.3 搜尋結果

以下是 `src/`、`tests/`、`migrations/` 的原始子字串命中行數。§14.1 指定的名稱仍會被字面搜尋命中，其中暫存欄名在 Migration 結束時已改名。

```text
component_kind
  migrations/0030_component_kinds.sql          16
  tests/box-completion.test.ts                  1
  tests/component-kinds.test.ts                  9
  tests/d1-0023-review.test.ts                   2
  tests/d1-quantity-api.test.ts                  1
  tests/evidence-read-budget.test.ts             1
  tests/physical-component-management.test.ts   1
kindChanged                                     0
writeKind                                       0
legacyType                                      0
data-legacy-type                                0
COMPONENT_KIND_MISMATCH                         0
v2_component_kind_check                         0
displayedComponentKind 兩參數呼叫                0
componentTypes                                  0
```

`component_kind` 完整識別字命中 3 行，均在 0030 的 ADD、UPDATE、RENAME。其餘 28 行為字典名稱、保護觸發器名稱與 Migration 檔名。產品程式命中 0 行。§14.3 的字面全零與 §14.1 指定名稱互斥，此處依 §14.1 保留。

### 14.8 Claude 審查（2026-12-03，本機，未提交、未部署）

Codex 回報 784／792，剩 6 項失敗與 §14.3 搜尋未歸零。Claude 審查後判定都是可修的殘留，修正如下：

| # | 問題 | 修正 |
| --- | --- | --- |
| R1 | `d1-0023-review`（5 項）：上一輪 C′ 為了 `component_kind` 欄位，在只套到 0022／0023 的歷史測試資料加了 0030；方案 C 的 0030 需要 0024 的觸發器，所以失敗。方案 C 的程式不需要這個欄位，這些加入屬於 C′ 痕跡 | `d1-0023-review`、`box-completion`、`d1-quantity-api`、`evidence-read-budget`、`physical-component-management` 五個測試檔以 `git show cfdcc6a~1:<檔案>` 還原為 CT 之前的內容（上一輪只加了 0030，沒有其他改動） |
| R2 | `box-completion`（1 項）：歷史基準的寫入程式在編譯時讀到現行的 `physical-component-values.ts`，找不到已刪除的舊常數 | 測試以同一個歷史版本的 `physical-component-values.ts` 編譯，做法和同一段已有的 `component-applicability.ts` 相同；斷言不變 |
| R3 | §14.3 的 `component_kind` 命中 3 行：§14.1 要求的暫時欄位名稱本身與清除清單衝突（工作命令的錯，不是實作的錯） | 0030 的暫時欄位改名為 `component_type_next` |

審查通過的部分：0030 與 §14.1 一致，6 個物件逐字重建（含 0023 檢視表內原有的註解）；產品程式相對 CT 之前只剩分類常數、下拉選單與建議單位、分類名稱顯示、K15 提示，伺服器端只改驗證函式（新增與編輯共用、請求指紋與 CT 之前相同）；`public-collection-fixture.ts` 改為明列欄位名稱、`component-batch.test.ts` 改為走訪 26 種，斷言不變。

**§14.3 搜尋（`grep -rnw`，`src/`、`tests/`、`migrations/`）**：`component_kind`、`kindChanged`、`writeKind`、`legacyType`、`data-legacy-type`、`COMPONENT_KIND_MISMATCH`、`componentTypes`、`v2_component_kind_check`、兩參數的 `displayedComponentKind(` 全部 0。

**驗證（Claude 重跑）**：Node（並行 4，排除 p3-stage1）792 項中 791 通過，唯一失敗為 `public-read-budget`（Miniflare ECONNRESET），單獨重跑通過；`astro check` 0 錯誤、0 警告；`component-kinds-browser.mjs` 中英文 × 1280／768／375、K14、K15 三種分支通過，`docs/CT-screenshots/` 9 張已重新產生。未執行：`npm run build`、正式 D1。

**待辦**：截圖待使用者確認 → 本機提交 → 依 §14.6 更新 §12 執行單 → 0030 正式套用（另行授權）→ 推送部署。

## 15. 正式套用 0030（方案 C，CT-APPLY-C，比照 0029 §9.12，每步另行授權；2026-12-03 起草）

前提：程式已本機提交 `5fc62d0`，**未推送**。新程式依賴 0030，0030 套用並對帳通過前不得推送 `main`（推送即自動部署）。

### 15.1 0030 的性質

- **新增 7 個 schema 物件**：
  - 字典表 `v2_component_kinds`（26 列）與它的自動索引；
  - 3 個字典保護觸發器；
  - 2 個代碼檢查觸發器。
  
  正式環境預期從 312 增為 319；`sqlite_schema` 的資料表數 +1（含 `sqlite_sequence`、`_cf_KV`，所以 B1 實測為 61，不是 Wrangler 回報的 59）。
- **刪除並逐字重建 7 個物件**：
  - 檢視表 `v2_physical_component_candidates`、`d1_quantity_admission`；
  - 觸發器 `d1_quantity_definition_guard`、`d1_quantity_apply`、`d1_quantity_change_admission`、`v2_component_applicability_event_admit`；
  - 觸發器 `v2_physical_definition_used_type` 改為依字典判斷。
  
  `v2_component_definitions` 的結構定義會改變：`component_type` 移到最後一欄，改由觸發器檢查代碼，不再用 `CHECK`。
- **資料變更**：
  - `component_type` 回填：`booklet`→`rulebook`、`sheet`→`score_pad`，其他代碼不變。
  - 回填會讓 `d1_quantity_collection_generation` 增加，每個組件讓所屬收藏的世代 +1。
  - 其他所有資料表的資料都應不變。
- **對現行 Worker `d42121cf` 的影響**：套用後、部署前，它照常運作。7 種舊代碼不變；它在本機已驗證，見 §14.4 的 `f460dc1` 相容測試。套用前開著的預期量更正預覽會因世代改變而失效。
- **回退**：
  - 0030 無法以程式回退。要回到 0029 的結構，只能從 B2 的備份還原。
  - 部署後若回退程式，舊程式的下拉選單沒有新分類；回退期間不要編輯組件。
- **套用檔**：Git `5fc62d0` 內的 0030（LF，SHA-256 `8fdaa6a258e2c4baafda7e8aa099375c12dca1073ea71892c73c4d396a2e5101`），加上 `INSERT INTO d1_migrations(name) VALUES ('0030_component_kinds.sql');`。合併後的雜湊在 B2 記錄，B3 用同一份檔案。

### 15.2 B1 唯讀預檢（需授權）

**遠端操作**：
- 查部署狀態 1 次（`wrangler deployments status`）；
- 唯讀 SELECT 2 次，用 `--command`，因為 `--file` 在遠端只回統計，不回結果；
- 預估各讀數千列以內，寫入 0。

```sql
SELECT
  (SELECT COUNT(*) FROM d1_migrations) AS ledger,
  (SELECT name FROM d1_migrations ORDER BY id DESC LIMIT 1) AS last_migration,
  (SELECT COUNT(*) FROM d1_migrations WHERE name LIKE '0030%') AS ledger_0030,
  (SELECT COUNT(*) FROM sqlite_schema) AS schema_objects,
  (SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table') AS tables,
  (SELECT COUNT(*) FROM sqlite_schema WHERE name = 'v2_component_kinds') AS kinds_table,
  (SELECT COUNT(*) FROM pragma_table_info('v2_component_definitions') WHERE name = 'component_type_next') AS temp_column,
  (SELECT group_concat(component_type || ':' || n) FROM
     (SELECT component_type, COUNT(*) AS n FROM v2_component_definitions GROUP BY component_type)) AS type_distribution,
  (SELECT COUNT(*) FROM v2_component_definitions) AS definitions,
  (SELECT COUNT(*) FROM v2_copy_components) AS copy_components,
  (SELECT COUNT(*) FROM v2_sleeve_requirements) AS sleeve_requirements,
  (SELECT COUNT(*) FROM v2_physical_component_sources) AS sources,
  (SELECT COUNT(*) FROM d1_quantity_changes) AS quantity_changes,
  (SELECT COUNT(*) FROM v2_component_applicability_events) AS applicability_events,
  (SELECT COUNT(*) FROM v2_component_photos) AS photos,
  (SELECT COUNT(*) FROM v2_count_events) AS count_events,
  (SELECT COUNT(*) FROM v2_collection_items) AS collections,
  (SELECT COUNT(*) FROM d1_quantity_collection_generation) AS generation_rows,
  (SELECT SUM(generation) FROM d1_quantity_collection_generation) AS generation_sum;
```

第二次：`PRAGMA foreign_key_check;`

| 項目 | 預期 |
| --- | --- |
| 流量版本 | `d42121cf`，100% |
| `d1_migrations` | 29 筆，最後 0029，0030 為 0 |
| 0030 物件 | `kinds_table` 0、`temp_column` 0 |
| schema 物件／資料表 | 312／61（`sqlite_schema` 計數，含 `sqlite_sequence`、`_cf_KV`） |
| 舊類型分布 | 記錄。`booklet`、`sheet` 的筆數決定回填範圍；只應出現 10 種舊代碼 |
| 7 張子表、組件、收藏、世代 | 記錄為基準 |
| 外鍵違反 | 0 |

### 15.3 B2 備份與本機演練（需授權）

- **官方 Export 1 次（唯讀）**：存到專案外 `D:/CodexHome/private-0030-backup-*`，限目前使用者存取，不加入 Git，不輸出內容；記錄大小與 SHA-256。
- **本機還原**：還原備份後，各項數值應與 B1 相同（schema 會少 1 個，是 D1 內部表 `_cf_KV`，和 0029 時一樣）。
- **演練套用**：在交易中套用套用檔，應得到：
  - ledger 30；schema +7；
  - 7 個重建物件的定義和套用前一字不差（`v2_physical_definition_used_type` 除外）；
  - 除了 `v2_component_definitions` 的類型欄位和世代表，所有資料表的資料雜湊不變；
  - 類型依 B1 分布回填；
  - **每個收藏的世代增加量等於該收藏的組件數**，世代總和增加量等於組件總數（記下這個數字，B4 用）。
- **完整性檢查**：重複套用會被拒；`foreign_key_check` 0、`integrity_check` ok。
- **寫入測試**（記憶體資料庫，結束即丟棄）：
  - 新增 26 種分類都可以；未知代碼、空值被擋；省略類型時預設 `other`；
  - 已使用組件：同一舊類型內換分類可以，跨舊類型被擋；
  - 預期量更正、清點、適用性事件可以寫入；
  - 字典不能刪除，也不能改代碼。

遠端操作：Export 1 次，寫入 0。

### 15.4 B3 正式套用（需授權）

- **套用前再確認**（SELECT 1 次）：套用檔雜湊、流量版本、B1 基準都沒變。
- **正式寫入只有這 1 次**：`wrangler d1 execute boardgame-collection-db --remote --json --yes --file <套用檔>`，不用 `migrations apply`。
- **失敗時**：如果套用失敗，D1 會整批回滾。先用 SELECT 確認 ledger 仍是 29、schema 物件仍是 B1 的值，再回報，不重試。

### 15.5 B4 套用後唯讀對帳（與 B3 一起授權）

用 15.2 的同一段 SELECT，加上 `foreign_key_check` 與下列查詢：

```sql
SELECT
  (SELECT COUNT(*) FROM v2_component_kinds) AS kinds,
  (SELECT COUNT(*) FROM v2_component_definitions d
     WHERE NOT EXISTS (SELECT 1 FROM v2_component_kinds k WHERE k.code = d.component_type)) AS unknown_codes,
  (SELECT COUNT(*) FROM sqlite_schema WHERE type = 'trigger'
     AND name IN ('v2_component_type_known_insert','v2_component_type_known_update',
                  'v2_physical_definition_used_type','d1_quantity_definition_guard','d1_quantity_apply',
                  'd1_quantity_change_admission','v2_component_applicability_event_admit')) AS key_triggers,
  (SELECT COUNT(*) FROM sqlite_schema WHERE type = 'view'
     AND name IN ('v2_physical_component_candidates','d1_quantity_admission')) AS key_views;
```

| 項目 | 預期 |
| --- | --- |
| `d1_migrations` | 30，最後 0030，0030 共 1 筆 |
| schema 物件／資料表 | B1 +7／B1 +1 |
| 字典／未知代碼 | 26／0 |
| 關鍵觸發器／檢視表 | 7／2 |
| 類型分布 | 等於 B1 分布依回填規則換算後的結果 |
| 組件、7 張子表、收藏 | 與 B1 相同 |
| 世代總和 | B1 值 + B2 記下的增加量 |
| 外鍵違反 | 0 |

**網站抽查**：公開頁 200、Admin 302；流量仍是 `d42121cf`。

### 15.6 之後

- **部署**：推送 `5fc62d0`，Workers Builds 自動部署；未觸發時比照 2026-12-02 改用 wrangler 部署，這需要另外授權。
- **路由抽查**後，由使用者登入做正式驗收：
  - 把 #265 改成「遊戲墊」加「張」（WF3-A 遺留的驗收）；
  - 下拉選單有 26 種；
  - 批次貼上中文名稱；
  - 在一個組件上做一次預期量更正的預覽後取消。

### 15.7 使用者需要準備

- 期間不要另外修改 D1 或部署。
- 若 wrangler 認證過期，請在自己的終端執行 `npx wrangler login`；B1～B4 不需要網站 Access 登入。

### 15.8 B1 唯讀預檢結果（2026-12-03，Claude 執行，使用者授權「開始唯讀預檢」）：通過

遠端操作：查部署狀態 1 次；唯讀 SELECT 1 次（讀 3,276 列）；`PRAGMA foreign_key_check` 1 次（讀 11,124 列）；寫入 0。

| 項目 | 預期 | 實際 |
| --- | --- | --- |
| 流量版本 | `d42121cf`，100% | `d42121cf`，100%（2026-12-02 16:29 部署） |
| `d1_migrations` | 29，最後 0029，0030 為 0 | 29、`0029_box_completion_events.sql`、0 |
| 0030 物件 | 字典表 0、暫時欄位 0 | 0、0 |
| schema 物件／資料表 | 312／61 | 312／61 |
| 舊類型分布 | 只有 10 種舊代碼 | `other` 183、`token` 9、`card` 8、`die` 1；**沒有 `booklet`、`sheet`，回填不會改變任何類型值** |
| 組件 | — | 201 |
| 7 張子表 | — | 副本組件 23、卡套需求 796、來源證據 23、預期量更正 0、適用性事件 0、照片 23、清點事件 3 |
| 收藏／世代列／世代總和 | — | 266／266／407 |
| 外鍵違反 | 0 | 0 |

推算（B2 驗證）：回填會更新全部 201 個組件，世代總和預期 407 → 608；B4 類型分布應與 B1 相同。

更正：§15.1、§15.2 原寫「資料表 59」，那是 Wrangler 的統計值；`sqlite_schema` 的計數是 61，已修正。

### 15.9 B2 備份與本機演練結果（2026-12-03，Claude 執行，使用者授權「開始 B2」）：通過

- **官方 Export 1 次（唯讀）**：`D:/CodexHome/private-0030-backup-283ca16bf547/boardgame-collection-db-before-0030.sql`，2,289,675 bytes，SHA-256 `20e0613eb9d301385db21dbe801d0b30bfd679b38375e8fce6d712468c9e8c6d`。資料夾在專案外、已停用繼承，只有目前使用者有 FullControl；不加入 Git；備份內容沒有輸出。
- **套用檔**：Git `5fc62d0` 的 0030（SHA-256 `8fdaa6a2…5101`）＋ `INSERT INTO d1_migrations(name) VALUES ('0030_component_kinds.sql');`，合併後 LF、SHA-256 `bb5227ddd87855df672cbf80e3199e4cc8cf828c6276afbeef9608e184f559cb`，放在 scratchpad 的 `apply0030/0030-apply.sql`，B3 用同一份。
- **還原方式**：D1 的匯出檔沒有依相依順序排列（例如觸發器排在它所屬的資料表之前），直接執行會失敗。演練腳本依序建立資料表 → 寫入資料（此時還沒有觸發器，所以不會觸發）→ 建立索引、檢視表、觸發器。各階段筆數：資料表 59、資料列 7,100、索引 54、檢視表 10、觸發器 151。
- **還原後與 B1 一致**：所有數值相同；schema 311（正式 312），差 1 個是 D1 內部表 `_cf_KV`，和 0029 時相同。
- **在交易中套用成功**：
  - ledger 30；schema 311 → 318（+7）；資料表 +1；
  - 6 個重建物件的定義與套用前完全相同，`used_type` 已改為依字典判斷；
  - 其他所有 schema 物件不變；
  - 資料只有世代表與 `d1_migrations`（多 0030 一筆）改變，其他資料表的資料雜湊都不變；
  - 類型分布不變（`other` 183、`token` 9、`card` 8、`die` 1）；
  - **每個收藏的世代增加量等於它的組件數，世代總和 407 → 608（+201）**；
  - 組件、7 張子表、收藏筆數都不變；
  - B4 查詢結果：分類 26、未知代碼 0、關鍵觸發器 7、檢視表 2。
- **重複套用被拒**（`table v2_component_kinds already exists`），也沒有留下任何變更；`foreign_key_check` 0、`integrity_check` ok。
- **寫入測試**（在還原的資料庫內，用 savepoint，結束後回滾，已確認沒有留下變更）：
  - 26 種分類都能新增；省略類型時預設 `other`；
  - 未知代碼、空值被擋（`COMPONENT_TYPE_UNKNOWN`）；
  - 正式資料中已使用的組件：其他 → 遊戲墊可以，遊戲墊 → 圖板被擋（`PHYSICAL_TYPE_IN_USE`）；
  - 字典不能刪除、不能改代碼。
- **沒有在正式資料副本上測的**：預期量更正、清點、適用性事件的寫入。這些需要正式環境的簽章金鑰，演練不讀取它；這三項已由本機測試資料覆蓋（§14.4，包括以 `f460dc1` 的程式測試）。

遠端操作：Export 1 次，寫入 0。

**B4 對帳的預期值**：ledger 30、schema 319、資料表 62、類型分布同 B1、組件 201、7 張子表與收藏同 B1、世代總和 608、分類 26、未知代碼 0、關鍵觸發器 7、檢視表 2、外鍵違反 0。

### 15.10 B3 正式套用與 B4 對帳結果（2026-12-03，Claude 執行，使用者授權「執行 B3＋B4」）：通過

**套用前再確認**（SELECT 1 次，寫入 0）：套用檔 SHA-256 `bb5227dd…59cb` 不變；流量 `d42121cf` 100%；B1 查詢結果與 §15.8 完全相同。

**B3 正式寫入 1 次**（台北 2026-12-03 11:57:47 開始，11:57:55 結束）：`wrangler d1 execute boardgame-collection-db --remote --json --yes --file <apply0030/0030-apply.sql>`。
- 結果 `success: true`，執行 26 個敘述，`last_row_id` 30，讀 7,799 列，寫 1,441 列，資料庫 2.12 MB。
- 只執行一次，沒有重試。

**B4 唯讀對帳**（SELECT 2 次、`foreign_key_check` 1 次，寫入 0）：

| 項目 | 預期 | 實際 |
| --- | --- | --- |
| `d1_migrations` | 30，最後 0030，0030 共 1 筆 | 30、`0030_component_kinds.sql`、1 |
| schema 物件／資料表 | 319／62 | 319／62 |
| 字典表／暫時欄位 | 1／0 | 1／0 |
| 類型分布 | 同 B1 | `card` 8、`die` 1、`other` 183、`token` 9 |
| 組件 | 201 | 201 |
| 7 張子表 | 同 B1 | 副本組件 23、卡套需求 796、來源證據 23、預期量更正 0、適用性事件 0、照片 23、清點事件 3 |
| 收藏／世代列 | 266／266 | 266／266 |
| 世代總和 | 608 | 608 |
| 分類／未知代碼 | 26／0 | 26／0 |
| 關鍵觸發器／檢視表 | 7／2 | 7／2 |
| 外鍵違反 | 0 | 0 |

和 B1 比，只有 ledger、最後 migration、0030 筆數、schema 物件、資料表、字典表、世代總和這 7 項改變，都與預期相同。

**網站抽查**（不登入）：
- `/`、`/en/`、`/collection/` 回 200；
- `/admin/`、`/admin/classification`、`/api/admin/bgg` 回 302，轉到 Access；
- 流量仍是 `d42121cf`，100%。

**部署前的注意事項**：
- 正式網站仍跑舊程式 `d42121cf`。7 種沿用的舊代碼照常可用；舊下拉選單中的 `booklet`、`sheet` 在新觸發器下會被擋（`COMPONENT_TYPE_UNKNOWN`）。部署前不要用這兩個選項。
- 套用前開著的預期量更正預覽，會因世代改變而失效。

**下一步**（另需授權）：推送 `5fc62d0`（自動部署）→ 路由抽查 → 使用者登入驗收（§15.6）。

### 15.11 推送與部署結果（2026-12-03，Claude 執行，使用者授權「授權推送部署」）

- **推送**（台北 12:19）：`git push origin main`，`f460dc1..5fc62d0`，共 5 個提交（`b4bff1c`、`b01345c`、`3a41c26`、`cfdcc6a`、`5fc62d0`）。尚未提交的文件變更沒有推送。
- **Workers Builds 自動部署**：新版本 `52d8eb82-4ae9-47ff-8ef7-de00cfc6ab83`（UTC 04:20:09，台北 12:20），100% 流量。
- **路由抽查**（不登入）：
  - `/`、`/en/`、`/collection/`、`/en/collection/` 回 200；
  - `/admin/`、`/admin/classification`、`/admin/collection`、`/api/admin/bgg` 回 302，轉到 Access；
  - `/dev/ui-kit` 回 404。
- **舊程式的空窗已結束**：`booklet`、`sheet` 被擋的期間是 B3 到部署完成，約 23 分鐘。
- **待使用者登入驗收**（§15.6）：
  - 把 #265 改成「遊戲墊」加「張」；
  - 下拉選單有 26 種；
  - 批次貼上中文名稱；
  - 在一個組件上做一次預期量更正的預覽後取消。

更正：§15.10 初稿的時間是 Git Bash 的 UTC 時間，誤標為台北時間，已改成台北 11:57。

### 15.12 使用者登入驗收與 #201 一次性更正（2026-12-03，Worker `52d8eb82`）

**唯讀檢查**（內建瀏覽器，使用者登入 Access；先攔截頁面所有非 GET 請求，攔截到 0 個）：
- **下拉選單 26 種**：新增表單、批次預設類型、#201 編輯表單都是 26 個選項，順序正確。
- **批次貼上中文名稱**：貼上 6 列後只按「加入貼上的列」，沒有送出。
  - 「遊戲墊」→ `playmat`；斜線名稱的單獨部分「劇本冊」→ `rulebook`；「計分紙／紀錄本」→ `score_pad`；英文「Playmat」→ `playmat`；代碼 `reference_sheet` → 紙張／參考表。
  - 單位「張／件／頁」都辨識正確；未知類型保留原字。
  - 之後重新載入頁面，測試列已清除。
- **未在正式環境驗證**：按「檢查並送出」看未知類型的錯誤標示。這一步被權限檢查拒絕，沒有改用其他方式；本機測試已涵蓋。

**使用者操作**：
- **預期量更正預覽後取消：通過**。更正紀錄仍為 0。
- **#201 改「遊戲墊」＋「張」：被擋**（`PHYSICAL_TYPE_IN_USE`）。
  - #201 有 1 筆副本清點紀錄（4 件），觸發器 `v2_physical_definition_used_type`（0017 起）鎖住單位；0030 只放寬同大類的類型變更。
  - 這是規則正常運作。§15.6 與 WF3-A 紀錄中「部署後可用『張』」的預期是錯的，Q337 與 0030 都沒有解除單位鎖。

**#201 一次性更正**（使用者要求從資料庫直接變更，授權「授權執行」；規則本身不變）：
- SQL：同一批次內移除觸發器 → 更新 #201 → 以正式環境原文重建觸發器。檔案為 scratchpad 的 `fix201/fix201.sql`，SHA-256 `0ba35b9d…be34f`。
- **本機演練**（B2 備份套用 0030 後的副本）：直接 UPDATE 被擋；更正後值正確；觸發器原文相同、schema 數不變；重建後鎖定再生效；外鍵 0、完整性 ok。
- **執行前確認**：`other`／`other`、版本 1、觸發器原文不變。
- **正式寫入 1 次**（台北 13:29:53）：3 個敘述，success，寫入 3 列。
- **事後唯讀核對**：
  - #201 為 `playmat`／`card`（張）、版本 2，清點數量仍為 4；
  - 觸發器原文與更正前相同，schema 物件 319；
  - 外鍵違反 0；
  - #265 世代 12 → 13，全站世代總和 610（B4 後 608；今天另有一次 #265 的清點寫入，使世代 +1）；
  - 後台頁面顯示「遊戲墊」「張」。

**#200（收藏 #264 小小史詩克蘇魯：專屬遊戲墊）一次性更正**（同日，使用者要求「也要改」，比照 #201）：
- 現況與 #201 相同：`other`／`other`，版本 1，1 筆清點紀錄（1 件），沒有卡套需求。
- SQL 只換掉 id 與收藏編號：scratchpad 的 `fix200/fix200.sql`，SHA-256 `7a224ca3…0ed5`。
- 本機演練通過，結果同 #201：#264 世代 8 → 9。
- 正式寫入 1 次（台北 13:33:00）：3 個敘述，success，寫入 3 列。
- 事後核對：
  - #200 為 `playmat`／`card`、版本 2，清點數量仍為 1；
  - 觸發器原文不變，schema 物件 319；
  - 外鍵違反 0；
  - #264 世代 9；
  - 後台頁面顯示「遊戲墊」「張」。
