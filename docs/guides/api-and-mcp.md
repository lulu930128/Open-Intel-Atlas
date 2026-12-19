# REST 與 MCP 整合入門

REST 與 MCP 共用 backend capability layer。完整欄位、filter 與規劃邊界見[對外介面契約](../architecture/ExternalInterfaces.md)；下方是最小讀取流程，不是另一份完整 inventory。

## REST 快速檢查

在已啟動的本機 runtime 上：

```powershell
$atlasBase = "http://127.0.0.1:8790"
Invoke-RestMethod "$atlasBase/api/v1/health"
Invoke-RestMethod "$atlasBase/api/v1/profiles"
Invoke-RestMethod "$atlasBase/api/v1/newsroom"
Invoke-RestMethod "$atlasBase/api/v1/brief?presentation=taiwan_focus&profile=brief_compact_v1"
Invoke-RestMethod "$atlasBase/api/v1/sources?profile=source_status_v1"
```

目前應用程式為 `1.4.0`，查詢契約為 `1.2`，REST 路徑為 `v1`，SQLite schema 為 `13`。實際載入身分可查 `/api/v1/runtime`。

主要資源為 documents、stories、events、entities、search、brief、sources 與 changes。查詢讀 canonical store，不抓 provider。管理用 `POST /api/v1/collect` 可能建立收集工作與消耗上游 quota，不屬此唯讀流程。

## 搜尋與連線診斷

帶關鍵字的 REST 和 MCP 讀取，以及檔案型資料庫的公司情報摘要，共用一個有時限的佇列。查詢很慢時，其他搜尋或公司摘要可能需要等待，健康檢查仍可獨立回應。每次在獨立的隱藏程序開啟唯讀交易，結果與來源狀態使用同一份 SQLite 快照。關閉連線、超過時限或失去父程序後，程序會退出，釋放讀取。錯誤碼與舊版相容範圍見[介面契約](../architecture/ExternalInterfaces.md)。

排查畫面離線時，分別看 `/api/v1/runtime` 的載入身分、`/api/v1/health` 的事件迴圈延遲，以及失敗請求的資源類別和回應碼。若只有搜尋逾時，先測試短詞和少見詞，再檢查資料庫讀取與作業系統快取。勿因單筆慢查詢重啟採集程序。使用 [搜尋測試](../../test/search-reader.test.js) 可在隔離資料庫驗證阻塞、斷線、排隊與復原。

## 回應必讀欄位

保留 `contract_version`、profile、pagination、freshness、coverage、warnings 及 evidence identity。HTTP 200 可以與 partial 並存；空 data 不一定代表外界沒有事件。

List 的 `limit` 有界；各 route 的 filters 不完全相同。Search 的 q 至少兩個字元。不要把 UI 顯示名稱當成永久 taxonomy，改讀 `/api/v1/domains`。

## 私人新聞精選

`GET /api/v1/newsroom` 的 `data.highlights` 和選用的 `data.more_reports` 可帶 `related_reports` 及 `summary_zh`，分別供多方對照與繁中閱讀。完整欄位見[對外介面契約](../architecture/ExternalInterfaces.md)，來源限制見[新聞頻道](newsroom-feeds.md)。重讀不會發動採集或直接呼叫模型。

本機迴路讀取 `GET /api/v1/health` 時，`api_reads_since_start` 統計本次啟動已完成的 v1 GET。只保留達 500 ms 的次數、最近及最慢一筆的資源類別、完成時間、狀態與毫秒數。不存查詢、ID、帳號及內文。它與 `event_loop_since_start` 分別量測 HTTP 完成時間及事件迴圈延遲。任一峰值都不能單獨證明資料庫或某個上游故障。

正式服務的[唯讀背景工作](../../src/newsroom/editionWorker.js)約每三十秒更新精選，快照未就緒或達六十秒則回到原查詢。沒有模型也能讀取標題和合格的繁中導言。若在個人非商用模式啟用本機摘要，將 `ATLAS_NEWSROOM_MODEL` 設成已安裝的 `qwen3.5:9b-q4_K_M` 或 `qwen2.5:7b`，經原有 Tray 重載。留空即可停用。

[本機摘要](../../src/newsroom/localSummaries.js)僅連線至 `127.0.0.1:11434` 的 Ollama。先檢查模型已安裝且沒有遠端標記，有其他模型占用時延後。單筆產生逾時上限 45 秒，成功後待下一次編整顯示。最多記憶 256 筆結果，重啟後重新產生。無法使用模型、格式不符或數字檢查失敗時保留原始閱讀路徑。這些檢查不能保證事實正確。

## 公司情報與總經

以下為唯讀查詢範例，實際個股和公布期別取決於本機已有的資料與使用限制。

```powershell
Invoke-RestMethod "$atlasBase/api/v1/company-intelligence?exchange=TWSE&symbol=2330&limit=3"
Invoke-RestMethod "$atlasBase/api/v1/company-disclosures?exchange=NASDAQ&symbol=AAPL&view=filings&limit=5"
Invoke-RestMethod "$atlasBase/api/v1/macro/indicators?country=TW"
Invoke-RestMethod "$atlasBase/api/v1/macro/observations?group=cpi"
```

公司情報整理近期公告、財報、會議、指引、關係、新聞和待複核事項。讀取 `coverage`、`freshness` 及各區段的 `truncated`。若需更早文件，使用公告或個股新聞介面依游標續讀。比較總經數值前先確認指標、期間、單位和修訂版本。完整的[REST 與 MCP 對照](../architecture/ExternalInterfaces.md)列出支援範圍。

## Change feed

`/api/v1/changes` 與 `atlas.changes` 提供故事、事件及總經變更。預設 `order=forward`，回看近期變更可用 `order=recent`。指定股票時同時提供 `exchange` 和 `symbol`。以相同領域、變更類型、股票與順序續讀，直接傳回伺服器提供的游標。

只訂閱之後的變化時，可用 `cursor=now` 取得 head cursor。Consumer 自行保存進度、去重與 delivery log。Atlas 不會因讀取 feed 就發通知，也不會為舊 schema 合成不存在的歷史變更。

## MCP

將支援 HTTP MCP 的本機 client 指向 `http://127.0.0.1:8790/mcp`。設定欄位依 client 而異，不把某個 client 的 JSON 格式當成通用 contract。

可透過 `atlas.latest`、`atlas.stories`、`atlas.search`、`atlas.brief` 和 `atlas.changes` 等工具取得新聞，透過 `atlas.company.*` 與 `atlas.macro.*` 讀取公司和總經資料。實際參數以該服務的 `tools/list` 為準。

Transport 只接受 loopback client 與合格 localhost Host／Origin，沒有 refresh、delete、publish、notify 或任意 URL fetch tool。雲端 ChatGPT 不能直接使用另一台電腦的 localhost；本機 endpoint 成功不等於 connector 已接好。公網部署需要另行設計授權與存取控制。

## Consumer 的責任

OMI 取得事件 evidence，仍自行負責市場語意；Kuro 取得 brief／changes，仍負責人格、通知與 cursor 保存。Consumer 不重算 verification、severity、freshness，不把摘要替代原始證據。

支援範圍、載入身分與外部使用驗證見[實作狀態](../architecture/CurrentImplementationState.md)。
