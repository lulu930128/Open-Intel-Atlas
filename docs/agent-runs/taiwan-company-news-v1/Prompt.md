# Taiwan Company News v1

## Goal

- 在既有 Company Intelligence canonical pipeline 上加入可長期擴充的 target-based company news ingestion foundation。
- 以 Yahoo Taiwan Stock RSS 的五個 bounded targets 驗證 target 排程、lineage、coverage、REST／MCP 與實際資料可用性。
- 補齊 Yahoo RSS 的 outward attribution／rights display contract，讓 Stocks 與 Finance consumer 不會遺失來源限制。
- 以 backend-owned `companyNewsLatest` projection 在 Finance 頁加入獨立的台股公司動態 lane，不改變 Event promotion 語意。
- 建立由完整 Company Master 驅動的 bounded dynamic target registry foundation；預設仍只啟用五個 canary targets。

## Non-goals

- 本輪不接 CNA、其他媒體、global aggregator、OMI 或 Kuro。
- 不抓取或保存第三方新聞全文，不推測 RSS 未提供的原始 publisher。
- 一般公司新聞不自動升級成 Event。
- 不處理 Tray／VBS 啟動問題，也不修改正式 runtime DB。
- 不在尚未完成權利與容量審查前啟用 1,984 檔全市場 Yahoo 輪詢。
- 不直接讀取 OMI portfolio／watchlist 或讓 OMI 成為 Atlas target truth owner。
- 不新增 Company News 專用 DB，也不讓 frontend 執行 company matching／join。

## Hard constraints

- Yahoo／CNA 等受限內容來源必須受 runtime usage context 控制，預設 fail closed。
- 一個 provider 是一個 Source；公司／ticker 是 Source Target，不建立一公司一 Source。
- target success、failure、empty、last match 與 backoff 必須逐 target 保存，不能用 provider source 健康度代替。
- Document 保存 canonical item；每次 provider／target 發現另存 Document Observation。
- GET、REST、MCP 與靜態頁皆為 read-only projection，不觸發 provider I/O 或 DB write。
- 保留既有 dirty worktree，不修改 Tray 與其他任務檔案。
- RSS discovery provider、原始 publisher 與 canonical Company 必須保持不同欄位；publisher unknown 不得由 Yahoo attribution 取代。
- 同一 canonical Document 在 Finance lane 只顯示一次，多家公司以 backend aggregation 呈現。
- 動態 target 只能由 complete、non-truncated Company Master snapshot reconcile；不以 partial snapshot 停用 target。
- Dynamic mode 必須 explicit opt-in、bounded，且 restart 後不可被靜態 target registration 誤停用。

## Context

- Repo：`C:\project\Open Intel Atlas`
- Input proposal：`OIA_Taiwan_Company_News_Source_Expansion_Plan_20260906.txt`
- Current foundation：schema v6、Company／Security、TWSE／TPEx／ESB master、official disclosures、Company REST／MCP／stocks page。

## Deliverables

- Schema v7：`source_targets`、`source_target_runs`、`document_observations`。
- Store-owned target scheduling／run ledger 與 Document observation persistence。
- `yahoo-tw-stock-news` target adapter、rights gate、五個 initial targets。
- target-aware `general_news` coverage 與 rolling document count。
- fixture、migration、failure isolation、API/MCP、bounded live 與 browser evidence。
- Yahoo attribution／rights projection 與 consumer display policy。
- `company_news_latest_v1` capability、`GET /api/v1/company-news` 與 Finance Company News lane。
- static／dynamic target ownership、complete-master candidate generation 與 bounded opt-in reconciliation。

## Done criteria

- 2330、2317、2454、3035、6488 可逐 target 抓取，單一失敗不拖垮其餘 target。
- target successful empty fetch 會成為 current，但 `last_match_at` 保持 null。
- 同一 canonical URL 可保留多個 discovery observations，不覆寫 primary Document ownership。
- Yahoo 文件皆為 held，且 Company mapping 只來自 scoped ticker hint。
- isolated DB/runtime 的 REST、MCP 與 browser 均能讀到一致 Company news evidence。
- Stocks／Finance 每則 Yahoo 文件可見「Yahoo股市」attribution、原文連結與使用限制，且不冒充 publisher。
- Finance Event stream 與 Company News lane 分離；相同 Document 不因多家公司而重複。
- Dynamic mode 未 opt-in 時只保留五個 canary；opt-in 時只啟用設定上限內的 canonical targets。
- active scheduler 下的 GET read-only 由 request-boundary test 證明，不依賴全域 row-count 靜止。

## Open questions / assumptions

- 第一版只使用 Yahoo RSS 回傳的 Yahoo URL，publisher 保持 unknown；未經另案權利審查不抓文章頁補資料。
- target batch 預設五筆、逐 target bounded fetch；dynamic registry 預設 canary mode，最大規模另受明確 runtime 設定控制。
- Finance lane 第一階段可只呈現五個 canary 的資料，但 coverage 必須標示 limited／best_effort。
