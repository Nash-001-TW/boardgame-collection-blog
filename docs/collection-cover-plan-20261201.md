# 收藏封面備援：沒有遊戲圖片時帶出組件照片（2026-12-01 起草，2026-12-02 決策已採納）

狀態：Q299～Q302 **已採納**（2026-12-02 全採 A）；工作命令 `COVER-20261202-01` 見 §4（已授權本機實作，2026-12-02）。只做靜態閱讀。A 案**不需要 Migration**。

## 1. 現況

- 收藏沒有自己的圖片欄位。收藏清單與詳細頁顯示對應遊戲的縮圖或圖片（NotBGG：縮圖 URL 優先；BGG：同步快取的縮圖優先）。沒有就顯示盒子圖示。
- 實體組件照片存在 `v2_component_photos`（每個組件一張），有原圖與縮圖、是否公開的旗標；後台讀取需管理員登入，公開讀取另有資格條件。
- 組件沒有「外盒」類型，也沒有「當封面」的標記，所以系統無法知道哪一張最像封面。
- 公開網站的圖片以遊戲為單位，組件照片以收藏為單位。

## 2. 決策（已採納）

| 編號 | 問題 | A（已採納） | B | 理由與代價 |
| --- | --- | --- | --- | --- |
| Q299 | 什麼時候用組件照片 | 只有遊戲沒有縮圖也沒有圖片時；遊戲一有圖片就恢復 | 有組件照片就優先 | 符合你的描述，也不會蓋掉正式封面 |
| Q300 | 用哪一張 | 這筆收藏中，編號最小、有照片的組件 | 由使用者指定封面（需 Migration 加欄位） | A 不動資料庫；代價是第一張可能是卡牌或指示物，不一定好看 |
| Q301 | 顯示在哪裡 | 只在後台：收藏清單、收藏詳細頁首 | 公開網站也用（限標記為公開的照片） | 公開頁以遊戲為單位，同遊戲多筆收藏會不知道用哪一筆；且會增加公開頁讀取量 |
| Q302 | 標示 | 圖片加上「組件照片」字樣（含替代文字），避免誤認為正式封面 | 不標示 | — |

## 3. 固定規則

- 沿用既有受保護的後台縮圖網址與權限；不複製、不搬動、不修改照片。
- 圖片載入失敗維持盒子圖示。
- 查詢只在該列沒有遊戲圖片時才查組件照片，走既有索引；收藏清單每頁最多 20 筆（可選 50、100），量測增加的讀取列數。
- 刪除或更換照片後，下次載入即反映。

## 4. 工作命令 `COVER-20261202-01`（已授權本機實作，2026-12-02；§4.6a 優先於 §4.3～§4.5）

範圍：後台收藏清單與收藏詳細頁首，在遊戲沒有圖片時改顯示組件照片。執行者：Codex（本機、不連網）；Claude 審查並以原 `tsx` 重跑。**不需要 Migration**。

### 4.1 核對到的事實（2026-12-02 靜態閱讀）

- 清單（`CollectionV2Writer` 的清單查詢）與頁首（`readCollectionHeader`）都以 `presentation("image")` 取遊戲圖片，再經 `safeImage` 過濾。`safeImage` 只接受絕對的 http／https 網址；組件照片是同源的相對路徑 `/api/admin/collection/component-photos/<鍵>`，**不能塞進 `image`**，要另開欄位。
- 照片表 `v2_component_photos` 以 `definition_id` 對應組件定義（每個定義最多一張）。組件定義以 `collection_item_id` 對應收藏，已有索引 `idx_v2_component_definitions_item`。組件定義沒有封存欄位，後台組件頁會列出全部定義。
- 後台照片讀取路由 `handleComponentPhotoRead`：`admin=true` 時要通過管理員授權，而且不檢查 `is_public`；回應是 `private, no-store`，每張圖每次載入都會讀 1 次 D1 與 1 次 R2。鍵的格式為 UUID v4（`keyPattern`）。
- 頁首的呼叫端：`/admin/collection/[id]` 與它的 `components`、`copies`、`purchases`、`sleeves` 四個子頁（都透過 `CollectionDetailHeader.astro`），以及改綁遊戲後由 `collection-relink-controller.ts` 用 API 回傳的 `header` 重畫封面。
- 清單封面由 `collection-admin-controller.ts` 在前端產生：載入失敗時移除圖片並顯示「無封面」。

### 4.2 介面契約

| 契約 | 變更 | 呼叫端 |
| --- | --- | --- |
| 收藏清單 API 每個 item | 新增 `component_photo: string \| null`（縮圖鍵）；`image` 不變 | `collection-admin-controller.ts` |
| `readCollectionHeader` 回傳與改綁 API 的 `header` | 新增 `component_photo: string \| null` | `CollectionDetailHeader.astro`、五個詳細頁、`collection-relink-controller.ts` |

