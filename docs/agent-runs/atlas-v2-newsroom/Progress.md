# ATLAS v2 交付紀錄

狀態：前端實作與本機驗證完成。2026-10-26，Asia/Taipei。

## 實際變更

- 首頁改為文字／合法來源圖片頭條、最新動態、三欄新聞 feed 與四個分類精選。手機導覽換行、閱讀內容單欄，長標題與摘要收斂至有限行數，詳情仍完整。
- `atlasTokens.css` 統一色彩、字體與間距；`wideNewsroom.css` 管理共用 Header/Nav、卡片、狀態、dialog 與獨立 Stocks/Macro/Map 相容樣式。沒有新增 framework 或 dependency。
- 詳細來源統計、警告與閱讀說明集中到資料中心。首頁仍直接顯示 partial/stale，分類也保留來源狀態；Domain 原有來源區移入 native dialog。
- 地區選稿、API 路徑／field names、公司新聞與公告 lanes、cursor、搜尋與證據鏈沿用原 owner。未修改 Backend、正式 DB、provider、採集、交易或 API contract。
- `newsroomTime.js` 只負責呈現：更新、發布、收錄與事件時間分開標示，缺值不假借其他時間。未來來源時間標示「來源時間在未來，待核對」，未來事件時間標示尚未發生；不改排序、日期或 freshness 計算。

## 變更檔案

前端 13 個檔案：

- `public/index.html`、`public/domain.html`、`public/stocks.html`、`public/macro.html`、`public/atlas.html`
- `public/newsroom.css`、`public/wideNewsroom.css`、`public/atlasTokens.css`（新增）
- `public/newsroom.js`、`public/domain.js`、`public/stocks.js`、`public/companyLane.js`、`public/newsroomTime.js`（新增）

驗證與文件：`test/atlas-v2-time.test.js`（新增）、`test/frontend-scope-state-v1.test.js`（僅讓既有 controller harness 注入共用時間 helper），以及本任務的 Prompt、Plan、Progress、`verify-layout.mjs`、`verify-interactions.mjs`。

## 驗證證據

- `npm run check`：PASS，143 個 JS/MJS 語法檢查。
- `node --check docs/agent-runs/atlas-v2-newsroom/verify-layout.mjs` 與 `verify-interactions.mjs`：PASS。
- 下列 scoped regression：40/40 PASS，0 fail、0 skipped。

```powershell
node --test test/atlas-v2-time.test.js test/frontend-scope-state-v1.test.js test/newsroom-domain-navigation-v2.test.js test/regional-newsroom-presentation-v1.test.js test/stocks-page-model-v1.test.js test/wide-newsroom-v1.test.js test/media-visual-newsroom-v1.test.js test/atlas-map-v1.test.js
```

- Chromium：首頁、金融 Domain、Stocks、Macro、Map，各以 1440/1024/768/390 寬度檢查，共 20 組。頁面 scrollWidth 等於 viewport，主要閱讀欄位不重疊、頁首不壓住 main、保留閱讀邊距；0 uncaught JS error、0 本機 HTTP error。
- 桌機 1440 與手機 390 實測：搜尋 2330 並取得公司連結；Story/Event 證據連結；資料中心；Tab／Escape 與 modal 背景不可聚焦；四種地區切換及導航參數；Domain 載入更多；日本市場不支援公告的限制；公司新聞／公告兩條 lane；股票目錄、公司頁 tabs；Macro 切 FOMC；Map 分類與 24 小時視窗。
- 資料中心內容排序與搜尋摘要調整後，重跑首頁／dialog／四地區與跨頁 panel 入口檢查；兩種尺寸均 PASS。Map 圖例對比修正後另驗證桌機與手機。
- HTTP：13 個靜態資產回傳 200，與磁碟檔案逐 byte 相同（含 `/`、`/newsroom.css`、tokens、layout CSS 與 controllers）；9 個代表 API 全為 200。
- API 覆蓋：health、domains、brief、events、stories、freshness、company-news、company-disclosures、macro indicators。這只證明查詢可用，不代表來源完整或新鮮。
- `git diff --check` 與變更檔 UTF-8 讀回：PASS。

本機證據（不含敏感設定）：`.tmp/atlas-v2-proof/layout.json`、`interactions.json`、`home-interactions.json`、`http.json` 及同目錄 PNG。已視讀首頁、Domain、Map 與手機搜尋／詳情 screenshot。

重跑瀏覽器檢查時，在 repo root 執行以下命令；第二個參數可指定現有 Playwright 模組的 file URL，未提供則使用可解析的 `playwright`。這些腳本只操作既有 8790，不啟動 Server。

```powershell
node docs/agent-runs/atlas-v2-newsroom/verify-layout.mjs
node docs/agent-runs/atlas-v2-newsroom/verify-interactions.mjs
```

## Runtime 與 WIP

- URL：<http://127.0.0.1:8790/>；既有 listener PID **11524**，命令為本 repo `src/atlasServer.js`，父 PID 6500。
- 維持單一 8790 listener，沒有重啟或新增 Server、排程、服務或開機設定。
- 開工 public baseline 保存於 `.tmp/atlas-v2-baseline/public/`；10 個 tracked 非視覺 WIP 的 SHA-256 與開工時完全相同。Domain 既存財經新聞與地區篩選邏輯保留。沒有 reset、clean、commit 或 push。

## 已知限制

- 正式 `/api/v1/stories` 的最新資料含 2027 年 `last_seen_at`（例如 `story:e4a3f0eefa6203989dcd1af9`），且列表未提供 `published_at`。這是資料層時間語意／排序問題；UI 不能把活動日期當發布日期，故保留原值並提醒待核對。
- Story 列表也未提供 verification 與代表 publisher 時，顯示「驗證狀態未知」「來源詳見原始證據」，不根據文件數自行判定已查證。
- 沒有加入假新聞、假圖或 placeholder。已測 media policy／壞圖收合 helper；本輪未驗證實際外部來源圖片成功載入。
- 未測實體手機、Firefox/WebKit、螢幕閱讀器或長時間 runtime。未執行 backend 全套測試或外部 provider refresh。
- 建議下一步獨立調查上述未來日期的 canonical ingestion 語意；不屬此輪視覺改版。
