# Plan

## Milestones

1. Phase 0 — Freeze 與 deterministic baseline
   - Scope：確認 dirty worktree；在 runtime/capability context 注入共享 clock，test fixture 使用固定 clock，production 仍使用 real clock。
   - Acceptance：不放寬 freshness window、不全域 mock `Date`；在不同系統日期執行仍得到相同 brief selection。
   - Validation：`npm run check`、targeted brief/backend tests、`npm test`、`npm run verify`。

2. Phase 1 — Foundation contract freeze
   - Scope：更新 `DataModel.md`、`SystemArchitecture.md`、`IntelligenceLayer.md`、`ExternalInterfaces.md`；定案 Entity/Security ID、identifier scope、relation direction、count、transaction、snapshot、coverage、cursor 與 byte-budget contract。
   - Acceptance：四份 architecture docs 對 canonical flow 無矛盾；OIA／OMI ownership、unknown/partial semantics 與 read boundary 明確；決定台灣 issuer key 或保留明確 blocker。
   - Validation：contract fixtures／schema sketches review、文件連結與 `git diff --check`。

3. Phase 2 — Schema v6 與 copied-DB migration
   - Scope：新增 identifier、relation、resolution run、unresolved mention、document mention、story link、master snapshot/membership tables；擴充 aliases、sources 與 source_runs audit fields。
   - Acceptance：empty DB 與 v5 copied DB 都能升級；既有 entities/aliases/event links/counts 不丟失；migration 不做 reprocess/provider I/O。
   - Validation：`node --test --test-isolation=none test/schema-entity-v6.test.js`、`npm run verify:migration`、copied DB row-count／FK／index comparison。

4. Phase 3 — Source Result v2 與 Store-owned Unit of Work
   - Scope：新增 `createSourceResult({...})`、legacy wrapper、truthful counts/completeness/warnings；建立 entity master item 與 document vertical slice Unit of Work。
   - Acceptance：document-only、entity-only、mixed source、304、partial、truncated、single-item failure 都有一致結果；無 nested transaction；raw fetch/source run lineage 完整。
   - Validation：source contract tests、transaction rollback/idempotency tests、`upstream = processed + skipped + failed` invariants、full regression。

5. Phase 4 — Shadow Entity pipeline
   - Scope：`entities/normalize`、deterministic resolver、resolution runs、unresolved queue、Document mentions、Story links、Event projection；legacy Event company extraction 保留 shadow comparison。
   - Acceptance：fixture 同時輸出 legacy/new parity report；canonical overwrite、ambiguous auto-link、event link loss 一律 blocker；company hard-code 尚不移除。
   - Validation：2330/TSMC/TSM/NVDA/NVIDIA/MU/ON/IT/AI/005930 fixtures、apply-twice、same-source rerun、copied DB bounded shadow plan。

6. Phase 5 — Shared Entity capabilities、REST 與 MCP
   - Scope：在 `atlasCapabilities.js` 建立 entity resolve/detail/documents/stories/events/relations；REST/MCP 只綁 capability；加入 profiles、cursor 與 byte budget。
   - Acceptance：transport 不直接讀 Store；route ordering 正確；GET 無 provider I/O／DB write；REST 與 MCP structured content parity。
   - Validation：API contract tests、MCP modern/legacy protocol smoke、pagination duplicate/skip/filter-scope/byte-budget tests、read-only DB identity check。

7. Phase 6 — Taiwan vertical slice 與 snapshot safety
   - Scope：先做官方 provider preflight，再新增 TWSE／TPEx／Emerging master 與 TWSE／TPEx official disclosure；移除 TWSE silent `slice(0,100)` 或 truthful partial；寫入 structured entity hints。
   - Acceptance：listed／OTC／emerging 皆可 resolve；Company ↔ Security relation、official Document mention、Story/Event projection、entity coverage 成立；完整 snapshot 才能產生 inactive candidate。
   - Validation：fixture adapters、`1000 → partial 100` no-inactivation test、bounded provider-live、copied DB、isolated runtime、TWSE + current TPEx + current Emerging dynamic samples。

8. Phase 7 — Cutover 與 formal runtime acceptance
   - Scope：分析 shadow divergence；通過後切換 Event entity projection，移除 company hard-code production path；採用 Schema v6/runtime contract。
   - Acceptance：唯一 production Entity truth；source/test、migration、runtime、REST/MCP evidence 分層成立；版本只在 gate 完成後決定是否升 `1.4.0` / contract `1.3`。
   - Validation：runtime identity、schema/storage stats、lineage、health、entity capabilities、REST/MCP parity、bounded stability recheck。

