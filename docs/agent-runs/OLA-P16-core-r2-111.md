# OLA-20261226-P16 r2 CORE 修補版 1.1.1

2026-12-26，時間為台北時間。前版收據保留在 [1.1.0 驗收](OLA-P16-core-r2.md)。以下各檔在本機私有目錄 `C:/work/engineering/Open Intel Atlas/verification/OLA-20261226-P16-r2-111`。以 release、formal 開頭的收據區分最終候選與正式資料。早期 fixed、final 及 copy-final 為排查用中間結果。

## 變更

- `src/atlasTopics.js` 沿用 classifyTopics 與既有 14 組 122 ID。局部判讀股東會、董監改選與稱謂，保留其他子句的政治選舉。Yahoo US 單數 stock 需要金融語境、公司稱呼與句型等依據，另排除備貨、庫存、食材、素材等。區分企業財測、業績及財年，僅遮罩報表欄位和財務片語中的「合併」。NCDR 疏散避難歸公共安全，未產生裁罰事件。
- `src/documents/projection.js` 和 `src/atlasCollectionWorker.js` 只在全量期暫用 192 MiB SQLite 頁快取目標、8192 頁自動 checkpoint。每 8 批檢查一次被讀取卡住的 WAL，積壓時仍有限退讓。每批 160 筆，沿用原 writer、觸發器、檢查點和切換程序，完成即恢復設定。
- 相關測試 `test/topics-p16-r2.test.js`、`test/projection-p16.test.js` 及既有 topics 測試。驗證工具 `scripts/compare-p16-topics.mjs`、`scripts/verify-p16-topics.mjs`。REST、MCP、事件狀態、訂閱與資料表介面不變。
- release-verify.txt 的 npm run verify 為 453/453，失敗和略過 0。release-copy.json 的 133,601 份副本在第 12,000 筆關閉重開續跑，81.9 秒啟用，重跑無重複。時間欄位雜湊相同，缺漏、重複、內容雜湊及三種連結差異均為零。

## 固定輸入比較

release.json、release-changes.jsonl 以 400095 為界，兩版共用相同投影輸入，重播 133,601 份均符合舊版，無缺 ID。1.1.0 到 1.1.1 有主題的文件從 106,636 增加至 108,346，空標 26,965 降至 25,255。新命中 1,710，擴充 622，減少部分標籤 15,779，換類 229，未變且有主題 90,006，無新增空標。新增 2,586 個連結，移除 16,007 個 company.deal 與 1 個 world.election。完整來源、語言、候選事件、文件種類、未命中原因及 ID 差異見上述檔案。

- release-audit.json 的 415 篇改選標題，治理 402 → 415，人事 390 → 415，政治 1 → 0，空標 11 → 0。伸興命中治理和人事。117 篇 SEC 董事選舉與 28 篇公司財年仍無政治或財政誤報。
- Yahoo US 標題以不分大小寫的單字邊界 stock 計 2,439 份，股票 547 → 2,439，空標 1,614 → 0。兩側空格口徑 2,035 份，股票 492 → 2,035，空標 1,293 → 0。此口徑與先前抽查數不同。每隔 79 筆保留一筆新增樣本。疑似庫存用語反查一筆 Moderna 的「Sold $220 Million in Stock」，為出售持股。Pan American Silver 和 Pfizer 均命中，無特例標題或公司名。
- 含合併營業、合併報表、合併損益或合併稅前且原列併購的 215 份，215 份皆含業績。213 份移除併購，保留嘉里大榮同一控制下企業合併和訊連取得控制力的重組。台塑化摘要的美國期中選舉仍命中。全庫另有大量 Yahoo 台股月營收摘要含「項目合併營業收入淨額」等財務欄名。移除併購按來源分別為 Yahoo 台股 15,779、上市 178、上櫃 49、Yahoo 台灣最新 1。
- 回看 1.0.1 升至 1.1.0 的 110 份轉空資料，這次恢復 82 份。合併報表等 44 份中 39 份業績、1 份財測，4 份關係人進貨比率仍空。財年 32 份中 4 份業績、4 份業績兼展望、1 份展望。23 份仍空，含 21 份聯邦公報和 General Mills 成本節約目標、Apple 財年評論。21 份疏散通知歸公共安全。13 份改選中 12 份公司治理與人事，1 份協會理事長改選仍空。未據此補造事件。

## 換版與回退

