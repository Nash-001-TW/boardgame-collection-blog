# 既有失敗測試與型別錯誤清理（#43＋#15）｜調查與規劃（2026-12-01，已採納）

狀態：Q256～Q262 **已採納**（全採 A，DECISION_LOG TEST-CLEANUP-AUTH，2026-12-01）；本機實作**已授權**（§6），不含提交、推送、部署。調查時Claude 以原 `tsx` 執行全部 80 個 Node 測試檔：76 個在工作樹（其中 1 個昨日已另跑的 `public-read-budget` 這次略過不重跑），會寫檔的 `bgg-static-alias`、`relation-import-engine` 在 repo 外的副本執行。沒有修改任何測試或產品程式。

## 1. 結果

| 測試 | 失敗 | 原因 | 判定 |
| --- | ---: | --- | --- |
| `migration-0026` | 2 | 寫死只有 26 個 Migration，且依序套用會連 0027 以後一起套 | 測試過時 |
| `notbgg-repository` | 1（＋父測試） | 拿 0014 當時的 v2 表結構，和套完全部 Migration 後比對；後續 Migration 本來就會改表 | 測試過時 |
| `notbgg-link` | 1 | 假設遊戲頁由 Worker 直接送靜態檔，並在 Worker 層回 503；現在由即時頁面處理，測試用的假頁面不查 D1 | 測試過時 |
| `notbgg-public` | 1 | 要求遊戲頁有 `getStaticPaths`；現在是即時頁面 | 測試過時 |
| `catalog-initial-count` | 4（＋父測試） | 找舊目錄的結果文字，每頁 24 筆；現在每頁 20 筆 | 測試過時 |
| `game-content-render` | 2 | 卡套與關聯區塊已移到即時區塊，舊文字與縮圖不在此元件 | 測試過時 |
| `bgg-static-alias` | 4（＋父測試） | 同 `notbgg-link`，另外執行時會改寫 `docs/d7a-local-evidence.json` | 測試過時；見 §2 |
| `collection-picker-browser.mjs` | 逾時 | 測舊的 R06 收藏選擇頁 | 推定過時，改寫前須確認 |

- 其餘 Node 檔全部通過。瀏覽器 `.mjs` 除上列外都已通過（今天與昨天分批執行）。
- 13 支 `.cjs` 瀏覽器腳本需要 `playwright`，未安裝，沒有執行。
- `game-content-render` 的失敗**會遮住後面的惡意內容防護斷言**。Claude 在副本移除過時那一句後重跑，防護斷言全部通過，沒有安全問題。

## 2. 需要判斷的行為

NotBGG 是主身份時，舊網址別名（例如 `/games/santorini/index.html`）原本一次轉到 NotBGG 頁，現在會先轉到 `/games/santorini`，再轉到 NotBGG 頁（兩次 307）。最後目的地相同。正式環境目前是否有這種主身份沒有查。

另外，不存在的 `.html` 網址現在會先查一次 D1 才回 404，不再是零讀取。

## 3. `astro check` 的 6 個錯誤

| 檔案 | 數量 | 原因 |
| --- | ---: | --- |
| `src/lib/collection-copies-controller.ts`、`src/lib/sleeve-admin-controller.ts` | 2 | 檔案沒有 import／export，被視為全域腳本，`root` 重複宣告 |
| `tests/shared-quantity-commit.test.ts` | 1 | 模擬物件轉型需先轉 `unknown` |
| `tests/major03-d1/worker.ts` | 3 | 回傳型別含選填欄位，和 `Record<string, boolean>` 不符；屬於已延後的歷史探針 |

## 4. 決策 Q256～Q262（已採納，全採 A）

| 編號 | 問題 | A（建議） | B | 理由 |
| --- | --- | --- | --- | --- |
| Q256 | 過時測試怎麼處理 | 依現行架構改寫，保留原本要保護的意圖；只有已被其他測試完整涵蓋時才移除，並逐條列出對應測試 | 直接刪除 | 503／404 區分、隱私、惡意內容等意圖仍有價值 |
| Q257 | `bgg-static-alias` 改寫 docs | 不再寫入 `docs/`，只斷言 | 維持並手動還原 | 測試不應改動文件 |
| Q258 | 別名兩次轉址 | 接受，測試改為「最終目的地正確、最多兩次、皆為 307」 | 修成一次轉址 | 目的地正確、影響小；B 會改 Worker 路由 |
| Q259 | Major03 的 3 個型別錯誤 | 只補型別，不改執行內容 | 排除檢查 | 排除會讓其他檔案的錯誤也看不到 |
| Q260 | 13 支 `.cjs` | 先標示為歷史腳本、不執行；日後需要時再改成 `.mjs` | 安裝 playwright | 安裝會新增依賴 |
| Q261 | `collection-picker-browser` | 先查明現行頁面，再決定改寫或標示為歷史 | 刪除 | 避免誤刪仍有用的驗收 |
| Q262 | 兩個 controller | 加 `export {}` 讓檔案成為模組 | 改名變數 | 不影響執行 |

