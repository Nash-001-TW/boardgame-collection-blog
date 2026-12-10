# 收藏套組 S4：版本替代｜規劃（2026-12-10；SET-Q428～Q437 已採納）

> 對應 CURRENT_TASK #32。上游：[套組規劃 §5](collection-sets-plan-20261126.md)（S4＝新舊出版的替代完成路徑，「舊版完整」或「新版完整」；混用新舊版的對應規則；需要 Migration）、[S1 設計](collection-sets-s1-design-20261206.md)、[S2 規劃](collection-sets-s2-plan-20261207.md)、[S3 規劃](collection-sets-s3-plan-20261208.md)。
>
> 狀態：Q428～Q437 **已採納**（2026-12-10 使用者「全部照建議」，DECISION_LOG SET-Q428～Q437；Q436 採 B，Q428 採 B，其餘採 A）；版面已選 A（SET-Q438）；工作命令 `SET-S4-20261210-01` 已起草（§10，候選）；本機實作、Migration 0035 正式套用與部署尚未授權。以下原文保留起草時的狀態：**候選**。本文件只靜態閱讀程式碼、Migration 與決策紀錄，沒有讀正式 D1、沒有執行 SQL、沒有改程式。依 Q428 的結果，**需要 Migration 0035**（只新增表）。

## 1. 要解決的情境

以《詭鎮奇談卡牌版》的一個循環為例（名稱與內容是示意，不是正式資料）：

| 出版方式 | 商品 | 內容 |
| --- | --- | --- |
| 舊版 | 大型擴充（1 盒）＋神話包（6 包） | 玩家卡＋劇本，必須 7 樣都有才完整 |
| 新版 | 調查員擴充（1 盒） | 該循環全部玩家卡 |
| 新版 | 劇本擴充（1 盒） | 該循環全部劇本 |

S3 上線後，若把這 9 樣都設為「必要」，只收舊版的人永遠是 7/9，不會「完整」；把新版設為「選購」又不對，因為只收新版的人才是常見情形。S4 要表達的是：

1. **擇一完成**：「舊版 7 樣都有」或「新版 2 盒都有」，任一條路收齊就算完成。
2. **混用**：只要「玩家卡」與「劇本」兩部分各自被某一版滿足就算完成。例如有新版調查員擴充＋舊版全套，或舊版全套之外另買了新版劇本擴充，都算完整。

## 2. 現況核對（2026-12-10，Claude 唯讀）

| # | 項目 | 結論 | 證據 |
| --- | --- | --- | --- |
| 1 | 成員角色 | 只有 `required`／`optional`（S3，0034）；沒有「多選一」的概念 | `migrations/0034_collection_set_member_role.sql`、`collection-sets.ts:12-13` |
| 2 | 完成度計算 | `counts()` 依身分去重：必要身分中已收藏的數量；`complete = required > 0 && requiredOwned === required` | `collection-sets.ts:143-166` |
| 3 | 範圍 | 摘要用「含子套組」，子套組卡與目錄各用自己的子樹 | S3 §3、`sets.astro` |
| 4 | 跨套組重複 | API 擋下同一身分出現在兩個未封存套組（Q378）；資料表允許 | DECISION_LOG SET-Q377～Q381 |
| 5 | 事件紀錄 | 事件表 CHECK 限定 10 種操作，不可改、不可刪；S3 改角色記為 `update`（Q416 B） | `0033:34-60`、DECISION_LOG SET-Q416 |
| 6 | 成員移動 | `member_move` 封存原列、在目標套組新增一列（成員 id 會變） | `collection-sets.ts` `insertMember` |
| 7 | 新舊版等效資料 | 系統沒有任何相關欄位（原規劃 §2 #16 已記錄） | 全 repo |
| 8 | 正式資料 | 2026-12-10 驗收時只有套組 #1（4 名成員，全部必要、已收藏），沒有新舊版並存的套組 | S3 規劃 §13 |

## 3. 候選模型：替代組（依 Q428 B）

- **替代組**（例如「玩家卡」「劇本」）屬於一個套組，代表一個「必須有其中一種」的需求。
- 每個替代組有 **2 個以上方案**（例如「舊版」「新版」），每個方案是該套組的一組直屬成員（Q429）。
- **方案滿足**：方案內每個成員都「已收藏」（和 S3 Q413、Q420 相同：預購中、願望清單、已售出、已送出都算還缺）。
- **替代組滿足**：任一方案滿足。
- 同一成員可以出現在多個替代組的方案裡（Q430）：舊版大盒與神話包同時是「玩家卡・舊版」與「劇本・舊版」的成員，所以舊版全套會同時滿足兩組；新版只買調查員擴充時，只滿足「玩家卡」。
- **完成度**（Q431）：每個替代組算 1 個必要單位。
  - 分母 = 不屬於任何替代組的必要成員數（S3 規則）＋替代組數。
  - 分子 = 其中已收藏的必要成員數＋已滿足的替代組數。
  - 子樹範圍照 S3：父套組加總子套組的單位。
