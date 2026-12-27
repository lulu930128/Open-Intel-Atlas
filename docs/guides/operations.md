# 維運、更新與備份

## 誰管理服務

終端啟動的服務由該終端管理。Windows 常駐由 [Tray](../../scripts/atlas-tray.ps1) 管理後端，登入和復原排程經由 [pythonw 入口](../../scripts/atlas-scheduled.pyw) 執行。啟停同一服務時沿用原本的管理方式，避免兩個程序寫入同一資料庫。

預設在本機迴路的 8790 連接埠提供服務。Tray 的 `atlas-port.json` 保存選擇偏好。請依實際的 `atlas-endpoint.json` 找到服務，再讀取 `GET /api/v1/runtime` 核對服務名稱、PID、安裝身分和實例身分。程序退出後可能保留舊端點檔。

## 資料位置

| 內容 | 預設位置 |
| --- | --- |
| Canonical DB | `data/db/atlas.sqlite` |
| Tray／backend logs | `data/logs/` |
| 服務發現 | `data/runtime/atlas-endpoint.json` |
| 隔離驗證 | `temp/` 的當次執行目錄 |
| 本機設定 | `.env` |
| Schema owner | `src/atlasSchema.js` |

自訂 DB 以實際 `ATLAS_DB_PATH` 為準。Legacy category DB 可能仍存在，但現行 canonical runtime 不以它們作為資料來源；更新不應擅自刪除它們。

## 換版與儲存

一般換版只換程式，沿用原庫、路徑與身分。禁止例行整庫複製、還原、替換或每組克隆。必要結構變更由原 owner 原地增量遷移，要求可重入、可回復、可核對。例外大遷移另案說明必要性、容量峰值及回退，另取得明確授權。

更新前後比對儲存身分、schema 版本、代表性資料與服務健康。遷移先查版本與前置條件，已完成就跳過，未知就停止。以小型合成資料驗證中斷、續跑、重入與回退。採交易或分批提交並留水位、筆數與核對結果。失敗先隔離寫入，依相容性回切程式或前向修復，不以舊快照覆蓋新增寫入。

大遷移或災難復原先列出原地方式不可行的原因、唯一執行人、逐卷可用量、同時存在的原庫、暫存、索引、WAL、增量與回退空間、安全餘量、停止門檻、預計停寫窗口、回退步驟與驗收。容量不足或證據不齊就停止。核准例外才可按批准的份數、位置和時限建立隔離副本。正常備份依既有保留政策獨立管理。

