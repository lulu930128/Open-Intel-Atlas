# 完成紀錄

## 修正

- OMI Event consumer 1.1 -> 1.2；1.1 與 2.0 均維持拒絕，body excerpt / URL / decision gates 不變。
- OLA canonical owner 提供唯讀 target context，adapter 用 title / RSS summary 比對唯一名稱別名或明確 ticker 語法。
- 不以 feed query、裸數字、category 或 tags 作實體證據；保存 content_identity_match / matched_text / validator provenance。
- 精確撤回 Yahoo target-derived hints，保留其他 target／其他 owner 證據與 discovery lineage。
- last_match_at 只由 validated match 更新；NO_ENTITY_MATCH、IDENTITY_UNAVAILABLE 留在 target run warnings。
- 嵌套 transaction 使用 savepoint，歷史修復整批原子性；readOnly store 不執行 schema 初始化。

## 驗證

- OLA targeted regression: 27 passed；syntax 92 files passed。
- OMI news / Event regression: 29 passed，含 previous / unknown contract rejection。
- Architecture checker PASS，23 actual / 23 declared debt，沒有新增 debt。
- 新測試含 6649 false positive、裸數字誤中、identity unavailable、多 target／不同 owner 撤回保護、兩字唯一公司別名、nested rollback、idempotency、fetch success / match separation。
- 副本資料核對：documents 除 metadata 外完全一致，observations/source_runs/source_target_runs 未變，非 Yahoo mentions 未變。

## 歷史資料

- 初始 readonly dry-run 掃描 91 篇、100 個 target scope：60 matched / 40 not_matched。
- 一致性副本 apply：91 篇、84 Story 關聯；重跑 0 變更。
- 正式離線 backup / apply：91 篇、84 Story 關聯；重跑 0 變更。
- QA 發現鴻海等唯一兩字別名被過度排除，補正後重新備份並更新 25 篇／25 Story；最終重跑 0 變更。
- 正式原始備份：.tmp/company-news-precision/formal-before.sqlite；短別名修正前備份 formal-before-alias.sqlite。
- dry-run / copied / formal before-after 報告留在本目錄；含 exact provenance，不作為 source registry。
- 文件、原文、discovery observations 均未刪除；歷史 last_match 重算使用原始 target run 時間，不使用修復時間。

## Runtime / MCP

- 受控停止 OLA Tray 並使用既有 recovery pause，避免採集與 apply 競爭；完成後啟動 Tray，pause 已清除。
- OMI 透過 LauncherAction RestartServices 重啟。正式 OLA 8890 / OMI 8458。
- 正式 MCP omi.ask 2330 company_documents：available，13 篇，false-positive doc 0e2e3e4722ac04420c4d7cf0 不在結果，content_identity_match / confidence 0.9。
- 正式 MCP omi.ask 2330 news.events：contract 1.2，ready_empty，沒有 shadow_disabled / contract mismatch。
- 最終正式 MCP omi.ask 2317 company_documents：available，11 篇，含鴻海兩字名稱新聞。
- Documents facts_usable=true / decision_usable=false；Events 空資料 facts_usable=false。
- 來源仍維持原先 5 檔 bounded scope；本次沒有全市場採集。未 commit / push。

## 限制

比對只涵蓋 feed 標題與摘要；不確定內容保留 discovery，不列為目標公司 evidence。
confidence=0.9 是規則分級，不代表新聞事實正確或可交易。Events ready_empty 不是沒有事件的證明。
