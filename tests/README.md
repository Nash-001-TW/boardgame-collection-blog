# 本機測試

從 repository 根目錄執行。Node 測試使用合成資料及隔離的本機資料庫。需要既有 `dist/` 的 HTTP 測試會在本機載入 Worker、Astro 頁面和資產。

```powershell
$tests = (Get-ChildItem tests -Filter '*.test.ts' -File).FullName
node --import tsx --test --test-concurrency=2 $tests
```

Edge 瀏覽器測試使用本機 fixture。每次指定新的 repo 外輸出目錄，避免覆寫既有驗收紀錄。腳本可能需要既有 `dist/`，以各入口為準。

```powershell
$env:D1_A3_EDGE_LOCAL_TEST_MODE = '1'
$output = Join-Path $env:TEMP ('boardgame-admin-browser-' + [guid]::NewGuid().ToString('N'))
node --import tsx tests/admin-collection-detail-browser.mjs $output
```

`collection-picker-browser.mjs` 是已退役 R06 專用選擇器的歷史腳本。直接執行會顯示退役訊息並以狀態碼 1 結束。現行收藏搜尋位於 `/admin/collection`，組件管理位於各收藏的 Components 分頁。

以下 13 支 `.cjs` 是需要 `playwright` 的歷史腳本，未列入本機例行驗收。

- `b3c-browser.cjs`
- `b3d-browser.cjs`
- `b41-browser.cjs`
- `b42-browser.cjs`
- `b43c-browser.cjs`
- `c4-browser.cjs`
- `catalog-visual-v1-browser.cjs`
- `game-browser-navigation.cjs`
- `game-detail-v2-browser.cjs`
- `notbgg-admin-browser.cjs`
- `notbgg-collection-browser.cjs`
- `notbgg-link-browser.cjs`
- `notbgg-public-browser.cjs`
