# Open Intel Atlas 系統架構

> 目前的程式分工及可執行檢查見[模組與依賴方向](RepositoryLayout.md)。請依[實作狀態](CurrentImplementationState.md)區分現行支援、歷史紀錄與長期設計。

## 1. 文件目的

本文件定義 Open Intel Atlas 的長期 target architecture，支撐：

- 政治、科技發展、金融、氣象／重大天災等主要新聞領域。
- 醫療、能源、環境、社會等後續領域擴充。
- 人類使用的 UI。
- 對外 versioned API 與 read-only-first MCP。
- OMI、Kuro 與其他 agent 的一致資料供應。

本文件同時描述目前實作與長期 target。2026-08-30 的 source worktree 已由 `src/atlasServer.js` 執行 `Source → Document → Story → Event → Capability` canonical pipeline、SQLite schema v5 scheduler／durable change log／Document media／PromotionDecision／RegionalRelevance、consumer contract `1.2` REST profiles 與 loopback read-only MCP。當日 8790 正式 runtime 已採用 1.3.0／schema v5／contract `1.2`／33 sources；working tree 後續新增的 held-evidence fail-closed、brief DB prefilter 與 MCP `atlas.brief.country` 仍需獨立 runtime adoption。逐來源 provider media terms acceptance、public auth、多實例部署、OMI/Kuro runtime adoption 及完整跨 provider correction/retraction workflow 仍屬後續範圍。

## 2. 架構原則

1. **Evidence first**：Document 是來源內容，Story 是相關內容群組，Event 是有 evidence 的結構化發生事項；三者不可混為一談。
2. **Backend owns semantics**：taxonomy、verification、freshness、coverage、severity 與 lineage 由 backend 定義，UI/MCP/consumer 只投影。
3. **Extensible taxonomy**：主要領域是產品導航，不是資料庫拓樸；新增領域不應新增一套 pipeline。
4. **Read path has no unbounded fetch**：API/UI 查詢讀 canonical store；外部抓取由 scheduler、bounded refresh 或管理工作負責。
5. **Partial is a valid state**：單一來源失敗不清空其他來源，也不把缺漏偽裝成零或 current。
6. **One canonical model, many views**：UI、REST、MCP、OMI、Kuro 使用同一套資料，只做有版本的 representation。
7. **Local-first, migration-ready**：單機 SQLite 是明確階段，不預先微服務化；容量或公開服務需求達 gate 後再演進。
8. **Content is untrusted input**：新聞文字、HTML、URL、metadata 與 LLM 輸出一律視為不可信資料。

## 3. 系統情境

```mermaid
flowchart LR
    Sources[公開資料源\n官方 API / RSS / 媒體 / 研究] --> Collect[Collector + Scheduler]
    Collect --> Pipeline[Normalization + Intelligence Pipeline]
    Pipeline --> Store[(Canonical Store)]
    Store --> Query[Query / Capability Service]
    Query --> UI[Web UI]
    Query --> API[Versioned REST API]
    Query --> MCP[Thin MCP Adapter]
    API --> OMI[OMI Adapter]
    API --> Kuro[Kuro Adapter]
    MCP --> Agents[其他 Agents]
    Store --> Ops[Source Health / Audit / Metrics]
```

信任邊界：

- `Sources → Collector` 是外部、不可信、可能失敗且受 rate limit 的邊界。
- `Store → Query` 是 canonical read boundary；所有 outward data limits 在此統一處理。
- `Query → API/MCP` 是公開能力邊界；authentication 與 authorization 只能在 server side 決定。
- `API/MCP → OMI/Kuro` 是產品責任邊界；consumer 不可覆寫 Atlas 的 evidence 狀態，Atlas 也不接管 consumer 的核心語意。

## 4. Target components

| Component | Target responsibility | 初期部署 |
| --- | --- | --- |
| Source Registry | source metadata、domain、authority、rights、media display policy、allowed hosts、cadence、required config、enabled policy | version-controlled module/table |
| Collector | HTTP policy、payload bounds、conditional request、retry、source adapter execution | backend process 內 bounded worker |
| Scheduler | cadence、jitter、startup catch-up、lease、concurrency、shutdown | backend process 內 scheduler |
| Raw Capture | 保存 bounded payload、hash、HTTP metadata、truncated flag | `atlas.sqlite` |
| Normalizer | 產生 stable `Document`、URL canonicalization、time/language/text normalization | pure/testable modules |
| Media Normalizer / Selector | 將 provider/feed 圖片正規化為 Document-owned candidate；outward projection 依 persisted + current source policy 執行 HTTPS、userinfo/IP/localhost、rights、authorization、terms/review 與 allowed-host gate，再跨 evidence deterministic 選圖 | pure/testable module + `document_media` |
| Intelligence Pipeline | dedupe、Story clustering、PromotionDecision、Event/evidence、entity、geo、verification、RegionalRelevance | versioned pipeline jobs |
| Canonical Store | schema、migration、transactions、query indexes、audit lineage | SQLite WAL；達 gate 後再評估 PostgreSQL |
| Query Service | search/filter/pagination、freshness/coverage、quality-gated regional brief selector、representation | backend capability layer |
| REST API | public versioning、auth、rate limit、HTTP semantics | 同 backend 或獨立薄 transport |
| MCP Adapter | 少量 read-only tools/resources，轉呼叫 capability layer | 目前與 backend 同 process 的 `/mcp` 薄 transport；達隔離需求後可獨立部署 |
| Web UI | operational briefing 與 evidence exploration | static/SPA；不得直連 provider |
| Admin Plane | refresh/backfill/reprocess/source controls/audit | 與 public tools 分離、local trusted 起步 |

