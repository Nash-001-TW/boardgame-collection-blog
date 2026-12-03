# 組件類型擴充與排序（2026-12-02，決策已採納）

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
