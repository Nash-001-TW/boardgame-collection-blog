# 公開頁讀取量｜調查與選項（2026-11-30，已採納 A＋B）

狀態：Q246（A＋B）、Q247（先看正式數據）、Q248 **已採納**（DECISION_LOG PUBLIC-READ-AUTH，2026-11-30）；本機實作**已授權**，不含提交、推送、部署。調查時只做靜態閱讀與隔離 Miniflare 量測（合成資料：靜態登錄 815 款、BGG 快取 228、收藏 260），未讀正式資料、未改程式。

## 1. 正式統計的三個查詢是什麼

| 正式平均（15:15，3 小時） | 本機量測 | 對應頁面 |
| ---: | ---: | --- |
| 13,683 | 14,408 | 遊戲列表 `/games`、公開目錄 API |
| 11,221 | 11,404 | 收藏列表 `/collection` |
| 8,156 | 8,248 | **單一 BGG 遊戲頁**（不是列表） |

三者順序與數量級相符，對應是依量測推得（正式統計只有查詢開頭，沒有頁面名稱）。

## 2. 原因

三個查詢共用同一段 `cte`。它把 815 款靜態資料用 JSON 參數傳進 D1，再逐層暫存：

| 到這一層為止 | `rows_read` |
| --- | ---: |
| `static`（展開 JSON） | 1,630 |
| `ids`（聯集後的公開編號） | 4,172 |
| `bgg`（套上快取） | 8,246 |
| `catalog`（再加 NotBGG） | 9,064 |

- 單一遊戲頁只要 1 款，卻先展開全部 815 款，所以每次約 8,200 列。
- 就算 D1 沒有任何 BGG 快取，單一頁仍讀 7,337 列，成本主要來自靜態資料，不是資料庫內容。

## 3. 為什麼值得處理：爬蟲

Sitemap 列出全部公開遊戲，每款有中、英兩個網址，而且每頁 sitemap 也跑一次完整列表查詢。以本機數字推估（未在正式環境驗證）：

| 一次完整爬取 | 次數 | 推估列數 |
| --- | ---: | ---: |
| 單一遊戲頁（815 款 × 2 語言） | 約 1,630 | 約 1,344 萬 |
| Sitemap 索引與分頁 | 約 42 | 約 60 萬 |

免費方案每日 500 萬列，所以**一次完整爬取就可能用完當天額度**，造成全站 503。目前沒有證據顯示已經發生；11-27 的 503 是另一個原因（Claude 未授權的大量呼叫）。

## 4. 選項

| 選項 | 內容 | 修改後 | 風險 |
| --- | --- | --- | --- |
| **A（建議先做）** | 單一 BGG 頁改成依編號查一列 | 8,248 → 約 10 以內（原型：有快取 4、沒快取 1） | 低。靜態與否由程式判斷，可見性條件與現行相同 |
| **B（建議先做）** | Sitemap 只讀編號與確認對應，不跑完整列表 | 每頁 14,408 → 約 1,000（推估，未量測） | 低～中。順序與分頁要固定；內容必須與現在逐網址相同 |
| C | 列表改為單次套用，不再逐層暫存 | 14,408 → 推估 5,000～6,000（未量測） | 中。搜尋、篩選、排序、總數都要逐項比對 |
| D | 列表改由伺服器程式合併靜態資料，D1 只讀快取與收藏旗標 | 14,408 → 推估約 1,100（原型部分：228＋780） | 高。排序、大小寫、搜尋語意要從 SQL 搬到程式 |
| E | 公開頁加快取 | 依命中率 | 牽涉 `no-store` 與「同步後立即可見」的既有規則，須先修訂規則 |

## 5. 決策 Q246～Q248（已採納）

| 編號 | 問題 | 建議 |
| --- | --- | --- |
| Q246 | 先做哪些 | **A＋B**：擋掉爬蟲的最大來源，不動列表語意 |
| Q247 | 列表要不要接著做 | 先看 A＋B 部署後的正式數據，再決定 C 或 D |
| Q248 | Sitemap 內容 | 網址集合必須與現在完全相同；分頁內的順序可以改為依編號排序（每頁仍 20 筆） |

## 6. 工作命令 `PBR-20261130-01`（A＋B，已授權本機實作）

- `src/lib/public-site-data.ts`：`readPublicBgg` 改寫；新增 Sitemap 用的精簡讀取。`readPublicBrowse` 不動。
- `src/lib/public-sitemap.ts`：改用精簡讀取。
- 測試：`tests/public-site-data.test.ts`、`tests/public-site-sqlite-runtime.test.ts`，以及既有 sitemap 測試。公開投影屬高敏感區，任何可見性差異都視為失敗。
- 驗收：
  - 單一頁新舊結果逐一相同：靜態有／無快取、只有 D1 快取、有／無正式收藏、已封存、測試範圍、已確認對應（BGG 主／NotBGG 主／對方已封存）、快取 JSON 損壞、不存在、讀取失敗（503，不得變 404）。
  - Sitemap 網址集合新舊相同；超出頁數 404；讀取失敗 503。
  - `rows_read` 前後數據與門檻：單一頁不超過 50 列，Sitemap 每頁不超過 2,000 列。
  - 瀏覽器 `public-site` 通過；`astro check` 維持 6 個既有錯誤；`npm run build` 由 Claude 執行。
- 不需 Migration、沒有畫面變更。部署另行授權，部署後以 `wrangler d1 insights` 取得正式數據。

