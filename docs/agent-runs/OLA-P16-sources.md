# OLA-20261226-P16 r1 / SOURCES → CORE

基線 main 40ca6e42 加 WIP。入口 src/sources/expanded/index.js 的 expandedSources 由 CORE 唯一接入 atlasSourceRegistry.js 和 release manifest。私有 personal_noncommercial 才啟用，沿用 SOURCE_*_ENABLED、conditionalHttpForSource、createSourceResult、raw_fetch_index、createIntelDocument、既有 pipeline。latest_only、best_effort，不推定歷史完整。

同網址保留穩定 id。版本判定用 raw_metadata.revision_hash（選定正文正規化後 SHA-256，包含文末改稿），再退回 content_hash。既有 content_hash 只含標題摘要與節錄。raw_metadata.product、evidence_kind、original_url（有原始引用時）供對象與證據判斷。發稿未知依 first_seen_at 排序。raw_metadata.claims 依 OLA-P16-contract.md，含 originalTimeZone 與 conditions，CORE 轉成起含迄不含 UTC。帳戶實際餘額未知。受限來源請勿送模型或提供訪客。回退由 CORE 停用對應來源或切回原發行版，保留文件、版本與原始證據。

## r1 來源更新

現有入口已接 P3 / P5。請 CORE 使用 registry.enabled 與個別開關，勿強制全開。OpenAI Help HTML 未確認自動讀取許可，openai-usage-help 預設關閉。改用 learn.chatgpt.com/llms.txt 官方 direct ingestion Markdown、support.claude.com/llms.txt 指定的英文 Markdown、公開 RSS。韓文補充 행진、계획（計畫行進，勿當已發生），AKR20261224141551053。Google 兩個 X 入口均只有 JS 殼，12/24 應以 antigravity-geminireset 的 reported_announcement_at、original_url、claims 及 antigravity-9to5google 的報導作二手線索。12/25 retro-ai-resets 來源時間是 RSS 提供的發帖時間，並非執行時間。

已讀回 src/documents/timeline.js 的 lead evidence，包括 originalUrl、originalVerified 與 reportedAnnouncementAt。未確認的內容皆為 lead。

## 12:35 監督補充，r1

CORE 已將 raw_metadata.original_verified（true 僅直接讀到原發布者，並不證明帳號實現）、original_url、reported_announcement_at 映射至 lead evidence。轉述 status 維持 reported。預告最晚期限存 raw_metadata.claims[].deadlineAt（UTC ISO）、originalTimeZone、conditions 含 deadline_at=...，effectiveFrom / effectiveTo 均不拿來充當預告執行點。已從 timelineDetail 讀回 deadlineAt。完整處理取得的 feed，不再設年份或筆數硬限；未完成就重播整次索引，依 URL 驗證與穩定 id 收斂，沒有另開游標或只走某頁。

MIT 來源現在保留逐篇 RSS category 到 tags 和 revision_hash，供既有分類讀取，不從分頻推定每篇題材。已回歸 CORE mergeDocumentMetadata，revision_hash 變更會清掉來源撤回的標籤。

## AC1 交付與重跑

- 來源入口 [index.js](../../src/sources/expanded/index.js)，另含 products.js、usage.js、google.js、society.js、industry.js、headlineFeed.js。無新增依賴或獨立寫入器。CORE 已在工作樹接入 registry 與發行入口清單。既有正式庫、服務、網站未由 SOURCES 操作。
- 實作採原有 private content gate、來源停用旗標、原站署名連結、限速與原始封存介面。只保留受限標題、時間、必要事實與指紋，MIT 另含逐篇分類。各次請求的原始紀錄為 metadata JSON，不存完整 feed / HTML / Markdown / 圖片，無法由封存還原全文。權利判斷只涵蓋本機個人閱讀，沒有對外轉載或模型摘要授權。
- 每次處理全部合格項目，不按年齡、頁內位置切除。文章清單每次重讀，符合主題的文章逐一檢查，按原站公開索引限定 host 與路徑，請求間隔至少一秒。每個 URL 只沿用成功批次驗證器。304 不等於新版本或完整歷史。部分失敗回 partial，429 交既有退避。中斷後重讀現有清單，以相同識別重播，不具跨次持久逐篇游標，已離開來源清單且未成功擷取的內容無法保證復原。raw_fetch_index 連結實際文章。日期缺時區不虛構發稿時間，observed_at 取實際讀取時刻。
- 官方僅有可解析起迄的直接活動公告具事件資格，原站的其他標題與狀態保留線索。官方確認僅指公告，不代表用戶已獲額度或活動已執行。二手線索明確停用 event_eligible / evidence_support。每筆時間、scope、條件與 manualActionRequired 來自來源可辨識敘述，無支援語法的條件不猜測。original_verified 指原文取得狀態。單純轉述不自動升級。
- E2 覆蓋第 61 筆、超過 20 篇、舊稿、文章局部失敗後新 collector 重跑、304、429、解析漂移、權利、同時戳同網址更正、文末改稿、撤回、獨立重置、倍數、夏令時間、預告期限及真實投影與 timelineDetail。合成資料僅用離線測試。
- 本機 Node 24.14.1，ProjectTestTemp.ps1 執行 77/77，失敗、取消、略過均 0。新增 32（products 10 / google 8 / society 8 / industry 6），相鄰 45（newsroom 11 / recovery 6 / projection 5 / timeline 4 / topics 10 / integrity 9，依總數含動態測試）。收據 temp/run-623f8c090d76429bbe9734a563bebd42/expanded.txt。測試產物依 14 日保留政策，以下從專案根目錄重跑。

