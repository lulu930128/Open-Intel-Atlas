# Company News Precision / Events Contract

使用者授權實作並直接以 omi.ask 驗證。
目標：discovery scope 不冒充 entity evidence；撤回既有 Yahoo target 假關聯；Events 接受 OLA 1.2。
限制：保留原文與 discovery lineage、非 Yahoo 證據、disabled/unknown 語意，Document 不升格 Event。
歷史資料：先 readonly dry-run，bounded backup/apply，保留 before/after audit，原子提交，驗證重跑無變更。
驗收：2330 不再包含已知台生材 6649；多公司關聯不互刪；match 指標、REST/omi.ask、一致性與負向契約。
