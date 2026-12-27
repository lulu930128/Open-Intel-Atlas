# 開發與驗證

先看[模組與依賴方向](../architecture/RepositoryLayout.md)。使用 Node.js 24 以上與 npm，從 OLA 根目錄操作。內建網頁由 Node 直接提供，不需要額外打包。

一般換版只換程式，沿用原庫、路徑與身分。禁止例行整庫複製、還原、替換或每組克隆。必要結構變更由原 owner 原地增量遷移，要求可重入、可回復、可核對。例外大遷移另案說明必要性、容量峰值及回退，另取得明確授權。詳見[換版與儲存](operations.md#換版與儲存)。

## 選擇改動位置

| 工作 | 實作順序 | 最小驗證 |
| --- | --- | --- |
| 新增來源 | 確認使用權、識別碼與頻率。在領域內新增解析器，由來源登錄表啟用 | 正常、空值、上游格式改變、限速及停用情境。固定樣本保留必要欄位 |
| 修改公司或總經規則 | 先定義權威識別、時間精度與缺值語意，查詢共用同一份投影 | 修訂、重放、跨市場範圍、缺資料及單位 |
| 新增 API 或 MCP 工具 | 先補能力層，再接必要的傳輸層及文件 | 正確資料、錯誤碼、範圍、分頁及兩端結果比對 |
| 修改 SQLite | 在既有 schema 流程中加遷移，保留舊值與索引語意 | 合成新庫、舊版小型 fixture、重開、完整性、外鍵與回復演練 |
| 修改網頁或常駐服務 | 保留現有使用入口。異動部署路徑時同步[必要檔案表](../../scripts/lib/release-source.mjs) | 隔離啟動、最接近的互動測試及實際載入版本 |
| 文件 | 操作說明放指南，穩定契約放架構，未來方向放產品文件 | 讀回 UTF-8、相對連結、指令與 `git diff --check` |

## 平常開發

```powershell
git status --short --branch
npm ci
npm run check
npm test
```

`npm run check` 檢查 JavaScript 語法和模組邊界。架構分析以 Node 內建 VM 模組解析匯入，無須執行受檢程式。只檢查依賴時可執行 `npm run check:architecture`。Node 可能顯示 VM Modules 與 SQLite 實驗性介面的提示。

`npm test` 只載入 `test/**/*.test.js`。單獨測試可執行下列指令，範例會啟動隔離服務及合成的總經資料流程。

```powershell
node --import ./scripts/lib/test-environment.mjs --test --test-isolation=none test/clean-start.test.js test/macro-verification-output.test.js
```


## 測試收尾

由啟動測試的人記錄任務、checkout、run 名稱、可丟棄的精確相對檔名、證據與收尾時點。每次使用 ProjectTestTemp.ps1，所有子程序共用這次的四個暫存變數，測試、快取、建置與報告均在本樹 temp/run 下。候選樹由建立或整合者負責，未全域登記時沿任務私有、與共用入口雜湊相同的 runner 和只列該樹的清冊，核對鎖與路徑。勿改全域排程或借用主樹 temp。

本機使用下列共用入口（Windows、Python 3.12、pywin32、psutil），由它呼叫原 ProjectTestTemp.ps1。只對這兩個正式 checkout 和其同 Git common dir、已登記且位於對應 engineering 目錄的候選樹生效。從最外層傳入測試，等所有子程序退出，有錯要拋出或回傳非零退出碼。先選定可重建產物，成功後自動回收，失敗保留現場。測試結束後另存必要的最小證據。禁止登記失敗待查、唯一輸入或還原鏈，也不可讓它們長期依賴 temp。

~~~powershell
$close = 'C:/work/engineering/_shared/project-test-temp/Invoke-ProjectTestCloseout.ps1'
$receipt = @{}
& $close -ProjectRoot $PWD.Path -DiscardFile probe.scratch -Test {
    $receipt.run = Split-Path $env:PROJECT_TEST_TEMP -Leaf
    [IO.File]::WriteAllText((Join-Path $env:PROJECT_TEST_TEMP 'probe.scratch'), 'fixture')
}
# 預覽應為零筆。中斷時核對剩餘清單，再用同一命令加 -Apply 重跑。
& $close -ProjectRoot $PWD.Path -Run $receipt.run -DiscardFile probe.scratch
~~~

候選樹傳入 `-CandidateRunner` 指向該任務私有 ProjectTestTemp.ps1，仍須沿候選 owner 的環境隔離與安全檢查。成功後以共用專案讀鎖配合獨占 run 標記結案。舊 run 無標記時要求專案獨占鎖。原有直接執行方式不會自動收尾，須由 owner 用 `-Run` 核銷。使用 `-DiscardFile` 傳入相對於 run 的檔名陣列，或明示 `-Generated` 限 node-tests 下的 atlas-search 測試庫。其他演練輸出逐檔核准。執行後重跑預覽，確認零筆，保存摘要。鎖忙、內容改變、連結、開檔、SQLite sidecar 或不明項保留，記錄原因和下次處理者，待釐清再預覽。工具不刪整個 run。14 天排程只兜底，未登記的候選樹須由整合者自行核銷。

## 驗證產物

有共用測試入口的環境先透過 `ProjectTestTemp.ps1 -ProjectRoot <專案根目錄> -Test { ... }` 執行。入口維護清理鎖，設定 `PROJECT_TEST_TEMP`、`TEMP`、`TMP` 與 `TMPDIR`。另有快取或報告設定時，指定同一次執行的子目錄。

僅無本機 runner 的獨立 checkout 未設定 `PROJECT_TEST_TEMP` 時，[共用輸出函式](../../scripts/lib/verification-output.mjs)在專案 `temp/` 下建立獨立 run。已設定時使用既有 run 或其子目錄的絕對路徑，不可直接指定 temp 根。指向其他專案、相對路徑、連結或不存在的指定目錄都會失敗。新增驗證指令從 `scripts/` 使用以下模式。

```js
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { createVerificationDirectory } from "./lib/verification-output.mjs";

const directory = createVerificationDirectory("example");
const output = join(directory, "proof.json");
writeFileSync(output, JSON.stringify({ directory }), { flag: "wx" });
console.log(output);
```

已核准的 SQLite 驗證副本或小型 fixture 使用 [backupVerificationDatabase](../../scripts/lib/verification-backup.mjs)，輸入以唯讀方式開啟。目的檔或同名 SQLite 輔助檔已存在時會停止。綁定外部原始資料封存的資料庫不可直接製成可寫驗證副本，請用獨立樣本或依[備份與回復](operations.md)處理。測試服務若需要端點檔，明確指定該次執行目錄下的 `endpointStatePath`，其餘傳入 `null`。

| 入口 | 輸入與副作用 |
| --- | --- |
| `npm run verify` | 語法、架構與離線回歸。測試建立合成 SQLite，使用本機迴路和測試替身 |
| `npm run verify:isolated-adoption -- --source-db <獨立樣本>` | 唯讀備份後在副本檢查區域簡報及 REST／MCP，關閉採集 |
| `verify-macro-closeout.mjs --copy`、`verify-macro-generalization-copy.mjs` | 以 `ATLAS_DB_PATH` 指定獨立來源資料庫。報告、遷移副本及相關狀態均在該次暫存目錄 |
| `verify-macro-closeout.mjs --formal`、`verify-macro-release-window.mjs <RELEASE_ID>` | 讀取已設定的本機服務和資料庫。發布窗口延遲仍需實際窗口證據 |
| `verify-macro-sample.mjs --live`、`verify-macro-expanded-live.mjs --live` | 額外連線官方來源。後者需要 PDF 轉文字工具。這兩支指令不在一般回歸裡執行 |
| `collect:company-live-acceptance`、`collect:company-news-live-acceptance` | 使用網路，在新的暫存資料庫採集。以回傳的 `database_path` 傳給相應的 `npm run verify:company-acceptance -- <路徑>` 或 `npm run verify:company-news-acceptance -- <路徑>` |

舊版驗收腳本和報告中的 `.tmp/` 是歷史位置。新輸出只進 `temp/`。保留驗收證據時另存必要結果，先移除資訊提供者的憑證、私人設定與未獲授權的原文。其他 `probe:*`、`collect:*` 和正式採用指令可能觸發實際採集，執行前先核對用途。

## 提交與重建

1. 用 `npm run verify` 檢查工作中的版本。準備提交時只選取已審核的程式、測試、文件和必要資產，檢查 `git diff --cached --check` 與 `git diff --cached`。
2. 用 `npm run verify:staged` 核對暫存區與磁碟上的交付檔。若刻意拆分多筆相依提交，整組收齊後再做完整核對。
3. 提交後執行 `npm run verify:source`。它比較 HEAD 與實體檔案，包括 Git 忽略的原始碼、背景程序、登入腳本、網頁、測試和鎖檔。另查 `git status --short --branch`，確認文件與其他未提交工作。
4. 發布候選執行 `npm run verify:rebuild`。需要 Git、tar、Node、npm 和取得鎖檔套件的能力。它匯出 HEAD，在新的 `temp/` 子目錄安裝依賴、逐一核對版本，再跑完整驗證。終端會列出提交、受檢檔案數、啟動指紋和 `rebuild.json` 所在目錄。
5. 發布後比對遠端分支的提交。服務更新由[原有啟動入口](operations.md)處理，另查實際載入身分。

常見錯誤中，`Outside Git snapshot` 指新增檔尚未納入指定版本，`Content differs` 指磁碟內容與版本不一致，`Missing release entry` 指必要入口從版本內消失。先查檔案用途與 `git check-ignore -v` 的結果，避免靠增加忽略規則掩蓋必要程式。啟動服務本身不需要 Git。
