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

2026-12-02（Asia/Taipei），基準 `main`／`c213c6d`。**已實作**後台收藏封面備援。**已驗證**的範圍見下列本機證據。完整 `tsx` 測試尚未執行測試驗證，待 Claude 在主機重跑。

#### 檔案

- 修改 `src/lib/collection-v2-management.ts`。清單在選定分頁後求值，與頁首共用唯讀 SQL 投影。結果使用既有照片路由的 UUID v4 規則驗證。
- 修改 `src/lib/collection-admin-controller.ts`、`src/lib/collection-relink-controller.ts`、`src/components/admin/CollectionDetailHeader.astro`、`src/styles/admin-theme.css`。套用共用封面判定，標示使用固定封面框內的獨立一列，載入失敗同步移除縮圖與標示。
- 新增 `src/lib/collection-cover.ts`、`tests/collection-cover-fallback.test.ts`、`tests/collection-cover-fallback-browser.mjs` 及 [9 張整頁截圖](COVER-screenshots/)。截圖各包含混合清單、詳細頁首與頁首載入失敗三種情境，尺寸為中文 1280／375 與英文 1280。
- 修改本節。既有測試檔案修改 0、刪除檔案 0。交接紀錄放在本節，符合 §4.4 的檔案範圍。

#### 驗收與指令

| 項目 | 本機證據 |
| --- | --- |
| C01–C05、C12–C14、C18 | 新增測試確認遊戲圖片優先、有效及無效鍵、穩定排序、同遊戲各收藏獨立、測試範圍、換照片／刪照片／刪組件／補遊戲圖後的查詢結果，以及 11 張相關資料表的完整列快照。瀏覽器另確認私有照片需管理員驗證。 |
| C06、C07、C11 | 新瀏覽器腳本使用實際後台讀取與改綁 API 及隔離資料。驗證 404／503、遊戲圖失敗後的清單與頁首、無第二次圖片請求、五個頁首，以及在同一文件內改綁成遊戲圖片再改回組件照片。 |
| C08、C16、C17 | 隔離 D1 與 Edge 量測見下表。100 筆初次載入時，第 100 筆的照片仍待載入。 |
| C09 | 既有三個公開測試檔的回歸案例通過。隔離副本以 `c213c6d` 為基準，比對 9 個公開頁回應本體的 SHA-256、狀態碼、轉址及公開客戶端 JS，結果一致。公開 catalog、collection、relations 三個 API 的樣本回應本體及狀態也一致。公開頁測試工具平行收集樣式及腳本時順序偶有變動，比對時在隔離副本固定收集順序。 |
| C10、C15 | Edge 中英各 1280／768／375、鍵盤可見焦點、無頁面水平溢出、三種照片比例及相同列高已驗證。中英文標示對比均為 16.27:1。 |

- `node --import tsx --test --test-concurrency=4` 及 `tsx` 啟動探測共兩次，均在載入器遇到 `uv_os_get_passwd returned ENOMEM`。**尚未執行測試驗證**指完整 `tsx` 測試。替代執行使用既有 esbuild 將 TypeScript 測試打包到記憶體，再交 Node 測試執行器。新增測試、`admin-collection-list`、`admin-collection-detail`、`public-site-data`、`public-site-sqlite-runtime`、`public-game-collection` 共 **31 通過、0 失敗**。其後擴充同遊戲照片歸屬、快照及量測診斷，單獨重跑新增測試 **3 通過、0 失敗**。
- `npm run astro -- check` 在根目錄遇到 Windows 沙箱的 Astro 設定目錄寫入限制。以只複製所需檔案至暫存副本、沿用本機依賴、關閉遙測的方式重跑，**265 檔、0 錯誤、0 警告、4 個既有提示**。
- `node tests/collection-cover-fallback-browser.mjs` 通過中英六個尺寸組合、兩種清單檢視、五個頁首、404／503 及兩次改綁，產出 9 張截圖。
- 以 `D1_A3_EDGE_LOCAL_TEST_MODE=1` 執行 `node tests/admin-collection-detail-browser.mjs <暫存輸出>`（**74 項通過**）、`node tests/collection-progress-browser.mjs <暫存輸出>`（**全部斷言通過**）及 `node tests/admin-shell-browser.mjs <暫存輸出>`（**9 項通過**）。既有腳本的輸出留在 repo 外。

