# R06-P0-C 整盒進度、雙時間與事件｜規劃（2026-11-26，候選）

對應 CURRENT_TASK #14 的 R06-P0-C（後續佇列：「整盒進度 N／M／U、雙時間、事件；前置：整盒守衛、冪等 C1／C2、事件排序選型」）。P0-B 決策 Q81、Q84 延到這裡的兩項也一併納入：每次成功清點的事件歷史（歷史 C），以及 0023 證據裡的 `countDate`。

依據（已採納）：[11/18 交接](ChatGPT-handoff-current-20261118.md)「已採納：清點、日期與歷史」第 2～8 點、「範圍、待確認與封膜」「退出／重返採 B」「事件邏輯欄位」「請求冪等與結果未知語意」；[清點基準](V2-R05-R06-R09-counting-baseline.md)「整盒完成時間 C」「重新清點雙時間 C」；[Decision-Ledger](Decision-Ledger-20261119.md) 第 14 列。

狀態：Q86～Q93 **已採納**（全採 A，DECISION_LOG R06-P0C-Q86～Q93，2026-11-26）。本文件只做靜態閱讀，未執行測試，也未讀正式資料。後續階段**需要 Migration**。

## 1. 已採納規則摘要（不重新決策）

| 主題 | 規則 |
| --- | --- |
| N／M／U | **N**：已確認、且對此副本適用的組件種類數。**M**：其中已清點且實際數量有效（非負整數，0 有效、NULL 無效）的種類數。**U**：此收藏資格未確認的組件定義數，和 N 分開計。N−M 不是缺件數 |
| 完成條件 | N>0、M=N、U=0。完成不代表沒有缺件或損壞 |
| 非完成狀態 | 下列狀態各自獨立，都**不算完成**：沒有可清點組件（N=0）、完成度不完整（U>0）、不需要清點、未完成 |
| 範圍 | 在藏和借出的副本在範圍內，但借出的不能實際清點。售出、送出、遺失退出範圍；狀態未知另外列出，視為可能漏計。封膜是操作限制，不影響是否在範圍內 |
| 完成日期 | 完成時，取目前適用組件的使用者清點日期最大值 |
| 系統確認時間 | 從未完成變成完成時，判定成功的系統時間；一般儲存不等於確認 |
| 轉換 | 完成→完成：重算完成日期，確認時間不變，不寫事件。完成→未完成：隱藏目前的雙時間，寫「失去完成」。未完成→完成：寫「達成完成」，記新的確認時間。未完成→未完成：不寫事件。失敗或版本衝突時全部不變 |
| 初次 | 起點是「尚未判定」，不保存虛構的未完成歷史。第一次就符合完成時寫「達成完成」；不符合則只保存「未完成」判定，不寫「失去」 |
| 退出／重返（B） | 退出不改最後判定，也不寫事件。只有在所有排除條件都解除後才算重返，重返時重新判定；事件時間是重判當下，不倒填 |
| 歷史 C | 保存每次成功清點，以及進入／失去完成資格的轉換。唯讀；目前值與事件在同一交易寫入，不從事件重建目前值 |
| 清點事件欄位 | 副本×組件、順序、確認數量、使用者日期、系統儲存時間、前值（同一交易寫入前的數量、日期、狀態，要區分「無紀錄／有紀錄但缺值／有值」）、當時預期數量、來源類別與操作人 |
| 轉換事件欄位 | 副本、順序、轉換類型、系統事件時間、達成時的完成日期、轉換後的 N／M／U、判定理由集合、規則版本、來源類別與操作人 |
| 冪等語意 | 同一個鍵、同樣的完整內容，原本已成功：不再寫入，重播原結果。同鍵不同內容：拒絕。鍵要綁定身分、操作類別與目標。只有確知完整回滾時，才可以用同鍵同內容重試。冪等**不能**取代版本守衛 |
| 操作人 | 人工或系統兩類；人工記錄後端驗證過的身分，系統來源不虛構人名 |

## 2. 現況盤點（2026-11-26 靜態閱讀）

| 項目 | 現況 |
| --- | --- |
| 整盒判定 | **完全沒有**。R06 只有逐列實點；R05 仍有手動的副本檢查狀態下拉選單（`v2_owned_copies.inspection_status`），依規則 1 應退役 |
| 事件表 | 沒有清點事件，也沒有完成轉換事件。適用性事件（0024）和 D1 更正收據（0023）已存在，可以參考它們的寫法 |
| 收藏層級的版本 | **0023 的收藏世代**（`d1_quantity_collection_generation`）已經在副本、組件定義、清點、品況標籤、實體來源、legacy map、收藏管理、封存等相關寫入發生時 +1（共 32 個觸發器），0024 的適用性事件也會 +1。這正好就是交接文件說的「V1：所有相關寫入者參與的集合版本」，**已經在正式環境運作** |
| 冪等 | `count` 會送 `Idempotency-Key`，但後端沒有成功結果重播，只靠 `count_revision` 擋下重複寫入。專案裡已有 4 張「命令表」（0018、0020、0021、0022：`request_key`、`request_hash`、`actor`、`result_id`，不可改刪，和業務寫入放同一個 batch），屬於交接文件說的「R11 模式」，已在正式環境運作 |
| 收藏「需要清點」欄位 | 規則已採納（既有收藏預設需要；新增純容器預設不需要），**欄位沒有實作** |
| 正式資料 | 副本 0、清點 0，沒有任何需要回填或轉換的資料 |
| 尚待對回、不可補造的 3 項 | 複查只能再確認解除；缺件／損壞的計數方式；排除原因的優先順序。這 3 項都和問題紀錄、複查有關，**列為非目標** |

## 3. 建議做法：分三階段

原本的設計很完整，但一次做完會同時碰到 Schema、事件、冪等、三個頁面。正式環境目前 0 副本，可以**先讓整盒進度看得到，再逐步補上持久化**：

| 階段 | 內容 | Migration |
| --- | --- | --- |
| **C1 讀取判定** | 伺服器端的共用函式，讀取時算出每個副本的 N／M／U、狀態與完成日期；R06 頁首顯示目前副本的整盒進度。系統確認時間在 C2 之前顯示「尚未記錄」 | 不需要 |
| **C2 事件與確認時間** | 清點事件表與完成轉換事件表；清點時在同一個 batch 寫入「清點值＋清點事件＋（必要時）轉換事件」，以收藏世代守衛；系統確認時間來自「達成完成」事件 | 需要（0027） |
| **C3 冪等重播** | 為 `count` 加命令表，同鍵同內容重播原結果 | 需要（可以和 C2 合併） |

