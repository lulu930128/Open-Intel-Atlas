# OLA-CORE-1227 r1 P8B 正式換版與驗收

2026-12-27，Asia/Taipei。OLA 後端換版完成。13:55:06.407 進入切換，13:56:51.161 新 runtime 啟動，維護計時至讀回為 **105.415 秒**。這是維護程序計時，未逐毫秒探測斷線。僅本機 8790、REST 與直接 HTTP MCP，未操作網站、Gateway、旁專案、Git index、提交或推送。

## 版本及責任

- main 基線 fb748720a2d7d59cd0d096be710c6436bcf36c76，該提交變動 62 路徑。實際交付包含審核過的未提交來源。依 [P8A](OLA-Core-Integration.md) 兩套各 538 項、536 通過、0 失敗、2 條件式略過，P5 獨立實驗另見 [P5](OLA-Core-P5.md)。P8B 重新核對 355 檔總摘要 5095c140a9cc25ff611ba00c7e632b3b20b76889d3c87a7b4046426db97a3c78，未代跑或重算 P8A 測試數。
- 版本字串維持 1.4.0。舊指紋 fcb59dc534e155e56921a5059e3384659d5a05cdb181a299fd6bee04183aa645，127 檔。新啟動及驗收磁碟指紋 bd832b9ac43e6fb536f9a15f087b836b7c69fc6a98e180f2494632c3a7fa28c6，128 檔。runner 另核 SHA-256 34eb960bce2e18e0a98dc357aeefc32b1c1df9b9707eea41eaa105ac5fd6d59d。
- 唯一 127.0.0.1:8790，同 installation，新 instance。原 Tray 14764，舊 runner 9556 → Node 78448，新 runner 48872 → Node 65692。維護旗標已解除。切換前後各自驗同一鏈，無手動啟動第二服務。
- 收據根 V 位於 C:/work/engineering/Open Intel Atlas/verification/OLA-CORE-20261227/。以下 R 為 V/cut-20261227-1354/。版本、時序與租約見 R 的 manifest、owner、pre、switch、leases、post、restartSeconds、priorities。驗收工具放 V，從 checkout 透過 ProjectTestTemp.ps1 啟動，每輪產物先在 temp 產生。目錄含本機回退資料，不隨文件提交。

## 負載與專用 runner

13:30 首輪讀取遇 504，中止並保留 first-live.json。獨立 seed 雜湊遇 P4 已停止，正式備份後來在低競爭窗重新由原工具核完。13:35–13:36 讀取池無工作，health 仍耗 13.541、10.598 秒。舊搜尋池共 3 timeout、2 cancellation，forks 2 → 5，workers 2 → 0。timeout 或取消可回收 slot，下次 timeline、detail、搜尋等請求會從當時磁碟 fork，既有程序可重用。統計快照也可按時效建立 worker。故換版前實測只代表當時消費行為，無法由父程序指紋推定子程序全是舊版。

13:37 第二段主執行緒 59/60 次 Ready，每秒最多取得 0.006 核，系統就緒佇列 53–107，其他 Python 合計約 8.2–10.8 核。前段 C 槽佇列最高 31、記憶體換頁活躍，E 槽佇列 0，唯讀主庫點查後四次 6–18 ms，外部點查約 1 ms。點查未量到寫鎖等待。證據支持共享資源競爭、BelowNormal 下取得 CPU 不足，不足以排除瞬時 I/O。13:40 外部競爭下降後，未更動活體優先權即由到期 55 回到 1，13:41 health 31–37 ms。

舊 Tray、runner 與 Node 皆 BelowNormal、base 6，32 核可用，Node I/O Normal。程序 power throttling masks 0/0，由系統決定，個別 thread 的電源查詢回拒絕存取。只在專用啟動閘門後把 runner 的 Idle 或 BelowNormal 恢復為 Normal。隔離 5/5 通過。正式 runner、Node 與首次觀察的搜尋子程序 8024、23476、63436 均 Normal、base 8、32 核可用，Tray 仍 BelowNormal。見 V 的 priority、runner-tests、load-*、observe-* 和 R/priorities.json。

## 離線整庫與正式資料

