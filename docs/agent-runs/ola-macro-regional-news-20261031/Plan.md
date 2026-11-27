# OLA 三國總經、國家／分類與台股個股新聞修復計畫

> 專案：Open Intel Atlas（OLA；使用者口語稱 OLT）
> 根目錄：C:\project\Open Intel Atlas
> 建立日期：2026-10-31（Asia/Taipei）
> 狀態：**G1/G2/G4/G5 新聞子集正式 Source 採用 PASS；G4 25 active、首批 5/5 成功、2303 正式 17 則匹配新聞；阻塞修正 targeted 33/33 PASS，正式修正版 during-run HTTP latency PENDING。G5 代表性正式 REST PASS，完整正式 UI/MCP UNVERIFIED；G3 TW/JP Macro 與相應 UI 接線 Pending；D01 backfill PENDING。**
> 本文件是單一執行計畫；各階段在這份文件更新進度，不另外產生競爭性的計畫或第二套資料架構。

## 1. 目標與優先序

**主要產品目標**：把 OLA 建成能長期取得**美國、台灣、日本官方總經發布報告**（CPI、PPI、央行利率決策等）的可追溯資料服務，並提供**台灣上市／上櫃個股新聞與公告**。國家、領域與公司三種軸線不得互相污染。

優先序：
1. 先修會持續污染最新列表或阻斷採集的已知後端缺陷。
2. 收斂「發生／影響／來源」地理語意與主／次分類；避免美國事件只因日本來源轉載就被標成「日本當地新聞」。
3. 延伸**現有** Macro canonical layer，補上台灣、日本；保留完整美國能力。
4. 將台灣股票新聞從五檔 Canary 擴為**可量測的有界覆蓋**，並維持公司身分精準度。
5. 最後才調整網站國家／分類／股票／總經頁面，再以正式 Runtime 驗收。

非本次範圍：全面視覺重設、重做 OMI／KGI、建立新 Backend／獨立 Macro DB、投資交易策略、完整安全稽核、公網部署、強制全市場高頻抓取。

## 2. 2026-10-31 證據基線（Baseline，不等於修復完成）

### Runtime／資料
- 正式 URL：`http://127.0.0.1:8790`；`GET /api/v1/health`、`GET /api/v1/runtime` → HTTP 200。
- Runtime：OLA `1.4.0`，PID `5192`，`started_at=2026-10-27T17:18:30.232Z`，DB schema `11`。
- 查詢時資料約 51 Sources／24,020 Documents／17,048 Stories／8,004 Events。資料會隨 scheduler 變動。
- Git worktree **存在大量既有已修改與未追蹤檔**；不得 reset／clean／覆蓋其他任務 WIP；Runtime 版本號不證明與當前 Source 完全一致。
- 本次查詢只讀；**未修改 Source、正式 SQLite、排程、Runtime；未重啟、未 commit/push**。

### 已確認缺陷與限制
| ID | 分類／優先級 | 證據 | 判斷 |
| --- | --- | --- | --- |
| D01 | Confirmed Defect / P1 | `/api/v1/stories?presentation=global&limit=1`：友華 4120 `last_seen_at=2027-09-29T16:00:00Z`；底層文件 `published_at=2026-09-30T12:53:47Z`、`fetched_at=2026-10-01T15:33:32Z`、`observed_at=2027-09-29T16:00:00Z` | 未來「事實發生日」滲透 Story 的最新新聞排序 |
| D02 | Confirmed Runtime Failure / P1 | `tpex-material-info`：`UNIQUE constraint failed: unresolved_entity_mentions.id`；`src/entities/resolve.js` 與 `src/atlasStore.js` 存在同文件、同 normalized name／resolution run 重複 INSERT 的路徑 | 正式上櫃重大訊息採集已失敗；**確切失敗列未取得**，需定點復現後封閉根因 |
| D03 | Architecture/Product Defect / P1 | `japan_focus&country=US` 可取得美國地點、JPCERT 日本來源關聯的 CVE 事件；`japan_focus&domain=politics` 可取得主分類為 technology 的漏洞 | 「當地事件／官方來源關注」與「主分類／次分類」被混為同一個版面語意 |
| D04 | Capability Gap / P1 | `src/macro/capabilities.js` 拒絕 country=TW（400，僅支援 US）；`src/macro/indicators.js`、`src/macro/sourceIndicators.js` 皆以 US 為主 | 台灣、日本沒有正式 Macro 能力 |
| D05 | Coverage Gap / P1 | `/api/v1/company-news`：`enabled_targets=5`／`eligible_targets=1996`、`target_mode=canary`；`/api/v1/stocks/TWSE/2303/news` → `COMPANY_NO_REGISTERED_TARGET` | 目前只能穩定服務五檔新聞 Target，不能稱為全台個股新聞網 |
| D06 | Observation / P2 | 美國 Macro 7 組有資料，Employment 最新 coverage partial；FOMC Release complete 但來源健康 degraded | 需要發布窗口真實時效、修正版本與 freshness 驗收；不能只以 HTTP 200 宣稱完成 |
| D07 | Presentation Risk / P2 | `public/domain.js` 的 Finance 在 global/TW/EAST_ASIA 均額外載入台灣 Company News lane；`src/atlasStore.js` 以任一 `event_domains` 命中分類 | 未明確標記地理角色、範圍與主次分類，容易被理解為錯誤分類 |

D03 的「日本出現在東亞」本身**正確**；有問題的是把「日本來源提及美國事件」直接當作「日本當地事件」。跨國新聞／美股影響台股不應被粗暴刪除，而應放在**關聯新聞**或**個股相關**視角。

### 正式資料流與主要 Owner
`Source Registry / adapters → Collector / Scheduler → Document(含 metadata, entity hints, timestamp) → Classification / Promotion → Story / Event / RegionalRelevance / Entity → AtlasStore(SQLite) → atlasCapabilities → REST / MCP → Newsroom / Domain / Stocks / Macro`。

- Canonical Source/DB：`src/atlasSourceRegistry.js`、`src/atlasStore.js`、`src/atlasSchema.js`。
- 領域分類：`src/atlasClassification.js`；Event：`src/atlasEvents.js`；區域相關性：`src/atlasPromotion.js`；查詢：`src/atlasCapabilities.js`／`src/atlasStore.js`。
- Entity：`src/entities/resolve.js`；台股資訊：`src/sources/finance/taiwanCompanies.js`、`taiwanCompanyNews.js`。
- Macro：`src/macro/*`（現有指標、發布、觀測、scheduler/store/capabilities）；HTTP：`src/atlasApi.js`。
- UI：`public/newsroom.js`、`domain.js`、`stocks.js`、`macro.html` 與共用 query model。
- **不新增第二套 region classifier、Company owner、Macro Store、新聞後端或獨立 scheduler。**

