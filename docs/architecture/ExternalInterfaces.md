# 對外介面與整合契約

> 目前支援的版本與採用檢查見[實作狀態](CurrentImplementationState.md)。下列介面依[REST 路由](../../src/atlasApi.js)、[MCP 工具](../../src/atlasMcp.js)與[能力層](../../src/atlasCapabilities.js)維護。

## Compute Hub 主題重算與唯讀對帳

從 OLA 根目錄使用 Node 24 執行 [compute-topics.mjs](../../scripts/compute-topics.mjs)。以下命令讀取指定截止時間前最近 32 筆可比對投影，先以正式分類器比對現存結果，再用同一快照鍵要求 Hub 分四片重算。

```powershell
$options = @('--before','2026-12-26T15:00:00.000Z','--limit','32','--batch-size','8','--target','auto')
$plan = node --env-file-if-exists=.env scripts/compute-topics.mjs @options | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or !$plan.key) { throw '快照核對失敗' }
node --env-file-if-exists=.env scripts/compute-topics.mjs @options --hub --expect-key $plan.key
```

- 省略 `--hub` 只在 OLA 唯讀驗算，未指定筆數時預覽至多 32 筆。`--hub` 用 Python 3.12 經 `C:/project/Compute Hub/integrations/shards_v1.py` 提交 `ola.topics.v1`。目標支援 auto、local、f17。
- 提交必填 `--limit N`，明訂單次快照需要的總筆數。查詢多讀一筆，回報 `requested`、`records`、`has_more`。不足 N 筆會以 `INSUFFICIENT_ELIGIBLE_DOCUMENTS` 及可用筆數拒絕，超過 N 筆只驗選定範圍。`--batch-size` 控制每片 1 至 2000 筆，沿用 `rebuildBatch` 上限，末片照收。總數可超過 2000，整筆快照與回傳 JSON 需可放入本機記憶體。逾時或回應不完整時保留原鍵查回。
- `--before` 接受含毫秒的 UTC ISO 時間，以 `sort_at` 截止，只取當前版本、無待改版、無明示 usage_context 的最新已投影文件，核對內容與修訂摘要，再按 revision 遞增切片。這不是還原當時完整資料庫。Hub 歷史結果逐欄核對原投影，避免重跑本機分類。將 `--before` 和時間改成 `--pending` 可按實際待處理序號核對，優先讀取各版本 prior，缺現成投影時以正式分類器作本批參照。遇限制資料、無資料或對帳失敗均非零退出。
- 使用 `openAtlasStore` 唯讀交易，離開交易並關閉資料庫後才發送。僅傳文件識別、序號、prior 標記與規則所需的文字、標記及中繼資料。限獲准在 Hub 兩端處理和留存的資料。Hub 管理輸入、輸出和收據。OLA 只顯示摘要、數量及收據識別，不採集、不改投影、不推游標。輸出須逐片、逐筆按序符合主題、物件、聲明、未分類原因，並重新讀取來源核對，異動時不可採用。
- 規則出自 [atlasTopics.js](../../src/atlasTopics.js) 與 [classifyProjectionInput](../../src/documents/projection.js)。`node scripts/compute-topics.mjs --bundle` 以 UTF-8、LF 輸出單檔模組。兩端限載入已審核、SHA-256 相符的部署版本。來源、規則、分片或目標改變會換鍵。提交前保留原鍵，未確認先以 `GET /api/jobs/by-key?key=原鍵` 查回，勿重送。已確認存在時可用原參數和原 `--expect-key` 重新讀回驗算，來源改變時停止。

### 固定快照效能比對

從 OLA 根目錄執行 `node --env-file-if-exists=.env scripts/measure-topics.mjs --size 512 --targets 'direct,direct'`，只使用原分類器。歷史截止時間預設 `2026-12-26T15:00:00.000Z`，可用 `--before` 改變。必填單次總筆數 `--size`，32、512、4096、10000 筆預設分別每片 8、128、256、256 筆，可用 `--batch-size` 調整。

獲准測試兩端時可用 `--targets 'direct,local,f17,auto,direct,auto' --hub --prefix ch1227-run1`。每個目標按指定順序獨立計時，一次呼叫共用同一快照。每組新實測指定新前綴（1 至 31 個英數或 `. _ : -`），可用 `--expect-source` 固定 `source_sha256`。前綴、目標序位、目標、分片、來源及程式決定 Hub 鍵。重用舊參數可能讀回既有工作，不能當新運算。提交前將鍵寫至 stderr，失敗停止，未確認須依原鍵查回。

stdout 每個通過完整對帳的目標一行 JSON。`wall_ms` 包含 direct 的原分類計算，或 Hub 的 Python client 啟動、上傳、派工、執行、結果讀回及 client 驗證。`read_ms`、`plan_ms` 為整批共用成本，`verify_ms` 為逐筆核對原投影與輸出摘要成本，Hub 回來另計來源重讀 `recheck_ms`。輸入摘要按 OLA 分片清單的 UTF-8 JSON 計算，輸出摘要按合併後的完整紀錄陣列計算，只排序物件鍵。陣列順序與各欄位均須相符。`local`、`f17` 是已核對的片數，`perf` 沿用 Hub 可用的計時資料。直算沒有 Hub 收據。

## 台美公司情報

個股查詢以 `exchange` 和 `symbol` 成對識別證券。支援 `TWSE`、`TPEX`、`NASDAQ`、`NYSE`。找不到證券回傳 404，身分不唯一回傳 409。市場彙總的公告和公司新聞預設涵蓋 TWSE 與 TPEX，查美股時明確提供市場。