## 7. Codex 執行回報

### 2026-11-30（Asia/Taipei）｜PBR-20261130-01

- **已實作** `src/lib/public-site-data.ts` 的 BGG 詳細頁以編號查快取、資格及有效連結。以 `all()` 檢查 D1 成功旗標，保留完整靜態資料與 D1 來源優先順序。Migration 0014 的 `idx_notbgg_link_active_bgg` 保證同一 BGG 編號最多一筆 `linked`。
- **已實作** `src/lib/public-sitemap.ts` 改用精簡讀取，以來源及編號排序，每頁 20 款。超過 20,000 款時，以舊目錄排序維持 1,000 頁上限內的原收錄集合。名為空或缺少名稱的 JSON 仍可能進 Sitemap，格式損壞的可見快取維持 503。被 NotBGG 主身份取代或未公開的壞快取不阻斷 Sitemap。
- **新增** `tests/public-read-budget.test.ts`。以 esbuild 讀取執行時 Git HEAD（本次為 `cba1efe`）的兩個舊模組，在同一隔離 Miniflare D1 比對中英詳細頁與 Sitemap。新增靜態全部 815 款、資格與連結、空封存欄位、異常快取、錯誤回應、網址集合及讀取量斷言。另以較低門檻觸發 Sitemap 上限分支，比對舊版保留的前 20 款。
- **修改** `docs/public-site-architecture.md` §5、§7 的查詢與分頁敘述，以及本報告 §7。既有測試、測試斷言與 fixture 均未修改。無刪除檔案。既有未提交的 `HANDOFF.md`、`DECISION_LOG.md` 保持原樣。

**已驗證（本機）**。隔離 D1 的 815 款靜態遊戲各比對中、英兩次。合成案例涵蓋有／無快取、缺少成功時間、非靜態正式收藏與僅快取、測試範圍、封存日期與空字串、連結兩種主來源、封存或尚未確認的對應、缺少可用快取的連結、空／缺少名稱、JSON 格式損壞、不存在、非法編號及讀取失敗。另驗證 `success:false` 失敗關閉。Sitemap 新舊索引及 42 頁合計 1,660 個網址集合相同，並驗證每頁筆數、超頁 404 與失敗 503。

| 隔離 D1 的 `rows_read` | HEAD | 修改後 | 門檻 |
| --- | ---: | ---: | ---: |
| 單一 BGG 頁最高 | 9,092 | 6 | 50 |
| Sitemap 索引及有效頁最高 | 15,742 | 283 | 2,000 |
| Sitemap 連同超頁 404 最高 | 29,008 | 283 | 2,000 |

**指令與輸出**。本機 Node v24.21.0。直接執行瀏覽器入口遇到省略副檔名的模組解析問題，`--import tsx` 又因 `uv_os_get_passwd` 回 ENOMEM，改用 repo 外的載入器補模組解析，搭配 Node 原生 TypeScript 轉換。

```powershell
$scratch = 'D:/temp/PBR-20261130-01-33bff111ca3042529825883ab6b0c0d9'
$loader = "file:///$scratch/loader.mjs"
$suite = rg --files tests | Where-Object { $_ -match '[\\/](public-site-data|public-site-sqlite-runtime|public-game-collection|cross-layer-[^\\/]*|effective-game-relations|notbgg[^\\/]*|catalog-d1-games)\.test\.ts$' }
node --experimental-transform-types --import $loader --test --test-concurrency=1 $suite
node --experimental-transform-types --import $loader --test tests/public-read-budget.test.ts
node --experimental-transform-types --import "file:///$scratch/budget-breakdown-loader.mjs" --test tests/public-read-budget.test.ts
$env:D1_A3_EDGE_LOCAL_TEST_MODE = '1'
node --experimental-transform-types --import $loader tests/public-site-browser.mjs "$scratch/browser-final"
# 在未帶入本機環境檔的 repo 外檢查副本執行兩次，分別使用最終版與 HEAD。
npm run astro -- check
git diff --check
```

- Node 既有套件 193 項，189 通過、4 失敗。HEAD 重現三個失敗斷言：`notbgg-link.test.ts` 的 Worker fixture 預期 503、實得 200，`notbgg-public.test.ts` 仍要求靜態路由 `getStaticPaths`，`notbgg-repository.test.ts` 比較 0014 前後 V2 schema 時包含了後續 migration 的改動。最後一項也使父測試記為失敗。另單跑兩個公開資料測試檔，11／11 通過。
- 新增隔離 D1 測試 1／1 通過。耗時約 250 秒。另用 repo 外拆分量測工具重跑 Sitemap 部分，取得索引及有效頁最高讀取量。
- Edge 瀏覽器 3 組 PASS，涵蓋首頁與搜尋分頁、明細熱更新與 404／503、雙語五種寬度與 SEO。最終版及 HEAD 的 Astro check 均為 6 errors、0 warnings、26 hints，六則錯誤逐條相同。結束碼 1 源於既有錯誤。`git diff --check` 通過。
- repo 外暫存保留於 `D:/temp/PBR-20261130-01-33bff111ca3042529825883ab6b0c0d9`，內有載入器、檢查副本、測試紀錄與瀏覽器產物。隔離 D1 由測試 helper 清理。
- 未執行 `npm run build` 或正式環境量測。未提交、推送或部署。讀取門檻已在上述合成規模驗證，超過 20,000 款時的相容分支以較低門檻驗證集合選取，尚未以實際 20,000 款量測讀取量。
