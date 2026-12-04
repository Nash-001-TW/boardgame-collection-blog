# 操作流程改善｜第三批規劃：組件批次、免清點、離藏與借出（2026-12-02，決策已採納）

狀態：Q320～Q336 **已採納**（2026-12-02 全採 A，含 §7 補充契約與 §8）；WF3-A 工作命令（§9）已授權本機實作；WF3-B 工作命令（§12）已授權本機實作（2026-12-03）；WF3-C 工作命令（§13）已實作、0032 已正式套用並部署（Worker `82e20080`，2026-12-03），使用者已登入驗收。只做靜態閱讀；正式 D1 沒有讀取（見 §6）。對應 CURRENT_TASK #47。

第三批原本包含「組件批次、免清點（R06-P0-D）、到貨、離藏與借出」（[第一批規劃 §1](workflow-batch1-plan-20261201.md)）。其中到貨已在 WF2-B 完成，本批只剩三項。前提沿用已採納的規則：**免清點只放收藏層級**。

## 1. 目標

- **組件批次**：一次輸入多個組件，不必一筆一筆存。
- **免清點**：遊戲墊、收納盒這類不需要清點的收藏可以標記起來，不再一直出現「待清點」。
- **離藏與借出**：副本可以登記借出、歸還、售出、送出、遺失，並保留紀錄。

## 2. 現況核對（2026-12-02，靜態閱讀）

| 項目 | 現況 | 影響 |
| --- | --- | --- |
| 組件新增 | 組件頁一次只能新增一筆，透過 `writePhysicalComponent` 的 `create`：帶簽章 token，寫入 `physical_creation_token`；有「新增時順便清點」（#36）。若在「已判定整盒完成」之後新增組件，要記錄「失去完成」事件（P0-C2 E12） | `physical-component-management.ts` 屬於 AGENTS.md 的**高敏感區**；在伺服器端做批次，要一起處理簽章、冪等與整盒事件 |
| 需要清點 | 沒有欄位。P0-C 的 Q92 已決定「另開 P0-D；在那之前所有收藏都視為需要清點」 | 需要 Migration |
| 收藏進度卡 | `collection-progress.ts`：組件步驟「有組件 → 完成；沒有 → 選做」，清點步驟「有組件 → 依副本判定」 | 免清點要在這裡加入「不需要」的狀態 |
| 副本狀態 | `v2_owned_copies.inventory_status` 已有 `in_collection`、`loaned`、`sold`、`gifted_away`、`lost`、`unknown`（Migration 0007）。**程式中沒有任何地方會寫入這個欄位**；新增副本時一律是 `in_collection` | 離藏與借出需要新的寫入路徑；沒有借給誰、何時歸還的欄位，也沒有歷史 |
| 已在讀取副本狀態的地方 | 收藏進度與頁首（在藏＋借出才算持有）、整盒判定（售出、送出、遺失、未知不列入判定範圍；借出列入範圍但不能清點）、卡套缺口（只計在藏＋借出）、適用性與清點（只有在藏且已拆封的副本可以操作）、公開網站的持有數（只計在藏） | 狀態一改，這些地方都會跟著變；規則都已經存在，**不需要重新設計**，只要確保寫入時事件一致 |

## 3. 決策（已採納）

### WF3-A 組件批次

| 編號 | 問題 | A（已採納） | B | 理由 |
| --- | --- | --- | --- | --- |
| Q320 | 怎麼寫入 | 組件頁新增「批次新增」：輸入多列後，由前端**逐筆**呼叫既有的 `create` API，每列各有自己的 token 與冪等鍵；畫面逐列顯示結果，失敗的列保留下來可以重送。不改高敏感的寫入程式 | 伺服器一次 batch 全部寫入（全有或全無） | A 不碰高敏感區，整盒事件也照既有邏輯處理；代價是可能部分成功，但每列狀態都看得到，可以重送 |
| Q321 | 輸入方式 | 表格逐列輸入（名稱、類型、預期數量、單位），也支援從試算表貼上（Tab 分隔：名稱、數量；類型與單位用整批預設值） | 只能逐列輸入 | 組件表通常本來就在說明書或試算表裡 |
| Q322 | 一次幾列 | 最多 50 列 | 不設上限 | 逐筆送出，50 列大約需要數十秒；也受到既有每分鐘寫入次數的限制 |

### WF3-B 免清點（R06-P0-D，需要 Migration）

| 編號 | 問題 | A（已採納） | B | 理由 |
| --- | --- | --- | --- | --- |
| Q323 | 欄位 | 收藏層新增 `counting_mode`，值為 `required`（需要清點）或 `not_required`（免清點），預設 `required` | 三種值，另加「之後再說」 | 已採納前提是只放在收藏層；兩種值就夠了 |
| Q324 | 免清點的效果 | 進度卡的「組件」與「清點」改為「不需要（免清點）」，不再列為待辦；組件頁照常可以新增組件和清點（不阻擋），整盒進度照常計算，只是不催 | 隱藏組件頁 | 只是不催，不刪除也不阻擋，可以隨時改回 |
| Q325 | 預設與既有資料 | 既有收藏一律為 `required`（不回填）；新增收藏時，類型是配件就預設免清點，其他預設需要清點，都可以改 | 新增時一律需要清點 | 配件最常不需要清點，但既有資料不自動改，避免猜錯 |
| Q326 | 在哪裡修改 | 收藏的基本資料頁（沿用既有 revision 守衛）；新增收藏與登錄新購入頁各加一個選項 | 只在基本資料頁 | 建立當下就能決定，少一次回頭修改 |

### WF3-C 離藏與借出（需要 Migration）

| 編號 | 問題 | A（已採納） | B | 理由 |
| --- | --- | --- | --- | --- |
| Q327 | 在哪一層 | 副本層：副本頁每一份副本提供「借出、歸還、售出、送出、遺失」，以及把離藏的副本改回在藏 | 收藏層 | 狀態欄位本來就在副本上；同一收藏可能一份在藏、一份借出 |
| Q328 | 要不要留紀錄 | 新增事件表：每次變更記錄前後狀態、使用者填的日期（預設今天）、對象（借給誰／賣給誰，選填，僅後台可見）、備註與冪等鍵；副本狀態和事件在同一個 batch 寫入 | 只改狀態，不留紀錄 | 借出最需要知道「借給誰、什麼時候借的」 |
| Q329 | 售價 | 本批不記售價與損益，售價可以寫在備註；成本規則不變 | 記售價並計算損益 | 損益牽涉採購成本規則，應另外規劃 |
| Q330 | 收藏狀態要不要跟著改 | 不自動改收藏狀態；收藏頁首的「持有副本」本來就只算在藏＋借出。最後一份離藏時，提示可以到基本資料改收藏狀態 | 自動把收藏改為已售出等狀態 | 避免一份副本的操作意外改到收藏層 |
| Q331 | 可以改回嗎 | 可以：售出、送出、遺失都能改回在藏（例如登記錯誤或失而復得），同樣留下事件；`unknown` 也能改成任一狀態 | 不可改回 | 登記錯誤需要能修正，事件會保留來回的完整經過 |
| Q332 | 整盒進度怎麼連動 | 依既有規則：副本離開判定範圍時，保留最後一次判定，不寫「失去完成」；回到在藏時重新判定。實作時沿用 `box-completion-write.ts` 的規則，不另訂新規則 | 離藏時把整盒完成記為失去 | 依 P0-C2 E12「已售出和未知副本保留最後判定」 |

## 4. 分階段

| 命令 | 內容 | Migration | 高敏感區 |
| --- | --- | --- | --- |
| WF3-A | 組件批次（Q320～Q322） | 不需要 | 不改（逐筆呼叫既有 API） |
| WF3-B | 免清點（Q323～Q326） | 需要（新增一欄） | 收藏寫入與進度判定；不動清點寫入 |
| WF3-C | 離藏與借出（Q327～Q332） | 需要（事件表） | 副本狀態寫入與整盒事件 |

建議依 A → B → C 的順序：A 風險最低，B 的影響範圍清楚，C 牽涉的地方最多，放在最後。每一階段都照既有流程：版面確認 → Codex 實作 → Claude 審查 → 截圖 → 本機提交 → Migration 授權與套用 → 部署授權 → 登入驗收。

## 5. 非目標

第四批（待辦工作台與導覽）、售價與損益、借出到期提醒、批次修改副本狀態、組件批次的伺服器端原子寫入、公開網站顯示借出狀態、採購清單改為最新在前（Q316，另案）。

## 6. 待確認（需要授權才能讀正式 D1）

以下兩項會影響 Q325 與 WF3-C 的驗收重點，但不影響決策方向。讀取量很小：各 1 句 `GROUP BY`，只回傳計數，不讀個別資料。

1. 正式環境副本的 `inventory_status` 分布（例如是否已有 `unknown` 或其他非在藏的副本）。
2. 正式環境類型為配件的收藏數，以及這些收藏是否已經有組件。

## 7. 外部審查補充（2026-12-02，候選）

依使用者提供的審查意見，採用第一～六、九節；第八節是「只做設計審查」的另一份命令，依使用者要求不採用。審查人說明過他沒有看過程式碼，以下逐項對照程式的結果。

### 7.1 已核對的事實

| 審查內容 | 核對結果 | 處理 |
| --- | --- | --- |
| A04 結果不明時沿用原請求識別 | `create` 的 token 由「管理員＋冪等鍵」簽章產生，沒有到期時間；同一把鍵重送會回傳原本的組件編號（`replay`，`physical-component-management.ts` 的 `create`） | 可行：結果不明的列用原鍵重送即可 |
| A06 限流 | 組件寫入經過 `requireAdminWriteLimit`（`physical-component-admin-api.ts`），每位管理員每 60 秒 30 次，超過回 429 `RATE_LIMITED`；這個額度和後台其他寫入共用 | **50 列至少要 2 分鐘**，必須處理 429，見 Q335 |
| 持有數與公開網站 | 後台持有＝在藏＋借出；公開網站持有數只計在藏（`public-game-collection.ts`） | 兩者本來就不同，列為回歸項目，不是錯誤 |
| Q332 離藏不算失去 | P0-C2 驗收 E12 已寫明：在藏、借出、封膜時記「失去」；已售出與未知副本保留最後判定 | 照既有規則 |
| 正式 D1 查詢 | 是 **Claude**（不是 Codex）在 2026-12-02 規劃時嘗試以 `wrangler d1 execute --remote` 執行一句 `SELECT inventory_status, COUNT(*) … GROUP BY`，被 Claude Code 的自動權限檢查以「未授權存取」擋下，**沒有執行**，正式資料沒有被讀取或修改 | 依審查建議，目前不授權；先用本機測試資料涵蓋六種狀態，Migration 前再評估 |

### 7.2 新增候選決策

| 編號 | 問題 | A（已採納） | B | 理由 |
| --- | --- | --- | --- | --- |
| Q333 | 批次新增要不要順便清點 | 第一版只新增組件定義，不順便清點（單筆新增的「順便清點」照舊保留） | 每列可以填實點 | 兩種操作的失敗情況不同，混在一起時，「結果不明」更難處理 |
| Q334 | 副本狀態可以怎麼改 | 依下方矩陣；同狀態不寫事件；一般操作不能主動設為「未知」，「未知」只能改成其他狀態 | 任意狀態都能互換 | 借出後被對方買下時，可以直接改成售出，不必先登記一筆不存在的歸還 |
| Q335 | 遇到限流 | 送出前顯示預估時間；收到 429 時暫停 60 秒，倒數後自動繼續，可以取消；取消只停止後續的列，已成功的不回滾 | 收到 429 就整批停止 | 50 列一定會碰到每分鐘 30 次的上限 |

**Q334 狀態矩陣**（✓ 可以，× 不行，— 同狀態不寫事件）

| 目前＼改為 | 在藏 | 借出 | 售出 | 送出 | 遺失 | 未知 |
| --- | --- | --- | --- | --- | --- | --- |
| 在藏 | — | ✓ | ✓ | ✓ | ✓ | × |
| 借出 | ✓（歸還） | — | ✓ | ✓ | ✓ | × |
| 售出 | ✓ | × | — | × | × | × |
| 送出 | ✓ | × | × | — | × | × |
| 遺失 | ✓ | × | × | × | — | × |
| 未知 | ✓ | ✓ | ✓ | ✓ | ✓ | — |

### 7.3 補充契約（併入各階段工作命令）

- **WF3-A**：
  - 送出前先檢查所有列，有錯的列不送出。
  - 一次只送一列，不併發。
  - 每列的狀態分為「成功」「失敗（附原因）」「結果不明」「尚未送出」：成功的列鎖定、不再送出；結果不明的列用原鍵重送。
  - 網路中斷時，保留尚未送出與結果不明的列。
  - 離頁保護涵蓋執行中的批次。
  - 整盒事件完全沿用既有的 `create`。
- **WF3-B**：
  - 免清點不等於清點完成：整盒判定、清點歷史、卡套缺口、照片、組件、採購成本都不變。
  - 配件預設免清點只在建立當下套用；之後修改類型、改綁遊戲、同步 BGG 都不會改動清點模式。
  - 改回需要清點時，沿用既有的有效資料重新判定。
  - Migration 要驗證既有資料讀出來是 `required`。
  - 所有建立收藏的入口都要盤點，包括新增收藏、登錄新購入、NotBGG 等。
- **WF3-C**：
  - 每個事件記錄：使用者填的發生日期、伺服器產生的記錄時間、副本編號、操作者、副本 revision 守衛、冪等鍵。
  - 修正一律新增事件，不改寫歷史。
  - 副本狀態、狀態事件與必要的整盒事件在同一個 batch 寫入。
  - 對象與備註不得出現在任何公開資料或公開 API。
  - 最後一份副本離藏時只提示，不自動修改收藏狀態。
  - 完整盤點讀取 `inventory_status` 的所有地方，列入回歸驗收（§2 已列出的模組，以及 `box-completion*.ts`、`purchase-arrival.ts`、`sleeve-apply-reasons.ts`、`sleeve-workflow.ts`）。

### 7.4 驗收分類（各階段工作命令再細分）

- **WF3-A**：
  - 單列與多列
  - 從試算表貼上並驗證
  - 50 列上限
  - 部分成功
  - 回覆遺失時重送
  - 429 暫停、取消後繼續
  - 整盒事件沒有退步
- **WF3-B**：
  - 既有收藏維持需要清點
  - 新增配件預設免清點，且可以改
  - 免清點不等於完成
  - 免清點時仍能操作組件
  - 改回需要清點後資料還在
  - revision 衝突
- **WF3-C**：
  - 合法與不合法的狀態轉移
  - 狀態與事件原子寫入
  - 重送不產生重複事件
  - revision 衝突
  - 最後一份副本離藏的提示
  - 整盒判定的保留與恢復
  - 卡套缺口與持有數的連動
  - 公開網站不露出私人資料
  - 採購成本與歷史不變

### 7.5 未採用

審查第七節建議把流程改成「由 ChatGPT 審查」，這與已採納的 TEAM-01（Claude 為技術主管，ChatGPT 不參與正式流程，見 [AI_TEAM_CHARTER.md](../AI_TEAM_CHARTER.md)、[WORKFLOW.md](../WORKFLOW.md)）衝突。修改已採納的規則需要使用者另外批准，所以本文件維持現行流程，第 4 節不變。

## 8. 第二輪外部審查（2026-12-02，候選）

審查人建議 Q320～Q335 全部採 A；撤回「改由 ChatGPT 審查」的建議（TEAM-01 維持不變）；接受正式 D1 查詢嘗試的更正，正式查詢仍然不授權。另外新增兩項候選，Claude 已對照程式碼核對：

| 審查建議 | 核對結果 | 處理 |
| --- | --- | --- |
| Q335 主動節流＋被動限流保護 | 限流為 `simple`，每 60 秒 30 次（`wrangler.json` 的 `NOTBGG_WRITE_LIMITER`）；回 429 時，伺服器的 `response()` 已附帶 `Retry-After: 60`（`notbgg-admin-api.ts`） | 採用，細則見 §9.2 第 5 點 |
| 429 時依照 `Retry-After` | 已存在，固定 60 秒 | 讀 `Retry-After`，沒有或無法解析時用 60 秒 |
| 連續限流最多重試 3 次 | — | 採用 |
| 售出、送出、遺失改回在藏時要填原因 | 事件備註欄位本來就在 Q328 的規劃中 | 新增 Q336 |
| 開發排序 | 審查列的第 1、2 項（封面備援、採購頁精簡）都已在 2026-12-02 上線並驗收 | 第三批照 A → B → C 進行 |

| 編號 | 問題 | A（已採納） | B | 理由 |
| --- | --- | --- | --- | --- |
| Q336 | 改回在藏要不要填原因 | 從售出、送出、遺失改回在藏時，原因必填，存在事件備註；借出改為在藏（歸還）不必填 | 都不必填 | 之後看歷史時，可以分辨是登記錯誤、失而復得還是交易取消；不需要新增欄位 |

## 9. 工作命令 `WF3A-20261202-01`（已授權本機實作，2026-12-02）

範圍：在組件頁加入「批次新增組件」。執行者：Codex（本機、不連網）；Claude 審查並以原 `tsx` 重跑。**不需要 Migration，不改任何伺服器程式。**

### 9.1 核對到的事實

- 單筆新增的請求格式是 `POST`，內容為 `{action:'create', collectionId, name, type, unit, expected, confirmed:true}`，並要帶 `Idempotency-Key`（8～128 字元的英數、底線或連字號）。伺服器用「管理員＋冪等鍵」產生 token，同一把鍵重送時會回傳原本的組件編號；同一把鍵但內容不同時，伺服器會拒絕。
- 寫入入口是 `physical-component-admin-api.ts`，經過 `requireAdminWriteLimit`。這個額度和後台其他寫入共用。
- 組件頁的版面是 `PhysicalComponentsPanel.astro`，前端程式是 `physical-component-admin-controller.ts`（單筆新增的表單也在這裡）。

### 9.2 規格

1. **入口**：組件頁在單筆新增表單的旁邊，加一個預設收合的「批次新增組件」區塊。單筆新增（含順便清點）的行為完全不變。
2. **輸入**：
   - 表格逐列輸入：名稱、類型、預期數量、單位。類型與單位的選項沿用既有的組件定義；整批的預設類型與預設單位放在表格上方。
   - 「從試算表貼上」：每列以 Tab 分隔，依序是「名稱、預期數量」，第三、四欄的類型與單位可以省略，省略時用整批預設值。不認得的類型或單位，該列標示錯誤。
   - 最多 50 列（Q322），可以新增或刪除列。
3. **送出前檢查**：
   - 名稱必填，長度與內容的限制和單筆新增相同。
   - 預期數量為空白或 **1**～100,000 的整數（既有 `create` 不接受 0；2026-12-02 更正）。
   - 類型與單位（Q337，2026-12-02 已採納 A）：類型是卡牌（`card`）時，單位必須是張（`card`）；「張」可以用在任何類型（例如 4 張牌墊、4 張地圖墊）。整批預設值與每列都要套用這條規則，不合的列在送出前標示錯誤。
   - 同一批不得有重複的名稱（不分大小寫，去掉頭尾空白後比較）。
   - 和既有組件同名時只提示，不擋下。
   - 只要有任何一列有錯，整批都不送出，並標示出有錯的列。
   - 送出前顯示確認：列數與預估時間。這次確認就代表 `confirmed:true`。