| REST GET | MCP 工具 | 回傳範圍 |
| --- | --- | --- |
| `/api/v1/companies` | `atlas.company.list` | 公司目錄，支援市場、關鍵字與分頁 |
| `/api/v1/companies/{id}` | `atlas.company.get` | 公司與正式識別碼 |
| `/api/v1/companies/{id}/events`、`/evidence`、`/relations` | `atlas.company.events`、`atlas.company.evidence`、`atlas.company.relations` | 關聯事件、證據與關係 |
| `/api/v1/stocks/{exchange}/{symbol}`、`/api/v1/companies/{id}/snapshot` | `atlas.company.snapshot` | 有界公司概況 |
| `/api/v1/stocks/{exchange}/{symbol}/news` | `atlas.company.news` | 有個股身分證據的新聞、內容權利與該目標的採集狀態 |
| `/api/v1/company-disclosures` | `atlas.company.disclosures` | 官方公告、變更或申報，包含未提升為事件的文件 |
| `/api/v1/company-tracking` | `atlas.company.tracking` | 公司事實、承諾、展望與線索 |
| `/api/v1/company-tracking/items/{item_id}` | `atlas.company.tracking.detail` | 同一事項的修訂與查核時間軸 |
| `/api/v1/company-tracking/changes` | `atlas.company.tracking.changes` | 依固定序號上界前進的異動 |
| `/api/v1/company-intelligence` | `atlas.company.intelligence` | 個股研究摘要，按區段保留證據及截斷狀態 |

公告預設為 `view=documents`。其他檢視需要指定個股，`view=changes` 查變動，`view=filings` 僅支援 NASDAQ 和 NYSE。游標綁定查詢市場、個股及檢視方式。切換範圍時從第一頁開始。公告來源與一般新聞採集目標各自報告覆蓋程度。

[公司情報](../../src/entities/companyIntelligence.js)從公告與新聞各取最多 50 筆，依序回傳 `reports`、`calendar`、`guidance`、`relationships`、`news_groups`、`review_notices`。每一區預設顯示 10 筆，`limit` 為 1 至 50。看 `matched_in_window` 和 `truncated` 判斷是否還有內容。即使時效為 `current`，`coverage.status` 仍是 `partial`，缺項標記為 `unknown_not_observed`。行事曆只收已公告的會議。新聞使用限制可能使部分區段缺資料。若區段運算回報逾時，該段保留空陣列，`matched_in_window=null`，`warnings` 加入帶有 `section` 的 `SECTION_TIMEOUT`，其餘區段仍可用。整體讀取程序逾時仍回 504。

文件的 `classification`、事件的 `publication_status` 與 `publication_reason` 由後端提供。驗證分類收斂時使用 `scripts/verify-classification-convergence-copy.mjs <獨立資料庫>`，再將產生的 `copied_database` 傳給 `scripts/preview-classification-copy.mjs`。預覽另建一份資料庫和專用端點檔，保留原驗收副本。詳見[開發指南](../guides/development.md)。

## 官方總經

| REST GET | MCP 工具 | 查詢內容 |
| --- | --- | --- |
| `/api/v1/macro/calendar` | `atlas.macro.calendar` | 已知日曆、時間精度和覆蓋缺口 |
| `/api/v1/macro/releases` | — | 公布期別清單 |
| `/api/v1/macro/releases/{id}` | `atlas.macro.release` | 單一期別、觀測與版本證據 |
| `/api/v1/macro/indicators` | `atlas.macro.indicator` | 指標定義、單位與調整方式 |
| `/api/v1/macro/observations` | `atlas.macro.observations` | 觀測值與修訂歷史 |

日曆中的排程只表示預定公布。請同時核對期別、取得狀態、公布時間和實際觀測。`as_of` 表達 OLA 當時已掌握的資訊。缺值與零值分開處理。

## 1. 目標

REST、MCP、OMI 與 Kuro 必須使用同一個 backend capability layer。Transport 可以不同，但 taxonomy、evidence、freshness、coverage、verification 與排序規則不能各自重做。

## 2. REST API

### 2.1 Versioning

- 新 canonical API 使用 `/api/v1`。
- major version 承擔 breaking contract；minor/additive change 透過 response `contract_version` 表達。
- 現有 `/api/events`、`/api/dashboard` 等為 legacy compatibility surface，先標示 deprecation，不在 v1 未驗證前移除。

### 2.2 主要 REST 入口

| Method / Path | 用途 | 狀態 |
| --- | --- | --- |
| `GET /api/v1/health` | process、DB/schema、readiness；不把所有 provider 短暫失敗等同 process unhealthy | 已實作 |
| `GET /api/v1/profiles` | backend-owned representation profiles 與 consumer contract version | 已實作 |
| `GET /api/v1/domains` | domain/topic registry 與顯示 metadata | 已實作 |
| `GET /api/v1/freshness` | 全域或 domain-scoped freshness、coverage、gap warnings | 已實作 |
| `GET /api/v1/sources` | source registry、last run、last success/failure、coverage | 已實作 |
| `GET /api/v1/documents[/{id}]` | normalized document list/detail | 已實作 |
| `GET /api/v1/stories[/{id}]` | story list/detail、timeline、evidence、verification | 已實作 |
| `GET /api/v1/events[/{id}]` | 結構化 event list/detail | 已實作 |
| `GET /api/v1/company-news` | 台美公司新聞，含公司與證券身分、使用限制及目標覆蓋範圍 | 已實作 |
| `GET /api/v1/stocks/{exchange}/{symbol}/news` | exact stock Company News Documents；個股 target coverage、rights、scoped cursor | 已實作，正式 runtime 採用另驗 |
| `GET /api/v1/entities[/{id}]` | entity list/profile | 已實作 |
| `GET /api/v1/entities/{id}/events` | entity 關聯 events | 已實作 |
| `GET /api/v1/search` | bounded mixed-result search | 已實作 |
| `GET /api/v1/brief` | 可重現的 compact brief；帶 scope、as-of 與 evidence IDs | 已實作 |
| `GET /api/v1/newsroom` | [個人新聞網](../product/PersonalNewsroom.md)精選與台美經濟日曆，無查詢參數，唯讀 | 已實作 |
| `GET /api/v1/changes` | 故事、事件與總經變更紀錄，游標綁定查詢範圍 | 已實作 |
| `GET /api/v1/collector` | collector/scheduler 狀態 | 已實作、local operational surface |
| `POST /api/v1/collect` | bounded source collection control | 已實作、loopback only；不屬 public read surface |

