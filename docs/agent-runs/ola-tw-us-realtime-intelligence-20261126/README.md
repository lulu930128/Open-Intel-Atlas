# 台美即時情報工程紀錄

本頁摘錄 2026-11-26 的 Atlas 工程計畫與驗證結果。原始計畫、操作收據、資料庫副本和畫面留在執行端本機。以下數字均為當日樣本。

## 架構與驗收範圍

| 項目 | Atlas 設計與歷史驗證 |
| --- | --- |
| 採集與讀取 | 由既有 scheduler 管理來源工作，採集期間分開量測 HTTP 與 MCP 讀取。正式樣本有 30 輪、180 次成功讀取。已觀測中斷的採集由原排程恢復。 |
| 原文歸檔 | 原文依內容摘要去重，擷取紀錄保留來源、請求與觀測脈絡。離線副本有重跑及回退紀錄。正式 schema 13 的驗證紀錄顯示待搬移數及外鍵違規均為零。 |
| 官方時間與修訂 | 日曆、公布時間、首次觀測與修訂版本各自保留。台灣官方資料僅提供日期時，保留原日期，精確發布時刻維持空值。美國就業樣本保留不同公告中的原值及修訂值。 |
| 公司新聞覆蓋 | 正式快照顯示 1,996 個有效目標在 24 小時內均曾嘗試，1,991 個成功。文章匹配另計，其中 251 檔有符合新鮮度條件的文章。 |
| 對外介面 | 本機 MCP 完成協商、工具列舉、六項能力的 REST 對照與斷線重連。外部 Atlas MCP 尚待專用通道，兩個後續官方發布窗口的端到端延遲當時仍未驗證。 |

## 重現方式

- `node --test --test-isolation=none test/tw-us-intelligence.test.js test/macro-generalization.test.js test/scheduler-freshness-v2.test.js` 可用於定點回歸，涵蓋台美來源、日期精度、修訂、歸檔及採集排程。當日完整回歸紀錄為 217 項通過。
- 從 repo 根目錄執行 `node docs/agent-runs/ola-tw-us-realtime-intelligence-20261126/claims-calendar-replay.mjs`，可在記憶體 SQLite 連續執行兩次官方 DOL 日曆採集，檢查版本數穩定、來源連結、排程欄位與外鍵。執行前設定 `SOURCE_DOL_CLAIMS_CALENDAR_ENABLED=true` 及 `MACRO_PDFTOTEXT_PATH`（Poppler `pdftotext` 執行檔，Windows 請使用 `.exe`）。官方來源須可連線，JSON 報告寫至標準輸出。當日正式驗證記錄了 53 個項目成功、52 個新增日曆版本，隔離重跑的項目數維持 53。
