# 分類、公司公告與股票入口收斂

## 目標
- 例行公司公告保存於 Document，能由公司公告與個股證據入口閱讀；不自動成為一般 Event。
- Backend 統一分類、保存版本與理由，未知分類不冒充 politics。
- 股票入口提供公司查詢、新聞與公告，沿用既有 dossier。

## 邊界
- 不新增 stocks domain；不改 Company News v1 的 news-only 語意。
- 保留所有既有工作；不 commit/push、不新增 provider I/O。
- 正式 DB 只唯讀備份；資料重算與瀏覽器驗收使用 scheduler 關閉的副本 runtime。
- 一般財經／科技來源擴充需獨立來源與權利審核，本輪不新增來源。

## 完成條件
- Regression 驗證 routine/material/unknown/cancellation、分類一致性、撤下與重跑、API/MCP 共用 projection。
- 副本 DB integrity、lineage、第二次重跑無額外寫入。
- 瀏覽器驗證 Finance、Stocks 聚合與 dossier，包括窄螢幕。