4. **送出方式**（Q320）：
   - 一次只送一列，不併發。
   - 每列有自己固定的冪等鍵，在第一次送出前產生；這把鍵和該列內容一起鎖定，結果不明時用同一把鍵重送。
   - 不順便清點（Q333）。
5. **節流與限流**（Q335）：
   - 主動節流：每列送出之間至少間隔 2.5 秒，每分鐘約 24 次，保留額度給後台其他操作。
   - 收到 429 時：依 `Retry-After` 暫停（沒有或無法解析時用 60 秒），畫面倒數，倒數完從中斷的那一列繼續。
   - 連續 3 次 429 就停止自動執行，交由使用者決定要不要繼續。
   - 等待期間不送出任何寫入。
6. **每列的結果**：
   - 「成功」：鎖定，不能再送出。
   - 「失敗」：4xx 且不是 429，顯示原因，可以修改後用**新的**冪等鍵重送。
   - 「結果不明」：逾時、網路中斷、5xx，只能用原鍵重送，不能修改內容。
   - 「尚未送出」。
   - 進度列顯示：完成數／總數、各狀態的數量、目前處理到第幾列、預估剩餘時間。
7. **停止與離頁**：
   - 可以隨時停止：停止後續的列，已成功的不回滾。
   - 執行中不能再啟動同一批。
   - 有尚未送出或結果不明的列時，離頁或重新整理前要提醒。
8. **完成後**：顯示摘要，並提供「重新整理組件列表」，以整頁重新載入的方式顯示新增的組件，不改動既有前端程式的列表狀態。
9. **整盒事件**：完全由既有的 `create` 處理（已判定整盒完成後新增組件時，記錄「失去完成」），前端不另外處理。
10. **其他**：中英文、375／768／1280、鍵盤可操作、44px、`role=status` 進度通知、無水平溢出。測試範圍的收藏照常可用。

### 9.3 允許修改

| 檔案 | 範圍 |
| --- | --- |
| 新增 `src/lib/component-batch-controller.ts`、`src/components/admin/ComponentBatchCreate.astro` | 第 1～10 點 |
| `src/components/admin/PhysicalComponentsPanel.astro` | 只為放入新元件，以及傳入既有的選項與文案 |
| 新增 `tests/component-batch.test.ts`、`tests/component-batch-browser.mjs`、`docs/WF3A-screenshots/`、本文件 §9.5 | 測試、截圖、回報 |

不得修改：`physical-component-management.ts`、`physical-component-admin-api.ts`、`physical-component-admin-controller.ts`、`box-completion*.ts`、`notbgg-admin-api.ts`（含限流）、Migration、授權、`wrangler.json`、依賴。如果發現非改不可，就停下來回報。

### 9.4 驗收

| 編號 | 情境 |
| --- | --- |
| A01 | 1 列、10 列、50 列都能新增，第 51 列無法加入；單筆新增（含順便清點）的行為不變 |
| A02 | 從試算表貼上 2、3、4 欄；不認得的類型或單位；名稱空白、數量超出範圍、同批重名；和既有組件同名只提示 |
| A03 | 部分成功：中間某列 4xx 失敗，其他列照常完成；修改失敗的列後，用新的冪等鍵重送 |
| A04 | 回覆遺失或逾時：標為結果不明，用原鍵重送後拿回原本的組件編號，沒有重複建立 |
| A05 | 主動節流：送出間隔 ≥ 2.5 秒；429 時依 `Retry-After` 暫停並倒數；連續 3 次 429 就停止；等待期間沒有送出 |
| A06 | 中途停止：已成功的保留，其餘可以繼續；執行中不能重複啟動；離頁提醒 |
| A07 | 已判定整盒完成的副本：批次新增後，整盒事件和單筆新增的結果相同（沿用既有測試資料比對） |
| A08 | 中英文、1280／768／375、鍵盤、44px、無水平溢出、進度朗讀 |

基準：Node `--test-concurrency=4` 0 失敗（`p3-stage1` 照舊排除；`d1-0023-review` 失敗時單獨重跑確認），`astro check` 0 錯誤。瀏覽器：新腳本，以及既有的組件頁（清點）相關腳本。截圖：輸入中、貼上後有錯誤、執行中（含限流倒數）、完成摘要，各取中文 1280 與 375，再加英文 1280；放 `docs/WF3A-screenshots/`。測試的限流用本機替身模擬，不得等真實的 60 秒以上；可以注入時間或縮短間隔，但正式值必須是 2.5 秒與 `Retry-After`。

### 9.5 限制

不連網、不碰正式 D1、不提交、不推送、不部署；不用 worktree、`reset`、`checkout --`、`clean`、`stash`；不讀 `.env`、`.dev.vars`、`backups/`、`*.sql` 備份；不跑 `npm run build`。沙箱無法執行 `tsx` 時先重試；仍失敗就照常實作，並在 §9.6 註明「尚未執行測試驗證」，由 Claude 在本機重跑。

### 9.6 Codex 執行回報

**2026-12-02（Asia/Taipei），本機已實作。** 在有新增權限的組件頁加入預設收合的批次區，逐列呼叫既有 `create` API。

| 變更 | 位置與內容 |
| --- | --- |
| 新增 | [ComponentBatchCreate.astro](../src/components/admin/ComponentBatchCreate.astro) 提供中英表格、試算表匯入、進度、停止與重載控制 |
| 新增 | [component-batch-controller.ts](../src/lib/component-batch-controller.ts) 處理全批驗證、固定冪等鍵、單列送出、節流、限流、停止與重送 |
| 修改 | [PhysicalComponentsPanel.astro](../src/components/admin/PhysicalComponentsPanel.astro) 掛載批次區並傳入既有組件名稱，類型與單位選項沿用同頁單筆表單 |
| 新增 | [component-batch.test.ts](../tests/component-batch.test.ts)、[component-batch-browser.mjs](../tests/component-batch-browser.mjs) 與 [12 張截圖](WF3A-screenshots/) |
| 修改 | 本節執行回報，保留同期間新增的 Q337 決策與原交接順序 |

**驗證結果**

- `node --import tsx --test --test-concurrency=4` 針對批次、組件管理及整盒事件測試入口重試一次，兩次均在載入 `tsx` 時遇到 `uv_os_get_passwd returned ENOMEM`。原 `tsx` 路徑與全庫基準**尚未執行測試驗證**，依 §9.5 交由 Claude 在主機重跑。
- 以既有 esbuild 在記憶體編譯後交給 Node 測試執行器，批次 12 項、既有組件管理 11 項、既有 Miniflare 整盒事件 16 項，合計 **39 通過、0 失敗**。整盒事件替代入口以 CommonJS 啟動，讓 Miniflare 的本機 worker 使用相容的啟動模式。
- 本機 Edge 批次瀏覽器測試 **4 組通過**（繁中 1280／768／375、英文 1280）。透過 loopback 與記憶體 SQLite 驗證，429 由本機替身回覆，倒數使用注入時鐘。既有 `physical-quantity-browser.mjs` 回歸 **36 項通過**。
- `npm run astro -- check --noSync` 檢查 **443 個檔案，0 錯誤、0 警告、31 提示**。跳過同步以避免載入環境檔。 `git diff --check` 通過。

| 驗收 | 本機證據 |
| --- | --- |
| A01 | 批次測試成功送出 1／10／50 列，第 51 列無法加入。既有瀏覽器回歸涵蓋連續單筆新增與清點、留空實點與單筆部分失敗。 |
| A02 | 測試覆蓋 2／3／4 欄、未知類型或單位、空白／超長名稱、非法數量、類型與單位不相容、同批重名及既有名稱警告。瀏覽器驗證貼上有錯時請求數為 0。規格更正後補測空白、1、100,000 可送出，0、負數及超過上限時整批零請求，並逐一驗證共用類型／單位的所有配對。 |
| A03 | 模擬中間列收到 400，前後列成功。失敗列顯示錯誤代碼，修改後只重送該列，使用新鍵。 |
| A04 | 模擬提交後逾時、網路中斷與 503。重送沿用原鍵與原請求內容，取得原編號，維持三筆唯一建立。 |
| A05 | 注入時鐘量測每次請求相隔至少 2,500 毫秒，檢查秒數及 HTTP 日期、60 秒後備、等待期間零送出、三次連續 429 停止及手動續送。瀏覽器有倒數截圖。 |
| A06 | 模擬在請求中及限流等待時停止、雙重啟動、續送保留原等待時間。瀏覽器驗證待處理列觸發離頁保護，成功後解除。 |
| A07 | 本機 SQLite 使用既有組件服務，對照單筆與批次兩條路徑，均對已完成副本留下相同的 `achieved → lost` 事件序列。既有 Miniflare 整盒事件回歸 16 項均通過。 |
| A08 | 四組瀏覽器配置驗證鍵盤開啟及新增、44px 操作目標、無橫向溢出、`role=status` 及整頁重載後讀回實際組件。已存繁中 1280／375、英文 1280 各四個畫面。無獨立螢幕閱讀器實測。 |

**偏差與未決事項**

- 2026-12-02（Asia/Taipei）依本次規格更正保留與現有 API 一致的雙向規則。批次驗證直接使用 `physical-component-values.ts` 的 `componentTypes`、`componentUnits`、`maxComponentQuantity`。預設值及逐列配對一律檢查，違規預設值或任何無效列均阻擋整批送出。§9.2 第 3 點仍載有 Q337 單向規則，該段與 §10 的後續交接文字保留。
- 規格更正後，以 esbuild 記憶體編譯後重跑 `component-batch.test.ts`，**14 通過、0 失敗**，包含新增的 2 項 A02 測試。這次更新涉及測試與回報，其他驗證結果沿用上方各自的執行紀錄。
- 批次資料與請求鍵保留在目前頁面。離頁提醒可保護未送出與結果不明的列。若確認離頁，該頁面的重送狀態會隨頁面結束。
- 本次操作限本機，無正式 D1、建置、提交、推送或部署。

## 10. Q337 類型與單位的綁定（2026-12-02，已採納 A）

| 編號 | 問題 | A（已採納） | B | 理由 |
| --- | --- | --- | --- | --- |
| Q337 | 「張」只能用在卡牌嗎 | 改為單向：卡牌必須用「張」；「張」可以用在任何類型。修改 `physical-component-management.ts` 的 `editAttributes` 那一行（高敏感區，使用者已同意），新增與編輯組件都適用；批次新增的前端檢查也照這條規則 | 維持雙向綁定，把「頁」改名為「張（墊、地圖、紙）」 | 卡套、組件分類（`component-classifier-adapter.ts`）、公開網站與卡套流程，判斷卡牌時都同時檢查 `component_type='card' AND quantity_unit='card'`，所以非卡牌類型用「張」不會被當成卡牌；既有資料不受影響 |

併入 `WF3A-20261202-01`，在 Codex 交回後由 Claude 審查時一併處理：伺服器端改成單向、批次元件也改為單向，並補上測試（卡牌用其他單位會被拒絕；牌墊或地圖墊用「張」可以新增與編輯，而且不會被當成卡牌或列入卡套需求）。

## 11. Claude 審查結果（2026-12-02，本機）

- **程式**：批次元件只呼叫既有的 `create` API。冪等鍵每列固定；結果不明時用原鍵重送，失敗的列修改後換新鍵；節流 2.5 秒、`Retry-After`、連續 3 次就停止、停止、防止重複啟動、離頁保護都符合 §9.2。類型、單位與上限沿用 `physical-component-values.ts`，沒有另外寫一份。審查沒有發現需要退回的問題。
- **Codex 已處理的更正**：數量範圍改為空白或 1～100,000。
- **Q337（Claude 處理）**：
  - `physical-component-management.ts` 的 `editAttributes` 從雙向改為單向（`type === 'card' && unit !== 'card'` 才拒絕），並附上註解。
  - 批次元件的 `compatible` 改為相同規則，`component-batch.test.ts` 的配對測試改為單向。
  - `physical-component-management.test.ts` 新增：卡牌用「件」回 400；圖板用「張」新增成功，並寫入 `board`／`card`。
  - 卡牌相關邏輯（`component-classifier-adapter.ts`、`sleeve-workflow.ts`、`public-game-collection.ts`、`physical-component-management.ts` 的卡套查詢）都同時檢查類型與單位，不需要修改。
- **原 `tsx` 全量測試**：788 項，787 通過，1 失敗，失敗的是 `p3-stage1`（需要 P3 環境，照舊排除）。
- **`astro check`**：0 錯誤、0 警告。
- **瀏覽器**：在套用 Q337 之後重跑：
  - `component-batch-browser`：中文 1280、768、375 與英文 1280 都通過，截圖已更新。
  - `physical-quantity-browser`：全部通過。
- **正式環境觀察**：使用者在正式環境把 #265（小小史詩克蘇魯：玩家桌墊，類型「其他」）的單位改成「張」，被舊的雙向規則擋下（400，未寫入）。部署 Q337 之後，把這筆實際資料列入驗收。


## 12. 工作命令 `WF3B-20261203-01` 免清點（2026-12-03 起草；Q344～Q346 已採納 A，已授權本機實作）

範圍：收藏層新增「清點模式」，免清點的收藏不再把組件與清點列為待辦（Q323～Q326、§7.3、§7.4）。執行者：Codex（本機、不連網）；Claude 審查並以原 `tsx` 重跑。**需要 Migration 0031；會改收藏寫入（高敏感區之外，但屬介面契約變更）與收藏進度判定；不改組件、清點、整盒、卡套的寫入程式。**

### 12.1 核對到的事實（2026-12-03，靜態閱讀）

- **收藏表** `v2_collection_items`（0007）：`item_type` 可為 `base`、`expansion`、`standalone`、`bundle`、`accessory`、`storage`、`promo`、`other`、`unknown`；0013 加了 `record_scope`。**收藏表本身沒有 revision 欄位**，revision 在 `v2_collection_management.revision`，由 `v2_collection_events` 與 `collection_revision_gate` 守衛。
- **更新收藏會讓世代 +1**：0023 的 `d1_generation_v2_collection_items_update` 在收藏列的任何 UPDATE 後把該收藏的世代 +1。改清點模式會讓開著的預期量更正預覽失效，和改名稱相同，屬既有行為。
- **建立收藏只有一個 SQL 來源**：`collectionCreateStatements`（`collection-v2-management.ts`），被三個入口使用：
  1. 新增收藏：`CollectionRepository.create`（BGG 與 NotBGG 都走這裡）；
  2. 登錄新購入（單項，WF2-A）：`purchase-entry.ts`；
  3. 一次登錄 2～10 項（WF2-C）：`purchase-entry-items.ts`。
  - 程式中沒有其他地方 `INSERT INTO v2_collection_items`。
- **類型的來源**：BGG 用 `getCatalogGameType`（`boardgameaccessory` → `accessory`）；NotBGG 的 `boardgame`／`boardgameexpansion` 以外都是 `accessory`。建立時程式自動決定，使用者不能選。
- **新增收藏的冪等指紋**：`create` 的指紋包含 `data`；選填的 `seal`、`trade` 只在有值時才加入指紋，讓舊的回執仍能重送（同一段程式有註解）。清點模式要用相同做法。
- **基本資料頁**的儲存走 `update()`（`PATCH`，`{expectedRevision, data, createCopy}`）；另有 `patchFields()`（`{revision, changes}`）。兩者都有 revision 守衛。
- **收藏進度**：`collection-progress.ts` 的 `evaluateCollectionProgress`，組件步驟「有組件 → 完成；沒有 → 選做」，清點步驟「有組件 → 依副本判定」。使用處：收藏詳細頁與 copies、components、purchases、sleeves 四個子頁的頁首進度卡（`CollectionProgress.astro`）。收藏清單沒有「待清點」的彙總。
- **公開資料**：公開端讀收藏表都用指定欄位；`SELECT c.*` 只出現在後台（`get()`、`relation-admin.ts`）。新欄位不會自動出現在公開 DTO。

### 12.2 決策（2026-12-03 已採納 A，DECISION_LOG WF3B-Q344～Q346）

| 編號 | 問題 | A（建議） | B | 理由 |
| --- | --- | --- | --- | --- |
| Q344 | 基本資料頁怎麼送出清點模式 | （已採納）`update()` 的請求加一個選填的頂層欄位 `countingMode`，和其他基本資料在同一個 batch、同一個 revision 寫入 | 另外呼叫 `patchFields()` | 使用者在同一張表單按一次儲存，只有一次 revision 檢查，不會出現一半成功 |
| Q345 | 一次登錄 2～10 項（WF2-C）要不要每項都有選項 | （已採納）不加選項，每項依類型套用預設；需要時建立後到基本資料頁改 | 每項各加一個選項 | Q326 只列了新增收藏與登錄新購入（單項）兩頁；多項表單已經很擠 |
| Q346 | 免清點時進度卡怎麼顯示 | （已採納）組件與清點兩個步驟都顯示「不需要（免清點）」，不列入待辦，也不出現「去清點」按鈕；已經清點的數字照常顯示在組件頁 | 已清點過的顯示「完成」 | 免清點不等於清點完成（§7.3）；同一種顯示比較不會誤解 |

### 12.3 Migration 0031

```sql
ALTER TABLE v2_collection_items
ADD COLUMN counting_mode TEXT NOT NULL DEFAULT 'required'
  CHECK (counting_mode IN ('required', 'not_required'));
```

- 只加一欄，不回填（Q325）；既有收藏讀出來都是 `required`。
- SQLite 允許 `ADD COLUMN` 帶常數預設值與 CHECK；不需要重建資料表，不影響任何觸發器、檢視表或外鍵。
- 正式套用比照 0030：B1 唯讀預檢、B2 備份與本機演練、B3 套用（套用檔加 `d1_migrations` 一筆）、B4 對帳，各步另行授權。

### 12.4 規格

1. **資料層**：
   - `CollectionRepository.get()` 與 `readCollectionHeader` 回傳 `counting_mode`。
   - `collectionCreateStatements` 多一個選填參數 `countingMode`：有值時寫入；沒有值時依類型決定，`accessory` → `not_required`，其他 → `required`。**預設只在這個函式內計算**，三個入口都經過這裡。
   - 建立後，修改類型（`relink` 改綁遊戲）、同步 BGG 都**不會**改動清點模式（§7.3）。
2. **新增收藏 API**（`POST /api/admin/collection`）：
   - 接受選填的頂層欄位 `countingMode`（`required`／`not_required`），其他值回 400。
   - 指紋：只有在有值時才加入（比照 `seal`、`trade`），舊回執照常重送。
