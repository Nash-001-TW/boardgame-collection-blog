# 收藏套組 S3：收藏完成度｜規劃（2026-12-08；SET-Q412～Q420 已於 2026-12-09 採納）

> 對應 CURRENT_TASK #32。上游：[套組規劃 §5](collection-sets-plan-20261126.md)（S3＝必要和選購項目、`7／7` 完成度、願望清單；和實體清點完成度 P0-C 分開顯示）、[S1 設計](collection-sets-s1-design-20261206.md)、[S2 規劃](collection-sets-s2-plan-20261207.md)（皆已上線）。
>
> 狀態：Q412～Q420 **已採納**（2026-12-09 使用者「全部照建議」，DECISION_LOG SET-Q412～Q420；Q416 採 B，其餘採 A）；版面採 **A**（2026-12-10，SET-Q427，§9）；工作命令 `SET-S3-20261208-01` 已授權並在本機實作與驗證（2026-12-10，§11；未提交）；Migration 0034 正式套用與部署尚未授權。以下原文保留起草時的狀態：**候選**。本文件只靜態閱讀程式碼與 Migration，沒有讀正式 D1、沒有執行 SQL、沒有改程式。依 Q412 的結果，**可能需要 Migration 0034**（只新增欄位）。

## 1. 現況核對（2026-12-08，Claude 唯讀）

| # | 項目 | 結論 | 證據 |
| --- | --- | --- | --- |
| 1 | 成員表沒有角色 | `v2_collection_set_members` 只有身分、排序、封存；S1 刻意不存「必要／選購」，留給 S3 | `migrations/0033_collection_sets.sql:16-27`、[S1 設計](collection-sets-s1-design-20261206.md) 第 55 行 |
| 2 | 成員狀態的推導 | 取該身分正式、未封存收藏中「最高狀態」的一筆：已收藏 → 預購中 → 願望清單 → 其他（含 `sold`、`gifted_away`、`not_owned`、`unknown`，一律顯示為未收藏） | [collection-sets.ts](../src/lib/collection-sets.ts) `matched` 子查詢與 `status` CASE |
| 3 | 目前的「收藏進度」 | 含子套組、依身分去重：已收藏數 ÷ 全部成員數；不分必要或選購 | `collection-sets.ts` `counts()`；[sets.astro:119-124](../src/pages/admin/collection/sets.astro:119) |
| 4 | 目前顯示位置 | 摘要區「已收藏 n／m、預購中、願望清單、收藏進度 %」、子套組卡「已收藏 n/m」與進度條、套組目錄每列「n/m」 | `sets.astro:119-160` |
| 5 | 跨套組重複 | API 擋下同一身分出現在兩個未封存套組（Q378），所以子樹內每個身分只有一個角色 | DECISION_LOG SET-Q377～Q381 |
| 6 | 事件紀錄 | `v2_collection_set_events.operation` 有 CHECK 限定 10 種操作，沒有「改角色」；表有不可改、不可刪的觸發器 | `0033:34-60` |
| 7 | 成員寫入 | `writeCollectionSet` 依 `action` 分支，每次寫入加一個 revision 並記一筆事件 | `collection-sets.ts:259-450` |
| 8 | 實體清點完成度（P0-C） | R06 整盒進度仍是候選、暫停；與套組完成度無關 | CURRENT_TASK R06-P0-C |
| 9 | 正式資料 | 2026-12-08 驗收時套組 #1「小小史詩克蘇魯」有 4 名成員，全部已收藏；其他套組數量未讀取 | HANDOFF 2026-12-08 |

## 2. S3 範圍（候選）

1. **必要／選購**：每個成員有角色，預設「必要」。
2. **完成度**：必要成員中已收藏的比例，例如「必要 7／7」；選購另列，不影響完成度。
3. **完整標示**：必要成員全部已收藏時，在套組標題、子套組卡、套組目錄顯示「完整」。
4. **缺少清單**：成員篩選可以只看「還缺的必要項目」。

不做：S4 版本替代、公開網站顯示（Q381）、實體組件是否齊全（P0-C）、自動建立願望清單收藏。

## 3. 完成度規則（候選）

- **分母**：子樹內角色為「必要」的成員身分數（依身分去重，和 S1／S2 一致）。
- **分子**：分母中狀態為「已收藏」的身分數（Q413）。預購中、願望清單照舊另列計數。
- **已售出、已送出**：推導出的狀態不是「已收藏」，算還缺（Q420）。
- **選購**：另列「選購 n／m」（已收藏／全部），不進完成度（Q414）。
- **沒有必要成員**：完成度顯示「—」與「尚未設定必要項目」，不顯示「完整」（Q415）。
- **本套組與含子套組**：沿用 S2 的兩種範圍。摘要區的完成度用「含子套組」；子套組卡與套組目錄各自用自己的子樹。
- **移動成員**：角色跟著成員一起移動。

