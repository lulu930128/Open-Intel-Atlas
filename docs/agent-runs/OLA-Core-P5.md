# OLA-CORE-1227 r1 ｜ AC5 公司歷史與追蹤

基線 `main fb74872`。只在本機修改與隔離驗收。REST、MCP、R4、Gateway、正式資料及服務均未變更或部署。正式庫只讀，沒有把離線判定寫回。

## 原症狀與修正

- 本機主檔仍標示 TWSE 2314 active，上市有效日起訖皆空。[證交所終止上市清單](https://www.twse.com.tw/zh/listed/suspend-listing.html)列 115/12/21。MOPS 115/12/1 至 26 回傳公開發行公司與 pub，原本按現行市場拒絕。12/2 14:45:30 的唯一公告可與 TWSE 原件同碼、同名、同秒、同主旨及唯一結構化 issuer 對回。此項查核不寫入個案例外。歷史原件仍是 unverified_response。新規則重播為 MOPS_ROWS_MATCHED_MARKET_PERIOD_UNKNOWN，不推定整月上市。12/26 由 4 筆完整日批次證明，派工前跳過已覆蓋的請求日，保留原 run，不再查詢。
- [身分](../../src/entities/issuerPeriods.js)沿 ct_listing 區分 recorded_at 與半開有效期，交集來自 listed_as 和 ticker。排程按台北完整日、月界與有效期切窗。重疊持有人、未定終日的 inactive、跨日中途變更不補。申領、解析、結案與追蹤重查。pub 逐列必須有交易所原件雜湊、身分、時間、名稱、主旨及動作鍵，不能據 pub 新增交易所公告。缺明示有效期僅保留逐列核對結果。異市場、未走完的頁、總數不符、406 都不證明零公告。
- [原排程](../../src/atlasRecovery.js)保留租約、退避、正常來源優先和單一採集路徑。filing_rule 4 一次檢視舊 unverified_response。已證日與同發行人已驗區間優先。新結構化公告限同來源、代碼、發行人及發言時段，且須於失敗後首次出現，才重啟缺證查詢。身分異動重查 listing_conflict 和補齊有效期的 market_period_unknown。相同範圍沿原列重派，保留 source_runs 與 raw。無新證據不輪詢 406。
- [追蹤](../../src/entities/tracking.js)保留凍結區間、partial、原 reason 和既有去重。last_check.coverage 追加 proof_status、first_uncovered_at、proof_run_id 供辨識第一個缺口。沒有日證據寫入能力時為 no_proof_writer。完整日批次、關聯、評估、來源能力、有效身分和真正 deadline 可提前喚醒。缺證時最晚七天本機對帳一次，不因此重打供應商，也不寫 9999 年。新舊 worker 都使用既有欄位。
- [對帳](../../scripts/capacity-progress.py)保留切換前固定分母，另列 current_requests、identity_days 與逐日 run。days 是原需求清單。已驗月窗按實際起訖覆蓋，同日先取已證日批次，再看歷史月窗，僅按來源、公司、台北日期計一次。

## 唯讀查核與缺證

2026-12-27 固定 5,237 來源公司日中，4,237 已證、614 缺身分、386 無日證據寫入能力。當次動態需求 21,208 日中 19,864 已證、614 缺身分、390 無寫入能力、340 尚未閉日。兩組不相加。456 個 406 月窗的 684 次日請求去重後有 661 日，其中 46 日由日批次、1 日由重疊已驗月窗證明。剩餘 614 日未知。舊 406 原件不改判。

- [MOPS 歷史查詢](https://academy.twse.com.tw/page/library/tips/2.html)提供公司年月與日區間。現有 HTTP 只許 t05st01 與明細兩項查詢。[上市](https://data.gov.tw/dataset/18415)及[上櫃](https://data.gov.tw/dataset/18418)每日資料為前日彙總，不能任選舊日。查得 642 筆有效日窗，另有 18 筆不完整與 8 筆日期未證，沒有其他成功非 304 日批次遺漏於 ct_window 外。未取得同口徑、可核身且有終頁或明示零筆的替代歷史日表。
- 固定 [Yahoo 台股](https://tw.stock.yahoo.com/rss-index)個股 225、美股個股 126、最新 23、市場 3，[自由財經](https://service.ltn.com.tw/RSS) 3、[中央社](https://www.cna.com.tw/about/rss.aspx) 1。登錄為目標或欄目 RSS，無同版別日期終頁及全量保證。單篇、近期成功、標題 sitemap 皆不證整日。
- [聯發科](https://www.mediatek.com/press-room/archive/2025)、[環球晶](https://www.sas-globalwafers.com/category/news/)、[AMD](https://ir.amd.com/news-events/press-releases?page=1&year=2025)、[NVIDIA](https://nvidianews.nvidia.com/news/)、[Apple](https://www.apple.com/newsroom/archive/) 各 1。可見年份、分類或分頁索引，未能核實與已授權 RSS 同版、時區及終頁完整性。原 writer 僅封存 issuer_feed_metadata 和摘要雜湊，未取得全日頁鏈。以上 11 源實庫皆 best_effort / latest_only，維持未知。日期分母沿原台北日，不當作美國當地日完整性。

## 隔離驗收與發行

由專案根以 ProjectTestTemp.ps1 執行下列命令。未提供唯讀路徑時兩項真資料測試跳過。報告留在該次 temp。

~~~powershell
$env:OLA_P5_READONLY_DB=(Resolve-Path data/db/atlas.sqlite).Path
node --test --test-reporter=spec test/ola-core-p5.test.js test/capacity.test.js test/company-capabilities-v1.test.js
python -B scripts/capacity-progress.py 'C:/work/engineering/Open Intel Atlas/verification/OLA-CAP-20261226' "$env:PROJECT_TEST_TEMP/p5.json" --issuer-only --audit
~~~

- 三個測試檔共 32 項通過、0 跳過、0 失敗，退出碼 0。包含隔離 collector 寫入與完整收據、跨月午夜、身分衝突、同窗重啟、406 新證據、日批次、能力及到期喚醒。直接取用下方 SQL 在記憶體庫連做兩次，驗證稽核序號不變、原 claimDue / finishDue 再次接手、重新初始化升版。未實際啟動舊版服務。架構檢查通過。
- 唯讀核對 C 主庫與 E 外部封存綁定、雜湊、請求參數及內層回應。2,514 窗離線重播，2,057 成功、456 無身分、1 逐筆相符但市場期間未知，未產生新文件。6949 兩窗 15＋13 筆、3489 一筆、7767 四筆。Python 對帳 7,317 列、346 明細、11 個舊鍵，errors 空。報告 `temp/run-8d645a34e405492fa3db49252ccbae38/p5.json` 可重建。
- 六張排程相關表僅抽需要的列到記憶體。2,514 窗、10,022 筆身分、3,695 筆排程、668 筆批次，重規劃 52、48、45 ms，新增皆 0。EXPLAIN 顯示 ct_due 單輪掃描、ct_listing_owner 依公司及證券、ct_listing_key 依市場代碼、recovery_scope 依公司與範圍查找。正式 worker 鎖持有與事件迴圈延遲仍需換版量測。
- 發行需帶入 src/entities/issuerPeriods.js、src/entities/tracking.js、src/sources/finance/issuerHistory.js、src/atlasRecovery.js、scripts/capacity-progress.py、test/ola-core-p5.test.js 和本文件。新模組由靜態 import 納入，既有外部入口已列 scripts/lib/release-source.mjs。未改共用發行清單。統一整合時同步對外文件中 coverage 附加診斷欄位，驗全套、候選包、乾淨重建、實際 worker、自然排程與消費端。不能以原件重播替代正式驗收。

## 回退與重入

僅供另行授權正式回退時由原維運 owner 操作。本次只演練記憶體庫。先停止新派工、等待租約釋放，保全最新主庫、WAL、外部原件與新增量，確認唯一 writer、filing_rule 為 4、下列物件定義確屬此版。若版本更高、尚有租約或變更不明，先保留核對。用原維運寫入連線執行一次交易，失敗回滾。以下只移除 P5 新物件、提前喚醒同版同請求的無主追蹤工作並還原規則時鐘，保留較早排程。不得用舊快照覆蓋現庫。原本的 wake_checked_window、wake_checked_company、wake_assessed_company 和歷史保護 trigger 均保留。

~~~sql
BEGIN IMMEDIATE;
DROP TRIGGER IF EXISTS wake_proof_capability;
DROP TRIGGER IF EXISTS wake_history_listing;
DROP TRIGGER IF EXISTS wake_history_filing;
DROP INDEX IF EXISTS ct_due_source_item;
DROP INDEX IF EXISTS recovery_listing;
UPDATE ct_due AS d SET next_at=min(next_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
WHERE (SELECT filing_rule FROM ct_history_clock WHERE id=1)=4
  AND owner IS NULL AND lease_until IS NULL AND requested_from IS NOT NULL
  AND EXISTS(SELECT 1 FROM ct_check c WHERE c.item_id=d.item_id
    AND c.seq=(SELECT max(seq) FROM ct_check WHERE item_id=d.item_id)
    AND c.revision=d.expected_revision AND c.result='partial'
    AND json_extract(c.coverage,'$.source_id')=d.source_id
    AND json_extract(c.coverage,'$.requested_from')=d.requested_from
    AND json_extract(c.coverage,'$.requested_to')=d.requested_to
    AND json_extract(c.coverage,'$.proof_status') IS NOT NULL);
UPDATE ct_history_clock SET filing_rule=3,plan_at=NULL WHERE id=1 AND filing_rule=4;
COMMIT;
~~~

確認規則為 3、三個新 trigger 已不存在、run 與原件數未減少。以已驗前版程式沿原 Tray 恢復原 owner，讓 claimDue / finishDue 重新判定，核對下一次 next_at。舊版缺少歷史身分防護，存在有效期衝突或未完成的歷史租約時先保留停派，不能交舊版盲補。保留新 reason、所有月窗與追蹤稽核。重新採用時沿 initializeIssuerRecovery 再建物件與升版，已覆蓋請求不需網路重查。
