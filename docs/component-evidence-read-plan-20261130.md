# 組件證據查詢讀取量｜調查與選項（2026-11-30，已採納 A）

狀態：Q241、Q242 **已採納**（A，DECISION_LOG EVIDENCE-READ-AUTH，2026-11-30）；本機實作**已授權**，不含提交、推送、部署。調查時只做靜態閱讀與隔離 Miniflare 量測，未讀正式資料、未改程式。量測用合成資料，規模比照正式環境（定義 199、舊組件 178、舊收藏 256、收藏 260、對照 434，共 1,327 列證據）。

## 1. 結論

1. 一次證據查詢實際只需讀 **1,726 列**，目前讀 **4,381 列**（正式統計平均約 4,350 列，量測與正式相符）。
2. 多出的 **2,655 列（61%）** 全部來自 `COUNT(*) OVER () AS total_rows`：視窗函式會把 1,327 列暫存後再讀兩次。拿掉它，回傳的證據列數不變。
3. 另外每次寫入的守衛 `evidenceSize` 會數五張表，約 **1,328 列**。
4. 這個查詢**不只後台使用**：公開遊戲頁有已指定組件的卡套需求時也會執行，訪客流量會受影響。

## 2. 量測

| 查詢 | `rows_read` |
| --- | ---: |
| 現行證據查詢 | 4,381 |
| 拿掉視窗函式（保留 `LIMIT 10001`） | 1,726 |
| 其中：定義與來源 597、舊組件 178、舊收藏 256、收藏 260、對照 435 | 1,726 |
| 寫入守衛 `evidenceSize` | 1,328 |
| 只判定 21 個受控組件所需的列（依 ID 查） | 63 |
| 判定歷史商品必須掃的全部 notes | 199 |
| 一次清點合計（21 個受控組件） | 5,779 |

呼叫端：R06 頁面與清點／適用性／新增／編輯／指派、組件照片、卡套管理與套用、組件分類查詢頁、公開遊戲收藏。

## 3. 哪些列是必要的

- **受控實體組件**：只需要自己的定義、來源、收藏，以及是否有指向它的對照，不需要其他收藏的證據。
- **歷史商品**：必須看全部定義的 notes，才能發現競爭認領；也需要正反向對照。這是規則要求，不能只讀本收藏。
- **全域 10,000 列上限**與「任何一列格式錯誤就整批不可用」是既有的失敗關閉規則。

`total_rows` 的用途是檢查回傳列數與總數一致：
- 超過 10,000 列：`LIMIT 10001` 加上 `rows.length > 10000` 已能單獨擋下。
- D1 回報成功卻少給列：只有 `total_rows` 能發現。這是額外防護，沒有發生過的紀錄。

## 4. 選項

| 選項 | 內容 | 證據查詢 | 一次清點（推估） | 代價 |
| --- | --- | ---: | ---: | --- |
| **A（建議）** | 拿掉視窗函式，保留 `LIMIT 10001` 與超限拒絕 | 4,381 → 1,726（−61%） | 5,779 → 約 3,124（−46%） | 失去「D1 成功卻少列」的偵測；不需 Migration、不改判定規則 |
| B | 保留完整性檢查，改成先暫存再核對 | 約 3,053（推估，未量測） | 約 4,450（推估） | 省得少。不能用多加一段結尾標記的做法：實測 D1 複合 SELECT 上限為 5 段，第 6 段被拒 |
| C | 依需求只讀必要列（受控組件依 ID 查） | 受控組件約 63 | 約 1,500（推估） | 改變失敗關閉範圍，其他收藏的壞資料不再使整批不可用；要重新審查分類規則與並行守衛 |
| D | 寫入守衛改用維護好的計數 | 不變 | 再少約 1,300 | 需要 Migration 與觸發器 |

建議先做 A。它只刪除重複讀取，判定輸入完全相同；C、D 等實際用量需要時再評估。

## 5. 待決事項

| 編號 | 問題 | 建議 |
| --- | --- | --- |
| Q241 | 採用哪個選項 | A |
| Q242 | 是否接受失去「成功但少列」的偵測 | 接受；若不接受則改採 B，並先量測 |

## 6. 工作命令 `EVR-20261130-01`（選項 A，已授權本機實作）

- `src/lib/component-classifier-adapter.ts`（分類讀取）：查詢與 `toSnapshot` 的 `total_rows` 檢查。
- `tests/`：`component-classifier-adapter`、`admin-component-classification`、`public-game-collection`、`box-completion` 有依賴 `total_rows` 的 fixture 或 SQL 斷言，逐條列出後調整，超限與失敗關閉的斷言意圖不變。
- 驗收：同一隔離 D1 前後分類結果逐列相同；證據超過 10,000 列、格式錯誤、讀取失敗仍為 `EVIDENCE_UNAVAILABLE`；`rows_read` 前後數據；相關 Node 與瀏覽器回歸。
- 沒有畫面變更、不需 Migration。部署另行授權，部署後再以 `wrangler d1 insights` 取得正式數據。

## 7. Codex 執行回報

### 2026-11-30（Asia/Taipei）｜EVR-20261130-01 已實作、已驗證（本機）