## 4. 資料模型（依 Q412、Q416，候選 Migration 0034）

```sql
-- 0034_collection_set_member_role.sql（候選，尚未撰寫）
ALTER TABLE v2_collection_set_members
  ADD COLUMN role TEXT NOT NULL DEFAULT 'required' CHECK (role IN ('required','optional'));
```

- 既有成員一律成為「必要」，所以上線後畫面數字不變（目前的收藏進度就等於全部必要時的完成度）。
- 只新增欄位，不重建表、不動觸發器；`ALTER TABLE ADD COLUMN` 帶 `NOT NULL DEFAULT` 與 CHECK，SQLite／D1 支援。
- 改角色的事件：依 Q416 B，記為既有的 `update` 操作，`result_json` 寫明 `{ memberId, role }`；不重建事件表（事件表有不可改、不可刪的觸發器，重建風險高）。
- 寫入照 S1 的守衛：revision 條件式更新、冪等鍵、同一 batch 提交。
- 照慣例走 A1 唯讀預檢 → A2 備份與本機預演 → 正式套用 → 對帳，每一步另行授權。

## 5. 畫面（版面待比較頁確認）

依 B+ 既有結構，只加不改：

- **摘要區**：「收藏進度」改為「完成度（必要項目）」，數字改成必要成員；三格統計下方加一行「選購 n／m」。全部完成時標題旁顯示「完整」徽章。
- **子套組卡、套組目錄**：`n/m` 改為必要成員的完成度；完成時加打勾或「完整」。
- **成員列**：類型欄旁顯示「選購」小標籤（必要不加標籤，避免雜訊）；「⋯」選單加「設為選購／設為必要」。
- **成員篩選**：在「全部收藏狀態」下拉選單加「還缺的必要項目」。
- **加成員彈窗**：不加欄位，新成員預設必要（Q417）。
- 依 AGENTS.md，版面要先做比較頁給使用者確認，再寫工作命令。

## 6. 讀取量

- 角色欄位在既有的成員查詢裡多讀一欄，**不增加查詢**，列數不變。
- 改角色是一次寫入 batch（成員更新、套組 revision、事件各一句），和 S1 其他成員操作同量。

## 7. 待決問題

| 編號 | 問題 | A | B | 建議 |
| --- | --- | --- | --- | --- |
| Q412 | 要不要區分必要／選購 | 要：成員加 `role` 欄位（Migration 0034，預設必要） | 不要：全部成員都算，不需要 Migration | **A**：規劃 §5 的 S3 範圍；例如豪華版的遊戲墊、桌墊可以標為選購，不拉低完成度 |
| Q413 | 完成度算哪些狀態 | 只算「已收藏」；預購中另列 | 「已收藏」＋「預購中」都算 | **A**：預購還沒到手；預購數已在旁邊顯示 |
| Q414 | 選購項目怎麼呈現 | 另列「選購 n／m」，不進完成度 | 完全不統計選購 | **A**：仍看得到選購的收集情況 |
| Q415 | 「完整」標示 | 必要全部已收藏時，標題、子套組卡、目錄顯示「完整」；沒有必要成員時不顯示 | 不另外標示，只看數字 | **A**：套組多時一眼看出哪些已收齊 |
| Q416 | 改角色怎麼記入事件 | 重建事件表，新增 `member_role` 操作，保留全部歷史 | 記為既有的 `update` 操作，`result_json` 寫明成員與角色 | **B**：事件表不可改、不可刪，重建風險高；目前沒有事件歷史畫面，B 不影響使用 |
| Q417 | 新成員的角色 | 預設必要，加入後可在「⋯」選單切換 | 加成員彈窗加「必要／選購」選項 | **A**：多數成員是必要；彈窗維持 SET-PICK 修正後的版面 |
| Q418 | 「還缺什麼」 | 成員篩選加「還缺的必要項目」，不建立任何收藏 | 另外提供一鍵把缺少項目建成願望清單收藏 | **A**：沿用 Q105「未購入不必先建收藏」 |
| Q419 | 公開網站 | 維持不顯示（Q381） | S3 一起公開完成度 | **A**：公開投影是高敏感區，另案處理 |
| Q420 | 已售出、已送出的收藏 | 算還缺（現在不在手上） | 算已收藏（曾經擁有） | **A**：和目前狀態推導一致；花費仍照 S2 Q401 計入 |

## 8. 決策後的下一步