- **屬於替代組的成員不看 S3 角色**（Q432）：它們只透過替代組影響完成度，不再單獨算進「必要」或「選購」。
- **選購**：不屬於任何替代組的選購成員照 S3 另列。

上表情境的結果：

| 已收藏 | 玩家卡 | 劇本 | 完成度 |
| --- | --- | --- | --- |
| 舊版 7 樣 | ✓（舊版） | ✓（舊版） | 2/2 完整 |
| 新版 2 盒 | ✓（新版） | ✓（新版） | 2/2 完整 |
| 新版調查員擴充＋舊版 3 包 | ✓（新版） | 舊版 3/7、新版 0/1 | 1/2 |
| 舊版大盒＋新版劇本擴充 | 舊版 1/7、新版 0/1 | ✓（新版） | 1/2 |

## 4. 資料模型（候選 Migration 0035）

```sql
-- 0035_collection_set_alternatives.sql（候選，尚未撰寫）
CREATE TABLE v2_collection_set_alternatives (        -- 替代組
  id INTEGER PRIMARY KEY,
  set_id INTEGER NOT NULL REFERENCES v2_collection_sets(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,                                -- 例：玩家卡、劇本
  sort_order INTEGER NOT NULL DEFAULT 0,
  archived_at TEXT
);
CREATE TABLE v2_collection_set_alternative_options ( -- 方案
  id INTEGER PRIMARY KEY,
  alternative_id INTEGER NOT NULL REFERENCES v2_collection_set_alternatives(id) ON DELETE RESTRICT,
  label TEXT NOT NULL,                               -- 例：舊版、新版（Q437 自由文字）
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE v2_collection_set_option_members (      -- 方案成員
  option_id INTEGER NOT NULL REFERENCES v2_collection_set_alternative_options(id) ON DELETE RESTRICT,
  member_id INTEGER NOT NULL REFERENCES v2_collection_set_members(id) ON DELETE RESTRICT,
  PRIMARY KEY (option_id, member_id)
);
```

- 觸發器（細節在工作命令再定）：方案成員必須是同一套組、未封存的直屬成員（Q429）；替代組名稱、方案標籤去空白後不可空白；套組已封存時不能新增或修改。
- 每次編輯仍走套組 revision、冪等鍵與同一 batch（S1 守衛）；事件記為既有的 `update`，`result_json` 寫明替代組的變更（Q434 A），不重建事件表。
- 移除或移動屬於方案的成員時擋下（Q436 B），要先從方案移除，避免方案被悄悄改空。
- 只新增表，不改既有表、觸發器與事件表；舊程式不讀新表，可以先套用 0035 再部署。

## 5. 畫面（版面待比較頁確認，Q435）

- **摘要區**：「必要項目已收藏 n/m」改為以「單位」計（每個替代組算 1）；有替代組時加一行說明「含 k 個替代組」。完整標示規則不變。
- **新增「替代組」區塊**（在直屬成員之前）：每組一列，例「玩家卡：✓ 新版」「劇本：舊版 3/7・新版 0/1」；展開看各方案成員。
- **建立／編輯**：對話框輸入替代組名稱，新增方案（標籤＋勾選直屬成員）；至少 2 個方案、每個方案至少 1 名成員。
- **成員列**：屬於替代組的成員在類型旁標示所屬方案（例「劇本・舊版」），不顯示「選購」標籤，「⋯」選單不提供「設為選購／必要」。
- **篩選「還缺的必要項目」**：加上「尚未滿足的替代組中，最接近完成那個方案缺少的成員」（Q433）。
- 子套組卡、套組目錄：數字改用單位，規則同摘要。
- 公開網站不顯示（沿用 Q381、Q419）。

## 6. 讀取量

- 套組頁 GET 多 1 句查詢（替代組＋方案＋方案成員一次讀出），列數與替代組規模成正比；S3 實測 12,293 列，預期增加很少。工作命令要用合成資料實測並回報，仍須低於 30,000。

## 7. 待決問題

