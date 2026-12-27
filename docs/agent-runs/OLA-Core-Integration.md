# OLA-CORE-1227 r1 · P8A 整合驗收

基線為 `main` 的 `fb748720a2d7d59cd0d096be710c6436bcf36c76`。本次只驗工作樹與私有候選快照，未做正式切換、上游採集、資料庫維護、提交或推送。保留原復原點。各組原始樣本、實驗限制與回復步驟分見 [P126](OLA-Core-P126.md)、[P4](OLA-Core-P4.md)、[P5](OLA-Core-P5.md)、[P37](OLA-Core-P37.md)。

## 最終結果

| 修正後驗證 | 項數 | 通過 | 失敗 | 略過 | 退出碼 |
| --- | ---: | ---: | ---: | ---: | ---: |
| P8A 定向回歸 | 1 | 1 | 0 | 0 | 0 |
| 工作樹 npm run verify | 538 | 536 | 0 | 2 | 0 |
| 乾淨匯出 npm run verify | 538 | 536 | 0 | 2 | 0 |

兩份全套各檢查 290 個 JavaScript 檔。架構檢查涵蓋 196 模組、531 本機匯入、3 worker URL、23 靜態資產。私有 index 的 verify:staged 核對 355 檔及相同架構，退出碼 0。離線安裝、匯出後比對與兩側 diff --check 通過。原 HEAD 及真實 index 雜湊未變。無待修的隔離測試失敗。

最終私有 Git tree 為 `aee4d7e2f1542ecb6f225c8c0bd153384470eeae`，src 為 `38e21fe0d12a00d86dac6aafa5e7f4b9da8d0b29`，scripts 為 `517670bac9bd92e6b13eebf779c0fcb9c22b6ac0`。這些物件僅在測試暫存可用。下列日誌同受 temp 清理政策管理，摘要保留在本文。

- 工作樹 `temp/run-0b2d725672f94415b4176a9c3f979f08/verify.log`，SHA-256 `51def3355f5dbc28d6aeb28108f703aad6ddff600620bde6230b2befc85c29ba`。
- 匯出 `temp/run-10a264b762d5416285a50c0ba218ec41/verify.log`，SHA-256 `d199c88c8e4d6c595cf4eaef2b9a47bea602408136f5d25171866828fc89ec94`。

## 交叉審查

- [必要入口](../../scripts/lib/release-source.mjs)加入 GDACS 修復命令及其直接依賴 atlasStore、atlasPromotion，補入共用 issuerPeriods 和 issuerHistory。projection、readerIndex、tracking、atlasRecovery 及 run-atlas 原已列入。兩個 P4 profile 命令納入快照，僅供驗證。清單共 74 個相異必要項，逐一模擬五個新增項同時從清單輸入和磁碟消失，均被 compareSource 以 Missing release entry 拒絕。
- P126 與 P5 共用原採集器、退避及寫入者。DOC 的輪替不改公司歷史租約。P5 的 issuerPeriods 被排程、解析和追蹤共用。P4 的部分索引由原 writer 安裝，查詢在舊索引不存在時保留既有路徑。P37 的校正沿既有 topic_changes 和 reader_rows，GDACS 原件修復另有顯式命令，不在查詢中執行。
- [對外介面](../architecture/ExternalInterfaces.md)集中說明公司查核、地區及 R4 頁面統計。區分查核缺口與區間證明、直接與間接地區、當頁分類與索引就緒。保留 P16、個人權限、countsOnly 和游標契約。未新增服務、Gateway 路由或套件依賴。

## 失敗、修正與排除

