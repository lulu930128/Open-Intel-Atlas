# 實作計畫

1. Backend regional query：共用地區解析，事件流時間排序、scoped cursor、Story 的 Event relevance EXISTS 篩選；保留 Brief 選稿排序。
2. Frontend query：共用 URL helper，Home 各區塊同步範圍與 request generation；Domain 使用 URL 導航隔離 scope，保留領域來源狀態。
3. Stocks：新聞優先分頁、獨立錯誤、backend coverage 與公司關聯；搜尋加入公司入口。
4. 驗證：targeted Node regression、syntax；真實 SQLite 副本 runtime 的 REST 對照、瀏覽器 desktop／窄螢幕、導航與分頁。

## 停止並修正
- 查詢跨 scope、權利投影回歸、錯誤被呈現為空集合、分頁重複／漏資料均先修正。
- 正式 runtime 採用與 provider 更新不併入隔離驗收結論。
