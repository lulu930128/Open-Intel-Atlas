# OLA P1–P6 r3 後端收據（2026-12-26）

本地基線 `0e4cf24f77dbaa674305a931db40ee4bdcf268fa`。未推送。獨立驗收資料位於同專案 engineering 的 `verification/OLA-20261226-P16-r3/`，下列路徑均以此為根。DB、備份、個人資料及測試暫存不入版控。操作時間用台灣時間，資料窗口用 UTC。

## 採集對帳

`reconciliation.json` 由 `scripts/audit-p16-recovery.mjs` 唯讀產生。首次排程見 `scheduled.jsonl`，以 DB 終態為準，Yahoo 首次收據僅到 running。再採見 `doc-owner/scheduled.jsonl`，正式 REST、MCP 交叉驗證見 `doc-owner/consumer.json`。

- GDELT DOC 自 12/17 02:28:45.376Z 後至驗收，12 次 429、4 次無 HTTP 狀態失敗、1 次 HTTP 200 非預期回應。719 份原文件保留，本次新增及更新均 0。舊成功 12/16 23:43Z 觸及 40 筆，12/17 02:28Z 空集合。這兩次都不能當完整水位。首窗退回實際請求起點 12/15 23:43:05.740Z 至 12/16 00:13:05.740Z。最近區間掃完後接續 08/22 09:45:25.363Z 至首窗前的舊範圍。保留即時刷新、縮窗和獨立洞紀錄。未證明上游所有舊窗仍可取。[官方 DOC 說明](https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/) 與 [歷史搜尋說明](https://blog.gdeltproject.org/doc-2-0-updates-1-5-year-searching-and-updated-mobile-interface/)。`gdelt-history-check.json` 的四份 Events/GKG 檔雖可達，不能替代 ArtList。
- 12 月三次舊成功 duration 分別為 48,902、14,698、14,988 ms。起跑至 fetched_at 分別 29,086、13,299、14,955 ms，含排程取得租約後的準備、網路及可能重試，尚不含其後的入庫。scheduled_for_at 至 started_at 的等待排除在 duration 外。舊內層預設重試一次，舊紀錄無法拆分。舊 24 小時加抖動屬本地設定，無舊 Retry-After 證據。15:13:47 單次 15 秒逾時。新 DOC 45 秒由 HTTP worker 原樣採用，無第二層 15 秒計時，租約至少 180 秒。僅修正舊逾時且無提供者期限的同筆本機退避，保留完整 10 分鐘間距。15:25:11.983 原排程重試，13,648 ms 得 429，provider_retry_at 空，local_retry_at 16:28:00.992。保留 pending，完整和掃描水位皆空。後續依 429 最長 60 分鐘、一般失敗最長 30 分鐘加正抖動及較晚的供應商期限執行，未再手動打 DOC。
- [BEA](https://www.bea.gov/news/archive?title=GDP) 日曆及公報各累積 31、30 次 URL 身分不符。限定允許官方截短 URL 且核實 canonical、公告身分、表格及時間。日曆 2 筆新增 1，第三估 2026 Q2、Q3 各補 5 筆，已到期 5 份共 25/25 有相符 URL 與原始擷取。兩源重跑新增 0。
- 主計總處 20/20，歷來 111 次 partial 的三類警告以期間及原文逐一比對，三筆各一版，原始來源可追、scheduled_at 空、精確追蹤 0。重跑新增 0。
- Yahoo 台灣國際初查 648 批 892 次拒收，換版前累計 652 批 900 次。只留合格連結，拒收次數含重複。六日[影片索引](https://tw.news.yahoo.com/video-sitemap-index.xml) 897 個不同 loc 無法單獨證明國際 RSS 成員。只補當期 RSS 可核對網址與發布時間的 2 筆，均為線索。首輪 50 筆新增 2 更新 48，續兩輪各 0/50。舊拒收無法逐筆認定，見 `yahoo-before.json`、`yahoo-history/README.md`。後續保留可回補候選。
- 快照無完整歷史版次證明，保留 unknown。可核對結果另見 [契約](OLA-P16-contract.md#r3-採集與讀取) 的 snapshot 和 due_releases。

## 分類與查詢

- 同輸入 `release.json` 133,644/133,644 重播一致，1.1.1 → 1.1.2 無主題 25,276 → 23,477。新增連結 3,203、移除 464。1,847 份從空得到主題，1,299 擴增、374 減少、40 換類、48 轉空。沒有新 ID。
- `review-final.json` 固定 8,239 份舊 no_rule_match 補 1,634，留 6,605。Yahoo 台股 1,238/4,855、NCDR 117/141、BBC 104/1,733。zh-TW 1,487/5,889、en 117/1,767。治理、法說、人事分別補 377、341、212 個標記，可多選。101 筆原始擷取及執行 ID 變更，固定群主題及原因無差。初版轉空 74 份，復核後保留 12 份公司治理和 14 份 SEC 企業交易文件。餘 48 份含聯邦公報 33、SEC 12、BBC 3，避免把程序性異議、Acquisition Corp 名稱、James Bond 和分享影片誤作事件。另抽 72 筆舊命中，保留 59、移除 13。韓聯社兩篇學生集會仍為 announced。抽樣不代表全庫準確率。
- `formal.json` 正式 133,678 份逐筆重算全符。15:27 的 `doc-owner/final-integrity.json` 為 133,693，主題、對象、claim 連結 181,053、3,407、4,395，缺少及多出皆 0。新寫入 21/21 已投影。`history.json` 的舊 ID、原始來源參照、首次觀測時間和舊版投影無缺失或異動。
- 14:45:34.894 WEB 同秒失敗時欠缺後端單筆路徑紀錄，舊事件迴圈最大延遲 7,516 ms 不足以歸因。公司公告與新聞移到既有 reader。第二次啟動後並讀，關注匿名 403、個人 200，個人 4 ms，公告 REST 37 ms、MCP 301 ms，新聞 426 ms、newsroom 6 ms。`final-health.json` 記錄 28 次讀取，busy、timeout 皆 0。
- `watch-create.json`、`watch-finish.json` 驗證獨立 API 測項同 ID 跨第一次啟動、更新、刪除、再查不存在，其他列摘要一致。首次切換前摘要含測項，故刪除後 `settled.json` 的 watchUnchanged 為 false。與建項前備份比對相等，第二次切換亦相等。未改動 UI 指定項。

## 發布與復原

- `release-owner.txt` 479/479 無跳過，`focused.log` 15/15。副本驗證見 `release-copy.json`。原 Tray 14764，8790 從 PID 69008 到 2000，舊版可讀見 `during.json`。15:16:39 啟用 1.1.2。第二次採集修補 15:25:02 停、15:25:11 啟動 PID 48612，指紋 `4081bf9412d2ffab1cc9910fb661a72c3acc583b6c8a2917a16da8fa15758880`。參見 `doc-owner/manifest.json`、`post.json`（同子目錄）、`doc-owner/ready.json`。
- 回退優先只切程式。採集修補前的三模組及 SHA-256 見 `doc-owner/prior-module.zip` 和該目錄 manifest。分類回退使用本地基線的相應程式及原 Tray，沿既有投影 checkpoint 追上新寫入，保留現庫和附加欄位。舊程式無法呈現新期限。隔離 `rollback.json` 驗證 1.1.1 → 1.1.2 → 1.1.1 共 3,218 個不同 ID，錯誤 0。災難復原才以 `pre112/verified.json` 的 original.db、增量及前版 raw.db 依 `scripts/backup-p16.py` 在新離線位置還原，先核實並對帳換版後資料，不覆蓋現庫。
- `temp-audit/` 保存清理與排程證據。只清 OLA 可確認無使用的副本。Project Test Temp Cleanup 原排程 03:00，保留 14 天、鎖、較新子項和重新解析點。測試依 AGENTS 使用 ProjectTestTemp。`scripts/verify-p16-live.mjs`、`scripts/verify-p16-recovery.mjs` 以含 post.json 的收據目錄執行，採集與切換腳本僅限發布時明確執行。