只新增欄位，既有欄位與錯誤碼不變。

### 4.3 規格

1. **何時使用**（Q299）：只有遊戲圖片的查詢結果為 NULL 或空字串時，才查組件照片；有遊戲圖片時 `component_photo` 一律為 `null`。遊戲之後有了圖片，下次載入就自動改回遊戲圖片。
2. **用哪一張**（Q300）：這筆收藏的組件定義中，`id` 最小且有照片的那一個，取它的 `thumb_key`。以單一關聯子查詢在同一句 SQL 內完成（`ORDER BY d.id LIMIT 1`），走既有索引；不得逐筆查詢，也不得多一次往返。
3. **安全**：伺服器回傳前，以和 `keyPattern` 相同的規則驗證鍵，不符合就回 `null`。前端只組 `/api/admin/collection/component-photos/` 加上鍵，不接受其他網址。
4. **位置**（Q301）：只在後台收藏清單（逐項與依遊戲分組兩種檢視）與詳細頁首。公開網站、公開 API、`PublicBrowse`、`CatalogCard` 一律不變。
5. **標示**（Q302）：封面下方或角落顯示可見文字「組件照片」（英文 `Component photo`）；圖片本身維持 `alt=""`，避免螢幕閱讀器重複念。文字對比要符合現有設計規範；375px 寬時不得遮住圖片主體，也不得溢出。
6. **失敗處理**：組件照片載入失敗時，和遊戲圖片相同：清單顯示「無封面」，頁首顯示盒子圖示，「組件照片」字樣一起隱藏。
7. **改綁遊戲**：`collection-relink-controller.ts` 重畫封面時套用同一套規則（遊戲圖片 → 組件照片 → 盒子圖示）。
8. **範圍**：清單目前檢視的 `scope`（正式或測試）照常套用，不另外限制。
9. **共用**：清單與頁首用同一個 SQL 片段產生 `component_photo`；前端用同一個小函式產生封面元素，不寫兩份。

### 4.4 允許修改

| 檔案 | 範圍 |
| --- | --- |
| `src/lib/collection-v2-management.ts` | 清單查詢、`readCollectionHeader`、相關型別；只新增欄位與子查詢，其餘 SQL 逐句不變 |
| `src/lib/collection-admin-controller.ts`、`src/lib/collection-relink-controller.ts`、`src/components/admin/CollectionDetailHeader.astro` | 第 4～7 點 |
| 必要時新增 `src/lib/collection-cover.ts` | 第 3、9 點的共用函式 |
| `src/styles/admin-theme.css` | 標示樣式 |
| 新增 `tests/collection-cover-fallback.test.ts`、`tests/collection-cover-fallback-browser.mjs`、`docs/COVER-screenshots/`、本文件 §4.7 | 測試、截圖、回報 |
| 既有測試 | 只准修改因新增欄位而改變的斷言與資料準備，並逐條列出 |

不得修改：`component-photo-api.ts`、`component-photo-image.ts`、`PhysicalComponentsPanel.astro`、`notbgg-public.ts`（含 `safeImage`）、`public-*`、公開頁面與元件、Migration、授權／middleware、`wrangler.json`、依賴。超出範圍就停下回報。

### 4.5 驗收

| 編號 | 情境 |
| --- | --- |
| C01 | 有遊戲圖片：`component_photo` 為 `null`，畫面和現在相同 |
| C02 | 沒有遊戲圖片、有多個組件但只有部分有照片：取 `id` 最小且有照片者；組件都沒有照片：`null`，維持「無封面」 |
| C03 | 換照片、刪照片、刪組件、遊戲補上圖片之後重新載入，結果隨之改變 |
| C04 | 依遊戲分組檢視：同一遊戲的多筆收藏各自取自己的組件照片 |
| C05 | 鍵格式不合時回 `null`；前端不接受其他網址 |
| C06 | 照片載入失敗（404／503）：回到「無封面」或盒子圖示，標示一起隱藏 |
| C07 | 改綁遊戲：改綁到有圖片的遊戲 → 改用遊戲圖片；改綁到沒圖片的遊戲 → 改用組件照片 |
| C08 | 讀取量：清單每頁 20、100 筆時，比較加入前後的 D1 讀取列數與執行時間，並確認往返次數不變；頁首同樣比較 |
| C09 | 公開網站回歸：公開頁與公開 API 的輸出和加入前逐位元相同（以既有公開測試驗證） |
| C10 | 中英文、1280／768／375、鍵盤焦點、無水平溢出、標示文字對比 |