3. **登錄新購入（單項）**：請求加選填的 `countingMode`，比照第 2 點，含指紋相容。
4. **一次登錄多項**（Q345 A）：不加欄位，依類型預設。
5. **基本資料頁儲存**（Q344 A）：`update()` 的請求加選填的頂層 `countingMode`；有值時與基本資料同一個 batch 寫入；沒有值時不改。封存（archive）不接受這個欄位。
6. **收藏進度**（Q324、Q346 A）：
   - `collectionProgressSql` 第一句多讀 `counting_mode`。
   - 免清點時，組件與清點兩個步驟的狀態為 `irrelevant`，原因 `notRequired`，文案「不需要（免清點）」／「Not required (no count)」；不產生 `component`、`count` 的動作。
   - 其他步驟（副本、採購、封膜、拆封、卡套）不變。
7. **畫面**：
   - 新增收藏頁與登錄新購入（單項）頁：加一個「需要清點／免清點」選項。選了配件類型的遊戲時預設免清點，其他預設需要清點；使用者手動改過後，不再因為換遊戲而被改掉。
   - 基本資料頁：顯示目前的清點模式，可以修改。
   - 組件頁：照常可以新增組件和清點（不阻擋）；免清點時在進度卡顯示上述文案即可，組件頁本身不加任何提示。
   - 版面要先給使用者確認（AGENTS.md §5 UI）：Codex 先交截圖，使用者確認後才算完成。
8. **不得改變**（§7.3）：整盒判定與整盒事件、清點歷史、卡套缺口、照片、組件、採購成本、公開 DTO 與公開 API。改回需要清點時，沿用既有資料重新判定。
9. **其他**：中英文、375／768／1280、鍵盤可操作、44px、無水平溢出。

### 12.5 允許修改

| 檔案 | 範圍 |
| --- | --- |
| 新增 `migrations/0031_collection_counting_mode.sql` | §12.3 |
| `src/lib/collection-v2-management.ts` | 第 1、2、5 點（`create`、`update`、`get`、`readCollectionHeader`、`collectionCreateStatements`） |
| `src/lib/collection-admin-api.ts` | 第 2、5 點，只擴充允許的欄位 |
| `src/lib/purchase-entry.ts`、`purchase-entry-controller.ts`、`src/pages/admin/purchases/entry.astro` | 第 3、7 點（單項）。`purchase-entry-items.ts` 不改（Q345 A） |
| `src/lib/collection-progress.ts`、`src/components/admin/CollectionProgress.astro` | 第 6 點 |
| `src/components/CollectionAdmin.astro`、`src/lib/collection-admin-controller.ts`、`src/pages/admin/collection/new.astro`、`src/pages/admin/collection/[id].astro` | 第 7 點 |
| 測試：新增 `tests/counting-mode.test.ts`、`tests/counting-mode-browser.mjs`；需要時調整既有測試的資料（只加欄位，不改斷言的意思） | 驗收 |
| `docs/WF3B-screenshots/`、本文件 §12.7 | 截圖、回報 |

不得修改：`physical-component-management.ts`、`physical-component-admin-*.ts`、`box-completion*.ts`、`sleeve-*.ts`、`purchase-arrival.ts`、公開端（`public-*.ts`、`src/pages/` 的公開路由）、授權、限流、`wrangler.json`、依賴、其他 Migration。如果發現非改不可，就停下來回報。

### 12.6 驗收

| 編號 | 情境 |
| --- | --- |
| B01 | Migration：套用到現有測試資料後，既有收藏全部讀出 `required`；CHECK 擋下其他值；重複套用失敗且沒有留下變更 |
| B02 | 新增收藏：配件預設 `not_required`、其他預設 `required`；明確指定時以指定值為準；BGG 與 NotBGG 兩種來源都測 |
| B03 | 指紋相容：沒有帶 `countingMode` 的舊回執照常重送；帶了相同值重送回原收藏；同鍵不同值回衝突 |
| B04 | 登錄新購入（單項）與一次登錄多項：預設與指定值都正確；多項不接受這個欄位時的行為照舊 |
| B05 | 基本資料頁：改成免清點、改回需要清點；revision 衝突回 409 且沒有寫入；封存不接受這個欄位 |
| B06 | 改綁遊戲（類型改變）與同步 BGG 後，清點模式不變 |
| B07 | 進度卡：免清點時組件與清點兩步都是「不需要」，沒有待辦與動作；改回需要清點後，依既有資料恢復原判定 |
| B08 | 免清點時組件頁仍能新增組件與清點；整盒判定、整盒事件、卡套缺口、採購成本的結果與需要清點時相同 |
| B09 | 公開頁與公開 API 的回應不含 `counting_mode` |
| B10 | 中英文、1280／768／375、鍵盤、44px、無水平溢出 |

基準：Node `--test-concurrency=4` 0 失敗（`p3-stage1` 照舊排除；`d1-0023-review` 失敗時單獨重跑確認），`astro check` 0 錯誤。瀏覽器：新腳本，加上既有的新增收藏、登錄新購入、收藏詳細頁相關腳本。截圖：新增收藏與登錄新購入的選項、基本資料頁、免清點的進度卡，各取中文 1280 與 375，再加英文 1280；放 `docs/WF3B-screenshots/`。

**正式 D1 唯讀查詢**（§6 第 2 項，需另外授權，建議在 B1 預檢時一起做）：類型為配件的收藏數，以及其中有組件的數量，各 1 句只回傳計數。結果只用來估計使用者之後要手動改成免清點的收藏數，不影響 Q325「不回填」。

限制比照 §9.5：不連網、不碰正式 D1、不提交、不推送、不部署；不用 worktree、`reset`、`checkout --`、`clean`、`stash`；不讀 `.env`、`.dev.vars`、`backups/`、`*.sql` 備份；不跑 `npm run build`。

### 12.7 Codex 執行回報

**2026-12-03（Asia/Taipei），已授權本機實作，已實作。** 新增收藏層清點模式。免清點的收藏在進度卡上跳過組件與清點待辦，仍可進入組件頁紀錄實點。三個表單沿用既有欄位區，版面待使用者依截圖確認。

| 變更 | 位置與內容 |
| --- | --- |
| 新增 | [0031_collection_counting_mode.sql](../migrations/0031_collection_counting_mode.sql) 加入欄位、預設值與 CHECK，無資料回填 |
| 修改 | [collection-v2-management.ts](../src/lib/collection-v2-management.ts)、[collection-admin-api.ts](../src/lib/collection-admin-api.ts) 集中建立預設、保留既有回執、在原 revision 批次內儲存模式，並提供後台讀取 |
| 修改 | [purchase-entry.ts](../src/lib/purchase-entry.ts)、[purchase-entry-controller.ts](../src/lib/purchase-entry-controller.ts)、[entry.astro](../src/pages/admin/purchases/entry.astro) 支援單項新購入明確指定，切到多項時隱藏選項並沿用類型預設 |
| 修改 | [CollectionAdmin.astro](../src/components/CollectionAdmin.astro)、[collection-admin-controller.ts](../src/lib/collection-admin-controller.ts) 提供新增收藏與基本資料共用的中英文選項 |
| 修改 | [collection-progress.ts](../src/lib/collection-progress.ts)、[CollectionProgress.astro](../src/components/admin/CollectionProgress.astro) 讀取模式並顯示免清點狀態與相應動作 |
| 新增 | [counting-mode.test.ts](../tests/counting-mode.test.ts)、[counting-mode-browser.mjs](../tests/counting-mode-browser.mjs)、[12 張本機截圖](WF3B-screenshots/) |
| 修改 | [collection-game-relink.test.ts](../tests/collection-game-relink.test.ts)、[collection-progress.test.ts](../tests/collection-progress.test.ts)、[d1-0023-review.test.ts](../tests/d1-0023-review.test.ts) 補測試 fixture 的 0031 欄位或 Migration，既有斷言原樣保留 |
| 修改 | 本文件 §12.7 |
| 刪除 | 無 |

| 驗收 | 本機證據 |
| --- | --- |
| B01 | 對含配件和基本遊戲的既有 SQLite 資料套用 0031。資料完整保留且模式皆為 `required`。非法值與重複套用均遭拒，資料仍一致。 |
| B02 | BGG、NotBGG 都有配件和基本遊戲預設測試，也驗證明確指定優先。瀏覽器由新增收藏頁送出手動覆寫並讀回 SQLite。 |
| B03 | 使用 0031 前格式的收藏及單項採購回執重送，均取回原 ID。明確模式同值可重送，同鍵異值回衝突。 |
| B04 | 單項驗證配件預設及雙向指定，多項驗證配件／基本遊戲各自預設且拒絕頂層或逐項帶值。瀏覽器驗證切多項隱藏選項，單項手動覆寫可儲存。 |
| B05 | 認證後的基本資料 API 驗證免清點、改回需要清點、略去欄位保留原值、過期 revision 回 409 且資料未寫入，封存帶模式回 400。瀏覽器驗證儲存後進度卡重新判定。 |
| B06 | 實際改綁成配件，並用本機替身完成 BGG 同步，模式維持原值。 |
| B07 | 組件與清點為 `irrelevant / notRequired`，不產生這兩步的動作。其他步驟及副本統計一致。改回需要清點後沿用既有計數。 |
| B08 | 免清點時使用既有服務新增組件並清點。有效組件可留下 `achieved` 整盒事件。切換模式前後比對整盒判定、事件、卡套讀取結果及非零採購成本。 |
| B09 | 公開收藏 API 回應、公開 BGG 資料及本機渲染的公開收藏頁均未暴露清點模式。 |
| B10 | Edge 驗證繁中與英文各 1280／768／375，涵蓋鍵盤選擇及焦點移動、44px 選項與無水平溢出。保存繁中 1280／375、英文 1280 的四種畫面。 |

**驗證結果**

- 原樣執行 `node --import tsx --test --test-concurrency=4`（依工作單排除 `p3-stage1`）時，`tsx` 載入及重試均遇到 `uv_os_get_passwd returned ENOMEM`。原樣基準尚未執行測試驗證。以程序內暫時處理該 OS 呼叫的替代入口補跑，未修改套件或設定。
- 替代入口以 `--test --test-concurrency=4` 執行 88 個測試檔（排除 `p3-stage1`，並將耗時的 `public-read-budget.test.ts` 單獨執行），796 通過、1 失敗。失敗為 `relation-import-plan.test.ts` 的乾跑子程序未繼承 Windows 沙箱相容處理，遇到同一載入錯誤。 `d1-0023-review.test.ts` 另單獨重跑，6 通過、0 失敗。 乾跑子程序套用同一暫時相容處理後，該案例單獨重跑通過，原快取雜湊維持一致。公開讀取預算測試單獨通過（815 款遊戲 × 中英文）。替代入口分批與重跑合計覆蓋 89 個檔案的 798 項測試，每項均有通過結果。
- 建立流程先依類型決定模式。未指定且判定為需要清點時，保留原 INSERT，由 0031 的欄位預設值落盤。X07 的兩個歷史 SQL／位置參數比對均通過。以替代入口驗證本次測試及兩個採購測試檔合計 21 項通過、0 失敗。
- 以 esbuild 在記憶體編譯後執行 `tests/counting-mode.test.ts`，6 通過、0 失敗。新增瀏覽器腳本的六組語言及寬度配置與三個表單寫入均通過。既有 `collection-create-browser.mjs`、`purchase-entry-browser.mjs`、`purchase-entry-items-browser.mjs`、`admin-collection-detail-browser.mjs`、`collection-progress-browser.mjs` 均通過。
- 使用 `ASTRO_TELEMETRY_DISABLED=1` 執行 `npm run astro -- check --noSync`，以避開環境檔同步。最近一次檢查共 447 個檔案，0 錯誤、0 警告、31 提示。 `git diff --check` 通過。

**未決事項**

- Admin 版面待使用者確認。正式 D1 預檢、套用與上線均待另行授權。本次操作限本機，未執行正式 D1、建置、提交、推送或部署。

### 12.8 Claude 審查結果（2026-12-03，本機）

**程式**：符合 §12。
- `counting_mode` 的預設只在 `collectionCreateStatements` 判斷（配件 → `not_required`），三個建立入口都經過這裡；未指定且是 `required` 時沿用原本的 INSERT，由 0031 的預設值寫入，歷史 SQL 比對測試照舊通過。
- 新增收藏與登錄新購入（單項）只在有帶 `countingMode` 時才加入指紋，舊回執照常重送；登錄新購入只有 `action: 'new'` 接受這個欄位。
- 基本資料頁：`update()` 的頂層 `countingMode` 與其他基本資料在同一個 batch、同一個 revision 寫入；封存帶這個欄位回 400。
- 進度卡：免清點時組件與清點兩步都是 `irrelevant`／`notRequired`，沒有動作。
- 畫面：新增收藏與登錄新購入依所選遊戲的類型帶入預設，使用者手動改過後不再被覆蓋；一次登錄多項時隱藏選項。
- 沒有修改 §12.5 不允許的檔案。

**Claude 處理**：Codex 把 8 個檔案的換行從 LF 改成 CRLF（內容不變）。已改回 LF，`git diff` 只剩實際變更（12 檔，+90／−30）。

**本機重跑**（Claude，原 `tsx` 入口）：
- **Node 全量**：89 個檔案（排除 `p3-stage1`），798 項，797 通過，1 失敗。失敗的是 `d1-0023-review`（#49，`confirmedAt` 差 1 秒）；單獨重跑 3 次，2 次通過。這是已知的不穩定測試，與本次變更無關。
- **`astro check`**：447 檔，0 錯誤、0 警告。
- **新瀏覽器腳本** `counting-mode-browser.mjs`：前兩次在等候搜尋結果時逾時（`Timed out: game 900001`，等候上限約 16 秒），第三次中英文 6 組寬度與寫入檢查全部通過。屬於測試的等候時間偏短，列為技術債（同 #49 性質）。
- **既有瀏覽器回歸**（`D1_A3_EDGE_LOCAL_TEST_MODE=1`，輸出到 repo 外）：
  - `collection-create-browser`、`purchase-entry-items-browser`、`admin-collection-detail-browser`、`collection-progress-browser`：通過；
  - `purchase-entry-browser`：第一次因隨機連接埠被 Node 拒絕（`bad port`）失敗，重跑通過。

**截圖**：12 張（`docs/WF3B-screenshots/`），Claude 已檢視新增收藏、登錄新購入、基本資料 375、進度卡 1280，版面正常、無水平溢出；**待使用者確認**。

**尚未進行**：本機提交、Migration 0031 的正式套用（B1～B4）、推送、部署、登入驗收，都需另行授權。

### 12.9 正式套用 0031 執行單（2026-12-03 起草，每步另行授權）

比照 docs/component-types-plan-20261202.md §15 的 B1～B4，但 0031 只加一欄，步驟較輕。

**0031 的性質**
- 只有 `ALTER TABLE … ADD COLUMN`：不重建資料表，不動觸發器、檢視表、索引；schema 物件數不變。
- `ALTER` 不會觸發 0023 的世代觸發器，世代總和不變。
- 既有收藏全部讀出 `required`（欄位預設值），不寫入任何資料列。
- **對現行 Worker `4f89a398`（舊程式）的影響**：舊程式新增收藏時不指定這一欄，會寫入預設值 `required`；讀取時不使用這一欄。所以先套用、後部署是安全的。
- **順序**：必須先套用 0031，再推送 `4e4d223`。反過來時，新程式讀 `counting_mode` 會失敗，收藏頁與進度卡會出錯。
- **退回**：不需要刪欄位。若部署後要退回舊程式，舊程式會忽略這一欄。

**檔案**（scratchpad 的 `apply0031/`）
- 套用檔 `0031-apply.sql`：Git `4e4d223` 的 0031（SHA-256 `8d6e2b6b…221d`）＋ `INSERT INTO d1_migrations(name) VALUES ('0031_collection_counting_mode.sql');`，合併後 SHA-256 `f12141aa…6463`。
- 查詢 `q31.json`：B1 查詢（ledger、schema 物件、資料表、收藏表欄位數、收藏數、類型分布、有組件的配件收藏數、管理列與事件數、世代列與總和）與 B4 查詢（清點模式分布、預設值、NOT NULL、CHECK 是否存在）。
- 本機驗證（migrations 0001～0030 建的資料庫）：套用後只有 ledger 與收藏表欄位數改變；既有資料都是 `required`；重複套用被拒（`duplicate column name`）；非法值被 CHECK 擋下；外鍵 0、完整性 ok。

**B1 唯讀預檢**（需授權）
- 查部署狀態 1 次（流量應為 `4f89a398`）。
- B1 查詢 1 次（約讀數千列）；`PRAGMA foreign_key_check` 1 次。
- 這也涵蓋 §6 第 2 項：配件收藏數（類型分布中的 `accessory`）與其中有組件的數量，只回傳計數。
- 預期：ledger 30、最後 0030、0031 為 0；schema 319、資料表 62；`counting_mode` 欄位 0；外鍵違反 0。

**B2 備份與本機演練**（需授權）
- 官方 Export 1 次（唯讀），存到專案外、只限目前使用者的資料夾，不加入 Git，不輸出內容。
- 本機依相依順序還原後確認與 B1 一致，在交易中套用，檢查：
  - 只有 ledger 與收藏表欄位改變，其他資料表的資料雜湊都不變；
  - 世代總和不變；
  - 重複套用被拒；
  - 外鍵與完整性檢查通過。
- 用 B2 的資料跑一次新程式的讀取（收藏詳細頁頁首與進度卡），確認讀得到 `required`。

**B3 正式套用**（需授權）
- 套用前再確認：套用檔雜湊、流量版本、B1 基準都沒變（SELECT 1 次）。
- 正式寫入 1 次：`wrangler d1 execute boardgame-collection-db --remote --json --yes --file <0031-apply.sql>`，不用 `migrations apply`。
- 失敗時：D1 會整批回滾。先用 SELECT 確認 ledger 仍是 30、欄位不存在，再回報，不重試。

**B4 套用後唯讀對帳**（與 B3 一起授權）

| 項目 | 預期 |
| --- | --- |
| `d1_migrations` | 31，最後 0031，0031 共 1 筆 |
| schema 物件／資料表 | 與 B1 相同 |
| 收藏表欄位數 | B1 +1；`counting_mode` 欄位 1 |
| 收藏數、類型分布、管理列、事件、世代列與總和 | 與 B1 相同 |
| 清點模式分布 | 全部 `required`，筆數等於收藏數 |
| 預設值／NOT NULL／CHECK | `'required'`／1／存在 |
| 外鍵違反 | 0 |

網站抽查：公開頁 200、後台 302；流量仍是 `4f89a398`。

**之後**（各自另行授權）
- 推送 `4e4d223`（含之前未推送的提交），Workers Builds 自動部署，路由抽查。
- 使用者登入驗收：
  - 新增一筆配件收藏時預設免清點（或只在表單上確認預設值，不送出）；
  - 基本資料頁把 #264、#265 改成免清點，進度卡的組件與清點顯示「不需要（免清點）」；
  - 改回需要清點後恢復原判定（可選）。

**使用者需要準備**：期間不要另外修改 D1 或部署。若 wrangler 認證過期，請在自己的終端執行 `npx wrangler login`。B1～B4 不需要網站 Access 登入。

### 12.10 B1 唯讀預檢結果（2026-12-03，Claude 執行，使用者授權「開始唯讀預檢」）：通過