1. 依 Q412～Q420 做版面比較頁（摘要區、子套組卡、目錄、成員列的「選購」標籤與選單），給使用者確認。
2. 版面確認後寫工作命令 `SET-S3-20261208-01`：0034 候選檔、API `member_role` 動作、讀取與完成度計算、畫面、Node 與瀏覽器測試。
3. 照慣例：本機實作與驗證 → 0034 正式套用（A1～A5，另行授權）→ 部署 → 內建瀏覽器驗收。
4. 若 Q412 選 B：不需要 Migration，S3 只剩「完整」標示與缺少清單，工作量小很多。

## 9. 版面比較頁（2026-12-09）

[docs/UI/SET-S3-layout-options.html](UI/SET-S3-layout-options.html)，以現行套組頁（S1 B+＋S2 版面 A）為底，只畫 S3 變動（可用虛線標出）；資料是模擬的，可切換「未收齊／完整／沒有必要項目」三種範例與桌面／375 寬度，成員篩選「還缺的必要項目」可實際操作。

- **A 沿用現版＋標籤**：三格統計的第一格改為「必要項目已收藏 n/m」，下方加一行「選購項目：已收藏 n/m（不計入完成度）」；「收藏進度」改名「完成度（必要項目）」。完整時標題旁綠色「✓ 完整」、子套組卡淺綠「✓ 完整」、套組目錄數字前加 ✓。成員表維持一張，選購成員在類型旁加「選購」小標籤。
- **B 四格統計＋成員分組**：統計改為完成度、選購、預購中、願望清單四格；完整時標題下方綠色橫幅，沒有必要成員時灰色說明。套組目錄完整時數字換成「完整」標籤。成員表分「必要」「選購」兩段小標題，不加逐列標籤；篩選「還缺的必要項目」時隱藏選購段。
- 兩案共用：「⋯」選單加「設為選購／設為必要」；加成員彈窗不變（Q417）；採購花費區不變。
- 內建瀏覽器檢查（2026-12-09，Claude）：A／B × 三種範例 × 桌面／375 共 12 種組合，版面內沒有元素超出；篩選「還缺的必要項目」在「未收齊」範例只留下「獨立劇本：狂歡節之惡」。
- 狀態：~~候選，待使用者選定 A 或 B~~ → ✅ **使用者選定 A（2026-12-10，SET-Q427，已採納）**。

## 10. 工作命令 `SET-S3-20261208-01`（候選，待授權本機實作）

起草：2026-12-10，Claude。依據：SET-Q412～Q420、SET-Q427（皆已採納）。本節是工作命令，**不是執行授權**；需使用者在對話中明確批准後才可開始。

### 10.1 目標

依 §3、Q412～Q420 與版面 A 實作 S3 收藏完成度：成員角色（必要／選購）、完成度、「完整」標示、「還缺的必要項目」篩選。**只在本機實作與驗證**；新增候選 Migration 0034 檔案並只套用到本機與測試資料庫；不碰正式 D1，不推送，不部署，不提交。

### 10.2 核對結果（2026-12-10，Claude 唯讀）

| # | 發現 | 對工作命令的影響 |
| --- | --- | --- |
| 1 | `member_move` 以「封存原列＋在目標套組新增一列」完成（`collection-sets.ts` `insertMember`） | 新增的那一列必須帶入原列的 `role`，否則移動後一律變回必要（違反 §3「角色跟著成員一起移動」） |
| 2 | `event()` 把 `action` 直接寫入 `operation`，而事件表 CHECK 只允許 10 種操作 | `member_role` 必須對應寫成 `update`（Q416 B），`result_json` 加 `memberId`、`role` |
| 3 | `requestHash` 由 `actionFields[action]` 組成 | `actionFields.member_role = ['memberId', 'role']`，同一個冪等鍵改不同角色會回 `IDEMPOTENCY_CONFLICT` |
| 4 | API 的 `/members` PATCH 只接受 `member_remove`、`member_reorder`、`member_move` | 要加 `member_role` |
| 5 | 成員表的 update 觸發器在未封存列更新時會檢查套組未封存 | 改角色不需動觸發器 |
| 6 | 套組目錄 `CollectionSetTree.astro` 顯示 `subtree.owned/subtree.total` | 改為必要成員數字；這個元件同時用在桌面目錄與手機「切換套組」面板 |
| 7 | 依 Q378 同一身分不會出現在兩個未封存套組，但資料表本身允許 | 計數依身分去重時，同一身分只要有任一列是必要就算必要 |
| 8 | `tests/migration-0033.test.ts` 只套用到 0033 為止 | 新增 0034 不影響它；另需新的 `migration-0034.test.ts` |

### 10.3 規格

**A. Migration 0034（候選）**

1. 新增 `migrations/0034_collection_set_member_role.sql`，內容只有一句：
   ```sql
   ALTER TABLE v2_collection_set_members
     ADD COLUMN role TEXT NOT NULL DEFAULT 'required' CHECK (role IN ('required','optional'));
   ```
   不重建表、不動任何觸發器或索引、不改事件表。

