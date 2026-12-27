# OLA 容量換版後技術債

**P8 換版通過，來源可用性與歷史證據仍未完整。** 依 Reviewer 直讀正式 MCP、DB 與原始封存的固定快照記錄，基準為 2026-12-27 00:56（台灣時間，UTC+8）。優先度為建議。原換版結果見[容量驗收報告](OLA-Capacity-P1-P8.md)。

## CAP-TD-01｜GDELT DOC 限流與中斷區段

**建議高優先，未解。** `gdelt-doc` 的新資料與中斷期間覆蓋無法確認。最後成功為 12/17 10:28:45，12/27 00:51:06 再遇 HTTP 429，連續失敗 29 次。上游額度、實際查詢限制和最早未證邊界仍待核對，最後成功時間不能當作完整水位。

- **原負責模組與下一步**　[政治來源](../../src/atlasAdaptersPolitics.js)、[採集排程](../../src/atlasCollector.js)、[缺口續補](../../src/atlasRecovery.js) 對照查詢參數、上游額度與 Retry-After，分列 `provider_retry_at`、`local_retry_at`。按原退避續抓，核對空回應、觸頂視窗及中斷前後的連續性。
- **結案條件**　新資料可由有效文件追到原始回應。逐窗列已補、去重及仍缺，重跑不重複，完整水位不跨洞。不可補區間須附上游限制或實際查詢證據並保留缺口。單次 HTTP 成功不足以結案。

## CAP-TD-02｜自由時報即時新聞拒收缺少診斷證據

**建議高優先，待定位。** `ltn-latest` 在 00:29:13 換版後至 00:56 共 5 輪 HTTP 200，均為 `partial`。200 個輸入項次＝處理 130＋刻意略過 55＋失敗 15，新增 4 筆。項次可跨輪重複，無法據此計算漏收篇數。`invalid_newsroom_title_url_or_time` 未指出失敗欄位。00:37:19 該輪封存 metadata 僅見 26 筆，成功清單無法解釋其餘 3 個失敗項次。

- **原負責模組與下一步**　[出版商 feed 解析](../../src/sources/news/publisherFeeds.js) 分開記錄標題、網址、時間驗證失敗及版別排除。保留可重播的最小欄位、來源項目識別或雜湊及拒收原因，限制長度，不擴存整篇原文。
- **結案條件**　失敗樣本可重播並指出原因，缺舊證據者明列未知。逐輪核對輸入、處理、略過及失敗，合法項能入庫，無效項不誤收，跨版和重跑均不重複。

## 歷史缺口共用分母

固定基線按來源 × 公司 × 日期去重，共 5,237 日，已證 4,236 日（上市 3,023、上櫃 1,213）。剩餘 1,001 日分下列兩案驗收。公司月窗共 2,184 個，已驗 1,774 個、缺證 410 個，待派與暫時失敗均為 0。月報 6,284 項＝既有 5,964＋新增 320。6949、3489、7767 重驗通過，47 份原件不變，保留為回歸樣本。

### CAP-TD-03｜MOPS 查無結果缺公司身分

**建議中優先，缺證，已停無效重試。** 615 日（上市 290、上櫃 325）分屬 410 個月窗。逐件核對查詢參數正確，全部 HTTP 200、內層 406「查無相符資料」。回應無法核對公司身分，當日是否零公告仍未知。

- **原負責模組與下一步**　[公司月窗](../../src/sources/finance/issuerHistory.js)、[缺口續補](../../src/atlasRecovery.js) 查找合法可用、能核對當時公司身分與日期範圍的官方歷史查詢，或具完整性證據的交易所當日批次。有新證據才重驗。
- **結案條件**　逐窗以公司、交易所、日期與完整清單核對原件及追蹤結果。明示零筆也須能核身。無可驗來源則記錄查核依據，維持 `no_identity_proof` 未證終態，不計入已補。

### CAP-TD-04｜部分來源無整日證明能力

**建議中優先，能力缺口。** 386 日有缺口，已收單篇不足以判斷當天是否仍有漏件。`final-proof.json` 的 `source.*.days.no_proof_writer` 分布如下。

| 來源 | 缺日 |
|---|---:|
| `yahoo-tw-stock-news`、`yahoo-us-stock-news`、`yahoo-tw-latest`、`yahoo-tw-market` | 225＋126＋23＋3＝377 |
| `mediatek-newsroom`、`amd-newsroom`、`globalwafers-newsroom`、`nvidia-newsroom`、`apple-newsroom` | 各 1，共 5 |
| `ltn-finance`、`cna-finance` | 3＋1＝4 |

- **原負責模組與下一步**　[來源登錄](../../src/atlasSourceRegistry.js)、[追蹤判定](../../src/entities/tracking.js)、[缺口續補](../../src/atlasRecovery.js) 逐源查合法可用的同版別日期索引、完整分頁或已封存的完整日批次，核對時區、公司及涵蓋範圍。
- **結案條件**　每個來源公司日可追到完整集合與終頁證據，缺件經原流程補入且重播不重複。無法證明者列明能力限制，維持 `no_proof_writer` 未證終態。不得用 `latest_only`、近期成功或單篇命中推定完整。

## CAP-TD-05｜健康與新鮮度分軸報告

**建議中優先，報告已更正，待同時點複驗。** 00:56:18 MCP `atlas_sources_status` 顯示啟用 128，`current` 127、`stale` 1。`gdelt-doc` 同時是 `failed` 和 `stale`，`ltn-latest` 是 `degraded` 但仍 `current`。混算會掩蓋過期或重複計數。不同時點的摘要不足以判定程式錯誤。

- **原負責模組與下一步**　[健康欄位](../../src/atlasStore.js)、[統計](../../src/atlasQueryState.js)、[MCP](../../src/atlasMcp.js) 與[驗收入口](../../scripts/verify-p16-live.mjs) 在同一觀測時點、相同篩選下保存來源 ID、啟用狀態、`health.status` 與 `health.freshness_status`。
- **結案條件**　報告、REST 和 MCP 逐源核對一致，健康與新鮮度各自對回啟用分母，停用另列，兩軸不相加。若仍有差異，保留同時點明細查因。

## 證據與複驗入口

- 驗收根目錄為 `C:/work/engineering/Open Intel Atlas/verification/OLA-CAP-20261226/`。`final-proof.json` 查固定分母、月窗與原始回應對帳。`proof-rule/` 下的 `before.json`、`after.json`、`tracked.json` 查回歸，`final-runtime.json`、`capacity.json` 查換版當時狀態。
- 後續複驗依來源 ID 與上述台灣時間定位 `source_runs`，由 `raw_fetch_records.source_run_id` 和 `payload_digest` 對回封存。歷史窗查 `ct_history_window` 與 [capacity-progress.py](../../scripts/capacity-progress.py) 的 `--audit`。來源狀態對讀 `GET /api/v1/sources?profile=source_status_v1` 與 MCP `atlas_sources_status`。另記複驗時間，保留本次快照。