## 3. 執行里程碑

### G0 — 凍結當前證據／影響範圍（唯讀）

任務：記錄 Git Status／本輪 Source SHA、Runtime PID/指紋、schema、健康狀態、Source Target 及有代表性的地區/領域 API 結果；區分 Source、installed/runtime、正式 DB。沿用已有文件與測試，不重掃所有 repo。

驗收：具備可重現的 D01–D07 fixture/API baseline、dirty WIP 清單；確認 G1–G5 的修改權限與檔案 Owner。沒有 Code/DB 變動。

本輪 G0：**PASS（僅 G1 所需範圍）**。凍結後即進入 G1；D03–D07 沿用第 2 節，不另做全庫盤點。證據位於 `.tmp/ola-g1-20261031-source-review/`：
- `baseline.json`：`main`／HEAD `ab0beb7daa0ba2ebd8d99c5e9fb50dd2b92379d1`；Git index SHA-256 `64cdb3028eb1a355a3933eebe25c5086ca7f9239b430ee4ee0e98c69d65c934c`；展開後 440 筆既有 dirty entries（439 個檔案、1 個目錄項），含本計畫。最終 HEAD/index 未變，除本計畫外的既有 WIP hash 全數保留。
- `runtime-0.json`／`runtime-1.json`：8790／PID `5192`／started `2026-10-27T17:18:30.232Z`／1.4.0／schema 11／HTTP 200；loaded fingerprint `eb52a849e4500b8472c823a37e0587b80baf3f3515aed2a2554b9991fef1a361`（69 files）。Source 初始 fingerprint 相同；修改後另有新 fingerprint，不視為 Runtime 已採用。
- `formal-db-readonly-baseline.json`：正式 `data/db/atlas.sqlite` 只讀；24,023 Documents／17,049 Stories／8,004 Events；原始 D01 Document/Story 與最近三次 D02 failed runs 已保存。schema 由 `schema_migrations` 驗證為 11（不使用 SQLite `user_version=0` 充當 schema 版本）。
- `d02-original-input.json`：實際失敗 run `run:1884dcc4-2199-4024-81d7-b854b575bae4`，末筆為和暢科技 6825、Document `doc:tpex-material-info:db56ec5b8a35cda8092424d6`；對應 resolution `resolution:f54c2152-1b48-472e-b3eb-39fc2ab4e37d` 未完成。完整 raw `raw:2aa989c93ff5c31cfdb431ae` 保留；該筆來源列另存 regression fixture。

### G1 — 停止兩項持續性的資料錯誤（先處理）

**G1-A：時間語意與排序（D01）**
- 查明 `materialDocument()` 使用 `factDate || observedAt` 作 `observedAt`，以及 `refreshStoryStats()` 用 `MAX(COALESCE(d.observed_at,...))` 計算 `last_seen_at` 的路徑。
- 明確分離**公告發布時間、來源觀測／內容更新時間、事件事實發生時間、系統抓取時間**。事件可合法在未來；不得用它充當「最新新聞更新」。
- Story 列表、cursor、brief recency 使用所選的正式排序欄位；重新抓同內容不可無故把舊新聞刷新成第一名。先確認既有欄位語意與相依 consumer，再決定修欄位或 additive migration；不為了畫面好看覆寫原始證據。
- 對已污染 Story 進行可預覽、限量且冪等的修復；優先針對有問題的日期，不全量重建所有事件。

**G1-B：TPEx Entity INSERT 衝突（D02）**
- 用上櫃公告中同時存在 `raw_metadata.entity_hints` 與 `raw.company_name/company_code` 的情境重現；檢查多個相同 unresolved hint 是否生成相同穩定 ID。
- 在 Resolver/Store 同一正式 Owner 去重並維持 deterministic evidence；不要把唯一鍵例外直接吞掉或無條件 `INSERT OR IGNORE` 來掩蓋異常。
- 定點測試相同公告重抓、重複名稱、同名不同 ticker、resolved/unresolved transition；確認不再中斷同一批 Source Run。
- 正式採用後觀測 `tpex-material-info` 下一次正常資料採集及 source health；不把成功讀 API 當成成功寫入。

**G1 Gate**：D01 範例不再占據最新列表；其原始 `observed_at`／`published_at` 保留；D02 定點測試通過且正式採集成功，無重複寫入或遺失其他公告。D02 若無 live 列可重現，標記 Runtime 根因仍待驗證。

**本輪 G1 結果：Source + isolated PASS；完整 G1 Gate PENDING（正式採集尚未換版驗證）。**

| 缺陷／路徑 | 最小修改 | 已執行證據 |
| --- | --- | --- |
| D01：TPEx／TWSE 未來 fact date | 兩個正式 adapter 的 `published_at`／`observed_at` 使用公告時間；不再以 fact date 補公告日期，`raw_metadata.fact_date` 保留。既有 schema 不變 | TPEx 4120 與 TWSE future-fact fixture 經 `processSourceResult → Story/Event`；`last_seen_at`／`last_updated_at` 為 `2026-09-30T12:53:47Z`，`occurred_at` 仍為 `2027-09-29T16:00:00Z` |
| D01：排序／cursor／brief | 共用 `documents/time.js`：公司公告採 `published_at → statement_date → first_seen_at → fetched_at`；其他來源維持 `observed_at → published_at → fetched_at`，保留 CVE／災害合法更新。Store aggregation、clustering 與 Event 使用同一規則；`updated_at` 仍是衍生作業時間 | Story/Event 最新順序及兩頁 cursor PASS；舊公告不通過近期 brief；REST/MCP brief 完整輸出一致；同內容跨日重抓不刷新排序；既有 Company News／regional cursor regression PASS |
| D01：已污染歷史列 | `scripts/repair-disclosure-times.mjs` 預設 dry-run，要求明確 Document IDs、限制 Stories/Documents；apply 交易內比對 input digest，只改 Story/Event 衍生時間，保留 fact/原始 Document/lineage。無當前 eligible Event derivation 時明列 skipped，保留 held evidence，不改 promotion | memory fixture 修正 2 Stories + 1 Event，第二次 0；真實有界 copy 的 4120 Story：`2027-09-29T16:00:00Z → 2026-09-30T12:53:47Z`，CLI apply `1 → 0`；該真實 Story 沒有 Event，Event 修復由 isolated fixture 證明 |
| D02：同文件 issuer hint 重複 | Resolver 對正規化 hints 去重，unresolved 按 Store identity（document + normalized text + resolution run）合併候選與計數；run/replace/finish 同交易。完整 identifier 無匹配時不以另一 ticker 的同名公司補配；resolution version `1.0.1` | 原始 6825 Document + copied master state + 凍結舊 resolver 重現 SQLite `1555 / UNIQUE constraint failed: unresolved_entity_mentions.id`；新 collector 離線重播兩次均 `success`，`failed_count=0`／`inserted_count=0`，Documents 維持 2、unresolved 維持 1；重複名稱、不同 ticker、ambiguous、resolved/unresolved transition、持久化失敗 rollback PASS |

