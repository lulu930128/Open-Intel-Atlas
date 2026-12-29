# AI Reader P3、P4 證據與回復

## 固定原稿回查

以唯讀連線在舊庫取 reader_rows 1.2.0，sort_at 範圍為 2026-12-28T16:00:00Z 至 2026-12-29T02:40:00Z（不含終點），categories 包含完整 ai。依 document_id 讀 documents 原始標題及 topic_projection.topics_json。韓聯社 international 5、local 13、politics 2、society 14。Yahoo US 17。51 筆都有 raw_fetch_id，均無 summary、body_excerpt。本輪判讀僅到原始標題，未擷取全文或翻譯。這是規則開發樣本，無法代表日後召回率。

| 樣本 | 舊 ai.* topic 命中 | 核心／一般／未知 | KR 直接＋另有關聯 | US 直接＋另有關聯 |
| --- | ---: | ---: | ---: | ---: |
| 韓聯社 | 0/34 | 1／31／2 | 17＋1（原直接 7） | 3＋3（原直接 1） |
| Yahoo US | 2/17 | 1／15／1 | 0＋0 | 0＋16（原直接 0） |

以原標題分辨技術發布、機器學習研究、算力與社會應用。韓聯地方教育、就業、倫理、產業採用大量命中 AI 字樣，標題不足以證明模型或推論技術進展。一筆開發啟動列核心，兩筆短評保留未知。AI 專欄及官方 AI 來源可作來源級訊號，無獨立技術證據時保留一般或未知。Google Research 與 Ars 綜合科技欄不套此規則。Yahoo US 的 CUDA 推論稿列核心，股票評論列一般。Forget NVIDIA 一筆僅作對照，未列 US 關聯。出版國、來源範圍、股票市場、語言與 SEC CIK 均不單獨推導事件國。企業關聯採有地區對應的實名或明示國籍搭配事件動作，未涵蓋的公司、地名或省略主詞仍可能漏判。

## 契約

保留九大分類與原始 topic ID。細分只進 reader_rows.categories 和 reader_reports.reader_evidence，避免新標籤改變事件升格、舊主題追蹤與聲明。category 可選 ai_models、ai_agents、ai_research、ai_business、ai_infra、ai_governance、ai_society 及 ai_core、ai_general、ai_unknown。多標籤重疊，全部同時保留 ai，無充分細類線索的 ai 不強加細分。列表使用儲存的 aiLevel、aiEvidence、aiCategories、companyEvidence。publisherCountry 使用來源宣告與已知站點對應，無法判定回 null。directRegions 優先，includeRelated 才擴大至 relatedRegions。標題證據來自 NFKC 正規化文字。

## 1229 升級與退版

採原有寫入者。安裝投影時補可空欄位並登記 reader_repair，原始文件及 canonical topics 不變。常規 rebuildBatch 優先清原有 topic_changes，空檔再以同版 reader_rows 的 sort_at、document_id 遞減掃描。每批 160 列，僅重算候選。寫入與游標在同一交易內。未輪到的列仍可讀，升級中標籤會暫時新舊並存。改變既有列時舊游標依原 epoch 規則重新校驗。連續採集高峰會延後回補。離線 runner 依 remaining 或 readerRepairPending 續跑。唯讀進度查詢如下。

~~~sql
SELECT revision, direction, scanned, revisited, done, sort_at, document_id FROM reader_repair WHERE revision=1229;
SELECT count(*) FROM topic_changes;
~~~

退版需有正式操作授權及已核驗的舊模組。停止新來源寫入、依原 owner 排空 topic_changes，停用其他寫入者，核對既有庫與外部原件配對。保留既有備援與回復鏈。由同一離線維護 owner 在已開啟的原庫呼叫候選 projection.js 匯出的 repairAiReaderBatch(db,160,previousReaderWriter)。第三參數是基準包 readerIndex.js 的 readerWriter 函數本身。重複到回傳 done=1，核對 direction=rollback、reader_rules 不含 1229，核驗讀取後切回舊程式。中斷時以相同參數續跑，勿切換版本或並行啟動服務。新增欄表留存，舊程式可忽略。之後再安裝新程式時會重開升級。退版不刪除採集資料，其他來源和網站回退仍由各自 owner 處理。

## 隔離證據

候選樹 ProjectTestTemp，Node v24.14.1。reader-ai.test.js 3/3 通過，新增一項來源與事故回歸後，指定 OLA_TEST_PREVIOUS_READER 為 before/src/documents/readerIndex.js 的 file URL 後 4/4 通過。記憶體 SQLite，實際舊 writer 退版、模擬中斷、重入與再升級，驗證原修訂、外鍵、quick_check、清單與關注計數。reader-categories、reader-geo、reader-r346、reader-r15、ola-core-p37、compute-topics 合計 35/35 通過，零跳過。未在正式庫演練退版。