**B. 讀取與計算 `src/lib/collection-sets.ts`**

2. `readCollectionSets` 的成員查詢多讀 `m.role`（同一句查詢，不新增查詢）。成員資料多一個 `role: 'required' | 'optional'`。
3. `counts()` 在現有的 `total`、`owned`、`preordered`、`wishlist` 之外，新增（皆依身分去重）：
   - `required`：角色為必要的身分數；同一身分在範圍內有任一列是必要，就算必要（§10.2 #7）。
   - `requiredOwned`：上述身分中狀態為「已收藏」的數量（Q413；已售出、已送出不算，Q420）。
   - `optional`、`optionalOwned`：其餘身分與其中已收藏的數量（Q414）。
   - `complete`：`required > 0 && requiredOwned === required`（Q415）。
   既有欄位與花費計算不變；`direct`、`subtree` 兩種範圍都要有。`?archived=1` 的已封存套組照同一規則計算。

**C. 寫入 `src/lib/collection-sets.ts` 與 `src/lib/collection-sets-api.ts`**

4. `WriteAction` 與 `actionFields` 加 `member_role: ['memberId', 'role']`。`role` 只接受 `'required'`、`'optional'`，其他值回 `400 INVALID_ROLE`。
5. 流程同其他成員操作：讀取成員（不存在或已封存回 `404 SET_MEMBER_NOT_FOUND`）→ 若角色已經相同，回 `409 SET_MEMBER_ROLE_UNCHANGED`（同 `SET_ORDER_BOUNDARY` 的做法，不產生空事件）→ `bump` 套組 revision → 事件 → `UPDATE v2_collection_set_members SET role = ? WHERE id = ?`，同一個 batch 提交。併發由套組 revision 條件擋下。
6. `event()` 新增可選的操作名稱參數；`member_role` 寫入 `operation = 'update'`，`result_json` 為 `{ id, revision, memberId, role }`（Q416 B）。API 回傳同一內容；重送同一請求回 `replayed: true`。
7. `member_move` 的 `insertMember` 寫入原列的 `role`（§10.2 #1）。`member_add` 不帶角色，一律用預設必要（Q417）；移除後再加入視同新成員。
8. `collection-sets-api.ts`：`/members` 的 PATCH 允許 `member_role`。

**D. 畫面（版面 A，依 [比較頁](UI/SET-S3-layout-options.html)）**

9. `sets.astro` 摘要區：
   - 三格統計的第一格改為「必要項目已收藏 `requiredOwned / required`」；沒有必要成員時顯示「—」。預購中、願望清單兩格不變。
   - 三格下方加一行「選購項目：已收藏 n / m（不計入完成度）」；沒有選購成員時不顯示這一行（與比較頁子套組卡的做法一致）。
   - 「收藏進度」改名「完成度（必要項目）」，百分比與進度條改用必要數字；沒有必要成員時文字為「完成度：尚未設定必要項目」、百分比顯示「—」。
   - `complete` 時標題旁顯示綠色「✓ 完整」，進度條改綠色。
10. 子套組卡：第二行改為「第 n 層 · 必要 a/b」，有選購時接「・選購 c/d」；沒有必要成員時寫「尚未設定必要項目」；完整時加淺綠「✓ 完整」，進度條改綠。花費行不變。
11. 套組目錄 `CollectionSetTree.astro`：數字改為 `requiredOwned/required`，完整時數字前加綠色 ✓（帶無障礙名稱「完整」）；沒有必要成員時顯示灰色「—」。手機「切換套組」面板沿用同一元件。
12. 直屬成員列：選購成員在類型旁加紫色「選購」小標籤；必要成員不加。手機寬度時標籤跟著類型一起顯示在第二行。每列加 `data-member-role`。
13. 成員「⋯」選單：在「下移」之後加「設為選購」或「設為必要」（依目前角色只顯示一個），點選後直接送出（同上移／下移，不開對話框），成功後重新載入頁面。
14. 篩選選單：在「全部收藏狀態」之後加「還缺的必要項目」（必要且狀態不是已收藏）；沒有符合的成員時顯示「沒有還缺的必要項目。」，其他篩選維持原文案。
15. 加成員彈窗不變（Q417）；採購花費區不變；公開網站不變（Q419）。
16. 新錯誤碼的提示文案：`SET_MEMBER_ROLE_UNCHANGED`「成員角色已經變更，請重新載入。」、`INVALID_ROLE` 沿用一般錯誤提示。
17. 英文（`?lang=en`）：`Required owned`、`Optional owned: n / m (not counted in completion)`、`Completion (required items)`、`Completion: no required items set`、`Complete`、`Required a/b`、`Optional c/d`、`No required items set`、`Optional`（成員標籤）、`Set as optional`、`Set as required`、`Missing required items`、`No missing required items.`。