1. 首輪工作樹與乾淨匯出各 537 項，535 通過、0 失敗、2 略過，兩次 npm 退出碼均為 0。首輪來源指紋 `0ec8e542a2061f84ab2a2b730e61dabbba824100bb2ac1f0ea852c6323ee1200`。乾淨匯出外層程序在測後核對原庫時退出 1，原因為隔離 HOME 仍生效，Git 拒絕目錄擁有者。回到原環境核對 HEAD 與 index 均未變。後續只在匯出內使用隔離 HOME，離開後還原，未調整權限或 Git 信任設定。
2. 首輪以外另加 P8A 反例，重現 1 項失敗，退出碼 1。當已核實的交易所日批次覆蓋本次全部請求，仍跨越次日的缺證月窗使 proof_run_id 誤指舊失敗 run。影響查核歸因，未改變日批次的有效性。在 [finishDue](../../src/entities/tracking.js) 限定有未覆蓋時間才查找失敗窗。新增[回歸案例](../../test/ola-core-p5.test.js)核對補齊前的缺證收據、補齊後三個診斷欄位為 null、有效 run 為日批次且原月窗仍在。未刪改既有斷言，未覆寫既有查核紀錄。
3. 未指定 OLA_P5_READONLY_DB。兩項條件略過分別為「P5 full scheduler input, read-only extraction and in-memory replay」及「P5 read-only archive replay, no network or production writes」。因此本次沒有複驗正式排程母體和外部封存。P5 的獨立驗收數字不併入本次。

## 隔離方式

使用 Node 24.14.1、npm 11.11.0，從專案根經 ProjectTestTemp.ps1 依序執行。工作樹以 npm run verify 跑語法、架構及離線全套。候選快照使用 temp 內的 GIT_INDEX_FILE 和 GIT_OBJECT_DIRECTORY，原物件庫僅作讀取來源。由 HEAD 載入私有 index，加入本輪來源、腳本、測試及其依賴文件。執行 git diff --cached --check、npm run verify:staged、git write-tree、git archive。報告本身不屬於來源指紋。

匯出目錄起初不含 .git、.env、data、logs、temp 或 node_modules。以鎖檔指定的六個本機快取物件在新目錄執行 npm ci --offline --ignore-scripts，逐套核對版本與實體路徑，再跑 npm run verify。比對工作樹及匯出檔案清單、換行正規化內容、來源指紋與測後根目錄。這是未提交候選版本的驗證。原 npm run verify:rebuild 綁定已提交 HEAD，未用舊基線代替本輪變更。

## 修正後的來源識別

| 範圍 | 核對值 |
| --- | --- |
| [sourceFingerprint](../../src/atlasSourceFingerprint.js) · atlas-backend-and-macro-ui-v1 · 128 檔 | `bd832b9ac43e6fb536f9a15f087b836b7c69fc6a98e180f2494632c3a7fa28c6` |
| src、scripts、public、test 與 rootInputs · 355 檔 | `5095c140a9cc25ff611ba00c7e632b3b20b76889d3c87a7b4046426db97a3c78` |
| 必要入口清單 Git blob | `031af8fbc2b10af145eef32267dcb0461e9e1d23` |
| 對外契約 Git blob | `2fde79f5db774c8035024a5727d7b2ee0a1e48c6` |
| 原庫 index SHA-256 | `efed68609b177ad9243cdf5cf0709531ee55b2cba02d5bcbc230ad5e59e3fa62` |

前兩項在工作樹和乾淨匯出一致。355 檔摘要按 [repository-files](../../scripts/lib/repository-files.mjs) 的相對路徑合併排序，逐一將 UTF-8 路徑、NUL、CRLF 換為 LF 的內容位元組、NUL 送入 SHA-256。僅用於本次匯出比對。

**P8B 版本**　兩輪均含 [run-atlas.ps1](../../scripts/run-atlas.ps1) 的未提交變更。基線 blob `d1326144fae622641fe5d953898a1247d88fa4cc`，候選 blob `4f6146f9f61e79fa76949255aa8c698636c72b53`，檔案 SHA-256 `34eb960bce2e18e0a98dc357aeefc32b1c1df9b9707eea41eaa105ac5fd6d59d`。設定 StartupGatePath 時，專用 runner 的 BelowNormal 或 Idle 會嘗試調回 Normal。原 I/O 邏輯保留。啟動指紋不含這支腳本。工作樹及匯出皆通過 PowerShell 語法解析與 capacity-progress.py 的 Python AST 解析，未實際啟動 Tray 或驗證優先序。