## 4. 待使用者決策

| # | 問題 | A | B | 建議 |
| --- | --- | --- | --- | --- |
| Q86 | 怎麼分階段 | 照 §3 分三階段，先做 C1 | C1～C3 一次做完 | **A**：C1 不需要 Migration、風險低，做完就能在畫面上看到整盒進度；C2／C3 的 Schema 可以參考 C1 實際的判定結果再定 |
| Q87 | 整盒判定的並行守衛（V1／V2） | 沿用 0023 的收藏世代：判定前讀世代，寫入時以「世代未變」為條件 | 新建一個副本層級的判定版本 | **A**：收藏世代已經涵蓋所有相關寫入，也已在正式環境運作；交接文件也指出「不能只靠列數、最大 ID 或局部 revision」，而它正好不是這些。代價是同收藏不同副本的寫入也會互相衝突，但個人收藏只有一位管理者，衝突時重試即可 |
| Q88 | 事件順序（候選 G） | 採候選 G：每個副本一個遞增序號（主鍵 副本＋序號），和 0024 適用性事件同一種寫法 | 用全域自動遞增 ID 排序 | **A**：序號唯一約束可以擋下兩個請求同時寫入同一個位置；交接文件也提醒序號只負責順序，判定一致由 Q87 的世代保證 |
| Q89 | 冪等機制 | 沿用專案已有的「命令表」模式（R11 模式）：成功結果和業務寫入同一個 batch，不可改刪；不做預先宣告，回滾就不留紀錄 | C1 憑證（伺服器簽發、含到期）或 C2 預先宣告 | **A**：已在 4 個功能、正式環境運作，審查與測試方式都有前例；C1／C2 需要新的秘密值或租約設計，交接文件也記載它們的競爭問題尚未驗證 |
| Q90 | 重播期限 | 命令紀錄永久保留，不設期限（單一管理者，量很小） | 設定天數（例如 30 天），過期後同鍵不可再用 | **A**：規則要求「過期舊鍵不能當全新執行」，永久保留最簡單；每次清點一列，十年也只有數千列 |
| Q91 | 判定理由代碼與規則版本 | 規則版本 `box-v1`；理由代碼 5 個：`NO_APPLICABLE_COMPONENTS`（N=0）、`UNVERIFIED_DEFINITIONS`（U>0）、`UNCOUNTED_COMPONENTS`（M<N）、`NOT_IN_SCOPE`（退出範圍）、`COLLECTION_ARCHIVED` | 先只記規則版本，理由代碼之後再定 | **A**：轉換事件規定要存「判定理由集合」，而且空集合不等於缺值，C2 寫事件時就需要；先定最小集合，之後可以用新規則版本擴充 |
| Q92 | 收藏「需要清點」欄位 | 不在 P0-C 做，另開 P0-D；在那之前所有收藏都視為「需要清點」（和既有收藏的預設一致） | 併入 C2 一起做 | **A**：這個欄位還牽涉 R02／R04 的篩選與編輯畫面；目前規則對既有收藏的預設本來就是「需要」，延後不會判錯 |
| Q93 | C1 的整盒進度顯示在哪裡 | 只在 R06 頁首顯示目前選中副本的進度（例如「整盒進度 3／4 種已清點 · 未完成」），R05 的手動狀態暫不動 | R06、R05、R02 清單一起顯示，並同時退役 R05 手動狀態 | **A**：R05 和 R02 的版面都要逐頁確認；先在 R06 驗證判定正確，再擴充其他頁面 |

## 5. 非目標

- 問題紀錄、缺件／損壞計數、複查（3 項待對回）。
- 批次「全部符合預期」與多列一次原子提交。
- R09 卡套與套用。
- 公開網站顯示整盒進度。
- 歷史查閱頁面的完整版面（C2 只先做 R06 唯讀清單）。
- 「需要清點」欄位（Q92 選 A 時）。
- 回填任何資料。

## 6. Q86 選 A 時，C1 的大致範圍（決策後再寫工作命令）

- 新增 `src/lib/box-completion.ts`：
  - 輸入收藏 ID，以單一查詢或 `db.batch()` 讀取副本、組件定義、分類結果、適用性、清點值與日期，不得使用複合 SELECT。
  - 輸出每個在範圍內副本的 `{ n, m, u, status, completedOn, reasons }`。
  - 讀取失敗就拋出，不得回報成完成或未完成。
- R06 頁首顯示選中副本的整盒進度。換副本時跟著切換；儲存一筆清點或切換適用性後，原地重算顯示（伺服器回傳新的判定，或前端用同一份規則計算，由工作命令決定）。
- 單元測試要涵蓋第 1 節的每條規則：完成條件、0 有效／NULL 無效、不適用排除、U>0、N=0、借出、封膜、退出範圍。另做 Edge 驗收與截圖。
- 不改 Schema、不改寫入路徑（`physical-component-management.ts` 不動）。

## 7. 工作命令 `P0C1-20261126-01`：C1 讀取判定與 R06 頁首整盒進度（候選）

> **2026-11-30：已由 §8 `P0C1-20261130-02` 取代**。本節從未授權、未執行，保留為歷史；§7.2 與 §7.4 仍由 §8 沿用。

執行者：Codex（本機實作與測試）。依據：DECISION_LOG `R06-P0C-Q86～Q93`；本文件 §1、§3、§6。**不需要 Migration，不改任何寫入路徑**，正式套用時只需部署。

### 7.1 補充盤點（Claude，2026-11-26）

- 分類器（`component-classifier.ts`）把每個組件定義分成 `PHYSICAL_COMPONENT`、`LEGACY_PRODUCT`、`UNKNOWN` 三類，並提供 `canUseForInventory`。正式環境 178 個定義，其中歷史商品 149、UNKNOWN 29、已確認實體 0（2026-11-17 快照）。
- 所以有 UNKNOWN 定義的收藏，在 C1 上線後會顯示「完成度不完整」，這是規則要求的結果（U>0 不能判完成），不是錯誤。
- R06 的副本選單只列「在藏且未封膜」的副本，所以頁首只會顯示這些副本的進度。借出、封膜副本的進度要等 R05 擴充時才看得到（Q93）。

