# 計畫

1. 純內容比對與 canonical read context；不得裸數字/feed scope 強制命中。
2. 明確 provenance retraction、resolution method、last_match 修正。
3. 1.2 Events 契約與負向回歸；新聞 regression、nested transaction rollback。
4. readonly dry-run、copied DB apply/idempotency，通過後備份正式 DB 與 bounded apply。
5. 重啟受控 runtime，直接 omi.ask 驗收。失敗先修正，不用 current freshness 代替 precision。
