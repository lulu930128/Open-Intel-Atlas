# 文件導覽

依你要完成的事選擇入口。一般使用者不需要先讀架構或歷史任務紀錄。

## 使用 OLA

| 目的 | 文件 |
| --- | --- |
| 了解產品與核心流程 | [首頁](../README.md)、[功能導覽](guides/feature-tour.md) |
| 安裝、設定來源與啟動 | [開始使用](guides/getting-started.md) |
| 更新、備份、托盤與問題排查 | [維運指南](guides/operations.md) |
| 理解缺資料、來源與圖片限制 | [來源與媒體政策](guides/sources-and-media.md) |
| 回報錯誤與安全問題 | [Support](../SUPPORT.md)、[Security](../SECURITY.md) |

## 開發與整合

| 目的 | 文件 |
| --- | --- |
| 呼叫 REST、MCP 與變更 feed | [整合入門](guides/api-and-mcp.md)、[詳細契約](architecture/ExternalInterfaces.md) |
| 修改程式與選擇驗證 | [開發指南](guides/development.md)、[Contributing](../CONTRIBUTING.md) |
| 查模組責任與重建流程 | [檔案與依賴](architecture/RepositoryLayout.md)、[提交與重建](guides/development.md#提交與重建) |
| 理解資料與責任邊界 | [架構導覽](architecture/index.md) |
| 判斷哪些已實作 | [實作狀態與基準](architecture/CurrentImplementationState.md) |
| 維護 GitHub 展示 | [Repository 呈現](guides/repository-presentation.md) |

## 產品方向

[產品願景](product/ProductVision.md)定義定位；[運作模型](product/OperatingModel.md)說明 owner；[品質標準](product/QualityBar.md)定義驗收；[路線圖](product/Roadmap.md)描述未來方向。

Registry、typed contract 與 source 是可執行事實。文件說明用途、限制與設計，不另維護完整來源或 capability 數量。歷史文件中的時間、port、測試與採用狀態只適用當時 checkpoint。

`docs/agent-runs/` 保存既有任務紀錄，不是使用手冊或目前 runtime 的證明；新的長期結論應回寫指南或架構文件。
