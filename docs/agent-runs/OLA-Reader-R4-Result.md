# OLA-READER-20261227 R4 後端驗證紀錄

REP 1.1，台北時間 2026-12-27。基線 main d31a557 加已存在的容量與來源 WIP。唯一畫面準據 [R4 原稿](OLA-Reader-R4.html) 359657 bytes。[API 對接](OLA-Reader-R4-Contract.md)。保留個人 Gateway、採集寫入者、原 P16 入口、edition 和 OMI Gate。只交付 OLA 後端，未改網站。收據根目錄 `C:/work/engineering/Open Intel Atlas/verification/OLA-READER-20261227-R4/` 下稱 V。

## E2、E3 驗收

- 測試由 ProjectTestTemp.ps1 包住。npm run verify 通過 506，失敗及跳過皆 0，退出 0，見 V/suite.log。含 P16、版本遷移、來源權限、HTTP、MCP、事件重組、空收藏、無關注、暫停 UUID、只看未開啟、跨日、條件切換及 409。修前全暫停的部分索引在 SQLite 報 no query solution，空交集的全暫停 countsOnly 取不到 totals。修後先判空，65 筆全暫停分批不掃 matches。開文更新計數時續頁沿用起始 excludeIds，調整清單重開快照。
- HEAD 與工作區不同，npm run verify:source 如實報缺檔與差異。未操作原 Git index。用 temp 下的 GIT_INDEX_FILE、GIT_OBJECT_DIRECTORY，原 objects 作 alternate，read-tree HEAD 加目前 src scripts test public 後跑 npm run verify:staged，退出 0，347 檔，192 模組、512 匯入、3 workers、23 靜態資產通過。未做乾淨提交重建。
- V/checkpoint/verified.json 為 12:11:25 一致快照，schema 16、135483 documents、240765 payloads，保留參照的基底 seed、10491 筆差量與主庫。主庫 SHA256 99c423b47a16e285979250f7dcf1a9a7b2d1c31e2a1b0f32b22cc85fce941bc1。未把早於切換的快照當切換時的主庫。演練只在 temp 複本以 DatabaseSync 走 initializeAtlasSchema、projectionBudget、rebuildBatch，不連正式 raw。試跑全庫 quick_check ok、foreign_key_check 空。最終版批量 800 重建 96.82 秒，135483 reader_rows，117288 通過靜態展示資格，再做動態權限與事件篩選。關閉連線後另複製回退庫，使用 V/previous 真實前版 installProjection、rebuildBatch，47.32 秒回到 1.1.2 ready、零待辦、零錯誤，reader_rows quick_check ok、外鍵無異常。另輪前版讀回比對原快照七筆關注全欄、documents 數、原始綁定、舊版時間流總數 124722 與前五筆完全一致。
- V/traversal.json 為副本 100 筆／頁、personal_noncommercial、單一讀取交易、同機其他驗證並行的量測。首頁 108728 筆／555 個日期／1088 頁，首屏 217 ms、續頁 p95 59 ms。七關注聯集 4308 筆／361 日期／44 頁，首屏 168 ms、續頁 p95 60 ms。七筆批次計數 562 ms，獨立讀取。每頁檢查 id 不重複、累計加 remaining 等於首批 total、讀至 null。歐洲政治 176、美國政治 465 也翻至末端。這輪在最終 Jira 評分與全暫停批次修正前執行，未改排序與啟用聯集。稀疏歐洲政治續頁曾在 SQLite 把事件代表子查詢選為時間區間掃描，改走 reader_event 後 30 筆頁續翻 10–27 ms。
- 日期精度案例 USTR 12/22、12/23 原誤排 12/27，Gemini 跨年，日精度維持 publishedAt=null。無 location 的歐盟通膨、歐洲創投、俄羅斯飛彈與芬蘭領空、大雪與日本均可在副本歸組。標題詞表有限，間接需明示 impact 及 evidence_ref，缺證保留未知。
- 副本各類計數依 AI、科技、半導體、財經、政治、國際、社會、科學、災害順序，類別重疊。TW 355/2337/664/19914/891/479/1858/175/437；JP 34/111/44/235/42/61/27/7/86；US 292/743/249/1566/465/461/201/96/126；EUROPE 68/133/19/227/176/393/112/35/71。實際來源量偏台股，沒有按台股加權。
- 早期版把自主代理攻擊、跨國政府開源軟體淪陷、高盛年度報告、nano-code2video 與 Jira 同評 4。現前三篇一般稿為 1，後兩篇有具體工具與功能更新為 5，可辨版本與發布證據為 6。額度、週期未更新與超過 72 小時不選焦點。隔離 45 則新稿蓋過版本文仍能在 limit=1/30 選中，後頁可讀。報導內容由來源負責，焦點分數不代表核實。

