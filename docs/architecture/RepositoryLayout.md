# OLA 模組與依賴方向

OLA 採模組化單體架構。桌面常駐服務、REST、MCP 和靜態網頁一起交付，共用一套資料模型。採集與讀取的負載分開處理，資料庫和來源狀態各有明確的寫入者。

## 一次請求怎麼走

```mermaid
flowchart LR
  R[來源登錄] --> C[採集工作執行緒]
  C --> P[文件正規化與事件判定]
  P --> S[(SQLite)]
  S --> Q[唯讀查詢與能力層]
  Q --> A[REST]
  Q --> M[MCP]
  A --> U[內建網頁]
  A --> G[外部 Gateway]
  M --> H[MCP 用戶端]
```

圖中箭頭表示資料流。程式引用方向由下列責任表和[架構檢查](../../scripts/lib/module-graph.mjs)決定。

| 需求 | 從這裡開始 | 變更邊界 |
| --- | --- | --- |
| 啟動、連線與停止 | [atlasServer](../../src/atlasServer.js)、[atlasEndpoint](../../src/atlasEndpoint.js)、[config](../../src/config.js) | 組裝服務、分派工作、發佈本機端點，維持單一實例 |
| Windows 常駐 | [安裝入口](../../scripts/install-atlas-logon-task.ps1)、[無主控台入口](../../scripts/atlas-scheduled.pyw)、[Tray](../../scripts/atlas-tray.ps1) | 登入和復原共用入口，服務操作見[維運](../guides/operations.md) |
| 來源與採集 | [來源登錄](../../src/atlasSourceRegistry.js)、[來源介面](../../src/sources/definition.js)、[採集](../../src/atlasCollection.js)、[排程](../../src/atlasCollector.js) | 新介接放在 `src/sources/<領域>/`，總經介接放在 `src/macro/sources/`。沿用 HTTP、限速、來源身分與寫入流程 |
| 文件、故事與事件 | [documents](../../src/documents/)、[pipeline](../../src/atlasPipeline.js)、[分類](../../src/atlasClassification.js)、[事件判定](../../src/atlasPromotion.js) | 保留來源、觀測時間、原文權利、證據與分類理由 |
| 公司及個股 | [entities](../../src/entities/)、[公司情報](../../src/entities/companyIntelligence.js)、[財報欄位](../../src/entities/equityReports.js) | 由交易所及代號解析公司與證券。網路採集留在來源層，讀取只整理已取得的證據 |
| 總經 | [指標](../../src/macro/indicators.js)、[儲存](../../src/macro/store.js)、[能力](../../src/macro/capabilities.js)、[變更紀錄](../../src/macro/changeJournal.js) | 排程、實際公布、修訂和觀測時間分開。統計日期規則由來源與儲存共用 |
| 資料庫與封存 | [schema](../../src/atlasSchema.js)、[store](../../src/atlasStore.js)、[原始資料](../../src/rawArchive.js)、[外部封存](../../src/externalRawArchive.js) | 統一遷移順序和交易。讀取端不能啟動遷移或寫入採集結果 |
| 新聞版面與摘要 | [選稿](../../src/atlasNewsroom.js)、[分組](../../src/newsroom/storyGroups.js)、[摘要](../../src/newsroom/localSummaries.js) | 依來源限制和證據選稿。模型失敗仍提供可用的原文與來源 |
| 查詢與公開介面 | [契約](../../src/contracts/consumer.js)、[能力](../../src/atlasCapabilities.js)、[REST](../../src/atlasApi.js)、[MCP](../../src/atlasMcp.js) | 共用查詢語意、分頁、錯誤與覆蓋範圍。傳輸層負責參數與回應形式 |
| 網頁 | [public](../../public/) | 首頁、領域、個股、總經與地圖由同一服務提供。外部網站及 Gateway 在各自的專案交付 |

## 執行與故障隔離

- [採集工作執行緒](../../src/atlasCollectionWorker.js)管理寫入連線和排程租約。HTTP 服務在它初始化完成後開啟唯讀連線。
- [編輯工作執行緒](../../src/newsroom/editionWorker.js)產生新聞快照。快照無法使用時，能力層可直接讀取。
- [讀取入口](../../src/atlasSearchReader.js)管理等待佇列、期限和取消。關鍵字搜尋與檔案型資料庫的公司情報摘要共用[唯讀子程序](../../src/atlasSearchWorker.js)。REST 與 MCP 依[同一規則](../../src/atlasQueryState.js)分派，子程序只接收需要的輸入、時限與內容使用權判定。兩個程序的入口都必須一起交付。
- 健康狀態、新聞更新、單次搜尋與個別來源可用性各自檢查。某項逾時不能推論整個服務已停止。

## 程式依賴規則