驗證與收據：
- `npm run check` → **PASS，146 files**；最終 9 個受影響 JS/MJS 檔各自 `node --check` → **PASS**。
- `node --test --test-isolation=none test/g1-data-integrity.test.js test/taiwan-company-sources-v1.test.js test/entity-pipeline-v1.test.js test/taiwan-company-news-v1.test.js test/regional-brief-selector-v1.test.js test/regional-page-query-v1.test.js test/backend-v1.test.js test/company-pagination-v1.test.js test/company-capabilities-v1.test.js test/domain-classification-convergence-v1.test.js` → **51 tests，51 PASS，0 FAIL／SKIP**，其中本輪新 regression 9 題；精確輸出 `regression-final.txt`。
- 約 9.4 GB 正式 DB 未全量複製；read-only snapshot 僅擷取 2 個 Document 及其必要關聯、2 個 raw fetch、2 個 source run，形成 `bounded-copy.sqlite`。`bounded-copy-receipt.json`／`copy-dry-run.json`／`copy-apply-1.json`／`copy-apply-2.json`／`copy-repair-preservation.json`：修復前後兩筆原始 Document digest 均為 `8e1108b84cadcb7efe1a7915948f77ceffb64eaecb3bdb7787b359b14a2320a6`，所有 copied table row counts 保留；FK `[]`、integrity `ok`。D02 replay 後另有 `d02-copied-replay.json`。
- 可重跑的 CLI：`node scripts/repair-disclosure-times.mjs --db <COPY_DB> --document doc:tpex-material-info:363ab495f6bc61050649bbab --max-stories 1 --max-documents 2 --report <NEW_REPORT>`；apply 加 `--apply`，重跑使用新 report。正式 DB apply 仍須後續正式 Gate，本輪只對 copy 執行。
- `final-verification.json`：Source fingerprint `491f441b667b696a4c3428dd1f79cdb4e1f48a0c394e2962fb3e85e8bc5ecbaa`（70 files）；8790 仍為舊 PID/started/fingerprint，HTTP healthy，但正式 D01 仍是 2027 排序且原始 Document 未變。兩個 copied 原始 raw artifacts 與正式只讀回讀逐列一致。
- 本輪受影響檔案：`src/atlasAdaptersFinance.js`、`src/sources/finance/taiwanCompanies.js`、`src/documents/time.js`、`src/atlasStories.js`、`src/atlasEvents.js`、`src/atlasStore.js`、`src/entities/resolve.js`；`scripts/repair-disclosure-times.mjs`；`test/g1-data-integrity.test.js`、`test/fixtures/tpex-material-g1.json`；本計畫。受影響 Diff 保存為同證據目錄的 `g1-review.diff`。

交 Reviewer 獨立驗收 Source／isolated evidence。**正式 DB backfill：PENDING；Tray/Runtime 換版：PENDING；live provider 完整迴圈：UNVERIFIED；G2 以後：本 Job 未執行。未 commit/push／重啟／部署。**

### G2 — 國家／領域雙軸分類與真實地區契約（D03、D07）

**語意拆分，先借用現有證據再考慮 Schema 擴充：**
1. `event_location`／`subject_country`（事件、發行主體的明確所在地）；
2. `affected_countries`（有內容證據的受影響國家，**不可**由來源網域推論）；
3. `source_countries`（來源／發布機關所在地）；
4. `regional_relevance` 保留 score、method、version、reason／evidence；可區分 `direct`／`impact`／`source_related`。
5. `primary_domain` 是版面預設分類；`secondary_domains` 僅在「包含相關分類」視角顯示。保持多標籤資訊，不將 secondary 誤當 primary。

**查詢／選稿規格：**
- 保留 `global / east_asia / taiwan_focus / japan_focus` 舊 presentation 值與既有 URL 相容；新增明確、可傳遞至 API/cursor 的 `region_match=direct|related`（最終參數名以契約測試定案）。
- 「當地新聞」預設由所在地或已驗證的直接影響命中；日本 JPCERT 轉載的美國 CVE 若僅 `official_source_scope=JP`，不可當作日本本地新聞，仍可在「日本相關／跨國」中取得。
- `EAST_ASIA` 是聚合區域，允許日本與台灣；目前主要資料覆蓋僅 TW/JP，UI 要明示**不等於全東亞國家都已覆蓋**。
- 按國家及主分類過濾應在 SQL `LIMIT` 前進行，cursor 要包含 presentation、region_match、domain、domain_match，禁止跨 filter 重用；Brief／Events／Stories／REST／MCP 同一套含意與排序。
- 如果 `event_locations` 的 `precision=issuer`，不要未經判別就宣稱是事件「發生地」；只做可由現有證據支持的轉換。無證據維持 unknown。
- Region reason/evidence 已存在時先利用既有 canonical 表；只有無法表達必要語意時才做 additive schema migration。不要在前端做第二套 NLP／國家判定。

**G2 Gate**：fixture 包含（US 地點＋JP 官方 source）、（TW 本地）、（JP 本地）、（跨國直接影響）、（只有來源國無地點）、（主分類 technology＋次分類 politics）。四種 presentation × 至少四種 domain 的 REST/MCP IDs／cursor／coverage 一致；global 規則不回歸；source-only CVE 不會在 direct 日本當地流出現，related 則仍可查。

**2026-10-31 G2 結果：Source／isolated／copied-data PASS；獨立 Reviewer PASS；正式 Runtime UNVERIFIED。**

