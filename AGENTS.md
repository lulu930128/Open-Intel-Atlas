# Open Intel Atlas 開發入口

先看[模組與依賴方向](docs/architecture/RepositoryLayout.md)與[開發及驗證指南](docs/guides/development.md)。以實際 checkout、來源登錄表、schema 與公開契約判定支援範圍。歷史驗收只描述當時的版本與環境。

- 修改前查 Git 狀態，保留其他工作。先找現有責任模組，維持單一的採集、儲存與查詢流程。
- REST 和 MCP 共用能力層。讀取不主動採集。新聞、公告、總經保留原始證據、時間精度與覆蓋缺口。
- 測試從專案根目錄執行。驗證產物只進 `temp/`，使用 [verification-output.mjs](scripts/lib/verification-output.mjs)。正式資料、排程、設定、歷史驗收與備份分開管理。
- 契約變更同步測試與[對外介面](docs/architecture/ExternalInterfaces.md)。正式入口有異動時，同步更新 [release-source.mjs](scripts/lib/release-source.mjs) 的必要路徑。
- 使用 `npm run verify` 驗證工作中的版本，`npm run verify:staged` 檢查候選提交，`npm run verify:rebuild` 檢查已提交版本。依變更風險選擇驗證範圍。
- 交付時分開說明原始碼、乾淨重建、實際載入版本、外部資料及使用者端證據。發布與正式操作依當次授權。
