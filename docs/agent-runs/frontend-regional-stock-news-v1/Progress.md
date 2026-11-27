# 進度

- 2026-09-07：source implementation、54 項 targeted regression、真實資料副本 REST／SQL parity 與瀏覽器 desktop／390px 驗收完成。
- 正式 8890 runtime 尚未重啟採用：`/api/v1/events?presentation=taiwan_focus&limit=1` 回 200，但沒有新的 query metadata。UI 已 fail closed，不能將其全域 response 標成台灣內容。

## 完成範圍
- Home／Domain 地區篩選與 URL／返回狀態；舊請求回應隔離、區塊錯誤、地區 Story projection。
- 地區事件時間分頁與 scoped cursor；Brief 候選排序維持原門檻。
- Finance 台灣市場標示、Japan 未支援狀態、backend 公司搜尋與市場連結。
- Stocks 新聞預設、每頁 10 則、200 則上限、事件／證據／公司資料分頁、鍵盤導航、獨立故障及重試。

## 驗證證據
- 12 個本輪 JS/MJS 檔案 `node --check` 通過。
- 11 個相關 test files，共 54 tests passed、0 failed，使用 `node --test --test-isolation=none`。
- `node scripts/verify-regional-page-data.mjs http://127.0.0.1:57491 <temp>/atlas-regional-browser/atlas.sqlite` 通過。
- 真實 SQLite backup 建立於 `2026-09-07T14:56:56.612Z`，来源是本機 `data/db/atlas.sqlite`。Preview scheduler disabled；沒有執行 provider 採集、資料修復或正式 restart。
- 全域：1235 Events / 1710 Stories；台灣：250 / 250；日本：18 / 18；東亞：268 / 268。所有頁面的 IDs／排序與直接 SQL 完全一致，GET 前後 storage stats 一致。
- 瀏覽器台灣→日本首頁：Hero、相關事件報導、Domain previews 更新；連到 Japan Finance 後顯示日本公司新聞未支援，無台灣新聞卡。
- 台灣 Finance：10 個相關 Events、20 則 Company News 卡，market coverage 顯示 TWSE／TPEX、5 / 1984 targets、best_effort。
- Stocks TWSE 2330：第一頁 10 則，點擊載入後 13 則，完整 ID 順序與 exact-stock API 一致；公司關聯展開為 content_identity_match / 90%，保留 Yahoo股市 attribution／原文連結／未辨識 publisher。
- Stocks TPEX 6488：10→17 則，完整 ID 順序與 API 一致，結束時隱藏載入按鈕。
- East Asia Hazards：瀏覽器載入較早事件 18→36 筆，ID 無重複。
- 搜尋「台積電」：1 個 canonical Company result 提供 TWSE 2330 入口；全域搜尋範圍明示。API 另核對「2330」與「台積電」皆解析到同一上市證券。
- 瀏覽器 Stocks tabs 及 back：Events 不與 News 混淆，返回恢復 News；390px Home／Domain／Stocks DOM 寬度 375px（含瀏覽器 scrollbar 的 viewport 為 390px），未水平溢出。桌面與窄螢幕截圖已視覺檢查。
- Controller 故障／競態測試：Home 舊 scope 延遲成功不覆蓋新 scope；新 scope 失敗不沿用舊報導；snapshot 不等 News；News 503 可重試同一 cursor；Document ID 去重。
- 瀏覽器 console error 查詢為空。

## 已知限制
- 正式 runtime adoption 未執行，不能將 preview 驗收當成正式採用。
- 既有真實資料包含一筆未來更新時間：`event:c53b076b3f210bea22aabb0a`（NCDR 海洋污染）`last_updated_at=2026-09-12T11:30:00.000Z`。本輪沒有改寫資料或在 UI 隱藏；需另由 canonical 時間 owner 追查。
- 地區查詢只涵蓋具有 RegionalRelevance 的 Events；未升格成 Event 的文件不會因本輪 UI 被升格。
- 本輪未 commit／push，保留原有共享工作區修改。