- 保留 canonical Event／RegionalRelevance／Document／Story Owner，沒有 schema migration。`region_match` 預設 `related`，`domain_match` 預設 `any`；新增 `direct`／`primary` 皆在 Store SQL LIMIT 前交集。`country` 仍比對 `event_locations`，EAST_ASIA 只使用既有 TW／JP 範圍。
- `direct` 接受 canonical 所在地與有 supporting Document/source lineage 的明確 direct-impact evidence；`issuer` 標為 `subject_location`。`geography` 分開事件／主體所在地、受影響國家、來源國與官方來源國；沒有 structured impact evidence 保持 `unknown`。影響證據由既有 Promotion Owner 驗證，SQL deterministic function 與 outward projection 共用規則，未新增分類 Owner。
- Events／Stories／Brief／REST／MCP 共用 query scope；MCP 補齊既有 `atlas.latest` filters 並新增薄 `atlas.stories`。Stories 嚴格查詢要求同一 published Event 命中全部 Event 條件，matching evidence 採頁內共用輕量投影。Coverage 明示 source-registry health 與 filter coverage `unknown`，不以來源健康冒稱當地事件覆蓋完整。
- 新 cursor 綁定 collection／presentation／兩種 match／domain／country／其餘 filters，時間先正規化 UTC。**舊 cursor 因缺少新 scope 版本而回 `invalid_cursor`，caller 須重取第一頁**；未指定新參數的 ID/order 維持既有語意。Brief 保留自身 quality gate、rank、shortfall，不以無關新聞補滿。
- `.tmp/ola-g2-20261031-source-review/regression-final.txt`：13 檔 scoped regression **65/65 PASS，0 FAIL／SKIP**，含 8 個 G2 tests；64 組（4 presentations × 4 domains × 2 region matches × 2 domain matches）isolated REST/MCP parity、205 個較新 nonmatching candidates、跨 Event Story、issuer、source-only、malformed impact、UTC offset/cursor 負向案例。`npm run check` **147 files PASS**；scoped `git diff --check` PASS。
- `copied-data-report.json`／`final-validation.json`：正式 DB 僅 read-only + query_only snapshot，擷取 **5 Events／5 Stories／16 Documents／14 raw fetches** 及必要 lineage。40 組 legacy IDs/order 對 frozen G1 Store 一致；兩個指定 US CVE 在 related 日本／東亞保留、direct 排除，technology 主分類不進 politics primary；另 3 個真實本地樣本 direct PASS。各 copied rows digest 前後均 `ab520c2a0a2b5150af46034cb585ac2d10a8a604a1348097f86a6a0decaecae3`，FK `[]`／integrity `ok`。正式資料未 reprocess；真實樣本沒有涵蓋全部四領域，完整矩陣由 isolated fixtures 證明。
- `reviewer.json`：`gpt-6-astra / xhigh` 獨立設計／Reviewer **PASS，無未解 findings**；自行執行 **24/24 tests PASS** 與既有 copy 的 40 組 order／2 個 negative／3 個 positive 對照。修復並複驗 malformed impact、跨 transport 時間、Story detail hydration 與非官方來源國投影四項發現。
- `baseline.json`／`final.json`／`handoff.json`／`g2-review.diff`：本輪開始 478 個既有 dirty 檔案項目；HEAD `ab0beb7daa0ba2ebd8d99c5e9fb50dd2b92379d1` 與 index SHA `64cdb3028eb1a355a3933eebe25c5086ca7f9239b430ee4ee0e98c69d65c934c` 保留；除本輪 Store／Plan 局部修改外，既有 WIP 原始 bytes hash 保留。G1 變更不 reset／clean。
- Source fingerprint `8914451680c0b9c4344222e5db98b1590b7024200d81876d2086cc43f73504f4`（70 files）；正式 8790 維持 PID `5192`／started `2026-10-27T17:18:30.232Z`／loaded `eb52a849e4500b8472c823a37e0587b80baf3f3515aed2a2554b9991fef1a361`，**尚未載入 G1/G2**。未寫正式 DB、未重啟／部署／commit／push；未修改 G3／G4／G5／OMI。

### G3 — 三國官方 Macro（最重要的新增功能；D04、D06）

**G3-A：擴充現有 Macro canonical foundation**
- 以現有 `macro/indicators.js`、`sourceIndicators.js`、`capabilities.js`、`store.js`、`scheduler.js`、`schema.js` 為唯一 Owner。
- 移除 US-only 查詢限制與不合理硬編 `country_code: US`，將 `country_code + release_group + reference_period + release_stage/occurrence` 納入指標、發布身份與 cursor scope；**保留既有 US_* ID 與 REST/MCP 行為**，避免破壞歷史資料。
- 每筆含 official provider/source、原始發布網址、預定/實際發布時間（附官方時區）、reference period、unit、季調／未季調、raw artifact/lineage、第一次抓取時間、修訂 vintage、quality/coverage/unknown。
- 分別儲存 calendar（排程）、release（官方公告）、observation（數值）與 provider acquisition health；不以新聞標題冒充正式數字，不以重抓時間冒充發布時間。

**G3-B：按國家逐組接官方來源（先做最小可用集）**
| 國家 | CPI | PPI／等價官方指標 | 央行決議 |
| --- | --- | --- | --- |
| 美國 | BLS CPI，沿用 | BLS PPI，沿用 | Fed FOMC，沿用 |
| 台灣 | 主計總處 CPI | 主計總處 PPI | 中央銀行理監事會利率決策／新聞稿 |
| 日本 | 總務省統計局 CPI | 日本銀行 CGPI（PPI 類比，**不冒稱與美國 PPI 完全同口徑**） | 日本銀行金融政策決定會合聲明／政策利率 |

- 先確認各官方 endpoint、格式 HTML/CSV/XLS/PDF、發布日曆、是否固定時間、修正機制、抓取限制，再寫 adapter/fixture；無穩定結構的來源明確標注 partial/unknown，不生成假資料。
- 優先交付每國「CPI + PPI(或 CGPI) + 央行決策」三條可用路徑；美國既有 PCE、Employment、GDP、Claims 需保持原有功能，補處理 Employment partial 與 FOMC provider degraded。
- CPI/PPI 依月度排程；FOMC/BoJ/CBC 決議依**實際會議日曆**，GDP 季度、Claims 每週。不能假定每個項目都是每月發布。
- 現有 `macro/scheduler.js` 的 release-window polling/lease/backoff 繼續使用；首次資料到達與正式發布時間差須可計算並記錄；沒有觀測證據時 latency=unknown。

**G3-C：讀取契約與驗收**
- `/api/v1/macro/calendar|releases|indicators|observations` 支援 `country=US|TW|JP` 且 country/group/indicator/cursor 不跨 scope；現有 US 查詢不指定 country 仍保持相容，預設行為需明確文件化。
- 每國官方報告至少採一筆真實歷史發布＋相鄰期別或一次修訂案例；核對 release 時間、單位與數值與官方原文一致。來源不可用時傳回 partial/stale/missing。
- REST/MCP 輸出資料與來源、coverage、歷史 vintage 一致；校驗不觸發寫入。若某來源的準點發布時機未到，將「正式發布窗口時效」標為待觀測，而非假 PASS。

### G4 — 台灣上市／上櫃公司新聞覆蓋（D05）

