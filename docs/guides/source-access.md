# OLA 新來源與待辦權限

2026-12-21。以個人、非商業的本機服務為範圍。這份清單不保存金鑰、帳號、信件或 Cookie。已接入的入口無需使用者另行登入。正式狀態由 [來源 API](http://127.0.0.1:8790/api/v1/sources) 和 [時效 API](http://127.0.0.1:8790/api/v1/freshness) 提供。

## 即時新聞與個股

[即時新聞](http://127.0.0.1:8790/wire.html) 與首頁精選共用文件庫。版面按來源劃分，搜尋查標題和現有摘要。追蹤的關鍵字保存在目前瀏覽器，可點選重查或移除。在前景瀏覽且沒有搜尋時，每分鐘查詢一次本機最新標題，更新提示不會移動閱讀位置。按重新整理只讀資料庫。

| 新增入口 | 輪詢間隔 | 處理 |
| --- | --- | --- |
| [中央社](https://www.cna.com.tw/about/rss.aspx) 生活、社會、地方、文化、運動、娛樂 | 15 分鐘 | 保留標題、來源與原文連結。導言僅在可完整保留電頭及原文時顯示。 |
| [自由時報](https://service.ltn.com.tw/RSS) 即時、國際、軍武 | 5、10、15 分鐘 | 標題與連結。已有專欄的財經、國際、軍武交給對應頻道。 |
| [Yahoo 股市](https://tw.stock.yahoo.com/rss-help) 最新、台股、國際 | 5 分鐘 | 只當探索線索。與個股訂閱同網址時合併文件，保留觀測及各自的辨識依據。 |

新增頻道沿用 [來源定義](../../src/sources/news/publisherFeeds.js)，設定版面、來源國家、語言、允許的連結、內容使用範圍與輪詢間隔，並補採集和去重測試。未分類的報導仍可讀。綜合、社會生活、文體及 Yahoo 頻道不單獨觸發已驗證事件。新聞條數、發現入口數及獨立出版社數應分開看。

中文媒體標題以交易所主檔的有效別名和唯一上市櫃對應辨識公司。兩字名稱要求相鄰代號或公司相關語境，不依產業推測個股。採集程序啟動後，每個適用來源首次成功處理且有主檔時，重看近七天最多 500 篇，包含上游回覆 304 的情形。只調整衍生關聯，保留原始刊登、觀測、抓取及來源紀錄。多家公司可共用同一文件。偵測有漏配或誤配可能，個股清單為盡力涵蓋。

## 回來後優先處理

| 順序 | 入口 | 使用者可以辦理 | 接入前還要核對 |
| --- | --- | --- | --- |
| 1 | [金十開放平台](https://mcp.jin10.com/app/) · [接入指南](https://mcp.jin10.com/app/doc.html) | 登入，確認 MCP 方案是否免費、額度與持續查詢限制。符合需要才啟用 Token，留在本機安全儲存，不貼到聊天或 Git。 | OLA 尚未配置金十。確認能否定時讀取、保存識別碼與標題、展示原文連結。用 list_flash、search_flash 比對首次到達及更正，先當待查線索。官方查詢文件沒有承諾 App 同步推播。 |
| 2 | [櫃買中心](https://www.tpex.org.tw/zh-tw/about/epaper.html) · [Micron IR](https://investors.micron.com/resources/investor-email-alerts/default.aspx) | 選一個專用情報信箱，訂閱即時電子報及公司新聞稿並完成信箱驗證。 | 先看實際涵蓋項目與延遲。Micron 投資人網頁本機回傳 403，沒有繞過。櫃買電子報未驗證涵蓋每檔公司重訊。 |
| 3 | [美國 BIS](https://media.bis.gov/forms/email-notifications) · [OFAC](https://ofac.treasury.gov/recent-actions/20241122) | 視需要訂閱出口管制及制裁更新。OFAC 已停用 RSS。 | 同一專用信箱。只需要收到的公開通告，無須開放私人信件。 |
| 4 | [SK hynix 使用條款](https://news.skhynix.com/en/terms-of-use/) | 取得明確涵蓋自動讀取 RSS、保存標題與連結的許可，或提供另授權的入口。 | 官網禁止自動監測。已登錄 sk-hynix-newsroom，預設停用。確認授權後才考慮 SOURCE_SK_HYNIX_NEWSROOM_ENABLED=true。 |

電子郵件接收尚未啟用。待選定供應商後才決定唯讀授權方式，可先提供已去識別的訂閱信樣本。後續依專用信箱或指定標籤限制讀取，驗證寄件網域及收信端認證，按 Message-ID 與原文連結去重，保存來源時間與收件時間，不自動開附件或追蹤圖片。沒有授權前，無須提供任何密碼。

## 需要內容供應商確認

一般會員閱讀權限未必涵蓋機器採集。尚未確認下列來源有符合這次用途的免費介面，無須先購買會員。

| 來源 | 目前判斷 |
| --- | --- |
| [財聯社電報](https://www.cls.cn/our?nav=contact)、[華爾街見聞](https://wallstreetcn.com/) | 待官方提供授權 API、可訂閱快訊或書面許可。未使用網頁內部介面。 |
| [鉅亨](https://campaign.cnyes.com/topics/anuedatabase/news.html) | 有 API 與 RSS/XML 方案。確認個人方案、延遲和保存限制。 |
| [經濟日報](https://money.udn.com/)、[工商時報](https://www.ctee.com.tw/)、[MoneyDJ](https://www.moneydj.com/)、[財訊快報](https://www.investor.com.tw/)、[科技新報](https://technews.tw/) | 待確認官方個人訂閱、非商業自動讀取與標題保存條件。 |
| [台積電](https://pr.tsmc.com/english/latest-news)、[日本經產省](https://www.meti.go.jp/english/rss/index.html)、[DIGITIMES](https://www.digitimes.com/) | 先前或本次對公開入口收到 403。既有 jp-meti-latest 保持停用。403 原因未明，無法據此判定登入就能解決。 |

詢問供應商時可說明用途為個人非商業本機閱讀，詢問是否允許自動輪詢或推送、頻率及配額、保存期限、可保存欄位、轉載來源與更正識別、是否另需費用。若服務僅允許個人顯示，維持原文署名與連結，避免把全文或憑證送到其他服務。

## 本輪已接入的公開來源

下表列出正常排程間隔。實際取得時間另受上游更新、排程抖動及退避影響。

| 來源 ID | 分鐘 | 讀取與限制 |
| --- | ---: | --- |
| [ltn-finance](https://service.ltn.com.tw/RSS) | 5 | 自由財經標題、原文連結及署名。沿用台股名稱和代號比對，身分符合才進個股新聞。 |
| [cna-politics、cna-mainland](https://www.cna.com.tw/about/rss.aspx) | 11、17 | 政治、兩岸。與其他中央社頻道共用出版者，財經原稿沿原頻道處理。 |
| [twse-news](https://www.twse.com.tw/zh/terms/rss.html)、[tw-trade-press](https://www.trade.gov.tw/RSS.aspx) | 10、30 | 證交所新聞和國際貿易署新聞稿。公司重訊沿用既有來源。 |
| [boj-news](https://www.boj.or.jp/en/tips.htm)、[ecb-press](https://www.ecb.europa.eu/home/html/rss.en.html) | 5、5 | 日本銀行最新消息、歐洲央行聲明與演講，和總經結構化發布分開。 |
| [samsung-semiconductors](https://news.samsung.com/global/terms) | 30 | 三星半導體原標題與連結，供個人非商業閱讀。 |
| [nasdaq-trade-halts](https://nasdaqtrader.com/Trader.aspx?id=TradeHaltRSS) | 1 | 每分鐘最多一次，不立即重試。用市場、股票和美東停牌時間識別，保留恢復報價及交易時程。原端沒有每筆獨立網址。時程不證明實際恢復交易或成交。 |
| [amd-newsroom](https://ir.amd.com/news-events/press-releases)、[intel-newsroom](https://www.intc.com/news-events/press-releases) | 5、5 | 沿用美股公司新聞與 CIK 身分，首次可能收錄較早的稿件。 |
| [asml-press](https://investor.asml.com/news/press-releases-and-announcements)、[tokyo-electron-news](https://www.tel.co.jp/) | 60、60 | 原廠投資人及設備商新聞索引。東京威力科創資料依[使用說明](https://www.tel.co.jp/copyright/)署名，僅供內部非營利用途。 |
| [white-house-actions](https://www.whitehouse.gov/presidential-actions/)、[white-house-statements](https://www.whitehouse.gov/briefings-statements/) | 10、15 | 美國總統行政措施和白宮聲明，共用出版者。 |
| [ustr-press](https://ustr.gov/about-us/policy-offices/press-office/press-releases) | 30 | 美國貿易代表署新聞索引。 |
| [us-trade-public-inspection](https://www.federalregister.gov/public-inspection/current) | 15 | 篩選含 BIS、USTR、國際貿易署、國際貿易委員會與總統行政辦公室的預覽。依文件編號與正式公報關聯。預覽不單獨建立或佐證事件，不代表法規生效。 |

新聞 RSS 與新聞索引沿用個人用途設定。索引最多檢查 40 筆及近七日內容，頁面格式不符視為失敗。有日期但沒有時分秒時，保留 publication_day，published_at 為空，日期邊界只供排序，不能用來估計秒級延遲。ASML 沒有近期稿件時可成功回傳零筆。

逐一停用可在本機設定使用 `SOURCE_` 加上大寫來源 ID，連字號改為底線，再加 `_ENABLED=false`，例如 `SOURCE_LTN_FINANCE_ENABLED=false`。透過既有 Tray 換版，核對來源狀態。停用保留歷史資料。驗證程式見[新增來源測試](../../test/expanded-news.test.js)和[新聞頻道測試](../../test/newsroom-feeds.test.js)。

## 2026-12-21 採用紀錄

工作版 `npm run verify` 通過 323 項，跳過 0 項。以採集器和記憶體 SQLite 試讀 17 個公開來源，新增 200 份文件，外鍵檢查無異常。沒有重新建置已提交版本。

台灣時間 14:50，既有 Tray 重載後端。1.4.0、schema 13、104 個檔案的執行指紋為 `a5cdf2a631126d5db835439047423bd3d91d28435d060753f0296b81de1b0649`。來源登錄 94、啟用 87。新來源自然排程首輪 16 個成功，ECB 連線逾時。ASML 近七天沒有符合條件的項目。Nasdaq 首輪 30 筆，接續兩輪均未重複新增。

14:55:26，ECB 自然重試成功。新增啟用的 17 條來源當時全數健康，累計排程成功 24 次、失敗 1 次，16 條來源共新增 197 份文件。Nasdaq 相鄰執行起點最短間隔約 63.8 秒。全站仍為 partial，既有 GDELT、NVD、環球晶新聞室及主計總處日曆有缺口。

正式 REST 與本機 MCP 的 `atlas.company.news` 按分頁核對，TPEX 6488 有 2 篇自由財經，NASDAQ AMD 與 INTC 分別有 10、12 篇官方稿，各頁文件 ID 一致。新聞網 API 的當期來源包含自由財經、證交所新聞及中央社政治。這些首次收錄的舊稿不能用來評估持續採集速度。尚未驗證遠端使用端、長期首發率或市場反應。

### 通用新聞與個股串接驗收

2026-12-21 台灣時間 15:32 至 15:39。原 Tray 採用第二批 12 條公開頻道，另一次換版修正「海灣繪本館」誤配。後端 1.4.0，schema 13，執行指紋 `0e111e131813f3dbe1e18d72b73acaa20bb8bb69283997eb813d6e45abd1aae9`。首頁及即時頁的 HTML、JS 和 CSS 另由 HTTP 讀回比對。工作版驗證 327 項通過，跳過 0 項。沒有重建已提交版本。

- 登錄 106 條，啟用 99 條。12 條新頻道首輪自然採集成功，處理 380 筆，涉及 366 份不同文件，新增 350 份。15:38 四條再跑，處理 181 筆，新增 17 份。其中刊登至首次入庫約 8 至 35 分鐘，中位數 23 分 42 秒。樣本來自自由時報即時及 Yahoo 股市，只能反映這輪的端到端時間，無法分離上游延後供稿及輪詢時間。
- 第二輪後，新頻道名下 367 份文件中有 23 份連到 17 家公司。全庫此版標題規則的有效提及分布在 83 份文件、40 家公司。公司提及數無法直接換算成獨立消息數。國際與政治版面抽樣 40 篇，按台北日期與正規化標題折疊為 32 則，展開可見各篇連結。個股 API 保留不同網址的原件。
- OMI 正式台股新聞 API 與 OLA 逐檔核對鴻海、華碩、環球晶、台積電、聯發科，各前 50 筆 ID、標題、順序和原文連結一致。三則先前漏掛的原件可由 OMI 讀到，包含中央社鴻海參展及華碩出貨，以及自由財經華碩伺服器訂單。未更動 OMI 或建立副本。此項證據僅涵蓋服務端查詢，未驗收遠端顯示或交易決策。

## P16 r3 公開索引與歷史界線

- Yahoo 台灣國際 RSS 有影片連結但缺標題時，僅限該 feed 原有的網址及發布時間皆唯一吻合 [Yahoo 影片索引](https://tw.news.yahoo.com/video-sitemap-index.xml) 的項目可補標題。保留網址、時間、來源摘要雜湊及待解析候選，沿用原使用限制。不可把全站索引當成國際頻道。舊拒收紀錄只剩計數，無法推定是哪幾支影片。
- [GDELT DOC](https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/) 的歷史查詢使用 ArtList，最多 250 筆。單次最多 45 秒，無內層重試。來源租約至少 180 秒。單次滿額先縮窗，最小窗仍滿額則記洞。兩次明確空集合仍保留缺口。先修最近舊滿額至當前，再掃較早範圍，持續錯誤由原排程退避。[事件及 GKG 檔](https://data.gdeltproject.org/gdeltv2/masterfilelist.txt) 的紀錄不能作為 DOC 完整證據。
- [BEA GDP archive](https://www.bea.gov/news/archive?title=GDP) 以官方標題、階段、季別、發布時刻、URL 及表格共同核實。無法核實保留未決。[主計總處預告](https://www.stat.gov.tw/News_NoticeCalendar.aspx?n=3717&page=1&PageSize=50) 的「以前」保留原文字，不觸發精確追蹤。