- pre111/verified.json 記載主庫與外部原始庫的配對、SHA-256、133,601 份文件、230,274 份 payload。manifest.json 逐檔對照舊執行指紋。14:38:13 確認採集與讀取空閒後只停止 8790 原 PID 50948，原單一 Tray 14764 自動拉起 PID 69008，12.38 秒確認。post.json 的 122 檔指紋為 `9b7c95043d69a1bc93b028be58c8728af3335de1970f621304cb663aeaf9265e`。未重啟其他服務。
- rollback.json 使用原版模組及 3,217 份副本資料，1.1.0 → 1.1.1，再新增與改稿後切回 1.1.0。切換中仍讀前一版，完成有 3,218 份唯一資料且雜湊相符。正式回退應先保存其後更動與最新主庫和封存配對，逐檔比對 manifest 後只回復 before 下的 atlasTopics.js、atlasCollectionWorker.js、projection.js 到各自原路徑，確認 1.1.0 指紋 `4eb8ed0041ece9b874db9894d9b84206ecd47a915fc04a41e4ed58d87659f058`。由原 Tray 載入，沿用最新資料庫與外部封存，等原機制追平。不得用較舊副本覆蓋線上新資料。未在正式庫執行回退。
- during.json 重建中讀 1.1.0，16 項 REST/MCP 均 200。首頁、GDACS、加分類、全文、第二頁、GDACS 詳情首位元分別為 1661、794、498、7865、675、1170 ms。GDACS 在切換前 14:37:50 由排程自然採集 100/100。未手動重派。

## 正式收斂與驗收

- ready.json 於 14:41:42.785 啟用 1.1.1，全量期 199.2 秒，前版驗收約 470 秒。兩次負載不同。monitor.jsonl 保留進度。settled.json 在 14:42:42 確認 133,620 份，待投影、錯誤、到期和執行中採集均 0。重啟後新增 6 份，6 份投影和雜湊都正確。1.1.0 仍保留 133,614 份。
- formal-integrity.json 的主庫與投影各 133,620 份，漏 ID、重複和內容雜湊不符皆 0。主題、對象、claim 連結 178,275、3,407、4,466，兩向比對差異 0。formal.json 的 loaded.identical 為 133,620，含命中依據及未命中原因。formal-changes.jsonl 逐文件記錄差異。正式輸入以兩版重播，1.1.0 空標 26,975，1.1.1 空標 25,265，覆蓋 79.81% → 81.09%。仍無主題的文件包含 11,316 份細節不足、3,728 份申報主題不明、1,982 份公告主題不明和 8,239 份無規則命中。
- 與副本快照比對有新增 19 份，另 2 份 CoinGecko、1 份 NWS 原文雜湊改變。changes-and-partial.json 已分開記錄。history.json 確認快照 ID、舊版修訂、原始引用無漏，首次收錄時間及個人關注均未變，claim 欄位差異 0。GDACS 最近三份封存摘要雜湊都與原始 payload 相符。正式野火 3,547/3,547。formal-audit.json 確認上述各樣本結果和固定副本相同。
- ready.json 的 21 項 REST/MCP 全部 200，首頁 690 ms、第二頁 627 ms、GDACS 184 ms、主題 159 ms、第二頁 155 ms、詳情 240 ms、全文 1,396 ms。全庫 122,903 項含 20,810 事件及 102,093 獨立線索。全庫兩頁 60 個及 GDACS 兩頁 4 個 ID 不重複。總統大選、預算赤字、Gemini 分別保留 7、1、36 筆。GDACS 有無 hazard.fire 都是 121 筆，REST 和 MCP 首兩頁與明細一致。
- discovery.json 的 initialize、tools/list、tools/call 回 200，耗時 47、24、30 ms。26 個工具，topics 上限 122，其他陣列仍 114。spot.json 逐一核對伸興、Pfizer、Pan American Silver、嘉里大榮、訊連、台塑化與中租，REST、MCP 明細和預期主題 7/7 相同。此處驗證本機正式 8790，Edge 與 ChatGPT 用戶端由監督端另驗。
- finalReaderHealth.json 記錄讀取完成 44 次，busy、timeout、cancelled 均 0，最大排隊 1,559 ms。重建期間單批最長 12,014 ms，有 24 次退讓，收斂後 WAL 待處理頁數 0。採集 32 次成功、Yahoo 台灣國際 1 次 partial，50 筆中 2 筆失敗。前版相同結果，未改採集路徑或宣稱來源完整。

## 重查

從專案根使用 ProjectTestTemp.ps1 的 Test 區塊執行。以私有目錄為 v，使用 `node --experimental-vm-modules scripts/compare-p16-topics.mjs data/db/atlas.sqlite "$v/before/atlasTopics.js" 400095` 唯讀重播當前資料，換成 pre111/verified.json 所列 original 路徑可固定輸入。執行 `node scripts/verify-p16-topics.mjs read` 比對線上資料庫與連結。副本模式須先將 original 複製為本次 PROJECT_TEST_TEMP 下的 working.sqlite，再執行 `node scripts/verify-p16-topics.mjs copy`。實際收錄持續增加，重新量測時須保留快照時間和游標。