1. 線上 SQLite 一致快照 13:41:57，主檔 6,375,215,104 bytes，135,650 文件。scripts/backup-p16.py 重新驗過共用 seed SHA，230,274 原件加 10,852 增量，241,126 個引用零缺件。主庫與 E 槽 raw 的絕對綁定和 archive_id 均核對。verified-pair.json 為建立後初驗，後續配對還原見 restore-20261227-135018.json。
2. 停機前沿 backup-p16.materialize 在隔離目錄重綁還原，僅為隔離連線調整 mmap 和快取。還原 171.609 秒。drill-20261227-135146.json 刻意抽出三個既有摘要驗尾差流程，模擬離線處理至安裝 75.0 秒，模擬末檢失敗後 11.938 秒驗回原 SHA、綁定和既有 ID。source-drill.json 另證明舊原碼與 runner 可從候選回復。未對正式庫注入故障。
3. V/switch-core.ps1 沿 [維運](../guides/operations.md) 和 switch-capacity.ps1 父系、閘門、租約與 Tray 接手流程。先在新隔離目錄重用已還原 raw，逐位元組核對副本 SHA，35.094 秒不計入停機。等 reader 及採集空閒，租約 0，原 Node 停止、listener 消失後收 WAL。單一離線程序只修一份同卷 trial.db，寫入綁定指向隔離 raw，E 正式原件唯讀。停寫檔 6,375,821,312 bytes，較線上快照新增 19 文件和 49 個原件摘要，合計 241,175。保全後才執行 P37 check、apply、check、排空投影、驗 quick_check、FK、7 筆關注、原有 ID 及綁定。關閉後同卷替換，核安裝 SHA 及原路徑才解閘。
4. R/stage.json、stopped.json、repair-1 至 3、topics.json、proof-140006.json。135,669 文件、410,109 runs、484,291 raw fetch、157,045 observations 的停寫點 rowid 與 id 有序摘要於正式重開後全相同，49 份增量逐筆比對 E 原件。7 關注依 id 排序全欄 SHA-256 e51c721eee7403a5edecf45d822fee04c72aa7f824d49301fe44cfa2bfeedaf5 與 R4 相同。這些對帳不等於逐欄不變，核准變動包含 GDACS metadata、關聯、規則及投影。

## 正式讀取與採集

V/run.ps1 before 與 after，見 before-20261227-135324-945、after-20261227-135706-615。各 105 次請求，兩輪均退出 0，含預期 403、400，實際讀取來源為本機服務。首次高壓失敗另列，未混入耗時比較。

| 項目 | 換版前 | 換版後 |
| --- | --- | --- |
| [P4](OLA-Core-P4.md) 首頁 30 筆首請求 | 1,294 ms | 234 ms |
| 關注聯集 30 筆首請求 | 155 ms | 44 ms |
| 7 組 countsOnly | 38 ms | 36 ms |
| TC 全球、JP、JP 含關聯、ASIA、TW | 1、0、0、0、0 | 1、1、1、1、0 |
| 文件、active 投影、reader | 各 135,668 | 各 135,674 |

- 單輪牆鐘，冷熱快取、資料與負載不同，不能當固定加速比。首頁 5 頁 150 筆、聯集 6 頁 180 筆無重複，聯集總數 4,309，七組逐組等於獨立查詢，排除同一筆後兩組各減一。驗焦點詳情、收藏、未讀、跨篩選游標拒絕、未授權讀取拒絕。歐洲政治 176 筆走到底。舊 P16 兩頁、Forest fires 與 hazard.fire 均 121 筆，搜尋、九類、topic、MCP 詳情、P8 固定 as_of 三筆及下一頁均通過。正式 active 投影與 reader 的 document_id、revision、sort_at 無差異。
- [P37](OLA-Core-P37.md) run 649a809a-0139-48f8-8f2a-41ee9e4a942b，4,692 文件、646 事件，重查 0/0，污染字串文件 4,692 → 0。原未命中 6,690 中 376 筆取得細項，該集合九類空白 5,642 → 4,916。TC:1001343，doc:gdacs-events:de63d536ae46ae0f81f5e94c，原件 affectedcountries.iso2 為 JP。reader=true、sources=gdacs-events、2026-10-24T22:00:00.000Z 至 22:00:01.000Z，REST 和 MCP 五種篩選一致，directRegions 為 JP、ASIA。原始摘要 487c74b6264bd9f1ae73f79db094a9b3e61b7d1a4e9a0a8f215c8b556d4a4e29 保留。
- [P126](OLA-Core-P126.md) 128 啟用，127 healthy、127 current。GDELT 同時 failed/stale。兩端皆 partial，88 個 gap unknown，歷史及篩選覆蓋 unknown。首頁分類 13/30，保留 QUERY_COVERAGE_UNKNOWN。14:00:03 前自然完成 38 次 scheduler、1 次 catchup，皆成功，新增 7 文件。13:58:54 到期 0，14:00:03 新到期 1。抽查 10 份新版 feed 原件有排除理由，拒收數均 0，實際拒收例仍缺。新池 3 worker、0 timeout、0 cancellation。
- GDELT 先前 429，連敗 43。pending 仍在 12/15 23:43:05 至 12/16 00:13:05 UTC，完整水位及 scan_through 仍空，refresh_due=1。下次本機退避至 14:19:32.197，provider_retry_at 空。以正式狀態唯讀代入 buildCatchupWindow 得 refresh=true，13:59:32 至 14:19:32。未強送，未把規劃視為自然輪替成功。
- P5 filing_rule 3 → 4，三個新增喚醒 trigger 在庫。2,514 窗為 verified 2,057、no_identity_proof 456、covered_elsewhere 1，REST/MCP 保留缺證。新查核 4 筆 no_proof_writer、3 筆上市；check-685224 的 proof_status、first_uncovered_at、proof_run_id 在 DB、REST、MCP 都是 null，仍為 partial，原因 UNASSESSED_DOCUMENTS。未拿舊失敗 run 補值。見 R/follow-135854.json、follow-135957.json。未觀察全新月窗補齊。
- 14:01:53 上櫃 check-685233 三欄為 null，仍是 UNASSESSED_DOCUMENTS。14:02:15 另查 check-685231，DB、REST、MCP 均為 no_identity_proof，首缺 2026-10-08T16:00:00Z，proof_run_id 對應的既有 10 月窗實際涵蓋首缺。見 R/follow-140154.json、follow-140216.json。R/follow-140244.json 於 14:02:43 讀回上市、上櫃最近成功分別為 13:59:57、14:02:34。累計 66 次 scheduler、1 次 catchup 成功，新增 17 份，到期 0。新讀取池完成 107，逾時與取消皆 0。