### 7.2 判定規格（`box-v1`）

對收藏 C 的每個副本 X，逐項判斷：

1. **組件分類**：取收藏 C 的全部組件定義，用 `classifyStoredComponents` 分類。
   - `PHYSICAL_COMPONENT` 且 `canUseForInventory`：**已確認組件**。
   - `UNKNOWN`，或是 `PHYSICAL_COMPONENT` 但不能用於清點（衝突、證據不符）：**資格未確認**，計入 U。
   - `LEGACY_PRODUCT`：不是實體組件，**不計入** N 或 U。
   - 分類回報 `EVIDENCE_UNAVAILABLE`：整個判定失敗，拋出錯誤，不得回報任何狀態。
2. **N**：已確認組件中，對 X 適用（`v2_component_applicability_current` 沒有 `not_applicable = 1`）的種類數。
3. **M**：N 裡面，X 的清點列 `inspection_status = 'checked'` 而且 `actual_quantity` 不是 NULL 的種類數（0 有效）。
4. **U**：收藏 C 中資格未確認的定義數（收藏層級，每個副本相同）。
5. **理由集合**（可以同時有多個，依下列順序排列）：
   - 收藏已封存：`COLLECTION_ARCHIVED`。
   - X 的 `inventory_status` 是 `sold`、`gifted_away`、`lost`：`NOT_IN_SCOPE`。
   - N=0：`NO_APPLICABLE_COMPONENTS`。
   - U>0：`UNVERIFIED_DEFINITIONS`。
   - M<N：`UNCOUNTED_COMPONENTS`。
6. **狀態**：
   - 理由集合是空的才是 `complete`；
   - 否則依第一個理由對應：`archived`、`not_in_scope`、`no_applicable_components`、`unverified`、`incomplete`。
   - `inventory_status = 'unknown'` 的副本另外標記 `inventoryUnknown: true`（可能漏計），判定照常進行。
   - 借出、封膜都照常判定，不另加理由。
7. **完成日期**：只有 `complete` 時才計算，取 N 個組件的 `counted_on` 最大值。只要有任何一個是 NULL（舊資料），完成日期就是 `null`，畫面顯示「未記錄」；不得改用 `last_checked_at`。
8. **系統確認時間**：C1 一律是 `null`，畫面顯示「尚未記錄」（C2 才會有）。
9. **讀取**：用 `db.batch()` 或單一查詢讀取副本、清點列與適用性，**不得用複合 SELECT**（#10 的段數上限）。任何讀取失敗就拋出。

### 7.3 允許修改

| 檔案 | 範圍 |
| --- | --- |
| `src/lib/box-completion.ts`（新增） | 依 7.2 的純讀取函式，例如 `readBoxCompletion(db, collectionId, { secret })`，回傳每個副本的 `{ copyId, n, m, u, status, reasons, completedOn, confirmedAt: null, inventoryUnknown, ruleVersion: 'box-v1' }`。把純計算和 D1 讀取分開，讓單元測試可以直接餵資料 |
| `tests/box-completion.test.ts`（新增） | 依 7.5 第 1 點 |
| `src/components/admin/PhysicalComponentsPanel.astro` | 清點副本區上方加「整盒進度」區塊，依 7.4；讀取失敗時只有這個區塊顯示「整盒進度暫時無法取得」，頁面其他部分照常（HTTP 仍是 200） |
| `src/lib/physical-component-admin-controller.ts` | 只限：換副本時切換顯示；清點儲存或適用性切換成功後，重新讀取頁面並替換進度區塊（沿用 P0A 重試時「抓頁面再解析」的寫法）；重抓失敗時顯示「整盒進度可能不是最新，請重新整理」。清點、適用性、日期、D1 更正的既有行為逐字保留 |
| 測試 | `tests/physical-quantity-browser.mjs`、`tests/admin-collection-detail-browser.mjs`：只增 |
| `docs/P0C1-screenshots/` | 新增截圖；不得覆寫其他截圖資料夾 |
| 本文件 §7.6 | 回報 |

不得修改：`migrations/`、`physical-component-management.ts`、`physical-component-values.ts`、`component-applicability.ts`、`component-classifier*.ts`、`shared-quantity-*.ts`、`sleeve-*.ts`、R05／R02 頁面、授權／middleware、`wrangler.json`、`astro.config.mjs`。超出範圍時停下回報。

### 7.4 畫面規格（R06 頁首，中英雙語）

- 標題「整盒進度」（Whole-box progress），顯示目前選中的副本。
- 主行：「3／4 種已清點」，加上狀態標籤：
  - 完成／Complete
  - 未完成／Incomplete
  - 沒有可清點組件／No applicable components
  - 有待確認的組件定義／Has unverified definitions
  - 不在清點範圍／Not in counting scope
  - 收藏已封存／Collection archived
- 完成時，第二行顯示「完成日期 YYYY-MM-DD · 系統確認時間：尚未記錄」；完成日期是 null 時顯示「完成日期：未記錄」。
- U>0 時加一行「另有 U 個組件定義待確認，確認前不會判定完成」。
- `inventoryUnknown` 時加一行「此副本庫存狀態未知，可能漏計」。
- 完成不代表沒有缺件或損壞：完成狀態旁加小字「完成只代表全部組件都已清點」。
- 用 `role="status"`、`aria-live="polite"` 宣告更新。沒有副本可清點時，不顯示這個區塊（沿用現有的「沒有可清點的副本」）。
- 1440／768／375 寬度都沒有整頁橫向捲動；WCAG AA；觸控目標 ≥ 44px。

### 7.5 測試與驗收

