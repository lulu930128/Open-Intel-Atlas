# 地區查詢與公司新聞 UI 契約

## 地區事件與報導

- `GET /api/v1/events?presentation=taiwan_focus&domain=finance&limit=18`
- `GET /api/v1/stories?presentation=japan_focus&limit=8`
- presentation：`global`、`east_asia`、`taiwan_focus`、`japan_focus`；API 不合法值回 400，UI URL 不合法值正規化為 global。
- 沿用 `/events` 與 `/stories` 的 data / pagination / freshness / coverage envelope，新增 `query.presentation`、`query.ordering`、`query.coverage_scope`、`query.relationship`。
- RegionalRelevance 在 SQL LIMIT 前篩選；events 按 last_updated_at / id，stories 按 last_seen_at / id 由新到舊排列。
- 地區 Story 透過 Event–Story relationship 篩選，不代表所有地區來源文件。介面命名為「相關事件報導」。
- regional cursor 綁定 collection、presentation 與所有有效 filter；跨 scope、malformed cursor 回 400。未指定地區的 legacy cursor 維持相容。
- Brief 仍保有獨立品質／時效選稿與 relevance candidate 排序，事件流不複製 Brief 選稿。
- freshness / sources 是全域或 domain 統計，不能宣称為 regional coverage。
- UI 若未取得符合地區的 query metadata，顯示服務尚未更新，禁止把舊 runtime 全域回應標成地區內容。

## 公司新聞

- `GET /api/v1/companies?q=2330` 支援 canonical alias／正式 active ticker 查詢；新增 bounded `securities` 投影供導航使用。
- Finance 的 global / Taiwan / East Asia 顯示台灣市場 lane，明確限定 TWSE／TPEX；Japan 顯示未支援，且不讀取台灣新聞 API。
- Stocks 預設新聞；`tab=events|evidence|company` 可重建選取狀態，支援鍵盤與瀏覽器前進／返回。
- 新聞使用 exact-stock API，每頁 10 則、最多展示 200 則；cursor 成功後才標記已讀，失敗可重試同頁，依 Document ID 去重。
- 驗證 stock profile／exchange／symbol；異常回應不可顯示其他公司資料。
- Snapshot 與 News 獨立 settle；新聞故障不阻塞公司身分、事件與證據。0 筆維持 unknown_not_observed 語意。
- original title、source_attribution、原文連結與 entity_context 皆來自 backend；關聯方法／信心只在展開區呈現。

## 驗證方式

- Source：相關 Node tests 使用 repo 的 `--test-isolation=none`，避免 Windows sandbox child-process 限制。
- 真實資料：`node scripts/verify-regional-page-data.mjs <loopback URL> <該 runtime 的 SQLite 副本路徑>`；服務 scheduler 必須 disabled，逐筆 SQL parity 與 GET 前後 storage parity 必須成立。
- 瀏覽器：Home / Domain / Stocks 的 desktop 與 390px 畫面、公司搜尋、地區切換、事件／新聞分頁、分頁返回。
- 正式 Tray 採用是獨立 gate；隔離 runtime 的驗收不代表正式服務已載入新 backend。