- 沿用 `src/sources/finance/taiwanCompanyNews.js`、`src/entities/companyNewsRelevance.js`、既有 `source_targets/source_target_runs` 與 Company/Security official master；不建立第二個新聞庫。
- 將現在五檔 canary 改為**分批擴張、固定上限、輪替可觀測**的既有 `master_bounded` 路徑：先試 25～50 檔，再測 100 檔，依失敗率/更新延遲逐步擴至更多；不是要求同時高頻抓完 1,996 檔。
- 目標註冊、啟用、當前有資料、最近成功、最近相關新聞時間、無資料與抓取失敗要分開；資料缺失不能顯示成「這家沒有新聞」。
- 僅以標題／摘要中**真實公司別名或具語法的 ticker**形成 `content_identity_match`；絕不只靠 RSS 查詢參數、來源國或裸數字強制綁公司；同篇可同時關聯多檔，但每個都需可追溯的命中證據。
- 台股「一般新聞」（Yahoo RSS discovery）與「官方重大訊息」（TWSE／TPEx disclosures）分流；台積電 ADR／美國半導體新聞可合理屬台積電個股關聯，但不得錯誤被標成「台灣本地事件」。
- 評估每個 provider 可提供的覆蓋、節流與歷史恢復能力；若只有 best_effort，就保持 best_effort，不保證全市場當日每篇新聞都抓得到。

**G4 Gate**：2330/2317/2454/3035/6488 原有新聞不退化，非 canary（如 2303）可經啟用取得有根據的文章或誠實 missing；ticker/name 別名錯配的負向 fixture 通過。可量測每輪 enabled/current/failed targets、真實公司關聯比例、請求數與更新延遲。

**2026-10-31 G4 採用前歷史收據：Source／isolated PASS，獨立 Reviewer PASS；當時 formal G4 Runtime UNVERIFIED。正式採用見文末最新收據。**
- 唯一 worker focused 24/24 PASS（`test/company-coverage-v1.test.js`、`test/taiwan-company-news-v1.test.js`、`test/company-capabilities-v1.test.js`）；25／50／100 targets 離線 fixture：每批最多 5 requests、峰值並行 1、Canary 保留、2303 priority、跨日輪替、429 隔離及 snapshot／exact-stock 語意一致。coverage 固定 7 SQL，100 fixture 約 3ms；沒有逐 target dated article 查詢。
- 隔離 DB 真 Yahoo RSS 試批：maxActive=25、dynamic cadence=24h、Canary=30min；25 requests（sequential、retries=0、單次有界試批），registered／eligible 各 1994、enabled／recent_success 各 25、dated content-current 6、no_data 0、failed 0；2303 真實匹配文章 17。僅 metadata／原始標題／URL，沒有全文 scraping。`live-trial.json` 保存逐批、五檔與2303、rights／identity receipts。
- 1994 是當前 latest complete official master snapshot 候選；舊正式 API eligible=1996 使用較廣 active-identity scope，尚未證明同一母體，不宣稱相等或全市場覆蓋。正式 DB 僅唯讀取得 master 欄位，未複製全庫、未 backfill／修 D01。
- Reviewer 獨立 **25/25 PASS**，無未解 finding；canary exact-stock／snapshot attempts=1、requests=1；1994-target 真資料 read cost **17.26ms／7 SQL**。長期歷史容量 **UNVERIFIED**。收據：`.tmp/ola-g4-g5-20261031/reviewer/g4-review.json`、`g4-tests-final.txt`、`g4-scope-probe.json`、`g4-read-cost.json`。G4 Source diff 未正式 deploy／restart。
- Reviewer 最終 hook 補核 **PASS**：真 memory `runtime.collector.runSource` 跨 UTC 日經 beforeCollect 自動 reconcile／輪替、保留五 Canary＋2303、每 run≤5 requests；deferred inventory 同日可重試，完整 master 同日僅 reconcile 一次。最終 29 files 全覆蓋、`unreviewed_files=[]`，`.env.example` 兩行 delta／重建 raw hash 驗證 PASS；收據 `reviewer/g4-runtime-hook-review.json`／`.diff`，無新 finding。

### G5 — 前端交互調整（在 Backend 契約成立後）

- `index.html / newsroom.js`：地區 × 領域彼此獨立；當地／關聯新聞區分；多標籤事件標明主要分類；切換後保留 query state、返回與 pagination。
- `domain.html / domain.js`：Finance 的台灣公司新聞 lane 只在明示「台灣市場新聞」時顯示，不把它誤稱為東亞或全球所在地新聞；日本未支援公司新聞則維持明確訊息。
- `macro.html`：以美國／台灣／日本選國家，再選 CPI、PPI/CGPI、央行會議；顯示下一次預期發布、本次數值、前期／修訂、原始官方連結及 freshness；未發布／缺數據的狀態不可顯示假值。
- `stocks.html / stocks.js / companyLane.js`：新聞／公告分頁、公司身分、source coverage 及無 Target 的缺口；查詢和發生地篩選不互相污染。
- UI 僅展示 Backend canonical projection；不在前端重新分類、重新抓取官方來源或自行推算 freshness。

**G5 Gate**：桌機及 390px 以四種 presentation、四個領域、三國 Macro、數個股票切換測試；URL reload/back/cursor 的 scope 一致；無 console error、誤標來源、其他公司資料覆蓋或視圖殘留。

