# OLA-CAP-20261226 r2 容量與復原

REP 1.1 L3。唯一實作 owner 為 OLA CORE。基線 main 360c8696，schema 16。監督端唯讀。工程驗收根為 C:/work/engineering/Open Intel Atlas/verification/OLA-CAP-20261226/。r2 已明確授權正式換版、停機遷移與驗收。先驗還原、隔離副本及回歸，僅沿原 Tray 切換。停寫後以最新資料建立可回退點，保留採集增量及個人資料。實際進度見 STATUS.md。

|階段|原責任模組與目標|證據與驗收|回退|
|---|---|---|---|
|P1|專案驗收庫與備份鏈盤點|逐路徑大小、引用、鎖與保留原因，核對 r3 原件和跨目錄 seed|全部保留|
|P2|backup-p16 及 verification-backup|可移動清冊、增量、缺件、錯 seed、重跑及中斷|保留原格式讀取與不可變原件|
|P3|pipeline、store、entities、evidence|無關 4560 筆重算為零，真正變更與撤銷、重啟可重現|保留完整重算入口|
|P4|tracking 與 recovery|6807 缺日、來源能力、無證據不重寫、到期及新證據喚醒|保留 partial 與歷史觀測|
|P5|解析及追蹤稽核|副本比對歷史鍵、FK、查詢及空間|失敗回滾，不刪證據|
|P6|documents 投影與歷史|分類回切、觀測時間、游標、關注不變|副本重建及舊版讀回|
|P7|既有來源狀態與維運文件|running 有成功、429、REST/MCP、輕量容量|舊契約保留|
|P8|既有驗證入口|同一可恢復副本量測前後、故障重跑及完整回歸|失敗棄置本次隔離產物，使用已驗原件|

反例包括將 latest_only 宣稱為歷史證明、只以成功覆蓋舊洞、裁掉仍供 as_of 使用的版本，以及直接刪除具有級聯外鍵的稽核列。r2 清理只限已證明被替代、無占用且完成還原對帳的測試暫存及驗證副本。C/E 歷史正式備份、原始資料、唯一證據與必要依賴保留。不得 commit 或 push。

## 正式驗收紀錄（台灣時間）