#### C17 量測

使用 120 筆合成收藏的隔離 Miniflare D1，其中一半有一張照片。以移除新增投影的同一 SQL 及同一組綁定參數為基準。時間是本次單次 D1 `meta.duration` 樣本，毫秒級差異會隨環境波動。

| 查詢 | D1 讀取列數（前 → 後） | D1 時間 ms（前 → 後） | 往返（前 → 後） |
| --- | ---: | ---: | ---: |
| 20 筆清單資料 | 1165 → 1185 | 6 → 6 | 1 → 1 |
| 100 筆清單資料 | 1484 → 1584 | 7 → 6 | 1 → 1 |
| 清單筆數統計（兩種頁長皆同） | 120 → 120 | 0 → 0 | 1 → 1 |
| 詳細頁首（有組件縮圖） | 4 → 6 | 2 → 3 | 1 → 1 |

`EXPLAIN QUERY PLAN` 在 20、100 和頁首均包含下列步驟。D1 寫入列數為 0。

```text
SEARCH d USING COVERING INDEX idx_v2_component_definitions_item (collection_item_id=?)
SEARCH photo USING INDEX idx_v2_component_photo_language (definition_id=? AND <expr>=?)
```

Edge 量測使用不同的混合資料集，視窗 1280×820，記錄初次載入、未捲動及截圖前的請求。基準停用合成照片的備援鍵，重現原清單圖像行為。傳輸量為圖片回應本體位元組，不含 HTTP 標頭。照片路由以獨立的 D1 查詢計數及 R2 替身計數呈現。

| 每頁收藏 | 圖片請求總數（前 → 後） | 組件縮圖請求（前 → 後） | 照片路由 D1 查詢（前 → 後） | R2 讀取（前 → 後） | 圖片本體 bytes（前 → 後） |
| --- | ---: | ---: | ---: | ---: | ---: |
| 20 | 2 → 10 | 0 → 8 | 0 → 8 | 0 → 8 | 21,836 → 47,484 |
| 100 | 2 → 10 | 0 → 8 | 0 → 8 | 0 → 8 | 21,836 → 47,484 |

#### 偏差與待辦

- C16 採既有瀏覽器原生 lazy-loading 行為。瀏覽器可能預抓視窗下方鄰近列，初次載入距離較遠的列仍會延後讀取。照片傳輸量以本機合成縮圖為準。
- 待 Claude 在主機依工作單重跑完整 `tsx` 測試，照原規則排除需 P3 環境的案例。截圖待使用者審閱。

### 4.8 Claude 審查結果（2026-12-02，本機）

- **程式**：組件照片的子查詢放在清單「選定分頁之後」的外層 SELECT，只對該頁的列計算；有遊戲圖片時，CASE 會直接跳過子查詢。鍵在伺服器端驗證，前端也只組固定的照片路徑。清單、頁首與改綁重畫共用 `collection-cover.ts`。遊戲圖片載入失敗時照舊退回，不會改抓組件照片。沒有寫入任何資料表。審查沒有發現需要退回的問題。
- **修正**：英文標示原本會從字中間斷成「Compone／nt photo」。改為只在字與字之間換行、字級改為 10px、左右內距改為 0，截圖已重拍。
- **原 `tsx` 全量測試**：774 項，772 通過，2 失敗。
  - `p3-stage1`：需要 P3 環境，照舊排除。
  - `d1-0023-review`：已知的時好時壞測試，兩個 `confirmedAt` 時間戳差 1 秒。單獨重跑 4 次中 3 次通過。這兩項都與本命令無關。
- **`astro check`**：0 錯誤、0 警告。
- **瀏覽器**：`collection-cover-fallback` 在修正前後共跑了 2 次，都通過；中英文標示對比 16.27:1。其他回歸腳本採用 Codex 的結果，Claude 沒有重跑。
- **觀察**：清單最後一列（#24）在整頁截圖時，照片還在延遲載入，所以只看得到標示。這是 C16 的預期行為，不是錯誤。

