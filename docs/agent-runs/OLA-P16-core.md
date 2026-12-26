# OLA-20261226-P16 r1 CORE 驗收

本次範圍為新計畫 P1 至 P6。來源定義由 SOURCES 提供。WEB 持有網站與其發版。未動 OMI、Tunnel、Bridge、CC 或交易，未 commit、push。所有時間以收據中的 UTC 為準。以下檔名均相對於本機私有驗收目錄 `C:/work/engineering/Open Intel Atlas/verification/OLA-20261226-P16-r1`。不將原始備份、個人關注內容或服務憑證加入 Git。

## 基線與回退

- 原正式指紋取自 pre.json，與含本機 WIP 的 baseline.tar 內容核對。manifest4.json 逐檔列出 src、scripts、public 的前後 SHA-256。測試與契約另列。核對單一 8790 所有者和既有 Tray，不另啟服務。
- pre16/verified.json 記錄 schema 15 的 131,615 份文件、229,820 份 payload。preHotfix/verified.json 記錄 schema 16 的 132,651 份文件、229,863 份 payload。兩組主庫使用 SQLite 一致快照，配對驗證外部封存身分與全部引用、增量雜湊、quick_check、foreign_key_check。editions/digest.txt 記錄 4 份晨報快照。備份不是執行目錄。
- 正常回退保留現行主庫、外部封存及綁定、個人設定與異動序列。若新分類有問題，保留本版投影遷移及歷史邏輯，套回 r1-first.tar 的 1.0.0 分類規則與版本，先在最新配對副本重演，使用 installProjection 的既有目標切換及分批續跑，追平後才更換 activeVersion。若只需退回舊查詢，保留 schema 16 和現行寫入，還原前版讀取契約。不得將舊主庫覆蓋到正式庫。oldReader.json 為舊讀取版對新版副本的讀取，rollback-results.txt 有 V1 改稿、V2、回切 V1 與再開確認。
- 初次載入遇 WAL 恢復鎖，53 次採集未能讀取封存。已將寫入者的封存綁定檢查前置、未就緒排程保留 due、不取 lease。後續載入以無交易的唯讀連線跨重啟，避開冷開競爭。queue6.json 的 unrecovered 已空。冷啟動延遲風險仍存在。

## 行為與證據

- AC1 使用原 newsroom、daily 選擇邏輯，去掉預切。verify4.txt 有 408 筆候選、跨三天停機、部分頁重開、自動續跑、最新頁斷錨、GDELT 飽和後段、零結果與真正缺頁。正式 GDELT 從 12/17 02:28:30.376Z 開始，連續完整水位不越過 429。只提供最新快照的來源不宣稱全史完整。
- AC2 first.log、resume.log、--interrupt.txt、--resume.txt、upgrade4.txt 驗證原時間欄位雜湊、12,000 斷點及重跑。synthetic.json 有額外插入與修訂。monitor2.jsonl 顯示正式 1.0.1 經重啟從 78,720 續跑，05:18:19.075Z 切換，133,493 份，未處理及錯誤均零。新寫入仍由同一排程 owner 處理。
- AC3 watch3.json 記錄驗收用單項建立、跨 55492 至 42296 重啟讀回、查詢 214 筆、修改及刪除。其他設定前後雜湊一致。discovery.json 為 2025-11-25 端點初始化與三個新工具完整 schema。live3.json 為 2026-07-28 真實 REST / MCP，3 頁各 10 筆 id 一致，明細、事件、公司、總經、晨報與異動已讀回。ChatGPT 自行更新工具清單另計。
- AC4 sources3.json 顯示 30 個定義、29 個啟用源最新結果全成功。1,997 個來源與文件組合，1,841 個新來源直接持有的文件，全部已連結 raw 和投影，正文或摘要 0。差額包括既有來源持有及跨頻道去重。openai-usage-help 依權利停用。來源組探測細節另見 OLA-P16-sources.md。
- 採集 HTTP 與同步 SQLite 寫入隔離，保留逾時、重試、429、大小及權利。priority.jsonl、queue4.json 為六源重試及 200 回應。原收集器三個槽位，舊稿重評與寫回仍會占用。觀察到超過 170 秒停頓，未能歸因於單一 SQL。verify4.txt 有 HTTP 模擬停頓、真逾時、斷線與不重送。
- 讀取共用 4 個可重用程序，等待最多 16 件，含等待的時限維持 24 秒。每筆重新開始唯讀快照與使用權限，結束時解除交易。取消或逾時只終止該程序。舊讀取器在併發時出現 503、504 和 17.2 秒首位元，latency3.jsonl 保留原狀。burstCopy.json 為 133,511 份正式規模配對副本兩輪各 13 路首頁、MCP、第二頁同時讀取。verify4.txt 為完整回歸 423/423，零略過，語法 249 檔，架構 173 模組與 444 本機匯入。

## 最終正式收據，台北 13:27–13:28