* 12/26 23:25:26 停寫，先從已落盤的最新主庫、保留的 pre111/raw.db 與 3,995 份新 payload 還原，驗證後才在副本搬移。23:40:11 由原 Tray 恢復。第二次只換程式，23:57:50 啟用 PID 57392，舊申報日規則拒絕的 11 窗全部重驗成功。兩次停寫 885.37 秒及 85.36 秒。各有 3 筆原排程租約中斷，保留舊 run 與 ProcessInterrupted，兩批均已有後續成功採集。
* P1、P2 的盤點與依賴見 inventory.json、restore.json、latest-restore.json、backup-tests.txt。r3 舊主庫與 pre111 raw 配對可還原，預演缺件、錯 seed、破損、碰撞、重跑、重定位。退役副本的重建清冊與 SHA-256 在 legacy/。保留 r2-111/pre111 與 r3/pre112 原配對。r3 的舊清冊仍需原絕對位置。C 槽 12/23 正式備份及 E 槽正式備份未變更。
* P3 隔離 4,560 筆未解 SEC，無關主檔 32 筆引發重算 0，相關更新 1、撤銷 1。正式相同批量範例 Apple 4,580→20、Intel 4,572→12，詳見 samples.json 與 progress-check.json 的 resolution_batches。實際工作量隨新採集改變，勿將不同總採集量的絕對解析數當成同輸入降幅。
* P4 的 6807 在 11/9 至 11/12 原缺口，已由 11 月完整公司清單核對原有 3 份，無重複新增，check-680531 為 no_change，參見 first-progress.json。3324 另有真實新增。406 查無且缺公司身分不宣稱補齊。每分鐘取樣見 throughput.jsonl。
* P5、P6 的 migration.json、audit.json、staged.json 記錄正式 12,112,335 解析、680,508 筆逐 seq 檢查、533,636 筆移至歷史、134,301 份文件、471,579 最後 raw rowid 和 7 筆關注。23 項對帳無差異，FK 無錯。切換前主檔 8,244,518,912 bytes，切換後 5,929,586,688 bytes。fault.json、repeat0/1.json、suite-final.log 驗證中斷、新舊重入、解碼、撤銷、版本回切與追溯。
* P7、P8 的 commit-profile.json 量到 100 次 ct_due 中位 1.68ms、p95 3.29ms。四類共 60 篇含提交的單篇中位 7.79–10.17ms，各類 p95 43.79–58.15ms。issuer-profile.json 由掃描來源改為公司與日期索引。驗收大量 I/O 時曾有 4 秒健康請求逾時。磁碟壓力下降且 OLA I/O 恢復 Normal 後，ltn-world 40 篇補抓由 172.679 秒降至 1.088 秒。filing-rule/daily.json 記錄 27 個 REST/MCP 請求全成功。suite-final.log 481 通過，無跳過。guard.json、filing-rule/launcher-test.json 驗證故障保護和啟動繼承。前兩次換版後在隔離環境驗證啟動器 I/O 分支。第三次已確認正式啟動器與 Node 皆為 Normal I/O，CPU 維持原等級。
* 回退先保全現庫與最新增量，沿原 Tray 回切已驗舊程式並維持最新主庫，詳見[維運](../guides/operations.md#ola-容量維護與中斷復原)。pre-cap、original-cutover.db 和共同 seed 均保留。上線後已有新採集，禁止直接以切換前 DB 覆蓋。最終運行版根據 proof-rule/final-runtime.json 的指紋核對，沒有新增 Git 提交。

## 12/27 最終月窗與容量對帳

00:29:13.793 由原 Tray 14764 → 58032 → 72436 載入 filing_rule 3。指紋 `ef4cfb2f75125f31a1c2b0c476d80c790fc5de1142e6e0d38a18cc7684b299bf`。10.82 秒、0 在途工作、0 殘留旗標，未換 DB。suite-proof.log 482/482，proof-rule/capacity.json 27/27 200，最慢 1,712ms，reader 無 busy 或 timeout。as_of 兩頁耗時 12、10ms，CoinGecko 63 修訂。00:29:44 的健康狀態統計為正常 126、停用 8、gdelt-doc 仍限流、ltn-latest 仍 partial，見 proof-rule/final-runtime.json。

> **口徑更正（2026-12-27 00:56:18，台灣時間）**　原記「無 stale」僅指上述健康狀態分組未列 stale，不能據此判定新鮮度沒有過期。Reviewer 於 00:56:18 讀取 MCP `atlas_sources_status`，啟用 128，`current` 127、`stale` 1。gdelt-doc 同時為 failed 與 stale，ltn-latest 為 degraded 但仍 current。兩軸分開統計，不能相加。P8 換版通過，來源與歷史證據仍有缺口，詳見[容量換版後技術債](OLA-Capacity-Technical-Debt.md)。

* 6949 的 15 筆月報與日報皆已存在，另 4 筆為同公告期間內逐日重刊。3489 的 1 筆月報另有 23 筆重刊。7767 主旨含角括號轉義。比對原發行人、申報、時間、SHA-256、日報完整行及公告內容，保留日報。6949 11/05 尾端截斷，該公司行位於截斷前。proof-rule/before.json、after.json 47 份文件全欄雜湊一致。3 個原始被拒工作保留，原排程重新驗證 20 筆，不新增、不覆寫。tracked.json 中 6949、7767、3489 分別為 check-683224、683225、683226，與 6807 的 check-680531 均有對應月窗證據及 no_change。
* final-proof.json 以切換前固定 2,662 項、6,328 項日、5,237 個來源公司日期計算，已證 4,236 日，含上市 3,023、上櫃 1,213。1,488 項原缺日全數有證，1,174 項仍有未證日期。615 日為 406 無身分，386 日為無整日證明能力。跨日另納入 12 日。總計 2,184 個公司月窗，1,774 已驗、410 缺身分，待派、未核、暫時失敗與在途均為 0。共 6,284 筆公告，新增上市 225、上櫃 95，既有 5,964，更新 0。C/E 逐筆核對 0 差異。
* 17 次每分鐘抽樣，歷史工作每分鐘 53–128，正常來源到期 0–1，ct_due 逾期 0。正式 ct_due generation 淨增 5,410，實寫 2,718 檢查。等長 809 秒前後，正常來源工作 22→118，檢查 2,671→1,135，解析 1,180→127。兩段來源組合不同。與原 4,560 筆未解輸入相關的重算 0。7 筆關注逐欄一致，文件與 active 投影各 134,662，排隊 0。
* inventory.json、inventory-final.json、space.json 與 retired-*.json 列出逐檔依賴、前後容量、清理證據。驗收根 126.197→48.832 GiB，專案 temp 31.347→0.644 GiB，E 歷史驗收區 40.583→7.324 GiB。計入新增回退與增量後三區淨減約 141.33 GiB，未另加本輪暫存或正式庫。原正式備份保留。6 個不可列舉的舊 npm 快取子路徑、未證明可取代的檔案與報告保留。