~~~powershell
& C:/work/engineering/_shared/project-test-temp/ProjectTestTemp.ps1 -ProjectRoot $pwd.Path -Test {
  node --import ./scripts/lib/test-environment.mjs --test --test-isolation=none "test/expanded-p16*.test.js" test/newsroom-feeds.test.js test/p1-recovery.test.js test/projection-p16.test.js test/timeline-p16.test.js test/topics-p16.test.js test/g1-data-integrity.test.js
  if ($LASTEXITCODE) { throw 'regression failed' }
}
& C:/work/engineering/_shared/project-test-temp/ProjectTestTemp.ps1 -ProjectRoot $pwd.Path -Test {
  node test/expanded-p16-live.mjs --live
  if ($LASTEXITCODE) { throw 'live probe incomplete' }
}
~~~


## AC2 E3 公開來源 + 隔離 SQLite，2026-12-26 台北 12:43:56 至 12:44:28

實測入口 [expanded-p16-live.mjs](../../test/expanded-p16-live.mjs)，正式 registry / createCollector / createHttpClient → :memory: → rebuildBatch → timelineDetail，無 fixture 注入。收據 temp/run-ebe53f5a89934086b13db1beb1f1f6d6/expanded-p16-PdXBfs/probe.json，SHA-256 9DCA021FE7ED22B1A4A516C1538A6176915EEB2D2E965DD0E0B79275F36F796A。30 定義，個人模式預設 29 個啟用來源，29 success / 0 partial / 0 failed，52 次 HTTP 200，退出碼 0。2017 項中 26 略過（Gemini Help 19 含重複、另管專頁及外站；Cloud 7 非 Gemini），1991 份跨來源投影，去重後 1908 份文件、1908 網址，topic projection 已處理 1908，剩餘 0，錯誤 0。未限制摘要、含正文或摘要、缺 raw 連結的文件各 0。所有數量依探測當時來源變動。

| 領域與入口 | 各來源產出（跨頻道未去重） | 界線 |
|---|---|---|
| OpenAI / Anthropic | openai-changelog 209、claude-changelog 50、openai-status 95、claude-status 25、openai-usage-docs 5、claude-usage-help 18、retro-ai-resets 60 | 官方產品與說明文件、事故 RSS、二手重置 RSS |
| Google | google-antigravity-changelog 366、google-antigravity-plans 1、google-gemini-api-changelog 165、google-gemini-api-limits 1、google-gemini-help 110、google-gemini-limits 1、google-cloud-gemini-status 1、antigravity-9to5google 16、antigravity-geminireset 27 | Google Apps 目錄保留標題改稿，limits 專頁比較正文。Cloud 事故不可推及 Apps 或 Antigravity |
| 社會與國際 | yonhap-politics、yonhap-international、yonhap-society、yonhap-local 各 120，ltn-life、ltn-society 各 40，tw-mol-press 60 | 勞動部依 TTL 每 3600 分鐘，可能延遲。跨頻道相同 URL 不另立新稿 |
| 半導體、製造、供應鏈、科學 | mit-semiconductors、mit-manufacturing、mit-supply-chains、mit-quantum-computing 各 50，arm-newsroom 6、nsf-news 15 | 機構新聞、業界公告與研究消息，不推定完整工廠狀態或論文登錄 |

### 自動收錄實例

