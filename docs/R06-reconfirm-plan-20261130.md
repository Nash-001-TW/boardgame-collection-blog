# R06 數量相同時的重新清點｜規劃與工作命令（2026-11-30，已採納並授權本機實作）

狀態：Q243～Q245 **已採納**（全採 A，DECISION_LOG R06-RECONFIRM-AUTH，2026-11-30）；本機實作**已授權**，不含提交、推送、部署。不需要 Migration，不改 API、寫入流程與判定規則；只改 R06 清點清單的按鈕行為與文字。

## 1. 問題

重新清點時，數量通常沒有變。現在「儲存」只在下列情況啟用：

- 這一列的數量改過；或
- 使用者**動過**清點日期欄，而且日期和這一列目前的清點日期不同。

日期欄預設已經是今天，所以想以今天的日期確認同一個數量，要先把日期改成別天再改回來。P0-B 規劃（`docs/R06-P0B-count-date-plan-20261126.md`）記載「主動改過日期後，數量沒變的列也可以儲存，等於用新日期重新確認同一個數量」，所以操作本身是允許的，只是入口不明顯。2026-11-30 的正式清點驗收也需要先說明這個步驟。

## 2. 決策 Q243～Q245（已採納，全採 A）

| 編號 | 問題 | A（建議） | B | 理由與代價 |
| --- | --- | --- | --- | --- |
| Q243 | 數量沒變時怎麼重新確認 | 已清點且清點日期與上方日期不同的列，按鈕直接可按，文字改為「再次確認」 | 維持停用，只在旁邊加提示「改過清點日期後可儲存」 | A 一步完成；不必再動日期欄。代價：清單上會有許多可按的按鈕，見 Q244 |
| Q244 | 誤按的防護 | 不跳確認視窗；「再次確認」用次要樣式，與「儲存」明顯不同 | 每次跳出確認視窗 | 清點 21 項要確認 21 次，B 太繁瑣。A 的代價：每次成功會留下永久的清點紀錄，不能刪除，該列與整盒的清點日期會改成上方日期；可以再清點更新，但舊紀錄會保留 |
| Q245 | 同一天、同數量 | 仍停用（沒有新資訊） | 允許再次確認 | A 避免重複紀錄；要更正數量仍可直接改數字 |

## 3. 行為（全採 A 時）

| 這一列的狀態 | 按鈕文字 | 可按 |
| --- | --- | --- |
| 未清點，數量空白 | 儲存 | 否 |
| 數量改過且有效 | 儲存 | 是 |
| 已清點、數量沒變、日期與上方日期不同 | 再次確認 | 是 |
| 已清點、數量沒變、日期與上方日期相同 | 儲存 | 否 |
| 已清點但清點日期未記錄、數量沒變 | 再次確認 | 是 |
| 不適用、儲存中、等待重試、需重新載入、日期無效 | 依目前規則 | 否 |

- 上方日期被改成較早的日期（補登）時，同樣顯示「再次確認」，送出的就是上方日期。
- 換副本、改日期、存檔成功、適用性切換後，文字與狀態立即更新。存檔成功後該列日期等於上方日期，按鈕回到停用的「儲存」。
- 「再次確認」不視為未儲存的變更；切換副本不會因此跳出捨棄提示。
- 按鈕文字改變時寬度固定，清點列高度與版面不得跳動；375 寬度不得水平溢出，觸控目標至少 44px。
- 英文為 “Confirm again”。
- 送出內容、請求鍵、重試與失敗處理完全不變。

## 4. 工作命令 `R06-RECONFIRM-20261130-01`（已授權本機實作）

執行者：Codex（本機、不連網）；Claude 審查並以原 `tsx` 重跑。