1. **單元**（`tests/box-completion.test.ts`，拋棄式 SQLite 套用 0001～0026，加上純函式測試）：
   - 完成（N=M>0、U=0）。
   - 0 是有效值；NULL 和 `needs_review`、`unchecked` 都不計入 M。
   - 不適用的組件不計入 N；全部不適用時是 N=0。
   - `LEGACY_PRODUCT` 不計入 N 或 U；`UNKNOWN` 會計入 U。
   - 售出、送出、遺失是 `NOT_IN_SCOPE`；狀態未知會標記 `inventoryUnknown`。
   - 收藏封存；借出和封膜照常判定。
   - 多個理由同時成立時的順序。
   - 完成日期取最大值；任何一個是 NULL 時回 null；不使用 `last_checked_at`。
   - 分類證據不可用時拋出；D1 讀取失敗時拋出。
   - 不得使用複合 SELECT（可以用斷言或程式檢查）。
2. **瀏覽器**（Edge 暫存 profile、`D1_A3_EDGE_LOCAL_TEST_MODE=1`、全新的空輸出資料夾）：
   - 頁首顯示進度。
   - 存一筆清點後，進度原地更新、沒有重新載入。
   - 把最後一個未清點組件設為不適用後變成完成，並顯示完成日期；恢復適用後回到未完成。
   - 換副本時顯示各自的進度。
   - 有 UNKNOWN 定義時顯示待確認提示。
   - 進度讀取失敗時只有區塊顯示錯誤，頁面仍是 200。
   - 既有的 `physical-quantity-browser.mjs` 16 項全部通過。
3. **全部回歸**：P0B §7.11 那 18 個 Node 測試檔和 5 支 Edge 腳本全跑；`npm run astro -- check`（完整、含同步，基準 6 errors）；`npm run build`。
4. **截圖**：375／768／1280 各一張「未完成」與「完成」；英文 1280 一組；讀取失敗一張。存到 `docs/P0C1-screenshots/`。
5. **回報**寫入 §7.6：
   - 新增或修改的檔案；
   - 每條測試指令與結果（通過／失敗數、結束碼）；
   - 修改了哪些既有斷言及理由；
   - 截圖清單；
   - 沒有執行的項目；
   - 殘留的暫存路徑。

### 7.6 Codex 執行回報

（待填）

### 7.7 禁止事項

- 網路存取、任何遠端或正式操作、commit、push；
- git worktree、node_modules junction、在 repo 內建立整份專案副本；
- `git reset --hard`／`checkout -- .`／`clean`／`stash`；
- 覆寫其他截圖資料夾；
- 讀取或複製 `.env`、`.dev.vars`、`backups/`、`*.sql` 備份。

暫存資料放在 repo 外的系統暫存目錄，結束前自行清除；刪不掉時回報路徑。

---

## 8. 修訂版工作命令 `P0C1-20261130-02`（2026-11-30 已授權）

> 狀態：2026-11-30 使用者「全採建議，交 Codex」，Q228～Q232 **已採納**，本命令**已授權**在本機實作（DECISION_LOG P0C1-AUTH）。取代 §7 的 `P0C1-20261126-01`（§7 保留為歷史，從未授權、未執行）。判定規格 §7.2（`box-v1`）與畫面規格 §7.4 **沿用**，本節只改下列差異；沒有改動已採納的 Q86～Q93。
> 仍然不需要 Migration，不改任何寫入路徑與 API。執行者：Codex（本機、不連網）；審查與測試重跑由 Claude。

### 8.1 為什麼要更新（Claude 靜態核對，2026-11-30）

| 項目 | 2026-11-26 草稿 | 現況與影響 |
| --- | --- | --- |
| 更新方式 | 每次清點或適用性成功後，重新抓整頁 | 整頁會重跑分類證據查詢，正式統計平均約 **4,350 列／次**（11-26：152 次、66 萬列），另加頁面其他查詢；伺服器儲存本身也跑一次。推估每筆多讀約 5,000 列，清點 21 項約多 10 萬列 → **Q228** |
| 分類 | 進度另外呼叫一次 `classifyStoredComponents` | 頁面已呼叫一次，但只傳有 `physical_creation_token` 的定義；U 需要**全部**定義。證據查詢的讀取量與傳入 ID 數無關（每次都讀全部定義），所以合併成一次呼叫即可，不多讀 → **Q229** |
| #36 新增並清點 | 不存在 | `refreshComponentLists()` 已會抓新頁面並替換清點清單與組件清單；進度區塊也要從同一份新頁面替換，否則會過時 → **Q230** |
| 清點清單精簡版（R06-COMPACT） | 不存在 | 進度區塊要放在 `[data-count-picker]` 與 `[data-count-list]` 附近，不可撐高每列，也不可改清點列版面 |
| #37 組件照片 | 不存在 | 照片不影響判定；照片中繼資料讀取失敗不得影響進度 |
| 適用性 | 同 | 沿用 `v2_component_applicability_current`；頁面已有 `readApplicabilityHistory`，進度另讀目前值 |
| Migration 範圍 | 測試套用 0001～0026 | 改為 **0001～0028** |
| C2 的 Migration 編號 | 0027 | 0027、0028 已使用；C2 屆時取 **0029 以後** |
| 測試分工 | Codex 全跑 | Codex 沙箱 `tsx` 常以 `uv_os_get_passwd ENOMEM` 失敗；可用替代載入方式並註明，**由 Claude 以原 `tsx` 重跑才算已驗證** |
| 正式資料 | 副本 0、組件 0 | 已有 #262、副本 #1 與組件（使用者上傳過 21 張照片）；組件數量與清點狀態未重新查詢 |

### 8.2 決策 Q228～Q232（2026-11-30 已採納，全採 A）

| 編號 | 項目 | A | B | 建議 |
| --- | --- | --- | --- | --- |
| Q228 | 儲存後怎麼更新進度 | 前端用**與伺服器相同的純函式**重算，只採用伺服器已回覆成功的清點值、日期與適用性；不再讀資料庫 | 每次成功後重抓整頁（原草稿） | **A**：不多讀。代價是另一分頁同時修改時，要重新整理才看得到；因此任何儲存失敗、結果未知、衝突或重抓失敗，都把區塊標為「可能不是最新，請重新整理」，且在重新整理前不顯示「完成」。伺服器首次輸出仍是唯一權威判定，寫入守衛不變。第三種做法（新增輕量讀取 API）要多一個介面，暫不建議 |
| Q229 | 分類次數 | 頁面只分類一次，傳入該收藏全部定義 ID；清點清單仍只用原本那批 | 進度另外再分類一次 | **A**：B 每開一次頁面多讀約 4,350 列 |
| Q230 | 新增組件（#36）後 | 使用 `refreshComponentLists()` 已抓回的新頁面，同時替換進度區塊與資料 | 不更新，等重新整理 | **A**：不增加請求 |
| Q231 | 部分讀取失敗 | 進度資料讀取失敗時只有進度區塊顯示錯誤，頁面 200；分類證據不可用時，進度也顯示「暫時無法取得」，不顯示任何狀態 | 整頁 503 | **A**（同 §7.3）；既有共用讀取（收藏、定義、清點）失敗仍維持原本的 503 |
| Q232 | 正式驗收 | 部署後與 #23 一起由你操作、Claude 唯讀確認 | 分開 | **A**：同一個收藏、同一個副本一次看完 |