**E. 測試**

18. 新增 `tests/migration-0034.test.ts`：0001～0034 可依序套用；0034 只多出 `role` 欄位、其他 schema 不變；既有成員資料全部變成 `required`；`role` 寫入其他值被 CHECK 拒絕；事件表三個觸發器與成員觸發器仍有效。
19. `tests/collection-sets.test.ts` 新增：
    - 完成度只算必要且已收藏；預購中、願望清單、已售出、已送出都不算（Q413、Q420）；
    - 選購另計，不影響完成度（Q414）；沒有必要成員時 `complete` 為 false（Q415）；
    - 本套組與含子套組兩種範圍；同一身分在範圍內有必要列就算必要；
    - `member_role`：改角色成功、revision 加一、事件 `operation = 'update'` 且 `result_json` 含 `memberId`、`role`；重送同一請求回 `replayed`；同一冪等鍵換角色回 `IDEMPOTENCY_CONFLICT`；角色相同回 `SET_MEMBER_ROLE_UNCHANGED`；不合法角色回 `INVALID_ROLE`；舊 revision 回 `REVISION_CONFLICT`；已封存成員回 `SET_MEMBER_NOT_FOUND`；
    - `member_move` 後選購角色保留；`member_add` 預設必要；
    - API：`/members` PATCH 接受 `member_role`，其他路徑拒絕。
20. 讀取量：沿用 S1／S2 合成資料（50 套組、500 成員、300 收藏、600 筆分攤），實測套組頁 GET 的 `rows_read` 並回報，必須低於 30,000，且與 S2 實測值相比不增加查詢句數。
21. `tests/collection-sets-browser.mjs` 擴充：
    - 「未收齊」「完整」「沒有必要項目」三種狀態 × 桌面 1440 與 375 × 中英文截圖，存到 `docs/SET-S3-screenshots/`；
    - 375 寬度無水平溢出；
    - 「⋯」選單改角色後重新載入，標籤、統計、目錄數字正確；
    - 篩選「還缺的必要項目」只留下必要且未收藏的成員，沒有時顯示空狀態文案。
22. 既有測試全部通過：Node 全量、`npm run astro -- check` 0 錯誤、`collection-sets-browser.mjs` 既有案例、收藏詳細頁與側欄腳本。已知的 `admin-collection-detail-browser.mjs --relink` 第 363 行失敗是既有問題，照實回報，不在本命令修。

### 10.4 允許修改

- 新增 `migrations/0034_collection_set_member_role.sql`
- `src/lib/collection-sets.ts`、`src/lib/collection-sets-api.ts`、`src/lib/collection-sets-controller.ts`
- `src/pages/admin/collection/sets.astro`
- `src/components/admin/CollectionSetTree.astro`
- 新增 `tests/migration-0034.test.ts`；`tests/collection-sets.test.ts`、`tests/collection-sets-browser.mjs`
- 若既有測試因 migration 數量或 schema 快照而需要調整（例如 `tests/release-migration-chain.test.ts`），只改斷言，並在回報中逐條說明
- 新增 `docs/SET-S3-screenshots/`
- 本文件 §11 以後（實作回報）

### 10.5 驗收

| 編號 | 條件 |
| --- | --- |
| S3-01 | 0034 只新增 `role` 欄位，預設必要、CHECK 有效，既有 schema 與資料不變 |
| S3-02 | 完成度、選購、完整的計算符合 §3、Q413～Q415、Q420；兩種範圍都正確；依身分去重 |
| S3-03 | `member_role` 寫入：revision、事件 `update` 與 `result_json`、冪等、錯誤碼都符合 §10.3 C |
| S3-04 | 移動成員保留角色；新成員預設必要 |
| S3-05 | 版面符合比較頁 A：三格統計、選購一行、完整徽章、子套組卡、目錄 ✓、「選購」標籤、「⋯」選單、篩選 |
| S3-06 | 三種狀態 × 桌面與 375 × 中英文截圖；375 無水平溢出 |
| S3-07 | 讀取量實測回報，套組頁低於 30,000 列，查詢句數不增加 |
| S3-08 | 公開網站、採購花費、加成員彈窗、收藏詳細頁「所屬套組」行為不變 |
| S3-09 | Node 全量通過；`astro check` 0 錯誤；既有已知失敗照實列出 |
| S3-10 | 沒有修改 §10.4 以外的檔案 |

### 10.6 限制

