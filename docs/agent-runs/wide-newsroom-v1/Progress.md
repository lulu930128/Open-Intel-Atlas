# 第一版實作與驗證

日期：2026-09-08

## 已完成
- 新增跨頁 wideNewsroom.css：2400px 上限、響應式外側留白、局部閱讀行寬、共用配色與焦點樣式。
- Stocks 補上全站入口，總覽／新聞／官方公告／目錄分頁；總覽各五則，完整列表與目錄延遲讀取。
- URL model 區分 q、market、view。搜尋採 GET 導航，分頁使用 history；鍵盤方向鍵與 Home／End 可操作。
- Document lane 依 API profile 呈現公告外觀；preview 保留錯誤重試、禁止繼續分頁。
- Domain 頁首縮小、事件與事件流並排、來源明細使用原生 details；收合時仍可見狀態與警告數。
- Finance 公司新聞／公告各五則；首頁摘要縮短、Field Notes 下移成橫向輔助區。
- 寬螢幕事件證據使用右側 modal，關閉後恢復原焦點。個股 dossier 保留既有分頁與資料契約。

## 驗證
- `node --check public/stocksLanding.js`、`public/stocksLandingModel.js`、`public/companyLane.js`、`public/domain.js`：通過。
- `node --test --test-isolation=none test/wide-newsroom-v1.test.js test/frontend-scope-state-v1.test.js test/stocks-page-model-v1.test.js test/newsroom-domain-navigation-v2.test.js test/regional-page-query-v1.test.js test/media-visual-newsroom-v1.test.js`：30/30 通過。
- `git diff --check`：通過；既有 ExternalInterfaces.md 有 CRLF 提醒，未修改其內容。
- 使用既有 8890 HTTP runtime 的瀏覽器頁面實測，不重啟、不 refresh provider：Stocks 五則預覽、搜尋 2330、瀏覽器返回、方向鍵／Home、無重複 DOM IDs。
- 2560px Stocks 主內容寬 2400px，沒有水平溢出；1920px Domain、1440px 首頁與 dossier、390px Stocks／Domain／首頁／dossier 亦未見文件水平溢出。
- Domain 來源明細展開顯示 13 個來源；事件詳情在 1920px 為右側 920px modal，關閉後焦點回到觸發按鈕。
- Domain 瀏覽器 error log 未見錯誤。恢復瀏覽器 viewport，保留 Stocks 預覽分頁。

## 邊界
- 本次只有前端與測試／任務文件；無 backend、DB schema、provider policy、commit 或 push。
- 共用樣式及新聞精簡不改變後端事件排序、時間或新聞公司關聯。Runtime 資料內容與 freshness 正確性不是本次驗收結論。
- 證據側欄仍是原生 modal，不是可同時操作兩面的非模態工作區。