### 8.3 判定與資料流（差異）

1. `src/lib/box-completion.ts` 分成兩層：
   - 純函式 `evaluateBoxCompletion(input)`：不碰資料庫、不 import 伺服器模組，前後端共用；輸入副本狀態、分類結果、適用性、清點值，輸出 §7.2 的結果。
   - `readBoxCompletionInput(db, collectionId)`：只讀副本、全部定義 ID、清點列（含 `inspection_status`、`counted_on`）、不適用目前值。**分類結果由呼叫端傳入**，本函式不分類。用 `db.batch()`，不用複合 SELECT。
2. `PhysicalComponentsPanel.astro`：一次分類全部定義；進度輸入以 JSON 內嵌（`<` 需跳脫），只含**可操作副本**的 ID、狀態、N 的定義 ID、清點值、日期、適用性與 U 數；**不得內嵌** token、簽章、notes、操作人或證據內容。
3. 前端：清點成功用回覆的 `countedOn` 與送出的 `actual` 更新；適用性成功用既有回覆更新；副本切換即時換算。`counted` 只代表伺服器已成功回覆。
4. 標記過時（Q228）：逾時、`SERVICE_UNAVAILABLE`、衝突、`COMPONENT_NOT_APPLICABLE`、未知回應 → 顯示「可能不是最新」。之後同一列確認成功仍保留標記，直到頁面重新載入或 `refreshComponentLists()` 成功。
5. 預期數量更正（D1）、退役、組件編輯：沿用既有重載流程，由伺服器重新判定。
6. 收藏封存、沒有可清點副本、N=0、U>0、0 與 NULL、日期缺漏：完全依 §7.2。

### 8.4 允許修改

| 檔案 | 範圍 |
| --- | --- |
| `src/lib/box-completion.ts`（新增） | §8.3 第 1 點 |
| `src/components/admin/PhysicalComponentsPanel.astro` | 一次分類、進度區塊、內嵌資料；既有輸出與行為不變 |
| `src/lib/physical-component-admin-controller.ts` | 只限 §8.3 第 3～4 點與 Q230；清點、適用性、日期、D1 更正、#36、#37 的既有行為不變 |
| `src/styles/admin-theme.css` | 必要時 |
| `tests/box-completion.test.ts`（新增） | §8.5 |
| `tests/physical-quantity-browser.mjs`、`tests/admin-collection-detail-browser.mjs` | 只增 |
| `docs/P0C1-screenshots/` | 新增 |
| 本文件 §8.7 | Codex 回報 |

不得修改：§7.3 列出的禁止檔案，以及 `migrations/`、`component-photo*`、`public-*`、`relation-*`、`cross-layer-*`、`wrangler.json`、`astro.config.mjs`、middleware、依賴。超出範圍時停下回報。

### 8.5 測試與驗收

| 編號 | 情境 | 預期 |
| --- | --- | --- |
| B01 | N=M>0、U=0 | 完成；完成日期取最大值 |
| B02 | 實點 0／NULL、`unchecked`／`needs_review` | 0 有效；其餘不計入 M |
| B03 | 部分／全部不適用 | 不計入 N；全部時為「沒有可清點組件」 |
| B04 | `LEGACY_PRODUCT`／`UNKNOWN`／實體但不可清點 | 前者不計；後兩者計入 U |
| B05 | 售出、送出、遺失、未知、借出、封膜、收藏封存 | 依 §7.2；理由順序固定 |
| B06 | 任一日期為 NULL | 完成但日期「未記錄」；不使用 `last_checked_at` |
| B07 | 分類證據不可用、D1 讀取失敗 | 不回報狀態；只有進度區塊顯示錯誤 |
| B08 | 伺服器結果與前端重算 | 同一輸入逐欄相同（用同一組案例測兩端） |
| B09 | 存一筆清點 | 進度原地更新，**網路紀錄沒有新的 GET** |
| B10 | 設為不適用／恢復 | 進度改變，完成與完成日期隨之出現／消失 |
| B11 | 換副本 | 顯示各自進度，未存的輸入行為不變 |
| B12 | 儲存逾時、衝突、未知結果 | 顯示「可能不是最新」，不顯示完成 |
| B13 | #36 新增並清點、新增但清點失敗 | 進度與清單一起更新；失敗時不誤報 |
| B14 | 內嵌資料 | 不含 token、簽章、notes、操作人；含 `<` 的名稱不會破壞頁面 |
| B15 | 頁面讀取量 | 分類只執行一次；Miniflare 比對修改前後 `rows_read`，增加量要列出，**超過 300 列或 10% 就停下回報**。〔2026-11-30 修訂，P0C1-B15-REV：以正式規模合成資料（基準至少 3,500 列，約 20 與 60 個組件各一次）判定；極小資料只記錄，不當停止條件〕 |
| B16 | 1440／768／375、中英文、鍵盤、`role=status` | 沒有橫向捲動；觸控 ≥44px；清點列高度不變 |
| B17 | 既有功能 | `physical-quantity-browser`、`admin-collection-detail-browser` 既有項目全數通過 |

- Node：`box-completion`，加上 P0B §7.6 的 18 個檔（改用 0001～0028）、`component-photo`、`migration-0025`。`tests/` 中已知過時項目（CURRENT_TASK #43）照實列出，不得為通過而改。
- 瀏覽器：`physical-quantity`、`admin-collection-detail`、`sleeve-workflow`、`sleeve-shortage`、`admin-dashboard`；每支用全新空輸出資料夾。
- `astro check` 維持 6 個既有錯誤；`npm run build`。
- 截圖：1280／768／375 的「未完成」「完成」「可能不是最新」，英文 1280 一組，讀取失敗一張。使用者確認後才談提交。

