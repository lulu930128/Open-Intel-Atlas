# Progress

## Status

- Current phase：source、tests、isolated live/API/browser 已完成；正式 Tray runtime adoption 待獨立 lifecycle 任務
- Last updated：2026-09-06 Asia/Taipei

## Completed

- 已完成 proposal、repo、schema、scheduler、Company capability 與 rights preflight。
- 已確認 Yahoo 2330／6488 RSS endpoint 回傳有效 feed；RSS 不提供可信 publisher 欄位。
- Schema v7 已加入 `source_targets`、`source_target_runs` 與 `document_observations`；copied schema v6 DB migration 無 row loss、FK violation 或 integrity error。
- Yahoo 使用 `ATLAS_CONTENT_USAGE_CONTEXT=personal_noncommercial` fail-closed gate；五個初始 target 各自保存 cadence、success/match、failure 與 backoff。
- target-aware collector 在 canonical persistence 成功後才提交 target success；fixture 429 只降級單一 target，其餘四個 target 繼續完成。
- Yahoo Documents 保持 unknown publisher、metadata/summary only、`event_eligible=false`；相同 exact canonical URL 可保存多 observations，不覆寫第一個 Document owner。
- Company `general_news` coverage 已改讀 company-specific target state；successful empty 可 current，但 `last_match_at=null`。
- isolated provider-live：TWSE master 1,094、TPEx master 890、ESB master 363；Yahoo 五個 targets 各 20 observations，共 90 Documents／100 observations／100 Company mentions／0 Events。
- isolated REST/MCP：2330、2317、2454、3035、6488 的 canonical entity、文件排序與 coverage parity 全部通過，GET 前後 canonical row counts 不變。
- Browser：TWSE 2330 與 TPEX 6488 實際頁面皆顯示 canonical company、12 筆可見 Yahoo Documents、`一般新聞 coverage=current`、`0 EVENTS` 與正確 Security relation。
- Yahoo outward Document contract 現在公開 `source_attribution=Yahoo股市`、source policy、discovery provider 與 bounded rights flags；Stocks 頁依 `requires_unmodified_display` 只顯示原始標題、attribution 與原文連結，不加工 RSS 摘要。
- 新增 `company_news_latest_v1` 與 `GET /api/v1/company-news`：同一 canonical Document 一列，後端聚合 Company／Security／ticker，`limit` 上限 50，cursor 綁定 market scope，Company News coverage 不混用其他 finance sources。
- Finance 頁新增獨立「台灣公司新聞」Document lane；既有 Lead／Event stream 語意不變，Yahoo Documents 仍維持 `event_eligible=false`。
- Dynamic target registry 由完整 TWSE／TPEX master snapshot 產生 active Security candidates；預設保留五個 canary，只有 `master_bounded` opt-in 才依 `ATLAS_COMPANY_NEWS_MAX_ACTIVE_TARGETS` 做 bounded rotation。partial／truncated master 不會停用既有 targets，static canary 會補上 canonical Company／Security owner。

## Validation evidence

- `npm run check`：87 files syntax check passed。
- `npm test`：121/121 passed。
- `npm run verify:migration`：schema 6 → 7 copy replay passed；28 個既有 tables row counts 全部不變。
- `npm run verify:company-news-acceptance`：`ok=true`、SQLite integrity `ok`、0 orphan observations、0 body excerpts、0 promoted Events。
- `npm run verify:company-news-runtime -- http://127.0.0.1:43220`：五家公司 REST/MCP parity 與 GET read-only parity passed。
- 隔離 port 43223 live refresh：Yahoo 5 targets 共處理 100 items／100 Documents、0 Events；`verify-company-news-runtime` 的五家公司 REST/MCP、Company News API、rights、coverage 與 GET storage parity 全部通過。
- Browser port 43223：Finance Company News section visible、20 cards、2 multi-company cards、`5 / 1984` limited targets、`best_effort`、`Yahoo股市`；點入 TWSE 2330 後 12 Documents、general news current、policy message 可見，兩頁 console logs 皆為 0。
- 真實 master bounded-registry 隔離驗收：從 1,984 個 active TWSE／TPEX securities 建立 1,984 個唯一 targets，只啟用設定上限 50；同一 DB 重啟後仍為 1,984／50，duplicate growth = 0，未執行 Yahoo provider fetch。

## Decisions made

- 採 additive schema v7，不改寫既有 schema v6 Company identity。
- 正式 DB 與 Tray runtime 不在本輪直接修改；runtime acceptance 使用隔離 DB/port。

## Known issues / risks

- Yahoo RSS 使用受個人非商業條款限制，必須明確 runtime opt-in。
- Dynamic registry foundation 已完成，但預設不掃全市場；正式 capacity／rate-budget 核准前維持五個 canary，IR registry、CNA 與通用文字 resolver 留待後續 release train。
- 正式 Tray／8890 runtime 尚未採用本輪 source；本輪依使用者先前分工只驗證隔離 runtime，未重啟 Tray、未 migration 正式 DB。

## Next step

- 由獨立 Tray lifecycle 任務執行正式 DB backup、schema 7 adoption、`personal_noncommercial` runtime opt-in 與 8890 browser acceptance；在該 gate 完成前不宣稱正式 runtime ready。
