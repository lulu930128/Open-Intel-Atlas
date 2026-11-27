# 產品路線圖

## 北極星目標

Open Intel Atlas 能在單一可信資料模型上持續蒐集多領域公開資訊，將新聞文件整理成可追溯的 Story／Event，讓使用者從 UI 理解現況，也讓 OMI、Kuro 與其他 agent 透過穩定 API/MCP 取得一致證據。

## 目前基線

- `已存在（working tree）`：Node.js 原生 HTTP server、38-source registry（30 個預設可啟用；Yahoo Taiwan Stock RSS 因 content usage context 預設 fail closed）、canonical `Source → Document → Story → Event` pipeline、schema v7 Company/Security foundation、source target scheduler/run ledger、Document discovery observations、durable `PromotionDecision`／`RegionalRelevance`、Document-owned media policy、SQLite persistent scheduler、consumer contract `1.2` profiles、`/api/v1`、loopback read-only MCP、stocks page 與 contract tests。
- `正式 runtime 已採用既有 1.3 基線`：2026-08-30 驗證的 8790 runtime 為 1.3.0、33 sources、schema v5、consumer contract `1.2`；但 working tree 後續新增的 held-evidence fail-closed、brief DB prefilter 與 MCP `atlas.brief.country` 尚未 restart/adopt，source tests 不能當成這批差異的正式 runtime 證據。
- `進行中`：Operational UI 第一個可用版本已完成 overview、事件／報導 evidence view、domain desks、search、system status 與 regional presentation；source-level desktop／390px isolated browser proof 已通過，正式 runtime UI adoption 仍待執行。Consumer Gateway 已完成 Atlas 端 contract 與 local protocol proof，接著收斂 correction/retraction、OMI/Kuro 實際採用與長期營運能力。
- `尚未完成`：correction/retraction 完整流程、auth/rate limit、公網部署、OMI/Kuro runtime wiring、backup retention/restore drill 與多節點 scheduler。

後續里程碑必須接續目前 canonical backend、Consumer Gateway 與既有 frontend projection，不另開互相競爭的 backend 或資料 truth。

## 里程碑

### M0：確認產品與契約

成果：確認領域 taxonomy、多語策略、部署範圍、資料保存政策、LLM 角色與對外使用者。

驗收：產品文件中的待決策項目有 owner 與結果；System Architecture 和 Backend v1 task 不互相矛盾。

### M1：Canonical ingestion foundation

成果：Source Registry、bounded HTTP client、scheduler、`source_runs`、`raw_artifacts`、`documents`、schema migrations 與 idempotent collection。

驗收：單一來源失敗隔離；重抓不重複；缺設定的 provider 為 `disabled`；fixture tests 與空 DB initialization 通過。

### M2：Story／Event intelligence layer

成果：Document dedupe、Story clustering、Event/evidence、entity、location、verification、correction/retraction 與可重算 enrichment version。

驗收：同事件多篇文件可聚合；aggregator 不誤算獨立佐證；每筆 outward Event 可回溯 evidence；無 geo evidence 不放假座標。

### M3：Operational UI

成果：overview、story detail/timeline、domain explorer、source health、search、system status，以及完整 empty/partial/stale/error state。

驗收：desktop 與窄螢幕實際畫面通過；第一屏同時顯示重大故事與 coverage/freshness；可由 story 回到原始來源。

### M4：Stable API 與 MCP

成果：`/api/v1` read API、cursor pagination、contract envelope、auth/rate limit 邊界、read-only MCP tools/resources 與相容政策。

驗收：API contract tests；MCP modern `server/discover → tools/list → representative call/resource read` 與 legacy stateless compatibility；查詢不觸發無界外部 fetch。

### M5：OMI 與 Kuro 採用

成果：薄 adapter、representation profile、consumer contract tests、runtime configuration 與 end-to-end adoption proof。

驗收：OMI 實際取得 Atlas evidence 且仍擁有市場語意；Kuro 實際取得 compact brief 且仍擁有人格／通知 UX；各層 freshness 與 error state 一致。

### M6：公開服務與領域擴充

成果：依決策加入公網部署、多使用者、quota、observability、backup/restore、醫療等新領域與正式來源政策審核。

驗收：TLS、authentication、rate limit、abuse control、restore drill、source rights matrix 與容量 gate 通過後才開放。

## 近期優先順序