## 回復邊界

- 保留 V/fb74872.zip、R/candidate.zip、manifest、原停寫點 R/original-cutover.db，SHA-256 a15472c3ace60a2dc04821254c89d9c11ebb3047efcbde9191e039cde41f0dc8。V/checkpoint 依賴相鄰 OLA-20261226-P16-r2-111/pre111/raw.db 和 checkpoint/payloads.jsonl.gz。停寫點另需 R/tail.jsonl.gz。保留全部相對路徑、P8/R4 舊鏈、C/E 正式綁定。隔離 temp 可拋棄，非產品或持久回復依賴。
- **已存在換版後新增，禁止直接用舊檔覆蓋現庫。** 後續回退先由唯一 owner 保全最新主庫、WAL、外部增量及候選，再在隔離配對依 P37 run 核 after_hash、restore、舊投影器排空及 P5 文件的條件式逆向交易。依目前 WIP 逐檔核對，先驗舊版相容性和所有新增，再沿原 Tray 切換。未知狀態保留閘門和原件，不重播本次切換。

## 14:20 覆驗（2026-12-27，台灣時間）

- 自換版至 14:19:59 結案的 219 輪中，217 輪 success、1 輪 failed、1 輪 rate_limited，`sum(inserted_count)=49`。這是來源回報的新增合計。Reviewer 在 14:20 記錄文件、投影與 reader 各 135,714 筆，14:20:21 MCP 的 128 個啟用來源中，126 個 healthy、127 個 current。14:21:31 另查正式庫，三層各 135,720 筆，文件 ID 集合一致，兩層投影的 revision、sort_at 相符，待處理 0。14:21:32 本機 MCP 健康與新鮮度計數相同，runtime 仍為 PID 65692、原換版 instance。
- `gdelt-doc`（`run:3712db92-9a6b-4318-89a0-eb960cf4cdc6`）於 14:19:32.938 自然排程執行 13:59:32.938–14:19:32.938 的即時窗，14:19:46.854 仍回 HTTP 429，連敗 44 次，狀態 failed、stale。`refresh_due` 由 1 歸 0，原待補窗 12/16 07:43:05.740–08:13:05.740 保留，完整和掃描水位仍空。下次本機退避到期為 15:19:48.745。已證實即時窗取得輪次，上游恢復及歷史補齊仍未證實。`claude-usage-help`（`run:d44cbd87-f56f-41cd-ae39-2b6206dcbc6f`）14:18:40.310 啟動，14:18:52.324 逾時失敗，新鮮度仍為 current。
- 依主庫引用核對 E 槽原件與 SHA-256。13:57:06 日本銀行（`run:37ce782f-7cf0-40d0-9f23-f6520a05b6d2`）49 筆中 13 筆通過、36 筆逾期，第 49 筆仍有 `excluded/outside_window` 明細。13:56:58 自由時報（`run:179d9919-6fdd-44c7-8f52-e89856ee70e7`）本輪 40 筆中 28 筆通過、12 筆因其他版別排除（`other_edition`）。兩輪 rejected 均為 0，僅能驗證排除明細，未取得實際拒收例。
