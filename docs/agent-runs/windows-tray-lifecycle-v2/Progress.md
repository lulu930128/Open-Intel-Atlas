# Progress

## Status

- Current phase: runtime adoption pending explicit restart approval
- Last updated: 2026-08-30 17:48 Asia/Taipei

## Completed

- 證實 8790 backend 存活但 tray parent 已消失；不是通知區域 overflow。
- 證實 Scheduled Task 最近結果 `0xC000013A`、tray log 無正常 shutdown、WER 無 crash evidence。
- 完成 Job Object 與短命 recovery task 的 source 實作。
- 已精確清除最初的 orphan PID `25876`，並以過渡版 task 恢復 tray PID `40844` → backend PID `51372`；health `ok`、version `1.3.0`。

## Validation evidence

- 3 個 PowerShell script AST parse：0 errors。
- `npm run tray:selftest`：Job Object create、process assignment 與 kill-on-close 全部通過。
- `node --test --test-isolation=none test/backend-v1.test.js`：3/3；`test/scheduler-freshness-v2.test.js`：7/7。
- `npm run verify`：syntax 40 files；35/35 tests passed。第一次 full run 的兩個共享環境 flake 經 targeted rerun與第二次 full run確認通過。
- 雙 task installer `-Force -WhatIf`：主 task 與 recovery task 定義都可建立；主 task 正常執行時 recovery no-op 不改變 tray PID。
- 最終雙 task runtime adoption 與受控 recovery acceptance：尚未執行；額外正式重啟需要使用者明確授權。

## Decisions made

- 不把現有 orphan 誤認為正式 runtime adoption。
- 不新增 service 或第二個 backend owner；recovery task 只啟動既有 single-instance tray task。
- 無中斷複查發現同 task recurrence 會污染主 task last result 且破壞主動退出語意，因此改為獨立短命 recovery task 與 pause marker。

## Known issues / risks

- Task Scheduler Operational log 在事故發生時未啟用，無法還原本次 control termination 的 actor。
- 目前正式 runtime 健康且已有 Job Object ownership，但仍使用過渡版「主 task 自帶 recurrence」定義；最終短命 recovery task source 尚未採用。
- 正式排程採用會短暫重啟 Atlas；受控硬中止驗收是另一個需明確授權的動作。

## Next step

- 使用者明確同意一次 Atlas runtime 重啟後，重新解析 identity、註冊雙 task、啟動並做 bounded ownership／health 複查。
