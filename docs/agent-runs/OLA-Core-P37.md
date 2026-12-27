# OLA-CORE-1227 r1 · AC3 與 AC7

基線 `main fb74872`。依 [R4](OLA-Reader-R4-Contract.md) 與[技術債](OLA-Capacity-Technical-Debt.md) 分工。正式庫、原始封存只讀。以下套用、復原、REST 和 MCP 均為隔離驗收。P8 整合者負責 release、正式備份、停寫、換版及實際 Gateway 驗收。

## 交給 P8 的入口

新增必要 release 路徑為 [scripts/repair-gdacs-p37.mjs](../../scripts/repair-gdacs-p37.mjs)，已核對整合者納入 `scripts/lib/release-source.mjs` 的 requiredEntries。其餘產品修改在既有模組，沒有新 worker、依賴或環境變數。回歸檔為 [test/ola-core-p37.test.js](../../test/ola-core-p37.test.js)。

從 OLA 根目錄執行。以下以既有資料庫位置為例。正式套用前先核對實際檔案、原庫及封存綁定，取得可用的換版前備份，在唯一寫入者停止且未開放讀取的窗口操作。使用與待啟動版本相同的 Node 及程式。不要讓新舊 worker 同時開庫。

~~~powershell
$db = (Resolve-Path -LiteralPath './data/db/atlas.sqlite').Path
node scripts/repair-gdacs-p37.mjs check $db
node scripts/repair-gdacs-p37.mjs apply $db
node scripts/repair-gdacs-p37.mjs check $db
~~~

逐步確認退出碼 0 才往下。check 使用唯讀連線與一致讀取交易。apply 開啟既有 writer，會依該版正常安裝 schema 和投影。第一行 JSON 的 run 是本次變更收據，保存非空值。文件和事件同一個 store.transaction，`gdacs_repair_p37` 保留每項 prior、after_hash、applied_at、restored_at。run=null 表示該次無需修改，不能替換先前收據。若提交後輸出中斷，可從本表依 run、applied_at、kind 查件數核對，不用猜測批次。第二行是原 rebuildBatch 排空後的狀態，確認 remaining=0、ready=true、lastError=null。已提交但排空中斷，可用同版重跑 apply 從原佇列繼續。最後 check 預期 documents=0、events=0。scanned 計歷史候選，不會降到零。

### 回復

在上述窗口內，用本版程式及原非空 run 操作。不要在還原後重跑新版 apply。

~~~powershell
$run = Read-Host '輸入 apply 收據中的非空 run UUID'
node scripts/repair-gdacs-p37.mjs restore $db $run
~~~

使用 apply 第一行 JSON 的 UUID。逐筆核對文件來源批次、raw ID、內容、時間、metadata 及事件地點、支持文件、現有相關性雜湊。遇後續修訂或缺件整批停止，勿強制覆寫。復原原始 tags_json、raw_metadata_json 和 Event 相關性，保留收據與 Story 更動紀錄，重複 restore 原批次不再寫回。回復時另外排入地區和分類候選、撤除規則 37 標記。queued 只計額外新增的工作，不含文件 trigger 已入列者。**直接切回先前版本，由先前版本的投影器排空 topic_changes 後才開放讀取**。讀回舊版樣本、剩餘數和外鍵。若有其他 schema 改動或需完整回復歷史與稽核狀態，走整合者的整套備份復原流程。收據僅處理此批 GDACS 修復。

## AC3　國家證據與查詢