**2026-10-31 G5 採用前歷史收據：後端已就緒新聞子集 Source／isolated／Browser／Reviewer PASS；完整三國 Macro Gate Pending，當時 formal G5 Runtime UNVERIFIED。正式採用見文末最新收據。**
- 首頁 brief／Events／Stories／四領域入口與 domain 共用 country、region_match、domain_match scope；前端預設 direct／primary，舊 API 預設 related／any 不變。國家文案為「事件／主體國家」；issuer 是 subject location，事件／主體／影響／來源角色直接展示 canonical geography，不在前端分類。
- 首頁 URL reload／back／forward 以完整 scope 恢復，request generation 丟棄舊 country／match 回應；domain 以完整 URL 導航切換並重置 cursor，同 scope 可 retry／去重／分頁。事件詳情亦防止舊回應覆蓋新選擇。來源 health 統計明示全域／領域範圍，不冒稱地區 coverage。
- Finance 明示「台灣市場・公司新聞／官方公司公告」、TWSE／TPEX 市場身分與跨國非所在地語意；日本公司新聞／公告 unsupported 保留。stocks exact exchange+symbol 不帶 region scope；獨立新聞／官方公告分頁、URL tab/back、scope 驗證與 remount 防競態；Yahoo 標題含「公告」仍是一般新聞，不冒充官方 disclosures。合法 count=0 保留；舊 envelope 缺欄／null 顯示「未提供」。
- Macro US 原資料路徑與 39 指標保留；TW／JP 選項只顯示 Pending、無數值、0 API calls，等待 **G3 API ready** 後才接線；產品頁不暴露內部 G3／API 用語。不宣稱三國 Macro 完成。
- Worker 最終 `npm run check`：**147 files PASS**；14 個 focused test files：**87/87 PASS，0 FAIL／SKIP**，含 G4、company coverage／pagination／Resolver、G5 真 controller delayed response、G2、既有 US Macro。輸出 `.tmp/ola-g4-g5-20261031/check.txt`、`focused-tests.txt`。過時 Macro navbar assertion 改驗目前既有有效 Macro link，未為舊版導覽斷言改回產品設計。
- Worker isolated REST：**225 requests PASS**（四 presentation × 四 domain × 兩種 region_match × 兩種 domain_match、三國 country、API 舊預設、cursor scope 400、四檔 exact stock／snapshot／disclosures、US Macro 200／TWJP 400），`api-smoke.json`。當時區域資料為 38 個明示 synthetic fixtures；其後僅在隔離 DB 增加 20 個 JP politics fixtures，供實際 18→23 分頁；總數 58，`fixture-extension.json`。真 Yahoo trial 與 synthetic Events 不混為 provider-live acceptance。
- **獨立 Reviewer G5 PASS，無未解 finding**：7 files **42/42 PASS**；真 frontend query builders 的 **29 次 bounded REST PASS**；domain 23 unique／2303 17 unique，5 個 scope 跨 cursor 400／stock 跨 cursor 400，JP direct/primary 排 CVE、related/any 保留、legacy defaults、US39／TWJP400；preview DB raw hash 前後相同。`reviewer/g5-review.json`、`g5-tests.txt`、`g5-api.json`、`g5-review.diff`（14 public + 4 tests，18 files）。
- **主代理 Edge desktop／390px PASS**：`root-browser-review.json` 與 6 張 `root-browser-*.jpg`；home related/any／back／country 跨 nav/reload、Finance 市場語意、2303 新聞 10→17／公告分頁／back／換2330隔離、TW Macro Pending、domain 18→23 分頁，無 CVE 誤入、重複、console warn/error 或水平溢出（390 viewport，document width=375）。Worker 另以真 Edge 複驗 desktop／390 pagination 1 lead+22 rows、JP Macro Pending，`worker-browser-review.json`；viewport 已還原、驗證 tab 已關閉。
- 隔離站 `http://127.0.0.1:60820`／PID14424：scheduler disabled、provider I/O forbidden、query_only；所有獨立驗證結束後只對該 exec session 送 Ctrl+C 正常結束，已確認無 60820 listener／PID14424。未動正式 8790／PID80620；未正式 deploy／restart／backfill／commit／push。
- 本輪 baseline raw hashes：`baseline.json`，最終 raw hashes／本輪 delta／其餘 WIP 保留：`final.json`、`final-verification.json`；獨立於 inherited Git diff 的完整審查 patch：`review.diff`。唯一 Plan 沿用 G1/G2 歷史證據；不改 D01／D02 歷史結果。
- 最終局部 delta **29 files**（7 backend、14 public、6 tests、`.env.example`、唯一 Plan）；**517 個範圍外既有 WIP raw hashes 全數保留，HEAD／index 未變**。排除本輪 evidence artifacts 後，既有 dirty files 529→546（17 個原先 clean 的必要 owner 進入 dirty）。`.env.example` 在 baseline 為 tracked-clean：移除本輪兩行設定後與未變 HEAD 的 normalized bytes 一致，重建的原始 raw hash 另列 `final-verification.json`，不冒稱它是當時逐檔擷取的 dirty hash。

### G6 — 資料修復／正式採用／封版驗收

每階段可各自通過 Source/測試與正式發布 Gate；**G2、G3、G4 可以分次上線，不必等待全部功能完工**。涉及歷史資料修復時使用下列流程：

1. **檢查正式 DB 寫入者、Runtime/Source 版本與磁碟空間**；只在需要正式 schema/資料寫入的階段製作**一次一致性 rollback point**，不得無界重複備份或為單純 Code restart 複製全部 DB。
2. Migration/backfill 先跑有限筆 dry-run 與既有資料副本；檢查改動列數、原始 Document 不變、FK/integrity、重跑 0 變更、relevance/排序前後差異。只對需要修復的既有列做 bounded apply。
3. 切版按專案既有單一 Tray/Launcher Owner，確認 `Source digest → installed release → PID/started_at → schema → REST/MCP`；**restart 不等於採用最新 source**。
4. 正式 `8790` 依 Stage 代表性 API 做回讀：health/runtime、四地區 Events/Stories/Brief、Macro 三國 calendar/observations、2330/2303/6488 News/Disclosures、Source health。若 source 改版但 runtime 未採用，Gate = Unverified。
5. 保留必要的前後證據與一個可復原檔案；無必要不做多輪大型歷史 DB 複製。需要回滾時，先處理寫入者與 DB 相容版本，**不直接覆寫運作中 SQLite/WAL**。

**G6 Gate**：D01/D02 正式不再重現；G2 跨區假陽性定點案例修正；G3 三國至少一組真實官方資料可查且口徑/時間與原文相符；G4 覆蓋數與 Company news precision 能測量；UI 與 REST/MCP 同步。發布窗口時效只能在真實窗口後逐筆驗收，不作提前通過。

## 4. 最小必要測試與停止條件

| 層級 | 核心驗證 | 何時執行 |
| --- | --- | --- |
| Source | `npm run check`、新增/受影響 `node --test --test-isolation=none` regression | 每階段修改後 |
| Store/DB | idempotency、FK、row counts、affected-ID diff、有限資料副本 apply-twice | 有持久化/重分類變動時 |
| Provider | 官方單筆/有界 live sample、成功/空結果/304/錯格式/超時 | 新增/修正來源時 |
| REST/MCP | ID/排序/coverage/cursor 與 read-only parity | 變更 Query/Capability 時 |
| Runtime/UI | 8790 PID+source fingerprint+health，desktop/390px 實際操作 | 對應階段採用正式版後 |

**停止並先修正當前階段**：歷史資料遭非預期刪改、本文明定的 canonical Owner 被繞過、分類假陽性回歸、複本 migration 不冪等、Provider 數據與官方不符、正式 Runtime identity 不匹配、或既有其他任務 WIP 被覆蓋。避免為非本次範圍缺陷重新跑全庫測試／擴大架構。

## 5. Codex 工作包與交付狀態