| 允許修改 | 範圍 |
| --- | --- |
| `src/lib/physical-component-admin-controller.ts` | 只限 `syncRow` 的啟用條件、按鈕文字與樣式切換、移除不再需要的 `dateEdited` |
| `src/components/admin/PhysicalComponentsPanel.astro`、`src/styles/admin-theme.css` | 只限按鈕文字屬性、固定寬度與次要樣式 |
| `tests/physical-quantity-browser.mjs`、`tests/admin-collection-detail-browser.mjs` | 可增；因 §3 而改變的既有斷言（例如等待「儲存」停用）逐條列出，其他斷言不變 |
| `docs/R06-RECONFIRM-screenshots/`、本文件 §6 | 截圖與回報 |

其他檔案都不得修改；超出範圍停下回報。

## 5. 驗收

| 編號 | 情境 |
| --- | --- |
| C01 | §3 表格每一列的文字與啟用狀態 |
| C02 | 已清點、數量相同，直接按「再次確認」：一次 POST、沒有額外 GET，清點日期與整盒完成日期更新，歷史新增一筆且前值正確 |
| C03 | 同一天再按：停用，不產生紀錄 |
| C04 | 改數量再改回、改日期再改回、無效日期、空白數量 |
| C05 | 換副本：各自的狀態；未改數量時不跳捨棄提示，改過時照舊 |
| C06 | 不適用、忙碌重試、逾時重播、版本衝突、儲存中：行為與文字不變 |
| C07 | 補登較早日期：可再次確認，完成日期依規則可往前 |
| C08 | 新增並清點（#36）與清單刷新後的新列 |
| C09 | 中英、1440／768／375：列高不變、無水平溢出、44px、鍵盤與 `role=status` |
| C10 | 回歸：`physical-quantity`（含照片模式）、`admin-collection-detail`、`sleeve-workflow`、`astro check` 維持 6 個既有錯誤、Node `physical-component-management`、`box-completion-events` |

截圖：1280／768／375 的「再次確認」列與「儲存」列並列、英文 1280 一張。使用者確認後才談提交。部署另行授權，不需 Migration，回退程式即可。

## 6. Codex 執行回報

2026-11-30（Asia/Taipei）｜R06-RECONFIRM-20261130-01 已實作，已在本機 Edge 與隔離資料驗證。

### 變更檔案

- 修改 `src/lib/physical-component-admin-controller.ts`。以伺服器實點與日期判斷再次確認，移除 `dateEdited`，由 `syncRow` 更新文字、樣式與啟用狀態。數量的 dirty 判斷沿用原式。
- 修改 `src/components/admin/PhysicalComponentsPanel.astro`。提供中英文字屬性，清點按鈕固定寬 142px、最小高 44px，次要樣式沿用 admin 按鈕與主題色。
- 修改 `tests/physical-quantity-browser.mjs`。新增再次確認、失敗狀態、刷新、雙語版面與鍵盤斷言。
- 更新本文件 §6，新增 [中文 1280](R06-RECONFIRM-screenshots/zh-1280.png)、[中文 768](R06-RECONFIRM-screenshots/zh-768.png)、[中文 375](R06-RECONFIRM-screenshots/zh-375.png)、[英文 1280](R06-RECONFIRM-screenshots/en-1280.png) 四張合成資料截圖。刪除檔案 0。

### 驗收結果

| 項目 | 結果 |
| --- | --- |
| C01 | 通過。涵蓋空白未清點、有效改量、不同日期、同日、無日期歷史實點（含 0）、不適用、鎖定及無效日期。 |
| C02 | 通過。未修改日期欄即以預設日期確認實點 0，送出 1 次 POST、0 次 GET。列與整盒日期更新，歷史只新增 1 筆，核對前實點、日期、狀態與版本。 |
| C03 | 通過。同日同量回到停用的「儲存」，再次點擊沒有送出請求或新增事件。 |
| C04 | 通過。修改及還原數量、修改及還原日期、無效日期與空白數量均切換至預期狀態。 |
| C05 | 通過。副本各自判定。有再次確認資格時直接切換，數量有改動時仍顯示捨棄提示。 |
| C06 | 通過。不適用、忙碌、逾時重試與重播、版本衝突及儲存中維持鎖定。既有 B09／B12／E19 和收藏詳情回歸核對原請求鍵、請求內容與失敗行為。 |
| C07 | 通過。補登 2026-01-02 後，整盒日期由本次預設日期前移到另一列的 2026-01-03。 |
| C08 | 通過。既有新增並清點及 B13 皆通過，刷新後的已清點與未清點新列立即得到正確的按鈕狀態。 |
| C09 | 通過。中英 1440／1280／768／375 驗證文字切換時按鈕與列尺寸等高、無水平溢出、觸控目標至少 44px、啟用文字對比至少 4.5:1、Enter 操作及 `role=status` polite。 |
| C10 | 瀏覽器四次執行全部通過，Node 27／27；Astro 靜態檢查維持 6 個既有錯誤。 |

