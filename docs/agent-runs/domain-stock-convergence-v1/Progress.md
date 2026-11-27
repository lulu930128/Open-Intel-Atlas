# 進度

## 狀態

2026-09-08：程式、regression、副本 DB 與瀏覽器驗收完成。正式 DB migration／重算及 Tray runtime adoption 尚未執行，未 commit／push。

## 已完成

- Canonical 分類 owner 與獨立 `classification_json`；保留 metadata，消除 normalizer／Story／Event 的 politics fallback。
- 公司公告 materiality policy：法說會、例行合併財報 held；明確併購／重大投資 action 與有死亡證據的職災可 promoted。無法確認重大性保持 held。
- Event publication status 與 durable change feed；歷史 ID／lineage 保留，列表不返回 held。重算可修復中途停在 Document 決策階段的舊 Event。
- Additive disclosures REST/MCP，市場與個股 scoped cursor；news-only contract 保持原義。沒有公司 mention 的官方公告仍可在市場入口閱讀。
- Stocks 聚合搜尋／分頁；Finance 公告區；個股證據 tab 的公告獨立分頁，避免被一般新聞的 snapshot limit 擠掉。

## 驗證證據

- `npm run check`：102 個 JS/MJS syntax checks 通過。
- `node --test --test-isolation=none --test-reporter=dot`：138 項通過。
- `git diff --check`：通過；僅既有 ExternalInterfaces.md 換行正規化提示。
- `node scripts/verify-classification-convergence-copy.mjs`：最後副本 `<temp>/atlas-classification-copy/atlas.sqlite`。
- 3,376 Documents、2,048 Stories、1,509 Events、2,810 event-evidence links、1,874 observations，重算前後數量一致。144 個 Event 改為 publication held；保留原本資料列。
- Document payload／來源時間 SHA-256 不變；integrity_check=ok，foreign_key_check=0；第二次 classification／promotion／Event／held 寫入皆為 0。
- REST/MCP disclosures 相同資料及 coverage；GET/MCP 前後 total_changes 不變。跨市場／跨個股 cursor 拒絕，未知公司 404。
- Browser：桌面與 390×844；手機 scrollWidth=375、viewport=390，無水平溢出。公司目錄及公告分頁均由 12 增至 24。
- Browser：2330 搜尋進入 dossier；3016 法說會於公告列表可見、公司 Event 為 0；中鋼死亡職災保留在 Finance 事件流。
- Browser：TPEX 空搜尋正常；Japan focus 顯示公告未支援，不混入台灣公告；檢查頁面未見 console error。
- 保留最終副本預覽 `http://127.0.0.1:55193/stocks.html`，scheduler 關閉且 provider client 禁止 I/O；先前兩個測試 preview 已停止。

## 限制與下一步

- 規則式分類是可稽核 baseline，尚無完整多語準確率評估；沒有命中內容規則時仍可使用有標示的 source hint。未知不補 politics。
- 重大性門檻採保守規則，不代表所有重大公司動作均已識別；held 公告仍可閱讀與回溯。
- 一般財經／科技新聞來源擴充需另做來源權利及品質審核，本輪未新增 provider。
- 正式採用前需備份、確認有界重算範圍，再完成 schema v8／重算／Tray 採用及正式產品查核；單獨重啟不會自動修復所有舊資料。