遠端操作：查部署狀態 1 次；唯讀 SELECT 1 次（讀 2,346 列）；`PRAGMA foreign_key_check` 1 次（讀 11,128 列）；寫入 0。

| 項目 | 預期 | 實際 |
| --- | --- | --- |
| 流量版本 | `4f89a398`，100% | `4f89a398`，100% |
| `d1_migrations` | 30，最後 0030，0031 為 0 | 30、`0030_component_kinds.sql`、0 |
| schema 物件／資料表 | 319／62 | 319／62 |
| 收藏表欄位／`counting_mode` | — ／0 | 10／0 |
| 收藏 | — | 266 |
| 類型分布 | — | `base` 189、`expansion` 38、`bundle` 36、`accessory` 2、`promo` 1 |
| 有組件的配件收藏（§6 第 2 項） | — | 2（全部配件都有組件，即 #264、#265） |
| 收藏管理列／收藏事件 | — | 10／19 |
| 世代列／世代總和 | — | 266／611 |
| 外鍵違反 | 0 | 0 |

- 世代總和 611：0030 B4 後為 608，#201、#200 一次性更正各 +1（610），之後今天另有 1 次收藏相關寫入使其 +1。0031 不會改變世代，B4 應仍為 611（若期間有其他寫入則以 B3 前再確認的值為準）。
- 配件只有 2 筆，就是兩塊遊戲墊；部署後由使用者在基本資料頁手動改成免清點即可（Q325 不回填）。

**B4 預期值**：ledger 31、schema 319、資料表 62、收藏表欄位 11、`counting_mode` 欄位 1、收藏 266、類型分布同上、管理列 10、事件 19、世代列 266、世代總和同 B3 前、清點模式全部 `required`（266）、預設 `'required'`、NOT NULL 1、CHECK 存在、外鍵違反 0。

### 12.11 B2 備份與本機演練結果（2026-12-03，Claude 執行，使用者授權「開始 B2」）：通過

- **官方 Export 1 次（唯讀）**：`D:/CodexHome/private-0031-backup-e4f687dc2351/boardgame-collection-db-before-0031.sql`，2,296,744 bytes，SHA-256 `32f392847bb760ea20fd505ceb023648459f7ae11829d2139d739244e35a31aa`。資料夾在專案外、已停用繼承，只有目前使用者有 FullControl；不加入 Git；備份內容沒有輸出。
- **還原**：比照 0030 B2，依資料表 → 資料列 → 索引 → 檢視表 → 觸發器的順序還原（資料表 60、資料列 7,128、索引 54、檢視表 10、觸發器 156）。所有數值與 B1 相同；schema 318、資料表 61（正式 319、62），差 1 的是 D1 內部表 `_cf_KV`，和 0030 時相同。
- **在交易中套用成功**：
  - 只有 ledger（30 → 31，最後 0031）與收藏表欄位（10 → 11）改變；
  - schema 物件數不變，除收藏表外所有物件定義不變；
  - 資料只有 `d1_migrations` 改變（收藏表不含新欄位的雜湊不變）；
  - 世代總和 611 → 611；
  - B4 查詢：清點模式 `required` 266 筆、預設 `'required'`、NOT NULL、CHECK 存在；
  - 外鍵 0、完整性 ok。
- **重複套用被拒**（`duplicate column name: counting_mode`），沒有留下變更。
- **新程式讀取**（`4e4d223` 的 `readCollectionHeader`、`readCollectionProgress`，只讀）：#264、#265 與一筆基本遊戲收藏都讀到 `required`，進度判定正常。
- 演練腳本第一次有 2 項 FAIL，都是腳本本身的問題：還原比對只排除了 schema 數、沒排除資料表數（`_cf_KV`）；第三筆抽查用了不存在的收藏 #1。修正腳本後全部通過。

遠端操作：Export 1 次，寫入 0。

**B4 預期值不變**（見 §12.10）：ledger 31、schema 319、資料表 62、收藏表欄位 11、清點模式全部 `required`、世代總和同 B3 前、外鍵 0。

### 12.12 B3 正式套用與 B4 對帳結果（2026-12-03，Claude 執行，使用者授權「執行 B3＋B4」）：通過

**套用前再確認**（SELECT 1 次，寫入 0）：套用檔 SHA-256 `f12141aa…6463` 不變；流量 `4f89a398` 100%；B1 查詢結果與 §12.10 完全相同。

**B3 正式寫入 1 次**（台北 2026-12-03 14:38:02 開始，14:38:10 結束）：`wrangler d1 execute boardgame-collection-db --remote --json --yes --file <apply0031/0031-apply.sql>`。結果 `success: true`，執行 2 個敘述，`last_row_id` 31，寫入 4 列。只執行一次，沒有重試。

**B4 唯讀對帳**（SELECT 2 次、`foreign_key_check` 1 次，寫入 0）：

| 項目 | 預期 | 實際 |
| --- | --- | --- |
| `d1_migrations` | 31，最後 0031，0031 共 1 筆 | 31、`0031_collection_counting_mode.sql`、1 |
| schema 物件／資料表 | 319／62 | 319／62 |
| 收藏表欄位／`counting_mode` | 11／1 | 11／1 |
| 收藏、類型分布 | 同 B1 | 266；`base` 189、`expansion` 38、`bundle` 36、`accessory` 2、`promo` 1 |
| 管理列／事件／世代列／世代總和 | 同 B1 | 10／19／266／611 |
| 清點模式 | 全部 `required` | `required` 266 |
| 預設值／NOT NULL／CHECK | `'required'`／1／存在 | `'required'`／1／存在 |
| 外鍵違反 | 0 | 0 |

和 B1 比，只有 ledger、最後 migration、0031 筆數、收藏表欄位數、`counting_mode` 欄位這 5 項改變，與預期相同。

**網站抽查**（不登入）：`/`、`/en/`、`/collection/`、`/en/collection/` 回 200；`/admin/`、`/admin/collection`、`/api/admin/bgg` 回 302，轉到 Access；流量仍是 `4f89a398`（舊程式，忽略新欄位）。

**下一步**（另需授權）：推送 `4e4d223`（自動部署）→ 路由抽查 → 使用者登入驗收（§12.9「之後」）。

### 12.13 推送與部署結果（2026-12-03，Claude 執行，使用者授權「授權推送部署」）

- **推送**（台北 14:40）：`git push origin main`，`530cf9e..4e4d223`。尚未提交的文件變更沒有推送。
- **Workers Builds 自動部署**：新版本 `0fc89c4e-0872-4dde-8954-662d4624978d`，台北 14:41 前接手全部流量。
- **路由抽查**（不登入）：
  - `/`、`/en/`、`/collection/`、`/en/collection/` 回 200；
  - `/games/bgg-466375` 回 307 轉到 canonical `/games/bgg/466375`，該頁 200，內容不含 `counting_mode`／`not_required`；
  - `/admin/`、`/admin/collection`、`/admin/collection/new`、`/admin/purchases/entry`、`/api/admin/bgg` 回 302，轉到 Access；
  - `/dev/ui-kit` 回 404。
- **待使用者登入驗收**：
  - 新增收藏頁選一個配件類遊戲時，清點模式預設為「免清點」（只看表單，不送出）；
  - 在基本資料頁把 #264、#265 改成免清點，進度卡的組件與清點顯示「不需要（免清點）」；
  - （可選）改回需要清點後恢復原判定。

### 12.14 使用者登入驗收（2026-12-03，Worker `0fc89c4e`）

使用者在自己的瀏覽器登入操作；Claude 以唯讀查詢確認（內建瀏覽器未登入，沒有讀頁面）。

- **基本資料頁改免清點：通過**。#264、#265 的 `counting_mode` 都是 `not_required`。#264 的收藏事件：版本 2（台北 14:45:43）是基本資料儲存，版本 3（14:46:47）是副本資料儲存，版本號正常遞增。
- **進度卡：通過**（使用者截圖）：#264 的「組件」「清點」顯示「不需要（免清點）」，沒有出現這兩步的待辦。
- **副本頁的封膜狀態**：
  - 使用者原本想把 #264 副本 #3 的封膜改成「未拆封」，被擋下，畫面顯示「收藏或副本已更新或封存」。
  - 原因是既有規則：副本有已確認的清點紀錄（#200 的 1 筆）時不能設為未拆封（`purchase-admin.ts` 的 `writeCopyCondition`），被擋時回 409 `COPY_STATE_CHANGED`。這條規則在 WF3-B 之前就存在，與本次部署無關。
  - 使用者確認遊戲墊實際已拆封，改為「已拆封」後儲存成功：副本 #3 為 `unsealed`、品況 `secondhand_used`、`condition_revision` 2。
  - 錯誤訊息不清楚，已列入 CURRENT_TASK #48 第 (4) 項。
- **未在正式環境驗證**：新增收藏頁選配件時預設為免清點（本機瀏覽器測試已涵蓋）。

## 13. 工作命令 `WF3C-20261203-01` 離藏與借出（2026-12-03 起草；Q347～Q352 已採納 A，已授權本機實作）

範圍：副本頁每一份副本可以借出、歸還、售出、送出、登記遺失，以及改回在藏，每次變更都留下事件（Q327～Q332、Q334、Q336、§7.3、§7.4）。執行者：Codex（本機、不連網）；Claude 審查並以原 `tsx` 重跑。**需要 Migration 0032（加一欄、一張事件表、觸發器）；會新增副本寫入；改回在藏時會寫整盒判定（沿用既有函式，不改 `box-completion*.ts`）。**

### 13.1 核對到的事實（2026-12-03，靜態閱讀）

- **狀態欄位**：`v2_owned_copies.inventory_status`（0007），值為 `in_collection`、`loaned`、`sold`、`gifted_away`、`lost`、`unknown`，預設 `in_collection`。**目前沒有任何程式或腳本寫入這一欄**（`src/`、`scripts/` 只有讀取）。
- **副本沒有自己的狀態 revision**：
  - 副本資料（標籤、語言、版本）用的是**收藏的** revision（`collection-copies.ts` 的 `writeCollectionCopy`，`v2_collection_events`）；
  - 品況用副本的 `condition_revision`（0021，`purchase-admin.ts` 的 `writeCopyCondition`）。
- **副本任何 UPDATE 都會讓世代 +1**：0023 的 `d1_generation_v2_owned_copies_update`。改狀態會讓開著的預期量更正預覽失效，與改品況相同，屬既有行為。
- **副本 API 的分派**：`collection-copies-api.ts`；`PATCH` 且 `action: 'condition'` 走品況，其他走副本資料。同源、`X-NotBGG-Request`、寫入限流、`Idempotency-Key` 都在這裡處理。
- **整盒判定**（`box-completion.ts`、`box-completion-write.ts`）：
  - `sold`、`gifted_away`、`lost`、`unknown` 判為 `not_in_scope`，`boxDecisionStatements` 對 `not_in_scope` 不寫任何東西，所以離藏時自然「保留最後一次判定」（Q332）。
  - `loaned` 仍在判定範圍內；在藏與借出互換不影響判定。
  - 從範圍外回到範圍內（例如售出 → 在藏）時，要重新判定：`readBoxWrite(db, collectionId, secret, copyId)` → `evaluatedBox` → `boxDecisionStatements`；之前是完成、現在不完成時會寫一筆 `lost`，之前不完成、現在完成時寫 `achieved`，都依既有規則。分類證據不可用時 `readBoxWrite` 會丟 503。
- **讀取 `inventory_status` 的地方**（§7.3 回歸清單）：

  | 位置 | 現行語意 |
  | --- | --- |
  | `collection-v2-management.ts`、`CollectionProgress.astro`、0023 檢視表、`purchase-arrival.ts`、`box-completion-write.ts` 的 `completeCopies` | 持有＝在藏＋借出 |
  | `box-completion.ts` | 售出、送出、遺失、未知不在範圍 |
  | `sleeve-shortage.ts` | 適用＝在藏＋借出；未知另外處理 |
  | `PhysicalComponentsPanel.astro`、`component-applicability.ts`、`physical-component-management.ts`、`sleeve-workflow.ts` | 只有在藏且未封膜的副本能清點、套卡套 |
  | `sleeve-apply-reasons.ts` | 套卡套需要在藏 |
  | `public-game-collection.ts` | 公開的持有數**只算在藏** |
  | `copies.astro` | 顯示狀態文字 |

  借出中的副本不能清點、不能套卡套（人不在手上），這是既有規則，本批不改。

### 13.2 決策（2026-12-03 已採納 A，DECISION_LOG WF3C-Q347～Q352）

| 編號 | 問題 | A（已採納） | B | 理由 |
| --- | --- | --- | --- | --- |
| Q347 | 用哪個 revision 守衛 | 副本新增 `inventory_revision`（0032），每份副本各自計數，事件的序號等於變更後的 revision | 沿用收藏的 revision | Q328 寫的是「副本 revision」；兩份副本同時操作不會互相衝突，也不會和基本資料、副本資料的儲存互相擋住 |
| Q348 | 公開網站的持有數要不要算借出 | 算：改成在藏＋借出，和後台、0023 檢視表一致；只改數字的計算，公開 DTO 欄位不變，不露出借出這件事 | 照舊只算在藏 | 借出的遊戲仍然是自己的；照舊的話，借出一份公開頁就會少一份。這是公開投影的變更（高敏感區），所以列為決策 |
| Q349 | 「對象」可以填在哪些變更 | 只有改為借出、售出、送出時可以填（選填）；其他變更帶了對象回 400 | 任何變更都能填 | 歸還、遺失、改回在藏沒有「對象」；需要說明的寫在備註 |
| Q350 | 發生日期 | 預設今天（台北）；可以往前填，不能填未來；不早於 1990-01-01；事件依記錄順序排列，不依發生日期重排 | 允許未來日期（預約借出） | 本批只記錄已經發生的事；記錄順序才是 revision 的順序 |
| Q351 | 規則放在哪一層 | 程式與資料庫都檢查：0032 的觸發器檢查轉移矩陣（Q334）、前狀態相符、序號連續、Q336 必填原因、對象限制、事件不可修改或刪除，並且**禁止不經事件直接改狀態** | 只在程式檢查 | 失敗關閉（AGENTS.md §4）；以後有人直接下 SQL 也不會留下沒有紀錄的狀態變更 |
| Q352 | 副本頁怎麼操作 | 每份副本的卡片顯示目前狀態與「變更狀態」按鈕；按下後在卡片內展開表單：只列出矩陣允許的目標、日期、對象（依 Q349 顯示）、備註（Q336 時必填）；卡片下方「狀態紀錄」可展開，最新 20 筆 | 另開一頁 | 和品況表單同一個位置，操作最少；版面仍要使用者看截圖確認 |

### 13.3 Migration 0032（草案，Codex 可調整寫法，語意不變）

```sql
ALTER TABLE v2_owned_copies ADD COLUMN inventory_revision INTEGER NOT NULL DEFAULT 0;

CREATE TABLE v2_copy_inventory_events (
    id INTEGER PRIMARY KEY,
    copy_id INTEGER NOT NULL REFERENCES v2_owned_copies(id) ON DELETE RESTRICT,
    collection_id INTEGER NOT NULL,
    seq INTEGER NOT NULL CHECK (seq >= 1),
    from_status TEXT NOT NULL CHECK (from_status IN ('in_collection','loaned','sold','gifted_away','lost','unknown')),
    to_status TEXT NOT NULL CHECK (to_status IN ('in_collection','loaned','sold','gifted_away','lost')),
    occurred_on TEXT NOT NULL,            -- 使用者填的日期 YYYY-MM-DD
    recorded_at INTEGER NOT NULL,         -- 伺服器時間，格式同 v2_box_completion_transitions.occurred_at
    counterparty TEXT,                    -- 僅後台
    note TEXT,                            -- 僅後台
    actor TEXT NOT NULL,
    request_key TEXT NOT NULL UNIQUE,
    request_hash TEXT NOT NULL,
    UNIQUE (copy_id, seq)
);
```

觸發器（名稱自訂，錯誤碼固定）：

1. 事件 `BEFORE INSERT`，任一條成立就 `RAISE(ABORT, 'INVENTORY_TRANSITION_INVALID')`：
   - `from_status` 不等於副本目前的狀態，或 `collection_id` 不等於副本所屬收藏；
   - `seq` 不等於副本目前的 `inventory_revision + 1`；
   - 前後狀態相同，或不在 Q334 矩陣內；
   - 從售出、送出、遺失改回在藏，但 `note` 是空的（Q336）；
   - `counterparty` 有值，但目標不是借出、售出、送出（Q349）；
   - `occurred_on` 不是 `YYYY-MM-DD`；長度上限：對象 100 字、備註 500 字。
2. 事件 `BEFORE UPDATE`、`BEFORE DELETE`：一律 `RAISE(ABORT, 'INVENTORY_EVENT_IMMUTABLE')`。
3. 副本 `BEFORE UPDATE OF inventory_status, inventory_revision`：狀態或 revision 有變時，必須 `NEW.inventory_revision = OLD.inventory_revision + 1`，而且存在一筆 `copy_id`、`seq`、`from_status`、`to_status` 都相符的事件；否則 `RAISE(ABORT, 'INVENTORY_EVENT_REQUIRED')`。所以 batch 的順序是**先寫事件、再改副本**。

- 新增副本（`INSERT`）不受影響，預設 `in_collection`、revision 0。
- 不回填事件；既有副本的 revision 都是 0。
- 正式套用比照 0031：B1 唯讀預檢、B2 備份與本機演練、B3 套用（套用檔加 `d1_migrations` 一筆）、B4 對帳，各步另行授權。

### 13.4 規格

1. **寫入**：新增 `src/lib/copy-inventory.ts`，`writeCopyInventory(db, collectionId, scope, actor, key, body, secret)`。
   - 請求：`{action: 'inventory', copyId, expectedRevision, to, occurredOn, counterparty?, note?}`，走既有副本 API 的 `PATCH`（比照 `action: 'condition'`），同源、限流、`Idempotency-Key` 沿用。
   - 文字先去頭尾空白，空字串視為沒有填。
   - 冪等：`request_key` = hash(操作者、scope、收藏、鍵)；`request_hash` 包含副本、`expectedRevision`、目標、日期、對象、備註。同鍵同內容回原結果（`replayed: true`），同鍵不同內容回 409 `IDEMPOTENCY_CONFLICT`。
   - 檢查順序：輸入格式 → 重送 → 收藏存在且 scope 相符（404）→ 收藏未封存（409 `ARCHIVED`）→ 副本屬於這個收藏（404）→ revision（409 `COPY_STATE_CHANGED`）→ 轉移規則（409 `INVENTORY_TRANSITION_INVALID`，同狀態也回這個，不寫事件）。
   - 一個 batch：事件 → 副本（`WHERE id = ? AND inventory_revision = ?`）→ 需要時的整盒判定（第 2 點）。batch 失敗時先查重送，再把觸發器錯誤、唯一鍵衝突轉成 409 `COPY_STATE_CHANGED`；其他錯誤照常丟出。
   - 回應：`{copyId, status, revision, heldAfter, box, replayed}`，`heldAfter` 是這個收藏變更後在藏＋借出的份數；`box` 是有寫整盒判定時的結果（否則為 null）。