## 換版與回退操作

1. 核對 V/manifest.json、8790 runtime 指紋與執行鏈。上一版 V/previous 與原服務指紋 ef4cfb2f75125f31a1c2b0c476d80c790fc5de1142e6e0d38a18cc7684b299bf 一致，包含既有 WIP。已提交的 Compute Hub 投影讀取輔助函式晚於原服務，保留於新 checkout，回退前另外保存目前 source。勿使用 git reset 或覆蓋他人 WIP。
2. 由已有授權的唯一整合者執行。先建立新收據目錄和一致備份，用 Python 3.12（含 psutil）在本次程序 PATH 前段。依 [維運](../guides/operations.md) 從根目錄用 ProjectTestTemp 包住 powershell.exe -NoProfile -File scripts/switch-capacity.ps1 -ReceiptDir 新收據目錄 -ExpectedPid 當前PID -ExpectedTray 原TrayPID -SeedDirectory 已核對備份目錄 -RuntimeOnly。manifest.json 的 old 為在跑的指紋、new 為候選指紋。遇占用先等待，禁止第二個 writer。確認 maintenance 旗標消失、唯一 listener、原啟動鏈與新指紋。舊 P16 固定版本驗收程式不適用本次。
3. 讀 GET /api/v1/topics 等 ready、activeVersion=version=1.2.0、remaining=0、lastError=null。重建期間 P16 繼續讀原 active，R4 回 503。中斷以相同版本正常重開可從 topic_changes 續跑。完成後用測試入口跑 node V/verify.mjs，核對當次 manifest、health、edition、MCP、續頁及權限，再從 source_runs 確認新採集。
4. 若需回退，先停用上游 R4 查詢並保留個人條件，檢查目前指紋與逐檔差異。用 V/previous 還原原服務相符的後端檔，將僅本版新增的 readerIndex、readerCategories、readerGeo 移到回退保存區。若有其他異動先協調，禁止覆蓋。核對前版指紋後照步驟 2 反向 runtime-only 切換。前版對同一現行庫重建 1.1.2，保留所有新資料與額外索引，確認 ready 後核對關注、首批、MCP、採集。新增 R4 條件前版不認得，回切期間保留且不呼叫這些個別條件。僅災難復原才在新位置用 scripts/backup-p16.py V/checkpoint --restore-pair 新空路徑驗證成對主庫及 raw，另行對帳切換後新增資料，不以舊備份覆蓋現場。


## 正式讀回 E4（OLA 本機，非網站驗收）