9. Phase 8 — Stocks static page
   - Scope：`stocks.html`、`stocks.js`、`stockPageModel.js`、`stocks.css`；只顯示 backend projection 與 entity-specific coverage。
   - Acceptance：無 title/symbol matching、無 provider fetch/write；desktop/390px 顯示 identity、official/news、Story/Event、freshness、partial/missing/error states。
   - Validation：model unit tests、syntax、browser DOM/console/network、desktop/390px screenshot、read-only DB identity check。

10. Phase 9 — Cross-market corporate primary sources
    - Scope：SEC Company Master/filings、EDINET、OpenDART 各自成獨立 release train；先 identity + official documents，再考慮 macro/news。
    - Acceptance：每個 provider 通過 official docs/auth/rights/rate/history/completeness preflight；missing key disabled；不擴張 OIA market semantics。
    - Validation：fixture、malformed/empty/403/429/timeout、bounded live、entity lineage、runtime capability acceptance。

11. Phase 10 — Optional domain expansion and consumer adoption
    - Scope：BOJ/BOK/e-Stat/KOSIS/BEA/BLS/EIA、KMA、TIPO/KIPRIS、GDELT finance/商業 aggregator，以及 OMI/Kuro integration；每組獨立批准。
    - Acceptance：primary producer/aggregator lineage 不混淆；routine observations 不自動成 Event；OMI/Kuro 實際 consumer adoption 與 backend release 分開驗收。
    - Validation：provider-specific fixtures/live probes、consumer runtime evidence、truthful degraded-state tests。

## Gate sequence

每個涉及 production data/contract 的 phase 依風險走以下順序；不適用的 gate 要明確標示 N/A，而不是略過：

```text
source tests
→ schema / migration
→ copied real DB
→ isolated runtime
→ bounded provider-live
→ REST / MCP
→ UI
→ OMI / Kuro adoption
```

## Stop-and-fix rules

- Phase 0 full baseline 未 deterministic green，不進 Schema v6。
- copied-v5 migration 有 row loss、FK/index 異常、canonical overwrite 或 irreversible ID rename，停止 migration。
- count partition 不成立、projection counts 被 double-count、unknown 被寫成 0，停止 Source Result adoption。
- snapshot 不完整、unexpected count drop 或 completeness 無法證明時，不允許 inactive/delisted transition。
- Unit of Work 出現 nested transaction、partial atomic write 或無 source/raw lineage，停止 pipeline cutover。
- shadow parity 出現 unexplained entity loss/mislink，保留 legacy production path但不得讓兩套 truth 同時 outward；先修正再 cutover。
- REST/MCP payload、cursor scope、coverage/freshness/warnings 不一致，不發布 entity contract。
- GET/REST/MCP/UI 觸發 provider I/O、reprocess 或 DB write，視為架構 blocker。
- provider 官方 contract、auth、rights、rate limit 或 completeness 未證實時保持 disabled，不用 browser spoofing 或非正式 endpoint 繞過。
- runtime identity、schema adoption 或 consumer adoption 缺證據時，只能回報 source-ready/partial，不宣稱完成。
- 若變更會覆蓋既有 Tray/README dirty worktree，停止並重新切分 scope。

## Decisions

- 2026-09-06：附件只作 proposal evidence；計畫以 repo source truth 與已確認產品文件為準。
- 2026-09-06：採單一 Entity Foundation，不建立 stock-specific DB、第二套 Store 或第二套 change ledger。
- 2026-09-06：修正原提案的 count 公式；upstream outcome 是互斥分區，Document/Entity/Relation 是非互斥 projections。
- 2026-09-06：Schema v6 納入 master snapshot + membership audit，否則無法安全證明 delisting/transfer absence。
- 2026-09-06：選用 Store-owned bounded Unit of Work；不由 adapter、resolver 或 transport 持有 transaction。
- 2026-09-06：shared capability 可先用 fixtures 建立，但正式 contract/version adoption 必須等 Taiwan vertical slice 與 REST/MCP acceptance。
- 2026-09-06：Stocks UI 在 canonical Entity path 與 runtime contract 通過後才施工。
- 2026-09-06：Tray 啟動/port 問題完全排除於本計畫，由另一個 task 處理。
- 2026-09-06：remediation acceptance 以隔離 DB／port 執行；正式 8790／Tray adoption、publication 與 OMI／Kuro adoption 保持獨立 gate。
- 2026-09-06：興櫃先只採用已由 TPEx Swagger 與 live payload 證實的 `mopsfin_t187ap03_R` company master；不猜測或借用未證實的 disclosure endpoint。
