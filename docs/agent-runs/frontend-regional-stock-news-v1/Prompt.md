# 地區篩選與公司新聞閱讀體驗

## 目標
- Home / Domain 的 Domain × Region 範圍、URL 與內容一致。
- Stocks 預設顯示 exact-stock 新聞，保留事件、證據、公司資料與來源權利。
- 使用瀏覽器工具對照現有真實資料完成 desktop 與窄螢幕驗收。

## 邊界
- 保留共享工作區既有變更；不 commit / push、不抓取新 provider、不重啟正式服務。
- RegionalRelevance、公司關聯、freshness 與 rights 均由 backend 擁有。
- 如需載入新 backend，以 SQLite backup 的真實資料副本建立關閉採集的隔離 runtime；其證據不等於正式 runtime 採用。
- 不重建 UI framework，不加入行情或投資判斷。

## 完成條件
- 地區事件及關聯報導由 backend 篩選，分頁無重複／漏頁，scope 不可混用。
- Home / Domain 導覽、返回／前進、失敗／空集合狀態正確。
- 公司搜尋入口與 Stocks 新聞分頁可操作，News 失敗不阻塞 snapshot。
- 相關 regression 與瀏覽器真實資料驗收通過，限制與證據分層記錄。
