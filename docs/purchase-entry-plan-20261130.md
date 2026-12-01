# 採購重複與入口整理｜規劃（2026-11-30，已採納）

狀態：Q249～Q255 **已採納**（全採 A，2026-11-30）；`PUR-20261130-01` **已部署**（`4cd00b3` → Worker `7378d49a`，2026-12-01）並經使用者正式登錄驗收通過（採購 #4）。起因：使用者實測時，同一盒桌遊（收藏 #266）出現兩筆採購。只做靜態閱讀與少量唯讀查詢。測試資料 #2、#3 的刪除另行處理（§7），與本規劃的實作授權分開。

## 1. 現況與原因

| 項目 | 現況 |
| --- | --- |
| 收藏表單填價格 | 新增或編輯收藏時填價格，就自動建立一筆採購、明細、取得紀錄與副本分攤（`collection-v2-management.ts`）。畫面沒有說明，也不檢查重複 |
| 自動採購的狀態 | 固定 `open`，`admin_managed=0` |
| 採購管理 | 對這種採購一律唯讀；沒有任何入口能改成已完成或取消，所以花費永遠不計入成本 |
| 採購管理手動新增 | 不檢查同一收藏是否已有採購 |
| 分攤 | 單一明細的採購，分攤可留 0 並存成已完成，只顯示「分攤尚未完成」 |
| 價格欄 | `type=number step=1`，游標停在欄位時滾輪會改變數字；#2 的 1099 推測因此少 1，無法證實 |
| 狀態文字 | 採購列表中文版直接顯示 `open`、`completed` |

#2（自動建立，1099，open，分攤到副本）與 #3（手動建立，1100，completed，分攤 0）因此同時存在。

## 2. 決策 Q249～Q255（已採納，全採 A）

| 編號 | 問題 | A（建議） | B | 理由與代價 |
| --- | --- | --- | --- | --- |
| Q249 | 收藏表單的價格、購買日期、幣別、購買來源 | 從收藏表單移除；儲存後提供「登錄採購」連結，帶入這筆收藏，採購只在採購管理建立 | 保留欄位，明確標示「會建立一筆採購」，並讓建立的採購可在採購管理編輯 | A 只有一個入口，不會再重複。代價：新增收藏後多一步。語言與版本欄位保留在收藏表單 |
| Q250 | 伺服器是否仍接受收藏表單的價格欄位 | 拒絕新建自動採購（明確錯誤碼）；既有自動採購仍可由舊路徑讀取，不再能新建 | 照舊接受 | A 避免舊分頁或其他入口再建立重複。會改 API 契約，呼叫端要一併列出 |
| Q251 | 採購管理新增或改明細時，同一收藏已有其他未取消的採購 | 顯示提醒並列出既有採購，勾選「確認是另一筆採購」才能儲存 | 直接阻擋 | 同一收藏分次購買（加購、補件）是合理情況，不能一律擋下。伺服器也要驗證勾選，不只靠畫面 |
| Q252 | 錯誤採購的處理 | 不做刪除；用「取消」，列表預設隱藏已取消，可切換顯示 | 提供刪除 | 取消保留紀錄，也不計入成本。代價：測試資料會留著 |
| Q253 | 單一明細的分攤 | 直接分攤且只有一筆明細時，預設帶入淨額，仍可修改 | 維持預設 0 | 避免已完成卻成本為 0。多筆明細維持現狀，不推算 |
| Q254 | 數字欄滾輪誤改 | 後台所有數字欄：有焦點時滾輪不改數字，改為捲動頁面；鍵盤上下鍵保留 | 只處理金額欄 | 清點數量、卡套張數也有同樣風險 |
| Q255 | 採購狀態文字 | 中文顯示「待處理／已付款／部分到貨／已完成／已取消」 | 維持英文代碼 | 只改顯示，資料值不變 |

## 3. 不在範圍

套組精靈（#31）、收藏套組（#32）、卡套採購、退款流程、歷史價格、正式資料轉換、合併既有採購。

## 4. 階段

| 階段 | 內容 | Migration |
| --- | --- | --- |
| P1 | Q249、Q250、Q253、Q255 | 不需要 |
| P2 | Q251、Q252、Q254 | 不需要 |