- 正式樣本 `doc:gdacs-events:de63d536ae46ae0f81f5e94c`，TC:1001343。唯讀原封存 `raw:ca7a680062e92de86dfc3426` 無截斷，主 iso3=MHL，affectedcountries[0] 為 JP/JPN/Japan。舊文件 location.country_code 為 null，affected_countries 原陣列完整。原讀端只認含 impact、country_code、evidence_ref 的標準資料。
- [atlasPromotion](../../src/atlasPromotion.js) 與 [readerGeo](../../src/documents/readerGeo.js) 共用驗證。只有 GDACS 的受影響陣列可由有效 ISO 對應取得直接證據，保留原陣列位置及文件、來源 ID。同文件同國重複時採第一個有效位置。混淆 ISO、名稱、來源地、語言或單純來源相關性不能充作影響。明確間接要有 indirect 及有效引用，直接證據按國家與上層地區各自優先。既有庫若沒有間接證據，related 仍可能為零。
- [災害介接](../../src/atlasAdaptersHazards.js) 與影響判定共用 249 組 ISO 對照。新稿保存 primary_iso3，受影響陣列納入修訂雜湊。新 TC 主地 MH/OCEANIA 與受影響 JP/ASIA 分開。舊稿原本缺失的事件地保留未知，未從舊 tags 或國名倒推；復原不需要重寫原封存。既有野火多國衝突防護保留。
- Reader 由原投影從文件取證。Event 修復只取 supports=1 的文件，沿 deriveRegionalRelevance 和 store.replaceEventRegionalRelevance 寫回。舊 [Store](../../src/atlasStore.js) 在 16,000 字元後把 evidence 陣列替換成截斷物件，導致 SQL 與明細都找不到證據。現完整保存 JSON 陣列，按區域用 Set 去重。未改查詢端、權限或事件分組。
- 固定查詢 `reader=true&sources=gdacs-events&from=2026-10-24T22:00:00.000Z&to=2026-10-24T22:00:01.000Z` 在隔離切片全球/JP 從 1/0 到 1/1，ASIA=1。獨立測試以同一時間窗比對 REST timeline 與 MCP atlas_timeline，JP 含或不含關聯均 1，ASIA 1，TW 0。驗證新稿、跨國、移除、間接、來源支持、直接優先及舊 events japan_focus/region_match=direct 與 atlas.latest。
- 實際最大同國集合 783 筆，切片 evidence_json 最長 140,158 字元。合成 783 筆獨立文件測試保留 783 項、143,178 字元，修復加投影約 517 ms。單事件 MCP 回應 atlas_timeline 412,031 bytes、atlas.latest 690,083 bytes，包含 text 和 structuredContent。大頁可能更大，外部 Host 限制待驗，未截斷證據。

## AC7　標籤與分類

- 唯讀盤點 GDACS 5,565 筆，錯誤標籤 4,692 筆，含 WF 3,260、EQ 1,265、FL 129、TC 27、DR 8、VO 3。修復限定舊文件，僅移除兩份標籤陣列中的完整 [object Object] 哨兵。保留 raw_fetch、來源時間、文件身分與其他標籤。原投影器不寫 documents。
- 本次 no_rule_match 快照 6,687，較任務基線多 1。Yahoo 台股 3,617、BBC 1,642、GDELT 544。抽查有價證券 250、使用權資產 223、受邀參加 264 個標題字串出現次數，可能重疊。以 [atlasTopics](../../src/atlasTopics.js) 的既有 122 細項補未命中標題，保留 field、reason，券商論壇邀請只標 announced。以 [readerCategories](../../src/documents/readerCategories.js) 補九類導覽。使用權資產不推論資本支出，衍生商品不推論期貨，臨床試驗不推論論文，單純澄清、泛稱 attack、測試通知不強配。學校受邀參加永續發展研討會保留 society.student，排除 company.briefing。
- [readerIndex](../../src/documents/readerIndex.js) 在現行 1.2.0 交易內以 reader_rules 37 一次排入 GDACS 與符合新判斷的歷史未分類候選，含 insufficient_detail。保留 pending prior、現有 target、快照與續頁機制。既有 projection.js 已讀 affected_countries 且追蹤變更，無需另設投影或改 timeline.js。新規則不自動套用文件修復。
- 切片 no_rule_match 6,687 → 6,311，新增 376 筆細項。company.briefing 158、company.finance 134、company.people 51、world.defense 13、world.conflict 5、hazard.flood 4、hazard.pollution 8、society.safety 3。該集合九類全空由 5,639 降至 4,913。命中數非人工精準度，未將全部未知強制分類。

## 隔離證據與限制

ProjectTestTemp 和 verificationRoot 下的選取切片 12,282 份文件、923 個事件、5,595 條支持或關聯記錄，取既有投影、來源、事件地點及相關性；省略 raw 和採集批次實體，切片的兩個 lineage FK 置空。另有獨立 CLI 測試以原採集流程保存 fixture raw 並逐值比對。正式檔案未寫入。

- 安裝兩次 remaining 同為 6,432，41 批約 2.15 秒。apply 4,692 文件、646 事件約 2.15 秒，追加 30 批約 0.98 秒。重跑為 0/0。量測僅適用該切片，未代表正式整庫耗時。
- restore 4,692/646，另排 1,740 筆。隔離載入 fb74872 原投影及相關模組，41 批後指定文件 direct 回到空，未命中 6,687、九類空白 5,639，外鍵異常 0，quick_check=ok。測試亦驗證更新後拒絕舊收據。
- 局部回歸 11 檔 90 項通過，0 失敗、0 跳過，退出碼 0。含 P37、reader-geo、reader-r4、reader-p4、gdacs-hazards-r2、g2-classification-contract、topics-r3、topics-p16-r2、topics-p16、projection-p16、measure-topics。架構檢查 196 模組、531 匯入、3 worker URL、23 靜態資產通過。乾淨重建、正式採集與載入、外部 Gateway 和 Host 由整合者驗收。