| 工作包 | 依賴 | 模型建議 | 當前狀態 |
| --- | --- | --- | --- |
| G0 + G1：正式缺陷定點修復 | 無 | `gpt-6.1-sol / xhigh`；若定位產生多根因才評估 Astra | G0（G1 範圍）PASS；G1 Source + isolated PASS，待 Reviewer；正式 Gate PENDING |
| G2：地理／分類語意與必要契約設計 | G0；不依賴 G1 完成，但需避免 shared Store 衝突 | `gpt-6-astra / xhigh` 設計；明確後 Sol 實作 | Source／isolated／copied-data／Reviewer PASS；正式 Source 採用 PASS；有限 Events REST/MCP PASS |
| G3：Macro 多國 foundation + TW/JP providers | G0，可與 G2 的設計並行，正式 Store 修改要錯開 | `gpt-6.1-sol / xhigh`；複雜 Schema/時間問題再升階評估 | Pending |
| G4：台股 Target 有界擴充 | G1-B 與 G0 | `gpt-6.1-sol / xhigh` | 正式 Source 採用／25 active／首批 5 requests／2303 17 matches PASS；同步阻塞修正版 33/33 PASS，正式 during-run latency PENDING |
| G5：前端調整 | G2/G3/G4 對應 API contract | `gpt-6.1-sol / medium` 或 xhigh（依邊界難度） | 新聞子集正式 Source 採用／代表性 REST PASS；既有隔離 Browser／Reviewer PASS；完整正式 UI/MCP UNVERIFIED，G3 相應三國 Macro 接線 Pending |
| G6：正式換版與驗收 | 各階段完成 Source + isolated gates | 現有工具按正式 Owner；Reviewer 獨立驗收 | partial：G1/G2/G4/G5 新聞 Source 採用 PASS；D01 PENDING；D02 live／完整 Product gate UNVERIFIED |

預設 **Standard，非 Fast**。一個工作包一個明確 Scope，保留既有 WIP；Codex 負責實作、Reviewer 依 Diff／測試／API 獨立驗證。不需要為本計畫強制拆成大量 Job。

### 下一步

**G4／G5 新聞子集已依本次明確授權正式採用**；不再強制排批次或停機。同步阻塞修正版下一次自然 RSS 收集期間 HTTP latency 留 PENDING；完整正式 Browser／MCP 留 UNVERIFIED。G3 TW/JP Macro 與相應 UI 接線 Pending。D01 留 Pending，不再停機重試；D02 live、其他正式查詢另案驗收，不宣稱全案封版。

### 狀態聲明

- 計畫：完成編寫。
- Source 修改：**G1 Source／isolated PASS；G2 Source／isolated／copied-data／Reviewer PASS；G4 Source／isolated／Reviewer PASS；G5 後端就緒新聞子集 Source／isolated／Browser／Reviewer PASS**。G3 TW/JP Macro 尚未實作，其相應 G5 資料接線 Pending。
- 測試／DB migration/backfill：**G1 原 51/51 tests；G2 原含 G1 相鄰 regression 65/65 PASS，Reviewer 獨立 24/24 PASS；本輪 G4/G5 focused 87/87 PASS，G4 Reviewer 25/25、G5 Reviewer 42/42 PASS；無 schema migration；正式 backfill PENDING**。
- 正式 Runtime：**G1/G2/G4/G5 新聞子集 Source 採用 PASS**；最終 PID `96400`、started_at `2026-10-31T06:46:32.697Z`、schema `11`，loaded fingerprint `6158e2fcfb6a2754875af95ccf2c4ac2d16e0bea849892f286d4ec0545c3f5bc` 與修正版 Source 一致。舊 PID80620 與第一次採用 PID106212 保留為歷史收據；during-run HTTP latency PENDING。
- 原始缺陷：**G2 Japan direct/primary Events 正式 REST/MCP PASS（0 筆）；D01 正式 DB 修復 PENDING；D02 live UNVERIFIED**。
- 封版：**目前不建議**，待各階段完成驗收。

### 2026-10-31 G1/G2 正式採用收據（歷史基線保留）

- 原始碼直接啟動，無獨立 installed release／build script；`npm ls --depth=0` 依賴齊全，未重裝、未改 Source。以既有 Tray Job Object 停止舊 Owner `31308`，確認 runner `42736`／node `5192` 消失及 8790 無 listener，再由 `start-atlas-tray.vbs --background` 啟動唯一 Tray `86152 → runner 86872 → node 80620`；未更改排程／設定，未繞過權限拒絕。
- version 維持 `1.4.0`；loaded fingerprint **70 files／`8914451680c0b9c4344222e5db98b1590b7024200d81876d2086cc43f73504f4`**，與本輪重新計算及 G2 交付一致；舊版為 69 files／`eb52a849e4500b8472c823a37e0587b80baf3f3515aed2a2554b9991fef1a361`。installation_id 不變，instance_id 改為 `6f2e43de-b9b9-4310-a9a6-62c0cd480b8d`。
- 啟動後正式 health HTTP 200／ok、schema 11；51 Sources／24,028 Documents／17,053 Stories／8,004 Events。Reviewer 另行獨立確認 runtime PID／digest 與 Japan direct/primary Events HTTP 200＝0。
- 本輪有限正式 `GET /api/v1/events?presentation=japan_focus&region_match=direct&domain=politics&domain_match=primary&limit=1&profile=latest_events_v1` 與 MCP `POST /mcp`／`atlas.latest`：`data/query/coverage/pagination` 完全一致、0 筆，**PASS**。
- `verify.mjs` 兩次 `DOMException TimeoutError`，每一請求 abort 上限 **20,000 ms**。首次在上述 Events pair 完成後進入 Stories pair（`GET /api/v1/stories?presentation=japan_focus&region_match=direct&domain=politics&domain_match=primary&limit=1`／`POST /mcp` 的 `atlas.stories`）；未記錄 request 級 stage，不能斷言是哪一支逾時。第二次在輸出首個 pair 前的 runtime／health／Events 檢查區段逾時，精確 URL 及整批耗時 **UNVERIFIED**。未再重跑；Stories、related/any 正式對照、Brief 及完整矩陣 **UNVERIFIED**，不據此判定 8790 掛掉或新增 Product Defect。
- D01：既有 stopped-runtime preflight `safe_for_backup=false`，原因為 SHM mtime 在觀測期間變動；**未 dry-run／apply、未建立 rollback point、未備份整庫、未更動 SQLite/WAL**。指定 2027 污染 Story 保留 **PENDING**；不再停機重試。
- D02：新版本已載入，正式 scheduler 保留先前 TPEx 失敗 backoff（`next_due_at=2026-11-01T01:54:04.526Z`）；未強制 refresh／改 lease／增設 writer，故正式無 UNIQUE 的完整採集迴圈 **UNVERIFIED**，既有 isolated replay PASS 不替代 live。
- 有限證據：`.tmp/ola-g1-g2-adoption-20261031/baseline.json`、`stopped-preflight.json`、`formal-verification.json`。本輪只更新此 Plan 與該證據目錄；未 commit/push，未修改 G3/G4/G5／其他專案。後續 Source 編輯交接 Job `657c4da1-d511-43d1-9e68-ec2908286918`。