兩階段都需先給截圖，確認後才部署。

## 5. 影響的檔案（決策後再寫工作命令）

- `src/components/CollectionAdmin.astro`、`src/lib/collection-admin-controller.ts`、`src/lib/collection-v2-management.ts`、收藏 API。
- `src/pages/admin/purchases/index.astro`、`src/lib/purchase-admin.ts`、採購前端 controller、`CollectionPurchasesPanel.astro`。
- 後台共用前端（Q254）與相關 Node、瀏覽器測試。
- 實作前須列出所有送出 `priceMinor` 等欄位的呼叫端，並確認正式資料中沒有其他 `managed_order_id`。

## 6. 驗收重點

- 新增、編輯收藏不會產生採購；舊欄位送入時被拒絕且收藏不寫入一半。
- 同收藏第二筆採購：未勾選拒絕、勾選可存；並行與重送不重複。
- 取消的採購不計入成本與系列花費；顯示切換正確。
- 成本、系列花費、儀表板的既有數字不變。
- 滾輪不改數字，鍵盤、行動裝置輸入正常；中英、1280／768／375。

## 7. 測試資料 #2、#3 的刪除（已於 2026-11-30 台北 16:58 執行，DECISION_LOG PURCHASE-TEST-DELETE）

只刪這兩筆採購與其直接附屬資料，其他採購、收藏 #266 與副本 #5 不動：

| 資料 | 內容 |
| --- | --- |
| `v2_purchase_orders` | #2、#3 |
| `v2_purchase_order_lines` | 13、14 |
| `v2_purchase_allocations` | 13（#2，1099，副本 #5）、14（#3，0，收藏 #266） |
| `v2_acquisitions` | 1（副本 #5 的取得紀錄，連到明細 13） |
| `v2_collection_management` | 收藏 #266 的 `managed_order_id` 由 2 改為 NULL |

- 保留：建立 #3 的 2 筆操作收據（`v2_purchase_admin_commands`，觸發器禁止刪除，無害）。
- 每條語句都比對編號、金額、商家等內容，不符就不動；外鍵為 RESTRICT，順序錯誤會失敗。
- 隔離 Miniflare 預演（用正式程式建立相同編號的資料）：刪除後訂單 3→1、明細 6→4、分攤 6→4、取得 1→0，採購 #1 的訂單、明細、分攤與收藏、副本、事件完全不變，外鍵違反 0，重複執行 0 列，下一筆採購編號為 #4（不會重用）。

## 8. 工作命令 `PUR-20261130-01`（P1＋P2，已授權本機實作）

執行者：Codex（本機、不連網）；Claude 審查並以原 `tsx` 重跑。Q249～Q255 全採 A。不需要 Migration。

### 8.1 規格細節

1. **Q249／Q250 收藏表單與 API**
   - 表單移除價格、購買日期、購買來源、幣別欄位；語言與版本保留。新增或編輯成功後，收藏詳細頁顯示「登錄採購」連結 `/admin/purchases?new=1&collection=<id>`（沿用既有「新增採購（預填此收藏）」寫法）。
   - 伺服器：`priceMinor`、`purchaseDate`、`merchant` 任一非 null → `PURCHASE_ENTRY_MOVED`（400），整筆不寫入；`currency` 仍可接受但忽略（舊分頁固定會送）。
   - **先查冪等重播，再拒絕**：部署前已成功、回覆遺失的建立請求，重送仍要回原結果。
   - 編輯既有 `managed_order_id` 的收藏時，不再要求價格，也不更動該採購（正式環境目前 0 筆，仍須有測試）。
   - `COPY_REQUIRED` 只看語言與版本。
   - 單欄編輯（`patchFields`）、封存、換遊戲、副本入口行為不變。
