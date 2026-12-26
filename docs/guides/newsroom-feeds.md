# 科技與國際新聞來源

2026-12-21 擴充的台股、半導體、央行、貿易及停牌來源，另見[新來源與待辦權限](source-access.md)。以下保留前一批的採用紀錄。

2026-12-19 盤點。這九個頻道供個人登入後閱讀，沿用[來源註冊表](../../src/atlasSourceRegistry.js)、排程器、文件入庫及事件查證流程。實作見[新聞 feed](../../src/sources/news/publisherFeeds.js)。本頁記錄採用條件及當次抽樣，實際啟用狀態及連線結果要從運行中的服務確認。

## 來源及內容限制

採用免費公開的 RSS 或 Atom，無須 API 金鑰。只有 `ATLAS_CONTENT_USAGE_CONTEXT=personal_noncommercial` 時可啟用。各頻道保留個別開關，例如 `SOURCE_CNA_WORLD_ENABLED=false` 可單獨停用中央社國際。這些資料只供個人非商用閱讀，不進入訪客示例。

| 頻道與原端說明 | 間隔 | 保存與呈現 |
| --- | ---: | --- |
| [中央通訊社](https://www.cna.com.tw/about/rss.aspx) `cna-technology`、`cna-world` | 23、13 分 | 保留原標題、署名和連結。僅在可完整保留發稿訊頭時直接顯示繁中前言，不能改寫或交給模型。 |
| [iThome RSS](https://www.ithome.com.tw/rss.xml) `ithome-technology` | 19 分 | 依[原站個人閱讀範圍](https://www.ithome.com.tw/terms)只取標題和原文連結，捨棄可能含全文的 HTML 說明。 |
| [NIST](https://www.nist.gov/coo/nist-rss-feeds) `nist-news` | 120 分 | 技術與標準公告。保留 NIST 及可得的作者署名，遵守[原端版權說明](https://www.nist.gov/copyrights-disclaimers)。 |
| [NASA](https://www.nasa.gov/rss-feeds/) `nasa-technology` | 120 分 | 取 NASA 主站的技術稿，僅作具名資訊摘要。依[使用說明](https://www.nasa.gov/nasa-brand-center/images-and-media/)排除第三方素材，不暗示背書。 |
| [Linux Foundation](https://www.linuxfoundation.org/legal/terms) `linux-foundation-press` | 90 分 | 僅採機構自行署名的開源技術公告。保留 The Linux Foundation 署名、原件和 [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/) 連結，標明本機改寫。 |
| [NVIDIA Developer Blog](https://www.nvidia.com/en-us/about-nvidia/rss/) `nvidia-developer` | 60 分 | 只留標題與連結，與既有 NVIDIA Newsroom 共用出版者識別，原廠說明不構成第二家媒體的佐證。 |
| [Voice of America](https://www.voanews.com/rssfeeds) `voa-world` | 37 分 | 僅採具 VOA 部門署名及分類的國際報導。依[版權聲明](https://www.voanews.com/p/5338.html)排除外電、混合權利及署名不明稿件，保留原始機構署名。 |
| [英國外交部](https://www.gov.uk/government/organisations/foreign-commonwealth-development-office) `uk-fcdo` | 60 分 | 僅採官方新聞及發言，保留出處與 [OGL v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/) 連結。參考 [GOV.UK 內容使用說明](https://www.gov.uk/help/terms-conditions)。只有更新時間時不填首次發稿時間。 |

這些頻道的文字使用條件不延伸至配圖。新採集流程不抓取文章內頁，不保留整份 XML、圖檔、圖片網址或全文。原始記錄只保留回應雜湊和所選的中繼資料。可作摘要的英文稿也只取標題與獨立的簡短前言，遇外電、轉載或額外權利標記便略過。檢查範圍限於 feed 可見欄位，無法判定每篇連結內頁的權利。

## 頁面與原件的分工

- `rights.verbatim_lead` 指可照原文呈現的完整繁中導言。`rights.local_summary_allowed` 是本機改寫許可。兩者分開判斷，沒有許可的標題和內容不送模型。改寫時須標明本機摘要，保留對應作者、原件及適用的授權網址。
- 中央社三條頻道共用 `cna.com.tw`。科技及國際略過 `/news/afe/` 財經路徑。其餘網址重疊時由既有文件保留首個來源，後續只增加觀測。財經原件的 `summary` 維持空值，只有新取得的合格導言會存入 `rights.verbatim_lead_text` 供精選頁讀取。HTTP 304 不補寫舊稿。
- 主要領域仍由內容與既有分類規則決定。來源所在地不會自動成為事件發生地。政府發言及機構自行發布的消息保留來源身分，讀者可核對當事方的原始說法。多家報導合併方式見[新聞分組](newsroom-groups.md)。

## 覆蓋與驗證

每輪每條新增來源最多一個請求，不在同次失敗後重送。沿用成功回應的 HTTP 條件式請求，遇限流交由排程器退避。只篩選 feed 前 40 筆、近七天且有明確時區的資料。時間超前、連結主機錯誤等會列為失敗，過期、重複與政策排除另計。沒有合格稿件時會記錄 `no_eligible_newsroom_entries`。停機期間已離開 feed 的稿件可能無法補回。

2026-12-19 台北時間約 22 時 29 分，使用既有 HTTP 客戶端和隔離記憶體 SQLite 逐條讀取，間隔至少三秒。初次採集抽樣包含既有中央社財經及九條新增來源，合計 270 筆 feed 項目，首次保留 113 份原件，讀到 112 筆精選候選。這是該時刻的隔離樣本，包含既有財經來源，不代表正式站數量或持續可用率。後續調整無效日期的失敗分類及 HTML 前言清理，以合成資料回歸。

同日晚間 23:10，正式排程首次執行這九條新頻道。250 筆中處理 97 筆，新增 92 份原件，另 5 筆沿用既有識別。150 筆略過，3 筆未通過驗證。八個頻道成功，NASA 有兩篇入庫，另有未通過驗證的項目，首輪狀態為 `partial`。後續版本先排除七天前的舊稿，原有失敗紀錄保留。實際覆蓋仍取決於各頻道最近一次成功時間。

12 月 20 日 01:11 再次檢查，九個頻道在原端最後重載後都已自然更新，狀態皆為健康。從前一晚 23:50:36 至 01:12:07 的 21 次執行全數成功，其中 5 次回傳 HTTP 304，沿用先前內容。NASA 的 01:10 批次收到 10 筆、保留 2 筆、略過 8 筆、驗證失敗 0 筆。統計限新增頻道與這次觀察期間。

在專案測試入口 `ProjectTestTemp.ps1` 下執行 `node --test --test-isolation=none test/newsroom-feeds.test.js`。檢查啟用條件、來源署名、日期、去重、304、限制前言、第三方稿件以及原文不送模型。正式換版後由既有排程採集，從 `GET /api/v1/sources?profile=source_status_v1` 核對每個來源的狀態，再從 `GET /api/v1/newsroom` 核對實際入選、署名與摘要類型。來源健康和被選為頭條是兩項不同檢查。