- [Claude 假期方案](https://support.claude.com/en/articles/19096155-holiday-2026-usage-promotion) 由索引發現。official_confirmed / announced。私有詳情實測活動生效 2026-12-21T19:00Z，至 2027-01-04T00:00Z，2 倍折算 active=true；另一次手動重置至 2026-12-25T07:59Z，active=false。保留 Pro / Max / Ultra / Team / seat-based Enterprise 與帳號或組織建立、方案或席位起始各自條件，門檻 12/21 18:00Z；排除條件仍須回原文核對，個人是否符合未知。無精確發稿時間，不以活動起始倒填。
- [GeminiReset](https://www.geminireset.net/resets/2026-12-24/) 引用 [原貼](https://x.com/_mohansolo/status/2136233307503525904)，reportedAnnouncementAt 12/24 22:51:24Z，originalVerified=false。[9to5Google](https://9to5google.com/2026/12/24/google-antigravity-holiday-quota-reset/) RSS 發稿 12/25 00:28:54Z，該 RSS 未含原貼，不代入另一篇的 URL。兩者均為 reported / lead，scope 僅 google.antigravity，週期未變只來自前者，非全 Gemini App / API。
- [Retro AI Tracker](https://retroaitracker.com/codex-resets/2026-12-25-reset-completed) RSS 自動取得 [Tibo X 2136595292728484104](https://x.com/thsottiaux/status/2136595292728484104)，原貼 HTTP 200 只有 JS 殼，originalVerified=false，reportedAnnouncementAt 12/25 22:49:48Z。部分推出與第二次預告分開。以貼文當地日期轉明日 16:00 PST，時間軸 deadlineAt=2026-12-27T00:00:00.000Z，timeZone=America/Los_Angeles，startAt / endAt / active 均 null。不能確認直接原文、實際完成或個人帳戶。
- [韓聯社學生行進計畫](https://www.yna.co.kr/view/AKR20261224141551053) society.student + society.protest，protest / announced；[勞動部美光勞資回應](https://www.mol.gov.tw/1607/1632/1633/99723/) society.union。兩者皆為線索。未取得湖口廠多事件的完整證據鏈。
- [Arm 晶片設計](https://newsroom.arm.com/blog/sovereign-ai-chip-design) semiconductor.design；[MIT 製造研究](https://news.mit.edu/2026/bridging-mining-innovation-and-operations-1208) science.material；[MIT 量子研究](https://news.mit.edu/2026/physicists-use-light-to-see-atom-without-illuminating-it-1223) science.quantum。分類仍有缺口，[供應鏈頻道基建稿](https://news.mit.edu/2026/3-questions-why-infrastructure-is-entering-defining-era-1028) 僅命中 software.network，[NSF 材料消息](https://www.nsf.gov/news/podcast-programming-nanoparticles-build-new-materials) 未命中，勿將頻道數當作主題召回率。

### 權利、版本與缺口

- [OpenAI 條款](https://openai.com/policies/terms-of-use/) 及 [Anthropic 條款](https://www.anthropic.com/legal/consumer-terms) 有自動存取限制。初探 OpenAI HTML 兩個目錄與 16 篇有結果，非正式啟用證據。採用 [ChatGPT 文件索引](https://learn.chatgpt.com/llms.txt)、[Claude Help 索引](https://support.claude.com/llms.txt) 明列 Markdown 入口及公開訂閱；不推定 robots 或 HTTP 200 授予再利用權。使用者帳號、社群登入與付費介面未接。Google 開發者論壇 RSS 受 robots 限制，未接。9to5Google 只取 [RSS](https://9to5google.com/guides/antigravity/feed/)，[GeminiReset 條款](https://www.geminireset.net/terms-of-service/) 不延伸至 X 文字。
- 依 [韓聯社](https://www.yna.co.kr/rss/index)、[自由時報](https://service.ltn.com.tw/RSS)、[勞動部](https://www.mol.gov.tw/2578/2582/3271/)、[MIT](https://news.mit.edu/terms-of-use)、[Arm](https://www.arm.com/company/policies/terms-and-conditions)、[NSF](https://www.nsf.gov/policies/digital) 公開資訊限制用途。GlobalFoundries feed、Supply Chain Dive 因 robots 或自動存取條件未採用。
- 來源檔 SHA-256 前 12 碼：index B674E1D2F67E、products 351C91824BDC、usage D4F33ECBD661、google 68F0F4980F77、headlineFeed 21DA44934AC8、industry 97A567493A3D、society B6E3013851A2。工作樹未提交。需 CORE 驗證正式發行版本、自然排程、正式資料庫、REST / MCP / 網站。此處未執行 E4。