2. **整盒判定**（Q332）：
   - 只有從範圍外（售出、送出、遺失、未知）改為範圍內（在藏、借出）時才重新判定，用 `readBoxWrite` + `evaluatedBox` + `boxDecisionStatements`（只呼叫既有匯出，不改 `box-completion*.ts`）。
   - 世代守衛：副本 UPDATE 會讓世代 +1，整盒寫入的世代條件要對準這一點。比照既有清點寫入在同一個 batch 內寫整盒的做法；如果既有函式無法在不改檔的情況下對準，就停下來回報。
   - 分類證據不可用時整個操作回 503，不寫入（失敗關閉）。
   - 離開範圍、在藏與借出互換：不寫整盒。
3. **讀取**：`readCollectionCopies` 多回傳每份副本的 `inventory_revision` 與最新 20 筆狀態事件（含對象、備註，僅後台）。公開端不讀這張表。
4. **最後一份離藏**（Q330）：`heldAfter` 為 0 時，畫面提示「這個收藏已經沒有持有中的副本，可以到基本資料修改收藏狀態」，附基本資料頁連結；不自動修改。
5. **公開持有數**（Q348 A 時）：`public-game-collection.ts` 的 `held_count` 改為在藏＋借出，只改這一句；DTO 不變。
6. **畫面**（Q352 A）：
   - 副本卡片：狀態文字照舊，旁邊加「變更狀態」。
   - 表單：目標只列矩陣允許的；日期預設今天、最大值今天；對象依 Q349 顯示；從售出、送出、遺失改回在藏時備註標為必填。
   - 送出成功後更新卡片與紀錄，不重新整理整頁；衝突時顯示「副本已被更新，請重新整理」，不要沿用 `COPY_STATE_CHANGED` 在品況表單上的含糊文案。
   - 已封存的收藏不顯示按鈕。
   - 版面要先給使用者確認（AGENTS.md §5 UI）：Codex 先交截圖。
7. **不得改變**：採購與成本、品況與 `condition_revision`、清點與卡套的寫入規則、收藏狀態、整盒的既有規則、公開 DTO 的欄位。
8. **其他**：中英文、375／768／1280、鍵盤可操作、44px、無水平溢出。

### 13.5 允許修改

| 檔案 | 範圍 |
| --- | --- |
| 新增 `migrations/0032_copy_inventory_events.sql` | §13.3 |
| 新增 `src/lib/copy-inventory.ts` | 第 1、2 點 |
| `src/lib/collection-copies-api.ts` | 只加 `action: 'inventory'` 的分派 |
| `src/lib/collection-copies.ts` | 第 3 點，只擴充讀取 |
| `src/pages/admin/collection/[id]/copies.astro`、`src/lib/collection-copies-controller.ts`、`src/lib/admin-labels.ts`（需要時） | 第 4、6 點 |
| `src/lib/public-game-collection.ts` | 第 5 點那一句（Q348 A 時才改） |
| 測試：新增 `tests/copy-inventory.test.ts`、`tests/copy-inventory-browser.mjs`；需要時調整既有測試的資料（只加欄位，不改斷言的意思） | 驗收 |
| `docs/WF3C-screenshots/`、本文件 §13.7 | 截圖、回報 |

**補充（2026-12-03，Claude 依 §13.7 阻塞回報澄清，只放寬測試資料）**：既有測試（`box-completion-events.test.ts` E12、`sleeve-shortage.test.ts` 的 `missing_copy`、`component-applicability.test.ts` 的 inventory status 情境，以及其他套用 0032 後直接 `UPDATE inventory_status` 的測試）可以改變**建立測試資料的方式**，斷言不變：
- 合法轉移：先插入一筆相符的 `v2_copy_inventory_events`，再更新副本（或改用 `writeCopyInventory`）。
- 轉成 `unknown`（0032 之前就可能存在的舊資料狀態）：建立時直接 `INSERT` 為 `unknown`；或在同一個測試內暫時刪除副本守衛觸發器、更新、再以 `sqlite_schema` 原文重建。只限測試，正式程式不得這樣做。
- 建議寫成一個共用的測試輔助函式，避免各檔各寫一套。

不得修改：`box-completion*.ts`、`physical-component-*.ts`、`component-applicability.ts`、`sleeve-*.ts`、`purchase-*.ts`、`collection-progress.ts`、`collection-v2-management.ts`、其他公開端檔案、授權、限流、`wrangler.json`、依賴、其他 Migration。如果發現非改不可，就停下來回報。

### 13.6 驗收

| 編號 | 情境 |
| --- | --- |
| C01 | Migration：既有副本 revision 都是 0、狀態不變；重複套用失敗且沒有留下變更；`foreign_key_check` 0 |
| C02 | 轉移矩陣：Q334 的 36 格逐一測（API 與觸發器各一次）；同狀態不寫事件；不能改為未知 |
| C03 | 直接下 SQL 改狀態（沒有事件）被擋；事件不能修改或刪除；序號跳號、前狀態不符被擋 |
| C04 | 原子性：任一句失敗時事件、副本、整盒都沒有寫入 |
| C05 | 冪等：同鍵重送不產生第二筆事件，回原結果；同鍵不同內容 409 |
| C06 | revision 衝突 409 且沒有寫入；兩份副本同時操作互不影響；已封存收藏 409 |
| C07 | Q336：從售出、送出、遺失改回在藏沒有備註被擋；Q349：不該填對象時帶了被擋；日期格式、未來日期、早於 1990 被擋 |
| C08 | 最後一份離藏回 `heldAfter: 0` 並顯示提示；收藏狀態沒有被改 |
| C09 | 整盒：完成的副本售出後保留完成，沒有事件；改回在藏後依現況重新判定（仍完成→不寫事件；已不完成→寫 `lost`）；在藏與借出互換不寫；分類證據不可用時 503 且沒有寫入 |
| C10 | 回歸：持有數、卡套缺口、進度卡、到貨、組件頁可清點的副本，在借出、售出、未知各狀態下符合 §13.1 表格的語意 |
| C11 | 公開頁與公開 API 不含對象、備註、事件；Q348 A 時借出的副本算在公開持有數內 |
| C12 | 採購、成本、品況、清點歷史在操作前後相同 |
| C13 | 中英文、1280／768／375、鍵盤、44px、無水平溢出 |

基準：Node `--test-concurrency=4` 0 失敗（`p3-stage1` 照舊排除；`d1-0023-review` 失敗時單獨重跑確認），`astro check` 0 錯誤。瀏覽器：新腳本，加上既有的收藏詳細頁、組件頁、卡套、整盒相關腳本。截圖：副本卡片、展開的表單（借出與改回在藏兩種）、狀態紀錄、最後一份離藏的提示，各取中文 1280 與 375，再加英文 1280；放 `docs/WF3C-screenshots/`。

**正式 D1 唯讀查詢**（需另外授權，建議在 B1 預檢時一起做）：各 `inventory_status` 的副本數，1 句只回傳計數。結果用來確認目前沒有非在藏的副本，以及 `unknown` 的數量。

限制比照 §9.5：不連網、不碰正式 D1、不提交、不推送、不部署；不用 worktree、`reset`、`checkout --`、`clean`、`stash`；不讀 `.env`、`.dev.vars`、`backups/`、`*.sql` 備份；不跑 `npm run build`。

### 13.7 Codex 執行回報

**2026-12-03（Asia/Taipei）｜本機實作部分寫入，驗收阻塞**

- 新增 `migrations/0032_copy_inventory_events.sql`、`src/lib/copy-inventory.ts`。事件及副本寫入同批提交，回到判定範圍時沿用既有整盒函式。整盒守衛以前置世代與副本更新後的世代分別比對。事件附存 `held_after` 與 `box_result`，供之後重送回傳原結果（草案欄位之外的實作差異）。
- 修改 `src/lib/collection-copies-api.ts`（PATCH 分派）、`src/lib/collection-copies.ts`（副本狀態 revision 與最新 20 筆紀錄）、`src/lib/public-game-collection.ts`（只調整持有數 SQL）、`src/pages/admin/collection/[id]/copies.astro` 與 `src/lib/collection-copies-controller.ts`（中英文表單、紀錄、最後一份離藏提示）。這些變更尚未完成驗收。沒有刪除檔案。
- 阻塞原因（靜態核對）：`tests/box-completion-events.test.ts` 的 E12 會在套用全部 Migration 後直接把副本改成借出、售出、未知。依 C02、C03，0032 要拒絕這些無事件的更新，也不能接受轉成未知的事件。`tests/sleeve-shortage.test.ts` 的 `missing_copy` 同樣會在套用全部 Migration 後直接改成售出。兩處均需改測試資料建立方式，單加欄位無法解決。依工作命令遇到範圍衝突即停止，未改既有 fixture 或斷言。
- 尚未執行測試驗證。Node 全套、`d1-0023-review` 單跑、Astro check、新增與既有瀏覽器腳本均未執行，沒有測試結果或錯誤數。C01～C13 尚無驗收結果，兩支新增測試與截圖尚未建立。

**2026-12-03（Asia/Taipei）｜依 §13.5 補充接續本機驗收**

- 新增 `tests/copy-inventory.test.ts`、`tests/copy-inventory-browser.mjs`、`tests/helpers/copy-inventory-fixture.ts`、`docs/WF3C-screenshots/` 下 15 張 PNG。修改 `tests/box-completion-events.test.ts` 與 `tests/sleeve-shortage.test.ts` 的測試資料建置，保留原有業務斷言。E12 合法轉移使用共用輔助函式，舊有未知狀態在隔離交易中暫時移除守衛，並從 `sqlite_schema` 原文重建。組件適用性測試只套用到 0025，繼續保留歷史測試範圍。
- 新增 Node 驗收 13 個全數通過。C02 含 36 格 API 與 36 格 SQL 檢查，C04 含 4 個批次敘述位置及世代變更，C06～C12 含衝突、資料隱私與既有流程回歸。此次只改測試、截圖和本節回報，沿用前次實作及上段所述的回執欄位差異。
- Edge 本機測試 9 支皆通過（結束碼皆為 0）。新腳本涵蓋 6 種語言／寬度組合、鍵盤展開、44px、無水平溢出、離藏提示、衝突、封存及公開頁／API。既有腳本為 `admin-collection-detail`（74 項）、`physical-quantity`（36 條 PASS，含組件及整盒）、`sleeve-workflow`（5 條 PASS）、`sleeve-shortage`（8 項）、`collection-progress`（腳本通過）、`purchase-admin`（7 條 PASS）、`public-site`（3 條 PASS）、`purchase-arrival`（腳本通過）。新截圖為中文 1280px、中文 375px、英文 1280px，各含副本卡、借出表單、改回在藏表單、狀態紀錄、最後一份離藏警示。
- `npm run astro -- check` 在排除機密檔案的暫存副本執行，450 檔，1 個錯誤、0 個警告、29 個提示，結束碼 1。`src/lib/copy-inventory.ts:142:65` 的 `result.results[0]` 為 `unknown`（TS2571）。依本輪保留正式程式原樣的指示，0 錯誤門檻仍阻塞。截圖亦可見副本狀態和離藏提示已即時更新，而同頁進度卡仍顯示更新前的計數，重新載入頁面才會重讀進度。

**備註（Claude）**：Codex 在上段之後因使用額度用完而中止，§13.7 最後的型別錯誤與全套測試由 Claude 接手處理，見 §13.8。

### 13.8 Claude 審查結果（2026-12-03，本機）

- **Migration 0032**：與 §13.3 一致，觸發器涵蓋 Q334 矩陣、前狀態與序號、Q336 必填原因、Q349 對象限制、日期格式、長度、事件不可修改或刪除、副本狀態必須有相符事件。另外擋下 `INSERT OR REPLACE` 刪掉既有事件的寫法。
- **偏離草案（接受）**：事件表多兩欄 `held_after`、`box_result`，保存原本的回應，讓同鍵重送在之後有其他寫入時仍回原結果。只存在後台，公開端不讀這張表。
- **寫入**（`copy-inventory.ts`）：檢查順序、冪等、revision 守衛符合 §13.4。範圍、封存、世代守衛不成立時，事件序號寫成 0，被觸發器擋下，整批中止，不會略過插入而留下一半。整盒只在從範圍外回到範圍內時重新判定，以更新後的狀態評估；世代條件比對副本 UPDATE 之後的值（+1）。分類證據不可用時 `readBoxWrite` 回 503。
- **Claude 修正**：`copy-inventory.ts:142` 的 `result.results[0]` 型別為 `unknown`（TS2571），加型別斷言。
- **測試資料**：E12 與卡套缺口 `missing_copy` 依 §13.5 補充改用 `tests/helpers/copy-inventory-fixture.ts`；E12 的 `unknown` 以暫時移除守衛、再用 `sqlite_schema` 原文重建的方式建立。斷言沒有改。
- **Claude 重跑結果**：
  - Node 全套（排除 `p3-stage1`，`--test-concurrency=4`）811 項、810 通過、1 失敗：`public-read-budget` 的 miniflare 連線 `ECONNRESET`；單獨重跑 1/1 通過。
  - `npm run astro -- check`：451 檔，0 錯誤、0 警告、31 提示。
  - `copy-inventory-browser.mjs`（`node --import tsx`，`D1_A3_EDGE_LOCAL_TEST_MODE=1`）：結束碼 0，6 種語言與寬度組合全部 PASS，15 張截圖。
  - `git diff --check`：0。
  - 既有瀏覽器腳本 8 支依 §13.7 的 Codex 結果，Claude 沒有重跑。
- **已知限制**：副本狀態改完後，副本頁上方的進度卡要重新整理頁面才會更新（狀態文字、紀錄、離藏提示會即時更新）。列為技術債，不影響資料。
- **版面**：截圖在 `docs/WF3C-screenshots/`；使用者 2026-12-03 確認「版面可以」（AGENTS.md §5 UI）。
- **未做**：正式套用 0032、提交、推送、部署都未授權。

### 13.9 正式套用 0032 執行單（2026-12-03 起草，每步另行授權）

比照 §12.9（0031）的 B1～B4。0032 除了加一欄，還新增一張資料表和 4 個觸發器，所以 B2 演練要多驗證觸發器與舊程式的相容。

**0032 的性質**
- `v2_owned_copies` 加 `inventory_revision`（預設 0），不重建資料表、不回填；`ALTER` 不觸發 0023 的世代觸發器，世代總和不變。
- 新增 `v2_copy_inventory_events`（附 2 個唯一鍵自動索引）與 4 個觸發器：schema 物件 +7、資料表 +1、觸發器 +4。
- 既有副本的狀態不變、revision 都是 0，事件 0 筆。
- **對現行 Worker `0fc89c4e`（舊程式）的影響**：舊程式不寫 `inventory_status`；新增副本、修改副本資料與品況都不碰受守衛的兩欄，所以不受觸發器影響。本機已驗證（下方）。先套用、後部署是安全的。
- **順序**：必須先套用 0032，再推送 `678ab0f`。反過來時，新程式讀 `inventory_revision` 和事件表會失敗，副本頁會出錯。
- **退回**：不需要刪除任何物件；舊程式忽略新欄位與新表。

**檔案**（scratchpad 的 `apply0032/`）
- 套用檔 `0032-apply.sql`：Git `678ab0f` 的 0032（SHA-256 `0f6b7ba0…9a85`，與工作樹相同）＋ `INSERT INTO d1_migrations(name) VALUES ('0032_copy_inventory_events.sql');`，合併後 SHA-256 `af14b658…f223`。
- 查詢 `q32.json`：
  - B1：ledger、schema 物件、資料表、觸發器、0032 物件數、副本表欄位數、`inventory_revision` 是否存在、副本數、副本狀態分布、收藏數、整盒現況與轉移筆數、世代列與總和；
  - B4：事件筆數、預設值、NOT NULL、非 0 的 revision 數、4 個觸發器、事件表索引數。
- **本機驗證**（migrations 0001～0031 建的資料庫，`verify-local.txt`）：
  - 套用後只改變 ledger、schema 物件（+7）、資料表（+1）、觸發器（+4）、0032 物件（5）、副本表欄位（+1）；副本數、狀態分布、世代總和不變。
  - B4：事件 0、預設 `0`、NOT NULL 1、非 0 revision 0、觸發器 4、索引 2。
  - 重複套用被拒（`duplicate column name`）。
  - 舊程式式的寫入（改副本標籤、新增副本）照常成功；不經事件直接改狀態被擋（`INVENTORY_EVENT_REQUIRED`）；事件＋更新成功；改成未知、售出改回在藏沒有備註被擋；刪除事件被擋。
  - 外鍵 0、完整性 ok。

**B1 唯讀預檢**（需授權）
- 查部署狀態 1 次（流量應為 `0fc89c4e`）。
- B1 查詢 1 次（約讀數千列）；`PRAGMA foreign_key_check` 1 次。
- 這也涵蓋 §13.6 的正式唯讀查詢：各 `inventory_status` 的副本數，只回傳計數。
- 預期：ledger 31、最後 0031、0032 為 0；schema 319、資料表 62（含 `_cf_KV`）；0032 物件 0；`inventory_revision` 欄位 0；外鍵違反 0。

**B2 備份與本機演練**（需授權）
- 官方 Export 1 次（唯讀），存到專案外、只限目前使用者的資料夾，不加入 Git，不輸出內容。
- 本機依相依順序還原後確認與 B1 一致，在交易中套用，檢查：
  - 只有上面列的項目改變，既有資料表的資料雜湊都不變（`v2_owned_copies` 比對時排除新欄位）；
  - 世代總和不變；重複套用被拒；
  - 在 savepoint 裡用真實資料試寫：舊程式式的副本編輯成功、不經事件改狀態被擋、一筆合法事件＋更新成功，然後回滾；
  - 外鍵與完整性檢查通過。

**B3 正式套用**（需授權）
- 套用前再確認：套用檔雜湊、流量版本、B1 基準都沒變（SELECT 1 次）。
- 正式寫入 1 次：`wrangler d1 execute boardgame-collection-db --remote --json --yes --file <0032-apply.sql>`，不用 `migrations apply`。
- 失敗時：D1 會整批回滾。先用 SELECT 確認 ledger 仍是 31、事件表不存在，再回報，不重試。

**B4 套用後唯讀對帳**（與 B3 一起授權）

| 項目 | 預期 |
| --- | --- |
| `d1_migrations` | 32，最後 0032，0032 共 1 筆 |
| schema 物件／資料表／觸發器 | B1 +7／+1／+4；0032 物件 5 |
| 副本表欄位數 | B1 +1；`inventory_revision` 欄位 1 |
| 副本數、狀態分布、收藏數、整盒現況與轉移、世代列與總和 | 與 B1 相同 |
| 事件筆數／非 0 revision | 0／0 |
| 預設值／NOT NULL／關鍵觸發器／事件表索引 | `0`／1／4／2 |
| 外鍵違反 | 0 |

網站抽查：公開頁 200、後台 302；流量仍是 `0fc89c4e`。