| 編號 | 問題 | A | B | 建議 |
| --- | --- | --- | --- | --- |
| Q428 | 用什麼模型表達新舊版 | **路徑**：整個套組的成員分成「舊版／新版」兩條路徑，任一條收齊就完成；不支援混用 | **替代組**：套組內可建多個替代組（如「玩家卡」「劇本」），每組多選一方案；同一成員可屬於多組，所以能混用 | **B**：原規劃 S4 明確要求「混用新舊版的對應規則」，A 做不到；B 在只有一組時就等於 A |
| Q429 | 方案成員的範圍 | 只能是同一套組的直屬成員 | 子樹內任何成員 | **A**：計算與畫面都只看一個套組；新舊版通常放在同一個循環套組內 |
| Q430 | 同一成員能否屬於多個替代組 | 可以 | 不行 | **A**：舊版大盒同時含玩家卡與劇本，必須能同時滿足兩組 |
| Q431 | 完成度怎麼算 | 每個替代組算 1 個必要單位，與其他必要成員一起計 | 以「目前最接近完成的方案」的成員數展開計算 | **A**：數字穩定，不會因為多買一包而分母跳動 |
| Q432 | 屬於替代組的成員的 S3 角色 | 不看角色，只透過替代組影響完成度 | 方案內也能再標選購 | **A**：規則單純；方案本身就是「這幾樣都要有」 |
| Q433 | 未滿足時顯示什麼 | 各方案進度都列出（「舊版 3/7・新版 0/1」），「還缺」篩選以最接近完成的方案為準 | 只顯示「未滿足」 | **A**：使用者能看出補哪一條路比較近 |
| Q434 | 編輯替代組怎麼記事件 | 記為既有 `update`，`result_json` 寫明變更（同 Q416 B） | 重建事件表新增操作 | **A**：事件表不可改、不可刪，重建風險高 |
| Q435 | 版面 | Claude 依決策做比較頁（2 個方案），使用者選定後寫工作命令 | 直接寫工作命令 | **A**：依 AGENTS.md 的 Admin UI 規則 |
| Q436 | 移除或移動屬於方案的成員 | 自動從方案移除 | 擋下並提示先從方案移除 | **B**：避免方案被悄悄改空、完成度意外變動 |
| Q437 | 方案標籤 | 自由文字（例：舊版、新版、第二版、修訂版） | 固定「舊版／新版」 | **A**：不同遊戲的版本名稱不同 |

不在本階段：Q107（同一遊戲屬於多個套組，仍在 #33 共用配件討論）、公開網站顯示、自動判斷新舊版等效（BGG 沒有可靠資料，一律由使用者手動建立）。

## 8. 決策後的下一步

1. 依 Q428～Q437 做版面比較頁（`docs/UI/SET-S4-layout-options.html`），使用者選定。
2. 寫工作命令 `SET-S4-20261210-01`：0035 候選檔、API、完成度計算、畫面、Node 與瀏覽器測試、讀取量實測。
3. 照慣例：本機實作與驗證 → 使用者確認截圖 → 本機提交 → 0035 正式套用（A1～A4，各自授權）→ 推送部署（另需授權）→ 內建瀏覽器驗收。
4. 若 Q428 選 A：只需要成員層級的路徑欄位，Migration 與畫面都比較小，但不支援混用。

## 9. 版面比較頁（2026-12-10，Q435 A；待使用者選定）

檔案：[docs/UI/SET-S4-layout-options.html](UI/SET-S4-layout-options.html)（離線單檔，示意資料：敦威治遺產循環，替代組「玩家卡」「劇本」，各分舊版 7 樣／新版 1 盒；另有 1 個不屬於替代組的必要成員與 1 個選購成員）。可切換版面 A／B、範例（混用未完成、舊版全套、新版全套）、桌面／手機 375，並可關閉 S4 變動虛線。

| 方案 | 內容 |
| --- | --- |
| **A 獨立「替代組」區塊** | 在直屬成員之前新增一張卡片：每組顯示名稱、是否滿足、各方案進度（最接近完成的方案加框）；展開可看各方案成員與收藏狀態，並在此編輯或刪除 |
| **B 併入摘要＋管理對話框** | 不新增卡片：摘要區完成度下方每組一行（已滿足顯示「✓ 方案」，未滿足列各方案進度）；「管理替代組」按鈕開對話框查看成員與編輯 |

兩案共用：「必要項目已收藏」以單位計（Q431）；成員類型旁標示所屬「替代組・方案」，可有多個（Q430），不顯示「選購」（Q432）；「⋯」選單的角色切換、移到其他套組、從套組移除停用並說明原因（Q432、Q436）；建立／編輯對話框（Q437、Q429）；「還缺的必要項目」篩選（Q433）。

Claude 自檢（內建瀏覽器，2026-12-10）：12 種組合（2 版面 × 2 寬度 × 3 範例）完成度分別為 2/3、3/3、3/3，「✓ 完整」只在兩個全套範例出現；沒有元素水平溢出；混用範例的「還缺」篩選列出大型擴充與神話包 4～6（劇本以最接近完成的舊版 3/7 為準）。手機版「必要項目已收藏」比照 S3 改在詞間換行。

## 10. 工作命令 `SET-S4-20261210-01`（候選，待授權本機實作）

起草：2026-12-10，Claude。依據：SET-Q428～Q437、SET-Q438（版面 A），皆已採納。本節是工作命令，**不是執行授權**；需使用者在對話中明確批准後才可開始。

### 10.1 目標

依 §3、Q428～Q437 與版面 A 實作替代組：資料表、寫入、完成度計算、畫面與測試。**只在本機實作與驗證**；新增候選 Migration 0035，只套用到本機與測試資料庫；不碰正式 D1，不推送，不部署，不提交。

### 10.2 核對結果（2026-12-10，Claude 唯讀）