基準：Node `--test-concurrency=4` 0 失敗（已知不穩定的測試不得改斷言；`p3-stage1` 需 P3 環境，照舊排除），`astro check` 0 錯誤。瀏覽器：新腳本與既有的 `admin-collection-detail`、`collection-progress`、`admin-shell`。截圖：清單（混合遊戲圖片、組件照片、無封面三種）、詳細頁首（組件照片）、載入失敗，各取 1280、375 與英文 1280；以整頁高度擷取。新腳本要給使用者看的截圖放 `docs/COVER-screenshots/`；既有回歸腳本照原設計輸出到 repo 外。

### 4.6 限制

不連網、不碰正式 D1、不提交、不推送、不部署；不用 worktree、`reset`、`checkout --`、`clean`、`stash`；不讀 `.env`、`.dev.vars`、`backups/`、`*.sql` 備份（`migrations/` 除外）；不跑 `npm run build`。沙箱無法執行 `tsx` 時先重試；仍失敗就照常實作，並在 §4.7 註明「尚未執行測試驗證」，由 Claude 在本機重跑。使用者看過截圖後才談提交。

### 4.6a 外部審查補充（2026-12-02，已採納；使用者要求忽略該審查第五節）

依使用者提供的設計審查，採納第一～四、六節的建議。審查第五節是「只做設計審查、不授權實作」的另一份命令，依使用者要求不採用。以下是 Claude 對照程式碼後的補充，優先於 §4.3～§4.5：

| 審查建議 | 核對結果（2026-12-02，靜態閱讀） | 處理 |
| --- | --- | --- |
| 衍生欄位，不回寫 | `component_photo` 只是查詢結果欄位 | 規格第 10 點、C18 |
| 有效照片與排序 | 每個組件定義最多一張照片：`idx_v2_component_photo_language` 唯一索引搭配 `language_code` 只能為 NULL（Migration 0027）。組件定義沒有封存欄位（0007）。刪照片會刪掉該列並把鍵放進 orphans 表。照片只屬於收藏層的組件定義，不屬於實體副本 | 規格第 2 點補充、C13 |
| 有網址但載入失敗 | 清單目前載入失敗會改顯示「無封面」，頁首則隱藏圖片、露出盒子圖示 | 規格第 11 點、C11 |
| 共用判定 | 即 §4.3 第 9 點 | 不變 |
| 分組不得混用 | 分組標題列只有文字（`collection-admin-controller.ts` 的 `admin-r02-group`），沒有封面；每筆收藏各自一列封面 | 規格第 12 點、C12 |
| 效能 | 清單圖片已經是 `loading="lazy"`；只用 `thumb_key`（≤224px） | 規格第 13 點、C08 補充、C16 |
| 比例 | 清單 56×74（手機 72×96）與頁首的封面容器已是固定尺寸，並使用 `object-fit: contain` | C15，沿用現有樣式 |

**規格補充**

10. **不回寫**：不寫入任何資料表。遊戲圖片、BGG 快取、NotBGG、收藏、組件與照片資料都不得變更。
11. **載入失敗**：遊戲有圖片網址但載入失敗時，照現在的方式退回「無封面」或盒子圖示，**不**再改用組件照片，也不額外發請求。組件照片載入失敗時同樣不重試。
12. **歸屬**：每筆收藏只能用自己的組件照片，不得借用同一遊戲其他收藏的照片。分組標題列維持只有文字。
13. **效能**：清單保持 `loading="lazy"`，只用縮圖，不預先載入沒被選中的照片。頁首可以立即載入。
2 補充：排序以 `v2_component_definitions.id` 由小到大；同一組件只有一張照片，不需要再加排序條件。

**驗收追加**（和原有項目重疊的部分已標出，不重複建測試）

| 編號 | 情境 | 與既有項目 |
| --- | --- | --- |
| C11 | 遊戲圖片網址載入失敗：退回無封面或盒子圖示；不查組件照片、不重試 | 新增 |
| C12 | 同遊戲兩筆收藏，只有一筆有組件照片：另一筆維持無封面 | 擴充 C04 |
| C13 | 相同資料重複讀取，選到的照片一致 | 擴充 C02 |
| C14 | 無效鍵不會組出網址；後台照片路由的授權不變 | 即 C05 |
| C15 | 橫式、直式、正方形照片都在固定容器內完整顯示，清單列高不變 | 擴充 C10 |
| C16 | 100 筆的清單初次載入時，畫面外的照片不會發出請求 | 新增 |
| C17 | `EXPLAIN QUERY PLAN` 顯示子查詢使用 `idx_v2_component_definitions_item` 與照片的唯一索引；另外記錄每頁圖片請求數、D1 讀取列數、R2 讀取數與傳輸量 | 擴充 C08 |
| C18 | 讀取前後，相關資料表的列內容完全相同 | 新增 |

### 4.7 Codex 執行回報

（待填）