1. 讓 Operational UI 直接呈現 v1 domain freshness、source gap 與 Story/Event evidence，不在前端重算語意。
2. 補 correction/retraction、retention、backup/restore 與 provider contract regression。
3. 以 OMI 與 Kuro 各一條最小真實讀取流程驗證 contract，而不是先做大量 consumer-specific endpoints。
4. 定義 change retention、cursor expiry 與 snapshot resync，再考慮 pruning。

## 近期完成

- `2026-09-06`：Taiwan Company News v1 完成 source-ready 與 isolated product acceptance。schema v7 加入 `source_targets`、`source_target_runs`、`document_observations`；Yahoo 五個 ticker targets 在明確 `personal_noncommercial` context 下各取得 20 筆 observation，形成 90 個 canonical Documents／100 個 Company mentions／0 個 Events。後續加入 `company_news_latest_v1`／Finance Company News lane、rights outward projection，以及由完整 Company master 驅動且預設關閉的 bounded dynamic target registry。REST、MCP、GET read-only 與 TWSE 2330／TPEX 6488 browser DOM 通過；正式 Tray runtime adoption、IR/CNA/其他媒體與 OMI/Kuro adoption仍為獨立 gate。

- `2026-08-30`：完成 Newsroom 領域導覽 v2。首頁改為跨領域摘要與四個固定高度的動態入口，完整事件流、bounded cursor、來源健康、已知缺口與 evidence view 移至 backend registry 驅動的共用 domain 子頁；desktop／390px browser、invalid-domain、事件詳情與分頁 smoke 通過，既有 live runtime 已直接提供新 static frontend。
- `2026-08-30`：完成 1.3.0 封版前架構收斂的 source-ready gate。Media outward projection 依 current source policy fail closed、保留 Document／Source lineage，並跨 supporting evidence deterministic 選圖；Full Map 改讀 canonical `/api/v1/events`，具 bounded cursor pagination、canonical domain／UTC range、可靠座標與 alpha-2 country association。無 production reference 的舊 runtime island 已移除，legacy compatibility API／database 保留；copied DB、REST、MCP、desktop／390px browser與完整 verify 已通過，正式 runtime adoption 仍是獨立 gate。
- `2026-08-30`：交付 Media Visual Newsroom v1 並完成 live schema v4 adoption。`document_media` 與 representative invariant 保留 Document ownership；GDELT/RSS media 經 rights／display authorization／terms evidence／HTTPS／allowed-host policy fail closed；REST/MCP 共用 optional media projection。Newsroom 只有在 `remote_embed` 成立時顯示來源圖片，否則以純文字版面自然收合；provider-live 仍待逐來源 terms review。
- `2026-08-30`：BBC News World RSS 完成第一個 bounded provider-live media policy。官方 feed thumbnail 只在 `personal_noncommercial` runtime context、BBC attribution、原文連結與 exact `ichef.bbci.co.uk` allowlist 下成為 `remote_embed`；其他 context 與來源維持 fail closed。
- `2026-08-23`：交付 editorial newsroom v1。首頁以 backend-selected highlight 作頭條，提供 live events、latest stories、四領域版面、跨事件／報導／文件搜尋、evidence drawer 與 partial/stale/source-gap 說明；desktop 與 360px browser smoke 通過，既有全屏地圖維持可用。
- `2026-08-23`：交付 Consumer Gateway v1。Schema v3 保存 durable Story/Event changes；REST 與 MCP 共用 contract `1.1` profiles；loopback MCP 通過 modern/legacy protocol smoke。外部 OMI/Kuro adoption 仍屬 M5。

## 延後事項

- 自動對外通知、email、webhook 與付費 provider。
- LLM 自動產生高風險結論或無人工可追溯的「真相分數」。
- PostgreSQL、Redis、message queue、vector database 與微服務拆分；先由容量與可靠度指標觸發。
- 大規模全文搜尋、全文鏡像與長期原始內容保存，需先完成權利與成本評估。

## 風險與依賴

- upstream schema、rate limit、授權與可重散布範圍會變動。
- 多語去重、同事件 clustering、地理定位與來源獨立性比單純 keyword 分類困難。
- 本機 powered-off 期間只能補回 provider 仍保存的歷史資料。
- 公開 API 會引入 authentication、濫用、配額、隱私、內容授權與營運成本。
- 若未先收斂 canonical schema，UI、MCP、OMI 與 Kuro 會各自依賴不同 payload。