| # | 發現 | 對工作命令的影響 |
| --- | --- | --- |
| 1 | 封存套組時，觸發器 `v2_collection_sets_archive_members` 把成員一起封存並標 `archived_with_set = 1`，還原時只還原這些成員（`0033:111-120`） | 方案成員可以保留指向這些成員；套組還原後替代組自然恢復，不需另外處理 |
| 2 | 使用者移除成員（`member_remove`）與移動成員（`member_move` 封存原列）都是把成員列 `archived_at` 設值，且 `archived_with_set = 0` | Q436 的「擋下」可以用 0035 的觸發器在資料庫層實作：成員以 `archived_with_set = 0` 封存、且仍屬於未刪除替代組的方案時，`RAISE(ABORT, 'SET_MEMBER_IN_ALTERNATIVE')`；API 另做預先檢查，給出明確錯誤 |
| 3 | 事件表 CHECK 只允許 10 種操作（`0033:39`） | 替代組的建立、編輯、刪除一律寫 `operation = 'update'`（Q434），`result_json` 加 `alternative`（`{ id, op: 'create'｜'update'｜'delete' }`） |
| 4 | 套組本身的 PATCH（`/api/admin/collection-sets/{id}`）只允許 `update`、`move`、`reorder`、`archive`、`restore`（`collection-sets-api.ts:27-28`） | 新增 `alternative_save`、`alternative_delete` 兩個動作，走同一個 PATCH，沿用 Origin、冪等鍵、revision 與限流 |
| 5 | `requestHash` 由 `actionFields[action]` 組成 | `alternative_save` 的欄位是 `alternativeId`、`name`、`options`（陣列）；雜湊前要固定順序序列化，同一冪等鍵送不同內容回 `IDEMPOTENCY_CONFLICT` |
| 6 | 成員讀取已是單一查詢（S3） | 替代組另用 1 句查詢一次讀出替代組、方案、方案成員（§6），不逐組查詢 |
| 7 | 目前正式資料只有套組 #1，沒有替代組 | 0035 只新增表，不需要轉換資料 |

### 10.3 規格

**A. Migration 0035（候選）`migrations/0035_collection_set_alternatives.sql`**

1. 新增三張表（欄位依 §4）：`v2_collection_set_alternatives`（`id`、`set_id`、`name`、`sort_order`、`archived_at`、`created_at`）、`v2_collection_set_alternative_options`（`id`、`alternative_id`、`label`、`sort_order`）、`v2_collection_set_option_members`（`option_id`、`member_id`，主鍵兩欄）。外鍵 `ON DELETE RESTRICT`；`name`、`label` 用 CHECK 擋空白（`length(trim(x)) > 0`）與長度上限（名稱 40、標籤 20 字元）。
2. 觸發器：
   - 方案成員只能是同一套組、未封存的直屬成員（Q429），否則 `SET_MEMBER_INVALID`；
   - 替代組所屬套組必須未封存，否則 `SET_ARCHIVED`（新增與修改都檢查）；
   - 成員以 `archived_with_set = 0` 封存、且仍屬於未刪除替代組的方案時 `SET_MEMBER_IN_ALTERNATIVE`（Q436，§10.2 #2）。
3. 不改既有表、索引、觸發器與事件表。舊程式不讀新表，**可以先套用 0035 再部署**。

**B. 讀取與計算 `src/lib/collection-sets.ts`**

4. `readCollectionSets` 多 1 句查詢，讀出未刪除替代組、方案與方案成員（已封存套組在 `?archived=1` 時一併讀出），組成 `alternatives: { id, name, sortOrder, options: { id, label, memberIds[] }[] }[]` 掛在各套組上。
5. 完成度（Q431、Q432）：
   - 先把「屬於任一未刪除替代組方案」的成員身分排除在 S3 的必要／選購計數之外；
   - 方案滿足 = 方案內每個成員的身分狀態為「已收藏」（Q413、Q420）；替代組滿足 = 任一方案滿足；
   - `required` 改為「其餘必要身分數 ＋ 替代組數」，`requiredOwned` 改為「其餘已收藏必要身分數 ＋ 已滿足替代組數」；`complete` 規則不變；
   - 子樹範圍：每個套組的替代組只在該套組計算一次，父套組加總子孫的單位；
   - 另外回傳每組的 `met`（已滿足的方案 id，沒有則 null）、各方案 `have/total`、`nearest`（Q433：已收藏比例最高者，同比例取缺少數較少者，再同取排序在前者）。
6. 篩選「還缺的必要項目」：其餘必要且未收藏的成員，加上未滿足替代組中 `nearest` 方案裡未收藏的成員（Q433）。

**C. 寫入 `src/lib/collection-sets.ts`、`src/lib/collection-sets-api.ts`**