#### 警報發布與生效時間

NCDR、氣象署天氣警特報與美國 NWS 警報以文件的 `published_at` 計算新聞時間，缺值才依序取 `first_seen_at`、`fetched_at`。故事的 `last_seen_at` 與事件的 `last_updated_at` 依各自納入的文件取最新新聞時間。原有的 `observed_at` 保留來源所載的生效或起始時間，事件 `occurred_at` 可在未來。已確認的官方預告不表示管制已實施。相同警報重抓或進入生效時段都不應刷新新聞排序。

#### 即時新聞

`GET /api/v1/documents?stream=all&limit=40` 供 [即時新聞](../../public/wire.html) 唯讀查詢。省略 `stream` 沿用原文件列表。指定後限定新聞文件，以啟用中的編輯頻道、媒體與發行人新聞室篩選，按刊登時間倒序，缺值時沿用觀測或抓取時間。同一原文由不同頻道發現時保留原文件和各自的觀測，對應版面都能列出該文件。

- `stream` 可選 `all`、`finance`、`technology`、`politics`、`life`、`culture`、`latest`，其他非空值回傳 400。最後一項為綜合快訊。版面代表來源分類，與文件內容的 `domain` 可交集查詢。生活、文體及綜合頻道的來源 `domains` 可以是空陣列。
- 沿用 `q`、`from`、`to`、`limit` 和 `pagination.next_cursor`，更改條件時回到首頁。`source` 指原始入庫來源。只有指定版面時才增加 `companies`，從現有關聯查詢台美股票，沒有對應時為空陣列。標題提及與公司聲明的性質不同。
- 個股仍走 `GET /api/v1/stocks/{exchange}/{symbol}/news`。OMI 的台股 `GET /api/stocks/{stock_id}/news` 讀取這份資料。公司辨識與內容驗證狀態分開，新聞只供補充查閱。

Target-based sources 在 Source `health.targets` 另外公開 `registered`、`enabled`、`failed` 與 `latest_success_at` 摘要。Company snapshot 的 `coverage.general_news` 使用 company-specific target state，並公開 rolling 30-day `document_count`。來源健康不能替未執行的 target 宣告 current。

### 來源狀態與查詢範圍

`GET /api/v1/sources?profile=source_status_v1` 與 MCP `atlas.sources.status` 共用 `coverage.scope=source_registry_health`。以 `registry_domain` 內啟用的 `expected_sources` 為分母，null 表示全域。停用另列。以下各軸分別對帳，不跨軸加總。