### 8.6 限制、部署與回退

- 本機實作；不連網、不碰正式 D1、不提交、不推送、不部署；不做 worktree、`reset`、`clean`、`stash`；不讀 `.env`、`.dev.vars`、`backups/`、`*.sql` 備份。
- 暫存放 repo 外；刪不掉的列出，由 Claude 清除。
- 部署另行授權。正式抽查依 API-READ-AUTH，只開必要頁面。
- 回退：只有讀取與顯示，回退部署即可。

### 8.7 Codex 執行回報

**2026-11-30（Asia/Taipei）｜首輪歷史紀錄。原 B15 口徑以極小樣本觸發停止，後續已依 P0C1-B15-REV 續作。**

同一隔離 Miniflare D1 資料庫使用 Migration 0001–0028，內含兩個副本（一個可清點）、兩個定義（一個已確認）與一筆清點。以同一 R06 頁面比對基準 `6070e562` 的面板和工作樹面板。D1 `rows_read` 為 **40 → 48，+8 列（+20.00%）**，分類呼叫 **1 → 1**。20% 超過 10% 門檻。此數據來自合成資料，正式環境未量測。

| 檔案 | 變更 |
| --- | --- |
| 新增 `src/lib/box-completion.ts` | 批次讀取、分類投影、前後端共用純判定 |
| 新增 `tests/box-completion.test.ts` | 純判定、瀏覽器版 bundle 對照、隔離 D1 頁面量測與故障注入 |
| 修改 `src/components/admin/PhysicalComponentsPanel.astro` | 全收藏一次分類、保留受控定義清單篩選、伺服器初始進度與精簡 JSON |
| 修改 `src/lib/physical-component-admin-controller.ts` | 副本切換、成功回覆後重算、過時鎖定、沿用建立後清單刷新 |
| 修改本文件 §8.7 | 本次回報 |

刪除檔案、修改既有斷言或調整既有測試均為零。兩支瀏覽器測試擴充及截圖在 B15 停止點尚未完成。API、寫入路徑與 Schema 未改。

| 編號 | 測試 | 結果 |
| --- | --- | --- |
| B01 | 完成且日期取最大值 | 已執行通過 |
| B02 | 0、NULL、非 checked、無效數量 | 已執行通過（非 checked 共用投影旗標案例，兩個 DB 狀態未逐一播種） |
| B03 | 部分／全部不適用 | 已執行通過（純判定） |
| B04 | 三類分類與不可清點的實體 | 已執行通過 |
| B05 | 封存、退出、未知、借出及原因順序 | 已執行通過（判定）；封膜照常判定的獨立案例未涵蓋。B14 有驗證封膜副本不進頁面 JSON |
| B06 | 日期缺漏 | 已執行通過（完成日期為 null）；畫面文字未涵蓋 |
| B07 | 證據與進度讀取失敗 | 已執行通過（均為 200、顯示暫時無法取得、保留清點清單、沒有進度資料） |
| B08 | 同案例逐欄比較伺服器模組和瀏覽器 esbuild bundle | 已執行通過（包含 JSON 往返，不含瀏覽器事件整合） |
| B09 | 成功後原地更新、零 GET | 未執行；瀏覽器斷言尚未新增 |
| B10 | 適用性來回與完成日期 | 未執行 |
| B11 | 切換副本及未儲存輸入 | 未執行 |
| B12 | 過時提示與後續成功維持鎖定 | 未執行 |
| B13 | 新增並清點與新增後清點失敗 | 未執行 |
| B14 | JSON 精簡與含 `</script>` 名稱 | 已執行通過（頁面與 JSON 斷言） |
| B15 | 隔離 Miniflare 完整頁面讀取量 | 已執行未通過，40 → 48 列（+20.00%） |
| B16 | 版面、鍵盤、觸控與雙語 | 未執行 |
| B17 | 既有瀏覽器功能 | 未執行 |

- `node --import tsx --test tests/box-completion.test.ts` 結束碼 1，`uv_os_get_passwd returned ENOMEM`，測試未開始。
- `node --experimental-transform-types --import <data: 解析器> --test tests/box-completion.test.ts` 結束碼 1。Node 24 的記憶體內 `registerHooks` 解析器為無副檔名的相對匯入補上 `.ts`。結果為 2 通過、1 失敗，失敗訊息為 `B15 exceeded the adopted read budget`，同組 B07、B14 斷言先於門檻斷言執行完畢。Claude 原版 tsx 重跑未執行。
- `npx --no-install astro check` 首輪結束碼 1，403 檔、8 錯誤、0 警告、28 提示。其中兩個本次型別錯誤已在 B15 前修正（狀態的字面型別與 DOM append 型別），修正後未重跑，最終 6 錯誤基準未驗證。
- P0B 18 檔、照片和 Migration 0025 回歸、五支瀏覽器腳本、`npm run build`、截圖均未執行。build 的 prebuild 含 Wrangler types，留待 Claude 在確認本機設定後執行。

停止後的未決事項是如何在不變更已採納讀取規則的前提下達到 B15 門檻。清點、適用性、D1 更正、照片、清點列高度與刷新流程的瀏覽器回歸尚未確認。未執行完整測試驗證。未提交、未推送、未部署。替代載入器無暫存檔，Miniflare 目錄已由 fixture 清理。

最終 `git diff --check` 結束碼 0，只有 Git 的 safe.directory 與換行提示。Astro check 更新本機生成檔 `.astro/content.d.ts`、`.astro/types.d.ts`，兩檔保留。

#### 2026-11-30（Asia/Taipei）｜P0C1-B15-REV 續作結果

本機實作及 B01–B17 已執行通過。五支 Edge 腳本結束碼皆為 0。Node 回歸保留兩個已知 Migration 0026 斷言失敗，build 未執行。Claude 原版 tsx 重跑與正式環境驗收尚待進行。