2. **Q251 重複提醒**
   - 條件：其他**未取消**的採購，其明細指向同一收藏。下列情況檢查：新增採購；編輯時加入原本沒有的收藏；由「取消」改回其他狀態。本身存成「取消」時不檢查；同一張採購內的多筆明細不算。
   - 未勾選：409 `PURCHASE_DUPLICATE_CONFIRM_REQUIRED`，並回傳重複的採購（編號、日期、商家、金額、狀態）。勾選後送 `confirmDuplicate:true`。
   - 檢查必須在同一個 batch 內成立，兩個分頁同時新增時不可都在未確認下成功。
   - 請求摘要：只有 `confirmDuplicate` 為 true 時才納入，部署前的重播不受影響。
   - 畫面保留全部輸入，列出既有採購（可開新頁），勾選後才能再送。
3. **Q252 取消**：狀態已有「取消」，不新增刪除。列表預設不顯示取消的採購，提供「顯示已取消」切換（網址參數，分頁與篩選一併保留）；依狀態的金額彙總照舊列出取消金額。既有的唯讀採購照舊唯讀。
4. **Q253 分攤**：新增採購、只有一筆明細、分攤方式為手動或直接時，分攤金額跟著訂單淨額（含運費、稅費、費用、折扣、退款）自動填入；使用者手動改過、加第二筆明細或改為比例分攤後停止自動。編輯既有採購不自動改。淨額為負或無效時不填。
5. **Q254 滾輪**：後台共用版面，焦點在 `input[type=number]` 且滾輪發生在該欄時，先移除焦點，數字不變、頁面照常捲動；鍵盤與微調鈕不變。動態加入的欄位也適用。
6. **Q255 狀態文字**：沿用本頁既有的狀態名稱（未付款／待處理、已付款、部分收貨、完成、取消），列表與唯讀內容不再出現英文代碼；英文版用既有英文名稱。

### 8.2 允許修改

| 檔案 | 範圍 |
| --- | --- |
| `src/components/CollectionAdmin.astro`、`src/lib/collection-admin-controller.ts`、`src/lib/collection-v2-management.ts`、`src/lib/collection-admin-api.ts`（只限錯誤碼對應） | Q249、Q250 |
| `src/pages/admin/purchases/index.astro`、`src/components/admin/PurchaseLine.astro`、`src/lib/purchase-admin.ts`、`src/lib/purchase-admin-controller.ts`、`src/lib/purchase-admin-api.ts`（只限錯誤與回應） | Q251～Q253、Q255 |
| `src/layouts/AdminLayout.astro`、`src/lib/admin-shell-controller.ts` | 只限 Q254 |
| `src/components/admin/CollectionPurchasesPanel.astro`、`src/styles/admin-theme.css` | 必要時的連結與樣式 |
| 新增 `tests/purchase-entry.test.ts`、`docs/PUR-screenshots/`、本文件 §8.5 | 測試、截圖、回報 |
| 既有測試：`purchase-admin.test.ts`、`purchase-admin-browser.mjs`、`purchase-line-picker.test.ts`、`notbgg-collection.test.ts`、`notbgg-collection-browser.cjs`、`notbgg-link.test.ts`、`notbgg-link-browser.cjs`、`collection-field-patch.test.ts`、`d1-0023-review.test.ts`、`admin-collection-detail-browser.mjs`、`admin-dashboard*.`、`admin-shell-browser.mjs`、`r10-preflight-audit.test.ts`、`series-spending.test.ts` | 只准因 Q249～Q255 改變的資料準備與斷言，逐條列出；若測試只是借用自動採購來準備資料，改用採購服務建立，不得刪掉原本要驗證的成本斷言 |

不得修改：`series-spending.ts`、`admin-dashboard-summary.ts`、Migration、授權／middleware、公開端、`wrangler.json`、依賴。超出範圍停下回報。`scripts/validate-release-artifacts.mjs` 若受影響，只回報不改。

### 8.3 驗收