## 5. Canonical data flow

```mermaid
flowchart TD
    A[Source definition] --> B[Source run]
    B --> C[Bounded raw artifact]
    C --> D[Normalized document]
    D --> E{Identity / dedupe}
    E --> F[Story cluster]
    F --> G[Event + evidence links]
    D --> P[PromotionDecision]
    P --> G
    D --> H[Entity / location mentions]
    G --> I[Verification + severity + freshness]
    H --> I
    I --> R[RegionalRelevance]
    R --> J[Capability-owned brief / search / timeline projections]
    J --> K[UI / REST / MCP]
```

### 不變條件

- `source_run` 失敗時，不建立 fake Document 或 fallback fake Event。
- 每筆 outward Event 至少連到一筆 Document evidence。
- 同一來源重抓的 Document identity 穩定；內容更新可建立 revision，不以新 ID 洗掉歷史。
- Story clustering 可重算，但 external stable ID 與 merge/split history 必須可追蹤。
- LLM 或 heuristic enrichment 保存 method/version，不覆寫 raw/normalized fields。
- `source_country` 只描述來源 scope；`event_country` 只能由 location evidence 形成。RegionalRelevance 可使用 actor/entity/source scope，但不得覆寫或補造事件地點。
- UI、REST transport 與 MCP adapter 不得自行重做 promotion、regional ranking、freshness gate 或 coverage gap。

## 6. Taxonomy

### 6.1 領域模型

每筆 Story/Event 使用：

- `primary_domain`：主要 UI 歸屬，一個值。
- `domains[]`：可跨領域，多個值。
- `topics[]`：例如 `ai`、`semiconductor`、`election`、`earthquake`、`public_health`。
- `event_types[]`：例如 `policy_change`、`release`、`market_disruption`、`warning`、`disaster`。
- `entities[]`、`locations[]`：不以 category 字串代替實體或地區。

初始 domain registry：

| ID | 顯示名稱 | 狀態 |
| --- | --- | --- |
| `politics` | 政治 | 主領域 |
| `technology` | 科技發展 | 主領域 |
| `finance` | 金融 | 主領域 |
| `weather_disaster` | 氣象與重大天災 | 主領域 |
| `health` | 醫療與公共衛生 | 可擴充領域 |

資安、國防、能源、基礎設施與環境多半是 cross-cutting topic 或可選 domain；是否升格為主領域由產品決策，不由 adapter 自行新增。

### 6.2 Legacy mapping

| Legacy category | Target mapping | 注意事項 |
| --- | --- | --- |
| `geopolitics` | `primary_domain=politics` | 保留 `geopolitics` topic |
| `ai` | `primary_domain=technology` | 保留 `ai` topic |
| `finance` | `primary_domain=finance` | 市場 snapshot 不自動成為重大 Event |
| `infrastructure` | 依 evidence 映射至 `weather_disaster`、`technology` 或其他 domain | 不能整批盲目改名 |

Legacy API 在 deprecation window 內可保留 mapping，但 canonical store 不再以一類別一個 DB 分割。

## 7. 時間、可信度與資料狀態

### 7.1 時間欄位

- `event_start_at` / `event_end_at`：事件實際時間；未知時為 `null`。
- `published_at`：來源發布時間。
- `source_updated_at`：來源修正時間。
- `first_seen_at` / `last_seen_at`：Atlas 首次／最近觀測時間。
- `ingested_at`：寫入 canonical store 的時間。
- `generated_at`：brief 或 LLM artifact 產生時間。

所有 canonical timestamp 使用 UTC ISO 8601；UI 再轉換為 Asia/Taipei 或使用者時區。不得以 `ingested_at` 填補未知的 `event_start_at`。

### 7.2 1.3.0 已實作的分離狀態軸