**之後**（各自另行授權）
- 推送 `678ab0f`（含 `6a7f872`），Workers Builds 自動部署，路由抽查。
- 使用者登入驗收（建議挑一份自己確定要登記的副本，不要為測試製造資料）：
  - 副本頁看到「變更狀態」與「狀態紀錄」；
  - 實際借出或歸還一次（或只展開表單確認選項，不送出）；
  - 公開頁的持有數照常。

**使用者需要準備**：期間不要另外修改 D1 或部署。若 wrangler 認證過期，請在自己的終端執行 `npx wrangler login`。B1～B4 不需要網站 Access 登入。

### 13.10 B1 唯讀預檢結果（2026-12-03 15:39，Claude 執行，使用者授權「開始唯讀預檢」）：通過

- 部署狀態：流量 100% `0fc89c4e`。
- B1 查詢（讀 2,205 列、寫 0 列）：

  | 項目 | 結果 | 預期 |
  | --- | --- | --- |
  | ledger／最後／0032 | 31／`0031_collection_counting_mode.sql`／0 | 相符 |
  | schema 物件／資料表／觸發器 | 319／62／156 | 相符 |
  | 0032 物件／`inventory_revision` 欄位 | 0／0 | 相符 |
  | 副本表欄位數 | 16 | — |
  | 副本數／狀態分布 | 10／全部 `in_collection` | — |
  | 收藏數 | 266 | — |
  | 整盒現況／轉移 | 3／3 | — |
  | 世代列／總和 | 266／630 | — |

- `PRAGMA foreign_key_check`：0 列。
- §13.6 的正式唯讀查詢：10 份副本全部在藏，沒有借出、離藏或 `unknown` 的副本；套用後不會有舊狀態需要處理。
- 結果存在 scratchpad `apply0032/b1-result.json`（只有計數）。

### 13.11 B2 備份與本機演練結果（2026-12-03 15:45，Claude 執行，使用者授權「開始 B2」）：通過

- **官方 Export（唯讀）**：`D:/CodexHome/private-0032-backup-1efdcb86705a/boardgame-collection-db-before-0032.sql`，2,306,480 bytes，SHA-256 `1e039fdcdf6dc9f8b63c11f1496d3f2fb949c2d47f477f2d43b9e3ae12620a4d`。資料夾在專案外、已停用繼承，只有 `TRANMAX\031202` 有 FullControl；不加入 Git；備份內容沒有輸出。
  - 第一次建立資料夾時把權限給了本機同名帳號，wrangler 無法寫入，匯出失敗；改成目前登入的網域帳號後重試成功。失敗那次可能已在遠端建立過一次匯出（唯讀），沒有寫入。
- **還原**：資料表 60、資料列 7,139、索引 54、檢視表 10、觸發器 156，數值與 B1 相同；schema 318、資料表 61（正式 319、62），差的是 D1 內部表 `_cf_KV`。
- **在交易中套用成功**（`rehearse0032.mts`，全部 PASS）：
  - 改變的只有 ledger（31 → 32）、schema 物件（+7）、資料表（+1）、觸發器（+4）、0032 物件（5）、副本表欄位（16 → 17）；
  - 副本表以外的 schema 物件定義都不變；資料只有 `d1_migrations` 改變（副本表不含新欄位的雜湊不變）；
  - 世代總和 630 → 630；
  - B4 查詢：事件 0、預設 `0`、NOT NULL、非 0 revision 0、觸發器 4、索引 2；
  - 外鍵 0、完整性 ok。
- **重複套用被拒**（`duplicate column name: inventory_revision`），沒有留下變更。
- **真實資料試寫**（savepoint，之後回滾且確認沒有留下變更），使用一份有整盒判定的副本：
  - 舊程式式的副本編輯成功；不經事件改狀態被擋（`INVENTORY_EVENT_REQUIRED`）；
  - 事件＋更新（在藏 → 售出）成功，世代照常增加，整盒判定沒有被改（Q332 保留）；
  - 售出改回在藏沒有備註被擋；刪除事件被擋。
- **新程式讀取**（`678ab0f` 的 `readCollectionCopies`，只讀）：收藏 #262 的副本讀到 revision 0、事件 0 筆。

遠端操作：Export（唯讀）成功 1 次，另有 1 次因本機權限失敗；寫入 0。

**B4 預期值**：ledger 32、schema 326、資料表 63、觸發器 160、0032 物件 5、副本表欄位 17、副本 10 份全部在藏、收藏 266、整盒 3／3、世代總和同 B3 前、事件 0、外鍵 0。

### 13.12 B3 正式套用與 B4 對帳結果（2026-12-03，Claude 執行，使用者授權「執行 B3＋B4」）：通過

- **套用前確認**：套用檔 SHA-256 `af14b658…f223` 不變；流量 100% `0fc89c4e`；B1 查詢與 §13.10 完全相同。
- **B3 正式寫入 1 次**（台北 15:47:30）：`wrangler d1 execute boardgame-collection-db --remote --json --yes --file 0032-apply.sql`，成功；`changed_db` true、寫 12 列、讀 323 列。
- **B4 對帳**（唯讀）：

  | 項目 | 結果 | 預期 |
  | --- | --- | --- |
  | `d1_migrations` | 32，最後 `0032_copy_inventory_events.sql`，0032 共 1 筆 | 相符 |
  | schema 物件／資料表／觸發器 | 326／63／160（B1 +7／+1／+4）；0032 物件 5 | 相符 |
  | 副本表欄位 | 17；`inventory_revision` 1 | 相符 |
  | 副本 10 份全部在藏、收藏 266、整盒 3／3、世代列 266、總和 630 | 與 B1 相同 | 相符 |
  | 事件／非 0 revision | 0／0 | 相符 |
  | 預設值／NOT NULL／關鍵觸發器／事件表索引 | `0`／1／4／2 | 相符 |
  | 外鍵違反 | 0 | 相符 |

- **網站抽查**（不登入）：`/`、`/en/`、`/collection/`、`/en/collection/` 回 200；`/admin/`、`/admin/collection`、`/api/admin/bgg` 回 302，轉到 Access；流量仍是 `0fc89c4e`（舊程式，不寫狀態，不受觸發器影響）。第一次抽查用錯主機名稱（全部 000，沒有連到網站），改用正確網址後重跑。

遠端操作：套用前 SELECT 1 次、正式寫入 1 次、B4 SELECT 3 次、部署狀態 2 次。

**下一步**（另行授權）：推送 `678ab0f`（含 `6a7f872` 與本次文件提交），Workers Builds 自動部署。

### 13.13 推送與部署結果（2026-12-03，Claude 執行，使用者授權「授權推送部署」）

- **推送**（台北 15:49）：`git push origin main`，`4e4d223..2e9e65d`（含 `6a7f872`、`678ab0f`、`2e9e65d`）。
- **Workers Builds 自動部署**：新版本 `82e20080-6678-43b5-b0ca-84a45e7dee61`，台北 15:50:35 前接手全部流量。0032 已在 15:47 先套用，順序符合 §13.9。
- **路由抽查**（不登入）：
  - `/`、`/en/`、`/collection/`、`/en/collection/` 回 200；
  - `/games/bgg-466375` 回 307 轉到 canonical，`/games/bgg/466375` 回 200，內容不含 `inventory_revision`、`counterparty`、`inventory_events`；
  - `/admin/`、`/admin/collection`、`/admin/collection/264/copies`、`/api/admin/bgg`、`/api/admin/collection/264/copies` 回 302，轉到 Access；
  - `/dev/ui-kit` 回 404。
- **待使用者登入驗收**：
  - 副本頁看到「變更狀態」與「狀態紀錄」，目標選項符合目前狀態；
  - 實際借出或歸還一份確定要登記的副本（或只展開表單確認選項，不送出），不要為測試製造資料；
  - 公開頁的持有數照常。

### 13.14 使用者登入驗收（2026-12-03，Worker `82e20080`）

- 使用者在自己的瀏覽器登入，依 §13.13 的步驟操作後回報「已完成」（副本頁的「變更狀態」、「狀態紀錄」、目標選項、日期與對象欄位、公開頁持有數）。
- Claude 唯讀確認（SELECT 1 次，不讀對象與備註內容）：`v2_copy_inventory_events` 0 筆，10 份副本全部仍為 `in_collection`。使用者這次沒有送出狀態變更，正式環境沒有新增資料，符合「不要為測試製造資料」。
- **未在正式環境驗證**：實際送出一次狀態變更（寫入、事件、紀錄即時更新、離藏提示）。本機的 Node 與瀏覽器測試已涵蓋；之後第一次真的借出或歸還時，可以再用唯讀查詢確認事件。

## 14. 工作命令 `COPYUI-20261203-01` 副本頁改版（2026-12-03 起草；Q353～Q358 已採納 A，已授權本機實作）

來源：使用者 2026-12-03 貼上的外部設計審查（建議「精簡副本卡片＋獨立操作彈窗」，UI-01～UI-10）。本節只採用與現有程式相容的部分；審查中的清點數值、多副本範例是示意資料，不是需求。**定位為畫面改版：不改 Schema、Migration、API 契約、狀態轉移規則、清點與整盒判定規則。** 執行者：Codex（本機、不連網）；Claude 審查並以原 `tsx` 重跑。版面依 AGENTS.md §5 需要使用者看截圖確認。

### 14.1 核對到的事實（2026-12-03，靜態閱讀）

- **頁面**：`src/pages/admin/collection/[id]/copies.astro`，控制器 `collection-copies-controller.ts`（96 行）。目前由上到下：
  1. 頁首、進度卡、分頁籤；
  2. 「新增一份副本」整張可展開卡片；
  3. 每份副本一張卡片：標題、封膜與狀態文字、「變更狀態」展開表單、「狀態紀錄」展開清單、**直接可編輯**的標籤／語言／版本欄位與「儲存副本」、最下方的「副本狀況與檢查」展開表單。
- **寫入只有一個端點**：`/api/admin/collection/[id]/copies`，`POST` 新增、`PATCH` 編輯、`PATCH action:'condition'` 品況、`PATCH action:'inventory'` 狀態。改版只改送出表單的位置，請求內容不變。
- **儲存後行為不一致**：新增、編輯、品況成功後用 `sessionStorage` 留訊息並重新載入；狀態變更則只替換該卡片的狀態區，所以頁首進度卡不會更新（WF3-C §13.8 已知限制）。
- **清點摘要不必新增查詢**：頁面已載入的 `readCollectionProgress` 對每份副本算好 `counted`（已確認清點的組件數）與 `applicable`（適用組件數），進度卡已在用（`CollectionProgress.astro` 第 101 行）。整盒判定的結果存在 `v2_box_completion_current.status`（`complete`／`incomplete`），頁面目前沒讀。
- **彈窗已有前例**：原生 `<dialog>`，例如 `ComponentPhotoDialog.astro`、`D1QuantityPreviewDialog.astro`。
- **副本清單分頁**：每頁 20 份；全部副本的狀態統計要用進度資料（不受分頁限制），不能用當頁清單。
- **依賴副本頁的瀏覽器腳本**：`admin-collection-detail`、`collection-progress`、`purchase-admin`、`purchase-arrival`、`collection-create`、`copy-inventory` 等，改版會改到它們用的選擇器。

### 14.2 決策（2026-12-03 已採納 A，DECISION_LOG COPYUI-Q353～Q358）

| 編號 | 問題 | A（已採納） | B | 理由 |
| --- | --- | --- | --- | --- |
| Q353 | 範圍 | 採 UI-01～UI-09；UI-10「配件配置」不做也不留空按鈕 | 連配件配置入口一起做 | 配件配置還沒有資料與規則，空入口會讓人以為能用 |
| Q354 | 哪些操作改成彈窗 | 新增副本、編輯資料、變更狀態、狀況與檢查四個都用原生 `<dialog>`；卡片平常只顯示資訊與按鈕 | 只把變更狀態改彈窗，其他維持展開 | 四種操作性質不同，同一個模式比較好學；卡片平常沒有輸入框，避免誤改 |
| Q355 | 卡片上的清點摘要 | 顯示「已清點 X／Y 種」（沿用進度資料的 `counted`／`applicable`）與整盒判定（讀 `v2_box_completion_current`：完成／未完成／尚未判定），附「到組件頁」連結；免清點的收藏顯示「免清點」 | 只顯示 X／Y | X／Y 只是進度；「完成」必須來自既有的整盒判定（N>0、M=N、U=0），不能由 X=Y 推得 |
| Q356 | 頁首統計 | 標題列「收藏副本（N）」＋「新增副本」按鈕；下方一行「在藏 a · 借出 b · 其他 c」，用進度資料計算 | 每項做成大數字卡 | 一行就夠；大數字卡在手機上占太多高度 |
| Q357 | 儲存成功後 | 四種操作一律重新載入頁面並顯示成功訊息（狀態變更也改成這樣） | 全部改成只替換卡片 | 一次解決進度卡不同步（WF3-C 已知限制）；寫入不頻繁，重新載入的代價小 |
| Q358 | 狀態紀錄放哪 | 卡片上「紀錄」按鈕開啟唯讀彈窗，顯示最新 20 筆狀態事件；本批只放狀態事件，不合併品況與清點歷史 | 合併所有歷史 | 品況與清點歷史各有既有頁面與格式，合併要另外設計 |

### 14.3 規格

1. **頁首**：`收藏副本（N）` 與右側「新增副本」按鈕（封存時不顯示）；下方一行狀態統計（Q356）；原本的說明文字縮成一行放在統計下方。
2. **副本卡片**（每份一張，資訊為主）：
   - 標題：`#id 標籤`（沒有標籤時顯示「未命名」）。
   - 標籤列：在藏狀態、封膜狀態、取得時品況、檢查狀態（未檢查／已檢查確認／待複查）。
   - 資訊：語言、版本（空的顯示「—」）、清點摘要（Q355）。
   - 按鈕：編輯資料、變更狀態、狀況與檢查、紀錄。封存時只留「紀錄」。
3. **彈窗**（Q354）：
   - 共用一個彈窗元件或四個各自的 `<dialog>` 都可以；開啟時焦點移到第一個欄位，`Esc` 與「取消」關閉，關閉後焦點回到原按鈕。
   - 欄位與目前的表單完全相同，送出的請求內容不變（含冪等鍵的處理）。
   - 「變更狀態」彈窗上方顯示副本摘要與目前狀態；目標選項、對象、必填原因的規則照 WF3-C。
   - 有未儲存的輸入時，關閉要確認；離頁保護照舊。
   - 錯誤訊息顯示在彈窗內，不關閉彈窗。順便修 CURRENT_TASK #48 (4)：品況被擋時（已清點或套卡套的副本設為未拆封）顯示具體原因，而不是「收藏或副本已更新或封存」。只改前端文案的對應；如果後端回的代碼無法區分，就停下來回報，不改 API。
   - **補充（2026-12-03，Claude 依 §14.6 停止回報澄清；不放寬禁改檔案）**：品況的 409 確實無法區分原因（`purchase-admin.ts` 一句 UPDATE 同時檢查 revision、封存、卡套、已清點），所以 #48 (4) 改成前端處理，不改 API：
     - **送出前預先檢查**：選了「未拆封」時，如果這份副本在頁面已載入的進度資料中已清點（`counted > 0`）或已有卡套套用（`used > 0` 或 `legacy`），就在彈窗內直接說明「這份副本已有清點或卡套紀錄，不能設為未拆封」，不送出。
     - **仍收到 409 時**：顯示涵蓋全部原因的文案，例如「無法儲存：副本資料可能已被更新、收藏已封存，或副本已有清點／卡套紀錄。請重新載入後確認。」
     - 其他項目照 §14.3 實作，不因這一項停下。
4. **儲存成功**（Q357）：重新載入頁面，捲到該副本卡片，顯示成功訊息。
5. **紀錄彈窗**（Q358）：唯讀，最新 20 筆；對象與備註照舊只在後台。
6. **響應式**：1280 兩欄資訊；375 單欄，「變更狀態」為全寬主要按鈕，其他三個按鈕兩欄排列；44px、鍵盤可操作、無水平溢出；中英文。
7. **不得改變**：API 請求與回應、Schema、狀態轉移與清點、整盒、品況規則、公開端。

### 14.4 允許修改

| 檔案 | 範圍 |
| --- | --- |
| `src/pages/admin/collection/[id]/copies.astro` | 版面 |
| `src/lib/collection-copies-controller.ts` | 彈窗、送出、重新載入、錯誤文案 |
| 新增 `src/components/admin/CopyCard.astro`、`CopyDialogs.astro`（名稱可調） | 拆出元件 |
| `src/lib/collection-copies.ts` | 只加讀取 `v2_box_completion_current.status`（Q355） |
| `src/lib/admin-labels.ts` | 需要時加文字 |
| 依賴副本頁的瀏覽器腳本 | 只改選擇器與操作步驟（開彈窗再填），不改斷言的意思 |
| 新增 `tests/copy-page-browser.mjs`；`docs/COPYUI-screenshots/`；本文件 §14.6 | 驗收、截圖、回報 |

**補充（2026-12-03，Claude 依 §14.6 第二次停止回報澄清）**：既有瀏覽器腳本的斷言如果驗證的正是 Q354、Q357 明確取代的舊行為（例如狀態儲存後只替換卡片、不重新載入；卡片預設就有輸入框；用 `<details>` 展開表單），可以改成驗證已採納的新行為（例如「儲存後重新載入整頁、捲到該卡片、顯示成功訊息」）。每一處都要在 §14.6 列出檔案、行號與改前改後的意思。其他斷言仍只改選擇器與步驟。只有碰到 API、Schema、規則或禁改檔案時才停下；這類由已採納決策直接造成的斷言更新不必停下。

不得修改：API（`collection-copies-api.ts`、`copy-inventory.ts`、`purchase-admin.ts`）、`collection-progress.ts`、`CollectionProgress.astro`、`box-completion*.ts`、Migration、公開端、授權、限流、依賴。如果發現非改不可，就停下來回報。

### 14.5 驗收

| 編號 | 情境 |
| --- | --- |
| U01 | 卡片預設沒有可編輯的輸入框；資訊與標籤正確（含沒有標籤、沒有語言版本的副本） |
| U02 | 四個彈窗：開啟、`Esc`／取消關閉、焦點回原按鈕；未儲存時關閉要確認 |
| U03 | 新增、編輯、狀態、品況四種送出的請求內容與改版前相同（逐欄比對）；成功後重新載入、捲到卡片、顯示訊息；進度卡同步更新 |
| U04 | 錯誤留在彈窗內；409、400、網路錯誤；品況被擋時顯示具體原因 |
| U05 | 清點摘要：X／Y 與進度卡一致；整盒完成、未完成、尚未判定三種；免清點收藏顯示「免清點」；不在藏的副本不顯示清點摘要 |
| U06 | 頁首統計：多份副本、跨分頁（21 份以上）時數字仍正確 |
| U07 | 封存的收藏：沒有新增、編輯、狀態、品況按鈕，只剩紀錄 |
| U08 | 既有瀏覽器腳本（只改選擇器）全部通過 |
| U09 | 中英文、1280／768／375、鍵盤、44px、無水平溢出 |

