# OLA AI Reader P1、P2 來源驗收

2026-12-29，台北時間。範圍為候選包、隔離 SQLite、官方公開訂閱及既有資料唯讀查核。正式採用與前端另驗。

## 入口與權限

逐站查訂閱頁、RSS discovery、回應及適用限制。可用代表官方提供個人閱讀入口。只在 `personal_noncommercial` 情境使用 RSS／Atom，僅保留原標題、來源、時間、連結、驗證資訊。無文章爬取、全文、圖片、翻譯或模型。RSS 供應不推定有商用、重製或再散布權。一般條款對自動擷取的限制仍適用，尤其 [OpenAI](https://openai.com/policies/terms-of-use/) 及 [Vox Media](https://www.voxmedia.com/terms-of-use/) 僅採官方明列的訂閱功能，不延伸為站內抓取。

| 官方證據 | Registry 與實際入口 | 排程分鐘 | HTTP 200 首輪入庫與讀回 | 歷史範圍 |
| --- | --- | ---: | ---: | --- |
| [OpenAI News 的 RSS](https://openai.com/news/) | [openai-news](https://openai.com/news/rss.xml) | 60 | 100 | 本次 XML 有 1,492 項。每次 100，重疊 10，次頁新增 90 |
| [Google Research](https://research.google/blog/) | [google-research](https://research.google/blog/rss/) | 120 | 100 | 當期 RSS |
| [Google DeepMind](https://deepmind.google/blog/) | [google-deepmind](https://deepmind.google/blog/rss.xml) | 120 | 100 | 當期 RSS |
| [Hugging Face](https://huggingface.co/blog) | [huggingface-blog](https://huggingface.co/blog/feed.xml) | 60 | 100 | 官方 self 與 next 驗證，p=1 新增 100，含社群文章 |
| [TechCrunch 訂閱規則](https://techcrunch.com/rss-terms-of-use/) | [techcrunch-ai](https://techcrunch.com/category/artificial-intelligence/feed/) | 30 | 20 | 當期 RSS，署名與原連結 |
| [The Verge AI](https://www.theverge.com/ai-artificial-intelligence) | [verge-ai](https://www.theverge.com/rss/ai-artificial-intelligence/index.xml) | 30 | 10 | 當期 Atom |
| [Ars Technica 訂閱頁](https://arstechnica.com/rss-feeds/) | [ars-technology](https://feeds.arstechnica.com/arstechnica/technology-lab) | 60 | 20 | Technology Lab 含非 AI，當期 RSS |
| [WIRED 訂閱頁](https://www.wired.com/about/rss-feeds/) | [wired-ai](https://www.wired.com/feed/tag/ai/latest/rss) | 60 | 10 | 當期 RSS |
| [Anthropic News](https://www.anthropic.com/news) | 未啟用 | — | — | HTML 200，未宣告 RSS，/news/rss.xml 404 |
| [Anthropic Research](https://www.anthropic.com/research) | 未啟用 | — | — | HTML 200，未宣告 RSS，/research/rss.xml 404 |

Anthropic 根 /rss.xml 亦為 404。[官方條款](https://www.anthropic.com/legal/consumer-terms) 限制擷取及自動存取。robots 允許索引不足以給予另建爬蟲的許可，兩入口待提供官方訂閱或明確授權。

## 採集與增量

沿用 Registry、排程租約、原 HTTP、文件正規化、去重、原始資料精簡收據與 source_recovery。每次一個請求，增量來源沿用 provider_history，歷史與現況輪替，next_page 只在排程成功且完整解析本頁後推進。歷史片段不得更新現況驗證標記，304 不前推。上游變動的偏移分頁無法證明完整歷史，故不寫 complete_through。無下一頁契約的入口保留 latest_only。未驗證全部歷史末頁。

單源回退在原有設定入口把 SOURCE_<大寫 ID，連字號改底線>_ENABLED 設為 false，例如 SOURCE_OPENAI_NEWS_ENABLED。重新載入後核對 registry、排程停用。保留文件、run、checkpoint、原始封存。程式回退沿現有換版流程，不還原資料庫。

## NVIDIA

* [Newsroom RSS](https://nvidianews.nvidia.com/releases.xml) 在 12/29 03:16、10:42:39 出現 ENOTFOUND，10:42 該次耗時 11,099 ms、無 HTTP 回應。10:48:05、10:53:15、10:58:32 均 304。僅可判定當次主機名解析失敗，無法由此定位 DNS 供應方。最近 200 為 UTC 12/22 18:01:58，channel pubDate UTC 12/22 17:56:08，第一篇項目 UTC 12/14 17:00:57。當期 20 篇以 canonical URL、時間和標題查原庫皆相同，未發現當期缺稿。
* [Developer Atom](https://developer.nvidia.com/blog/feed/) 在 10:09:40 為 304。最近 200 為 UTC 12/21 21:35:08，最新稿 UTC 12/18 17:00。當期 100 篇中原庫 13 篇吻合，其餘 87 篇介於 UTC 10/16 至 12/11，早於 UTC 12/19 首次採集時的七日窗。候選依官方 Atom 現有項目擴充至全頁，保留原有出版者歸屬，在尚無新版快照證據時取消條件請求，避免舊 ETag 阻擋補讀。實測 100/100。兩入口均拒絕無驗證標記的 304。

## 測試憑據

* 共用入口與候選專用清冊執行 `node test/ai-reader-sources-live.mjs --live`。run-71610904c7a04912bb5f3d681d821d2c，exit 0。八新來源 460，兩 NVIDIA 120，首輪共 580 筆；逐筆對照 feed 正規化標題、URL。相同原文再送 collector，新增 0，原 580 筆保留並更新觀測。另測兩歷史片段共新增 190。關閉後唯讀重開磁碟 SQLite，核對首輪 580 筆標題、URL、時間，quick_check ok。收據在 verification/20261229-ai-reader/ai-source-receipts.json。
* `node --import ./scripts/lib/test-environment.mjs --test --test-isolation=none test/ai-reader-sources.test.js test/newsroom-feeds.test.js test/ola-core-p126.test.js test/ola-reader-r79.test.js` 在 run-8e794e09aacc4fb790af0bbf025bfdb7 共 32/32 通過，0 跳過，exit 0。排程租約、重開、分頁、429、304、DNS 故障恢復均使用隔離測試替身。正式排程另驗。
* 舊版 Developer 的零筆重播已定位為七天窗，修正後全頁成功。整合者的 P6 輸入取自同一工作階段的首輪八個新來源。候選為無 Git 的 build，既有 Invoke-ProjectTestCloseout 對此回 Unsupported checkout，保留各次測試目錄由整合者處理。
