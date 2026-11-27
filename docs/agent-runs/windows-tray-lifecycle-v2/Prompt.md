# Windows 托盤 lifecycle v2

## Goal

- 修復 tray 被非正常中止後 backend 繼續存活、正式 ownership 斷裂且 tray 不會自行恢復的問題。

## Non-goals

- 不建立 Windows Service、第二套 backend owner 或新的永久 port。
- 不接管、不停止不屬於此 tray 的既有 listener。
- 不修改新聞資料、SQLite schema、provider 或 UI contract。

## Hard constraints

- 保留 current-user interactive Scheduled Task 與 single-instance tray owner。
- 只處理可證明由此 repo／tray 建立的 process；不得依 image name broad-kill。
- 保留 dirty worktree 的其他既有修改。

## Context

- Repo: `C:\project\Open Intel Atlas`
- 2026-08-30 runtime evidence：tray PID `23520` 已不存在，backend PID `25876` 仍監聽 `127.0.0.1:8790`，parent 指向已消失的 tray。
- Scheduled Task 最近結果為 `0xC000013A`；tray log 無正常 shutdown，Task Scheduler Operational log 當時未啟用。

## Deliverables

- Kernel-owned backend cleanup，讓 tray handle 關閉時同步終止自己建立的 backend。
- 短命 recovery task 的 bounded self-recovery；它只啟動原本的 tray task，不成為 backend owner。
- Self-test、隔離 smoke、正式 runtime ownership 與 recovery 驗證。

## Done criteria

- PowerShell AST parse、tray self-test 與 repo regression 通過。
- 正式 tray task 為 interactive／`IgnoreNew`／logon trigger；recovery task 為週期短命檢查。
- 使用者從 tray 主動結束時不會被 recovery 立即拉起。
- 正式 runtime 為 tray → backend child，8790 只有預期 owner。
- 硬中止隔離 smoke 中 backend 不會成為 orphan，且 recovery trigger 可重建 tray/runtime。

## Open questions / assumptions

- 目前無法由歷史事件確定送出 control termination 的 actor；本輪先消除其 orphan 後果並補 self-recovery。