| 檔案 | 變更 |
| --- | --- |
| 新增 `src/lib/box-completion.ts` | 批次讀取、分類投影、前後端共用判定 |
| 新增 `tests/box-completion.test.ts` | 判定、前後端逐欄比對、D1 資料庫與讀取量案例 |
| 修改 `src/components/admin/PhysicalComponentsPanel.astro` | 一次分類、進度、內嵌 JSON、進度區專用空白樣式 |
| 修改 `src/lib/physical-component-admin-controller.ts` | 回覆確認後重算、副本切換、過時鎖定、清單刷新 |
| 修改 `tests/physical-quantity-browser.mjs`、`tests/admin-collection-detail-browser.mjs` | 增加整盒進度情境與斷言 |
| 新增 `docs/P0C1-screenshots/` | 11 張 PNG。中文未完成、完成、過時各三種寬度，英文及讀取失敗各一張 |
| 修改本文件 §8.7 | 本機驗收回報 |

沒有刪除檔案。既有回歸斷言均保留。依 P0C1-B15-REV，原先對極小樣本的增量斷言改為記錄值，將 300 列與 10% 的門檻套用於基準至少 3,500 列的兩次正式規模合成量測。新瀏覽器日期斷言先正規化 HTML 排版空白，再比較重算和重載日期。原有適用性對話框 helper 新增可選的列選擇器，原呼叫和斷言保持原樣。截圖審查發現全站狀態樣式保留縮排，已在進度區局部改用正常空白規則並重拍。清點列高度在瀏覽器實測相同。

| B | 測試 | 結果 |
| --- | --- | --- |
| B01 | N=M>0、U=0、完成日期取最大值 | 已執行通過 |
| B02 | 0、NULL、無效數量，D1 各自播種 unchecked 和 needs_review | 已執行通過 |
| B03 | 部分／全部不適用 | 已執行通過 |
| B04 | LEGACY_PRODUCT、UNKNOWN、不可清點的實體 | 已執行通過 |
| B05 | 退出、未知、借出、封膜、封存與理由順序 | 已執行通過。獨立封膜副本在 box-v1 判定可完成，頁面省略其資料 |
| B06 | 舊清點缺日期，雙語可見「未記錄」 | 已執行通過 |
| B07 | 注入證據與進度讀取失敗，頁面 200、清點清單可用 | 已執行通過 |
| B08 | 同組案例經伺服器模組與瀏覽器版 bundle 逐欄比對 | 已執行通過 |
| B09 | 清點成功原地重算，CDP 網路紀錄零新增 GET | 已執行通過 |
| B10 | 設為不適用及恢復，完成與日期出現／消失，兩次零新增 GET | 已執行通過 |
| B11 | 切換副本更新進度，沿用確認與未存輸入行為 | 已執行通過 |
| B12 | 逾時、SERVICE_UNAVAILABLE、衝突、COMPONENT_NOT_APPLICABLE、未知回應 | 已執行通過。同列成功重試仍過時，重載或成功刷新清單後恢復 |
| B13 | 建立並清點、建立後清點失敗 | 已執行通過。成功使用原有一次頁面 GET 刷新，清點失敗保留未清點 |
| B14 | 精簡 JSON、排除敏感欄位與含 `</script>` 的名稱 | 已執行通過 |
| B15 | Miniflare 完整頁面基準與新版讀取量 | 已執行通過，數據如下 |
| B16 | 雙語、1440／768／375、鍵盤、live region、對比、44px 和列高度 | 已執行通過。真實報讀器未實測 |
| B17 | physical-quantity、admin-collection-detail 及照片模式既有流程 | 已執行通過 |

| B15 合成資料 | 變更前 | 變更後 | 增加 | 分類呼叫 |
| --- | ---: | ---: | ---: | --- |
| 極小，僅記錄 | 40 | 48 | 8（20.00%） | 1 → 1 |
| 21 個受控組件 | 3,839 | 3,910 | 71（1.85%） | 1 → 1 |
| 61 個受控組件 | 4,279 | 4,470 | 191（4.46%） | 1 → 1 |

B15 採 Migration 0001–0028 的同一隔離 Miniflare D1、同一頁面與基準面板 `6070e562`。量測前加入 264 筆 V2 收藏、178 筆分散定義、264 筆副本、256 筆 V1 收藏、434 筆對照，受控組件透過現有服務建立及清點。

| 指令 | 實際輸出 |
| --- | --- |
| `node --import tsx --test tests/box-completion.test.ts`（首輪） | 結束碼 1，`uv_os_get_passwd returned ENOMEM`，測試未開始 |
| `node --experimental-transform-types --import <data: 解析器> --test tests/box-completion.test.ts` | 結束碼 0，3 通過、0 失敗 |
| 同一 Node 載入方式，`--test` 加上 P0B §7.6 全部 18 檔及 `tests/component-photo.test.ts`、`tests/migration-0025.test.ts` | 結束碼 1，231 通過、2 失敗。兩項皆在 `migration-0026.test.ts:22`，production upgrade 和 filename order 預期檔案只到 0026，實際含 0027、0028 |
| `node tests/physical-quantity-browser.mjs <新輸出目錄>` | 結束碼 0，原 15 項及後續日期、建立與 B09–B13、B16 均輸出 PASS |
| `node tests/physical-quantity-browser.mjs <新輸出目錄> --photos` | 結束碼 0，5 個照片檢查輸出 PASS |
| `node tests/admin-collection-detail-browser.mjs <新輸出目錄>` | 結束碼 0，`Checks passed: 74` |
| `node --experimental-transform-types --import <data: 解析器> tests/sleeve-workflow-browser.mjs <新輸出目錄>` | 結束碼 0，5 組 PASS |
| `node tests/sleeve-shortage-browser.mjs <新輸出目錄>` | 結束碼 0，`8 shortage browser checks passed.` |
| `node tests/admin-dashboard-browser.mjs <新輸出目錄>` | 結束碼 0，`7 browser checks passed` |
| `npx --no-install astro check` | 結束碼 1，404 檔、6 個既有錯誤、0 警告、28 提示 |
| `git diff --check` | 結束碼 0 |
| `npm run build` | 未執行。本機有環境檔，無法確認 prebuild 的 Wrangler types 會避開機密檔 |