7. `alternative_save`：欄位 `alternativeId`（新增時省略或 null）、`name`、`options: { label, memberIds[] }[]`。驗證：至少 2 個、最多 6 個方案；每個方案 1～30 名成員且不重複；標籤在同一組內不可重複；成員必須是該套組未封存的直屬成員。新增時建立替代組與方案；編輯時更新名稱，**刪除該組原有的方案與方案成員再重建**（方案列只是設定，歷史由事件 `result_json` 保留）。一律 `bump` 套組 revision、寫 `update` 事件，同一個 batch 提交。
8. `alternative_delete`：欄位 `alternativeId`；設 `archived_at`（保留列，不實體刪除），同樣 bump 與事件。
9. 錯誤碼：`INVALID_ALTERNATIVE`（結構或數量不符）、`ALTERNATIVE_NOT_FOUND`（404）、`SET_MEMBER_INVALID`、`SET_MEMBER_IN_ALTERNATIVE`（409，Q436）。`member_remove`、`member_move` 先查方案成員，命中時回 `SET_MEMBER_IN_ALTERNATIVE`，並把觸發器訊息對應到同一錯誤碼。
10. `member_role` 對屬於替代組的成員仍可寫入（角色欄位保留），但畫面不提供（Q432）；計算時不看角色。

**D. 畫面（版面 A，依 [比較頁](UI/SET-S4-layout-options.html)）**

11. 摘要區：「必要項目已收藏」與完成度改用 B.5 的單位；有替代組時，選購那一行前加「含 k 個替代組，每組算 1 項」；沒有替代組時與 S3 完全相同。
12. 直屬成員之前新增「替代組（k）」卡片，只在有替代組或可編輯時顯示：
    - 每組：名稱、「✓ 已滿足：方案」或「未滿足」、各方案進度 chip（`nearest` 加框）；
    - 「查看各方案成員・編輯」展開各方案成員與收藏狀態，下方「編輯」「刪除替代組」；
    - 卡片標題旁「＋ 替代組」；套組已封存時不顯示編輯按鈕。
13. 建立／編輯對話框：名稱、方案（標籤＋勾選直屬成員）、「＋ 方案」與移除方案；送出前前端檢查與 C.7 相同的規則；刪除要確認。
14. 成員列：屬於方案的成員在類型旁顯示「替代組・方案」標籤（可多個），不顯示「選購」；「⋯」選單的「設為選購／必要」「移到其他套組」「從套組移除」停用並附說明（Q432、Q436）。
15. 子套組卡與套組目錄 ✓ 數字改用單位（規則同摘要）。
16. 英文（`?lang=en`）：`Alternatives`、`Satisfied: {label}`、`Not satisfied`、`View options · Edit`、`Delete alternative`、`+ Alternative`、`Includes {k} alternatives, each counted as 1`、`Not available for alternative members`、`Remove it from the alternative first`，對話框欄位比照。
17. 錯誤提示：`SET_MEMBER_IN_ALTERNATIVE`「這個成員屬於替代組，請先從方案移除。」、`INVALID_ALTERNATIVE`「替代組至少要有 2 個方案，每個方案至少 1 名成員。」、`ALTERNATIVE_NOT_FOUND`「替代組已不存在，請重新載入。」
18. 公開網站不變；採購花費、加成員彈窗、收藏詳細頁「所屬套組」不變。

**E. 測試**

19. 新增 `tests/migration-0035.test.ts`：0001～0035 依序套用；只新增三張表與觸發器，既有 schema 不變；CHECK、外鍵與三個觸發器有效（跨套組成員、已封存成員、已封存套組、移除方案成員被擋、封存套組時連同成員封存不被擋、還原後恢復）。
20. `tests/collection-sets.test.ts`：§3 表格四種情境的完成度；混用；同一成員屬於兩組；替代組成員不計 S3 必要／選購；沒有替代組時結果與 S3 相同；子樹加總；`nearest` 規則與篩選；`alternative_save`／`alternative_delete` 的 revision、事件 `update` 與 `result_json`、冪等重送、`IDEMPOTENCY_CONFLICT`、`REVISION_CONFLICT`、各錯誤碼；`member_remove`／`member_move` 被擋；API 路徑與方法檢查。
21. 讀取量：沿用 S1～S3 合成資料，另加 50 個替代組（每組 2～3 方案、共約 300 列方案成員），實測套組頁 GET `rows_read` 並回報，低於 30,000；查詢句數只比 S3 多 1。
22. `tests/collection-sets-browser.mjs` 擴充：建立替代組（混用未完成）→ 截圖 → 補成滿足 → 截圖；桌面 1440 與 375 × 中英文，存到 `docs/SET-S4-screenshots/`；375 無水平溢出；成員選單停用項目與說明；篩選結果；編輯、刪除替代組；測試結束還原資料。
23. 既有測試全部通過：Node 全量、`npm run astro -- check` 0 錯誤、`collection-sets-browser.mjs` 既有案例（S1～S3）、收藏詳細頁與側欄腳本。已知不穩定項目照實回報。

### 10.4 允許修改