`src/lib/component-classifier-adapter.ts` 移除視窗總數與 `toSnapshot` 的宣告總數核對。證據仍在一個語句中讀取五段投影，`LIMIT 10001` 和 `rows.length > maxEvidenceRows` 擋下超限，原有格式、證明與 D1 失敗處理照常執行。Q242 已接受的邊界是 D1 若報成功卻少回傳列，adapter 已無宣告總數可供核對。分類規則、`maxEvidenceRows` 和寫入的 `evidenceSize` 守衛維持原樣。

測試調整

1. `tests/component-classifier-adapter.test.ts` 的 fixture 直接回傳 `kind`／`payload`。SQL 斷言改驗證精簡投影與 `LIMIT 10001`，保留五段與單次執行斷言。移除「省略反向對照但宣告總數較大」的案例，保留反向衝突、格式錯誤、讀取失敗及實際 10,001 列拒絕案例。
2. `tests/admin-component-classification.test.ts` 移除 fixture 的宣告總數與少列子案例，保留 10,000 列可分類、10,001 列對使用者呈現證據無法驗證，以及讀取失敗案例。
3. `tests/public-game-collection.test.ts` 改在隔離 SQLite 插入 10,001 筆舊收藏後執行實際查詢，再以 savepoint 回復資料。超限仍顯示卡片無法驗證，讀取失敗與簽章無效的斷言繼續執行。
4. `tests/box-completion.test.ts` 以 `WITH evidence(kind, payload) AS (` 辨識證據查詢、計次及注入故障。第一次使用新 SQL 跑 B15 時，61 組件的相對增幅因分母縮小而成為 13.38%（1,883 → 2,135）。B15／E18 歷史比較的兩側恢復帶視窗總數的 SQL，保留原本預算與斷言。B15 的 21／61 組件組分別為 +3.44%／+5.90%。
5. 新增 `tests/evidence-read-budget.test.ts`，透過 `git show` 取得實作前 HEAD `bb4fb7c3099e9afffb4b2314c49e4585b5f880e1` 的 adapter，與新 adapter 比對同一隔離 D1 的 1,327 個 `kind`／`payload` 及 199 項分類結果，皆逐項相同。21 項有簽署的受控組件判為實體組件，其餘 178 項判為歷史商品。D1 實際回傳恰 10,000 列仍可判定受控組件，10,001 列回傳 `EVIDENCE_UNAVAILABLE`。
6. 未調整其他測試或 `tests/p3-stage1`。本次無刪檔。

同規模隔離 Miniflare D1 量測。資料包含 199 定義（含 21 個受控組件）、178 舊組件、256 舊收藏、260 收藏及 434 對照。R06 使用現有 Astro 路由，清點使用現有單次寫入流程。前後只切換證據 SQL，清點兩側各使用相同初始狀態的合成資料庫。`rows_read` 納入 `.all()`、`.first()` 對應查詢與批次結果。

| 操作 | 修改前 | 修改後 | 減少 |
| --- | ---: | ---: | ---: |
| 證據查詢 | 4,381 | 1,726 | 2,655（60.6%） |
| R06 頁面 | 4,650 | 1,995 | 2,655（57.1%） |
| 一次清點 | 5,831 | 3,176 | 2,655（45.5%） |

實際指令與結果（PowerShell）

```powershell
node --import tsx -e "console.log('tsx ready')"
# ERR_SYSTEM_ERROR，uv_os_get_passwd ENOMEM；同指令加下列 preload 後輸出 tsx ready。
$shim = Join-Path ([System.IO.Path]::GetTempPath()) "EVR-20261130-01-tsx.cjs"
node --require $shim --import tsx --test tests/component-classifier-adapter.test.ts tests/admin-component-classification.test.ts tests/public-game-collection.test.ts tests/box-completion.test.ts tests/evidence-read-budget.test.ts
# tests 36，pass 36，fail 0
node --require $shim --import tsx --test tests/public-game-collection.test.ts
# tests 6，pass 6，fail 0
$artifacts = Join-Path ([System.IO.Path]::GetTempPath()) 'EVR-20261130-01-browser-a75560a7c2c84aa2abeebe7c0120e082'
$env:D1_A3_EDGE_LOCAL_TEST_MODE = '1'
node --require $shim --import tsx tests/physical-quantity-browser.mjs $artifacts
# 結束碼 0。數量流程 15 項、日期與副本、B09–B13、B16、過時／刷新與 E19 皆通過。
node --require $shim --import tsx tests/public-site-browser.mjs ($artifacts + '-public')
# 結束碼 0。公開站三組 PASS。
git diff --check
# 結束碼 0。
```

Repo 外暫存包括 `D:/TEMP/EVR-20261130-01-tsx.cjs`（僅為沙盒的 `os.userInfo()` 錯誤提供替代回傳）、`D:/TEMP/EVR-20261130-01-browser-a75560a7c2c84aa2abeebe7c0120e082`、同名加 `-public` 的瀏覽器產物與測試 profile。隔離 D1 由 fixture 在測試結束時清理。

未完成事項為正式部署與正式讀取量驗證，均屬後續授權範圍。這次也未執行 build 或審查額外方案。沒有連外、接觸正式 D1、提交、推送或部署。
