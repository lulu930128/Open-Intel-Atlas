# OLA-CORE-1227 r1 · P1、P2、P6 隔離驗收

基線為 main `fb74872`。依[技術債](OLA-Capacity-Technical-Debt.md)、[P16](OLA-P16-contract.md)、[R4](OLA-Reader-R4-Contract.md)與[共用契約](../architecture/ExternalInterfaces.md)執行。下列正式症狀取自派工與審查快照，未重新查正式庫或上游。測試只用合成資料、模擬 provider 及 loopback。共享 checkout 下其他組仍在修改，沒有建樹、提交、發布、重啟或修改正式資料。

## AC1 · GDELT 排程

派工時連敗 42 次，14 輪都在 12/16 07:43～08:13。原先失敗分支永遠先回 pending，遮住 refresh_due。現在[視窗與完成狀態](../../src/atlasRecovery.js)沿原 lease、排程與 SQLite 欄位，只對 DOC 待補窗標記 docHistory。初次失敗保留第一次到期重播，含舊狀態 due=1 且連敗 1。重播再敗才讓出即時輪次。刷新消耗 due，不改 pending、分頁、延後區段、遍歷或完整水位。剛刷新後即使退避超過 cadence 也先讓歷史執行。即時成功清掉排程連敗數後，歷史再敗會重新取得一次重播。其他 window 維持依 previous.pending_to 決定刷新。

- 原排程五次重開，模擬 429 交替給 2 小時與 1 秒 Retry-After。歷史、同窗、即時、歷史、即時依序發出，provider 與 local 各自保留，較晚期限前 1 ms 不得強排。另測連敗 42、首次失敗、空窗、分割、延後窗、刷新 429／空／飽和／成功、非 DOC 第二頁。原測試另驗 24 小時退避、重複空窗落洞、飽和下限與後續完整水位。
- 限制為上游若一直拒絕，輪替只能保證到期的機會，歷史可補性仍未知。回復只反向套用 buildCatchupWindow 和 completionState 的本組差異，保留 P5 公司歷史及全部 SQLite 狀態。舊版會再有飢餓風險。

## AC2 · 出版商與傳輸

LTN 曾 89 輪 partial、239 個失敗項次，舊封存只留通過項。BOJ 150 輪有 1,621 個項次落在第 40 筆以後。無法由舊證據判斷其中幾篇有效、重複或逾期。

[解析器](../../src/sources/news/publisherFeeds.js)逐筆驗證所有解析出的 feed 項及原 Yahoo 重播項。沿原授權、版別、七日窗與 dedupeDocuments，達解析器截長邊界的網址拒收。封存保留 items，補 validation_version=1、evaluated_at、counts、reason_counts 與 exceptions。每個例外用從 1 起算的序號、識別欄位雜湊與主因對帳。拒收和排除保留有限的長度、時差和布林條件，以 publisherDisposition(facts) 重播判定。無法重建原 XML 或重做字串解析。重複項依原去重結果列帳。輸入含重播，等於 accepted 加 excluded 加 duplicate 加 rejected，略過為 excluded 加 duplicate。全拒收由[採集器](../../src/atlasCollector.js)沿 saveRawFetches 留證，run 仍 failed，封存失敗另警告。既有 Yahoo 待核標題沿原重試契約。

- LTN 合成兩輪各 12 項，1 通過、2 排除、1 重複、8 拒收，重跑仍單一文件。第三輪 8 項全拒收，原件一份、HTTP 200、failed、processed 0、failed_count 8。BOJ 各 57 項，尾端 17 項合格時全收，逾期時收 40、排除 17。同步修正 [NIST 舊截斷斷言](../../test/newsroom-feeds.test.js)。
- [HTTP client](../../src/atlasHttp.js)與 [worker](../../src/atlasHttpWorker.js)只傳允許的錯誤代碼與 origin，保留 retry 時間，不回傳例外原文、JSON 片段、路徑、憑證或參數。成功回應仍按既有來源證據契約處理。驗證 loopback 斷線、私密 JSON、未知代碼、逾時與限流。
- 大 feed 的處理時間和封存量隨項數增加。回復本組解析器、採集器錯誤分支、HTTP 兩檔與對應測試差異即可。保留已封存的附加欄位。舊版將重新截尾並失去拒收明細。

## AC6 · 健康、時效與覆蓋

科技 37 個來源 current，28 個 gap unknown，舊摘要仍回 full。[共用統計](../../src/atlasQueryState.js)現在限定 registry_domain，區分本輪健康、曾有 success 或 partial、新鮮度、缺口、歷史與篩選證據。使用[原來源健康](../../src/atlasStore.js)一次觀測時間，承認未解洞與恢復中狀態。REST 重用同份資料，MCP 取原 capability。簡報保留 usable，另列 healthy 與 degraded。舊來源 ok 排除 degraded。R4 只在 [timeline capability](../../src/documents/timeline.js) 讀取本頁已回傳的 categories，無新增 SQL、索引、查詢路徑或權限。索引就緒仍不證明分類完整。

- 隔離 REST source_status_v1、freshness 與 MCP atlas.sources.status 核對逐源健康、時效、缺口與摘要。37 啟用、1 停用、36 healthy、1 degraded、37 current、28 unknown gap，摘要 partial。R4 同分類 REST 與 atlas_timeline 共 2 筆、回 1 筆、具分類 1 筆、有下一頁、ready=true，頁面覆蓋仍 unknown。讀完 run 數維持 37。
- 分次正式請求可能跨越 cadence 或遇寫入，須同一時點複驗。回復本組 atlasQueryState、atlasStore、atlasApi、atlasCapabilities、atlasServer 及 timeline 回傳區塊，保留 P4 查詢優化。舊客戶端不能假設附加欄位存在。

## 驗證收據

[獨立測試](../../test/ola-core-p126.test.js) 11 項。透過 ProjectTestTemp.ps1 在專案 temp/ 內執行，架構檢查通過，196 模組、530 本機匯入、3 worker URL、23 靜態資產。以下 14 檔合計 101 通過，0 失敗，0 略過，退出碼 0。全套、乾淨重建、正式載入、實際來源與 Gateway／Host 驗收由整合端處理。

```powershell
& C:/work/engineering/_shared/project-test-temp/ProjectTestTemp.ps1 -ProjectRoot (Get-Location).Path -Test {
  node --experimental-vm-modules scripts/check-architecture.mjs
  if ($LASTEXITCODE) { throw 'architecture failure' }
  node --import ./scripts/lib/test-environment.mjs --test --test-isolation=none test/ola-core-p126.test.js test/gdelt-r3-recovery.test.js test/p1-recovery.test.js test/p1-http-worker.test.js test/newsroom-feeds.test.js test/scheduler-freshness-v2.test.js test/yahoo-r3.test.js test/backend-v1.test.js test/reader-r4.test.js test/search-reader.test.js test/personal-newsroom.test.js test/regional-brief-selector-v1.test.js test/g2-classification-contract.test.js test/source-result-v2.test.js
  if ($LASTEXITCODE) { throw 'test failure' }
}
```
