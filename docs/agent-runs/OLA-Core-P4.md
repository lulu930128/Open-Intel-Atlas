# OLA-CORE-1227 r1 · P4 讀取效能

2026-12-27，REP 1.1 L2。基線 `fb748720a2d7d59cd0d096be710c6436bcf36c76`。本輪只有原始碼和隔離驗證。未更動正式庫、重啟、換版或發布。正式 GET 的 7,464／953 ms、最慢 10,993 ms 及 worker maxWait 6 ms 是交辦觀測值。以下實測不含網路、佇列、HTTP 和 Gateway。

## 決策與查詢計畫

- [timeline.js](../../src/documents/timeline.js) 沿用同一份 reader_rows 和 R4 游標。首頁精確計數與 epoch／待編修集合變動時仍掃完整匹配集合，依 sort_at、document_id 降冪比對每筆 revision 和 event_id。有序指紋包含落選證據。穩定續頁沿用舊上界和讀取時間。保留既有來源、權限、未來時間、焦點、事件狀態與所有篩選。保留 P126 coverage。
- [readerIndex.js](../../src/documents/readerIndex.js) 僅在原安裝交易增加已發布事件的部分索引 reader_event_visibility，由原 writer 維護。計畫從 sqlite_autoindex_events_1 再回 events 讀狀態，改為 SEARCH ev USING COVERING INDEX reader_event_visibility。舊庫無索引時仍走原判斷。reader 不執行 DDL。未更動 P3 的地區或投影校正。
- 七組純 topics／groups 從 json_each 的關注位置和主題進 topic_by_id，再經 reader_document，逐組 count(DISTINCT coalesce(event_id,document_id))。暫停與空集合為 0。複合式或全域文字條件沿同一套 expression，以 FILTER 分別取交集。聯集完整計數走 reader_document，取頁保留時間主鍵與 reader_event。曾強制取頁也走 reader_document，續頁升至 31 ms，已撤掉該提示。
- 搜尋舊計畫在聚合、取頁與事件代表子查詢重複展開 SCAN d。現在首頁與重驗依序讀取匹配列，一次完成去重、計數、頁面及相同格式的 SHA-256。每條文字條件各自比對完整欄位。穩定續頁若 ready 且總數至少為 processed 的 1/32，改以主鍵游標和 documents.id 逐筆 EXISTS，稀疏命中仍用順序掃描。這是選擇存取方式的估計，沒有最大候選筆數。區域性長空窗可能增加逐筆讀取。沒有常駐快取或新增寫入者。

## 同樣本比較

原料為本機 R4 離線 upgrade.db。先唯讀選取查詢涉及的 14 張表與相關索引，未帶出原始封存綁定。135,483 筆 reader_rows，31,867 筆有事件，21,106 個相異事件，七組既存關注。以獨立樣本的驗證備份加上唯一採用的新索引。固定 2026-12-27T05:10:00.000Z、personal_noncommercial、limit 30、SQLite 32 MiB，每次 BEGIN／ROLLBACK。基線查詢取自上述提交的 conditions 起至檔尾，使用同輪共同相依和 coverage 包裝。另用新碼讀原無索引樣本。三組各 22 次完整回應 SHA-256 逐項一致，含焦點、游標與計數。

每格為基線 → P4，單位 ms。首查為新 SQLite 連線，熱查取後續 3 次中位數。續頁取第二頁。重驗改動輸入游標的 epoch 強迫重算，再與正常第二頁完整比對。未清系統快取，未測物理磁碟冷開機或尾端百分位。

| 查詢 | 首查 | 熱查 | 續頁 | 重驗 |
| --- | ---: | ---: | ---: | ---: |
| 首頁 108,728 | 298 → 249 | 270 → 153 | 14 → 15 | 267 → 149 |
| 七組計數 | 631 → 71 | 519 → 37 | — | — |
| 聯集 4,308 | 131 → 62 | 101 → 35 | 18 → 18 | 99 → 26 |
| AI 17,463 | 2,388 → 1,341 | 2,382 → 1,287 | 1,064 → 17 | 2,224 → 1,345 |

七組依原 id 排序為 1,906、586、1,370、4,308、1,239、82、361。無新索引的新碼首查依表序 260、63、65、1,531 ms。首頁仍有完整聚合成本，首查聚合 246 → 191 ms。另啟獨立 Node 程序，在載入後以 Windows GetProcessIoCounters 於請求前後取 ReadTransferCount 差值。首查依表序 38.16 → 25.70、32.59 → 8.84、21.64 → 9.85、917.74 → 465.85 MiB。首頁第二次 35.23 → 0.01 MiB。此為程序 I/O，包含系統快取可滿足的讀取。

## 索引取捨

- 採用 reader_event_visibility，dbstat 1,888,256 bytes，獨立重建 52–55 ms。含同輪其他 reader 安裝的隔離交易 479 ms，再次執行四捨五入 0 ms。Tray 15 秒後切換狀態提示，run-atlas 的 5 秒為啟動閘門。未執行正式啟動，無法保證正式環境時間。
- 放棄 documents 上的 reader_text 運算式索引。計畫為 SCAN d USING COVERING INDEX reader_text，仍需掃描整個索引，140,107,776 bytes，單獨重建 2,700–2,963 ms，另一輪初建 3,200 ms。相同單次掃描演算法下 AI 熱查 1,378 → 636 ms。寫入測試用同一批 320 筆標題摘要重新正規化，獨立新庫，16 筆一批經 upsertDocument 及 rebuildBatch，交替有無索引各三次。末輪中位數新增 726 → 715 ms，未變重採 442 → 494 ms，改標題 760 → 824 ms。前兩輪未變重採 461 → 549、459 → 530 ms。考慮反覆重採成本、磁碟和啟動風險，只保留量測用 DDL。這是寫入路徑樣本，未測正式採集總吞吐。

## 回歸和重現

- [專屬測試](../../test/reader-p4.test.js) 覆蓋舊庫和有索引、純主題和混合關注、全域與個別 q／exclude、跨欄換行、內文、權限、排除、事件代表、落選證據編修前後 409、事件取消、密集與稀疏續頁。檔案型雙連線在每頁讀交易建立後，經 processSourceResult 和 rebuildBatch 提交一次重採與一筆晚到稿。24 輪讀完原 120 筆，順序無重漏，新查為 144。使用隔離輸入，無外部連線。
- 同輪 reader-*、projection-p16、projection-p16-announcement、p16-search、search-reader、timeline-p16、perf-timeline、ola-core-p126、ola-core-p37 測試末輪 66 通過，0 失敗／跳過，退出 0。早輪 P37 學校研討會分類反例已通知統籌，未改其分類或測試。架構檢查 196 模組、531 本機引用、3 worker、23 靜態資產通過。未跑全套或乾淨重建。
- 由 ProjectTestTemp.ps1 包住，從根目錄執行 `node scripts/profile-reader-p4.mjs <temp 下固定離線樣本>`。計畫及完整回應雜湊寫入此次 temp 子目錄。對無外部封存綁定且無 reader_text 的獨立樣本執行 `node scripts/profile-reader-index-p4.mjs <樣本>`，只在新驗證副本和新庫測試。可對具候選索引的副本用前一命令附加 `--text-candidate`。若其他規則觸發重排，應先核對兩份樣本之投影狀態。原始量測與個人資料不放入 Git。
- 本次三組比較暫存於 `temp/run-7824235cb1bd4fa6ab600b7dc80c4fe7/`，依序為 reader-p4-TLz16D、reader-p4-c9V81I、reader-p4-rXZRGz 下的 profile.json。暫存依共用政策清理。