## 5. 完成標準

- 全部 Node 測試 0 失敗，`astro check` 0 錯誤。
- 產品程式只允許 §3 兩個 controller 各加一行；其他只動測試。
- 測試執行後 `git status` 沒有新變更。
- 每個改寫的測試都要先證明：故意破壞它保護的行為時會失敗（Codex 在回報列出方法與結果，破壞只在 repo 外副本進行）。
- 之後審查以「0 失敗、0 錯誤」為基準。

工作命令在決策後撰寫，預計交 Codex 本機實作，Claude 審查。不需部署；若加了 controller 那兩行，會隨下次部署上線。

## 6. 工作命令 `TEST-20261201-01`（已授權本機實作）

執行者：Codex（本機、不連網）；Claude 審查並以原 `tsx` 重跑。Q256～Q262 全採 A。

### 6.1 允許修改

| 檔案 | 範圍 |
| --- | --- |
| `src/lib/collection-copies-controller.ts`、`src/lib/sleeve-admin-controller.ts` | 只加一行 `export {};` |
| `tests/migration-0026.test.ts` | 只取 0001～0026；原斷言不變 |
| `tests/notbgg-repository.test.ts` | 結構比對只套到 0014；其後仍需要完整 Schema 的子測試照舊套用全部 |
| `tests/notbgg-link.test.ts`、`tests/notbgg-public.test.ts`、`tests/bgg-static-alias.test.ts` | 依即時頁面架構改寫，保留 503／404 區分、轉址、canonical、隱私意圖；`bgg-static-alias` 不得寫入 `docs/`；別名為最終目的地正確、最多兩次、皆 307、不循環 |
| `tests/catalog-initial-count.test.ts` | 依現行公開列表（每頁 20、總數、篩選、搜尋無結果、中英） |
| `tests/game-content-render.test.ts` | 移除已搬走區塊的舊文字；惡意內容斷言全部保留，並移到不會被其他斷言遮住的獨立測試；關聯縮圖保留尺寸的意圖移到現行關聯區塊驗證，若已被其他測試涵蓋則註明 |
| `tests/collection-picker-browser.mjs` | 先查明現行頁面與 `docs/R06-collection-picker-20261124.md`；仍有等價功能就改寫，否則在檔頭標示歷史並以明確訊息結束（非 0 不得偽裝成功） |
| `tests/shared-quantity-commit.test.ts`、`tests/major03-d1/worker.ts` | 只改型別，不改執行內容 |
| `tests/README.md`（新增） | 說明 Node、`.mjs` 執行方式，並列出 13 支 `.cjs` 為需要 playwright 的歷史腳本 |
| 本文件 §6.3 | 回報 |

不得修改其他檔案、不得刪除測試檔、不得用 `skip`／`todo`／`any`／`ts-ignore` 掩蓋。發現疑似產品缺陷時停下該項並回報，不改產品程式。

### 6.2 驗收

- 全部 `tests/*.test.ts` 0 失敗（`bgg-static-alias` 需要 `dist`，可在 repo 外副本執行；工作樹執行也不得產生變更）。
- `astro check` 0 錯誤、0 警告。
- 每個改寫的測試都做一次反向驗證：在 repo 外副本故意破壞它保護的行為，證明會失敗，列出破壞方式與結果。
- 受影響的 controller：`admin-collection-detail-browser`、`sleeve-workflow-browser`、`purchase-admin-browser` 通過。
- `git status` 在執行全部測試後只有本命令的變更。

限制：不連網、不碰正式 D1、不提交、不推送、不部署；不用 worktree、`reset`、`checkout --`、`clean`、`stash`；不讀 `.env`、`.dev.vars`、`backups/`、`*.sql` 備份（`migrations/` 除外）、`src/data/*.bak`；不改依賴；不跑 `npm run build`。

### 6.3 Codex 執行回報

2026-12-01（Asia/Taipei）｜**已實作** §6.1。**已驗證**下列項目，Node 全綠驗收仍有一項疑似產品問題。產品程式只有兩支 controller 各增加一行 `export {};`。

#### 變更與反向驗證

反向驗證在 repo 外副本執行，逐項復原破壞。以下 Node 反向驗證都以退出碼 1 結束，並觸發表列斷言。