| 軸 | Backend canonical values | 回答的問題 |
| --- | --- | --- |
| `verification_status` | `unverified`、`single_source`、`multi_source`、`primary_source_confirmed`、`official_confirmed`、`disputed`、`corrected`、`retracted` | 有哪些證據支持／反駁／修正？ |
| `event_severity` | `low`、`medium`、`high`、`critical` | 若為真，潛在影響多大？ |
| `freshness.status` | `current`、`stale`、`missing` | 資料相對於來源 cadence 是否夠新？ |
| `coverage.status` | `full`、`partial`、`missing` | 預期來源有多少可用？ |

上述值由 backend schema 與 query-state layer 擁有。UI、MCP 與 consumer 只能顯示或投影，不可加入 alias、改寫可信度或把未知值提升為已確認。Source health 的 `healthy`、`degraded`、`failed`、`unknown`、`disabled` 是另一條狀態軸，不應混入 coverage。

`confidence` 若仍以 0..1 提供，必須附 `method`、`components` 與 `version`；UI 不可只顯示一個無法解釋的小數。

## 8. Collection 與 scheduler

- 每個 source 有獨立 cadence、timeout、response limit、retry policy、required config 與 circuit/backoff state。
- scheduler 使用 bounded concurrency；單一 source failure 不阻斷其他來源。
- target-based provider 由一個 Source 擁有多個 `source_targets`；每個 target 有獨立 cadence、success/match、failure 與 exponential backoff，單一 ticker 失敗不能拖垮同批其他 targets。
- Company News target registry 以完整 TWSE／TPEX master snapshot 的 active Security identifier 建立 candidates；預設只啟用五個 canary，只有明確切換 `master_bounded` 才依上限做每日 rotation。partial／truncated master 不得用來停用既有 target。
- target result 先在 parent source run 內隔離，canonical persistence 成功後才提交 target success；persistence failure 必須把該 target run 降為 failed。
- 支援 conditional GET、stable cursor 或 provider checkpoint 時才做 incremental fetch。
- startup catch-up 依 provider 可回溯能力設定 window；powered-off 期間無法取得的內容標為 coverage gap。
- public read API 預設只讀 DB；管理者可提交 bounded refresh job，但 response 不同步等待長時間 provider I/O。
- reprocess 從既存 raw/document 開始，與 refetch 分開，避免不必要消耗 quota。

## 9. Storage 與演進

### 初期

- 單一 Node process、SQLite WAL、foreign keys、busy timeout、schema migration table。
- `atlas.sqlite` 是 v1 canonical store；既有 category/source/dashboard DB 為 legacy compatibility data。
- 以 transaction 寫入 `source_run → raw_artifact → document`，pipeline 可在後續 job 中處理。
- raw payload、excerpt、error detail 與 LLM artifact 具各自的 retention／redaction policy。

### 升級 gate

只有在量測證據顯示單機邊界不足時才引入 PostgreSQL、queue 或 worker separation，例如：

- collection 與 query 持續互相阻塞。
- DB size、write contention、backup/restore time 超過已確認 SLO。
- 需要多 host、高可用、多租戶或公開服務水平。
- pipeline job 需要可靠 lease、分散式 retry 或獨立擴縮。

演進時保留 Query/API contract，transport 與儲存替換不應迫使 OMI/Kuro 同步重寫。

## 10. UI information architecture

1. **Overview**：重大 stories、跨領域狀態、coverage/freshness、地圖與更新時間。
2. **Story detail**：摘要、timeline、Event、evidence、來源獨立性、entity/location、correction/retraction。
3. **Domains**：政治、科技、金融、災害與可擴充領域的趨勢與列表；Finance 將 promoted Event stream 與 held Company Document lane 分開呈現。
4. **Search**：全文／metadata 搜尋，支援 domain、topic、entity、location、time、verification、source filter。
5. **Sources**：registry、rights note、last run、last success/failure、cadence、coverage gap。
6. **System**：scheduler、pipeline lag、DB/schema、job failure、版本與 debug correlation ID。

地圖只顯示有明確 geo evidence 的 items；無座標事件仍在列表與搜尋中可見。

## 11. API、MCP 與 consumer

詳細 contract 見 [對外介面與整合契約](ExternalInterfaces.md)。核心規則：

- 使用 `/api/v1` major version 與 cursor pagination。
- v1/consumer profile response 同時帶 `contract_version`、`generated_at`、`data`、`freshness`、`coverage`、`warnings`；分頁資料另帶 `pagination`。
- source status 與 partial result 不藏在自由文字 summary。
- MCP 只轉呼叫共用 capability layer，第一版只提供 read-only capability；modern stateless 與 legacy stateless transport 使用同一 canonical projection。
- OMI 取得 external event evidence，不從 Atlas 接受交易結論。
- Kuro 取得 compact facts/brief，不從 Atlas 接受 persona 或通知決策。

## 12. Security、內容權利與 AI 安全

