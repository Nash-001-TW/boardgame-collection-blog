# 測試穩定性（CURRENT_TASK #48 (5)、#49）（2026-12-04，候選）

狀態：工作命令 `TEST-20261204-01`（§3）**已授權本機實作**（2026-12-04，DECISION_LOG TEST-20261204-01）。只做靜態閱讀。只改測試檔，不改網站程式、API、Schema 與資料，不需要部署。

## 1. 現況核對（2026-12-04，靜態閱讀）

| # | 現象 | 程式位置與推測原因 |
| --- | --- | --- |
| #49 | `tests/d1-0023-review.test.ts` 時好時壞：兩個 `confirmedAt` 時間戳差 1 秒（12-01 預設並行三輪 2／3 失敗；12-02 單獨重跑 4 次 3 次通過；12-03 全量 798 項唯一失敗） | 第 317 行 `assert.deepEqual(await exercise(database(t, smallSeed)), await exercise(database(t, smallSeed, true)))`：同一套操作先後在兩個資料庫各跑一次，回傳值含寫入當下的系統時間。兩次執行跨過秒的邊界時，時間欄位不同，整個 `deepEqual` 失敗。機器越忙，跨秒機率越高。**推測**，需 Codex 以實際失敗輸出確認是哪些欄位 |
| #48 (5) | `tests/counting-mode-browser.mjs`（WF3-B 瀏覽器腳本）偶爾 `Timed out: game 900001` | 第 57～64 行 `until()` 最多輪詢 220 次、每次 75ms，上限約 16.5 秒；第 166 行等候遊戲搜尋結果。12-03 首次執行時前兩次逾時、第三次通過（docs/workflow-batch3-plan-20261202.md 第 472 行）。搜尋要經過輸入延遲與本機回環伺服器的頁面算繪，忙碌時可能超過 16 秒 |

另有 5 支瀏覽器腳本使用相同寫法的 `until()`，本命令不處理，除非 §3.5 回報發現同樣問題。

## 2. 處理原則

1. **不改網站程式**：問題在測試的比對與等候方式，不在產品行為。不得為了讓測試穩定而改 `src/`。
2. **不削弱斷言**：#49 只排除「寫入當下的系統時間」造成的差異，其他欄位仍要完全相同；時間欄位本身改為檢查格式與合理範圍。不得刪除或跳過第 317 行的比對。
3. **#48 (5) 先拉長等候，再看是否需要更多**：改成以截止時間計算的等候（例如 45 秒），逾時訊息附上最後一次的頁面狀態，方便下次判斷。

## 3. 工作命令 `TEST-20261204-01`（已授權本機實作，2026-12-04）

執行者：Codex（本機、不連網）；Claude 審查並以原 `tsx` 重跑。

### 3.1 規格

1. **#49 確認原因**：先在本機重現（例如對 `d1-0023-review` 以 `--test-concurrency=4` 或迴圈重跑），記下失敗時 `deepEqual` 差異的欄位路徑。若差異不是時間欄位，停下來在 §3.5 回報，不要修改。
2. **#49 修正**：在第 317 行的比對前，用一個小函式把兩邊結果中「寫入當下的系統時間」欄位取出，換成固定的占位值後再 `deepEqual`。被取出的每個值都要：
   - 是可解析的時間（與該欄位現有格式相同）；
   - 落在該次 `exercise()` 開始前到結束後的範圍內。
   函式只認明確列出的欄位名稱（依第 1 點查到的結果），不得用「名稱含 `At` 就略過」這類寬鬆規則。使用者輸入的日期（例如清點日期）不得被排除。
3. **#48 (5)**：`counting-mode-browser.mjs` 的 `until()` 改為以截止時間計算，預設上限 45 秒，輪詢間隔維持 75ms。逾時錯誤訊息附上標籤與最後一次的結果（例如搜尋結果區的文字或按鈕數），長度截到 300 字以內。其他等候點的行為不變。

### 3.2 允許修改

| 檔案 | 範圍 |
| --- | --- |
| `tests/d1-0023-review.test.ts` | 第 1、2 點；只動第 317 行的比對與新增的輔助函式 |
| `tests/counting-mode-browser.mjs` | 第 3 點；只動 `until()` |
| 本文件 §3.5 | 回報 |

不得修改：`src/` 全部、Migration、其他測試檔、測試資料（`smallSeed` 等）、`package.json`、依賴、`wrangler.json`。

### 3.3 驗收