- 新增 `migrations/0035_collection_set_alternatives.sql`
- `src/lib/collection-sets.ts`、`src/lib/collection-sets-api.ts`、`src/lib/collection-sets-controller.ts`
- `src/pages/admin/collection/sets.astro`、`src/components/admin/CollectionSetTree.astro`
- 新增 `tests/migration-0035.test.ts`；`tests/collection-sets.test.ts`、`tests/collection-sets-browser.mjs`
- 若既有測試因 migration 數量或 schema 快照需要調整，只改斷言並逐條說明
- 新增 `docs/SET-S4-screenshots/`；本文件 §11 以後

### 10.5 驗收

| 編號 | 條件 |
| --- | --- |
| S4-01 | 0035 只新增三張表與觸發器；既有 schema 與資料不變；觸發器與 CHECK 有效 |
| S4-02 | 完成度符合 §3 表格與 Q430～Q432；沒有替代組時與 S3 相同；子樹正確 |
| S4-03 | Q433：各方案進度、`nearest`、「還缺」篩選正確 |
| S4-04 | `alternative_save`／`alternative_delete`：revision、事件 `update`、冪等、錯誤碼符合 §10.3 C |
| S4-05 | Q436：移除或移動方案成員被擋（API 與觸發器）；封存與還原套組不受影響 |
| S4-06 | 版面符合比較頁 A；中英文；375 無水平溢出；截圖齊全 |
| S4-07 | 讀取量實測回報，低於 30,000 列，查詢句數只多 1 |
| S4-08 | 公開網站、採購花費、加成員彈窗、收藏詳細頁不變 |
| S4-09 | Node 全量通過；`astro check` 0 錯誤；既有已知問題照實列出 |
| S4-10 | 沒有修改 §10.4 以外的檔案 |

### 10.6 限制

- 不連網；不碰正式 D1／R2；0035 只套用到本機與測試資料庫；不推送、不部署、不提交。
- **程式依賴 0035**：0035 正式套用並對帳通過前，不得推送 `main`（推送即部署，舊資料庫沒有新表，套組頁會讀取失敗）。
- 不改公開網站、事件表結構、S1～S3 已確認的其他版面與文案。
- 照慣例：Claude 審查並重跑 → 使用者確認截圖 → 本機提交（新分支）→ 0035 正式套用（A1 唯讀預檢 → A2 備份與本機預演 → 正式套用 → 對帳，每步另行授權）→ 推送部署（另需授權）→ 內建瀏覽器驗收。

### 10.7 本命令新增、需使用者留意的設計細節（不是規則變更）

- 方案數上限 6、每方案成員上限 30、名稱 40 字元、標籤 20 字元：沿用 S1 成員與名稱的量級，比較頁沒有提到；如需不同數字請在授權時指出。
- 編輯替代組時方案列「刪除再重建」，刪除替代組則只標記封存：方案只是設定，變更內容完整記在事件 `result_json`。

## 11. 實作回報（2026-12-10，Claude）

依使用者「授權本機實作」執行 §10。**狀態：已實作、本機已驗證；未提交、未推送、未部署；0035 只套用到本機與測試資料庫，正式 D1 未動。**

### 11.1 變更檔案

| 類型 | 檔案 | 摘要 |
| --- | --- | --- |
| 新增 | `migrations/0035_collection_set_alternatives.sql` | 三張表（替代組、方案、方案成員）、2 個索引＋方案成員反查索引、9 個觸發器。SHA-256 `01d09b26…54da15` |
| 修改 | `src/lib/collection-sets.ts` | 讀取：同一 batch 多 1 句查詢；替代組評估（`met`、`nearest`）；`counts()` 以單位計並新增 `alternatives`、`alternativesMet`；成員多 `missing_required`。寫入：`alternative_save`、`alternative_delete`；`member_remove`／`member_move` 預先檢查 `SET_MEMBER_IN_ALTERNATIVE`；觸發器錯誤碼對應 |
| 修改 | `src/lib/collection-sets-api.ts` | 套組 PATCH 允許兩個新動作 |
| 修改 | `src/lib/collection-sets-controller.ts` | 「還缺」篩選改讀伺服器標記；替代組對話框（方案增刪、預填、前端檢查）；刪除確認；錯誤文案；對話框標題「新增／編輯替代組」 |
| 修改 | `src/pages/admin/collection/sets.astro` | 版面 A：替代組卡片、摘要「含 k 個替代組」、成員「替代組・方案」標籤、選單停用項目附說明、對話框欄位與方案範本 |
| 新增 | `tests/migration-0035.test.ts` | S4-01 |
| 修改 | `tests/collection-sets.test.ts` | 既有計數斷言加 `alternatives`、`alternativesMet`；新增 S4-02/03、S4-04/05；S06 加 API 路徑；S09 合成資料加 50 個替代組 |
| 修改 | `tests/collection-sets-browser.mjs` | S4 區塊：在長名稱空套組加 4 個版本成員，建立、編輯、刪除替代組，截圖後清回原狀 |
| 新增 | `docs/SET-S4-screenshots/`（10 張） | 混用未完成／全部滿足 × 1440／375 × 中英文，另有編輯對話框 1440／375 |