- 不連網；不碰正式 D1／R2；0034 只套用到本機與測試資料庫；不推送、不部署、不提交。
- **程式依賴 0034**：0034 正式套用並對帳通過前，不得推送 `main`（推送會由 Workers Builds 自動部署，舊資料庫沒有 `role` 欄位，套組頁會讀取失敗）。
- 不改公開網站、系列花費、工作台、事件表結構、S1／S2 已確認的其他版面與文案。
- 照慣例：Claude 審查並重跑 → 使用者確認截圖 → 本機提交 → 0034 正式套用（A1 唯讀預檢 → A2 備份與本機預演 → 正式套用 → 對帳，每步另行授權）→ 推送部署（另需授權）→ 內建瀏覽器驗收。

## 11. 實作回報（2026-12-10，Claude）

授權：使用者 2026-12-10「授權本機實作」。只在本機實作與驗證；0034 只套用到測試資料庫；沒有連正式 D1／R2，沒有推送、部署或提交。

### 11.1 檔案

| 類別 | 檔案 | 摘要 |
| --- | --- | --- |
| 新增 | `migrations/0034_collection_set_member_role.sql` | 一句 `ALTER TABLE ... ADD COLUMN role ... DEFAULT 'required' CHECK (...)` |
| 修改 | `src/lib/collection-sets.ts` | 成員查詢多讀 `m.role`（同一句）；`counts()` 新增 `required`、`requiredOwned`、`optional`、`optionalOwned`、`complete`（依身分去重，有任一必要列就算必要）；`member_role` 寫入（`INVALID_ROLE`、`SET_MEMBER_ROLE_UNCHANGED`、事件 `operation = 'update'`、`result_json` 含 `memberId`、`role`）；`member_move` 新增的那一列帶入原角色 |
| 修改 | `src/lib/collection-sets-api.ts` | `/members` PATCH 接受 `member_role` |
| 修改 | `src/lib/collection-sets-controller.ts` | 「⋯」選單改角色直接送出後重新載入；篩選「還缺的必要項目」與空狀態文案；`SET_MEMBER_ROLE_UNCHANGED` 提示 |
| 修改 | `src/pages/admin/collection/sets.astro` | 版面 A：「必要項目已收藏」、選購一行、「完成度（必要項目）」、標題「✓ 完整」、子套組卡必要／選購與淺綠「完整」、選購小標籤、選單、篩選選項；完整時進度條綠色 |
| 修改 | `src/components/admin/CollectionSetTree.astro` | 目錄改為必要數字，完整加 ✓，沒有必要成員顯示「—」 |
| 新增 | `tests/migration-0034.test.ts` | S3-01 |
| 修改 | `tests/collection-sets.test.ts` | S05 計數斷言加新欄位；新增 S3-02、S3-03/04；S06 加 `member_role` 路徑檢查 |
| 修改 | `tests/collection-sets-browser.mjs` | 新增 S3 區塊（三種狀態、篩選、選單、截圖），結束時還原狀態 |
| 新增 | `docs/SET-S3-screenshots/` | 31 張；S3 專屬為 `set-s3-{incomplete,complete,none}-{1440,375}-{zh-TW,en}.png` |

### 11.2 與 §10 的差異

- 手機寬度時「必要項目已收藏」會在字中間斷行（「必要項目已收／藏」）。加上 `<wbr>` 與 `word-break: keep-all`，只在「必要項目｜已收藏」之間換行；文字不變。
- `--relink` 第 363 行既有失敗這次沒有出現（`admin-collection-detail-browser.mjs --relink` 9 項 PASS）；原因未追查，仍視為可能不穩定。

### 11.3 驗收

| 編號 | 結果 |
| --- | --- |
| S3-01 | ✅ `migration-0034.test.ts`：0001～0034 依序套用；只多 `role` 欄位；既有成員皆為 `required`；CHECK、NOT NULL、唯一性、封存與事件表觸發器仍有效 |
| S3-02 | ✅ S3-02：預購中、願望清單、已售出、已送出都算還缺；選購另計；沒有必要成員不算完整；兩種範圍；同一身分重複時有必要列就算必要 |
| S3-03 | ✅ S3-03/04：revision 加一、事件 `update` 與 `result_json`、重送 `replayed`、冪等衝突、角色相同、不合法角色、舊 revision、已移走成員；事件數等於 revision |
| S3-04 | ✅ 移動後保留選購；移除後再加入為必要 |
| S3-05 | ✅ 瀏覽器腳本逐項比對統計、選購一行、完成度、徽章、目錄、子套組卡、標籤、選單文字、篩選 |
| S3-06 | ✅ 三種狀態 × 1440／375 × 中英文 12 張截圖；375 無水平溢出 |
| S3-07 | ✅ 套組頁 GET 讀取 `100 + 5398 + 6795 = 12,293` 列，與改動前實測相同；查詢仍為 3 句 |
| S3-08 | ✅ 花費、加成員彈窗、收藏詳細頁「所屬套組」既有瀏覽器檢查全數 PASS；公開網站程式未改 |
| S3-09 | ✅ Node 全量 850／850；`astro check` 0 錯誤；`admin-collection-detail-browser.mjs`（74 項）、`--relink`（9 項）、`admin-shell-browser.mjs`（9 項）PASS |
| S3-10 | ✅ 只改 §10.4 允許的檔案（另有本文件、HANDOFF、CURRENT_TASK、PROJECT_STATUS 的紀錄） |