- 12:26:50 開始切換，0 筆執行中，未用 ResumeLeases。12:27:04.206 原 Tray 14764 → runner 77448 → Node 32536，唯一 127.0.0.1:8790，無 maintenance。V/pre.json、post.json、owner.json、switch.json、leases.json、restartSeconds.txt。服務 1.4.0，正式指紋 8afcc4c508bdd1e8f01c0539f913b0d17dab3cec09e58787e021933b91cdebf7。沿用主庫未替換。重建期間前版 Gemini 仍有 165 筆，R4 回 503。12:31:06.145 切換至投影 1.2.0，135514 筆、remaining=0、errors=0。V/rebuild.jsonl。
- V/live.json 為 12:35 完整讀回 63 次請求，ready、135526 筆，無需重試。首頁 108765、七組聯集 4308、單筆 1906、排除開啟 1 筆後 4307、收藏 3 筆分 3 頁。首頁 30 筆首屏 1203 ms（前一輪 366 ms），續頁 41–65 ms；聯集 208 ms、續頁 28–107 ms，180 筆跨 3 個日期。批次計數 657 ms。九類皆查首兩頁、歐洲 1383、歐洲政治 176 跨 73 日期共 6 頁至末端、亞洲 OR 日本 25781、美國政治 465。切換條件帶舊 cursor 回 400、個人未授權 403。MCP tools/list 26 項、atlas_timeline 歐洲首批與 REST 相同，續頁共 60 筆同一快照。edition 為 personal_newsroom_v1 共 15 則，仍是原 edition，不代替 R4 focus。
- limit 1 與 30 皆選到 Yahoo股市最新新聞「OpenAI發表GPT-Ada晶片設計模型 Anthropic同日推Claude Opus 5.6應戰」，理由「近期 AI 版本或官方功能更新」，可按 documentId 調閱。此為來源標題，未獨立核實發布內容。
- V/initial-samples.json 為正式讀回樣本，67 次自然採集成功、1161 items、14 新增。三則歐盟／歐洲新聞均在 EUROPE，交通大雪在 JP、ASIA。Gemini 前五則皆 day、publication_day、publishedAt=null。135526 筆 reader_rows 中，文件層 36279 筆直接證據、0 筆明示間接，間接僅有隔離驗證。九類順序同上，正式 TW 355/2337/664/19916/891/479/1858/175/438、JP 34/111/44/235/42/61/27/7/86、US 293/745/250/1569/465/461/201/96/125、EUROPE 68/133/19/227/176/393/112/35/71。

## 第二次修補的準備階段（歷史紀錄，切換結果見末節）

- 現役完整反例 doc:ltn-latest:a2ec53b32ee9b3f96839107b 的「日本武士」與「不畏寒流」導致 JP、hazards。兩輪驗收也分別在首頁續頁、分類續頁遇到 409，V/initial-live.json。第一版採全域 epoch 保守失效，事件證據重寫即可觸發。修補後保留版本與關注變更 409，僅在資料變動標記改變時按原上界比較有序 revision/event_id 指紋，實質未變的結果繼續 seek。若匹配成員實際改變仍須 409 重查。未修改來源、原 P16 topic 標籤或 OMI。
- 已核對 V/fix/src 為正式 8afcc4c5 原碼，V/candidate/src 為 fcb59dc534e155e56921a5059e3384659d5a05cdb181a299fd6bee04183aa645 修補候選。差異只有 src/documents 下 readerCategories.js、readerGeo.js、readerIndex.js、timeline.js。正式 PID 未重載，啟動指紋不保證未來另起的唯讀 worker 載入相同磁碟程式。新一輪正式驗收須重新讀回。
- 候選 npm run verify 507/507 通過，0 跳過、退出 0，V/fix/suite.log。副本貼近正式 135483 筆，首次安裝 reader_rules revision 2 只排入 130 筆（403 ms），維持 active=1.2.0 ready，受影響待更新文件短暫隱藏。原 worker 160 一批。市集修正 TW、ASIA、society；大阪市集因大雪停駛和日本大雪交通保留 JP、hazards。另測 epoch 移動但內容未變仍可翻頁、實質編修 409。副本回切原邏輯再套用，三次結果符合預期。副本 30 筆重測首頁 246 ms、七組 123 ms，續頁分別 10–22、10–16 ms。大量檔案 I/O 並行時曾出現首次 1887 ms、觸發重驗 1736 ms，未宣稱固定延遲。
- **當時等待網站統籌通知，已於下節完成**。續作先確認實例、指紋、主庫、排程、checkout 及無個人寫入。V/fix/manifest.json 已備妥，重核 old/new。沿上述 RuntimeOnly 步驟使用 V/fix 為 ReceiptDir、V/checkpoint 為 SeedDirectory。檢查仍為原 Tray、1.2.0 ready、remaining=0、reader_rules.revision=2，再以 ProjectTestTemp 跑 V/fix/verify.mjs 與 V/fix/sample.mjs，核對 63 請求、四個地區案例、完整市集反例、排程及上游網站。未授權前不重載。
- 只回退此次修補時，先以 owner 停寫並建一致備份。保存候選，使用候選 readerIndex.js 的 queueReaderCorrections(db) 在同一交易清除 reader_rules 的 revision=2 標記並重新入列（不直接改 reader_rows）。在 writer 重新開啟前還原 V/fix/src 中上述四檔，核對 8afcc4c5 完整指紋；由原 Tray 啟動第一版 R4，原 projection worker 依同版規則回補。副本已驗證還原原結果、七筆關注保留，再次套用修補成功。勿覆蓋其他 WIP 或用舊主庫替換新資料。