`CollectionSetTree.astro` 不需修改：目錄原本就顯示 `requiredOwned/required`，改為單位後自動正確。

### 11.2 驗證

| 項目 | 結果 |
| --- | --- |
| `tests/migration-0035.test.ts`、`migration-0034`、`collection-sets.test.ts` | 13／13 通過 |
| Node 全量（`tests/*.test.ts`） | 853 項中 852 通過；唯一失敗是 `public-read-budget.test.ts` 的 Miniflare `fetch failed`（`ECONNRESET`，既有技術債）。該檔單獨重跑兩次：第一次同樣失敗、第二次通過，與本次變更無關（不讀套組資料） |
| `npm run astro -- check` | 0 錯誤、0 警告 |
| `collection-sets-browser.mjs` | 全部 PASS（含 S1～S3 既有案例與新的 S4 區塊） |
| `admin-collection-detail-browser.mjs` | 74 PASS（第一次因前次執行留下的截圖子目錄 `EEXIST` 中止，清空輸出目錄後全數通過） |
| `admin-collection-detail-browser.mjs --relink` | 9 PASS |
| `admin-shell-browser.mjs` | 9 PASS |
| 讀取量（S09 合成資料 ＋ 50 個替代組、100 個方案、300 列方案成員） | 套組頁 GET `rows_read` **100 + 5398 + 6795 + 648 = 12,941**（S3 為 12,293，多 648 列）；查詢句數 3 → 4 |

### 11.3 驗收對照

| 編號 | 結果 |
| --- | --- |
| S4-01 | 通過：既有 schema 物件逐一不變、資料不變；新增物件清單逐一比對；CHECK、外鍵、觸發器（跨套組、已封存成員、已封存套組、移除方案成員、封存與還原）都測過 |
| S4-02 | 通過：§3 情境（舊版全套、新版全套、混用、未完成）；混用；同一成員屬兩組；替代組成員不看 S3 角色；刪除全部替代組後與 S3 相同；子樹加總 |
| S4-03 | 通過：各方案進度、`nearest`（同比例取缺少較少者）、「還缺」篩選（伺服器標記，瀏覽器實測只留舊版神話包） |
| S4-04 | 通過：revision、事件 `update` 與 `result_json`、重送 `replayed`、`IDEMPOTENCY_CONFLICT`、`REVISION_CONFLICT`、`INVALID_ALTERNATIVE`（8 種）、`INVALID_TEXT`、`SET_MEMBER_INVALID`、`ALTERNATIVE_NOT_FOUND`、`UNKNOWN_FIELD`、`SET_ARCHIVED`；事件數等於 revision |
| S4-05 | 通過：API 擋下移除與移動；模擬併發繞過預先檢查時由觸發器擋下並回同一錯誤碼；封存與還原套組不受影響、還原後替代組原樣恢復 |
| S4-06 | 通過：版面符合比較頁 A；中英文；1440／375 無水平溢出；截圖 10 張 |
| S4-07 | 通過：12,941 列（低於 30,000），只多 1 句 |
| S4-08 | 通過：公開網站與收藏詳細頁未改；詳細頁、relink、側欄腳本全數通過；採購花費與加成員彈窗沿用既有測試 |
| S4-09 | 通過（見 11.2，唯一失敗為既有 Miniflare 問題） |
| S4-10 | 通過：只改 §10.4 列出的檔案（另更新本文件、HANDOFF、CURRENT_TASK、DECISION_LOG） |

### 11.4 與工作命令的差異與補充（請審查）

1. **多加的觸發器**：除 §10.3 A.2 的三類外，另加「方案與方案成員不可 UPDATE」「已刪除替代組或已封存套組的方案與方案成員不可 DELETE」（錯誤碼 `ALTERNATIVE_IMMUTABLE`），確保刪除後的方案原樣保留、只能經由「刪除再重建」改內容。
2. **建立時事件的替代組 id 為 null**：新 id 要到 batch 執行時才產生，事件 `result_json` 記錄 `{ id: null, op: 'create', name, options }`；編輯記實際 id 與新內容，刪除記 id。
3. **「還缺」篩選改由伺服器標記**（`data-member-missing`），前端不再自行用角色判斷；S3 的行為不變（沒有替代組時標記規則等於 S3）。
4. **替代組卡片只在套組有直屬成員時顯示**；沒有替代組時顯示說明文字與「＋ 替代組」。
5. 瀏覽器測試的 S4 截圖另存到 `docs/SET-S4-screenshots/`；同一次執行產生的 S1～S3 截圖沒有覆寫 repo 內既有檔案（輸出在暫存目錄）。

### 11.5 下一步（皆需另行授權）

使用者確認截圖 → 本機提交（建議新分支，與 S3 相同理由：0035 未套用前推送 `main` 會讓套組頁讀取失敗）→ 0035 正式套用 A1～A4（各自授權）→ 合併推送部署 → 內建瀏覽器驗收。