OLA 由 Tray 協調原 SQLite writer，核對主檔絕對路徑、檔案身分、WAL、raw_archive_binding 的 archive_id 及外部原件位置。保護 checkpoint、共用 seed、全增量、尾差與停寫點，不讓還原鏈依賴 temp。OMI 的 PostgreSQL 與獨立 Journal 依其 Launcher 契約管理，不能套用檔案交換程序。測試依[開發指南](development.md#測試收尾)結案。

## 更新既有 checkout

1. 記錄 commit、Node 版本、設定及實際 DB 路徑。
2. 核對既有還原點和程式相容性。需停寫時沿原 owner 操作，例行更新不另建整庫。
3. 先看 `git status --short --branch`；有未提交工作時先理解歸屬。
4. 對乾淨、可 fast-forward 的 checkout 執行 `git pull --ff-only`，再執行 `npm ci`。
5. 比較新的 `.env.example`，不要覆蓋私人設定。
6. 執行 `npm run verify:source` 核對交付檔案。發布候選先經[乾淨重建](development.md#提交與重建)。
7. 正常啟動後核對 runtime、啟動指紋、health、schema、collector 與代表性資料。Windows 排程另外核對兩個動作均指向這一份 `scripts/atlas-scheduled.pyw`。

啟動會開啟／遷移 SQLite；source 更新不等於 runtime 已採用。Migration 不會自動重建缺少的歷史資料或完成 consumer 設定。

## 備份與回復

以下限既有備份計畫與另案核准的復原。

使用 SQLite 一致備份方式，或停止所有 writer 後保存 DB 及仍存在的 WAL／SHM sidecar。不要在 runtime 持續寫入時只複製主 DB，便宣稱備份完整。

若資料庫有 `raw_archive_binding`，先核對[外部封存的路徑與身分](../../src/externalRawArchive.js)，在同一停寫範圍保存主庫、封存及必要的 SQLite 輔助檔。單獨複製主庫會缺少外部內容。一般驗證工具遇到此綁定會停止，不能用來替代完整備份。不要移除綁定來繞過檢查。

同時保存 source commit、設定與備份時間。回復先在另一個 DB 路徑驗證可開啟、schema 與代表性 records，並停用自動收集，避免驗證期間改動正式資料。回復到正式路徑前停止所有 writer，不以覆蓋正式 DB 作為試驗。

目前沒有已驗收的全自動 backup retention／restore 服務；保存期限與容量需自行管理。

## 排錯

| 現象 | 先確認 |
| --- | --- |
| 無法開啟頁面 | 啟動 log、Node 版本、HOST／PORT、現有 listener owner |
| 首頁資料少 | 是否新 DB、auto collect 是否關閉、來源 disabled reason |
| 單一領域過期 | 該領域來源的 last success、backoff 與 coverage |
| Brief 比預期短 | presentation、時間範圍、promotion 與 coverage gaps |
| MCP 連不上 | backend 是否同一實例、loopback／Host／Origin 與 client transport |
| 圖片未顯示 | 媒體政策是否只允許 candidate／link_only |
| 重啟後仍缺歷史 | provider 保留範圍與 bounded catch-up；不保證補回關機期間 |

不要 broad-kill 佔用 port 的程序，不要刪除 DB 解決 stale，也不要提高並行與重試來掩蓋 rate limit。

## 取證與驗收

分開記錄 source／測試、runtime 採用、provider 實際資料、UI／MCP／consumer 行為。HTTP 200 只說明該請求成功，不能代表所有來源完整。

回報附版本或 commit、時間與時區、重現步驟、經遮蔽的 log、filter 與 coverage。不要上傳 `.env`、token、完整 DB 或私人 consumer 狀態。詳見 [Support](../../SUPPORT.md)。

### OLA 容量維護與中斷復原

以下換庫流程只供另案核准的容量遷移及其中斷復原。一般更新沿原 Tray，只換程式時明示 `-RuntimeOnly`。維護前讀 runtime、owner 與 loaded fingerprint，核准停機時由 ProjectTestTemp 包住 scripts/switch-capacity.ps1，傳入新的 ReceiptDir（manifest.json 內 old/new 為核過的指紋）、ExpectedPid、ExpectedTray、SeedDirectory 與 Priority。通常等待 300 秒無工作。只有確認排程工作長佔且同 owner 租約可恢復，才用 -ResumeLeases，逐項對帳 leases.json 與後續 ProcessInterrupted、正常採集。不得中斷個人寫入或手動工作。

* data/db/.atlas-maintenance 是原啟動入口的單一閘門。owner 與程序建立 ticks 一起檢驗，不按時間解鎖。只有原 Tray 有啟動權。維護中勿另啟 Node。故障讀取 runner stderr 和狀態檔內 receipts。staging 僅改隔離副本。若該 owner 消失，runner 走 python -B scripts/stage-capacity.py recover，檢查無 listener、原主檔 NTFS ID、C/E 綁定、archive 身分、quick_check 和 FK 後才釋放。若失敗，保留原件和狀態檔。
* replacing 期間不自動開庫。確認維護者已退出、無 8790 listener 或 Writer，執行 python -B scripts/stage-capacity.py inspect，再以 Get-FileHash -LiteralPath data/db/atlas.sqlite 比對 staged.json 的 sha256 與 original_sha256，確認無 WAL / journal、新寫入、其他相依或未決錯誤。核對 before-cap.json、latest-restore.json、audit.json 全項、pre-cap 清冊及原始封存。明確符合完整新庫或完整原庫才可執行 Remove-Item -LiteralPath data/db/.atlas-maintenance，從原 Tray 啟動。未知狀態維持阻擋，保留現場。只有確證尚無新寫入且新庫無法啟用時，才可在離線狀態用 [IO.File]::Replace 將已驗 original-cutover.db 換回、另存異常主庫。任何已有新增的情況以現庫及 WAL 建新還原點，回切已驗舊程式保留現庫，不覆蓋採集或關注。
* scripts/backup-p16.py CHECKPOINT --main MAIN --base SEED_DIR 產生不可變目錄，差量涵蓋該主庫需用而共同 raw seed 尚缺的全部摘要。--manifest 讀回依賴，--restore-pair NEW_DIRECTORY [--seed RAW_FILE] 驗雜湊並重綁隔離路徑。相同目的地拒絕重寫。接手前核對 archive_id、C/E 絕對位置及所有摘要，不可把還原目錄的綁定直接帶上線。驗收副本使用 scripts/lib/verification-backup.mjs 的 restoreVerificationPair。保留最後可用還原點、未結驗收、共用 seed、增量及正式歷史備份。

### 排程阻塞與容量判讀

* 只換執行程式時沿用上述入口加 `-RuntimeOnly`，不移動主檔。先確認這次變更能直接開啟目前 layout。重啟後核對 8790 單一 listener、父系原 Tray、runtime 指紋、維護旗標不存在、排程啟用及等待工作回收。Tray 的低 I/O 優先度若傳給子程序，會在系統碟繁忙時拖長落盤。帶 StartupGatePath 的正式專用 runner 可透過本機 Python 的 psutil 將自身 Low I/O 調回 Normal 再啟動 Node。保留 CPU 等級，找不到工具時仍可啟動。不可改 Tray 或全機優先度。
* 先查 /api/v1/health 的 storage.capacity、scheduler 與 search_readers，對照 /api/v1/sources?profile=source_status_v1 和 MCP atlas.sources.status。查看 due 數、最久 running、raw 首次取得時間至結案間隔、磁碟佇列與可重用頁數。source_runs.duration_ms 包含落盤和下游處理，不能作為純 HTTP 延遲。請把大量還原、雜湊和套件回歸錯開。請求路徑不跑 dbstat。正常採集有優先權，running 應配合最近已結案的狀態解讀。
* 歷史回補由原 collector 在正常來源排完且有空槽時租用一個上市或上櫃工作。ct_history_window 的 days 是需要證明的台灣日期，清單與原文對帳範圍可涵蓋整月。新缺日與台灣跨日喚醒規劃。每次 HTTP 允許 15 秒，依既有 lease 和 next_due_at 讓出時段。重入以公司、發言時刻、主旨、申報日和序號核對。不得將 issuer_history 替代全交易所當日批次，亦不推進最新來源健康狀態。
* filing_rule 3 只重新派送曾無法對帳的月窗，不重試缺身分的 406。查更名和面額公告時保留每日原文，只有同一結構化 issuer、同交易所及代號、相同公告期間內的早上 07:00:0x 重刊，並有月報已匹配的先前日報，才再驗兩份日報的原始雜湊、主旨、說明、條款與事實發生日。批尾截斷時只認截斷前完整的 JSON 行。不證明該日報整批完整。角括號轉義只供對帳，驗原始日報與精確發言時間，不覆寫標題。
* 先依 source_id、reason 看工作數和 min(next_at)，再核對 lease_until、ct_history_clock.next_at 與對應 run_id。planned 或 detail_pending 等待原排程，temporary_failure 按失敗次數退避，rate_limited 尊重 Retry-After。lease 尚未到期時 clock 也會保留防重入時間。no_identity_proof 指 MOPS 回應 406 查無且缺可核公司身分，unverified_response 指身分、範圍或格式無法驗證。兩者保留缺口，無新證據不反覆取同窗。Yahoo best_effort 沒有能證整日完整的寫入者。統計時依來源、公司、日期去重並分開當天與已閉合日期，勿加總重疊月窗推算完整率。
* 本次舊驗收副本依賴與檔案清冊見 OLA-CAP-20261226/legacy/*.json。用 `python -B scripts/verify-legacy-capacity.py --restore SPEC.json NEW_FILE` 在測試入口的獨立目錄還原，檢查依賴 seed 和相鄰 gz 的 SHA-256，還原完整檔案並驗原 SHA-256 才交付。保留相對目錄結構與原 verified.json。此入口只供舊驗收檔案，日後新還原點統一走 backup-p16。正式備份不納入驗收清理。