## 第二次正式切換與全鏈讀回 E4，2026-12-27 台北時間

網站統籌者確認已釋放發布鎖並授權本次重載。只執行 OLA，未動網站、Gateway、交易或其他 WIP。此節取代前節待切換狀態。V/fix 為本次收據目錄，原碼回退點為其中的 src，V/candidate 與新指紋一致。未提交、推送。

- 12:38:09.670 原 Tray 14764 沿 switch-capacity.ps1 -RuntimeOnly 開始切換，0 筆執行中，leases 為空。12:38:43.303 載入 fcb59dc534e155e56921a5059e3384659d5a05cdb181a299fd6bee04183aa645，服務 1.4.0，Tray 14764 → runner 9556 → Node 78448，原安裝身分，唯一 127.0.0.1:8790，無維護旗標。收據耗時 34.765 秒，重載期間實測曾拒絕連線。投影無換版或全庫重建。見 manifest、pre、post、switch、owner、leases 與 restartSeconds。
- before.json、after.json、comparison.json。正式符合規則 131 筆，比演練時多 doc:ltn-latest:a83f4208427eadf225d4bfc7。由 installReaderIndex 首次登記 reader_rules 2，queueReaderCorrections 經 topic_changes、原採集 worker 回補，沒有手動改業務資料。cursor 805360 → 805491，activeVersion=1.2.0、activatedAt=04:31:06.145Z 不變，切換前後 ready=true、remaining=0、errors=0。131 筆逐筆比對文件 ID 與 revision 不變，17 筆衍生欄位改變，其餘 114 筆維持。重新自文件核算分類、直接與關聯、展示資格、焦點分數，131/131 一致。七筆關注全欄雜湊、原始封存綁定與歷史筆數不變。
- result.json、samples.json。verify.mjs 與 sample.mjs 均退出 0。63 次正式請求含預期的未授權 403 與切換查詢 400，首頁、九類、單筆與全部關注、收藏、未開啟、跨日續頁及舊 P16 入口均通過。EUROPE 1383、EUROPE 政治 176 筆跨 73 日期到末頁、ASIA OR JP 25782、US 政治 465。三則歐洲指定標題命中。日精度 Gemini 前五筆無虛構時刻。間接地區正式仍為 0，不猜測。edition personal_newsroom_v1 於 12:38:53 更新，15 則。MCP 26 項工具，atlas_timeline 歐洲首批與 REST ID 順序一致、兩頁同一快照 60 筆。
- continuity.json。REST 和 MCP 明細都確認台中市集 doc:ltn-latest:a2ec53b32ee9b3f96839107b 只有 TW、ASIA 與 society。大雪衝擊日本陸空交通仍命中 JP、ASIA、society、hazards。首頁 limit 1、30 與 MCP 焦點均為 doc:yahoo-tw-latest:2e3e5294357c4233e6d96bb1，題名與上節相同。12:40:04 起五次自然採集成功，epoch 34062 → 34126、投影序列 805504 → 805505。固定條件的首頁和聯集各五頁 150 筆無重複，snapshot、total 與已讀加 remaining 均一致，聯集跨兩日，未收到多餘的 409。七筆批次排除一篇後僅兩筆各減一，其餘不變，單筆對帳一致。12:40:43 正式累計 29 次成功、610 項、14 新增，135546 筆投影、待辦及錯誤均為零。
- 延遲限制。首輪首頁 5649 ms、批次計數 4551 ms，聯集 268 ms。複測首頁 846 ms、兩組並行批次計數各 1061 ms、聯集 282 ms。採集期間首頁續頁 464/24/20/20 ms，聯集 338/211/184/19 ms。並行 health 20 ms、收尾 30 ms，ok、scheduler.enabled 均 true，讀取程序完成 122 次、無逾時取消或忙碌拒絕。未承諾固定首屏延遲。實測範圍止於正式 OLA REST、MCP、edition 與採集，未另驗網站或 Gateway。