### 11.4 下一步（各需另行授權）

1. ~~使用者看截圖確認版面~~ → ✅ 使用者 2026-12-10「版面確認」。
2. 本機提交（**不推送**）。
3. 0034 正式套用：A1 唯讀預檢 → A2 備份與本機預演 → 正式套用 → 對帳。
4. 推送 `main` 部署（0034 對帳通過後才可推送），內建瀏覽器正式驗收。

## 12. 正式套用 0034

### 12.1 A1 唯讀預檢（2026-12-10，Claude 執行，使用者授權「授權 A1 預檢」）：通過

- 查詢檔在 scratchpad `apply0034/q34.sql`（不加入 Git），只輸出計數。
- 遠端操作：Metadata 1 次（`wrangler deployments list`）、SELECT 2 次（第一次用 `--file` 只回統計、不回結果，改用 `--command` 重跑同一句；各讀 1,412 列）、`PRAGMA foreign_key_check` 1 次（讀 11,264 列）；寫入 0，`changed_db` 皆為 false。

| 項目 | 結果 |
| --- | --- |
| 流量 | 100% `49c446c5`（2026-12-09 09:53 台北建立；S3 程式未部署） |
| ledger／最後一筆／0034 筆數 | 33／`0033_collection_sets.sql`／0 |
| schema 物件／資料表／觸發器 | 344／66／169（與 0033 套用後 A4 相同） |
| 成員表欄位／`role` 欄位 | 8／0 |
| 套組（未封存）／成員（未封存）／套組事件 | 1（1）／4（4）／5 |
| 收藏／副本／NotBGG | 266／15／1 |
| 外鍵違反 | 0 |

- 判斷：正式環境停在 0033，沒有 `role` 欄位，可以套用 0034。套用後既有 4 名成員都會是「必要」，套組 #1 的數字不變。
- 舊程式（`49c446c5`）的成員查詢與新增都不指定 `role`，套用 0034 後仍可運作；因此順序是先套用 0034、對帳，再部署 S3 程式。
- 下一步：A2 備份（官方 Export 1 次）與本機預演，需另行授權。→ 已於 2026-12-10 完成（§12.2）。

### 12.2 A2 備份與本機預演（2026-12-10，Claude 執行，使用者授權「授權 A2」）：通過

- **套用檔** scratchpad `apply0034/0034-apply.sql`（不加入 Git）：分支 `set-s3-20261208-01`（`5e5c495`）的 0034，LF，SHA-256 `932f02d3…7206`，與工作樹相同；再加上 `INSERT INTO d1_migrations(name) VALUES ('0034_collection_set_member_role.sql');`。合併後 SHA-256 `a57f103f733e9542ce51c241729404236c49645ffc6a1d0043ab726e62d52f12`。
- **官方 Export 1 次（唯讀）**：
  - 位置：`D:/CodexHome/private-0034-backup-cb0857173a83/boardgame-collection-db-before-0034.sql`，2,340,581 bytes。
  - SHA-256：`495dbe0b5f143716bce6f29dc4f486f89f236db53b5507d5930150fb7c006900`。
  - 資料夾在專案外，已停用權限繼承，只有 `TRANMAX\031202` 有 FullControl；不加入 Git；備份內容沒有輸出。Wrangler 另外印出的一小時有效下載連結沒有記錄。
- **還原**（演練腳本 scratchpad `apply0034/rehearse0034.mjs`，只輸出計數與 PASS／FAIL）：
  - 匯出檔有觸發器排在它引用的資料表之前，直接執行會失敗；改為切成 7,507 句，依「建表 → 資料 → 索引、檢視、觸發器」順序還原，外鍵在還原時關閉、之後明確檢查。
  - 還原後與 A1 相同：ledger 33、成員表 8 欄、套組／成員／事件 1／4／5、收藏／副本／NotBGG 266／15／1。schema 343／65／169，正式環境 344／66／169，差的是 D1 內部表 `_cf_KV`（與 0033 時相同）。
