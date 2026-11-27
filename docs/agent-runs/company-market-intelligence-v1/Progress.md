# Progress

## Status

- Current phase：Taiwan Company Intelligence remediation 已完成 source、test、isolated live、REST／MCP 與 Browser gates；正式 Tray runtime adoption 尚未執行
- Last updated：2026-09-06 Asia/Taipei

## Completed

- Phase 0：runtime clock 已注入 Server、Collector、Scheduler 與 Capability envelope；固定歷史 fixture 不再依賴 wall clock。
- Phase 1：契約採 upstream outcome partition 與 non-exclusive projection counts；公司名稱只允許正式 master 更新。
- Phase 2：Schema v6 已加入 official identifiers、relations、resolution ledger、Document mentions、Story links 與 complete snapshot membership。
- Phase 3：Source Result v2 加入 `master_items`；每個 upstream master item 在獨立 Store-owned transaction 寫入，item 失敗會 rollback 該 item、繼續批次並把 snapshot 降為 partial/non-authoritative。
- Master 與重大訊息 adapter 對非陣列 payload、空 master、malformed required fields、HTTP 304 全部 fail closed，不再把無法證明的資料宣告成完整快照。
- Phase 4：structured identifier → unique exact alias resolver、unresolved ledger、Story aggregation、Event canonical projection 已接通；legacy raw-metadata Company 建構與 Company hard-code 已移除。
- Phase 5：shared Company capabilities 已提供 list、profile、events、evidence、relations、snapshot；REST 與 MCP 共用同一實作。
- Company list／events／evidence／relations 採 stable secondary ordering、opaque filter-scoped cursor、bounded page size 與 serialized item byte budget。
- Company coverage 改為 entity-specific `company_master`、`official_disclosure`、`general_news` slices；finance domain state 另存於 `domain_state`，不再拿其他金融來源健康度冒充公司 coverage。
- Phase 6：TWSE 上市、TPEx 上櫃與 TPEx 興櫃 company master 已接通；TWSE／TPEx 重大訊息提供 structured issuer hint，共 37 sources、30 enabled。
- Acceptance script 新增 orphan Story link、orphan snapshot member、complete snapshot/source-run/count invariants。
- Phase 8：`/stocks.html` 直接顯示 entity-specific coverage slices；partial／missing／unknown 與 master completeness 可見。

## Validation evidence

- Targeted Company regression：Company UoW、coverage、capabilities、pagination、Taiwan sources 全數通過。
- Full `npm run verify`：syntax check 80 files；108/108 tests passed。
- Live no-write provider probes：
  - TWSE master：1,094/1,094 processed，2,181 entities，1,094 relations。
  - TPEx 上櫃 master：890/890 processed，1,780 entities，890 relations。
  - TPEx 興櫃 master：363/363 processed，726 entities，363 relations。
  - TWSE 重大訊息：9/9 documents；TPEx 重大訊息：5/5 documents。
- Isolated live DB：5 個 source runs 全部 success；4,688 entities、4,687 identifiers、2,347 relations、3 complete snapshots、14 mentions／Story links。
- DB acceptance：0 orphan identifier／relation／mention／Story link／snapshot member、0 invalid complete snapshot、0 duplicate active identifier；`PRAGMA integrity_check = ok`。
- Live REST/MCP parity：TWSE 6949、TPEx 6617、ESB 1260 的 snapshot data 與 entity-specific coverage 完全一致。
- Company directory cursor：前兩頁無重複；REST／MCP page 1 parity；Company 與 relation pagination 均回報 byte budget。
- Cache-only read：重複執行 Company GET 前後，`atlas.sqlite`／WAL／SHM 的長度與 last-write time 全部不變。
- Browser acceptance：
  - TWSE 6949 顯示沛爾生技醫藥股份有限公司、1 Event、1 official Document，master／disclosure `current`。
  - ESB 1260 顯示富味鄉食品股份有限公司與 official master relation，disclosure `missing`、general news `unknown`，不把缺資料偽裝為完整。
  - Browser console warning/error：0。

## Decisions made

- Company 與 Security 分離；ticker 屬於 Security，Company 透過 `listed_as` relation 解析。
- 以 authority + scope + normalized value 保護 active official identifier 唯一性，避免不同市場同代號碰撞。
- Raw payload archival cap 與 adapter processing completeness 分開；前者只產生 warning，不會把完整處理誤標為 partial。
- 只有 verified complete snapshot 才具有 authoritative absence 語意；partial／empty／malformed／304 不得觸發 lifecycle absence。
- 興櫃目前只接 official company master；未找到可證實為興櫃重大訊息的正式 API contract，因此 `official_disclosure` 如實保持 `missing`，不套用上櫃 endpoint。
- 一般新聞 resolver 仍是獨立 release train；Company v1 不以文字猜測建立 canonical Company。
- Tray／VBS／port lifecycle 不在本任務內；所有 acceptance 使用隔離 port 8891 與獨立 DB。

## Known issues / risks

- Complete master absence 目前只建立 snapshot ledger，尚未自動 inactivate 公司；這是刻意的 fail-safe。
- Consumer contract 仍為 1.2；本次新增 profiles 與 pagination metadata 是 additive，正式 release/version bump 應在 publication gate 另行決定。
- 正式 8790／Tray runtime 未重啟或採用本次 source；隔離驗收不可等同於正式 runtime adoption。
- OMI／Kuro 尚未採用 Company capabilities；consumer adoption 是後續獨立 gate。

## Next step

- 若要發布或切正式 runtime，下一步應做 exact-scope release、正式 runtime identity/adoption 與 OMI／Kuro consumer acceptance；不要把本次 isolated acceptance 當成 Tray 已更新。