## 整合驗收補記｜2026-12-27 台北時間

以上為 OLA 後端工作紀錄。下列補記涵蓋另外發布的私有站、Gateway 與登入後實測。公開展示庫未修改，未執行 Git commit 或 push。

- 正式入口 [OLA](https://lululab-site.vercel.app/workspace/ola)。12:36:53 正式別名指向 `dpl_8UfgtQxFLso6qeAdggVAhv96xpnM`。網站與 Gateway 以隔離候選發布，Gateway 啟動期間短暫中斷，原監督流程恢復後通過簽章探針。前端發布與回退記錄在 `C:/work/engineering/lululab-site/verification/ola-reader-r4/RELEASE.md`，隔離畫面及動效記錄在同目錄。
- 獨立核對私有路由 AtlasWorkspace → ReaderR4 → useReaderFeed → ola.timeline → OLA。總覽 NewsBrief 與閱讀頁使用同一個後端 focus。前端只處理呈現、游標與分頁內個人紀錄。讀取索引由既有投影產生，新聞與證據仍屬 OLA。未見在 Gateway 或網站另做新聞排序、把示例匯進正式結果或修改 OMI 升格資格。
- 27 頁建置完成，Gateway 61 項測試通過。隔離 Edge 使用 98 筆測試資料驗證空頁續接、重試、關注簽章與計數、焦點跨頁去重。桌機和手機截圖已核對。實測 B02 外框固定，內層縮至 0.94 再回 1，100/340 ms。兩列 Q-N04 420 ms，快切後左右位置和寬度誤差為零。抽查五種 hover 文字無底線。
- 登入後 Edge 正式實測。首頁焦點為模型與晶片設計報導，顯示媒體線索與主題示意圖。驗收初次續頁出現一次清單變更，重試後讀到 30、60、90 筆。實際滑鼠點擊新聞再用 Escape 返回，標題中心皆在 (880,312)。我的關注顯示 7 組 4308 則，逐組顯示未開啟數。從關注選歐洲，再回首頁選政治與政策，地區保留。正常捲到列尾後自動續接 30、60、90、120、150、176 筆，到 08/15 才顯示「已讀到最後一則」。未按載入更多或預選日期。驗收後已清除該分頁測試篩選。
- 最後獨立檢查正式 DB 與 MCP，台中市集為 TW、ASIA、society。日本大雪仍含 JP、ASIA、hazards。歐盟通膨含 EU、EUROPE、finance。MCP 顯示 1.2.0 ready，135554 筆已處理，剩餘和錯誤均零。資料持續增加，以上均為驗收當下值。

### 仍需留意

依事件或文件識別碼去重，不直接以標題合併不同來源。正式站曾同時出現自由時報與中央通訊社的故宮南院郵票展同題報導。七組個別數字可讀，合計未開啟數在未取得聯集時計為「—」。收藏、開啟紀錄與續讀保存在分頁 sessionStorage，跨裝置不共用。72 小時為焦點候選的設計取值，歷史時間流沒有這個限制。冷啟動延遲和間接地區樣本限制見上節。完整十萬筆翻頁為副本後端驗證，正式瀏覽器驗證範圍為上述 176 筆。建議可封版但保留已知技術債。