- WEB 可依 [契約](OLA-P16-contract.md) 發版。owner4.json 及 readers4.ok 確認既有 Tray 與切換前無進行中採集。post4.json 為 PID 40704、122 檔、SHA-256 a9c3a3cbf8d35e56bc5c6b46559708466eecf3a4ca5334e70745a2eb98a9dc66，與 smoke4.json 相符。四次載入依序為 schema 16、分類與 HTTP、索引及補窗、讀取並發。觀測到的恢復上界約 91.5、35.4、66.8、12.7 秒。舊讀取器按需載入 worker，原地換版過渡期間也曾觀察 503、504。最終使用同版程序重新驗證。
- discovery4.json 記錄正式 initialize、tools/list、tools/call atlas_topics 的 200 與 72、23、31 ms。26 個工具含 atlas_topics、atlas_timeline、atlas_timeline_detail 及完整 schema。live4.json 記錄 REST 與 MCP 科技來源 41/41 recovery 一致，3 頁共 30 個唯一 ID，權利與事件合併後 all 122,807、events 20,791。政治 1,185、科技 416、金融 936、防災 46 個候選。政策文件 871，400 外 3 筆關鍵詞命中。omi4.json 為 OMI 現有消費器 8/8 available。
- burstLive.json 正式兩輪各 13 路，耗時 3,147 和 5,169 ms，Retro 首位元 542 和 2,796 ms，26/26 成功。health4.json 記錄 79 次隔離讀取，4 個子程序、busy / timeout / cancelled 全零。connector4.json 記錄本工作階段 ChatGPT 連接器仍列 23 工具，既有工具查詢 Codex、Gemini、Claude 各 1,123、1,595、1,865 ms。assertions.json 將其 Gemini 首四個 ID 對回轉述時間 12/24、12/05、12/01、11/26，published_at 全空。
- samples4.json 對回 133,521 份文件，投影同數，待處理 0、hash 不符 0、114 個 ID 有資料、無細項 48,521 份。基線 132,764 中 132,754 仍在當前投影，10 份已進修訂歷史。兩來源 status 未分類為零。Bun 1.5 僅 ai.model 和 ai.coding。湖口廠 8 筆、易斯達 1 筆，債券額度 7 筆與 ai.usage 交集為 0。暫無符合 upcoming 的正式樣本，明確使用測試資料驗證同日及跨日。
- 同一收據 details 保留韓聯社 AKR20261224141551053 學生總會與行進計畫為 announced，無實際行進證明。Claude 假期促銷有 4 條條件，active=true，手動重置 3 條，active=false。Antigravity 12/24 是二手公告，適用 google.antigravity，不推及 Gemini 全產品。Codex 保留兩個 claim，後一筆 deadlineAt 為 12/27 00:00Z。兩篇原貼未核實。湖口廠尚無完整多事件證據鏈。
- sources4.json 為最新 29/29 success，2,006 個來源與文件組合，1,844 份由新源直接持有，1,844 份已分類建索引且有 raw 引用，無摘要或正文。final.json 05:27:57Z 到期 0、進行中 0、舊封存失敗仍未成功 0。啟用源 123 success、2 failed、2 partial、1 rate_limited。兩個 BEA GDP 入口自 12/25 即為 URL 身分不符，保留原驗證。主計總處與 Yahoo 台灣國際為 partial。GDELT 尚欠 12/17 起的區間。新源 29 個都屬快照缺口未知，逐源原因及數量見 assertions.json。不可推斷無漏窗、全網召回率、使用者符合優惠或網站已完成驗收。
- 正式大事件明細曾回 15,006 筆 eventChanges。未裁切證據，長歷史的回應容量仍需留意。4 個讀取程序各有 32 MiB SQLite 快取上限設定，持續超過佇列上限仍可能過載。

## 改動定位

- 採集與恢復在 atlasCollector、atlasRecovery、atlasCollectionWorker、atlasHttp、atlasHttpWorker、externalRawArchive、atlasAdaptersHazards、atlasAdaptersPolitics、atlasSourceRegistry。共用儲存與分類在 atlasStore、atlasSchema、atlasClassification、atlasTopics、atlasReprocess、documents/normalize、documents/projection、documents/timeline、newsroom/daily。
- 契約與讀取在 atlasApi、atlasCapabilities、atlasMcp、atlasQueryState、atlasReadTimings、atlasServer、atlasSearchReader、atlasSearchWorker。SOURCES 的七個檔案位於 src/sources/expanded。腳本為 release-source、verify-p16-copy、rollback-raw-archive、stage-external-raw。
- 主測試為 p1-recovery、p1-http-worker、p16-search、perf-timeline、projection-p16、projection-p16-announcement、timeline-p16、topics-p16、search-reader、backend-v1 與 schema 版本相容測試。來源測試由 SOURCES 維護。契約及架構文件為 OLA-P16-contract.md、ExternalInterfaces.md。

## 使用者端補驗與單項清理

- 使用者回報台北 13:19 的 ChatGPT 新驗收工作階段看見 26 項，已成功呼叫 atlas_topics、atlas_timeline、atlas_timeline_detail，兩頁 12 筆無重複。舊工作階段仍為 23 項。此為使用者端實測回報，與 connector4.json 的舊工作階段分列。
- 使用者回報台北 13:27 後 Edge 已驗證同一關注項跨重啟、跨分頁與首頁顯示，40/40 唯一，三家資料皆可見。
- 台北 13:31:11，CORE 沿用私有 /api/v1/watches，以指定名稱和 filters.q 逐字比對。唯一命中且連續兩讀一致，僅對該 ID 發出一次 DELETE。第三次讀回原 ID 和相符項皆消失，筆數差為 −1。其餘項目連同順序及全部欄位逐項比對一致，四次 HTTP 均為 200。edge-cleanup.json 僅存判定與時序，不記錄個人內容、識別碼或清單。補驗期間未重啟服務。
