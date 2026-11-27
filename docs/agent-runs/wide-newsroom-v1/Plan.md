# 寬幅新聞工作台第一版

## 目標與限制
- 首頁、Domain、Stocks 共用寬幅閱讀框架；不改 API、資料分類、排序、來源政策或 runtime lifecycle。
- 保留既有 dirty checkout 工作，不 commit／push。
- Stocks 總覽各五則、目錄與完整列表延遲讀取，搜尋採正常 GET 導航；URL 與鍵盤分頁可還原。
- Domain 壓縮頁首、來源明細展開、事件流並排；公司內容縮為五則 teaser。
- 大螢幕證據以右側 modal 閱讀，保留原頁位置；不宣稱非模態雙窗操作。

## 驗收
1. 相關 Node regression、URL／preview／重試測試及 syntax check。
2. 瀏覽器確認 Stocks 搜尋、分頁、返回、總覽限制與 Domain 明細；檢查寬螢幕與手機。
3. 檢查 diff，不以資料 fetch 成功宣稱 provider／市場資料完整。

## 決策
- 共用 wideNewsroom.css 作為跨頁 layout owner，既有元件樣式維持原檔。
- 新聞與官方公告依 API profile 決定外觀，不使用標題猜分類。