### 2026-10-31 G4/G5 正式採用與同步阻塞修正收據（最新）

- Job `6c97dd96-721e-453d-87bd-ce41fbcce299`。使用者明確授權直接重啟、設定三個 Target key，以及必要的 G4 live 阻塞局部修正／一次受控再採用。正式 `.env` 只新增 `ATLAS_COMPANY_NEWS_TARGET_MODE=master_bounded`、`ATLAS_COMPANY_NEWS_MAX_ACTIVE_TARGETS=25`、`ATLAS_COMPANY_NEWS_PRIORITY_TARGETS=TWSE:2303`；原值三者均不存在。`personal_noncommercial` 與其餘 env 值保留，未列印 secrets。
- 先核對前輪 29 檔 final hashes；Source `3472c2f96f880d8cb37f40d6705ad62212996077211824cc35af2bada65e1d09` 首次採用於 PID106212。舊 Tray86152／runner86872／Node80620 停止且 8790 空出後，沿用 `scripts/start-atlas-tray.vbs --background` 啟動；未建立第二服務／DB writer。
- 唯一手動 source cycle：`POST /api/v1/collect?source=yahoo-tw-stock-news`，`2026-10-31T06:40:49.779Z`、HTTP202。依使用者收斂指示，控制迴圈在第二次排入前終止，實際只有 **1 次 queue／5 次真 RSS requests**，不是 25 requests。`run:f5fbd125-049d-43a0-b6a6-ce91c54f7735`：`06:40:51.288Z → 06:42:01.631Z`，70,345ms、5/5 target success、HTTP200、並行峰值1、100 Documents（98 inserted／2 updated）、100 observations、failed0。未強制第二批；其他 targets 留正常 cadence。
- 2303 先被選中：target run `source-target-run:fc207baa-acd0-45a8-9c82-789ee22a5c5c`，`06:40:51.355Z → 06:40:53.728Z`、1 request、20 feed items、**17 content_identity matches**；正式 company `company:tw:47217677`／security `security:twse:2303`、Yahoo discovery／unknown publisher、原始 URL／標題／摘要／權利及 observation→raw_fetch→source_run lineage 持久化。股票 API registered/enabled/recent_success/current/matched 各1、no_data0／failed0；latest_published_at=`2026-10-29T09:48:32.000Z`，current 是24h target cadence 的既有 freshness 判斷，不冒稱今日發布或全市場即時。
- 1994 registered／25 enabled／1969 disabled，五 Canary 保留，2303 `configured_priority`；正式 aggregate eligible=1996 與 complete master registered=1994 母體差異保留。25 是啟用上限，本次只驗一批5檔；未聲稱25檔全掃或1994檔全覆蓋。成功抓取、內容 current、no_data、failed 各自保留 canonical 狀態。
- 同步阻塞診斷：五 target HTTP 全部於 `06:41:03.668Z` 前完成，後約58秒 `processSourceResult` 同步持久化100份 Documents，造成期間 runtime HTTP timeout；target runs 原本在整批持久化完成後才 finalize，所以暫時同為 running 不代表HTTP並行5。run於5分鐘 lease內成功結束並釋放 lease；沒有 deadlock／遺漏 await／HTTP fetch懸掛證據。CPU觀測 `06:42:37.925Z → 06:42:46.072Z` 增1.171875 CPU秒、12 threads；log僅啟動及既有SQLite warning。
- 局部修正僅 `src/atlasPipeline.js`／`src/atlasCollector.js`：共享同一 canonical pipeline，在每份完整 Document及其交易結束後 `await setImmediate()`；僅 NEWS_SOURCE 啟用，原同步入口／Macro／entity master保持既有行為。新增 `test/company-news-responsiveness.test.js`；syntax、scoped diff check與 **5 files／33 tests PASS，0 FAIL／SKIP**。測試證明持久化尚未完成時HTTP可回應、交易未跨yield、同source不重入、5 requests／並行1及原coverage／resolver／scheduler回歸。Reviewer 已經使用者回報獨立讀Diff及確認33/33，未把該回報當新測試執行。
- 確認第一輪terminal且無running source run後，只再換版一次：Tray101468／runner100188／Node106212停止，8790空出，再由原VBS背景啟動。最終 **Tray103328 → runner101200 → Node96400**，instance=`e61d043f-7593-4137-8cf8-cd9b6a86f7f2`、started_at=`2026-10-31T06:46:32.697Z`、70 files digest=`6158e2fcfb6a2754875af95ccf2c4ac2d16e0bea849892f286d4ec0545c3f5bc`；127.0.0.1:8790唯一listener、health200、schema11（原migration11 applied_at=`2026-09-12T05:22:20.316Z`未變）。沒有再restart／強制RSS／backup／backfill。
- 最終有限REST **8個已完成請求／8項check PASS**：runtime1399ms、health1680ms、2303新聞50上限回17則1581ms、aggregate3856ms及global／east_asia／taiwan_focus／japan_focus四scope各HTTP200，query和primary domain一致，JP direct/primary無CVE。Reviewer另由使用者回報獨立確認JP direct/primary0與related/any1、stocks.html／newsroomQueryModel.js200。其後依指示停止延伸檢查；MCP request發出後未取得完成收據，**本輪正式MCP UNVERIFIED**。不得以static200當E2E PASS。
- 正式Edge只到股票頁載入中狀態，最初一次navigate10s timeout；未完成stock分頁／URL back/reload／390px。驗收tab已關閉、未改viewport，**本輪正式UI UNVERIFIED**；既有隔離desktop／390px PASS屬歷史證據。**效能修正版下一次自然RSS during-run HTTP latency PENDING**，沒有強制補測。US Macro未改；TW/JP官方Macro G3與相應UI資料接線PENDING，D01回填PENDING、D02 TPEx backoff／完整live及既有Stories／MCP timeout待驗，不宣稱全案封版。
- 精確檔案／raw hashes／HEAD與index保留、局部Diff與rollback：`.tmp/ola-g4-g5-adoption-20261031/final-receipt.json`、`review.diff`、`rollback-files/`；初始978個範圍外檔案保持raw bytes（最終Plan更新後其餘977個保留）。正式設定回復方式為只移除本輪三個新增key並保留其餘env；必要時經原Owner停止後採用所存兩份Source原bytes，不覆寫DB/WAL。rollback未執行。完整證據均在同一receipt目錄；未commit/push、未改其他project。