基準：Node `--test-concurrency=4` 0 失敗（`p3-stage1` 照舊排除），`astro check` 0 錯誤。截圖：一份副本、三份副本（本機測試資料）、四個彈窗、封存；各取中文 1280 與 375，再加英文 1280；放 `docs/COPYUI-screenshots/`。

限制比照 §9.5：不連網、不碰正式 D1、不提交、不推送、不部署；不用 worktree、`reset`、`checkout --`、`clean`、`stash`；不讀 `.env`、`.dev.vars`、`backups/`、`*.sql` 備份；不跑 `npm run build`；LF 換行。

### 14.6 Codex 執行回報

2026-12-03（Asia/Taipei）｜COPYUI-20261203-01｜已依 §14.3 停止於唯讀核對。

- 阻塞：品況 PATCH 設為未拆封（`sealed`）時，已有已確認清點、已有卡套套用紀錄、副本版本不符或收藏封存，均可能回傳 HTTP 409 `COPY_STATE_CHANGED`。前端無法從回應判定具體原因。HTTP 400 `INVALID_COPY_CONDITION` 僅識別送出的品況標籤與封膜狀態互斥。[品況寫入守衛](../src/lib/purchase-admin.ts#L223) · [API 錯誤回應](../src/lib/collection-copies-api.ts#L31)
- 新增 0 檔、修改 1 檔（本文件 §14.6）、刪除 0 檔。改版、瀏覽器腳本及截圖均待完成。
- 驗證：已完成錯誤路徑的靜態核對。尚未執行測試驗證。Node 測試、Astro check、新舊瀏覽器腳本及 U01～U09 均未執行，產出截圖 0 張。
- 規格執行：依停止條件結束。續作需先確認如何處理無法區分的品況錯誤。

2026-12-03（Asia/Taipei）｜COPYUI-20261203-01｜接續核對。

- §14.3 補充已解除先前的品況阻塞。前端預檢及 409 文案依補充規格可實作。
- 新阻塞：U03 要求狀態儲存後重新載入整頁。既有 `copy-inventory-browser.mjs` 的 `submit()` 斷言 `window.inventoryPageMarker === true`，明確要求儲存保留目前的文件。只改選擇器及操作步驟無法同時滿足 U03 與 U08。需確認是否允許將這一項舊斷言更新為驗證整頁重新載入。[既有斷言](../tests/copy-inventory-browser.mjs#L197)
- 本次新增 0 檔、修改 1 檔（本文件 §14.6）、刪除 0 檔。尚未實作改版及調整測試；尚未執行測試驗證，產出截圖 0 張。

#### COPYUI-20261203-01 最終回報（2026-12-03，Asia/Taipei）

**已實作**。採用唯讀副本卡與原生彈窗，沿用既有進度資料及整盒判定，統一四種儲存後的整頁重載、副本定位與成功訊息。品況預檢使用該副本的 `counted`、`used` 與 `legacy`，其餘 409 在彈窗內顯示涵蓋各原因的訊息。

- 新增 25 檔。[驗收腳本](../tests/copy-page-browser.mjs) 及 [24 張截圖](COPYUI-screenshots/)；單副本、三副本、四個寫入彈窗、紀錄彈窗和封存各 3 張（中文 1280／375、英文 1280）。
- 修改 8 檔。[副本頁](../src/pages/admin/collection/%5Bid%5D/copies.astro) 更新版面、進度摘要及表單；[控制器](../src/lib/collection-copies-controller.ts) 處理彈窗、錯誤及重載；[副本讀取](../src/lib/collection-copies.ts) 新增頁面專用的整盒狀態查詢；下列 4 支既有腳本調整選擇器與操作；本文件追加回報。刪除 0 檔。
- 替換的舊行為斷言。[admin-collection-detail-browser.mjs:488](../tests/admin-collection-detail-browser.mjs#L488) 從封存副本的編輯欄位必須停用，改驗編輯表單不存在且可看紀錄。[copy-inventory-browser.mjs:183](../tests/copy-inventory-browser.mjs#L183) 從截圖前必須展開 `details`，改驗原生彈窗已開啟；[同檔第 197–202 行](../tests/copy-inventory-browser.mjs#L197) 從保留原文件，改驗整頁重載、定位到副本及成功訊息；回歸截圖存放於指定的暫存輸出目錄。[collection-create-browser.mjs:268](../tests/collection-create-browser.mjs#L268) 從新增區塊展開，改驗新增彈窗自動開啟，保留封膜必填斷言。[purchase-admin-browser.mjs:313–329](../tests/purchase-admin-browser.mjs#L313) 改為開啟品況彈窗、等待重載再檢查成功與資料庫，過期版本訊息改在彈窗內定位；品況、標籤、清點量及響應式的斷言維持原意。

**已驗證（本機）**。

- 新瀏覽器腳本退出碼 0。U01–U07、U09 通過，包含實際四個請求逐欄比對、冪等重試、焦點與未儲存保護、最新 20 筆歷史、跨頁 22 份副本、封存、兩語三寬及 44px 控制。U08 的 8 支既有腳本均退出 0。admin-collection-detail 74 項、admin-shell 9 項、copy-inventory 6 組視窗／語言加 15 張回歸截圖；collection-progress、purchase-admin、purchase-arrival、collection-create、collection-cover-fallback 均通過各自斷言。回歸截圖留在暫存目錄。
- `npm run astro -- check` 掃描 452 檔，0 錯誤、0 警告、31 提示。`git diff --check` 通過。
- 全套 Node 測試（90 個入口，排除 `tests/p3-stage1`，併發 4）最終 **811 通過、0 失敗、0 跳過、0 取消**，耗時 392.6 秒。與其他驗證併行的前次全套為 810 通過、1 失敗，`tests/public-read-budget.test.ts` 的合成資料批次寫入曾收到本機 Miniflare `ECONNRESET`。待其他驗證結束後，該檔單獨重跑 1 通過、0 失敗，接著全套重跑亦全部通過。`tsx` 原樣啟動遇到 Windows `uv_os_get_passwd ENOMEM`，Node／瀏覽器實測使用暫存的程序內帳號名稱回退，未改依賴。

**規格邊界及待驗收**。既有進度資料不供應封存收藏。封存頁保留唯讀卡與紀錄，頁首不從分頁卡片推算全量統計；在藏副本的清點件數顯示不可得，整盒狀態仍依已存判定呈現。進度讀取失敗時同樣沒有全量統計。待使用者確認截圖。未執行建置、正式 D1 操作、部署、提交或推送。


#### Q359／Q360 卡片語意修正（2026-12-03，Asia/Taipei）

- **已實作**。卡片頂部顯示在藏狀態與封裝狀態，未知封裝使用「封裝狀態未知」／「Seal status unknown」。資訊區依序列出語言、版本、取得時品況、副本檢查與清點摘要，皆有 `<dt>`。取得時品況使用 `trade_condition`，副本檢查使用 `inspection_status`，各自處理未知值。
- 修改 [副本頁卡片標記](../src/pages/admin/collection/%5Bid%5D/copies.astro) 與 [瀏覽器卡片斷言](../tests/copy-page-browser.mjs)，重產既有 [24 張截圖](COPYUI-screenshots/)，並追加本段回報。本次無新增或刪除檔案。
- **已驗證（本機）**。三支指定腳本退出碼均為 0。`copy-page` 驗證兩個頂部標籤、欄位順序與可見性、值和未知封裝的中英顯示（兩語 × 1280／768／375）；`copy-inventory` 通過六組寬度與語言及既有回歸情境；`admin-collection-detail` 74 項通過。沿用 `D1_A3_EDGE_LOCAL_TEST_MODE=1` 及暫存程序內的 Windows `tsx` 啟動回退。`npm run astro -- check` 掃描 452 檔，0 錯誤、0 警告、31 提示。
- 無本次規格偏離。待使用者檢視更新的截圖。

### 14.7 卡片語意修正（2026-12-03；Q359、Q360 已採納 A，併入 `COPYUI-20261203-01` 授權範圍）

來源：使用者 2026-12-03 指出卡片上單獨的「未知」標籤其實是取得時品況，缺少欄位名稱。Claude 核對：取得時品況只讀 `trade_condition`，程式沒有從副本標籤推定；取得時品況與目前副本狀況（`inspection_status`、`v2_copy_condition_tags`）在資料上已經分開。

| 編號 | 問題 | A（已採納） | B |
| --- | --- | --- | --- |
| Q359 | 封裝狀態未知時，頂部標籤怎麼顯示 | 顯示「封裝狀態未知」／「Seal status unknown」；已知時照舊顯示「未拆封」或「已拆封」 | 封裝移到資訊區 |
| Q360 | 檢查狀態放哪裡 | 移到資訊區，欄位名稱「副本檢查」／「Copy inspection」，放在取得時品況之後 | 留在頂部 |

**規格**
1. 頂部標籤只留在藏狀態與封裝狀態（Q359）。
2. 資訊區依序：語言、版本、取得時品況、副本檢查，之後才是清點摘要；每一項都有欄位名稱（`<dt>`），值為未知時顯示「未知」。
3. 取得時品況與副本檢查分開兩列，不互相推導或覆蓋；不依副本標籤推定取得時品況。
4. 1280 與 375 都保留完整欄位名稱，不因寬度省略。
5. 只改 `copies.astro` 的卡片標記與 CSS、`tests/copy-page-browser.mjs` 的卡片斷言，並重新產生受影響的截圖；不改控制器、API、Schema、Migration、列舉值、`admin-labels.ts` 的字典與既有資料。
6. 驗收：U01 增加「頂部只有兩個標籤；四個資訊欄位名稱與值正確；取得時品況、封裝、副本檢查為未知或空值時的顯示」；中英文、1280／375；新瀏覽器腳本與 `copy-inventory`、`admin-collection-detail` 腳本通過；`astro check` 0 錯誤。回報加在 §14.6 末尾。


### 14.8 Claude 審查結果（2026-12-03，本機）

- **範圍**：改動只在 §14.4 允許的檔案：`copies.astro`、`collection-copies-controller.ts`、`collection-copies.ts`（只加頁面用的整盒現況查詢 `readCopyBoxStatuses`）、4 支既有瀏覽器腳本、新腳本 `copy-page-browser.mjs`、截圖與本文件。API、`copy-inventory.ts`、`purchase-admin.ts`、進度、整盒、Migration 都沒動。全部 LF。
- **請求內容不變**：控制器組請求的程式沒有改，只多了品況預檢（§14.3 補充）與成功後重新載入；新腳本逐欄比對四種請求。
- **舊行為斷言更新**（§14.4 第二次補充）：`admin-collection-detail-browser.mjs:488`（封存副本由「欄位停用」改為「沒有編輯表單、可看紀錄」）、`copy-inventory-browser.mjs:183`、`197～202`（由展開 `details`、不重新載入，改為原生彈窗、重新載入），都是 Q354、Q357 直接造成的。
- **卡片語意修正**（§14.7）：頂部只剩在藏與封裝（未知時「封裝狀態未知」）；資訊區依序語言、版本、取得時品況、副本檢查，各有欄位名稱。
- **已知邊界**：封存的收藏沒有進度資料（既有 `readCollectionProgress` 排除封存），頁首統計與清點件數不顯示；整盒判定與紀錄仍可看。
- **Claude 重跑結果**：
  - Node 全套（排除 `p3-stage1`，`--test-concurrency=4`）811 項、810 通過、1 失敗：`d1-0023-review`（#49 已知不穩定），單獨重跑 6/6 通過。這次是在 §14.7 之前跑的，§14.7 只改畫面標記與瀏覽器斷言。
  - `npm run astro -- check`：0 錯誤、0 警告、31 提示；`git diff --check` 0。
  - 瀏覽器（§14.7 之後）：`copy-page` 結束碼 0、`copy-inventory` 結束碼 0、`admin-collection-detail` 74/74。其他 5 支既有腳本依 §14.6 的 Codex 結果，Claude 沒有重跑。
- **版面**：截圖在 `docs/COPYUI-screenshots/`（24 張）；使用者 2026-12-03 確認「版面可以」（AGENTS.md §5 UI）。
- **未做**：提交、推送、部署未授權。

### 14.9 推送與部署結果（2026-12-03，Claude 執行，使用者授權「授權推送部署」）

- **推送**（台北 17:15）：`git push origin main`，`2e9e65d..d27bc8e`（含 `1b7a5e0`）。不需要 Migration。
- **Workers Builds 自動部署**：新版本 `de61920c-ad2d-493d-9812-9c50d7f17ad7`，台北 17:16:59 前接手全部流量。
- **路由抽查**（不登入）：`/`、`/en/`、`/collection/`、`/en/collection/`、`/games/bgg/466375` 回 200；`/games/bgg-466375` 回 307 轉到 canonical；`/admin/`、`/admin/collection/264/copies`、`/api/admin/collection/264/copies` 回 302 轉到 Access；`/dev/ui-kit` 回 404。
- **待使用者登入驗收**：副本頁的卡片（頂部兩個標籤、四個資訊欄位、清點摘要）、四個彈窗開關與取消；有需要時實際儲存一次，確認重新載入後捲到該卡片並顯示成功訊息、進度卡同步。

### 14.10 使用者登入驗收（2026-12-03，Worker `de61920c`）

- 使用者在自己的瀏覽器登入，依 §14.9 的步驟檢查卡片、四個彈窗與紀錄後回報「已完成」。
- Claude 唯讀確認（SELECT 2 次，不讀私人說明）：狀態事件 0 筆、副本 10 份全部在藏、部署後沒有收藏事件。第一句查詢用字串比較 `updated_at`，誤把 2 份副本算成部署後更新；第二句核對它們的 `updated_at` 是台北 14:49（部署前的品況儲存），所以驗收期間沒有寫入。
- **未在正式環境驗證**：改版後實際儲存一次（重新載入、捲到卡片、進度卡同步）。本機瀏覽器測試已涵蓋。

## 15. 工作命令 `COPYUI-20261203-02` 副本卡片手機版優化（2026-12-03；Q361、Q362 已採納 A，已授權本機實作）

來源：使用者 2026-12-03 貼上的設計候選（緊湊型副本卡片）。Claude 核對現況：卡片樣式都在 `copies.astro` 頁內 `<style>`；540px 以下 `.copy-info` 改為單欄，每項「名稱一行、值一行」，按鈕為「變更狀態整列＋兩欄」，「紀錄」獨佔第三列；卡片內距來自共用 `admin-detail-panel`。執行者：Codex（本機、不連網）；Claude 審查。版面需使用者看截圖確認。

### 15.1 決策（2026-12-03 已採納 A，DECISION_LOG COPYUI-Q361～Q362）

| 編號 | 問題 | A（已採納） | B |
| --- | --- | --- | --- |
| Q361 | 手機版的語言與版本 | 保留欄位名稱，與取得時品況、副本檢查一樣以「名稱｜值」單行排列；不做無名稱的次標題（§14.7 第 4 點不變） | 合併為次標題 |
| Q362 | 手機版按鈕 | 2×2：變更狀態｜編輯資料／狀況與檢查｜紀錄；「變更狀態」維持主要按鈕配色（修改 §14.3 第 6 點的手機排列） | 維持整列＋兩欄 |

### 15.2 規格（只在 `@media (max-width: 540px)` 內生效，桌面版不變）

1. **標題列**：`#id 標籤` 在左、在藏與封裝標籤在右，空間不足自然換行。標記上把 `<h3>` 與 `.copy-labels` 包進 `.copy-heading`；桌面版維持現在的上下排列。
2. **資訊區**：語言、版本、取得時品況、副本檢查、清點摘要都改為「名稱｜值」單行兩欄（名稱欄依內容寬度、值欄佔其餘），值太長時換行，不截斷、不隱藏。清點摘要的「到組件頁」連結維持 44px 觸控高度，可換到下一行。
3. **間距**：卡片內距 12～16px（只覆寫 `.copy-card`，不改共用 `admin-detail-panel`）；資訊行距 4～8px。
4. **按鈕**：2×2 等寬（Q362）；封存時只有「紀錄」，單獨一格不拉伸成奇怪的寬度即可。44px。
5. **不得改變**：桌面版版面、控制器、API、Schema、Migration、狀態轉移、取得時品況定義、副本檢查、清點判定、既有資料、權限、`admin-labels.ts`。

### 15.3 允許修改

- `src/pages/admin/collection/[id]/copies.astro`：卡片標題標記與頁內 CSS。
- `tests/copy-page-browser.mjs`：加寬度與測試資料、卡片高度量測。
- `docs/COPYUI-screenshots/`（新增 `mobile-before-*`、`mobile-after-*`）、本文件 §15.5。

### 15.4 驗收

| 編號 | 情境 |
| --- | --- |
| M01 | 320、375、390、430px：無水平捲動；所有欄位名稱與值都可見；44px 按鈕；2×2 排列 |
| M02 | 測試資料：單副本、多副本、長副本標籤（約 60 字）、長語言與版本文字、未知取得時品況、三種副本檢查、清點完成／未完成／尚未判定／免清點、不在藏的副本（沒有清點摘要）、封存 |
| M03 | 改版前後高度：**先在未修改的程式上**量每種情境在四個寬度的卡片高度並截圖（`mobile-before-*`），改完後用相同資料再量（`mobile-after-*`），在 §15.5 列表比較 |
| M04 | 1280 桌面版截圖與改版前像素相同或只差在無關區域；`admin-collection-detail`、`copy-inventory` 腳本通過 |
| M05 | 中英文 |

基準：`astro check` 0 錯誤；新腳本與上述既有腳本結束碼 0。限制比照 §9.5：不連網、不碰正式 D1、不提交、不推送、不部署；不用 worktree、`reset`、`checkout --`、`clean`、`stash`；不讀 `.env`、`.dev.vars`、`backups/`、`*.sql` 備份；不跑 `npm run build`；LF 換行。

### 15.5 Codex 執行回報

**2026-12-03（Asia/Taipei）｜COPYUI-20261203-02｜已實作、已本機驗證**

- 修改 3 檔。[副本頁](../src/pages/admin/collection/%5Bid%5D/copies.astro) 加入卡片標題容器及手機樣式，內距 14px、資訊列間距 6px、操作為 2×2；[瀏覽器腳本](../tests/copy-page-browser.mjs) 加入 M01～M05 測試資料、截圖與尺寸驗證；本文件追加 §15.5。新增 [80 張前後截圖](COPYUI-screenshots/)，各包含 32 張手機及 8 張桌面截圖。刪除 0 檔。
- 改版前先確認 `copies.astro` 與 Git 版本無差異（SHA-256 `24bcf1c2f03c32ec8af7df2f9071608c62889b45607b4bf0b32776d130318baf`），以 `before` 模式量測後才修改卡片。前後各取 70 筆卡片高度，使用相同的拋棄式 SQLite 資料與同一版 Edge。
- M01、M02、M05 通過。中英文 320／375／390／430px 頁面沒有水平溢出，欄名及完整值可見，按鈕與組件連結觸控高度至少 44px。測試涵蓋兩語的三種檢查狀態、未知取得時品況、約 60 字的副本標籤和長語言／版本欄位，並檢查清點及封存情境。
- M04 通過。中英文共 8 組 1280px 前後配對，卡片高度與桌面內容區像素一致。擷取時固定測試預覽共用 CSS 的宣告順序；僅允許固定側欄的重繪差異。
- `copy-page-browser.mjs`、`copy-inventory-browser.mjs`、`admin-collection-detail-browser.mjs` 結束碼均為 0，後者 74/74。沿用 `D1_A3_EDGE_LOCAL_TEST_MODE=1` 與暫存程序內的 Windows `tsx` 啟動回退。`npm run astro -- check` 掃描 452 檔，0 錯誤、0 警告、31 提示。
- 標題容器內的 `h3` 為最後一個節點，使既有儲存控制器能將成功訊息附在同一張卡片的末尾。四種寫入的請求、重載及副本定位皆由既有流程驗證。待使用者確認手機版截圖。

#### M03 高度比較（px，改版前 → 改版後）

手機 56 筆配對中，56 筆變矮，平均縮短 239.8px；高度變化範圍為改版後比改版前少 34.9～293.8px。

| 語言 | 情境 | 320px | 375px | 390px | 430px |
| --- | --- | ---: | ---: | ---: | ---: |
| 中文 | #3 單副本 | 656.9 → 364.0 | 656.9 → 364.0 | 656.9 → 364.0 | 656.9 → 364.0 |
| 中文 | #41 整盒完成 | 656.9 → 364.0 | 656.9 → 364.0 | 656.9 → 364.0 | 632.9 → 364.0 |
| 中文 | #42 長標籤及長語言／版本、整盒未完成 | 800.9 → 622.0 | 776.9 → 526.0 | 776.9 → 526.0 | 728.9 → 502.0 |
| 中文 | #43 整盒尚未判定 | 656.9 → 364.0 | 656.9 → 364.0 | 656.9 → 364.0 | 656.9 → 364.0 |
| 中文 | #44 借出 | 545.8 → 318.0 | 545.8 → 290.0 | 545.8 → 290.0 | 545.8 → 290.0 |
| 中文 | #61 免清點 | 612.9 → 320.0 | 612.9 → 320.0 | 612.9 → 320.0 | 612.9 → 320.0 |
| 中文 | #51 封存 | 552.9 → 330.0 | 552.9 → 312.0 | 552.9 → 312.0 | 552.9 → 312.0 |
| 英文 | #3 單副本 | 726.9 → 532.0 | 678.9 → 462.0 | 678.9 → 434.0 | 678.9 → 410.0 |
| 英文 | #41 整盒完成 | 726.9 → 532.0 | 678.9 → 462.0 | 678.9 → 410.0 | 678.9 → 410.0 |
| 英文 | #42 長標籤及長語言／版本、整盒未完成 | 870.9 → 820.0 | 798.9 → 654.0 | 798.9 → 764.0 | 774.9 → 620.0 |
| 英文 | #43 整盒尚未判定 | 726.9 → 532.0 | 678.9 → 462.0 | 678.9 → 434.0 | 678.9 → 410.0 |
| 英文 | #44 借出 | 633.8 → 340.0 | 567.8 → 340.0 | 567.8 → 340.0 | 567.8 → 330.0 |
| 英文 | #61 免清點 | 658.9 → 394.0 | 634.9 → 370.0 | 634.9 → 342.0 | 634.9 → 342.0 |
| 英文 | #51 封存 | 576.9 → 482.0 | 576.9 → 412.0 | 576.9 → 402.0 | 552.9 → 360.0 |

### 15.6 Claude 審查結果（2026-12-03，本機）

- **範圍**：Codex 只改 `copies.astro`（標題容器與 540px 以下 CSS）、`tests/copy-page-browser.mjs`、截圖與本文件。全部 LF。改版前量測前已確認 `copies.astro` 與 Git 版本相同（§15.5）。
- **Claude 修正（無障礙）**：Codex 為了讓既有控制器把成功訊息附到卡片上，把 `<h3>` 放在標籤後面，再用 `column-reverse`／`order: -1` 倒回畫面順序。這會讓螢幕閱讀器先念標籤、標題導覽順序與畫面不一致。Claude 改回標題在前，移除反轉；`collection-copies-controller.ts` 放成功訊息的那一行改成放在 `.copy-heading` 之後（成功訊息回到卡片標題下方，與改版前相同）。這一行超出 §15.3 的允許檔案，屬審查修正，請求與流程不變。
- **Claude 重跑結果**（修正之後）：`copy-page-browser.mjs` 結束碼 0（after 量測 70 筆、40 張截圖重新產生）、`copy-inventory-browser.mjs` 結束碼 0、`admin-collection-detail-browser.mjs` 74/74；`npm run astro -- check` 0 錯誤、0 警告；`git diff --check` 0。
- **高度**：§15.5 的 56 筆手機配對全部變矮，平均少 239.8px。抽看中文 375px 多副本前後截圖：標題與標籤同列、五個欄位單行、按鈕 2×2，長標籤與長文字換行沒有截斷。
- **版面**：截圖在 `docs/COPYUI-screenshots/mobile-before-*`、`mobile-after-*`；使用者 2026-12-03 確認「版面可以」。
- **未做**：提交、推送、部署未授權。

### 15.7 推送與部署結果（2026-12-03，Claude 執行，使用者授權「授權推送部署」）

- **推送**（台北 17:45）：`git push origin main`，`d27bc8e..28be54d`。不需要 Migration。
- **Workers Builds 自動部署**：新版本 `a254629c-2590-4bb6-bdde-115c9ae8cfd0`，台北 17:46:52 前接手全部流量。
- **路由抽查**（不登入）：`/`、`/en/`、`/collection/`、`/games/bgg/466375` 回 200；`/admin/`、`/admin/collection/264/copies`、`/api/admin/collection/264/copies` 回 302 轉到 Access；`/dev/ui-kit` 回 404。
- **待使用者驗收**：用手機（或瀏覽器縮到手機寬度）登入副本頁，看標題與標籤同列、五個欄位單行、按鈕 2×2。

### 15.8 使用者手機驗收（2026-12-03，Worker `a254629c`）

- 使用者依 §15.7 的步驟以手機寬度登入副本頁，檢查標題與標籤同列、五個欄位單行並保留欄位名稱、按鈕 2×2、沒有水平捲動，回報「已完成」。
- 這次只看畫面、沒有送出，Claude 沒有另外查詢正式 D1。

## 16. 工作命令 `COPYUI-20261203-03` 手機版卡片視覺調整（2026-12-03；Q363、Q364 已採納，已授權本機實作）

來源：使用者 2026-12-03 提供的手機版設計圖，比對上線版本（Worker `a254629c`）後逐項決定。執行者：Codex（本機、不連網）；Claude 審查。版面需使用者看截圖確認。**只在 `@media (max-width: 540px)` 內生效，桌面版不變。**

### 16.1 決策（2026-12-03 使用者決定，DECISION_LOG COPYUI-Q363～Q364）

| 編號 | 問題 | 決定 | 影響 |
| --- | --- | --- | --- |
| Q363 | 手機版的語言與版本 | 合併成標題下方沒有欄位名稱的次標題，例如「簡體中文版 · 2024」；只有一項有值時只顯示那一項；兩項都空白時不顯示次標題 | **修改** Q361 A 與 §14.7 第 4 點（手機版保留完整欄位名稱）：手機版的語言與版本不再顯示欄位名稱；取得時品況、副本檢查、清點摘要仍保留欄位名稱。桌面版不變 |
| — | 清點摘要的「到組件頁」連結 | 保留（Q355 A 不變） | — |
| Q364 | 手機版視覺 | 做 a、b、c、d、g；不做 e（按鈕圖示）、f（黑色新增按鈕）、h（標題字級） | 見 §16.2 |

### 16.2 規格（540px 以下）

1. **次標題**（Q363）：卡片標題列下方一行，`語言 · 版本`，一般字重、次要文字色；空白項目省略，兩項都空白就不輸出這一行。螢幕閱讀器仍要知道是什麼：次標題加 `aria-label`（例如「語言 簡體中文版，版本 2024」），或用視覺隱藏的欄位名稱。
2. **a 名稱與值**：取得時品況、副本檢查、清點摘要三行，名稱在左（一般字重、次要文字色）、值靠右對齊；值太長時換行並維持靠右，不截斷。清點摘要的「到組件頁」連結保留 44px 觸控高度，可換到下一行靠右。
3. **b 分隔線**：標題區（標題、標籤、次標題）、資訊區、按鈕區之間各一條細分隔線，用既有的邊框色。
4. **c 在藏狀態標籤配色**：沿用後台主題既有的語意色（`admin-theme.css` 的 `--success`／`--success-soft` 等）：在藏 → success；借出 → info 或 warning（擇一，在回報說明）；售出、送出、遺失 → neutral；未知 → neutral。封裝標籤維持中性外框。顏色只是輔助，文字照舊，不能只靠顏色表達狀態。
5. **d 副本檢查的值配色**：已檢查確認 → success；待複查 → warning；未檢查 → wood（褐色）。同樣只用既有語意色，文字照舊。
6. **g 說明文字**：手機版隱藏頁首下方「每份實際收藏可分別記錄語言與版本。」這一行；桌面版保留。
7. **對比**：所有文字與背景的對比至少 4.5:1（標籤文字也一樣），在回報列出實測值。
8. **不得改變**：桌面版、控制器、API、Schema、Migration、規則、`admin-labels.ts`、`admin-theme.css`（只引用既有變數，不新增或修改）、標題在前的原始碼順序（§15.6）。

### 16.3 允許修改

- `src/pages/admin/collection/[id]/copies.astro`：卡片標記（次標題）與頁內 CSS。
- `tests/copy-page-browser.mjs`：更新手機版斷言（語言與版本改驗次標題與 `aria-label`；新增對比、靠右對齊、分隔線、配色的檢查）。這是 Q363 直接造成的斷言更新。
- `docs/COPYUI-screenshots/`（新增 `mobile-v3-*`，不覆蓋既有截圖）、本文件 §16.5。

### 16.4 驗收

| 編號 | 情境 |
| --- | --- |
| V01 | 320／375／390／430px 中英文：次標題正確（兩項、只有語言、只有版本、都空白）；三行名稱｜值靠右；分隔線；無水平捲動；44px |
| V02 | 在藏狀態五種值與副本檢查三種值的配色與文字；對比至少 4.5:1 |
| V03 | 長標籤、長語言與版本：次標題換行不截斷 |
| V04 | 1280 桌面版與改版前一致（沿用 §15 的比對方式） |
| V05 | `copy-page`、`copy-inventory`、`admin-collection-detail` 瀏覽器腳本結束碼 0；`astro check` 0 錯誤 |

截圖：單副本、多副本（含長文字）、借出、封存，各取中文 375 與 320、英文 375。限制比照 §9.5（不連網、不碰正式 D1、不提交、不推送、不部署、LF、不用 worktree／reset／checkout --／clean／stash、不讀機密檔案、不跑 build）。

### 16.5 Codex 執行回報

**2026-12-03（Asia/Taipei）｜COPYUI-20261203-03｜已實作**

- 修改 3 檔。[副本頁](../src/pages/admin/collection/%5Bid%5D/copies.astro) 加入手機次標題、靠右的欄位值、兩條細分隔線和狀態配色；[瀏覽器腳本](../tests/copy-page-browser.mjs) 加入 V01～V04 斷言與對比取樣；本文件補上 §16.5。新增 [12 張 `mobile-v3-*` 截圖](COPYUI-screenshots/)，中文版 320／375px 和英文版 375px，各有單副本、多副本（含長文字）、借出與封存。刪除 0 檔。
- Q363 次標題以視覺隱藏的欄位名稱保留輔助閱讀語意。有值才輸出該項，兩項都空白時省略整列。借出採用 `info` 色組，表示副本仍由收藏持有、目前借出。狀態文字維持原義。
- **已本機驗證**。V01～V04 通過。中英文 320／375／390／430px 檢查次標題的四種有值組合、長值換行、置右、分隔線、語意配色、44px 觸控高度及無水平溢出。1280px 共 8 組沿用 §15.6 之後的 `mobile-after-*` 比對，桌面內容區像素一致。
- **V05 部分通過**。`copy-page-browser.mjs` 與 `admin-collection-detail-browser.mjs` 結束碼 0，後者 74/74。 `npm run astro -- check` 掃描 452 檔，0 錯誤、0 警告、31 提示。瀏覽器沿用 `D1_A3_EDGE_LOCAL_TEST_MODE=1` 與暫存程序內的 Windows `tsx` 啟動回退。
- **未通過**。`copy-inventory-browser.mjs` 首次因 Edge 暫存設定檔鎖定退出 1。兩次重跑皆在第 200 行重載斷言退出 1，分別到達 768px 與英文 375px。該腳本的等待條件可讀到上一次儲存留下的成功提示，因此下一個立即執行的斷言可能早於整頁重載。新腳本在同一等待條件同時確認文件重載、卡片定位和成功提示，四種儲存均通過。既有腳本與控制器超出本工作單範圍。

#### 手機卡片文字實測對比

由 Edge 計算樣式讀取文字及其不透明背景，以 WCAG 相對亮度計算。以下為兩語、四種寬度的最小比值。

| 文字 | 最低對比 |
| --- | ---: |
| 在藏標籤 | 5.40:1 |
| 借出標籤 | 6.67:1 |
| 已出售／已送出／遺失／未知標籤 | 4.82:1 |
| 封裝標籤 | 10.37:1 |
| 已檢查確認 | 5.99:1 |
| 待複查 | 5.77:1 |
| 未檢查 | 5.41:1 |
| 次標題、欄位名稱 | 5.93:1 |
| 標題、一般欄位值 | 10.37:1 |
| 到組件頁 | 10.55:1 |
| 主要按鈕 | 8.01:1 |
| 次要按鈕 | 15.39:1 |

待使用者檢視手機截圖。

### 16.6 Claude 審查結果（2026-12-03 22:55 Asia/Taipei）

- 範圍：`copies.astro` 只在 540px 以下改動。次標題取代語言與版本兩列，欄位名稱以視覺隱藏文字保留給讀屏；寬版仍顯示原本兩列。清點摘要保留「到組件頁」（Q355 A）。實作 a、b、c、d、g 項；借出標籤改用 `info` 色。標題仍在標籤之前（§15.6 的無障礙順序不變）。
- Codex 回報 `tests/copy-inventory-browser.mjs` 在重新載入斷言失敗。Claude 重現：同一腳本一次通過、一次在 en 768px 失敗。原因是 `submit()` 的等待條件可能在重新載入前就被舊頁面上一次儲存的成功訊息滿足，屬測試競態，與 §16 改動無關。修正：等待條件加上 `window.inventoryPageMarker === undefined`，確認已是新載入的頁面。斷言意義不變。此檔不在 §16.3 允許清單內，屬 Claude 的測試修正，記錄於此。
- 重跑：`copy-inventory-browser` 連續 3 次 exit 0；`copy-page-browser` exit 0；`admin-collection-detail` 74/74；`astro check` 0 errors、0 warnings；`git diff --check` 乾淨。對比度最低 4.82:1（§16.5 表）。
- 截圖：`docs/COPYUI-screenshots/mobile-v3-*`（12 張）。觀察：超長清點摘要在 375px 會在字中換行（例：「未完／成」），屬既有資料長度造成，未列入本次範圍。
- 狀態：已實作、已驗證（本機）。2026-12-03 使用者確認版面可以並授權本機提交；推送、部署未授權。

### 16.7 推送與部署結果（2026-12-03，Claude 執行，使用者授權「授權推送部署」）

- **推送**（台北 23:43）：`git push origin main`，`28be54d..474ac61`。不需要 Migration。
- **Workers Builds 自動部署**：新版本 `32f5df2c-e7ac-4b13-916e-6ef481dfe211`，台北 23:44:28 接手全部流量。
- **路由抽查**（不登入）：`/`、`/en/`、`/collection/`、`/games/bgg/466375` 回 200；`/admin/`、`/admin/collection/264/copies`、`/api/admin/collection/264/copies` 回 302 轉到 Access；`/dev/ui-kit` 回 404。
- **待使用者驗收**：用手機登入副本頁，看次標題「語言 · 版本」、欄位值靠右、分隔線與狀態顏色。

### 16.8 使用者手機驗收（2026-12-04 02:32 Asia/Taipei，Worker `32f5df2c`）

- 使用者登入正式副本頁，依 §16.7 檢查次標題、欄位值靠右、分隔線、狀態顏色、「到組件頁」連結與寬版不變，回報「已完成」，未提出修改。
- 驗收項目不需儲存，未要求寫入正式資料。COPYUI-20261203-03 結案。

### 16.9 後續修正：手機版清點摘要斷行（2026-12-04 03:02 Asia/Taipei，使用者要求「修正清點摘要斷行」，Claude 本機實作）

- 問題：375px 以下，較長的清點摘要會在中文詞中間斷行（例：「未完／成」、「尚未／判定」）。
- 修正：只在 540px 以下為清點摘要的 `dd` 加 `word-break: keep-all; overflow-wrap: anywhere`。中文只在分隔符兩側的空白處換行；單一詞比整行還寬時仍可換行，不會撐出畫面。標記不變。
- 曾試過以 `span` 把片語包成整段：手機效果相同，但電腦版文字在次像素上有肉眼看不出的差異（最多約 300 個像素），會違反 §16 要求的「電腦版像素不變」測試，因此改用純 CSS。
- 驗證：`copy-page-browser` exit 0（12 張手機截圖、8 張電腦版比對全數相同）；`astro check` 0 errors、0 warnings；`git diff --check` 乾淨。英文版截圖沒有變化。
- 截圖：`docs/COPYUI-screenshots/mobile-v4-*`（只有變動的 4 張中文截圖；`mobile-v3-*` 保留為 §16 證據）。
- 狀態：已實作、已驗證（本機）；使用者看過截圖確認版面可以，授權本機提交（2026-12-04）；推送、部署未授權。

### 16.10 推送與部署結果（2026-12-04，Claude 執行，使用者授權「推送並部署」）

- **推送**（台北 08:55）：`git push origin main`，`474ac61..58dfbe8`。不需要 Migration。
- **Workers Builds 自動部署**：新版本 `cbf65bb9-6677-4ed2-ad07-3bd1a04497f8`，台北 08:56:52 接手全部流量。
- **路由抽查**（不登入）：`/`、`/en/`、`/collection/`、`/games/bgg/466375` 回 200；`/admin/`、`/admin/collection/264/copies`、`/api/admin/collection/264/copies` 回 302 轉到 Access；`/dev/ui-kit` 回 404。
- **待使用者驗收**：用手機登入副本頁，看清點摘要是否只在「・」前後換行（例如「尚未判定」不再斷開）。

### 16.11 使用者手機驗收（2026-12-04 09:02 Asia/Taipei，Worker `cbf65bb9`）

- 使用者登入正式副本頁，依 §16.10 檢查清點摘要換行，回報「手機驗收完成」，未提出修改。
- 驗收項目不需儲存，未要求寫入正式資料。COPYUI-20261204-01（§16.9）結案。
