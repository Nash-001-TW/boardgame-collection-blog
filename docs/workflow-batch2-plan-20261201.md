# 操作流程改善｜第二批規劃：登錄新購入與到貨（2026-12-01，決策已採納）

狀態：Q280～Q292 **已採納**（全採 A，Q292 依使用者補充）；WF2-A 已部署（§10），WF2-B 已授權本機實作（§12）。只做靜態閱讀與官方文件查詢，未執行測試、未讀正式資料。第一批（WF1-A、WF1-B）已部署並唯讀驗收。本文件重新整理 [#31 套組精靈](bundle-wizard-plan-20261126.md) 的 Q97～Q103（皆為候選，未採納）。**預期不需要 Migration**（Q290 選 B 除外）。

## 1. 目標

- **買了一款**：一頁完成「遊戲、收藏、副本、採購」，按一次儲存。
- **買了套組**：同一頁加多個品項，連同與主遊戲的關係與費用分攤，按一次儲存。
- **預購到貨**：在原收藏按「到貨」，一次完成建立副本、改狀態、更新採購狀態。

## 2. 現況核對

| 項目 | 現況 | 影響 |
| --- | --- | --- |
| 收藏與副本 | `CollectionV2Writer.create`：一筆收藏（可含副本、封膜、品況）一個 batch，以 `v2_collection_management.request_key` 冪等 | 可抽出陳述式重用 |
| 新增副本 | `writeCollectionCopy`：有 revision 守衛與命令表 | 同上 |
| 採購 | `writePurchase`：最多 30 行；明細必須指向**已存在**的收藏編號；重複採購提醒；`v2_purchase_admin_commands` 冪等 | 新收藏的編號要在同一 batch 內以子查詢取得 |
| 關係 | `writeRelation`：一次一筆，先讀兩端類型再寫，循環由觸發器擋 | 兩端為新收藏時，讀取驗證要改成 batch 內的條件 |
| 外部同步 | BGG 一次最多 3 個 ID、每筆間隔 2 秒、有鎖；NotBGG 可直接建立 | 必須在儲存前完成，不能放進 batch |
| 金額 | 畫面寫「最小貨幣單位（例如 TWD 分）」，但使用者一直以「元」輸入（1,500 元填 1500）；程式無換算 | 文字與實際不符，見 Q287、Q292 |
| 到貨 | 沒有入口。預購收藏要手動：新增副本 → 改收藏狀態 → 改採購狀態，三頁三次 | Q289、Q290 |
| `v2_acquisitions`（副本對應採購明細） | 資料表存在，目前沒有程式寫入；一旦寫入，該採購會變唯讀（`readPurchase` 的 `locked`） | Q290 |
| D1 批次上限 | 官方文件：免費方案每次執行 50 個查詢；`db.batch()` 整批算一個，批內每句仍受 100 KB、100 參數等單句限制 | 10 項約 150 句可以一批送出；**儲存前的讀取也必須合併成批次**，不能逐項讀 |

## 3. 固定規則（不需決策）

1. 一次儲存＝一個 batch，任何一句失敗全部不寫；同一冪等鍵重送回原結果，同鍵不同內容為衝突。
2. 既有頁面與三個寫入服務的行為、錯誤碼、守衛、重複採購提醒不變；共用的 SQL 抽成陳述式函式，不寫第二份邏輯。
3. 成本只看採購與分攤（已採納 Q112）；預購不建副本（已採納前提）；封膜與品況必選（Q264）。
4. 正式範圍限定；測試範圍不提供此頁。
5. 同步、建立 NotBGG 是儲存前的獨立動作，完成後即使取消儲存也會留下遊戲資料（不留下收藏）。畫面須說明。
6. 新頁版面先做比較頁給使用者確認（AGENTS.md 第 5 節）。

## 4. 決策（已採納）

| 編號 | 問題 | A（建議） | B | 理由與代價 |
| --- | --- | --- | --- | --- |
| Q280 | #31 是否恢復（Q108 目前採納為「暫停，等 #32 S1 決策」） | 恢復，不等 #32；本批不含「歸屬套組」，#32 完成後再加 | 維持暫停，本批只做單款與到貨 | #32 需要 Migration 且未排期；套組輸入是實際痛點。屬修訂已採納的 Q108 |
| Q281 | 頁面形式 | 新頁「登錄新購入」（側欄採購群組），單頁由上到下：訂單 → 品項 → 金額 → 確認 | 分步驟多頁精靈 | 單頁可隨時看到總額與缺漏；手機以折疊處理 |
| Q282 | 單款與套組 | 同一頁：預設一項，「加一項」即為套組 | 兩個頁面 | 少一套程式；分階段開放見 §6 |
| Q283 | 每一項可以做什麼 | 三選一：①新收藏（可建副本）②既有收藏新增一份副本③只把既有收藏列入採購 | 只支援新收藏（#31 Q102 只允許主遊戲選既有） | 「主遊戲已有、只買擴充」與「再買一份」都常見 |
| Q284 | 已付款但未到貨／預購 | 訂單上選「已到手／未到貨」。未到貨：收藏為預購、不建副本；②不可用，改為③ | 每項各自選 | 一張訂單多半一起到；分批到貨在到貨頁處理 |
| Q285 | 與主遊戲的關係（#31 Q98、Q99） | 指定一項為主遊戲，其他項依類型帶出 `expansion_of`／`accessory_for`，可改或不建；不建外盒收藏 | 不自動建關係 | 系列花費依關係計算；類型未知時預設不建，不猜 |
| Q286 | 分攤（#31 Q100） | 填總實付；各項可填分攤。沒填的：剩餘全歸主遊戲；無主遊戲則須全部填完。合計必須等於實付 | 沿用採購頁的單價、數量、折扣完整欄位 | 多數情況只知道總價；運費、稅等細項可存後到採購頁補。與採購頁「可保留未分攤」不同，此頁要求分完 |
| Q287 | 金額輸入單位 | 沿用使用者慣例：台幣以「元」輸入整數（1,500 元填 `1500`），存入同一數字；不換算、不乘除 100。新頁與採購頁欄位標示改為「金額（台幣以元，整數）」 | 改用真正的最小單位並換算既有資料 | 使用者 2026-12-01 確認 1,500 元填 1500。程式沒有任何處把金額除以或乘以 100，既有資料照原樣顯示即正確；錯的是畫面文字「最小貨幣單位（例如 TWD 分）」。B 要改正式資料，風險大 |
| Q288 | 一次幾項（#31 Q103） | 最多 10 項（採購 30 行上限不變） | 30 項 | 30 項同步需 10 批以上；大型套組可分兩次，或在採購頁補行 |
| Q289 | 到貨入口 | 預購收藏的進度卡「等待到貨」改為可按「到貨」；採購頁該訂單也提供，可勾選這次到的項目 | 只在收藏頁 | 分批到貨需要從訂單看 |
| Q290 | 到貨寫入什麼 | 每項：建立一份副本（封膜、品況必選）＋收藏改「已收藏」；訂單全到改「完成」，部分到改「部分收貨」；**不寫 `v2_acquisitions`** | 另寫 `v2_acquisitions` 對應副本與明細 | B 會讓採購變唯讀，且要改守衛。A 的代價：哪幾項已到，是由「該收藏已有副本」推算，不是明細上的紀錄；同收藏買多份時只能看份數 |
| Q291 | 同一收藏已有採購 | 沿用既有提醒，列出既有採購，須勾選確認才可存 | 直接阻擋 | 與採購頁一致 |
| Q292 | 外幣購買 | 一律以**台幣實付金額**記錄，不論原幣是人民幣、美金或歐元；新頁幣別固定 TWD。原幣金額與匯率可寫在私人備註，不參與計算 | 另存原幣 | 使用者 2026-12-01：「不管是人民幣或是美金歐元購買，我希望記錄的還是以台幣為主」。成本因此可以直接加總；採購頁仍可選其他幣別，既有訂單不變 |

## 5. 儲存流程（Q280～Q288 採 A）

1. 瀏覽器送出一個請求：訂單、品項（最多 10）、主項索引、金額；帶冪等鍵。
2. 伺服器一次批次讀取全部驗證資料（遊戲、類型、既有收藏與 revision、重複採購），讀取往返固定，不隨項數增加。
3. 一個 batch 依序：新收藏（沿用 `create` 的陳述式）→ 副本 → 關係（兩端以本批 token 或既有編號解析，條件不符即失敗）→ 訂單、明細、分攤（收藏編號以子查詢取得）→ 完成守衛（筆數相符，否則整批失敗）。
4. 冪等沿用 `v2_purchase_admin_commands`（命名空間另立），結果為訂單編號；各收藏的 `request_key` 由主鍵加序號衍生。
5. 回覆訂單與收藏清單，畫面列出每項的下一步連結（第一批的進度卡）。

高敏感與風險：副本新增會觸發 D1 世代觸發器（0023）；10 項各一份要量測寫入列數。封存、換遊戲、同步更新與儲存同時發生時，以 batch 內條件拒絕。

## 6. 分階段

| 命令 | 內容 | Migration |
| --- | --- | --- |
| WF2-A | 登錄新購入：單項（Q281、Q283、Q284、Q286、Q287、Q291），抽出共用陳述式 | 不需要 |
| WF2-B | 到貨（Q289、Q290） | 不需要（選 A） |
| WF2-C | 多項套組與關係（Q282、Q285、Q288） | 不需要 |

每一階段：版面確認 → Codex 實作 → Claude 審查 → 截圖 → 本機提交 → 部署授權 → 登入驗收。先 A 再 B 再 C：A 先驗證單一 batch 可行；B 補齊預購；C 再擴大到多項。

## 7. 非目標

卡套與共用配件的批次採購（#33）、歸屬套組（#32）、從 BGG 自動找套組內容、匯入歷史價格、換匯、編輯既有訂單（仍在採購頁）、離藏與借出（第三批）、UI-01～UI-08、PERF-01。

## 8. 驗收重點

- 每一句失敗注入都不留任何收藏、副本、關係、採購；重送不重複；同鍵不同內容衝突。
- 三種品項動作、預購、既有收藏、重複採購、封存競態、換遊戲競態。
- 分攤合計恆等於實付；零元、上限、金額原樣存取（不換算）。
- 抽共用陳述式前後，既有新增收藏、副本、採購、關係測試逐項相同；部署前的冪等重播仍回原結果。
- 到貨：全到、部分到、重送、已有副本、已取消訂單。
- 讀取往返數與列數、10 項寫入列數；中英、1280／768／375、鍵盤、44px。

## 9. 參考

[Cloudflare D1 Limits](https://developers.cloudflare.com/d1/platform/limits/)（2026-12-01 查詢：免費方案每次執行 50 查詢；`db.batch()` 整批算一個查詢、單句限制適用於批內每一句）。此為搜尋摘要，實作前以官方頁面與本機 Miniflare 再核對。

## 10. 工作命令 `WF2A-20261201-01`（2026-12-01 已授權本機實作；版面採 A）

範圍：「登錄新購入」單項。執行者：Codex（本機、不連網）；Claude 審查並以原 `tsx` 重跑。不需要 Migration。版面比較頁：[UI/WF2A-layout-options.html](UI/WF2A-layout-options.html)（採 A 單欄＋底部總覽列）。

### 10.1 介面契約與呼叫端

| 契約 | 變更 | 呼叫端 |
| --- | --- | --- |
| `POST /api/admin/purchases/entry`（新增） | 一次寫入收藏、副本、採購；回 `{orderId, collectionId, copyId, replayed}` | 新頁 |
| `CollectionV2Writer.create`、`writeCollectionCopy`、`writePurchase` | 對外簽章、錯誤碼、請求摘要、陳述式順序不變；內部陳述式抽成可共用函式 | 既有三支 API（行為逐項相同） |
| `/admin/purchases/entry`（新頁）、側欄採購群組新增「登錄新購入」 | 新增 | `admin-shell-controller.ts`、導覽測試 |
| 採購頁、收藏採購分頁的金額文字 | 「最小貨幣單位（例如 TWD 分）」改為「整數金額；台幣以元」 | 顯示文字與其測試 |

### 10.2 規格

1. **品項動作**：`new`（新收藏，已到手時可建副本）、`copy`（既有收藏新增一份，僅已到手）、`only`（只列入採購）。既有收藏限正式範圍、未封存，並帶 revision（`copy`）。
2. **到貨**：已到手：`new` 狀態為已收藏；未到貨：`new` 狀態為預購、不建副本，`copy` 不可選。伺服器同樣拒絕不合的組合，不只靠畫面。
3. **副本**：要建時封膜與品況必填（可選未知），沿用 WF1-A 驗證與觸發器。
4. **採購**：幣別固定 `TWD`；實付金額為整數元，原樣存入，**不得乘除 100**；單一明細數量 1、單價＝實付、無運費稅費折扣；分攤方式 `direct`，分攤＝實付。採購狀態可選，預設「已付款」。日期、商店、訂單編號、備註選填。0 元允許，空白不可。
5. **重複採購**：`copy`、`only` 沿用既有提醒與 `confirmDuplicate`，在同一 batch 內檢查；`new` 不會有重複採購，但沿用「已有收藏」確認（WF1-A A3）。
6. **原子與冪等**：儲存前讀取往返固定（不得超過 4 次，含冪等查詢）；全部寫入一個 `db.batch()`；收藏編號以本批 token 子查詢供明細與分攤使用；任一守衛不成立則整批不寫。冪等使用 `v2_purchase_admin_commands`，命名空間 `purchase-entry`，同鍵不同內容為 `IDEMPOTENCY_CONFLICT`，回覆遺失後同鍵重送回原結果（含收藏與副本編號）。收藏的 `request_key` 由同鍵衍生，不得與既有 `create` 的鍵空間相撞。
7. **錯誤**：封存、範圍不符、revision 過期、遊戲不存在、重複未確認、金額無效分別有既有或明確的錯誤碼；結果不明時頁面保留輸入並以原鍵重試，不自動重送。
8. **遊戲選擇**：抽用新增收藏頁的搜尋、單筆 BGG 同步、NotBGG 建立與既有收藏查詢（同一份前端模組，新增收藏頁行為不變）。同步與 NotBGG 為儲存前的獨立動作，畫面說明取消後遊戲資料仍保留。
9. **儲存後**：顯示結果與連結（收藏頁、採購、再登錄一筆）；不自動跳頁。
10. 授權、同源、限流、請求大小沿用 `handlePurchaseAdminRequest` 的檢查。
11. 離頁保護、鍵盤、`role=status`、44px、中英、375／768／1280；文字由 SSR 輸出。

### 10.3 允許修改

| 檔案 | 範圍 |
| --- | --- |
| 新增 `src/lib/purchase-entry.ts`、`src/lib/purchase-entry-controller.ts`、`src/pages/admin/purchases/entry.astro`、`src/pages/api/admin/purchases/entry.ts` | 第 1～11 點 |
| `src/lib/purchase-admin.ts`、`src/lib/purchase-admin-api.ts`、`src/lib/collection-v2-management.ts`、`src/lib/collection-copies.ts` | 只抽陳述式與共用請求檢查；對外行為不變 |
| `src/lib/collection-admin-controller.ts`、新增 `src/lib/game-picker-controller.ts`、`src/components/CollectionAdmin.astro`、新增 `src/components/admin/GamePicker.astro` | 第 8 點抽用，新增收藏頁畫面與行為不變 |
| `src/lib/admin-shell-controller.ts` | 側欄一項 |
| `src/pages/admin/purchases/index.astro`、`src/components/admin/PurchaseLine.astro`、`src/components/admin/CollectionPurchasesPanel.astro`、`src/components/admin/CollectionProgress.astro` | 金額文字；採購頁加入口；進度卡「登錄採購」改連新頁並帶收藏（`only`） |
| `src/styles/admin-theme.css` | 必要時 |
| 新增 `tests/purchase-entry-create.test.ts`、`tests/purchase-entry-browser.mjs`、`docs/WF2A-screenshots/`、本文件 §10.6 | 測試、截圖、回報 |
| 既有測試 | 只准因本命令改變的斷言與資料準備，逐條列出 |

不得修改：清點、分類、卡套、`bgg-sync-admin.ts`、`notbgg-*` 寫入、`relation-admin.ts`、`cross-layer-*`、`public-*`、Migration、授權／middleware、`wrangler.json`、依賴。`v2_acquisitions` 不得寫入。超出範圍停下回報。

### 10.4 驗收

| 編號 | 情境 |
| --- | --- |
| X01 | 三種動作 × 已到手／未到貨的合法組合寫入正確；不合法組合伺服器拒絕且不留資料 |
| X02 | 對每一句注入失敗：收藏、副本、事件、管理列、採購、明細、分攤、收據全部不留 |
| X03 | 同鍵重送、並行雙送、回覆遺失、同鍵不同內容、不同管理員同鍵 |
| X04 | 競態：封存、revision 變更、重複採購在讀取後才出現、遊戲或 NotBGG 封存 |
| X05 | 金額 0、1、1500、上限、負數、小數、空白；讀回值與輸入相同；成本、系列花費、採購頁合計正確 |
| X06 | 重複採購提醒與確認；確認後同鍵行為 |
| X07 | 抽共用前後：既有新增收藏、副本、採購的 SQL 陳述式與參數逐句相同（以記錄比對），既有測試不改斷言即通過；部署前收據重播 |
| X08 | 讀取往返 ≤4；Miniflare 量測寫入列數與讀取列數；批次陳述式數 |
| X09 | 新增收藏頁：搜尋、BGG 重試換鍵規則、NotBGG、既有收藏鎖定、副本提醒、折疊驗證全部回歸 |
| X10 | 預購：進度卡顯示等待到貨；登錄採購後採購階段完成 |
| X11 | 未登入、非管理員、跨來源、限流、過大請求 |
| X12 | 中英、1280／768／375、鍵盤、44px、無水平溢出、離頁保護 |

基準：Node `--test-concurrency=4` 0 失敗（已知不穩定：`public-read-budget`、`d1-0023-review`、Miniflare `bad port`，不得改其斷言），`astro check` 0 錯誤。瀏覽器：新腳本、`collection-create`、`collection-progress`、`admin-collection-detail`、`purchase-admin`、`admin-shell`。截圖：三種動作、預購、已有收藏、重複採購、失敗、成功，1280／375 與英文 1280；寬度以版面寬度為準，每個寬度重新載入再截。

### 10.5 限制

不連網、不碰正式 D1、不提交、不推送、不部署；不用 worktree、`reset`、`checkout --`、`clean`、`stash`；不讀 `.env`、`.dev.vars`、`backups/`、`*.sql` 備份（`migrations/` 除外）；不跑 `npm run build`。使用者看截圖後才談提交。

### 10.6 Codex 執行回報

**2026-12-01（Asia/Taipei）｜WF2A-20261201-01**。從乾淨基準 `1086568` 開始。已實作版面 A 的單項登錄，包含正式範圍的 `new`、`copy`、`only`、固定整數台幣、重複確認，以及儲存後的收藏與採購連結。總覽與表單在可用高度充足時各佔一列，表單在自己的區域捲動。矮視窗的總覽接在表單末尾，讓小螢幕鍵盤開啟時仍能到達全部欄位。

#### 檔案

| 異動 | 檔案 | 內容 |
| --- | --- | --- |
| 新增 | `src/lib/purchase-entry.ts`、`src/pages/api/admin/purchases/entry.ts` | 共用現有請求檢查，於一個 D1 batch 內核對守衛、寫入及保存重播所需的三個編號。 |
| 新增 | `src/pages/admin/purchases/entry.astro`、`src/lib/purchase-entry-controller.ts` | 中英 SSR 表單、三種品項、預購、分攤確認、離頁保護、原鍵重試及結果連結。 |
| 新增 | `src/components/admin/GamePicker.astro`、`src/lib/game-picker-controller.ts` | 共用搜尋、BGG、NotBGG、已有收藏查詢及確認。 |
| 修改 | `src/components/CollectionAdmin.astro`、`src/lib/collection-admin-controller.ts` | 接上共用元件與控制器，沿用原收藏表單。 |
| 修改 | `src/lib/collection-v2-management.ts`、`src/lib/collection-copies.ts`、`src/lib/purchase-admin.ts`、`src/lib/purchase-admin-api.ts` | 抽用陳述式、遊戲身分查詢、收據、重複採購與授權檢查。 |
| 修改 | `src/lib/admin-shell-controller.ts`、`src/pages/admin/purchases/index.astro`、`src/components/admin/CollectionProgress.astro` | 新增側欄與採購頁入口，更新進度卡登錄採購連結，預填對應收藏。 |
| 修改 | `src/components/admin/PurchaseLine.astro`、`src/components/admin/CollectionPurchasesPanel.astro`、`src/pages/admin/purchases/index.astro` | 中英金額文案改為整數，台幣以元。 |
| 新增 | `tests/purchase-entry-create.test.ts`、`tests/purchase-entry-browser.mjs`、[`docs/WF2A-screenshots/`](WF2A-screenshots/) | 資料庫、舊版 SQL 與 Edge 驗證。25 張合成資料截圖先寫入 repo 外新目錄，再複製入庫。 |
| 修改 | 本文件 §10.6 | 檔案、驗收、效能與限制。 |

刪除檔案為零。既有測試改動為零，所有既有斷言及資料準備照用。

#### 驗收證據

| 項目 | 本機證據 |
| --- | --- |
| X01 | SQLite 驗證 `new` 到手建副本及預購無副本、`copy` 只允許到手、`only` 兩種到貨狀態均可。拒絕未到貨建副本、缺封膜或品況、不建副本卻送品況，以及非 TWD，並逐案核對列數。 |
| X02 | 對 NotBGG、已同步 BGG、`copy`、`only` 四種批次的每條 SQL 注入失敗。收藏、事件、管理列、副本及兩類收據、訂單、明細、分攤均回滾，並核對 BGG 身分與 `v2_acquisitions`。 |
| X03 | 同鍵重送、並行新增副本、寫入成功後模擬遺失回覆、同鍵不同內容及兩位管理員共用鍵字串。Edge 另實際丟掉成功回覆，下一次使用完全相同的請求與鍵，訂單數只增加一筆。 |
| X04 | 在讀取後、寫入前插入競態。封存收藏、變更 revision、換掉遊戲、封存 NotBGG、更新 BGG 已同步快取都使整批失敗。讀取後新增的重複採購觸發既有確認提醒。 |
| X05 | 0、1、1500、1,000,000,000,000 元原樣讀回。負數、小數、空白、null 與超上限被拒。驗證訂單淨額、單價、分攤、採購頁成本與系列花費。 |
| X06 | 既有提醒列出訂單及金額，確認後可存並可重播。新收藏另測已有收藏確認。Edge 驗證重複提示與確認流程。 |
| X07 | 從 `git show 1086568` 載入三個原始服務，以同一組固定 UUID 和兩份 SQLite 資料逐句比對原始 SQL、位置參數及 batch 執行順序。涵蓋 NotBGG／BGG 新收藏、新增／編輯副本、新增／編輯採購，並以新版重播基準服務的收據。 |
| X08 | 隔離 Miniflare 量測詳見下表。寫入前 2～3 次讀取，寫入一次 batch，回覆前一次讀取不可變收據。 |
| X09 | 既有 `collection-create` Edge 腳本通過搜尋、BGG 結果不明保留鍵／明確失敗後換鍵、NotBGG 同名提示與建立、既有收藏鎖定、預購勾選及副本提醒。折疊表單及客製名稱保留由既有 `collection-progress` 與 `collection-create` 覆蓋。 |
| X10 | SQLite 與 Edge 驗證預購副本階段顯示「等待到貨」，從進度卡進入新頁時預填 `only`，儲存後採購完成且副本仍等待到貨。既有五頁進度回歸通過。 |
| X11 | 使用合成 Access 簽章及測試 binding，驗證未登入 401、非管理員 403、跨來源 403、限流 429、過大請求 413、測試範圍 404。 |
| X12 | Edge 驗證中英 SSR、1280／768／375 CSS 像素、Tab 移動、44 px 按鈕、水平無溢出、總覽上方的焦點位置及離頁保護。各寬度導覽重新載入，擷取時核對版面及 PNG 寬度。 |

#### D1 讀寫與驗證命令

以下為隔離 Miniflare 的 `meta.rows_read`、`meta.rows_written`。新建樣本均有副本，既有收藏樣本的確認旗標為真。批內讀列包含寫入觸發器與 SQL 子查詢。

| 動作 | 儲存前讀取往返／讀列 | 批次陳述式 | 批內讀列 | 批內寫列 | 回覆讀列 |
| --- | ---: | ---: | ---: | ---: | ---: |
| `new`（NotBGG） | 2／1 | 15 | 129 | 39 | 3 |
| `new`（同步 BGG） | 3／3 | 16 | 152 | 43 | 3 |
| `copy` | 2／4 | 12 | 126 | 29 | 3 |
| `only` | 2／4 | 6 | 78 | 16 | 2 |

- 原版 `tsx` 在沙箱模組載入前回報 `uv_os_get_passwd returned ENOMEM`，原版載入器尚未執行測試驗證。改用 Node 24 內建 TypeScript 轉換與 repo 外的副檔名解析掛鉤。WF2-A 專屬測試 7／7 通過。
- `npx --no-install astro check` 以停用遙測及 npm 離線模式執行，0 錯誤、0 警告。
- Edge 使用 `D1_A3_EDGE_LOCAL_TEST_MODE=1`。WF2-A、`collection-create`、`collection-progress`、`admin-collection-detail`（74 項）、`purchase-admin`、`admin-shell`（9 項）通過。
- 頂層 Node 測試以並行度 4 跑出 745／749 通過。四個失敗分別是 `d1-0023-review` 的既有時間欄位差異、原替代載入器缺少 JSON import attribute、`public-read-budget` 的本機 Miniflare `ECONNRESET`，以及 `relation-import-plan` B1-11 啟動原版 `tsx` 子程序時遇到 `ENOMEM`。隔離重跑後，`d1-0023-review` 通過，補上 JSON attribute 的臨時載入器也使 `game-detail-v2` 全數通過。`public-read-budget` 單獨重跑逾一分鐘無結果，已停止該輪。

#### 未執行項目與疑問

- 正式 D1、正式 Access 登入、正式 BGG 請求、Cloudflare 設定、正式 Migration 套用、建置、Git 提交與推送、部署及 Claude 審查均未執行。
- 新收藏沿用舊的 JSON token 查詢。本表為單項合成資料規模，正式資料規模的列數尚未驗證。
- 目前無規格疑問，截圖待人工審查。

### 10.7 Claude 審查結論（2026-12-01，Asia/Taipei，本機，未提交）

伺服器部分：一個 batch、守衛、冪等、競態與金額原樣存取符合規格；抽共用後既有三個服務的 SQL 與參數逐句比對相同；未寫 `v2_acquisitions`。未修改。

前端修正：
1. 單選鈕被後台共用樣式撐成全寬、文字擠成直排 → 照版面 A 改為卡片選項加說明，並加尺寸斷言。
2. 總覽列原以固定高度內捲實作（頁面內另有捲軸、手機只剩半頁）→ 改為一般頁面捲動、總覽列黏在底部；高度不足 600px 時不黏；`scroll-padding` 避免遮住焦點。
3. 「已有收藏」清單的「新增副本」連結會離開表單、輸入遺失且不記採購 → 在本頁改為「以這筆收藏登錄」：已到手選「再多一份」，未到貨選「只補採購」。新增收藏頁不變。
4. 既有收藏查詢失敗後，伺服器要求確認時沒有可按的確認 → 重新查詢並顯示確認。
5. 副本 revision 過期會一直失敗 → 清除選擇並提示重新選擇，輸入保留。
6. 總覽列出尚缺項目；採購狀態標示是否計入成本；常見錯誤改為文字（附代碼）；實體副本與收藏資料標題樣式一致。

驗證（原 tsx）：Codex 版 753／753；修正後第一輪 751／753（`notbgg-repository` 24 筆並行建立 ECONNRESET 與其父測試；該檔未修改，單獨重跑兩次 21／21），第二輪 753／753。`astro check` 0 錯誤 0 警告。瀏覽器 `purchase-entry`（含上述新情境）、`collection-create`、`collection-progress`、`admin-collection-detail`、`admin-collection-list`、`purchase-admin`、`admin-shell`、`sleeve-workflow` 通過。截圖 28 張，擷取時以整頁高度的視窗顯示全部欄位。

限制：已到手時對「預購中」的既有收藏選「再多一份」會建立副本但不改收藏狀態，到貨流程由 WF2-B 處理。新收藏以 JSON token 查找（沿用既有作法），正式資料約 260 筆收藏時每句會掃描收藏表，未在正式規模量測。

## 11. WF2-B 補充決策（2026-12-01 全採 A）

核對呼叫端的事實：
- 收藏狀態改變時，既有 `update` 會移除 `notes.owned`（匯入的擁有旗標）。到貨若只改 `acquisition_status` 而不移除，匯入的預購收藏會繼續顯示「未收藏」。**到貨必須沿用同一規則。**
- 採購明細沒有「已收到」欄位；`partially_received` 只在訂單層。已採納 Q290：由收藏是否仍為預購推算。
- 歷史採購、有卡套入庫或分攤被改過的訂單是唯讀（`readPurchase` 的 `locked` 或 `admin_managed=0`），不可改狀態。
- 「未付款」訂單不計入成本；到貨若自動改「完成」，會讓未付款的金額變成成本。

| 編號 | 問題 | A（建議） | B | 理由與代價 |
| --- | --- | --- | --- | --- |
| Q293 | 誰可以按到貨 | 正式範圍、未封存、狀態為「預購中」的收藏 | 任何沒有副本的收藏 | 已收藏而沒有副本者用既有「新增副本」；避免把匯入的 250 多筆都變成「待到貨」 |
| Q294 | 頁面與入口 | 新頁「到貨」，從預購收藏的進度卡、採購訂單進入；訂單進入時列出其中所有預購收藏，可勾選這次到的（最多 10 筆） | 彈出視窗 | 每筆都要填封膜與品況，視窗太擠 |
| Q295 | 每筆建幾份 | 一份；同一收藏買多份時，其餘到副本頁新增 | 可填 1～10 份 | 多份的封膜、品況常不同；明細數量大於 1 時頁面提醒 |
| Q296 | 訂單狀態怎麼改 | 只改可編輯的訂單：該訂單所有收藏都不再是預購 → 「完成」；否則「部分收貨」。**「未付款」的訂單維持不變並提醒**；取消、唯讀或含不明收藏的訂單不動並說明 | 一律由使用者手選 | 不會因到貨而改變成本。從收藏進入且有多張訂單時，預設全選，可取消 |
| Q297 | 沒有採購紀錄的預購 | 仍可到貨；完成後提示「登錄採購（只補採購）」 | 必須先有採購 | 贈品、舊資料常沒有採購 |
| Q298 | 登錄新購入頁的缺口 | 預購收藏帶入時到貨預設「未到貨」；對預購收藏選「再多一份」時伺服器拒絕並連到到貨頁 | 維持現況 | 補上 WF2-A 驗收發現的缺口 |

## 12. 工作命令 `WF2B-20261201-01`（2026-12-01 已授權本機實作）

範圍：預購到貨。執行者：Codex（本機、不連網）；Claude 審查並以原 `tsx` 重跑。不需要 Migration。版面沿用 WF2-A 版面 A（卡片＋底部總覽列）。

### 12.1 介面契約與呼叫端

| 契約 | 變更 | 呼叫端 |
| --- | --- | --- |
| `GET /api/admin/purchases/arrival?collection=` 或 `?order=`（新增，唯讀） | 回可到貨收藏（編號、名稱、revision、持有份數）與相關訂單（編號、revision、狀態、可否改、預計新狀態、不可改原因） | 新頁 |
| `POST /api/admin/purchases/arrival`（新增） | 一次寫入各收藏副本、狀態與訂單狀態；回副本與訂單結果 | 新頁 |
| `POST /api/admin/purchases/entry` | `copy` 遇預購收藏回 `409 ARRIVAL_REQUIRED` | 登錄新購入頁 |
| `evaluateCollectionProgress`、`readCollectionProgress` | 副本階段「等待到貨」增加動作 `arrival`，屬選做；其餘判定不變 | 五個收藏分頁 |
| `writeCollectionCopy`、`update`、`writePurchase` | 不變 | — |

### 12.2 規格

1. **寫入**：每筆收藏依序：revision 事件與管理列（既有守衛）、狀態改「已收藏」並移除 `notes.owned`（只在 `notes` 為 JSON 物件時；其餘內容逐字不變）、新增一份副本、封膜與品況。同一收藏只增加一次 revision。只有當下仍為「預購中」、未封存、正式範圍才成立，否則整批不寫。
2. **訂單**：同一 batch 內 `UPDATE … SET status, admin_revision+1`，條件為 `admin_managed=1`、revision 相符、狀態為已付款或部分收貨、未鎖定（與 `readPurchase` 同一組條件）。新狀態在 batch 內依寫入後的收藏狀態推算，不信任前端。任一被選訂單條件不符則整批不寫。`v2_purchase_*` 的金額、明細、分攤不得變動；不得寫 `v2_acquisitions`。
3. **未付款**：不改狀態，結果頁提醒。取消、唯讀、含已刪除或封存收藏的訂單不列入可改，顯示原因。
4. **冪等**：`v2_purchase_admin_commands`，命名空間 `purchase-arrival`；同鍵重送回原結果，不同內容衝突；回覆遺失可用原鍵重試。
5. **上限**：一次 1～10 筆收藏；儲存前讀取往返 ≤4，不得逐筆讀取；批次陳述式數回報。
6. **頁面**：每筆一張卡：名稱、語言、版本、封膜、品況（必填，可選未知）、這次有到（從訂單進入時可取消勾選）。總覽列：副本數、收藏狀態變化、訂單新狀態、尚缺項目。明細數量大於 1 時提醒其餘份數到副本頁新增。
7. **結果**：列出每筆收藏與訂單連結；沒有採購的收藏提供「登錄採購（只補採購）」。
8. **進度卡**：預購且無持有副本：副本階段仍為「等待到貨」，多一個選做動作「到貨」。主要動作：沒有採購時仍為「登錄採購」；已有採購時為「到貨」。五頁一致。
9. **登錄新購入**：依 Q298；預購收藏選「再多一份」時前端也停用並說明，提供到貨連結。
10. **入口**：進度卡、採購頁可編輯訂單詳細（含至少一筆預購收藏時）。側欄不新增。
11. 授權、同源、限流、請求大小、離頁保護、鍵盤、`role=status`、44px、中英、375／768／1280；文字 SSR 輸出；錯誤顯示文字並附代碼。

### 12.3 允許修改

| 檔案 | 範圍 |
| --- | --- |
| 新增 `src/lib/purchase-arrival.ts`、`src/lib/purchase-arrival-controller.ts`、`src/pages/admin/purchases/arrival.astro`、`src/pages/api/admin/purchases/arrival.ts` | 全部 |
| `src/lib/purchase-admin.ts`、`src/lib/purchase-admin-api.ts`、`src/lib/collection-copies.ts`、`src/lib/collection-v2-management.ts` | 只抽共用陳述式或鎖定條件；對外行為與既有 SQL 逐句不變 |
| `src/lib/collection-progress.ts`、`src/components/admin/CollectionProgress.astro` | 第 8 點 |
| `src/lib/purchase-entry.ts`、`src/lib/purchase-entry-controller.ts`、`src/pages/admin/purchases/entry.astro` | 第 9 點 |
| `src/pages/admin/purchases/index.astro` | 第 10 點入口 |
| `src/styles/admin-theme.css` | 必要時 |
| 新增 `tests/purchase-arrival.test.ts`、`tests/purchase-arrival-browser.mjs`、`docs/WF2B-screenshots/`、本文件 §12.6 | 測試、截圖、回報 |
| 既有測試 | 只准因本命令改變的斷言與資料準備，逐條列出 |

不得修改：清點、分類、卡套、`bgg-*`、`notbgg-*`、`relation-admin.ts`、`public-*`、Migration、授權／middleware、`wrangler.json`、依賴。超出範圍停下回報。

### 12.4 驗收

| 編號 | 情境 |
| --- | --- |
| Y01 | 單筆與多筆到貨寫入正確；`notes` 為 null、純文字、JSON 有 `owned` 真／假、其他鍵，逐一核對；頁首口徑變為已收藏 |
| Y02 | 每一句失敗注入都不留任何改變（收藏、事件、revision、副本、訂單、收據） |
| Y03 | 同鍵重送、並行雙送、回覆遺失、同鍵不同內容、不同管理員 |
| Y04 | 競態：讀取後被封存、改狀態、revision 變更、訂單被編輯、取消、鎖定、加入明細 |
| Y05 | 訂單狀態：全到→完成、部分到→部分收貨、未付款不變、取消與唯讀不動、一收藏多訂單、一訂單多收藏、同收藏多行、訂單含已收藏項目 |
| Y06 | 成本、分攤、明細、系列花費與公開頁在到貨前後：金額逐欄相同；狀態計入與否不因到貨改變 |
| Y07 | 非預購、封存、測試範圍、已有副本的預購、0 與 11 筆、重複編號、缺封膜或品況皆拒絕 |
| Y08 | 沒有採購的預購可到貨，結果提供補採購 |
| Y09 | 進度卡：到貨前後、有無採購、五頁一致；第一批與 Q279 判定不變 |
| Y10 | 登錄新購入：預購預設未到貨、`copy` 拒絕 `ARRIVAL_REQUIRED`、其他動作與 WF2-A 測試不變 |
| Y11 | 未登入、非管理員、跨來源、限流、過大請求；讀取往返、列數、陳述式數（1 筆與 10 筆） |
| Y12 | 中英、1280／768／375、鍵盤、44px、無水平溢出、焦點不被總覽列遮住 |

基準：Node `--test-concurrency=4` 0 失敗（已知不穩定測試不得改斷言），`astro check` 0 錯誤。瀏覽器：新腳本、`purchase-entry`、`collection-progress`、`collection-create`、`admin-collection-detail`、`purchase-admin`。截圖：單筆、從訂單多筆、未付款、唯讀訂單、缺項、成功、進度卡到貨前後，1280／375 與英文 1280；以整頁高度的視窗擷取。

### 12.5 限制

不連網、不碰正式 D1、不提交、不推送、不部署；不用 worktree、`reset`、`checkout --`、`clean`、`stash`；不讀 `.env`、`.dev.vars`、`backups/`、`*.sql` 備份（`migrations/` 除外）；不跑 `npm run build`。使用者看截圖後才談提交。

### 12.6 Codex 執行回報

**2026-12-01（Asia/Taipei）｜WF2B-20261201-01**。從乾淨的 `716d209` 開始，已實作本機預購到貨。從單筆收藏進入時可選擇要更新的相關訂單，從訂單進入時可取消勾選本次未到貨的收藏。

#### 檔案變更

| 異動 | 檔案 | 摘要 |
| --- | --- | --- |
| 新增 | `src/lib/purchase-arrival.ts`、`src/pages/api/admin/purchases/arrival.ts` | 讀取可到貨項目及訂單，單一 D1 batch 寫入與保存不可變收據。 |
| 新增 | `src/pages/admin/purchases/arrival.astro`、`src/lib/purchase-arrival-controller.ts` | 中英 SSR 頁面、勾選與驗證、底部黏附總覽、結果連結、原鍵重試。 |
| 修改 | `src/lib/purchase-admin.ts`、`src/lib/purchase-admin-api.ts` | 共用採購 UPDATE 鎖定條件及同一授權／寫入請求入口。 |
| 修改 | `src/lib/collection-progress.ts`、`src/components/admin/CollectionProgress.astro` | 五頁共用的等待到貨階段加選做「到貨」，無採購時以「登錄採購」為主要動作。 |
| 修改 | `src/lib/purchase-entry.ts`、`src/lib/purchase-entry-controller.ts`、`src/pages/admin/purchases/entry.astro` | 預購預設未到貨，停用新增副本並連到到貨頁，伺服器以 `ARRIVAL_REQUIRED` 拒絕。 |
| 修改 | `src/pages/admin/purchases/index.astro` | 可編輯且有可到貨收藏的訂單詳細加入入口。 |
| 新增 | `tests/purchase-arrival.test.ts`、`tests/purchase-arrival-browser.mjs`、[WF2B 截圖](WF2B-screenshots/) | 隔離 SQLite、Miniflare 與 Edge 驗證，18 張合成資料截圖。 |
| 修改 | `tests/collection-progress.test.ts`、`tests/purchase-entry-create.test.ts`、本節 | 更新對應斷言、加入基準 SQL 比對及保存執行證據。 |

刪除檔案為零。交接記錄放在本節，根目錄 `HANDOFF.md` 與進度索引在 §12.3 授權清單之外。

#### 驗收證據

| 項目 | 本機證據 |
| --- | --- |
| Y01 | SQLite 核對單筆與九筆成功寫入、每筆一份副本及一筆 revision 事件、語言、版本、封膜與品況。逐案比對 null、純文字、不合法 JSON、陣列、`owned` 真／假、重複鍵、跳脫鍵與巢狀值。保留其餘成員的原始字串，並以頁首讀取器確認顯示已收藏。 |
| Y02 | 兩筆收藏加一張訂單的 18 個批次陳述式逐一注入失敗，逐表比對事件、管理列、收藏、副本、訂單、收據、明細、分攤與 acquisition。 |
| Y03 | SQLite 驗證同鍵並行、同鍵同內容重播、同鍵異內容衝突與不同管理員使用相同鍵字串。Edge 丟棄成功回覆後實際重送，請求內容及鍵相同，結果提供原副本。 |
| Y04 | 在快照後插入封存、改狀態、加 revision、編輯訂單、取消訂單、取得紀錄鎖定及加入有有效分攤的明細，各案與競態發生後的資料快照逐表比對，證實到貨批次整批回滾。 |
| Y05 | 多張訂單與多明細測試全到、部分到後補齊、未付款、取消、唯讀、鎖定、封存、刪除、同收藏多行及訂單含既有已收藏品項。另一件待貨收藏在快照後已到貨時，以 batch 寫入後的實際狀態推算。Edge 核對取消勾選後更新預估及不可改原因。 |
| Y06 | 到貨前後逐欄比對訂單財務、明細與分攤，以及 `v2_acquisitions`，並比對已記錄成本及系列花費。公開收藏讀取器反映收藏和副本變化，回傳不含採購或金額欄位。 |
| Y07 | 逐案拒絕非預購、封存、測試範圍、已有持有副本、0／11 筆、重複編號、封膜或品況空白。借出與在藏皆算持有。 |
| Y08 | 無採購仍可到貨，Edge 驗證成功回覆有「登錄採購（只補採購）」連結。 |
| Y09 | SQLite 核對無採購時主要為登錄採購、到貨為選做。Edge 核對有採購的同一筆收藏在五頁的到貨前後一致。Q279 原回歸通過，進度批次查詢及參數保持原樣。 |
| Y10 | Edge 核對預購預設未到貨、停用再多一份及到貨連結。伺服器針對預購副本動作測 409，既有 WF2-A 測試涵蓋其他組合、競態、重播與資料保持。 |
| Y11 | 合成 Access 授權核對 401、403、跨來源拒絕、429、413、測試範圍 404，以及一次寫入和成功重播。隔離 Miniflare 量測如下。 |
| Y12 | Edge 中英 1280／768／375 驗證無水平溢出、鍵盤移動、離頁確認，焦點位於總覽列上方。核取方塊與登錄新購入單選鈕均為 18×18px，標籤與儲存按鈕至少 44px。各寬度重新載入後，以可容納整頁內容的視窗擷取。 |

#### D1 實測與既有測試變動

隔離 Miniflare，兩個情境各選一張可更新的已付款訂單。資料為合成資料，讀寫列數採 D1 metadata。

| 收藏數 | 儲存前往返 | 儲存前陳述式／讀列／寫列 | 寫入 batch 陳述式／讀列／寫列 | 回覆收據陳述式／讀列／寫列 |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 2 | 3／37／0 | 11／76／22 | 1／6／0 |
| 10 | 2 | 3／424／0 | 74／825／175 | 1／6／0 |

- `tests/collection-progress.test.ts` 將有採購的預購主要動作由無改為 `arrival`，其餘第一批與 Q279 斷言不變。
- `tests/purchase-entry-create.test.ts` 的預購副本階段仍為等待到貨，預期值增加 `action: {kind: 'arrival'}`。
- 同檔 X07 的基準資料另加入 `git show 716d209`，該組亦用固定時間記錄收藏更新。沿用每句 SQL、位置參數、批次順序及舊收據重播比對，`1086568` 與 `716d209` 兩組均通過。

#### 驗證結果與未執行項目

- `npx --no-install astro check` 於 npm 離線及停用遙測模式執行，0 錯誤、0 警告、30 則提示。
- 原版 `tsx` 在模組載入前遇到沙箱 `uv_os_get_passwd returned ENOMEM`，原版載入器尚未執行測試驗證。改用 Node 24 內建 TypeScript 轉換及 repo 外的副檔名與 JSON 解析掛鉤，WF2-B 專屬測試 8／8 通過。
- `D1_A3_EDGE_LOCAL_TEST_MODE=1` 的 WF2-B、`purchase-entry`、`collection-progress`、`collection-create`、`admin-collection-detail`（74 項）及 `purchase-admin` 瀏覽器腳本通過。`purchase-admin` 首輪曾在既有搜尋選項等待逾時，以全新輸出目錄重跑通過，未改其測試。
- 頂層 Node 測試初輪以替代掛鉤及並行度 4 執行，755／758 通過。`d1-0023-review` 的跨秒差異、`game-detail-v2` 的 JSON 載入問題各自重跑通過。`relation-import-plan` 的 B1-11 自行啟動原版 `tsx` 子程序，仍遇到 `ENOMEM`。另一輪全量嘗試遇到替代 JSON 掛鉤與 Astro 原生編譯器的載入衝突，`public-read-budget` 亦達 75 秒上限，未取得全綠的全量證據。
- 正式 D1、正式 Access 登入、外部 API、建置、Migration 套用、Git 提交、推送、部署及 Claude 審查均未執行。
- 無待確認的規格疑問。正式資料規模的讀寫列數尚未驗證，截圖待人工審閱。

### 12.7 Claude 審查結論（2026-12-01，Asia/Taipei，本機，未提交）

伺服器部分：符合規格，未修改。批次守衛、`notes.owned` 移除（其餘逐字保留）、訂單狀態在批次內推算、鎖定條件與 `writePurchase` 共用同一段 SQL、收據重播與競態皆有對應測試。

前端修正：單筆到貨隱藏停用的「這次有到」；未到的項目收合欄位；尚缺項目列出是哪幾筆；訂單顯示「已付款 → 部分收貨」；結果列出收藏名稱；`ARRIVAL_STATE_CHANGED` 提供重新載入；登錄新購入頁因預購而自動選的「未到貨」，改選非預購收藏時還原（使用者自己選的不動）。瀏覽器測試補上各項。

驗證（原 tsx）：Codex 版 762／762；修正前端後 761／762（`d1-0023-review`，未變更的既有不穩定測試）。`astro check` 0 錯誤 0 警告。瀏覽器 `purchase-arrival`、`purchase-entry`、`collection-progress`、`collection-create`、`admin-collection-detail`、`purchase-admin`、`admin-shell` 通過。截圖 18 張已更新。

觀察：到貨頁不在側欄（依規格），側欄因此沒有目前項目的標示。進度卡「到貨」對有採購的預購顯示為「選做」。

## 13. WF2-C 補充決策（已採納，2026-12-02 全採 A）

核對呼叫端的事實：
- `writeRelation` 以編號讀取兩端類型再寫；新收藏的編號在批次前不存在，所以套組要改為**批次內條件式寫入**，規則（`isRelationDirectionAllowed`）與循環觸發器不變。
- 方向限制：`expansion_of` 為擴充 → 本體或獨立遊戲；`accessory_for` 為配件 → 本體、獨立遊戲或擴充。
- 部分匯入收藏的 `item_type` 是 `unknown`，`writeRelation` 會再參考遊戲快取推定；批次內不重做這段推定。
- `handlePurchaseAdminRequest` 有請求大小上限，10 項的內容遠低於上限，但仍需實測。

| 編號 | 問題 | A（已採納） | B | 理由與代價 |
| --- | --- | --- | --- | --- |
| Q303 | 主遊戲 | 最多指定一項，可以是新收藏或既有收藏；不指定則不建關係 | 一定要指定 | 一次買多款不相干的遊戲也常見 |
| Q304 | 關係預設 | 依類型帶出：擴充 → 擴充、配件 → 專用配件；本體、獨立、未知一律「不建立」，可改選合法的類型 | 未知也猜 | 猜錯會影響系列花費 |
| Q305 | 關係已存在 | 視為已滿足，不重複建立，也不算失敗 | 整批失敗 | 既有收藏之間常已建過關係 |
| Q306 | 同一張訂單重複 | 同一收藏只能出現一次；同一遊戲的「新收藏」只能一項，不同版本請分兩次登錄 | 允許 | 避免誤加；分攤與重複提醒也較清楚 |
| Q307 | 分攤 | 填總實付；各項分攤可空白，剩餘全歸主遊戲。沒有主遊戲時每項都要填，且合計等於總額。0 元合法 | 平均分攤 | 依已採納 Q286；平均會產生不真實的成本 |
| Q308 | 畫面 | 每項一張可收合的卡片，一次展開一張；只有一項時與 WF2-A 現在的畫面相同 | 每項全部展開 | 10 項全部展開太長 |
| Q309 | 登錄新購入的預購提示 | 「此收藏仍為預購」提示改為「要再多一份，請先登錄到貨；只補採購可直接登錄」 | 維持 | 補上 WF2-B 驗收的文案問題 |

## 14. 工作命令 `WF2C-20261201-01`（已授權本機實作，2026-12-02；§14.7 審查修訂優先於 §14.1～§14.5）

範圍：登錄新購入支援 1～10 項、主遊戲關係與分攤。執行者：Codex（本機、不連網）；Claude 審查並以原 `tsx` 重跑。不需要 Migration。

### 14.1 介面契約與呼叫端

| 契約 | 變更 | 呼叫端 |
| --- | --- | --- |
| `POST /api/admin/purchases/entry` | 既有單項格式**原樣接受**（含摘要與重播）；另接受多項格式 `items`、`main`、`amount`。兩種格式不可混用 | 登錄新購入頁 |
| 回應 | 單項格式不變；多項回 `{orderId, items:[{collectionId, copyId}], replayed}` | 同上 |
| `writeRelation`、`cross-layer-*`、`writePurchase` 等 | 對外不變 | — |

### 14.2 規格

1. **項目**：每項動作與規則同 WF2-A、WF2-B（`new`／`copy`／`only`、已到手與未到貨、封膜品況、`ARRIVAL_REQUIRED`）。到貨狀態為整張訂單一個（Q284）。1～10 項；單項走既有格式。
2. **寫入**：一個 batch。每項以各自 token 寫入，順序：全部收藏與副本 → 關係 → 訂單、收據、明細、分攤 → 完成守衛（項數、分攤合計等於實付、關係條件）。任一不成立整批不寫。
3. **讀取**：儲存前往返 ≤6 且與項數無關（以 `json_each` 或 batch 合併）；不得逐項讀取。
4. **關係**：只寫 `v2_collection_relations`，來源為非主項、目標為主項；類型限 `expansion_of`、`requires_base`、`accessory_for`、`standalone_related`、`same_series`、`integrates_with`。方向檢查以批次內實際 `item_type` 判斷，與 `isRelationDirectionAllowed` 同表；既有收藏 `item_type='unknown'` 時方向受限的類型不可選並說明。已存在同一有效關係（對稱類型含反向）視為滿足。循環由既有觸發器拒絕並對應 `RELATION_STATE_CHANGED`。不寫遊戲層關係。
5. **分攤**：整數台幣元，原樣存取。明細單價＝該項分攤、數量 1、無折扣；訂單小計＝實付。伺服器重算並驗證，不信任前端的剩餘值。
6. **重複採購與已有收藏**：各項分別檢查；重複採購列出所有相關訂單，一次確認；`new` 的已有收藏逐項確認。
7. **冪等**：命名空間 `purchase-entry`，多項與單項共用鍵空間但摘要不同；回覆遺失可用原鍵重送並回相同的各項編號。
8. **畫面**：卡片標題顯示名稱、動作、分攤與尚缺；「加一項」「移除」「設為主遊戲」；總覽列顯示項數、總額、已分攤與剩餘、關係數、尚缺（指明第幾項）。移除有內容的項目要確認。只有一項時不顯示主遊戲、關係與分攤欄位，畫面與 WF2-A 一致。
9. 遊戲選擇器每項各自獨立（BGG 重試換鍵、NotBGG、既有收藏確認規則不變），同一時間只能有一個同步。
10. 儲存後列出每項與訂單連結，並提供「登錄到貨」（未到貨時）。
11. Q309 文案。授權、同源、限流、請求大小、離頁保護、鍵盤、`role=status`、44px、中英、375／768／1280；文字 SSR 輸出。

### 14.3 允許修改

| 檔案 | 範圍 |
| --- | --- |
| `src/lib/purchase-entry.ts`、`src/lib/purchase-entry-controller.ts`、`src/pages/admin/purchases/entry.astro`；必要時新增 `src/lib/purchase-entry-items.ts`、`src/components/admin/PurchaseEntryItem.astro` | 第 1～11 點 |
| `src/lib/game-picker-controller.ts`、`src/components/admin/GamePicker.astro` | 只為支援多個實例；新增收藏頁行為與畫面不變 |
| `src/lib/relation-admin.ts`、`src/lib/purchase-admin.ts`、`src/lib/collection-v2-management.ts`、`src/lib/collection-copies.ts` | 只抽共用陳述式或常數；對外行為與既有 SQL 逐句不變 |
| `src/styles/admin-theme.css` | 必要時 |
| 新增 `tests/purchase-entry-items.test.ts`、`tests/purchase-entry-items-browser.mjs`、`docs/WF2C-screenshots/`、本文件 §14.6 | 測試、截圖、回報 |
| 既有測試 | 只准因本命令改變的斷言與資料準備，逐條列出 |

不得修改：`purchase-arrival*`、清點、分類、卡套、`bgg-*`、`notbgg-*`、`cross-layer-*`、`public-*`、Migration、授權／middleware、`wrangler.json`、依賴。`v2_acquisitions` 不得寫入。超出範圍停下回報。

### 14.4 驗收

| 編號 | 情境 |
| --- | --- |
| Z01 | 1、2、10 項，三種動作混合 × 已到手／未到貨；0 與 11 項、重複收藏、重複遊戲拒絕 |
| Z02 | 每一句失敗注入整批不留任何資料（含關係、v2_games、收據） |
| Z03 | 同鍵重送、並行雙送、回覆遺失、同鍵不同內容；單項格式與部署前收據重播不變 |
| Z04 | 競態：任一項封存、revision、改為預購、遊戲或 NotBGG 封存、主項類型變更、關係同時被建立、重複採購在讀取後出現 |
| Z05 | 關係：預設、改選、不建立、無主項、既有主項、方向不合法、`unknown` 類型、已存在、對稱反向、循環 |
| Z06 | 分攤：全空、部分、全填、合計不符、超額、無主項缺填、0 元、上限；訂單淨額、明細、分攤、收藏成本與系列花費一致 |
| Z07 | WF2-A、WF2-B 全部測試不改斷言即通過；既有四個服務 SQL 逐句比對 |
| Z08 | 讀取往返與列數、寫入列數、陳述式數（1、3、10 項），確認不隨項數增加往返 |
| Z09 | 請求大小上限、未登入、非管理員、跨來源、限流 |
| Z10 | 新增收藏頁與單項登錄的畫面、BGG 重試、既有收藏確認、離頁保護回歸；多個選擇器互不干擾 |
| Z11 | 儲存後連結、未到貨提供到貨；Q309 文案 |
| Z12 | 中英、1280／768／375、鍵盤（含展開收合、移除後焦點）、44px、無水平溢出、焦點不被總覽列遮住 |

基準：Node `--test-concurrency=4` 0 失敗（已知不穩定測試不得改斷言），`astro check` 0 錯誤。瀏覽器：新腳本、`purchase-entry`、`purchase-arrival`、`collection-create`、`collection-progress`、`purchase-admin`。截圖：單項、三項套組（主遊戲＋擴充＋配件）、十項、無主項、缺項、重複採購、失敗、成功，1280／375 與英文 1280；以整頁高度的視窗擷取，不得覆寫其他截圖目錄。

### 14.5 限制

不連網、不碰正式 D1、不提交、不推送、不部署；不用 worktree、`reset`、`checkout --`、`clean`、`stash`；不讀 `.env`、`.dev.vars`、`backups/`、`*.sql` 備份（`migrations/` 除外）；不跑 `npm run build`。使用者看截圖後才談提交。

### 14.6 Codex 執行回報

**2026-12-02（Asia/Taipei）｜WF2C-20261201-01｜已實作、部分驗收待主機重跑**。基準為 `main` 的 `f526362`。

#### 檔案與介面

| 異動 | 檔案 | 摘要 |
| --- | --- | --- |
| 新增 | `src/lib/purchase-entry-items.ts` | 多項驗證、分攤、同批關係及資料守衛、重播。 |
| 修改 | `src/lib/purchase-entry.ts` | 分派多項格式。單項維持原序列化摘要、資料庫查詢、寫入陳述式及回應形狀。 |
| 修改 | `src/lib/purchase-admin.ts`、`src/lib/purchase-admin-api.ts` | 共用重複採購 SELECT。多項已有收藏錯誤提供需確認的索引。 |
| 修改 | `src/lib/bgg-d1-catalog.ts`、`src/lib/relation-admin.ts` | 匯出 `eligibleCache`、`gameFromCache` 和 `symmetric` 供同批驗證使用。 |
| 修改 | `src/lib/purchase-entry-controller.ts`、`src/lib/game-picker-controller.ts`、`src/pages/admin/purchases/entry.astro` | 多項卡片、各項選擇器、關係與分攤總覽、結果連結及 Q309 中英文案。 |
| 新增 | `tests/purchase-entry-items.test.ts`、`tests/purchase-entry-items-browser.mjs`、[WF2C 截圖](WF2C-screenshots/) | 隔離 SQLite、Miniflare、Edge 驗收與 24 張合成資料截圖。 |
| 修改 | 本節 | 驗收、量測與遺留項目。 |

刪除檔案為零。既有測試無異動。多項以 `main` 傳入從 0 起算的主項索引或 `null`，各項以 `allocation` 傳整數或 `null`，`relation: null` 表示不建立，省略 `relation` 時套用類型預設。多項摘要帶有 `format: 'multi'`，單項使用部署前的既有摘要。

#### 驗證命令與結果

| 命令 | 結果 |
| --- | --- |
| `node --import tsx --test --test-concurrency=4` | 起始基準 0 通過、86 個測試檔案載入失敗。重試 `node --import tsx -e "console.log('ready')"` 仍遇到 `uv_os_get_passwd returned ENOMEM`，原版 `tsx` 全量套件尚未執行測試驗證。 |
| `node -e …` 以 esbuild 在記憶體打包後交給 Node 測試執行器 | `purchase-entry-items` 7 通過、0 失敗。 `purchase-entry-create` 8、`purchase-arrival` 8、`purchase-entry` 1、`purchase-admin` 10，共 27 通過、0 失敗。 |
| `npm run astro -- check`，停用遙測及啟用 npm 離線模式 | 0 錯誤、0 警告、30 則提示。 |
| `node tests/<名稱>-browser.mjs <新暫存目錄>`，`D1_A3_EDGE_LOCAL_TEST_MODE=1` | `purchase-entry-items`、`purchase-entry`、`purchase-arrival`、`collection-create`、`collection-progress` 通過。 `purchase-admin` 使用 Node 內建 TypeScript 轉換與暫時的副檔名解析掛鉤，6 組通過。既有腳本的暫存截圖留在 repo 外。 |
| `git diff --check` | 通過。 |

- Z01–Z03 涵蓋混合動作、已到手與未到貨、1／2／10 項、格式界線、重複項及已連結的 BGG／NotBGG 同款、各陳述式失敗回滾、並行及跨格式同鍵、提交後回覆遺失。既有單項收據重播由 `purchase-entry-create` 驗證。
- Z04–Z06 驗證封存、revision、預購、BGG 快照、NotBGG 封存、主項類型競態、關係並行建立與對稱反向、循環錯誤、分攤邊界、訂單／收藏／系列成本。
- Z07 的 WF2-A 與 WF2-B 指定服務測試以同一批既有斷言通過。既有採購、收藏與副本 SQL 比對通過。關係服務的 diff 只有匯出常數，既有 SQL 與綁定未異動。
- Z08 在隔離 Miniflare 的實測如下。單項沿用同步 BGG 路徑。三項有兩條關係，十項有九條關係。每組使用合成快取，計時涵蓋本機 binding 的整個寫入 batch 呼叫。
- Z09 核對 10 項各文字欄位達上限的有效請求回 201，超過請求上限回 413。使用隔離的合成簽章驗證未登入、非管理員、跨來源、限流及逐項確認索引。
- Z10–Z12 以六支瀏覽器腳本驗證單項與新增收藏回歸、選擇器隔離、儲存與到貨連結、Q309、中英、1280／768／375、鍵盤、移除確認及焦點、44px 和水平溢出。截圖以整頁高度擷取。

#### 隔離 D1 實測

| 項數 | 儲存前讀取往返 | 儲存前陳述式／讀列 | 寫入 batch 陳述式／讀列／寫列 | 結果讀取往返／陳述式／讀列 | 單句最大綁定參數 | 寫入 batch 時間 |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 3 | 3／3 | 12／95／34 | 1／1／2 | 12 | 12.13 ms |
| 3 | 2 | 6／17 | 34／355／100 | 1／1／10 | 14 | 12.14 ms |
| 10 | 2 | 13／81 | 104／1431／324 | 1／1／31 | 56 | 20.84 ms |

多項成功路徑共 4 次 D1 往返，依序為收據讀取、驗證批次、寫入批次與結果讀取。D1 metadata 的列數包含批次觸發器及 SQL 子查詢，正式資料規模尚未量測。

#### 規格偏差與未決項目

- 已知驗收環境偏差為替代測試載入器。依 §14.7 第 10 點，原版 `tsx` 的全量測試尚未執行測試驗證，待 Claude 在主機重跑。提交前仍須取得全量零失敗結果及使用者截圖審閱。
- 範圍與格式依 §14.7。未執行建置、正式 D1 作業、對外請求、部署、提交或推送。交接記錄保存在本節。

### 14.7 Claude 審查修訂（2026-12-02，靜態閱讀，優先於上文）

對照 `purchase-entry.ts`、`relation-admin.ts`、`purchase-admin.ts`、`purchase-admin-api.ts`、`notbgg-admin-api.ts`、`bgg-d1-catalog.ts` 與 Migration 0008、0022 後的修訂：

1. **格式界線**：多項格式 `items` 必須 2～10 項；1 項或 11 項以上回 400 `INVALID_PURCHASE_INPUT`。單項一律走既有格式，雜湊內容須帶格式標記，兩種格式的同一冪等鍵視為不同內容（409 `IDEMPOTENCY_CONFLICT`）。
2. **讀取往返**：儲存前的驗證讀取全部放進**一個** `db.batch([...SELECT])`：每項遊戲解析（BGG 快取快照與可用條件、NotBGG）、既有收藏的範圍、封存、revision、`item_type`、預購狀態、`new` 項的既有收藏比對、重複採購、主項與各項間已存在的關係。成功路徑往返上限：冪等重播讀取 1＋驗證 batch 1＋寫入 batch 1＋結果讀取 1；失敗後分類可再多 1 次。`readSyncedBggGame` 無法併入 batch，因此**例外允許**在 `src/lib/bgg-d1-catalog.ts` 只為 `eligibleCache`、`gameFromCache` 加上 `export`，不得改其他內容。
3. **錯誤要能指出第幾項**：既有收藏與重複採購在批次寫入裡都是以 `request_hash` 為 NULL 的失敗呈現，多項混合時無法分辨。因此驗證讀取要先偵測兩者，並在寫入前直接回錯；batch 內的守衛保留，用來擋讀取後才發生的競態。守衛失敗時重跑一次驗證讀取來分類。`confirmExisting` 改為**每項各自一個**；`confirmDuplicate` 仍為整張訂單一個，錯誤沿用 `PurchaseDuplicateError` 並列出全部相關訂單。`EXISTING_COLLECTION_CONFIRM_REQUIRED` 要帶 `items`（從 0 起算的項目索引陣列）。為此**例外允許**在 `src/lib/purchase-admin-api.ts` 新增一個錯誤子類別的序列化，比照 `PurchaseDuplicateError`；其他回應逐字不變（介面契約：新增欄位，呼叫端只有登錄新購入頁）。
4. **關係寫入**：`relationInsert` 綁的是數字編號，不能直接重用。改在 `purchase-entry-items.ts` 新增陳述式，兩端都用本批各項的 token 子查詢（`v2_purchase_admin_commands.result_id`）解析。守衛要釘住兩端：`production`、未封存、`item_type` 與驗證讀取時相同。方向只看 `item_type`，用 `isRelationDirectionAllowed` 判斷，**不使用** `effectiveType` 的遊戲快取推定。`item_type` 為 `unknown` 的一端（新或既有）只能選沒有方向限制的類型：`standalone_related`、`same_series`、`integrates_with`。允許從 `relation-admin.ts` 匯出 `symmetric`（只加 `export`）。完成守衛不以「插入了幾列」判斷，而是檢查每一條要求的關係是否確實存在：有效、類型相同；對稱類型的反向也算。這是為了符合 Q305 的「已存在視為滿足」。`RELATION_CYCLE` 對應 409 `RELATION_STATE_CHANGED`。
5. **採購明細**：行號依畫面順序 1～n；`purchaseLineStatements` 以各項的收藏 token 為 `collectionKey`；`purchaseCountStatement` 數量為 n；重複採購的 `targets` 為全部非 `new` 項的收藏編號（訂單取消或已確認時為空）。0 元分攤合法（Migration 0008 `allocated_minor >= 0`、`unit_price_minor >= 0`）。
6. **D1 限制**（Cloudflare D1 Limits 頁，2026-12-02 查閱）：一次 `db.batch()` 對「每次呼叫的查詢數」只算 1 次，免費方案的 50 次不會因項數而超過。但批次內**每一句**仍受 100 個綁定參數、100 KB、整批 30 秒的限制。Z08 須另外記錄 1、3、10 項時單句最多的綁定參數數與整批執行時間。
7. **請求上限**（`adminRequestLimits`）：每個物件最多 32 個欄位、全部節點 5,000 個、深度 8、256 KB。Z09 須以 10 項、每個文字欄位都填到上限的請求實測通過，另以超過上限的請求確認回 413 或 400。
8. **允許修改清單補充**：`src/lib/bgg-d1-catalog.ts`（第 2 點，只加 export）、`src/lib/purchase-admin-api.ts`（第 3 點）。§14.3 的「不得修改 `bgg-*`」除這一點外仍然有效。
9. **截圖路徑澄清**（2026-12-02，使用者同意）：既有回歸腳本（`purchase-entry`、`purchase-arrival`、`collection-create` 等）照原設計輸出到 repo 外的新暫存目錄，使用各自固定的子目錄；這些截圖是用完即丟的證據，不複製進 repo，也不改腳本。「只能寫入 `docs/WF2C-screenshots/`」只適用於新腳本 `purchase-entry-items-browser.mjs` 要交給使用者看的截圖，可以先輸出到 repo 外再複製進去。
10. **測試環境**（2026-12-02，使用者同意）：`uv_os_get_passwd returned ENOMEM` 是 Codex 沙箱的環境問題，Claude 在本機以相同的 `tsx` 跑 `tests/purchase-entry.test.ts` 可以通過。遇到時先重試；仍失敗就照常實作，在 §14.6 註明「尚未執行測試驗證」，由 Claude 在本機用原 `tsx` 重跑全部驗證。提交前的驗收標準不變。

### 14.8 Claude 審查結果（2026-12-02，本機）

- **程式**：`purchase-entry-items.ts` 依 §14.7 實作。驗證讀取合併為 1 個 batch；既有收藏依項目索引回報；關係以 token 子查詢寫入，並有存在性守衛；同鍵跨格式衝突以第一項沿用單項 token 偵測。共用模組只有加 `export`、抽出重複採購的 SELECT，以及新增錯誤序列化。審查沒有發現需要退回的問題。
- **修正**：多項儲存後，「登錄到貨／查看採購／再登錄一筆」原本擠在第 2 項旁邊。在 `entry.astro` 讓項目清單獨占一列，截圖已更新。
- **原 `tsx` 全量測試**（`node --import tsx --test --test-concurrency=4`）：771 項，770 通過，1 失敗。失敗的是 `tests/p3-stage1/stage1.test.ts`：它需要 `P3_RUN_ROOT`，屬暫緩的 P3 隔離環境，與本命令無關，本命令也未修改該處。`d1-0023-review` 這次通過。
- **`astro check`**：0 錯誤、0 警告。
- **瀏覽器**：`purchase-entry-items`（修正前後各跑一次）、`purchase-entry` 通過。其他回歸腳本採用 Codex 的結果，Claude 沒有重跑。
- **觀察，不擋提交**：主遊戲有填分攤、其他項留空時，剩餘仍會加到主遊戲，所以實際分攤可能高於畫面上填的數字（符合 Q307，總覽列會顯示剩餘）。錯誤訊息後面附有錯誤碼，這和 WF2-A 相同。