| 編號 | 情境 |
| --- | --- |
| T01 | §3.5 記錄 #49 實際失敗時的差異欄位（修正前），確認是時間欄位 |
| T02 | `d1-0023-review` 以 `--test-concurrency=4` 連跑 10 次全部通過 |
| T03 | 故意改動一個非時間欄位（只在本機暫時改，不留下），第 317 行的比對仍會失敗；之後還原 |
| T04 | 時間欄位格式錯誤或超出範圍時，輔助函式會讓測試失敗（可用暫時改動驗證，不留下） |
| T05 | `counting-mode-browser.mjs` 連跑 3 次全部通過；逾時訊息格式以暫時把上限設很小驗證一次，不留下 |

基準：Node `--test-concurrency=4` 0 失敗（`p3-stage1` 照舊排除；`public-read-budget` 的 ECONNRESET 是另一個已知問題，失敗時單獨重跑確認），`astro check` 0 錯誤。不需要截圖。

### 3.4 限制

不連網、不碰正式 D1、不提交、不推送、不部署；不用 worktree、`reset`、`checkout --`、`clean`、`stash`；不讀 `.env`、`.dev.vars`、`backups/`、`*.sql` 備份；不跑 `npm run build`。沙箱無法執行 `tsx` 時先重試；仍失敗就照常實作，並在 §3.5 註明「尚未執行測試驗證」，由 Claude 在本機重跑。

### 3.5 Codex 執行回報

執行日期：2026-12-04（Asia/Taipei）。已依 TEST-20261204-01 完成本機實作。

| 異動 | 檔案 | 摘要 |
| --- | --- | --- |
| 修改 | `tests/d1-0023-review.test.ts` | 各自量測兩次 `exercise()` 的區間。驗證兩筆確認時間都是區間內的整數 Unix 秒後，以固定值取代，再對完整結果執行 `deepEqual`，包含使用者輸入的 `countedOn`。 |
| 修改 | `tests/counting-mode-browser.mjs` | `until()` 使用 45 秒截止時間與 75 ms 輪詢間隔。逾時訊息包含標籤與最後結果，整則限制 300 字。 |
| 修改 | `docs/test-stability-20261204.md` §3.5 | 記錄本次異動和驗收證據。 |

| 驗收 | 結果 |
| --- | --- |
| T01 | 已驗證。修正前第 1 輪重現原始第 317 行的 `deepEqual` 失敗。差異只有 `results[3].box.confirmedAt`（首次清點）與 `results[4].box.confirmedAt`（更新清點）。兩欄在 0022／0023 分別為 `1796353867`／`1796353868`，相差一秒，對應服務寫入當下的系統時間。 |
| T02 | 已驗證。最終版本以 `--test-concurrency=4` 連跑 10 輪，每輪 6 項通過。原 `tsx` 路徑尚未執行測試驗證，載入階段受沙箱限制。 |
| T03 | 已驗證。暫時將候選結果的 `collection.collectionId` 從 3 改成 4，`deepEqual` 如預期失敗。 |
| T04 | 已驗證。分別注入字串 `invalid` 與早於該次開始一秒的整數時間，格式斷言與區間斷言各自如預期失敗。 |
| T05 | 未達連續三輪通過。第一組通過前兩輪，第三輪在 `game 900001` 逾時，最後結果 `false`。第二組第一輪通過，第二輪在 `verifyControl()` 讀到 `not_required`，預期為 `required`。第三組第一輪在 `Edge debug port` 逾時，最後結果 `0`。第四組第一輪在 `game 900001` 再次逾時，最後結果 `false`。250 ms 故障注入已驗證 `Timed out: Edge debug port; last result: 0`，獨立驗證也確認 300 字上限與未完成輪詢的逾時。 |

原始命令 `node --import tsx --test --test-concurrency=4 tests/d1-0023-review.test.ts` 執行兩次，均因沙箱的 `uv_os_get_passwd` 回傳 `ENOMEM` 而未進入測試。改用 Node v24.21.0 的原生 TypeScript 執行。T01、T02 執行 `node --import=data:text/javascript,<模組解析預載> --disable-warning=ExperimentalWarning --experimental-transform-types --test --test-concurrency=4 tests/d1-0023-review.test.ts`，預載只補足無副檔名的相對 TypeScript 匯入。T03、T04 在相同命令加上 `--test-name-pattern="R06 and v2 service results"`，由預載在記憶體注入變更。

T05 執行 `node --import=data:text/javascript,<瀏覽器預載> tests/counting-mode-browser.mjs`，使用本機回環服務與記憶體 SQLite，並將截圖導向暫存目錄。用同一預載在記憶體將上限縮成 250 ms，另以 `node --import=data:text/javascript,<直到截止時間的驗證程式> -e ""` 擷取原函式，檢查最後結果、300 字上限、未完成輪詢的逾時，以及成功值。T03、T04、T05 的故障注入於程序結束後消失，工作樹內沒有暫時改動。

