# OLA-20261226-P16 r2 CORE 分類品質與查詢驗收

本輪僅涉及 P2、P6。收據均在本機私有目錄 `C:/work/engineering/Open Intel Atlas/verification/OLA-20261226-P16-r2`。時間以收據的 UTC 或指定的台北時間為準。

## 變更與責任

- `src/atlasTopics.js` 由原 classifyTopics 提供 1.1.0。14 組原 114 個 ID、名稱與組別逐一對照 v1 CSV。新增公司法說、股利、治理、貸與保證、證券發行及火山、山崩、輻射共 8 項，完整 ID 和欄位見 [契約](OLA-P16-contract.md)。
- `src/documents/projection.js` 共用當前讀取、更新觸發和前一版待處理快照，加入 event_type_candidate、document_type、GDACS 類別、SEC filing.form／form、聯邦公報類型和交易所條款。沿用 tags_json。缺欄舊快照不借用目前的值。投影保留命中欄位、規則與可判定的局部語境。相同結果不憑空產生修訂。
- `src/documents/timeline.js` 由事件先查證據，再按版本和文件 ID 取資料。限定來源查詢優先用既有 topic_by_source。一般搜尋以文件實體順序讀取，升版中舊標題和 URL 依舊投影，摘要及節錄依原規格查目前文件。保留可見性、完整集合、事件合併、頁面指紋、取消與 24 秒總時限。新增 topicEvidence。`src/atlasMcp.js` 與 REST 的 topics 上限跟隨目錄，其他陣列各維持 114。
- SOURCES 的 `src/atlasAdaptersHazards.js` 由 CORE 合併驗收，保留 GDACS 來源身分、國別、位置、原始事件、版本雜湊。歷史 [object Object] 不參與分類。未以批次回寫清洗歷史文件。
- 測試在 test/topics-p16.test.js、topics-p16-r2.test.js、projection-p16.test.js、perf-timeline.test.js、gdacs-hazards-r2.test.js。說明同步 docs/architecture/ExternalInterfaces.md。沒有新資料庫、服務、採集者或線上分類路徑。

## 比較方法

從正式 SQLite 開唯讀交易做一致性副本，於 ProjectTestTemp 中工作。對照用 `node --experimental-vm-modules scripts/compare-p16-topics.mjs <唯讀庫> <驗收目錄>/before/atlasTopics.js 266299`。先比對保留的舊版模組 SHA-256，兩版使用同一筆 projectionInputs。逐筆保存 ID、輸入雜湊、來源、語言、事件候選、保留、移除及新增主題。舊模組只用於離線稽核。若已切換，另比對實際 1.1.0 topics_json 和 unknown_reason。無正文或個人關注輸出。

- fixed.json、fixed-changes.jsonl 為同一快照 133,561 份。舊版聯集歷史，按文件取不超過 266299 的最後修訂，還原 133,521 份，其中 48,521 份 no_rule_match。與副本當前輸入重播相符 133,512 份，另 9 份有異動，後來新增 40 份，沒有缺 ID。歷史表不保存全文，9 份不假裝還原舊全文。consistent 是舊投影內容雜湊和舊版分類輸出皆一致的子集。
- 同輸入全副本未分類 48,550 → 26,937。新增命中 21,723 份，失去全部命中 110 份，僅增類 15,733、僅減類但仍有主題 867、同時增減 6,679、全未命中 26,827、原有命中不變 61,622。主題連結新增 50,450、移除 7,667、保留 141,215。此為分類覆蓋與變化量，沒有推估全庫準確率。
- 移除項目包含合併營收／合併財報誤中併購 6,734 筆、政治選舉 816、財政 96、NCDR 警語 21。部分股東會表格空欄不作主題證據。正式正反例與事件合併後數量分開看，不能將每份來源文件算成一件事件。公報 Proposal、SEC 5.02、董事會決議、促銷、資安公告等均不自動新增已執行 claim。
- first.json 為第一輪尋找誤判的中間數據。後續核對了無法說出電影、完整公司法說會、輻射冷卻、雷雨及例行裁罰警語、庫存與單數 stock、韓文工廠火災、財政年度及混合政治句。候選欄位若與內容不一致，不單獨採信。

## 副本、回歸及效能