替代載入器使用 Node 24 的 `registerHooks`，原解析器對無副檔名的相對匯入拋出 `ERR_MODULE_NOT_FOUND` 時補上 `.ts`。五支瀏覽器腳本均以本機 Edge、隔離 SQLite、loopback 及各自全新的輸出目錄執行。完整 Node 回歸仍是 231／233，Claude 需重跑。API、寫入路徑與 Schema 未改。未提交、未推送、未部署。

Astro 更新的生成檔為 `.astro/content.d.ts`、`.astro/types.d.ts`。替代載入器無檔案，Miniflare 在測試結束時清理。沙盒拒絕遞迴清理命令，下列是尚存的瀏覽器產物目錄（皆位於 `D:\TEMP`）：

- `P0C1-admin-collection-detail-04ce3030-d9d4-459d-b6a3-ffd0b8a91b63`
- `P0C1-admin-dashboard-a6650813-1eea-4cb5-a064-f0e45721a7e4`
- `P0C1-detail-reviewed-58b37285-a38a-4f5e-8274-0cc8403441da`
- `P0C1-photos-3e07f028-39d3-4141-a9f7-33bda73a733e`
- `P0C1-physical-final-bdc96412-6797-4321-b55d-7f2fe6d75502`
- `P0C1-physical-layout-51bce19e-1d2a-4892-befe-87684c37ba5e`
- `P0C1-physical-quantity-dbaa1c34-48a3-46da-9ad4-1cfee749e548`
- `P0C1-physical-retry-a775bf9e-dc05-45c6-aba3-e09776cef8c2`
- `P0C1-physical-reviewed-d44c5dac-70dc-478b-b119-29357c495485`
- `P0C1-sleeve-shortage-b5a9caa3-4d4d-4861-a8e9-a8c35e351f49`
- `P0C1-sleeve-workflow-14a44128-3495-401c-80fe-80e7e4710451`

#### 2026-11-30（Asia/Taipei）｜第一次審查退回三項修正

三項修正已實作並在本機重跑指定驗證。新增、編輯、指派失敗或結果不明時，整盒進度標為可能過時。D1 更正結果不明或因狀態變更遭拒也會標記過時。現有重載流程與儲存通知保留。未提交、未推送、未部署。

| 修改檔案 | 變更與驗證 |
| --- | --- |
| `src/components/admin/PhysicalComponentsPanel.astro` | 無可清點副本時只分類既有受控定義。有可清點副本時以全部定義分類一次 |
| `src/lib/physical-component-admin-controller.ts` | 補上儲存失敗過時標記。刷新抓頁前記錄變更序號與在途操作，有重疊時仍替換清單，進度保持過時 |
| `tests/box-completion.test.ts` | 新增同一未受控收藏的封膜／解封案例，分別斷言證據查詢 0／1 次。封膜時沒有進度區塊，解封後顯示 U=1 |
| `tests/physical-quantity-browser.mjs` | 新增已提交但回覆逾時的新增、遭拒編輯，以及快照與未知清點結果／在途清點重疊的案例。既有 D1 更正逾時及狀態變更測試增加過時斷言 |
| 本文件 §8.7 | 將首輪停止文字標成歷史紀錄，追加本次結果 |

既有斷言均保留。新增的瀏覽器案例從完成狀態確認儲存失敗會隱藏完成日期，並在釋放刷新回覆後檢查清單確實換新、進度仍過時。指派走與編輯共用的失敗分支，本輪未新增獨立的指派失敗注入。原 11 張截圖狀態未受三項修正影響，保留原檔。本輪未新增或刪除原始檔案。

| Miniflare R06 頁面（基準 `6070e562` → 本輪） | `rows_read` | 證據查詢 |
| --- | ---: | ---: |
| 只有未受控定義、無可清點副本 | 15 → 15 | 0 → 0 |
| 極小樣本，僅記錄 | 40 → 48（+8，20.00%） | 1 → 1 |
| 21 個受控組件 | 3,839 → 3,910（+71，1.85%） | 1 → 1 |
| 61 個受控組件 | 4,279 → 4,470（+191，4.46%） | 1 → 1 |

同一未受控收藏解封後測得 1 次證據查詢。兩組正式規模 B15 合成量測仍符合門檻。

| 本輪指令 | 實際輸出 |
| --- | --- |
| `node --import tsx --test tests/box-completion.test.ts` | 結束碼 1，`uv_os_get_passwd returned ENOMEM`，測試未開始 |
| `node --experimental-transform-types --import <記憶體內相對匯入解析器> --test tests/box-completion.test.ts` | 結束碼 0，3 通過、0 失敗 |
| `node tests/physical-quantity-browser.mjs <新目錄>` | 結束碼 0。原 15 項及日期、建立、B09–B13、B16 通過，新增兩組 review 檢查均輸出 PASS |
| `node tests/physical-quantity-browser.mjs <新目錄> --photos` | 結束碼 0，5 項 PASS |
| `node tests/admin-collection-detail-browser.mjs <新目錄>` | 結束碼 0，74 項通過 |
| `node --experimental-transform-types --import <記憶體內相對匯入解析器> tests/sleeve-workflow-browser.mjs <新目錄>` | 結束碼 0，5 組 PASS |
| `npx --no-install astro check` | 結束碼 1，404 檔、6 個基準錯誤、0 警告、28 提示 |
| `git diff --check` | 結束碼 0 |

Claude 在本次修正前以原版 tsx 重跑 234／236，兩項為 Migration 0026 寫死 26 檔的既有失敗。本輪未重跑完整 Node 回歸、build 或正式環境驗收。API、寫入路徑及 Schema 未改。替代載入器沒有建立檔案，Miniflare 暫存已由 fixture 清理。Astro 生成檔 `.astro/content.d.ts`、`.astro/types.d.ts` 保留。除先前列出的目錄，本輪新增的瀏覽器暫存如下：

- `D:\TEMP\P0C1-review-physical-quantity-c1f2c744-be44-48f2-bd57-60b0bf75bab8`
- `D:\TEMP\P0C1-review-physical-quantityphoto-803943e1-4500-4a58-af68-7a22fc9168d0`
- `D:\TEMP\P0C1-review-admin-collection-detail-c87b5f77-ee4b-4354-a3ce-2f63570ef45c`
- `D:\TEMP\P0C1-review-sleeve-workflow-ff0d06a4-2f61-44d2-9940-e6316983f2a8`