- **在交易中套用**：19／19 通過。
  - ledger +1（最後一筆 0034）；schema 物件、資料表、觸發器數不變；成員表多 `role` 一欄（NOT NULL、預設 `'required'`）。
  - 其他物件定義雜湊、其他資料表資料雜湊、成員表既有欄位、0034 之前的 ledger 都不變；4 名既有成員都是 `required`。
  - 外鍵檢查 0 筆，完整性檢查 ok。
- **真實資料試寫**（savepoint，之後回滾）：一名真實成員改為 `optional` 成功；`'extra'`、NULL 被擋；事件表仍不可刪；`member_role` 操作仍被事件表 CHECK 擋下（所以程式寫成 `update`，Q416 B）；回滾後 4 名都是 `required`。
- **重複套用**被拒（`duplicate column name: role`），且沒有留下變更。
- 遠端操作：Export 1 次，寫入 0。
- 下一步：A3 正式套用（正式寫入 1 次，`wrangler d1 execute --remote --file 0034-apply.sql`，套用前再確認雜湊、流量與 A1 查詢）與 A4 對帳，需另行授權。→ 已於 2026-12-10 完成（§12.3～§12.4）。

### 12.3 A3 正式套用（2026-12-10，使用者授權「授權 A3～A4」）：成功

- **套用前確認**：套用檔 SHA-256 `a57f103f…2f12` 不變；流量 100% `49c446c5`；A1 查詢結果完全相同（SELECT 1 次）。
- **正式寫入 1 次**（台北 10:22:15～10:22:22）：
  - 指令：`wrangler d1 execute boardgame-collection-db --remote --json --yes --file 0034-apply.sql`，沒有使用 `migrations apply`。
  - 結果：結束碼 0、`success: true`、`changed_db: true`；執行 2 個查詢，讀 348 列、寫 4 列，`last_row_id` 34，大小 2.21 MB。

### 12.4 A4 套用後唯讀對帳：通過

| 項目 | 結果 | 預期 |
| --- | --- | --- |
| ledger／最後一筆／0034 筆數 | 34／`0034_collection_set_member_role.sql`／1 | 相符 |
| schema 物件／資料表／觸發器 | 344／66／169（與 A1 相同） | 相符（ALTER 只改表定義） |
| 成員表欄位／`role` 欄位／定義含 `DEFAULT 'required'` | 9／1／是 | 相符 |
| 套組／成員／事件 | 1／4／5；4 名皆為 `required` | 相符 |
| 收藏／副本／NotBGG | 266／15／1（與 A1 相同） | 相符 |
| 外鍵違反 | 0 | 相符 |

- **網站抽查**（不登入）：`/`、`/en/`、`/collection/`、`/en/collection/` 回 200；`/admin/`、`/admin/collection/sets`、`/api/admin/collection-sets` 回 302 轉到 Access。流量仍是 `49c446c5`；舊程式不讀 `role`，新增成員時用預設值，不受影響。
- **A1～A4 遠端操作合計**：Metadata 3、SELECT 4、`foreign_key_check` 2、Export 1、正式寫入 1、HTTP 7。
- **S3 程式尚未部署**：分支 `set-s3-20261208-01`（`5e5c495`）仍未合併、未推送；合併到 `main` 並推送部署需另行授權，之後以內建瀏覽器正式驗收。

## 13. 部署與正式驗收（2026-12-10，使用者授權「授權合併部署」）：通過

- **合併與推送**：分支 `set-s3-20261208-01` 快轉合併到 `main`（`1bf5174` → `560ac48`，含 `5e5c495` 程式與 `560ac48` 0034 紀錄），台北 10:24:59 推送。
- **部署**：Workers Builds 自動部署，新版本 `170b7b5a`（台北 10:26:09 建立，流量 100%）；前一版 `49c446c5`。
- **正式驗收**（內建瀏覽器，使用者登入 Access 後；只讀畫面，未改角色、未儲存）：

| 項目 | 結果 |
| --- | --- |
| 套組 #1「小小史詩克蘇魯」摘要 | 「必要項目已收藏 4 / 4」、「完成度（必要項目）100%」、標題旁綠色「✓ 完整」；沒有選購成員，所以沒有選購一行 |
| 套組目錄 | 「✓4/4」 |
| 成員 | 4 名皆 `required`，沒有「選購」標籤；「⋯」選單有「設為選購」（未點選） |
| 篩選 | 有「還缺的必要項目」；選取後 0 列、顯示「沒有還缺的必要項目。」；改回全部後 4 列 |
| 英文 | `Required owned 4 / 4`、`Completion (required items) 100%`、`Complete`、`Set as optional`、`Missing required items` |
| 寬度 | 1280 與 375 都沒有水平溢出；375 的「必要項目／已收藏」在預期位置換行 |
| 採購花費 | TWD 2,038 與 2026-12-08 驗收時相同 |

- S3 結案；S4（版本替代）未開始。