1. `src/contracts/` 只引用同層的共用定義。錯誤類別保持同一物件，既有出口可以重新匯出它。
2. 儲存、資料模型與選稿規則不可反向載入服務入口、採集端或供應商。需要共用來源欄位或身分時，抽出獨立定義。
3. 能力層取得注入的查詢介面。REST 與 MCP 使用同一個結果，避免各自取數。瀏覽器只引用 `public/` 中的模組。
4. 保留現有外部檔名和匯出契約。新增程式優先放到對應領域，根層的 `atlas*.js` 用於現有服務組裝與共用流程。移動公開入口時先補相容性測試。
5. 依賴圖必須無循環。Node 解析靜態匯入和重新匯出，另檢查字面值動態匯入、背景程序 URL、HTML 和 CSS 資產。執行期拼接的資料路徑另由具體入口測試驗證。

## 檔案生命週期

| 位置 | 處理方式 |
| --- | --- |
| `src/`、`public/`、`scripts/`、`test/`、根層啟動資產與套件清單 | 由 Git 交付。新增的腳本、輔助模組與測試素材一起提交 |
| `docs/guides/`、`docs/architecture/`、`docs/product/` | 分別保存操作方法、穩定責任與產品方向 |
| `docs/agent-runs/` | 已發布的歷史記錄。新作業的私人輸入、原始報告與截圖留在本機 |
| `.env.example`、`.env` | 只發布範例。私有設定獨立備妥，避免將實值複製到驗證目錄 |
| `temp/` | 每次驗證建立獨立子目錄。需要長期保存時挑選驗收結果，避免正式流程依賴暫存產物 |
| `data/db/`、`data/runtime/`、`data/logs/`、外部封存 | 本機持久狀態、服務發現、日誌與封存。復原資料需要獨立備份 |
| `node_modules/` | 依鎖檔安裝。發行驗證會以新目錄重建 |

接續閱讀[開發與驗證](../guides/development.md)、[資料模型](DataModel.md)與[對外介面](ExternalInterfaces.md)。

容量維護入口按責任分工

* scripts/capacity-inventory.py 僅盤點檔案、引用及占用線索。scripts/backup-p16.py 產生和還原不可變 checkpoint。scripts/verify-legacy-capacity.py 只處理本次已列名的舊工程副本，以共同 seed 和變動頁面逐位元組重建，--restore MANIFEST NEW_FILE 可還原到空白目的地。移除原副本前須核對還原 SHA-256。
* scripts/switch-capacity.ps1 沿用原 Tray，scripts/stage-capacity.py 執行停寫、隔離及正式路徑檢查，scripts/compact-atlas.py 僅接受 ProjectTestTemp 的 trial.db。src/entities/researchStorage.sql 是空庫和遷移共用的實體配置。
* scripts/audit-capacity.py 比對新舊副本。scripts/verify-capacity.mjs、scripts/verify-capacity-backup.py、scripts/profile-capacity.mjs 驗證資料、還原反例與隔離 SQL 耗時。scripts/verify-p16-live.mjs 的 capacity 模式比對 REST 與 MCP。scripts/capacity-progress.py RECEIPTS OUTPUT 唯讀核對原缺口母體與收斂結果。

## 來源媒體與回補

採集 adapter 從本篇 feed 或官方原件提出 metadata，[媒體政策](../../src/documents/media.js)與原 AtlasStore 決定是否可存、能否展示。讀取只查 document_media。私人回報透過原 collection worker 寫入。原排程的 [mediaRecovery](../../src/sources/news/mediaRecovery.js) 分批讀取綁定封存，在同一交易記錄進度與證據。符合逐來源審查的官方文章才透過原 HTTP worker 讀有限頁首。媒體工作不寫入新聞成功、健康與採集水位。沒有獨立服務、圖片代理或儲圖目錄。

唯讀執行 `node scripts/audit-media.mjs <主庫路徑>` 取得各來源及固定窗統計。歷史回補沿 media_progress、media_recovery、media_original、media_throttle 及 media_failure 追蹤。回切程式保留目前資料與上述相容附表。

### AI Reader

[閱讀排序](../../src/documents/readerRanking.js) 由 timeline 在完成資格與分組後呼叫。readerIndex 沿用 reader_rows 並在 reader_reports 保存判斷依據。projection 與既有採集 worker 在處理正常待辦後，按 reader_repair 水位分批修正。讀取、私站與 Gateway 均不寫索引。來源清單及歷史能力見 [P1/P2](../agent-runs/AI-sources.md)。

### 一般新聞閱讀與圖片

[學研與機關圖像](../../src/sources/news/academicMedia.js) 提供 MIT RSS 與勞動部規則，沿用 feedMedia、mediaMetadata、mediaRecovery。reader_repair 122902 依排序鍵增量更新 eligible，回退由相同交易使用舊版 readerWriter。避免變更 topic 版本或回寫文件。