- verify.txt 為 npm run verify 449/449，失敗 0、跳過 0。check.txt 為最後語法 253 檔、架構 175 模組、453 匯入。regression.txt 為分類、投影與 GDACS 特定回歸 30/30。
- scripts/verify-p16-topics.mjs copy 只在當次測試目錄 working.sqlite 執行。複製主庫不接原始封存，僅使用原投影 installProjection / rebuildBatch。copy.json 顯示舊版提供讀取，12,000 斷點重開、133,561 筆完成，154 秒，重跑狀態相同，五個文件時間欄雜湊一致。主題 191,665、對象 3,407、claim 4,465 連結均對回投影，漏列與多餘皆零。
- plan-old.txt、plan.txt 為 EXPLAIN。rebuild-timeout.json 保留初次切版中全庫 q 逾時。修正後重建中 12/12、收斂後 13/13，皆無 busy 或 timeout。重建時全庫關鍵字 1,787 ms、GDACS 首頁 454 ms、明細 575 ms。收斂後同項 1,368、310、181 ms。冷讀為工作程序首次查詢，未清主機快取。

## 換版與回退

- pre110/verified.json 驗證 133,570 份文件、230,207 份封存 payload、schema 16。主庫使用唯讀 SQLite backup，外部封存以已驗證快照為種子，核對身分、增量雜湊、全部主庫引用、quick_check、foreign_key_check 和兩份檔案 SHA-256。該時間點以後的寫入保留在正式庫。資料庫快照只供災損復原。
- manifest.json 將 before/ 的五份原件帶回指紋運算，完整對應 r1 PID 40704 的 a9c3a3cb…；其餘檔案沿用工作中的基線。switch.json 記錄台北 14:15:47，既有 Tray 14764 下採集零、無讀取排隊，Gateway 43971 回原有匿名健康探測的預期拒絕且程序一致。讓同一 Tray 載入 50948。owner.json、owner-after.json、pre.json、post.json、restartSeconds.txt 保留身分與時間。12.88 秒內讀回新版，未操作其他服務。
- 載入來源指紋 4eb8ed0041ece9b874db9894d9b84206ecd47a915fc04a41e4ed58d87659f058，共 122 檔。應用程式仍為 1.4.0，分類為 1.1.0。discovery.json 記錄 initialize、tools/list、tools/call atlas_topics，48、32、31 ms，工具 26。during.json 在 activeVersion 1.0.1 仍可查全庫、事件、線索與多頁。GDACS 首位元 2,413 ms、全庫首頁 2,603 ms、全庫關鍵字 21,435 ms。該慢查已成功，仍接近 24 秒上限。冷快取、索引重建與並行負載無法完全分離。
- 需要回退時先在最新一致副本重新核對 manifest 與本輪後續異動，只套回舊規則時使用 before/atlasTopics.js、相容的查詢契約與原本 installProjection，保留新快照欄位與已寫入資料。完整程式回退則依 manifest 逐檔比對五份原件，避免覆蓋後續工作。先在副本重開及驗證，確認舊版讀取、關注、後續資料及修訂歷史，再依授權使用原 Tray。全程維持主庫、外部封存及其綁定。既有 114 ID 相容，回退後新增的 8 個 ID 無舊版資料，相關關注原樣保存。勿直接覆蓋資料庫。未在正式庫執行回退。

## 正式收斂

- 14:23:47.934 切換，monitor.jsonl 在 14:23:50 觀測 133,594、pending 0、errors 0。ready.json 的 21 項 REST 與 MCP 皆 200，首頁 794 ms、GDACS 197 ms、加主題 174 ms、第二頁 169 ms、詳情 237 ms、全庫 q 1,593 ms。事件 20,806、線索 102,074，兩頁全庫 60 個唯一 ID，GDACS 兩頁共 4 個，與 MCP 一致。總統大選、預算赤字、Gemini 保留 7、1、36。
- formal-integrity.json 主庫與投影 133,597、缺失與重複 0、內容雜湊不符 0、分類和對象、claim 連結 191,685、3,407、4,465，無缺少或多餘。formal-comparison.json 與 formal-changes.jsonl 完整重播 133,597 個結果均相同，未分類 26,961。正式級驗收的原始資料與名稱、雜湊等保留於私有目錄。
- 新版 GDACS HTTP 200 真實重採，100 筆相同 ID、100 份新封存引用和舊封存引用，雜湊一致，無無效標籤。history.json 顯示快照原始引用、文件與舊版記錄無缺，first_seen_at 無變，原有關注前後相同。settled.json 在 14:24:57 累計 133,601 份，新寫入 15/15、到期和執行中皆 0。採集 72 success、Yahoo 台灣國際兩次 partial。finalReaderHealth.json 完成 77 次，busy、timeout、cancelled 均零。
- 後續稽核確認股臨會、董監改選、Yahoo 美股單數 stock 與企業財季及合併報表仍有缺口。1.1.0 以上收據凍結留作 1.1.1 對照。