- Source Registry allowlist 決定可抓取 host；redirect 後仍需驗證，防止 SSRF 與私網探測。
- URL、HTML、XML、CSV 與 JSON 都需 size/depth bounds；UI output encoding 防止 stored XSS。
- 新聞中的 prompt-like 文字只是資料，不得改變 agent/system policy 或觸發工具。
- secrets、provider keys、trust token 不進 DB raw artifact、log、API error 或 git。
- 對外 API 需 TLS、authentication、rate limit、quota、request size limit 與 audit correlation ID。
- 保存與再散布以 source-specific rights matrix 控制；預設 metadata + short excerpt + link，不保存或回傳全文。
- Remote image display 另受 source-specific media policy 與 runtime usage context 控制；outward read 必須同時檢查 persisted media policy 與 current `sources.media_policy_json`。未知 rights、缺少明確展示授權／terms evidence／review time、未核准 host 或使用情境不符時立即降級為 candidate／link，不依賴下一次 crawl。UI 沒有 `remote_embed` 時不產生圖片區，broken image 直接收合；read path 不得抓 article HTML。
- LLM 摘要附 evidence IDs、model、prompt/version 與時間；生成失敗不影響 canonical evidence 查詢。

## 13. Observability 與驗證

至少量測：

- 每來源 run status、duration、HTTP class、document count、last success、next due。
- 各 domain 的 current/partial/stale coverage。
- payload truncated、parser failure、duplicate ratio、orphan Document、Event without evidence（必須為 0）。
- pipeline queue/lag、Story merge/split/revision、brief generation version。
- API latency/error、MCP call result、consumer contract version。

完成宣告分層：

1. source adapter fixture/live sample。
2. canonical DB/pipeline tests。
3. API contract/local smoke。
4. UI browser evidence。
5. MCP protocol smoke。
6. OMI/Kuro 實際 runtime adoption。

前一層健康不代表後一層完成。

## 14. 已知架構缺口

- 受支援且唯一的 runtime entrypoint 是 `src/atlasServer.js`；較早且無 production reference 的 `src/server.js`、legacy collector／registry 與 category store source 已移除。既有 legacy SQLite data 未刪除，也不再是 canonical runtime truth。
- Canonical Story/Event pipeline 已上線，但 clustering、entity extraction、severity 與 confidence 仍是 versioned deterministic baseline，尚未接完整 NLP 或 correction/retraction timeline。
- 自動測試已覆蓋 identity、dedupe、lineage、schema migration、lease/backoff、catch-up、304 與 domain freshness；malformed provider payload、rate-limit 與更多 adapter fixtures 仍需補強。
- `src/dashboard.js` 仍提供 legacy dashboard projection；它不擁有 canonical Story/Event truth，也不由查詢路徑抓取 provider。
- 本機唯讀 MCP 已提供通訊協定測試。公開網路授權及其他產品的接線由各自部署管理，請在接收端核對載入版本、實際查詢與降級行為。
- 需要逐來源完成 terms、attribution、redistribution 與 key-gated live acceptance，才能擴大到公網或第三方服務。

## 15. 待決策

優先需要使用者確認：部署範圍、多語策略、通知時效、保存期限、LLM 角色，以及是否把資安／能源／醫療升為第一級 domain。這些決策不阻擋 M1 canonical ingestion foundation，但會影響 UI、公開 API 與容量設計。

## 16. 研究儲存、容量與歷史回補

* `AtlasStore` 仍管理正式主庫。解析以 ct_input 與 ct_resolution_key 保存依賴，輸入證據、主檔或規則改變才喚醒相應工作。撤銷會經過原關聯與追蹤流程。ct_due 保存現行排程，只有觀測改變才新增不可變的檢查紀錄。歷史查詢從檢查當時的排程讀取。詳見[研究儲存](DataModel.md#schema-16-的研究儲存-layout-2)。
* 正常 scheduler 先分配即時採集。atlasRecovery 從缺日、上市櫃身分與交易所有效批次規劃同一公司的月窗。原 collector 取得可恢復的租約，透過 issuerHistory 對應 MOPS 清單、申報鍵、公開時間、明細與本機舊證據，再走原 pipeline、raw archive、tracking。月窗只影響相同公司的缺日。整個來源的即時水位、健康、退避及其他公司不得套用單一公司結果。
* 主庫保留當前與重建中版本的可查索引。退役的觀測以完整欄位和原 revision 存入歷史。相同分類版本重新啟用仍經過 topic_changes，回復後可繼續追查。個人關注不嵌入衍生投影。維護在最新還原點的隔離副本完成轉換與驗證，通過後由原 Tray 切回已核對 C/E 路徑的主庫。故障情境與回退步驟見[維運指南](../guides/operations.md#ola-容量維護與中斷復原)。