| 編號 | 情境 |
| --- | --- |
| U01 | 新增／編輯收藏：無價格欄位，不產生採購、明細、取得、分攤；有「登錄採購」連結 |
| U02 | 舊欄位送入：400 且零寫入；只送 `currency` 可成功；部署前成功的請求重播回原結果 |
| U03 | 既有 `managed_order_id` 的收藏可編輯，採購不變 |
| U04 | 重複：新增未確認 409、確認後成功、已取消者不算、同單多明細不算、編輯未加新收藏不算、恢復取消要檢查 |
| U05 | 重複並行（隔離 Miniflare D1）：兩個未確認請求最多一筆成功；重送重播、同鍵不同內容拒絕 |
| U06 | 取消：不計入收藏成本、系列花費、儀表板已付款金額；列表切換與分頁、篩選保留 |
| U07 | 單一明細自動帶入、手動改過後不覆蓋、第二筆明細停止、比例分攤不受影響、含運費與折扣、負淨額 |
| U08 | 滾輪：數字不變且頁面可捲動；鍵盤與微調鈕仍可用；動態明細；未聚焦欄位不受影響 |
| U09 | 狀態文字中英；畫面沒有 `open`、`completed` 等代碼（`option value` 除外） |
| U10 | 既有：採購 revision、`PURCHASE_READ_ONLY`、最大餘數分攤、收藏選擇器、系列花費、儀表板數字 |
| U11 | 中英、1280／768／375、鍵盤、44px、`role=status`，無水平溢出 |

Node（原 `tsx` 由 Claude 重跑）、相關瀏覽器、`astro check` 恰 6 個既有錯誤。`npm run build` 由 Claude 執行。截圖：收藏表單、採購新增（自動帶入）、重複提醒、列表含「顯示已取消」，1280／375，英文 1280 一組。

### 8.4 限制

不連網、不碰正式 D1、不提交、不推送、不部署；不用 worktree、`reset`、`clean`、`stash`；不讀 `.env`、`.dev.vars`、`backups/`、`*.sql` 備份。使用者確認截圖後才談提交。

### 8.5 Codex 執行回報

#### 2026-11-30（Asia/Taipei）｜Codex 中斷，Claude 接續審查：本機通過（未提交）

Codex 完成程式、測試與截圖後，因用量上限在寫回報前中斷（台北 17:17），本節由 Claude 依差異與重跑結果填寫。

- 變更檔案均在 §8.2 範圍內；`PurchaseLine.astro`、`CollectionPurchasesPanel.astro`、`AdminLayout.astro`、`collection-admin-api.ts`、`admin-theme.css` 未改。新增 `tests/purchase-entry.test.ts`、`docs/PUR-screenshots/`（14 張，Claude 重跑後更新）。
- Claude 修正：採購版本不符的錯誤碼還原為既有的 `PURCHASE_READ_ONLY`（Codex 改成 `PURCHASE_STATE_CHANGED`，超出規格）；還原收藏表單被改寫的卡套說明文字，只調整採購那一句；「顯示已取消」高度補到 44px。
- 既有測試調整：`collection-field-patch`、`d1-0023-review`、`notbgg-collection`、`notbgg-link`（含兩支 `.cjs`）改用採購服務或歷史資料準備採購；`notbgg-collection` 的回滾案例改為在副本寫入注入失敗；`purchase-admin` 補 `confirmDuplicate`；`purchase-admin-browser`、`series-spending` 增加案例。

| 編號 | 結果 |
| --- | --- |
| U01～U03 | 通過（隔離 D1 與瀏覽器；零寫入以 9 張表快照比對） |
| U04～U05 | 通過（隔離 D1：兩個未確認請求恰一筆成功、重播、同鍵不同內容拒絕、恢復取消要確認、編輯加入新收藏要確認） |
| U06 | 通過（成本、系列花費、儀表板與列表切換、分頁、篩選） |
| U07～U08 | 通過（瀏覽器） |
| U09～U11 | 通過（中英、1280／375、44px、`role=status`、無水平溢出） |

- 原 `tsx`：15 個 Node 檔，除 `notbgg-link` 1 項既有失敗外全部通過；修正後重跑受影響 5 檔通過。瀏覽器 `purchase-admin`、`admin-collection-detail`（74）、`admin-dashboard`（7）、`admin-shell`（9）通過；`astro check` 6 個既有錯誤；`npm run build` 通過。
- 未執行：`notbgg-collection-browser.cjs`、`notbgg-link-browser.cjs`（需要未安裝的 playwright）；768 寬的截圖未另存。