| 檔案 | 原意圖與新做法 | 反向驗證及實際結果 |
| --- | --- | --- |
| `tests/migration-0026.test.ts` | 保護 0026 的日期、generation、適用性、卡套帳本及升級完整性。只取 0001～0026，保留兩種遷移順序與原斷言。 | 關掉第一個 `COUNT_DATE_INVALID` 觸發器的拒絕動作。兩種順序都回報缺少預期例外。 |
| `tests/notbgg-repository.test.ts` | 保護 0014 加入 NotBGG 時既有 V2 表不變，並驗證現行 repository 的 FK、併發及交易。以獨立 0014 D1 比對 schema，主 fixture 照常套用完整 0001～0029。 | 在 0014 對 `v2_games` 增加測試欄位。schema 深度比對立即失敗。 |
| `tests/notbgg-link.test.ts` | 保護身分切換、暫時轉址、絕對 canonical、隱私與錯誤區分。以既有 dist 的真實即時 HTTP 取代假靜態頁，驗證中英 503／404、307 與查詢字串、單一 canonical、切換和撤銷。原先假靜態頁的身分標籤由同檔確認後的雙 ID 投影斷言涵蓋。 | 在副本 dist 將 BGG 路由的故障狀態從 503 改為 404。立即出現 `404 !== 503`。 |
| `tests/notbgg-public.test.ts` | 保護公開目錄參數及詳情路由策略，保留 DTO 白名單、封存可見性與私有欄位斷言。中英 slug 改檢查 `prerender=false` 並呼叫 `publicBggRoute`。 | 將中文 slug 切回 `prerender=true`。即時路由斷言失敗。 |
| `tests/bgg-static-alias.test.ts` | 保護中英舊別名、可逆連結、GET／HEAD、canonical、快取與資產隔離。逐跳檢查同源、保留查詢、最多兩次 307、無循環及最終目的地。無 schema 時沿別名驗證即時頁 503。不存在的 .html 仍回 404，容許一次 D1 讀取。測試移除原本的 docs 寫入。 | 在副本 dist 將 Worker 別名 307 改為 308。首個 alias 斷言和後續多組 GET／HEAD 都拒絕 308。 |
| `tests/catalog-initial-count.test.ts` | 保護 SSR 即見完整總數與本頁筆數。用現行標記檢查中英總數 815、每頁 20、同語系相鄰頁不重複、分頁連結、配件篩選與搜尋無結果。 | 將副本 dist 的目錄 SQL 上限改為 19。中英分頁都在筆數斷言回報 `19 !== 20`。 |
| `tests/game-content-render.test.ts` | 保護缺封面和無效數值、惡意描述、延遲載入大封面、關聯縮圖尺寸。移除舊卡套文字，把描述防護分成獨立測試，並在即時關聯元件及 controller 檢查 42×55 與 lazy／async。 | 改掉缺封面文字、保留惡意 script 文字、把大封面的 `data-src` 改成 `src`、把即時關聯圖片改為 0 寬。四個指定測試各自失敗，描述案例命中 `window.bad=1` 禁止斷言。 |
| `tests/collection-picker-browser.mjs` | R06 舊測試保護專用選擇器的搜尋、雙查去重、分頁及錯誤顯示。依 R06 文件和現行頁面，舊入口轉到 R02 或指定收藏的 Components 分頁，專用選擇器已退役。保留歷史腳本並在執行入口印明確訊息、退出 1。 | 副本將歷史入口退出碼改為 0，外部檢查判定退役契約不符。副本原版退出 1，訊息符合。 |
| `tests/shared-quantity-commit.test.ts`、`tests/major03-d1/worker.ts` | 前者保護遺失寫入回應後的狀態恢復，補上模擬 statement 的 `unknown` 轉型。後者沿用既有探針案例，只以實際回傳型別聯集標註。 | 副本恢復原標註，`astro check` 重現 TS2352 一項與 TS2322 三項。 |
| `src/lib/collection-copies-controller.ts`、`src/lib/sleeve-admin-controller.ts` | 各加一行 `export {};`，使各自的 `root` 留在模組範圍。 | 副本移除兩行後，`astro check` 重現 TS2451 兩項。 |
| `tests/README.md` | 新增 Node／Edge 執行說明，列出 13 支需 Playwright 的歷史 `.cjs`。 | 文件。 |
| 本文件 §6.3 | 填入實作及驗收證據。 | 文件。 |

沒有刪除檔案。全套測試結束後的 `git status --short` 只有工作單變更和原有的 `DECISION_LOG.md`、`HANDOFF.md` 修改。最終盤點另看到未追蹤的 `docs/workflow-batch1-plan-20261201.md`，該檔未由本工作單建立、讀取或修改。工作單原已存在於未追蹤的本文件。 `git diff --check` 通過。

#### 實際指令與輸出