- `healthy_sources`、`degraded_sources`、`failed_sources`、`unknown_sources` 依最近完成輪次判定。進行中看 `health.last_fetch_status`。簡報的 `source_health.usable` 保留下游相容語意，另列 healthy 與 degraded。舊版來源 ok 須 healthy 且 current。
- `successful_sources` 與 `ever_successful_sources` 均計有 `last_success_at` 的來源，沿用 success 或 partial。時效另看 `current_sources`、`stale_sources`、`missing_sources`。
- `collection_gaps` 依 `health.last_gap_status` 分列 none、bounded、recoverable_partial、unrecoverable、unknown。`gap_unknown_sources` 同 unknown。none 僅指未報缺口。全數健康、曾成功、時效 current 且均無已報缺口才可在此範圍回 full。無曾成功來源為 missing，其餘為 partial。逐源警告含 SOURCE_DEGRADED 與 SOURCE_GAP_UNKNOWN。
- `history_coverage.status`、`filter_coverage.status` 均為 unknown。歷史連續區間另查 recovery。提供 query_scope 時另有 QUERY_COVERAGE_UNKNOWN。閱讀頁的統計範圍見 [OLA Reader R4](#ola-reader-r4)。

下列管理介面仍在規劃中。

| Method / Path | 用途 | 狀態 |
| --- | --- | --- |
| `POST /api/v1/admin/jobs` | trusted admin 的 bounded refresh/backfill/reprocess | 未實作 |
| `GET /api/v1/admin/jobs/{id}` | job progress、error、counts、audit | 未實作 |

### 2.3 查詢範圍與限制

- 通用 list filter：單一 `domain`、`q`、`from`、`to`、`cursor`、`limit=1..200`。
- Documents：另支援單一 `source`、`document_type`。
- Stories：另支援單一 `status`。
- Events／Brief：另支援單一 `event_type`、ISO 3166-1 alpha-2 `country`、`entity`、`severity`、`lifecycle`、`verification`；Brief 另支援 `presentation=global|east_asia|taiwan_focus|japan_focus`。
- Sources：支援單一 `domain`。
- Changes 支援 `domain`、`change_type`、`exchange` 與 `symbol`、`order`、`cursor` 和 `limit`。順序預設 `forward`，`recent` 由新到舊。
- Company News：`market=TWSE|TPEX|NASDAQ|NYSE` 可重複或逗號分隔，`limit=1..50`，opaque cursor 綁定排序與 market scope；回傳一個 canonical Document 一列，不與 Event stream 混合。
- Stock News：`exchange=TWSE|TPEX|NASDAQ|NYSE`、exact symbol、`limit=1..50`（預設 20）、`cursor`；profile 為 `company_news_stock_v1`。REST 與 `atlas.company.news` 共用 `companyNewsStock`。Cursor 綁定 profile、exchange、symbol、Company/Security IDs；排序為 `COALESCE(published_at, observed_at, fetched_at), id` 降冪，512 KiB item budget 截斷後從最後一筆已回傳文件續頁。
- Stock News 的 `stock` 包含 company_id/security_id。每篇文件保留所有已解析公司關聯：同篇共同報導可同時出現在不同股票頁，無目標關聯的文件不回傳。identity 不唯一為 409，查無 identity 為 404，錯誤市場／cursor／limit 為 400。
- Stock News `freshness`／`coverage.scope=stock` 只使用該股票 target，`as_of` 為最後成功時間、`data_as_of` 為最後匹配時間；rolling document_count 仍是 company scope，明示 `document_count_scope=company`。成功零筆不等於沒有新聞，未註冊 target 為 missing，best_effort 不代表完整覆蓋。
- Stored news 的 rights usage_context 必須匹配 server contentUsageContext，否則新 Stock News 接口回 403；保留原標題、來源與完整 rights。此接口用於本機服務間整合，不代表已完成公網 authentication／rate limit 或擴大內容使用政策。
- Search：要求至少兩個字元的 `q`，並支援 `limit` 與可選 representation `profile`。
- `verification` 僅接受 `unverified`、`single_source`、`multi_source`、`primary_source_confirmed`、`official_confirmed`、`disputed`、`corrected`、`retracted`。

逗號分隔 multi-value filter，以及 `topic`、`entity_id`、`location_id`、`source_id`、`language` 等統一 filter vocabulary 仍屬 target state。需要時必須先定義 cursor scope 與 compatibility，不可由 client 自行拆成另一套語意。分類值由 `/api/v1/domains` 發布，client 不應內建永久封閉清單。

### 2.4 Response envelope

```json
{
  "contract_version": "1.2",
  "profile": "latest_events_v1",
  "generated_at": "2026-08-23T08:10:00Z",
  "data": [],
  "pagination": {
    "count": 0,
    "next_cursor": null
  },
  "freshness": {
    "status": "current",
    "as_of": "2026-08-23T08:09:00Z"
  },
  "coverage": {
    "status": "partial",
    "expected_sources": 8,
    "successful_sources": 7
  },
  "warnings": []
}
```

### 2.5 HTTP semantics

一般與 profile 搜尋、含 `q` 的文件、事件、故事、實體、公司及摘要清單，以及檔案型資料庫的 `company-intelligence` 和 `atlas.company.intelligence`，共用[唯讀程序](../../src/atlasSearchReader.js)。一筆執行、最多四筆排隊。24 秒時限含排隊，逾時回 `504 search_timeout`，佇列已滿回 `503 search_busy`，唯讀程序無法啟動或無法開啟共用資料庫時回 `503 search_unavailable`。對應 MCP 工具使用相同錯誤碼及 `isError`。不要把錯誤轉成零筆結果。程序只接受可獨立開啟的資料庫，隔離整合測試請使用檔案型 SQLite。

- `200`：查詢成功；`coverage=partial` 可和有效資料並存。
- `400`：filter、cursor、range 或 request shape 無效。
- `401/403`：未驗證或無權限；不能只靠 `caller_profile`。
- `404`：stable resource 不存在或已不可見。
- `409`：admin job conflict 或 idempotency conflict。
- `429`：rate/quota limit；提供 bounded retry hint。
- `503`：canonical read service 不可用或沒有任何可用資料面；單一 provider failure 通常不是 503。

錯誤使用 predictable code，不把 secret、raw upstream response 或 stack trace 回傳給 client。

## 3. MCP

### 3.1 通用工具

| Tool | 說明 |
| --- | --- |
| `atlas.latest` | 依指定範圍取得最新事件 |
| `atlas.stories` | 取得故事清單 |
| `atlas.search` | bounded search，回傳 story/event/document references |
| `atlas.story.get` | 取得單一 Story 的 timeline、evidence、freshness 與 coverage |
| `atlas.brief` | 取得可供 agent 使用、來源可追溯的 brief；支援獨立的 ISO alpha-2 `country` location filter 與 `presentation` selection preference |
| `atlas.changes` | 讀取可續接的故事、事件與總經變更紀錄 |
| `atlas.sources.status` | 查詢 source health、last success 與 coverage gap |

### 3.2 Resources

- `atlas://stories/{story_id}`
- `atlas://brief/latest`
- `atlas://sources/status`
- `atlas://domains`

### 3.3 邊界

- `/mcp` transport 只呼叫與 REST 共用的 capability layer，不直接呼叫 store/provider，也不計算可信度。
- 第一版不提供 delete、publish、notify、refresh-all 或任意 URL fetch。
- refresh/backfill 若日後需要，作為 trusted admin capability，和 public tools 分開。
- MCP response 保留 stable IDs、as-of、source links、freshness、coverage、warnings 與 contract version。
- MCP `2026-07-28` 完整驗證走 `server/discover → tools/list → representative tool call/resource read`；legacy 相容面另走 `initialize → tools/list`。本機 endpoint 的 transport 驗證不等於外部 host/connector 已採用。
- 目前 `/mcp` 只接受 loopback，並驗證 localhost Host/Origin；public auth、tunnel 與多使用者不是這個邊界的一部分。

## 4. OMI 整合

### 4.1 Atlas 提供

- 與市場相關的政治、科技、金融、災害 stories/events。
- entity、地區、產業 topic、時間線與 supporting/disputing evidence。
- source independence、verification、freshness、coverage 與 data limits。
- stable IDs，讓 OMI 可保存引用或建立關聯，而不是複製全文。

### 4.2 OMI 保留

- 行情、基本面、籌碼、持倉、交易日與市場 freshness 的 canonical semantics。
- Atlas story 和特定股票／產業／市場之間的影響判斷。
- 投資情境、風險、反證、建議與任何交易行為。

### 4.3 建議呼叫流程

```text
OMI question / scheduled analysis
  -> OMI internal policy chooses external-news scope
  -> Atlas /api/v1/brief or /stories query
  -> OMI validates freshness + coverage + evidence IDs
  -> OMI joins its own market data
  -> OMI produces market-specific answer with Atlas citations
```

若 Atlas 不可用，OMI 應保留自身資料並清楚降級，不把新聞缺口當成「沒有風險」。Atlas 也不應為 OMI 建立第二套市場 DB。

## 5. Kuro 整合

### 5.1 Atlas 提供

- compact brief：標題、兩三句摘要、domain、severity、verification、as-of、來源連結。
- story updates：新增、升級、修正、爭議、解除或 retraction。
- 可供 Kuro 決定是否值得說明的 structured importance；必須能解釋，不是黑箱 persona 文案。

### 5.2 Kuro 保留

- 使用者偏好、安靜時間、通知頻率、去打擾策略。
- 桌寵人格、語氣、情緒、動畫、TTS 與對話上下文。
- 是否主動提醒及如何把消息說成人話。

### 5.3 建議呼叫流程

```text
Kuro timer / user request
  -> Kuro resumes /api/v1/changes with its persisted cursor
  -> Kuro selects relevant update IDs and reads brief/story through REST or MCP
  -> Kuro checks freshness + warnings + last delivered story IDs
  -> Kuro applies local notification/persona policy
  -> user-facing message links back to Atlas Story/source
```

避免讓 Kuro 直接抓 publisher RSS；否則來源限制、去重、correction 與 Atlas UI 會出現不同真相。

## 6. Representation profiles

`personal_newsroom_v1` 可附 `data.edition_sources[]`。按焦點、延伸與其對照稿首次出現的 `source_id` 去重，最多 135 筆。每列僅有 `source_id`、採集狀態 `status`、時效 `freshness_status`、最近成功時間 `last_success_at`。取用與 `source_status_v1` 相同的健康規則。成功時間缺漏或晚於編整當下時，時間為 null、時效為 missing。健康而且時效有效才計入正常頻道。舊回應缺此欄時只能顯示全站狀態。外層 `freshness`、`coverage` 與 `warnings` 仍涵蓋來源登錄表，日曆仍以 `data.calendar.status` 為準。

目前通用 API 與 MCP 共用下列 server-owned、versioned profiles：

- `personal_newsroom_v1` 供 LULULAB 經 `ola.newsroom` 讀取。每個 `data.highlights` 項目帶事件 ID、閱讀主題 `desk`、原始領域、標題、來源、時間及證據計數。各主題最先出現的項目組成工作台短版。`data.calendar` 保留日曆覆蓋狀態與 `releases`，用 `country_code`、`release_group`、`id`、`indicator_id` 回查。只有發布後且期別相符的指標才有 `actual`。缺值為 null，0 仍是有效觀測。
- 精選主稿可帶 `related_reports[]`，至多另列四個出版者的原標題、署名、原文網址、時間與 `event_id`。既有支持文件可與主稿共用事件 ID。按[同題規則](../guides/newsroom-groups.md)整理的閱讀連結不影響 `independent_source_count` 或 `evidence_count`。舊回應缺此欄時視為沒有對照。
- 可選的 `summary_zh` 含 `method`、`text`、`source_ids`。方法 `publisher` 對應一家媒體的原文導言，`local_model` 僅用一至三份明確允許改寫的資料。對應來源須出現在該主稿或對照中，適用的署名及授權連結一併展示。缺少這一欄不代表沒有原稿。生成內容僅供閱讀，不回寫共用 Event、Story 或公司文件。
- 選用的 `data.more_reports` 和 `data.highlights` 使用相同欄位與判定條件，兩者主稿 ID 不重複。前者每主題上限四則、合計最多十二則，只供延伸閱讀及完整頁的篩選使用。工作台只取 `highlights` 每主題第一篇。後者仍以十五則為上限。
- `brief_compact_v1`：Kuro／一般 agent 使用。
- `evidence_pack_v1`：OMI／分析 agent 使用。
- `story_detail_v1`：UI／研究使用。
- `change_feed_v1`：Kuro 背景同步與其他 durable consumers。排序和分頁前限定 `story_updates` 及[已登錄的總經 producer](../../src/macro/changeJournal.js)。個股依故事前後實體快照比對。未知類型可形成序號間隔，消費端用回傳的游標續讀。公告的 `view=changes` 依首次觀測排序，不代表歷次改稿。
- `source_status_v1`、`latest_events_v1`、`search_results_v1`、`domain_registry_v1`：對應 bounded capability 投影。

profile 只控制欄位與大小，不改變 evidence、verification 或權限。profile 名稱不是 authentication。

`presentation` 是 backend capability 的 selection preference，不是新的 event truth。Selector 在 DB `LIMIT` 前先以共享 policy 排除過期、cancelled／superseded 與 retracted／disputed／unverified 候選，再由 capability layer 重做完整 quality gate 與 durable RegionalRelevance 排序；區域證據不足時回傳較少項目與 `coverage_gaps`，不得由 UI 或 MCP 以 global filler 補滿。REST 與 MCP 的 `country=TW|JP` 都是 event location filter，與 presentation 分離；來源所屬國不得填入缺失的 event country。

`reader=true` 的綜合首頁保留 `focus`，並可回傳 `highlights?: Array<ReaderItem & {reason: string}>`。要聞依推薦順序排列，首項即 `focus`，沒有要聞時為空陣列及 `null`。舊回應缺少 `highlights` 時可沿用 `focus`。篩選、個人清單和續頁不另推要聞。要聞不改變 `items` 的時間倒序、總數、剩餘數或游標。

Timeline 的 `items[]`、`focus`、`highlights[]` 和 `timelineDetail.item` 可含 `representative_media` 或省略。REST 與 MCP 共用文件投影，每頁一次批次讀取，只有本篇來源匹配且持久和現行政策都允許的 `remote_embed` 才帶圖。消費端直接使用原 `url`，保留 `attribution`、原文連結、可用的 `width` / `height` 和來源訊頭，不得代理、保存圖檔或用相關稿補圖。其餘欄位含 `id`、`url_hash`（傳輸網址 UTF-8 的 SHA-256 小寫十六進位）、`document_id`、`source_id`、`rights_class`。

限本機伺服器 `POST /api/v1/media/failure`，使用 `X-Atlas-Personal: 1`、無 Origin、JSON `{documentId,mediaId,urlHash}`。三值直接取同一圖的 `document_id`、`id`、`url_hash`，不送網址。網頁僅在上線且重試仍失敗時通報一次，收起該圖。回覆 `{accepted:boolean}`，已處理、過期或身分不符為 false。處理不觸發網路請求。原排程依來源間隔退避、試顯或更新 metadata。第三次同 URL 失敗停止試顯，新 URL 可獨立採用。

`representative_media` 是 nullable additive field，可出現在 Document、Story 與 compact Event projection；它包含實際 media-owning `document_id`／`source_id`、attribution、rights class、effective display policy 與 current policy version。REST 與 MCP 的一般及 profile 搜尋、清單、詳情、證據包和公司快照均使用相同的展示政策。未通過的代表圖回傳 null 或省略，詳情的 media 陣列也排除不可展示網址。內部採集與稽核仍可區分候選和拒絕原因。Consumer 只有在 `display_policy=remote_embed` 時才可顯示遠端圖片，且 media 不取代 `representative_url` 或 evidence IDs。Backend 會以 persisted media policy 與 current source policy 共同 fail closed，再依 display-aware evidence priority 選圖；Source status 的 `media_policy` 另公開 `display_authorization`、`terms_url`、`reviewed_at` 與 allowed hosts，供稽核 policy 依據。這些欄位是 additive，consumer contract 為 `1.2`。

變更游標由後端管理。續接必須維持相同領域、變更類型、證券身分及順序。切換查詢範圍時請重新開始。

## 7. 相容與採用策略

1. `已完成`：建立 `/api/v1` contract tests、legacy projection mapping、representation profiles 與 durable change feed。
2. `已完成`：建立 read-only MCP transport 並完成 modern/legacy local protocol smoke。
3. `已完成`：正式 Newsroom 與 Full Map 改讀 v1；Full Map 使用 cursor pagination、canonical domain/geo，legacy projection 僅保留作 compatibility path。
4. OMI 的接線由使用端驗證，需確認實際讀到相同證據，並由 OMI 決定市場語意。
5. Kuro 的接線由使用端驗證，需確認變更游標續接、摘要讀取和通知責任。
6. `待完成`：以 access log/contract version 確認 legacy consumer 歸零後，才討論移除舊 API。

完成整合的證據不是「endpoint 存在」，而是 consumer runtime 實際讀到正確 contract，並在 stale/partial/failure state 下保持 truthful degradation。

## Local runtime discovery

`GET /api/v1/runtime` is loopback-only and returns the running instance identity without DB queries.
The executable publishes `data/runtime/atlas-endpoint.json` atomically after listening; it contains
schema_version=1, service=open-intel-atlas, installation_id, instance_id, pid, started_at, version,
status=running and base_url. This readiness snapshot is not a liveness lease: consumers must compare
it to the live runtime endpoint. Shutdown does not mutate shared state, so an old process cannot
clobber a successor. `atlas-port.json` remains the Tray's separate port-selection preference.
Custom DB executables need an explicit `ATLAS_ENDPOINT_STATE_PATH`; embedded runtimes only publish
when passed `endpointStatePath`. Isolated tests must use their own path. Publication requires a
loopback listener. Tray's occupied-port duplicate-process protection remains unchanged.

## Company News relevance and repair

Yahoo target scope is discovery provenance, not entity evidence. `entities/companyNewsRelevance.js`
builds canonical read-only identity context and classifies title / feed summary. Unique canonical
names/aliases or explicitly formatted tickers produce `content_identity_match` mentions (rule grade
0.9, not a calibrated probability). Bare numeric matches and unavailable identity fail closed.
Matched field/text/validator are preserved in mention metadata. Documents remain ineligible for Event promotion.

Only source/target-scoped Yahoo-derived hints may be retracted. Other evidence owners and discovery
observations survive; validated empty feeds do not advance last_match_at. Target runs distinguish
NO_ENTITY_MATCH / IDENTITY_UNAVAILABLE from fetch failure.

`node scripts/remediate-company-news-target-hints.mjs --db PATH --report NEW_PATH` is read-only and
bounded to 1,000 Yahoo documents. Review its exact before/after plan; stop the writer before
`--apply --backup NEW_BACKUP_PATH`. Apply backs up first and atomically updates metadata, mentions,
Story links and historical match timestamps. It never uses remediation time as freshness.
Rerun dry-run must show zero changes. Originals, source runs and observations are not deleted.

### 每日情報補充欄位

`GET /api/v1/newsroom` 的編輯工作執行緒快照可帶 `data.daily`。原 profile 和必填欄位不變。準備中、直接查詢回退及舊版服務可省略這個區塊。讀取不會出刊或採集。此區塊限個人新聞網，現有 MCP brief 與 OMI 不消費此欄位。

- `at` 是本輪核對時間，最長快取五分鐘。`topics` 每個主題含 name、kind（company 或 policy）、gaps（來源 ID）、limited（候選達上限）及 reports。只選取近 31 天首次收錄、發布時間未超前的官方文件，候選最多 400 筆，各主題最多三筆。相同網址或同一公報號不重複列出。每筆標題沿用刊頭署名與權利欄位，另有 seen（收錄時間）和 stage（文件提示，不代表法律效力）。gaps 為空不保證文件完整。
- `prior` 按 release id 連結同指標較早統計期的最新可得觀測，保留 reference_period 和 actual。缺資料留空，不代填零。
- `archive` 回傳近七個台北日已產生的晨報，含實際出刊時間 at、選入的 reports、來源異常的主題名 gaps。每日上午 07:30 起由編輯執行緒首次成功時產生當日快照，採過去 24 小時的精選與追蹤主稿。停機整天不回填當日，不保證跨期無重疊。位置為主庫檔名加 `.editions/YYYY-MM-DD.json`，不修改主庫 schema，歷史檔不自動刪除。

## 公司事項的讀取

三個入口共用 [trackingRead](../../src/entities/trackingRead.js)。依序使用 company_tracking_v1、company_tracking_detail_v1、company_tracking_changes_v1。指定 company_id 或同時提供 exchange、symbol。詳情只需 item_id，傳入股票時會驗證歸屬。清單及異動接受 kind、state，異動另支援 industry 或 after_sequence。limit 為每頁 1 至 50 筆。歷史 as_of 必須含時區，早於可證明的掛牌紀錄會回 404。時間軸按記錄時間倒序，查核列可與同版修訂列並存。

coverage.progress 區分 traversed、drained、deferred 和 archive_pending。歷史查詢省略現在的進度。last_check.coverage 描述這次比較範圍，history_complete 保留歷史缺口。evidence 為來源識別與定位資料，後補的 legacy_current_only 不能證明早期狀態。on_time 目前保留空值。

清單與詳情的查核列依 [追蹤查核](../../src/entities/tracking.js) 回傳 `last_check.coverage`。無適用查核時 last_check 為 null，異動列表不附查核內容。新查核在原 requested_from、requested_to 和 reason 之外增加下列可空欄位，舊紀錄可能省略。判斷本次是否完成仍看 required_scope_complete。

- `first_uncovered_at` 是請求區間內第一個未連續覆蓋的時間，從起點或已證終點下一毫秒算起，格式為 UTC ISO。區間已覆蓋時為 null，即使仍有其他查核阻礙。
- `proof_status` 描述該處的證據狀態。交易所來源可為 open_day、awaiting_history、listing_conflict 或對應歷史窗的終態原因，如 no_identity_proof、market_period_unknown。無整日證明能力的來源可為 no_proof_writer。null 表示已覆蓋或此處無額外診斷，不能單獨推論零公告。
- `proof_run_id` 指向該缺口對應的已結束歷史窗 run，可能是未能核身的回應。無對應 run 或請求區間已覆蓋時為 null。實際用來證明連續範圍的 run 仍看 effective_runs。台灣發行人依台北日與掛牌有效期核對，部分證據不推展到整月。

沿用相同參數與 pagination.next_cursor。異動用 coverage.upper_sequence 固定上界，最後一頁才將 through_sequence 用作下一輪 after_sequence。游標經 24 小時失效或範圍不同時，409 cursor_expired_rebuild_from_sequence_0 表示從序號 0 重建。原 changes 不會回傳 ct_revision。

## 主題、完整時間軸與個人關注

[OLA-20261226-P16 r1／r2 REST 與 MCP 欄位](../agent-runs/OLA-P16-contract.md) 定義 topics、timeline、detail 與 watches。分類版本獨立於原四領域，查詢沿用唯讀工作程序。游標綁定條件、觀測時間、投影序列與匹配文件集合。收到 409 snapshot_changed 時清除先前頁面重新讀取。原貼未驗證、轉述、預告與已執行分列；權利依資料的 usage_context 限制。個人寫入經既有採集 worker 執行，僅開放私有伺服器端。公用 MCP 保持唯讀，不暴露個人關注。

來源 recovery 區別嘗試、回應、解析、掃描及已證實完整區間。飽和窗口另存，後續即使恢復採集，完整水位仍不能越過缺口。來源狀態 unknown 對應 SOURCE_GAP_UNKNOWN。

r3 的 [採集與讀取契約](../agent-runs/OLA-P16-contract.md#r3-採集與讀取) 分列來源重試時間、快照和已到期公報證據。公司公告與公司新聞經既有唯讀工作程序查詢，health 的 api_reads_since_start 提供路徑與耗時統計，不含個人條件。

MOPS 歷史重大訊息透過既有採集器、HTTP worker 與 raw 管線，只允許固定 t05st01 及 t05st01_detail POST。依交易所、發行人、完整日期範圍和序號核對。單一歷史鏈使用正常排程剩餘容量，最遲在租約或正常採集期限前預留一次 15 秒 HTTP 預算。無身分的空月不證完整。回應失敗依 Retry-After 及本機退避，歷史查詢不改寫即時來源健康。REST/MCP 的 recovery.issuer_history 分列月份工作數、請求缺日、下次嘗試與上次完成時間。此範圍僅涵蓋可識別上市櫃發行人，不延伸至 Yahoo 或整體歷史完整性。健康容量讀取使用快取 worker 的頁數、可再用空間、layout、check 及 association 高水位，請求不掃 dbstat。

### OLA Reader R4

[R4 對接契約](../agent-runs/OLA-Reader-R4-Contract.md) 補充 reader=true 的 GET timeline 與私有 POST timeline，後者只讀。公開 atlas_timeline 可用 reader、category、regions、includeRelated，無 watchId 或個人清單。沿用單一能力層與唯讀程序。未傳 R4 條件的 P16 使用原模式，舊版單筆靜音仍可檢視。R4 的單筆與聯集均排除靜音，啟用關注與全域條件分別求值後取交集。

投影 1.2.0 的 reader_rows 隨 topic_projection 在同一交易更新。顯示資格、時效與內容用途先於事件去重。時間序以 sortAt、documentId 由新到舊，首頁計算精確總數，穩定續頁沿用快照。新增資料由 revision 上界排除，投影修訂、事件重組、地區或來源變更可能觸發重驗，409 時整批重讀。日期精度只保留日期，不能用 sortAt 宣稱發稿時刻。新聞焦點分數不參與 Event 發布、領域分類或 OMI。

R4 timeline Page 的 `coverage.scope=reader_page`。category 為請求指定值或 null，returned 是本頁 items 筆數，classified 是其中具至少一個分類的筆數，多分類仍只計一次。完整性 status 固定 unknown，coverage.warnings 含 QUERY_COVERAGE_UNKNOWN。索引未就緒另含 INDEX_NOT_READY。`index.ready` 只描述投影狀態。countsOnly 與 P16 原頁面維持原契約。

[地區投影](../../src/documents/readerGeo.js) 的 directRegions 含標題直接線索、結構化地點及有證據的直接受影響對象。relatedRegions 僅收明示間接影響，重疊時直接優先，篩選預設只用直接，includeRelated=true 才納入間接。事件層須核對支持文件與來源。來源國、語言、標籤和相關分數本身不能證明受影響地區。

[事件地理證據](../../src/atlasPromotion.js) 區分主地點與受影響國。GDACS 的 properties.affectedcountries 依有效 ISO 二碼或三碼識別，兩碼系統互相矛盾或僅有國名時不採用，重複國家保留首個有效陣列位置。通用結構須具有效 country_code、direct 或 indirect 的 impact 與非空 evidence_ref。僅直接證據進入 geography.affected_countries，無證據時狀態為 unknown。間接證據不改寫事件地點或 country 篩選。

### AI Reader（2026-12-29）

沿用 GET、私站 POST /api/v1/timeline 及 atlas_timeline。reader=true 時 category=ai 為全集，ai_models、ai_agents、ai_research、ai_business、ai_infra、ai_governance、ai_society 可重疊，另可按 ai_core、ai_general、ai_unknown 選層。其他來源、時間、主題、地域與個人條件保持交集。includeRelated 預設 false，true 加入實質關聯，出版國本身不構成事件國。項目可見 aiLevel、aiCategories、aiEvidence、publisherCountry、companyEvidence 與原有 directRegions、relatedRegions。未知不代表負面證據。

明選 AI 分類時 sort 預設 recommended，也可用 latest 嚴格按時間與文件 ID 逆序。其他分類維持最新。推薦先選既有事件代表，再依台北日、核心／一般／未知、上下午及出版者分散排序，最後才切頁。未標出版者的 Yahoo 台灣頻道共用入口，韓聯社四頻道合併。同出版者內保持新到舊。recommendationReason 來自後端。游標不跨排序使用，插稿留待新快照，重分類影響排序時可能回 409。排序不是 watch 篩選條件。閱讀細類不重寫 canonical topic，也不改事件升級條件。

[訂閱及授權](../agent-runs/AI-sources.md) · [分類、地域與增量回復](../agent-runs/AI-reader.md)

推薦續頁按台北日定位，以當日排序依據摘要及末筆作為錨點。只在首次或 epoch 變更時核對完整匹配集合與總數。每頁僅展開需要的完整日期，跨日仍用全域事件代表。舊推薦游標需重新整理，最新模式沿用原游標。收藏傳 items[].id（事件或文件身分），documentId 用於文件詳情。

### 閱讀分類與新聞圖片

timeline 與 timelineDetail 共用 categoryEvidence，每項為 {field:"title",term,category}。term 取自 NFKC 標題。沿用 categories 交集與既有主題證據，新增 health、policy、local、justice、transport、education、culture、industry。地理沿用 directRegions、relatedRegions、publisherCountry。無時間篩選仍保留全量，AI 推薦與最新契約不變。

代表圖僅限同篇、啟用來源、有效政策與署名。失敗回報仍綁定 documentId、mediaId、urlHash。候選與撤回圖不交給前端。訂閱權限與官方來源見 [來源政策](../guides/sources-and-media.md)。

### Reader 事件關係與歷程

`timelineDetail.storyTimeline` 以可讀文件提供原文、角色、`storyId`、`rawFetchId`、`revision`、`ruleVersion`、`relation` 與可空的更新序號和版本。相關進展限一跳，可經 Stories 的 `related_stories` 回到原稿。關係不改寫 canonical 事件。拆分異號原件時不混用整個事件的更新。

對舊 NWS 單一證據 ID，若歷史狀態的警報區、發生時間及標題均與現況衝突，Reader 不用現稿重播該段。`eventChanges[].historySummary` 按同一故事、相同證據的連續區段列 `count`、`storyId`、起訖序號、版本、記錄時間及變化、等級、生命週期分布。外層欄位是首筆，序號可有間隔。用故事、事件及序號區間回查 `story_updates`。新增證據、更正與當前警報仍逐筆保留。完整同步沿用原 change feed。
