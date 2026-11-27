# Plan

## Milestones

1. Schema v7 與 target/observation contracts
   - Scope：additive migration、Store methods、copied/empty DB compatibility。
   - Acceptance：target identity 唯一、run/observation lineage 有 FK、migration idempotent。
   - Validation：`node --test --test-isolation=none test/schema-company-news-v7.test.js`

2. Target-aware collector 與 Yahoo adapter
   - Scope：bounded due-target selection、per-target result isolation、rights gate、RSS normalization。
   - Acceptance：empty/304/success/timeout/429/malformed 分開記錄；新聞不升 Event。
   - Validation：`node --test --test-isolation=none test/taiwan-company-news-v1.test.js`

3. Coverage 與 outward parity
   - Scope：target-specific current/last-match/document count、Company REST/MCP projection。
   - Acceptance：source success 不冒充 target success；REST/MCP 讀相同 canonical evidence。
   - Validation：company coverage/capability tests 與 protocol smoke。

4. Isolated live/product acceptance
   - Scope：隔離 DB/port、bounded Yahoo live、REST、MCP、browser DOM/network。
   - Acceptance：五個 targets 可用且 Company mapping 正確；GET 不觸發 provider I/O/write。
   - Validation：bounded collection script、API probes、browser screenshot/DOM。

5. Rights／attribution outward contract
   - Scope：Source Registry、Document projection、Stocks consumer 與 fixture tests。
   - Acceptance：「Yahoo股市」attribution、publisher unknown、原文連結與 display policy 分開保存／呈現。
   - Validation：`node --test --test-isolation=none test/taiwan-company-news-v1.test.js test/company-capabilities-v1.test.js test/stocks-page-model-v1.test.js`

6. Finance Company News projection
   - Scope：Store query、`company_news_latest_v1` capability、`GET /api/v1/company-news`、Finance-only frontend lane。
   - Acceptance：Document 與 Event 不混；一篇 Document 一列；companies／securities 由 backend aggregation；cursor 與 limit bounded。
   - Validation：`node --test --test-isolation=none test/taiwan-company-news-v1.test.js test/newsroom-domain-navigation-v2.test.js`

7. Bounded dynamic target registry foundation
   - Scope：static/dynamic ownership、complete-master candidate query、opt-in config、target reconciliation 與 health metadata。
   - Acceptance：預設五個 canary；dynamic mode 只啟用設定上限；partial master 不停用；restart idempotent。
   - Validation：`node --test --test-isolation=none test/taiwan-company-news-v1.test.js`

8. Source／isolated product validation
   - Scope：regression、migration、isolated API/browser；不碰正式 Tray／DB。
   - Acceptance：全部 targeted tests、migration、REST、Finance browser 與 GET request-boundary proof 通過。
   - Validation：`npm run verify`、`npm run verify:migration` 與 isolated browser smoke。

## Stop-and-fix rules

- migration row loss、FK failure、Document primary ownership被 discovery 覆寫時立即停止。
- target failure 影響其他 target、empty 被當 missing、source health 冒充 target current 時立即停止。
- Yahoo usage context 未 fail closed、文章被 promoted Event、或保存完整全文時立即停止。
- fixture/regression、REST/MCP 或 browser 任一必要 gate 失敗時先修正再繼續。
- attribution／rights 在 outward response 或 UI 遺失時，不進正式 runtime adoption。
- dynamic target reconciliation 若會因 partial master 或 restart 誤停用 targets，立即停止。
- 全市場 request budget 尚未核准前，不把 dynamic mode 預設打開。

## Decisions

- 2026-09-06：先做 target/observation foundation，再接 Yahoo MVP。
- 2026-09-06：Yahoo 僅為 discovery provider；RSS 未提供 publisher 時保持 unknown。
- 2026-09-06：一般公司新聞預設 held，不建立 Event。
- 2026-09-06：Finance 先以五個 canary 完成 vertical slice，再擴 target population。
- 2026-09-06：dynamic registry foundation 採 explicit opt-in 與 bounded max；OMI portfolio 不在此任務內。
- 2026-09-06：正式 Tray adoption 維持獨立 gate，由 lifecycle 任務完成 owner/restart 後再執行。