**修改的既有斷言清單**：無。既有斷言全部保留，`admin-collection-detail-browser.mjs` 未編輯。

### 實際指令與輸出

PowerShell，所有瀏覽器測試都設定 `D1_A3_EDGE_LOCAL_TEST_MODE=1`。每次瀏覽器執行採新的 repo 外輸出路徑。

```powershell
$env:D1_A3_EDGE_LOCAL_TEST_MODE='1'
$regression='D:\temp\R06-regression-34fd73cc-9a22-4ee5-ac8f-72164d00edb9'
$shim=Join-Path $regression 'tsx.cjs'
node --import tsx --test tests/physical-component-management.test.ts tests/box-completion-events.test.ts
# 原載入 exit 1：uv_os_get_passwd ENOMEM，測試本體未開始。
node --require $shim --import tsx --test tests/physical-component-management.test.ts tests/box-completion-events.test.ts
# exit 0，tests 27，pass 27，fail 0。
node tests/physical-quantity-browser.mjs 'D:\temp\R06-quantity-17602812-9fcd-4675-93c0-e1b139b19de7'
# exit 0，原 15 個數量／適用性案例與清點、重試、刷新及本次新增案例通過。
node tests/physical-quantity-browser.mjs 'D:\temp\R06-photos-7f5a19d5-c6d2-40b6-b4f9-cf3a4428ee3e' --photos
# exit 0，照片 5 組 PASS，執行前路徑不存在。
node tests/admin-collection-detail-browser.mjs 'D:\temp\R06-detail-b8f95f95-38e1-4fda-803d-d6d44dfe989c'
# exit 0，Checks passed: 74。
node --require $shim --import tsx tests/sleeve-workflow-browser.mjs (Join-Path $regression 'sleeve')
# exit 0，卡套流程 5 組 PASS。
$env:ASTRO_TELEMETRY_DISABLED='1'
npm run astro -- check --noSync
# exit 1，408 檔、6 errors、0 warnings、28 hints。
git diff --check
# exit 0。
```

- `tsx.cjs` 僅在沙盒 `os.userInfo()` 回報 ENOMEM 時提供測試用替代值。清點與收藏詳情瀏覽器直接使用腳本內建的 esbuild 載入。Astro 使用 `--noSync` 避免啟動同步流程，診斷包括兩個 `root` 重複宣告、一個 D1 型別轉換及三個 Major03 回傳型別錯誤。
- Repo 外保留以上輸出目錄、Edge profiles、preload、`$regression/astro-check.log`、兩次最終清點重跑日誌（對應路徑加 `.log`），以及先前清點輸出 `D:\temp\R06-quantity-feea4c5f-80e4-4b26-921a-fee4449bad85`、`D:\temp\R06-quantity-bd7f270a-a19f-40bd-9c70-ceca9731b515`、`D:\temp\R06-quantity-a10a9dc0-8d1d-4acc-97d2-abcae5544054`。前兩輪在新增測試的歷史資料設置出錯，修正後通過。第三輪功能通過，目視發現手機截圖只拍到首列，最終調整取景並重跑。
- 本工作單的本機驗收無待測項目。截圖仍待使用者確認，原始 `tsx` 無 preload 重跑由 Claude 審查時執行。未執行 build、正式 D1、提交、推送或部署，交接記錄依 §4 集中於本節。