### 11.6 使用者確認（2026-12-10）

使用者看過截圖後指示「先把 1 跑完再進行 2」（1＝S4），視為版面確認並同意本機提交；0035 正式套用（A1～A4）與推送部署仍逐步另行授權。

## 12. 正式套用 0035 與部署（2026-12-10，使用者授權「A1 到部署一次授權」）：通過

授權範圍：A1～A4、合併推送部署、內建瀏覽器驗收；任何一步不符預期即停止回報（未發生）。時間皆為台北時間。

### 12.1 A1 唯讀預檢：通過

- 流量 100% `5efd7ef7`（只改文件的版本）。
- 預檢結果：ledger 34、最後 `0034_collection_set_member_role.sql`、0035 不存在；schema 344（資料表 66、索引 99、觸發器 169）、S4 物件 0；套組／成員（皆必要）／事件 1／4／5；收藏／副本／NotBGG 266／**16**／1；`PRAGMA foreign_key_check` 0 列。
- 副本由 S3 對帳時的 15 變成 16：兩次檢查之間有正常資料新增，與 0035 無關（0035 不讀寫副本）。
- 遠端：SELECT 1 次（讀 2,095 列）、外鍵檢查 1 次（讀 11,314 列）；寫入 0，`changed_db` 皆 false。第一次 SELECT 因多行指令經 Windows `npx` 傳遞被截斷而回 `incomplete input`（未執行），改成單行重跑。

### 12.2 A2 備份與本機演練：通過

- 匯出：`D:/CodexHome/private-0035-backup-041135e8b2a2/boardgame-collection-db-before-0035.sql`，2,364,764 bytes，SHA-256 `c73ad4a30d1438d0f7461e3077ff4ae71064703542280b57d3b4b840aacf1987`；目錄 ACL 只允許 `TRANMAX\031202`。備份內容未輸出。
- 演練（暫存目錄 `rehearse0035.mjs`，還原 7,531 句）：**17／17 通過**。還原後與 A1 相同（schema 343，少 D1 內部表 `_cf_KV`）；套用後 ledger 35、物件 +15（表 3、索引 3、觸發器 9）、既有物件定義與所有資料表資料逐一不變、新表為空、外鍵與 integrity 正常；在真實套組上建立替代組、移除方案成員被擋、外部成員與空白名稱被擋、事件表仍不可改（皆在 savepoint 內回滾）；重複套用被拒且不留變更。

### 12.3 A3 正式套用：通過

- 套用前：套用檔 SHA-256 `c4a58aa1…60b4` 不變、流量仍為 `5efd7ef7`、A1 查詢結果完全相同。
- 11:32:41～11:32:47 執行 `wrangler d1 execute boardgame-collection-db --remote --json --yes --file 0035-apply.sql`（未使用 `migrations apply`）：16 句、`success` true、`changed_db` true、讀 10 列、寫 21 列、`last_row_id` 35。

### 12.4 A4 對帳：通過

| 項目 | 結果 |
| --- | --- |
| ledger | 35，最後 `0035_collection_set_alternatives.sql` |
| schema | 359（+15）：資料表 69（+3）、索引 102（+3）、觸發器 178（+9）；15 個 S4 物件名稱逐一相符 |
| 資料 | 套組／成員（皆必要）／事件 1／4／5，收藏／副本／NotBGG 266／16／1，與 A1 相同 |
| 外鍵 | 0 列 |
| HTTP（舊版本仍在線） | `/`、`/en/`、`/collection/`、`/en/collection/` 200；`/admin/`、`/admin/collection/sets`、`/api/admin/collection-sets` 302（Access） |

### 12.5 部署與正式驗收：通過

- 分支 `set-s4-20261210-01` 快轉合併到 `main`（`6dbfe3b` → `a7903a0`），11:33:29 推送；Workers Builds 部署新版本 `5ca04fd6`（11:34:49 建立，流量 100%）。
- 內建瀏覽器驗收（Access 仍在登入時效內；只讀，對話框開啟後取消）：

| 項目 | 結果 |
| --- | --- |
| 套組 #1 摘要 | 「必要項目已收藏 4 / 4」「完成度（必要項目）100%」「✓ 完整」與部署前相同；沒有「含 k 個替代組」一行 |
| 替代組卡片 | 「替代組（0）」、說明文字與「＋ 替代組」 |
| 成員 | 沒有替代組標籤；角色、移除按鈕都可用；沒有「還缺」標記 |
| 套組目錄、採購花費 | ✓4/4；TWD 2,038 不變 |
| 新增替代組對話框（375） | 標題「新增替代組」、2 個方案、各 4 名成員可勾選、無水平溢出；按取消關閉 |
| 英文 | `Alternatives（0）`、`+ Alternative`、說明文字正確；375 無水平溢出 |
| 驗收後資料 | 事件 5、套組 #1 revision 5、替代組 0（沒有寫入） |

- S4 結案。實際建立替代組由使用者依需要操作。
