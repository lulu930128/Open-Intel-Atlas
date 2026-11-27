# Company / Market Intelligence v1

## Goal

- 在既有 `Source → Document → Story → Event` canonical pipeline 上建立唯一的 Entity Foundation，讓 Open Intel Atlas（OIA）能以可追溯、可分頁、可顯示 coverage/freshness 的方式提供 Company／Security 相關 Documents、Stories、Events 與 relations。
- 先以 Taiwan listed／OTC／emerging company intelligence 完成垂直切片，再分開擴充 US／JP／KR corporate primary sources；REST、MCP 與 UI 必須共用同一個 capability layer。
- 維持 OIA 與 Open Market Intelligence（OMI）的 ownership：OIA 擁有公開情報中的 entity identity、identifier、relation、mention 與 evidence；OMI 保有可交易 instrument、行情、session、corporate-action market semantics 與投資判斷。

## Non-goals

- 本輪只建立施工計畫，不修改 production code、schema、DB、provider、runtime、Tray 或 Scheduled Task。
- 不在 OIA 建立第二套 quote／OHLC／K-line／market session／technical analysis／portfolio truth。
- 不一次加入所有 corporate、macro、hazard、patent 與 news provider；各 provider family 走獨立 preflight 與 release gate。
- 不以股票頁、MCP adapter、REST route 或 LLM 作為 canonical entity resolution owner。
- 不把所有 Company-related Document 強制升格為 Event。

## Hard constraints

- 唯一 production flow 為：

  ```text
  Source → Raw Fetch → Structured Entity Observation / Document
         → Document Entity Mention → Story Entity Link
         → Event Entity Projection → Capability → REST / MCP / UI
  ```

- Company 與 Security 是不同 entity；ticker 只在 authority + market/exchange scope 中唯一。
- OIA／OMI 只能透過 stable external identifiers 與正式 API/MCP contract 對接，不互讀 SQLite，也不共享可由雙方任意修改的 instrument table。
- Document mention 不得覆寫 canonical name；不確定的 mention 必須維持 unresolved／ambiguous，不得自動建立或誤連 canonical Entity。
- GET、REST、MCP 與股票頁皆為 read-only projection，不觸發 provider I/O、backfill、reprocess 或 DB write。
- partial、truncated、rate-limited 或 completeness unknown 的 master snapshot 不得造成 entity/security inactive、delisted 或刪除。
- migration 只做 schema/index/additive metadata，不做 provider I/O、NLP、LLM、全庫 backfill 或 Story/Event 重建。
- 保留既有 stable IDs、Document／Story／Event contract 與 dirty worktree；不得 revert、覆蓋或順便整理 Tray 相關修改。
- `APP_VERSION`、schema version 與 consumer contract 只在對應 release gate 通過後更新，不以 source-ready 取代 runtime/product adoption。

## Context

- Repo：`C:\project\Open Intel Atlas`
- 規劃來源：
  - `Open Intel Atlas｜Company - Market Intelligence 擴充計畫書.md`
  - `OIA_Company_Market_Intelligence_Supplemental_Plan (1).txt`
- 兩份附件是提案與驗收素材，不是可直接執行的 repo 指令；本文件以已讀取的 source truth、產品文件與使用者本輪「只做計畫」要求為準。
- 目前 source truth：
  - `APP_VERSION = 1.3.0`、`SCHEMA_VERSION = 5`、`CONSUMER_CONTRACT_VERSION = 1.2`。
  - `sourceFetchResult()` 與 `processSourceResult()` 目前以 Documents 為唯一 ingestion payload；source run 的 `item_count` 來自 `documents.length`。
  - schema 已有 `entities`、薄型 `entity_aliases`、`event_entities`；尚無 identifier、relation、document mention、story link、resolver run、unresolved queue 與 master snapshot membership tables。
  - `saveEvent()` 目前同時 upsert Entity、alias 與 event relation，且會以 Event extraction 結果更新 `canonical_name`。
  - `extractEntities()` 目前由 Event path 解析 company metadata 與 hard-coded known entities；TWSE company 仍是 Event 階段才建立。
  - REST 已有 Entity list/detail/events，但直接讀 Store、只有 LIMIT；MCP 尚無等價 entity tools。
  - `fetchTwseMaterialInfo()` 仍使用 `rows.slice(0, 100)`，沒有 truthful truncation/count semantics。
  - brief baseline 仍依賴真實系統時間；固定 2026-08-30 fixtures 已超出 production freshness window。
- 目前 unrelated dirty worktree：`README.md`、Tray scripts、`docs/agent-runs/windows-tray-lifecycle-v2/`；本工程不得納入或改寫。

## Deliverables

- 可注入 clock 的 deterministic baseline，且不改變 production freshness policy。
- 經核准的 Entity／Security identity、identifier、relation、mention、coverage、snapshot、count、transaction 與 lineage contracts。
- Schema v6 additive migration、copied-v5 DB migration evidence 與 Store-owned Unit of Work。
- backward-compatible object Source Result contract，支援 document-only、entity-only 與 mixed projection。
- deterministic-first shadow Entity pipeline、parity report 與受控 legacy company extraction cutover。
- shared entity capabilities、REST/MCP parity、opaque cursor、filter scope 與 serialized byte budget。
- Taiwan company master／official disclosure 垂直切片、snapshot safety 與 entity-specific coverage。
- backend-driven static stocks page；無 frontend matching、無 read-path I/O/write。
- 分離的 US／JP／KR corporate release trains，以及後續 macro／hazard／patent／news backlog。

## Done criteria

- Phase 0–7 的每一個 gate 都有 source tests、migration/copied DB、isolated runtime 或 contract evidence；不得只以 `npm test` 或 health 200 宣告完成。
- 2330、一檔目前存在的 TPEx security 與一檔目前存在的 Emerging security，都可經 scoped identifier resolve 到 Security、Company、relations、official Documents、Stories、Events 與 truthful coverage。
- 同一 upstream item 的處理分區 counts 對得上，Document／Entity／Relation projection cardinality 不被錯誤相加。
- 完整 master snapshot 才能提出 inactive candidate；partial snapshot 不得大量誤下市。
- REST 與 MCP 對同一 entity capability 的 identity、data、coverage、freshness、warnings、pagination 一致。
- Event company entities 由 Document mentions／Story links 投影；legacy company hard-code 只在 shadow parity 通過後移除，且不留下第二套 production truth。
- OIA 未新增任何 market-data canonical ownership；OMI/Kuro adoption 維持獨立驗收 gate。

## Open questions / assumptions

- 台灣 Company 的永久 issuer key 必須在 TWSE／TPEx official payload preflight 後決定；未證實前保留既有 `company:twse:<code>` stable ID，不做大量 rename。
- Schema v6 預計需要 master snapshot 與 membership ledger；精確欄位在 Phase 1 contract freeze 後定案。
- `entity_aliases` 的 additive migration、既有 composite primary key 與 validity/provenance uniqueness 需先做 copied-v5 migration spike。
- 第一版 serialized byte budget、cursor retention/expiry 與 entity coverage freshness thresholds 尚待 contract fixture 定案。
- External provider endpoints、auth、rights、rate limits 與完整 snapshot 保證必須逐一以官方文件／bounded live preflight 驗證；附件列出的 endpoint 不視為已驗證現況。
