# Plan

## Milestones

1. 收斂 ownership 修復
   - Scope: `scripts\atlas-tray.ps1`。
   - Acceptance: backend 綁入 `KILL_ON_JOB_CLOSE` Job Object；綁定失敗 fail closed。
   - Validation: PowerShell AST parse、`npm run tray:selftest`。

2. 補上 bounded self-recovery
   - Scope: `scripts\install-atlas-logon-task.ps1`、`scripts\atlas-tray-recovery.ps1`、README。
   - Acceptance: 主 task 只保留 logon；短命 recovery task 每分鐘檢查、`IgnoreNew`、無 idle stop；主動退出可暫停 recovery。
   - Validation: `-WhatIf`、recovery no-op 與 exported task XML inspection。

3. 採用與 runtime 驗收
   - Scope: 已驗證的 orphan PID、既有 `Open Intel Atlas` Scheduled Task。
   - Acceptance: 精確清除 orphan 後只由正式 task 啟動；tray/backend lineage、health 與 bounded recheck 成立。
   - Validation: PID/parent/command/listener、`/api/v1/health`、tray log。

4. Recovery acceptance
   - Scope: 正式 tray 的一次受控中止。
   - Acceptance: Job Object 同步清除 backend，下一次 recovery trigger 重建 single-instance tray/backend。
   - Validation: task result、PID turnover、唯一 8790 listener、health、log。

## Stop-and-fix rules

- Job Object 建立或 process assignment 失敗時，不保留新 backend。
- Runtime identity 不一致時不停止、不接管，維持 fail closed。
- 任何測試失敗先修正；不以反覆 restart 掩蓋 lifecycle defect。

## Decisions

- 2026-08-30：保留 tray 為唯一 owner；用 Job Object 解決硬中止繞過 PowerShell `finally` 的缺口。
- 2026-08-30：recovery trigger 不直接掛在長駐 task，避免每分鐘污染主 task 的 last result，也保留使用者主動退出語意；短命 recovery task 只負責啟動原本的唯一 owner。
