# 實作計畫

1. Shared promotion 與 classification：adapter 只提供 hint，政策保存 reason/version，unknown held。
2. Schema v8 增加 Event publication status；政策 held 不冒充 provider cancellation、不刪 lineage，透過既有 change feed 記錄。
3. Company disclosures v1 additive REST/MCP projection，沿用 company document 查詢實作，coverage 與 news 分離。
4. 既有股票頁增加 aggregate mode，保留原 dossier；Finance 增加公告閱讀區。
5. 有界副本重算、targeted regression、必要完整 regression、瀏覽器 desktop/mobile 審查。

## 驗證與停止條件
- 先修本輪引入的測試失敗；正式 DB/restart/publication 不包含在副本驗收內。
- 重算必須在 transaction 中保留 Document/Story/Event/Evidence lineage；超出筆數上限時拒絕 apply。
- Unknown domain 不進 Event；規則只判斷分類與 promotion，不代表投資影響或事實已證實。