下列使用 PowerShell。Node v24.21.0 的原版 `tsx` 啟動遇到 `uv_os_get_passwd returned ENOMEM`。相容檔 `userinfo.cjs` 只在該呼叫回傳 ENOMEM 時提供合成使用者名稱供 tsx 命名暫存管線，仍使用原套件執行測試。它在 repo 外，透過 `NODE_OPTIONS` 傳給測試子程序。

```powershell
node --import tsx --test tests/migration-0026.test.ts
$p = Get-Content "$env:TEMP/TEST-20261201-01-path.txt"
$env:NODE_OPTIONS = '--require=' + $p.Replace('\','/') + '/userinfo.cjs'
$tests = (Get-ChildItem tests -Filter '*.test.ts' -File).FullName
node --import tsx --test --test-concurrency=3 $tests
node --import tsx --test tests/notbgg-link.test.ts
node --import tsx --test tests/bgg-static-alias.test.ts
$env:ASTRO_TELEMETRY_DISABLED = '1'
npm run astro -- check
```

- 全跑 **80 檔**，當次輸出 `tests 737 / pass 734 / fail 3`。其中一項是 NotBGG 測試 fixture 誤把完整身分鍵當作 URL 路徑。改用六位序號後，該檔重跑 `tests 16 / pass 16 / fail 0`。別名檔重跑 `tests 10 / pass 8 / fail 2`，同一斷言計入子測試與父測試。合併重跑結果為 **79／80 檔通過，735／737 計數通過**。
- `astro check` 退出 0，`Result (410 files): 0 errors / 0 warnings / 28 hints`。副本合併還原四處型別修正後，退出 1，`6 errors / 0 warnings / 28 hints`。
- Node 反向驗證於副本執行 `node --import tsx --test [--test-name-pattern <案例>] tests/<檔案>.test.ts`。型別反向驗證於副本執行 `node node_modules/astro/bin/astro.mjs check`。逐項輸出在副本的 `negative-*.log`。
- 每個瀏覽器腳本用 `$env:D1_A3_EDGE_LOCAL_TEST_MODE = '1'` 及新的 repo 外 `$out`。實際執行 `node tests/admin-collection-detail-browser.mjs $out`、`node --import tsx tests/sleeve-workflow-browser.mjs $out`、`node --import tsx tests/purchase-admin-browser.mjs $out`。三支退出 0，分別輸出 74 項、5 組、6 組 PASS。後兩支直接由 Node 執行時遇到無副檔名匯入解析錯誤，改以上述 tsx 指令重跑。歷史 `collection-picker-browser.mjs` 輸出 `Historical R06 browser script: the dedicated collection picker has been retired.` 並退出 1。

#### 待審查與暫存

- **疑似產品缺陷**：既有 dist 對 `/games/santorini%252Ehtml` 回 307 且 `X-D7A-Queries: 1`。原測試對該雙重編碼路徑要求零次讀取，與已採納的「不存在的 .html 允許讀取」是不同案例。保留零讀取斷言，依工作單停在該項。其餘別名與資產斷言已執行。待 Claude 確認分流契約與 dist 對應版本。
- Claude 尚待以原版 `tsx` 複驗。13 支歷史 `.cjs` 及 Major03 歷史 Worker 實際探針未執行。此次沿用既有 dist 和本機隔離資料庫。
- 副本、相容檔與反向驗證記錄保留於 `D:/temp/TEST-20261201-01-bf5c44bad9024dddbf01070c066899b0`。瀏覽器產物和正向輸出保留於 `D:/temp/TEST-20261201-01-*`，正向測試摘要可查 `all.log`、`link-final.log`、`alias-final.log`、`astro-final.log` 及三支 Edge 同名日誌（檔名皆帶工作單前綴）。副本的 `node_modules` junction 已只移除連結，並確認工作樹的實際目錄仍存在。

#### 2026-12-01（Asia/Taipei）｜Claude 審查：通過（本機，未提交）

- 原 `tsx` 全跑 80 檔：前一輪 735 通過、2 失敗（同一斷言與父測試）；依 Q271 改寫後該檔 10／10，合計 0 失敗。測試後工作樹無新變更。
- Q271：`/games/santorini%252Ehtml`（中英）須導向正規頁、恰轉址 1 次、每個回應 D1 讀取 ≤1、不得循環。反向驗證（repo 外副本）：讀取加倍失敗、轉址目標破壞失敗、還原後通過。
- `astro check` 0 錯誤 0 警告；`npm run build` 通過；`admin-collection-detail`、`sleeve-workflow`、`purchase-admin` 瀏覽器通過。
- 保護力變弱：關聯縮圖尺寸改為檢查原始碼，不再檢查算出的畫面。
- 人工點測清單（沒有自動瀏覽器涵蓋）：NotBGG 管理、NotBGG 連結、NotBGG 收藏建立、舊目錄導覽。