基準檢查：`npm run astro -- check --noSync` 重新執行後檢查 452 個檔案，0 錯誤、0 警告、31 個提示。`--noSync` 略過 Astro 同步步驟。全量 Node 基準排除 `p3-stage1` 後，以相同原生 TypeScript 預載和 `--test --test-concurrency=4` 執行 90 個測試檔。首輪未在等待期間回報結果，已中止。第二輪加上 `--test-timeout=120000 --test-force-exit --test-reporter=tap`，觀察到 F1 與 E08 逾時，以及 E09／E10／E11、E14 的 `fetch failed`，已中止，未取得全量彙總，基準未達 0 失敗。暫存截圖目錄留在工作樹外，清理指令遭沙箱拒絕。

### 3.6 Claude 審查（2026-12-04 Asia/Taipei，本機以原 `tsx` 重跑）

- **#49：通過。** 差異確認為 `results[3].box.confirmedAt`、`results[4].box.confirmedAt`（寫入當下的 Unix 秒），修正只取代這兩個欄位，其他欄位（含 `countedOn`）仍完整比對；T03、T04 證明斷言沒有變弱。Claude 以 `node --import tsx --test --test-concurrency=4 tests/d1-0023-review.test.ts` 連跑 10 次，10／10 通過（每次 6 項）。
- **#48 (5)：未解決，原因不是等候太短。** `until()` 改為 45 秒後，Claude 連跑 3 次全部失敗，都在第 212 行 `selectGame(900001)`（zh-TW 768 那一輪）逾時，`last result: false`，搜尋結果始終沒有出現。
  - 原因（已用探針驗證）：購入頁與新增收藏頁的 `run()` 在 `busy` 時直接忽略新動作（`purchase-entry-controller.ts` 第 55～56 行；新增收藏頁同樣寫法）。測試在前一次選擇遊戲的後續查詢還沒結束時就按「搜尋」，這次點擊被忽略，之後等多久都不會有結果。1280 那一輪有截圖拖慢節奏所以通過；768 沒有截圖，速度較快就撞上。機器越快越容易失敗。
  - 探針：暫時複製一份腳本，把 `selectGame()` 改成「結果還沒出現就再按一次搜尋」，連跑 2 次都通過。探針檔已刪除，`docs/WF3B-screenshots` 已還原，工作樹沒有留下暫時改動。
  - 修正需要改 `selectGame()`，超出 §3.2「只動 `until()`」的範圍，待使用者決定。
- `until()` 的 45 秒截止與逾時訊息本身沒有問題，逾時訊息也幫助定位了這次的原因。
- Codex 的全量 Node 基準因沙箱限制（`uv_os_get_passwd`、Edge 除錯埠、`fetch failed`）沒有跑完；Claude 尚未執行全量基準。

### 3.7 擴大範圍後的修正（2026-12-04 Asia/Taipei，使用者授權「擴大範圍，你直接修」，Claude 實作）

- 授權：DECISION_LOG `TEST-20261204-01-EXT`，允許修改 `tests/counting-mode-browser.mjs` 的 `selectGame()`；仍不改 `src/`。
- 修正：`selectGame()` 先清空舊的搜尋結果（避免前一次搜尋留下的同一個遊戲讓等候直接成立），再用 `until()` 輪詢；結果還沒出現時，最多每秒重按一次「搜尋」，直到該遊戲的結果出現才點選。頁面忙碌時被忽略的點擊因此會被補送。
- 驗證：Claude 以 `node tests/counting-mode-browser.mjs` 連跑 3 次，3／3 通過（72、73、56 秒）；修正前同一台機器 3／3 失敗。`docs/WF3B-screenshots` 每次執行後還原為原本的檔案。
- 全量基準（Claude，原 `tsx`）：90 個測試檔（排除 `p3-stage1`），`--test-concurrency=4`，811 項中 805 通過、6 失敗。6 項全是 Miniflare 本機 D1 在並行下的 `fetch failed`／`ECONNRESET`（`notbgg-repository`、`public-read-budget`、`purchase-arrival`、`purchase-entry-items`、`purchase-entry`），與本命令無關；這 5 個檔以 `--test-concurrency=1` 單獨重跑全部通過（21、1、8、7、1 項）。`astro check` 0 errors、0 warnings。
- 狀態：#49、#48 (5) 已實作、已驗證（本機）；使用者授權本機提交（2026-12-04）；未推送（只改測試，不需部署）。TEST-20261204-01 結案。
- 遺留：Miniflare 測試在並行下的 `ECONNRESET` 仍是既有技術債（原本只記 `public-read-budget`，這次另有 4 個檔出現同樣錯誤）。
