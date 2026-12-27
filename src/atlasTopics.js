// Stable catalogue v1. Keep labels and match terms together. No file I/O on read or replay.
export const TOPIC_VERSION = "1.2.0";
const rules = [
  ["ai.model", "人工智慧", "模型與能力", "大型語言模型|大語言模型|大模型|生成式AI|人工智慧模型|人工知能モデル|AI模型|ChatGPT|Claude|Gemini|AI model|AI models|LLM|large language model|foundation model|GPT-5|Claude Opus|Gemini Flash|인공지능 모델"],
  ["ai.agent", "人工智慧", "代理與自動化", "AI代理|智能體|智慧代理|自動代理|エージェント|AI agent|AI agents|agentic|AI 에이전트"],
  ["ai.coding", "人工智慧", "程式開發助手", "程式開發助手|程式助手|AI編程|AI程式設計|Claude Code|Codex|Antigravity|コーディング支援|コーデックス|안티그래비티|코덱스|アンチグラビティ|coding assistant|AI coding|coding agent|GitHub Copilot"],
  ["ai.usage", "人工智慧", "用量與訂閱", "用量|使用上限|用量折算|訂閱|订阅|額度|额度|重置|配額|利用上限|利用制限|使用量|사용량|한도|quota|quotas|subscription|subscriptions|usage|usage limits|rate limit|rate limits|reset|resets|tokens"],
  ["ai.inference", "人工智慧", "推論與算力", "推論加速|模型推論|AI算力|運算能力|推理算力|推論処理|추론 가속|inference|AI compute|compute capacity"],
  ["ai.training", "人工智慧", "訓練與資料", "模型訓練|預訓練|訓練資料|資料標註|機器學習|強化學習|学習データ|학습 데이터|fine tuning|model training|training data|pretraining|machine learning"],
  ["ai.media", "人工智慧", "多模態影音", "多模態|多模态|影片生成|生成影音|圖像生成|文字轉語音|マルチモーダル|멀티모달|multimodal|image generation|video generation|text to speech"],
  ["ai.eval", "人工智慧", "評測與可靠性", "模型評測|模型幻覺|AI評測|AI評估|AI幻覺|模型評估|モデル評価|모델 평가|AI benchmark|model evaluation|hallucinations|hallucination"],
  ["ai.governance", "人工智慧", "AI治理與授權", "AI治理|人工智慧基本法|人工智慧治理|生成式AI授權|AI規範|AI法案|AI規制|AI監管|AI著作權|AI governance|AI act|AI regulation|model licensing"],
  ["software.api", "軟體與雲端", "API與SDK", "API|APIs|SDK|SDKs|開發套件|程式介面|開発キット"],
  ["software.open_source", "軟體與雲端", "開源套件", "開源|开放源代码|開放原始碼|オープンソース|오픈소스|open source|npm package|PyPI"],
  ["software.cloud", "軟體與雲端", "雲端服務", "雲端|雲服務|云计算|クラウド|클라우드|cloud|AWS|Azure|GCP"],
  ["software.developer", "軟體與雲端", "開發工具", "開發工具|程式編輯器|編譯器|開発ツール|개발 도구|developer tools|compiler|IDE|VS Code|GitHub"],
  ["software.os", "軟體與雲端", "作業系統", "作業系統|操作系统|基本ソフト|운영체제|Windows|macOS|Linux|iOS|Android|operating system"],
  ["software.database", "軟體與雲端", "資料庫", "資料庫|数据库|データベース|데이터베이스|database|databases|PostgreSQL|SQLite|MySQL"],
  ["software.network", "軟體與雲端", "網路與CDN", "內容傳遞網路|網路協定|網路服務|網際網路|ネットワーク|CDN|DNS|routing|internet|networking"],
  ["software.identity", "軟體與雲端", "身分與登入", "單一登入|身分驗證|身份驗證|雙重驗證|登入|ログイン|로그인|authentication|sign in|login|OAuth|passkey"],
  ["semiconductor.design", "半導體", "IC設計", "IC設計|晶片設計|芯片设计|半導体設計|반도체 설계|IC design|chip design|fabless|ASIC"],
  ["semiconductor.eda", "半導體", "EDA與IP", "矽智財|電子設計自動化|EDA|semiconductor IP|chip IP|electronic design automation"],
  ["semiconductor.foundry", "半導體", "晶圓代工", "晶圓代工|晶圓廠|晶圆代工|ファウンドリ|파운드리|foundry|foundries|wafer fab|chip fab"],
  ["semiconductor.packaging", "半導體", "先進封裝", "先進封裝|先进封装|先端パッケージ|첨단 패키징|advanced packaging|CoWoS|SoIC|Foveros"],
  ["semiconductor.testing", "半導體", "封裝測試", "封裝測試|封測|半導體測試|封装测试|OSAT|chip testing|wafer test|semiconductor testing"],
  ["semiconductor.memory", "半導體", "HBM與記憶體", "記憶體|高頻寬記憶體|内存芯片|メモリー半導体|메모리 반도체|HBM|HBM3|HBM3E|HBM4|DRAM|NAND|memory chips"],
  ["semiconductor.substrate", "半導體", "載板與PCB", "印刷電路板|載板|銅箔基板|印制电路板|プリント基板|PCB|printed circuit board|IC substrate|ABF"],
  ["semiconductor.equipment", "半導體", "設備與零組件", "半導體設備|光刻機|曝光機|半導体製造装置|반도체 장비|EUV|lithography|semiconductor equipment|chipmaking equipment"],
  ["semiconductor.materials", "半導體", "製程材料", "矽晶圓|電子級化學品|光阻|半導體材料|半導体材料|photoresist|silicon wafer|semiconductor materials"],
  ["semiconductor.capacity", "半導體", "產能與稼動率", "晶圓產能|稼動率|晶片產能|晶圆产能|稼働率|chip capacity|wafer capacity|fab utilization"],
  ["industrial.automation", "製造與基礎設施", "工業自動化", "工業自動化|工廠自動化|智慧製造|智能製造|工場自動化|smart manufacturing|factory automation|industrial automation"],
  ["industrial.robot", "製造與基礎設施", "機器人", "機器人|机器人|ロボット|로봇|robot|robots|robotics|humanoid"],
  ["industrial.machine_tool", "製造與基礎設施", "工具機", "工具機|機床|工作機械|공작기계|CNC|machine tool|machine tools"],
  ["industrial.server", "製造與基礎設施", "伺服器與機櫃", "伺服器|服务器|機櫃|サーバー|서버|server|servers|server rack"],
  ["industrial.thermal", "製造與基礎設施", "散熱與液冷", "散熱|液冷|水冷|浸沒式冷卻|熱管理|liquid cooling|thermal management|heat sink|immersion cooling"],
  ["industrial.photonics", "製造與基礎設施", "光通訊", "光通訊|光通信|光模組|矽光子|光纖|optical communication|silicon photonics|optical transceiver|CPO"],
  ["industrial.data_center", "製造與基礎設施", "資料中心", "資料中心|数据中心|數據中心|データセンター|데이터센터|data center|data centers|data centres|data centre|datacenter"],
  ["industrial.transport", "製造與基礎設施", "車用與電動車", "車用|電動車|电动汽车|電気自動車|전기차|electric vehicle|electric vehicles|EV|EVs|automotive"],
  ["industrial.operations", "製造與基礎設施", "工廠營運與停復工", "停工|復工|停產|復產|工廠營運|關廠|工場停止|操業停止|操業再開|조업 중단|조업 재개|factory shutdown|plant shutdown|production halt|resumed production|factory closure"],
  ["company.earnings", "企業經營", "財報與營收", "財報|財務報告|營收|營業收入|獲利|季報|稅後純益|決算|売上高|영업이익|매출|earnings|revenue|revenues|financial results|net income"],
  ["company.outlook", "企業經營", "財測與展望", "財測|業績展望|營運展望|營收預估|業績予想|실적 전망|earnings forecast|profit warning|revenue guidance|business outlook"],
  ["company.capital", "企業經營", "資本支出", "資本支出|資本投資|設備投資|설비투자|capex|capital expenditure|capital expenditures|capital spending"],
  ["company.orders", "企業經營", "訂單與客戶", "訂單|接單|客戶|受注|수주|purchase orders|customer orders|order backlog|major customer"],
  ["company.expansion", "企業經營", "設廠與量產", "設新廠|建新廠|設廠|建廠|擴廠|量產|擴產|新工場|工場建設|量産|양산|mass production|factory expansion|new factory|new plant"],
  ["company.deal", "企業經營", "併購與合作", "收購|併購|合併|策略合作|戰略合作|合資|買収|提携|인수합병|merger|acquisition|joint venture|partnership|takeover"],
  ["company.people", "企業經營", "人事與組織", "董事長|執行長|總經理|營運長|董事異動|董事變動|改派代表人|財務主管異動|會計主管異動|發言人異動|稽核主管異動|委員異動|董事改選|改選董事|COO|chief operating officer|人事任命|取締役|대표이사|CEO|CFO|board appointment|management reshuffle"],
  ["company.legal", "企業經營", "訴訟與裁罰", "裁罰|罰鍰|罰款|訴訟|求償|起訴|提訴|소송|lawsuit|litigation|regulatory fine|sued"],
  ["company.briefing", "企業經營", "法說會與投資人溝通", "法說會|法人說明會|法人說會|法說明會|投資人說明會|投資人會議|投資者說明會|投資人論壇|investor conference|investor briefing|investor day|investor presentation|earnings call"],
  ["company.dividend", "企業經營", "股利與除權息", "股利|股息|除權|除息|配息|配股|派息|現金分派|dividends|dividend|ex dividend|配当金|배당금"],
  ["company.governance", "企業經營", "董事會與股東治理", "股東會|股東常會|股東大會|股東臨時會|臨時股東會|董事會|董監事|董事改選|改選董事|審計委員會|薪資報酬委員會|公司治理|shareholder meeting|shareholders meeting|board of directors|corporate governance|election of directors|株主総会|주주총회"],
  ["company.guarantees", "企業經營", "資金貸與及背書保證", "資金貸與|資金貸放|背書保證|提供保證予子公司|對外擔保"],
  ["company.offering", "企業經營", "證券發行與公開說明書", "公開說明書|發行新股|發行公司債|發行普通股|證券發行|securities offering|prospectus supplement|initial public offering"],
  ["company.finance", "企業經營", "融資與股權", "增資|減資|股權|籌資|私募|融資|庫藏股|自社株買い|유상증자|share buyback|financing|fundraising|equity stake|share offering"],
  ["markets.equity", "金融市場", "股票", "股價|股票|股市|台股|美股|指數收盤|證交所|株価|株式|주식|주가|stocks|stock market|shares|equities|Nasdaq|NYSE"],
  ["markets.fund", "金融市場", "ETF與基金", "基金|投信|投資信託|펀드|ETF|ETFs|mutual funds|mutual fund|index fund|hedge fund"],
  ["markets.futures", "金融市場", "期貨與選擇權", "期貨|期指|選擇權|期权|先物|선물시장|futures|stock options|options trading"],
  ["markets.bond", "金融市場", "債券", "債券|公債|美債|公司債|國債|国債|채권|bond|bonds|treasuries|treasury yields"],
  ["markets.fx", "金融市場", "外匯", "匯率|外匯|台幣|新臺幣|匯市|匯價|為替|환율|forex|foreign exchange|exchange rate|currency market"],
  ["markets.digital_asset", "金融市場", "數位資產", "加密貨幣|虛擬貨幣|數位資產|比特幣|穩定幣|暗号資産|비트코인|bitcoin|ethereum|crypto|cryptocurrency|digital assets|stablecoin"],
  ["markets.market_rules", "金融市場", "交易制度與停復牌", "注意交易資訊|注意股票|注意股|處置股票|處置股|處置有價證券|交易異常|達公布注意交易|交易面資訊|交易面事宜|停牌|復牌|暫停交易|恢復交易|交易制度|停止買賣|恢復買賣|売買停止|거래정지|trading halt|trade halt|trading suspension|trading resumption|trading rules"],
  ["markets.flow", "金融市場", "資金流向", "資金流向|外資買超|外資賣超|三大法人|淨流入|淨流出|資金流出|資金流入|fund flows|capital outflows|capital inflows|net inflows|net outflows"],
  ["macro.rates", "總體經濟", "利率與央行", "利率|央行|中央銀行|升息|降息|聯準會|聯儲|日銀|金利|금리|interest rates|interest rate|central bank|federal reserve|rate cut|rate hike|ECB"],
  ["macro.inflation", "總體經濟", "物價與通膨", "通膨|通貨膨脹|通縮|物價|インフレ|物価|물가|inflation|deflation|CPI|PPI|price index"],
  ["macro.jobs", "總體經濟", "就業與工資", "非農|工資|薪資|就業率|失業|就業人數|賃金|雇用統計|실업률|unemployment|payrolls|employment situation|employment data|jobs report|wages"],
  ["macro.growth", "總體經濟", "GDP與景氣", "景氣|經濟成長|經濟增長|經濟衰退|景気|経済成長|경제 성장|GDP|PMI|recession|economic growth|business cycle"],
  ["macro.trade", "總體經濟", "貿易與生產", "進出口|出口額|進口額|貿易收支|貿易逆差|貿易順差|工業生產|鉱工業生産|貿易統計|무역수지|imports|exports|trade balance|industrial production"],
  ["macro.consumption", "總體經濟", "消費與零售", "消費支出|消費信心|零售|個人消費|小売|소매판매|consumer spending|retail sales|consumer confidence|PCE"],
  ["macro.fiscal", "總體經濟", "財政與債務", "財政|預算赤字|公共債務|政府債務|國家債務|財政赤字|재정|fiscal|budget deficit|government debt|public debt|中央政府總預算|政府年度預算"],
  ["macro.housing", "總體經濟", "房市與信貸", "房市|房貸|房價|住宅市場|信貸|住宅ローン|주택시장|mortgage|mortgages|house prices|housing market|housing starts"],
  ["policy.export", "政策與法規", "出口管制", "出口管制|出口限制|禁運|輸出管理|輸出規制|수출통제|export controls|export control|export restrictions|export ban"],
  ["policy.tariff", "政策與法規", "關稅與補貼", "關稅|关税|補貼|補助金|関税|관세|tariff|tariffs|subsidy|subsidies|import duties"],
  ["policy.sanction", "政策與法規", "制裁與實體清單", "制裁|實體清單|实体清单|禁令名單|제재|sanctions|sanctioned|entity list|blacklist|санкции|санкциях|санкції"],
  ["policy.privacy", "政策與法規", "個資與資料法規", "個資|個人資料保護|隱私|資料保護法|個人情報|개인정보|data privacy|privacy law|privacy policy|data protection|GDPR"],
  ["policy.competition", "政策與法規", "競爭政策", "反壟斷|反托拉斯|公平交易法|公平交易委員會|競爭政策|独占禁止法|독점규제|antitrust|competition law|competition policy"],
  ["policy.education", "政策與法規", "教育政策", "教育部|教育政策|學費|教改|教育改革|教育委員会|교육부|education policy|education reform|tuition fees"],
  ["policy.labor", "政策與法規", "勞動法規", "勞基法|勞動法|勞動部|基本工資|最低工資|労働法|근로기준법|labor law|labour law|minimum wage|labor regulations|고용법|노동법|勞動基準法|移工政策"],
  ["policy.immigration", "政策與法規", "簽證與移民", "移民|簽證|签证|居留許可|入境政策|ビザ|비자|immigration|visa policy|work visa|visas"],
  ["world.election", "國際與政治", "選舉與政局", "選舉|大選|政局|改選|內閣|選挙|선거|election|elections|electoral|ballot|cabinet reshuffle|탄핵|총선|대통령 선거|heads to the polls|head to the polls|goes to the polls|選戰|選民投票|總統當選人|市長當選人|縣長當選人|鎮長當選人|議員當選人|選區重劃|總統彈劾|憲政危機|提前大选|大选|选举"],
  ["world.diplomacy", "國際與政治", "外交與條約", "外交|條約|雙邊關係|邦交|峰會|首脳会談|외교|diplomatic|diplomacy|treaty|bilateral talks|peace envoy|appoints ambassador|embassy|embassies|foreign minister|foreign ministers|foreign ministry|state visit|diplomats|diplomat|外交部長|駐外大使|駐台代表|雙邊會談"],
  ["world.conflict", "國際與政治", "武裝衝突", "戰爭|武裝衝突|軍事衝突|空襲|戰火|戦争|武力衝突|전쟁|armed conflict|warfare|airstrike|airstrikes|invasion|war|战争|空袭|武装冲突|missile strike|missile strikes|drone strike|drone strikes|drone attack|drone attacks|bombardment|shelling|air raids|Russian attack|Russian strikes|空中打擊|飛彈攻擊|無人機襲擊|無人機攻擊|武裝攻擊"],
  ["world.defense", "國際與政治", "國防動態", "軍事|國防|軍演|軍售|軍備|自衛隊|防衛省|국방|military|defense ministry|national defense|defence|방위상|자위관|핵잠수함|국방부|군사훈련|defense officials|defense spending|defence spending|armed forces|warships|軍艦|戰機|核潛艦"],
  ["world.peace", "國際與政治", "停火與和談", "停火|和談|和平談判|停戰|停戦|휴전|ceasefire|cease fire|peace talks|truce"],
  ["world.international_organization", "國際與政治", "國際組織", "聯合國|世界銀行|世貿組織|世界衛生組織|國際貨幣基金|国連|유엔|United Nations|World Bank|WTO|IMF|NATO|UN General Assembly|UN Security Council|UN peacekeepers|APEC|OSCE|G7 summit|G20 summit|聯大會議|安理會"],
  ["society.protest", "社會與民生", "集會與示威", "抗議|示威|抗议|集會|集会|遊行|抗爭|陳情|デモ行進|집회|규탄|행진|시위|항의|protest|protests|demonstrations|demonstration|protesters|march against|도보투쟁|가두행진"],
  ["society.student", "社會與民生", "學生與校園", "學生|学生|校園|校园|大學|大学|學校|学校|학생|대학|캠퍼스|student|students|university|campus|college|총학"],
  ["society.union", "社會與民生", "工會與勞資", "工會|工会|罷工|勞資|工運|工人|勞工|労組|労働組合|노조|노동조합|파업|labor union|labour union|trade union|workers union|workers strike|union workers"],
  ["society.employment", "社會與民生", "裁員與就業保障", "裁員|資遣|就業保障|無薪假|解僱|失業|停工|解雇|해고|layoffs|layoff|job cuts|job security|furlough|laid off"],
  ["society.public_health", "社會與民生", "公共衛生", "公共衛生|公衛|疫情|疾管|傳染病|疫苗|感染症|감염병|pandemic|public health|vaccination|vaccine|epidemic|登革熱|防疫|流感疫情|禽流感|dengue|bird flu|measles|cholera|ebola|malaria|infectious disease"],
  ["society.safety", "社會與民生", "公共安全", "公共安全|意外事故|工安|傷亡|死傷|爆炸|交通事故|公安事故|安全事故|안전사고|public safety|accident|casualties|explosion|교통사고|음주운전|선박 충돌|消防安全檢查|登山事故|槍殺|殺警|炸彈攻擊|自殺炸彈|縱火案|車禍|溺水事故|槍擊案|mass shooting|shooting attack|stabbing attack|fatal crash|plane crash|train crash|bus crash|drownings|missing person alert|evacuation notice|amber alert|bomb attack|shark attack|murders|deaths in custody"],
  ["society.consumer", "社會與民生", "消費者權益", "消費者|消保|召回|退費|退貨|消費者庁|소비자|consumer rights|consumer protection|product recall|refunds"],
  ["society.culture", "社會與民生", "文化與展演", "文化|演唱會|展覽|音樂祭|電影節|舞台劇|展覧会|전시회|festival|concert|exhibition|cultural heritage|音樂會|音樂劇|音樂節|巡迴演唱|藝術節|音樂專輯|交響樂團|art exhibition|music tour|concerts"],
  ["supply.electricity", "能源與供應鏈", "電力與電網", "電力|電網|停電|供電|發電廠|発電|전력|정전|electricity|electric grid|electrical grid|power grid|power outage|blackout|power plant|核能電廠|核電廠|核一廠|核二廠|核三廠|nuclear power station"],
  ["supply.water", "能源與供應鏈", "水資源", "水資源|供水|缺水|水庫|限水|停水|断水|給水|급수|water supply|water shortage|reservoir|water resources"],
  ["supply.oil_gas", "能源與供應鏈", "石油與天然氣", "石油|原油|天然氣|天然气|油價|石化|天然ガス|원유|천연가스|crude oil|natural gas|oil prices|LNG|OPEC|oil refinery|oil refineries|oil pipeline|oil tankers|oil tanker|煉油廠"],
  ["supply.metal", "能源與供應鏈", "金屬與礦物", "礦產|礦物|稀土|銅價|鋼鐵|鋁價|金價|鐵礦|鉱物|희토류|rare earth|critical minerals|copper|gold prices|steel|iron ore"],
  ["supply.shipping", "能源與供應鏈", "海運與港口", "海運|港口|航運|貨櫃船|港灣|港湾|해운|선박|항만|shipping|seaport|container ship|maritime|port congestion|貨櫃輪|油輪|oil tanker|oil tankers"],
  ["supply.aviation", "能源與供應鏈", "航空與機場", "航空|機場|航班|空港|공항|airport|airlines|airline|aviation|flight cancellations|항공편|항공사"],
  ["supply.rail", "能源與供應鏈", "鐵路與大眾運輸", "鐵路|高鐵|捷運|臺鐵|台鐵|地鐵|鉄道|新幹線|철도|지하철|railway|railroad|subway|metro line|high speed rail"],
  ["supply.road", "能源與供應鏈", "道路與封閉管制", "道路|公路|封路|交通管制|道路封閉|通行止|도로 통제|road closure|road closures|highway|traffic restrictions"],
  ["supply.telecom", "能源與供應鏈", "海纜與通訊", "海纜|海底電纜|電信|通訊中斷|海底ケーブル|통신망|subsea cable|submarine cable|telecom|telecommunications"],
  ["security.advisory", "資安與服務可靠性", "安全公告", "資安公告|安全公告|資安漏洞|安全漏洞|脆弱性|취약점|CVE|security advisory|vulnerability|vulnerabilities|zero day|資安事件通報|資安事件公告"],
  ["security.patch", "資安與服務可靠性", "修補與版本", "安全更新|資安修補|修補程式|安全修補|セキュリティ更新|보안 패치|security patch|security update|patches|bug fix"],
  ["security.breach", "資安與服務可靠性", "資料外洩", "外洩|外泄|洩漏個資|資料洩漏|情報流出|정보 유출|data breach|data leak|leaked data|breach of data"],
  ["security.fraud", "資安與服務可靠性", "詐騙與冒用", "詐騙|詐欺|冒用|釣魚網站|フィッシング|보이스피싱|scam|scams|fraud|phishing|impersonation|온라인사기|온라인 사기|피싱 사기"],
  ["security.outage", "資安與服務可靠性", "服務中斷", "服務中斷|服務異常|當機|宕機|系統故障|斷線|障害発生|서비스 장애|outage|downtime|service disruption|service interruption|degraded performance|elevated errors|high error rate|elevated error rates"],
  ["security.maintenance", "資安與服務可靠性", "計畫維護", "計畫維護|計劃維護|例行維護|系統維護|維護公告|定期メンテナンス|정기 점검|scheduled maintenance|planned maintenance|maintenance window"],
  ["hazard.earthquake", "災害與環境", "地震", "地震|餘震|震央|지진|earthquake|earthquakes|aftershock|seismic"],
  ["hazard.tsunami", "災害與環境", "海嘯", "海嘯|海啸|津波|쓰나미|tsunami"],
  ["hazard.storm", "災害與環境", "颱風與強風", "雷雨|thunderstorm|thunderstorms|颱風|台風|台风|強風|風暴|颶風|暴風|태풍|typhoon|storm|hurricane|cyclone|strong winds|풍랑주의보|풍랑경보|강풍주의보|강풍경보|폭풍"],
  ["hazard.flood", "災害與環境", "暴雨與洪災", "豪雨|暴雨|短延時強降雨|洪水|洪災|淹水|水災|大雨|폭우|홍수|flood|floods|flooding|heavy rain|torrential rain"],
  ["hazard.fire", "災害與環境", "火災與野火", "火災|火灾|大火|野火|起火|失火|山火|火警|火事|화재|산불|wildfire|wildfires|factory fire|plant fire|fire broke out|forest fire|forest fires"],
  ["hazard.volcano", "災害與環境", "火山活動", "火山噴發|火山活動|火山灰|火山名|噴火警報|噴火に関する|噴火速報|volcanic eruption|volcanic activity|volcanoes|volcano eruption|화산 폭발"],
  ["hazard.landslide", "災害與環境", "山崩與土石流", "山崩|山體滑坡|土石流|山泥傾瀉|大規模崩塌|土砂災害|산사태|debris flow|mudslide|landslide warning|landslides"],
  ["hazard.radiation", "災害與環境", "輻射事故與警報", "核子事故|輻射災害|輻射事故|輻射外洩|輻射警報|輻射異常|核災警報|放射性物質外洩|radiation leak|radiological emergency|radiation alert|방사능 누출"],
  ["hazard.heat", "災害與環境", "高溫與乾旱", "高溫|熱浪|乾旱|干旱|猛暑|폭염|heatwave|heat wave|extreme heat|drought|heatwaves|extreme temperatures"],
  ["hazard.snow", "災害與環境", "大雪與寒害", "大雪|寒害|寒流|暴雪|低溫特報|吹雪|폭설|blizzard|snowstorm|heavy snow|cold wave|대설주의보|대설경보|한파특보|한파주의보|한파경보|폭설주의보"],
  ["hazard.industry", "災害與環境", "工業事故", "工業事故|工安事故|氣爆|工廠火災|工場火災|공장 화재|industrial accident|factory fire|plant fire|factory explosion"],
  ["hazard.pollution", "災害與環境", "環境污染與事故", "污染|汙染|漏油|油污|毒氣外洩|汚染|오염|pollution|oil spill|toxic leak|chemical spill|기름 유출|해상 누출|유류 유출"],
  ["science.paper", "科學與研究", "論文與預印本", "論文|預印本|论文|논문|preprint|arXiv|research paper|journal article"],
  ["science.software", "科學與研究", "研究軟體與資料集", "資料集|數據集|研究軟體|データセット|데이터셋|dataset|datasets|research software|scientific software"],
  ["science.space", "科學與研究", "航太與太空", "太空|衛星|航太|宇宙|火箭|우주|위성|satellite|spacecraft|NASA|aerospace|rocket launch"],
  ["science.quantum", "科學與研究", "量子科技", "量子|양자컴퓨팅|quantum|qubit|qubits"],
  ["science.material", "科學與研究", "材料科學", "材料科學|奈米材料|石墨烯|超導體|新材料|材料科学|신소재|materials science|nanomaterials|nanoparticles|new materials|graphene|superconductor"],
  ["science.energy", "科學與研究", "能源技術", "能源技術|太陽能|光伏|核融合|核聚變|氫能|儲能|固態電池|太陽光発電|태양광|solar energy|photovoltaic|nuclear fusion|energy storage|solid state battery|hydrogen fuel|clean fuel|alternative energy|renewable energy|배터리 기술"],
  ["science.replication", "科學與研究", "研究重現與更正", "重現性|可重複性|論文撤回|撤稿|論文更正|研究重現|論文撤銷|論文撤销|撤論|논문 철회|reproducibility|replication study|paper retraction|retracted paper"],
];
export const topicCatalog = Object.freeze(rules.map(([id, groupName, name]) =>
  Object.freeze({ groupId: id.split(".")[0], groupName, id, name })));

// Token trie. One pass per field, including overlapping phrases. ASCII identifiers
// are whole tokens (no "AI" in Taiwan or "API" in capital). CJK text has no spaces.
const lex = /[a-z0-9]+|[^\x00-\x7f]/g;
const trie = new Map();
for (const [id, , , terms] of rules) {
  for (const term of terms.split("|")) {
    let node = trie;
    for (const token of term.toLowerCase().match(lex)) {
      if (!node.has(token)) node.set(token, new Map());
      node = node.get(token);
    }
    node.set(null, [...(node.get(null) || []), id]);
  }
}

function scan(text, field, hits) {
  const tokens = text.match(lex) || [];
  for (let i = 0; i < tokens.length; i++) {
    for (let node = trie.get(tokens[i]), j = i + 1; node; node = node.get(tokens[j++])) {
      const ids = node.get(null);
      if (ids) for (const id of ids) {
        if (!hits.has(id)) hits.set(id, { id, field, reason: "keyword:" + id });
      }
    }
  }
}

const aliases = [
  ["google", "Google", "company", /\bgoogle\b|谷歌|グーグル|구글/],
  ["openai", "OpenAI", "company", /\bopenai\b|オープンai|오픈ai|오픈에이아이/],
  ["anthropic", "Anthropic", "company", /\banthropic\b|アンソロピック|앤트로픽/],
  ["google.antigravity", "Antigravity", "product", /\bantigravity\b|アンチグラビティ|안티그래비티/],
  ["google.gemini", "Gemini", "product", /\bgemini\b|ジェミニ|제미나이/],
  ["google.gemini.api", "Gemini API", "product", /\bgemini\s*api\b/],
  ["google.gemini.app", "Gemini App", "product", /\bgemini\s*(?:apps?\b|應用程式|アプリ|앱)/],
  ["anthropic.claude", "Claude", "product", /\bclaude\b|クロード|클로드/],
  ["anthropic.claude.code", "Claude Code", "product", /\bclaude code\b|クロードコード|클로드 코드/],
  ["openai.codex", "Codex", "product", /\bcodex\b|コーデックス|코덱스/],
  ["openai.chatgpt", "ChatGPT", "product", /\bchatgpt\b|チャットgpt|챗gpt/],
  ["github.copilot", "GitHub Copilot", "product", /\bgithub copilot\b/],
  ["tw.hukou.plant", "湖口廠", "facility", /湖口(?:工業區)?(?:工廠|廠區|廠)|\bhukou (?:plant|factory)\b|湖口工場/],
  ["kr.eastarjet", "易斯達航空", "company", /易斯達航空|易斯達航|易斯达航空|イースター航空|이스타항공|\beastar jet\b/],
  ["kr.snu.student.council", "首爾大學學生會", "organization", /首爾大學(?:總)?學生會|서울대(?:학교)?\s*총학생회|seoul national university student (?:union|council)/],
  ["tw.mol", "勞動部（台灣）", "agency", /(?:台灣|臺灣|中華民國)勞動部|taiwan['’]s ministry of labor/],
  ["us.sec", "SEC", "agency", /美國證(?:券交易|交)委員會|securities and exchange commission|\bu\.?s\.? sec\b/],
];
const ai = /\b(?:ai|openai|chatgpt|codex|claude|anthropic|antigravity|gemini|llm|gpt|copilot)\b|人工智慧|人工智能|生成式ai|人工知能|クロード|ジェミニ|アンチグラビティ|コーデックス|클로드|제미나이|안티그래비티|코덱스/;
const credit = /債券|授信|信用卡|貸款|信貸|融資額度|銀行額度|信用額度|\b(?:bond|loan|credit|debt|banking)\b/;
// Runtime resource consumption says nothing about account entitlements.
// Remove just that phrase so a separate explicit quota in the same text survives.
const resourceUsage = /(?:記憶體|内存|メモリ|メモリー|磁碟|硬碟|顯存|電力|耗電|메모리|cpu|gpu|ram)\s*(?:的)?\s*(?:使用量|用量|사용량|使用上限)|\b(?:memory|ram|cpu|gpu|disk|bandwidth|power|storage|resource)[ -]+(?:usage|limits?)\b|\busage of (?:memory|ram|cpu|gpu|disk|bandwidth|power|storage)\b/g;
const statusFeeds = new Set(["claude-status", "openai-status", "google-cloud-gemini-status"]);

const secSources = new Set(["sec-current-filings","sec-issuer-submissions"]);
const twDisclosures = new Set(["twse-material-info","tpex-material-info"]);
const secItems = new Map([
  ["2.02","company.earnings"], ["2.03","company.finance"], ["3.01","markets.market_rules"],
  ["3.02","company.finance"], ["3.03","company.governance"], ["5.01","company.governance"],
  ["5.02","company.people"], ["5.03","company.governance"], ["5.07","company.governance"]
]);
const hazardCodes = new Map([
  ["WF",["hazards.wildfire","hazard.fire"]], ["VO",["hazards.volcano","hazard.volcano"]],
  ["EQ",["hazards.earthquake","hazard.earthquake"]], ["FL",["hazards.flood","hazard.flood"]],
  ["DR",["hazards.drought","hazard.heat"]], ["TC",["hazards.typhoon","hazard.storm"]]
]);
const disclosures = new Map([
  ["第12款","company.briefing"], ["第14款","company.dividend"],
  ["第17款","company.governance"], ["第18款","company.governance"],
  ["第22款","company.guarantees"], ["第23款","company.guarantees"]
]);

// Metadata narrows the meaning of the evidence. It does not produce a claim.
function structuredTopics(input, tags, fields, hits) {
  const {sourceId,documentType,eventTypeCandidate:candidate} = input;
  function put(id,field,reason,context) {
    hits.set(id,{id,field,reason,...(context ? {context} : {})});
  }
  if (documentType==="security_advisory") {
    put("security.advisory","documentType","document:security_advisory");
  }
  if (sourceId==="bls-employment-release" && documentType==="market_observation" && tags.includes("employment")) {
    put("macro.jobs","tags","bls:employment");
  }
  if (documentType==="hazard_observation") {
    if (sourceId==="gdacs-events") {
      const code=input.hazardCode || tags.find(t=>hazardCodes.has(t));
      const mapping=hazardCodes.get(code);
      if (mapping && candidate===mapping[0]) put(mapping[1],"eventTypeCandidate",candidate+":"+code);
    }
    if (sourceId==="nasa-eonet" && candidate==="hazards.wildfire" && tags.includes("Wildfires")) {
      put("hazard.fire","eventTypeCandidate",candidate+":Wildfires");
    }
    if (sourceId==="tw-ncdr-active-cap-alerts") {
      // Older CAP records can say radiological for radiative cooling.
      if (tags.includes("低溫") || /低溫(?:特報|警報|[|｜])/.test(fields[0][1])) {
        put("hazard.snow",tags.includes("低溫")?"tags":"title","ncdr:cold");
      }
      if (tags.includes("雷雨") && candidate==="hazards.storm") put("hazard.storm","tags","ncdr:thunderstorm");
      if (tags.includes("土石流及大規模崩塌") && candidate==="hazards.landslide") {
        put("hazard.landslide","eventTypeCandidate",candidate+":cap");
      }
    }
  }
  if (sourceId==="federal-register" && documentType==="government_notice"
      && ["Proposed Rule","Rule"].includes(input.noticeType) && /^airworthiness directives?\b/.test(fields[0][1])) {
    put("supply.aviation","title","airworthiness_directive",input.noticeType==="Proposed Rule"?"proposal":"rule");
  }
  if (twDisclosures.has(sourceId) && documentType==="financial_release" && candidate==="finance.corporate") {
    const clause=input.clause || tags.find(t=>disclosures.has(t));
    if (disclosures.has(clause)) put(disclosures.get(clause),input.clause?"clause":"tags","disclosure:"+clause);
  }
  if (!secSources.has(sourceId) || (documentType && documentType!=="financial_release")) return;
  const codes=tags.map(t=>t.toUpperCase());
  const tag=codes.includes("SEC") && codes.includes("EDGAR") ? codes.find(t=>t!=="SEC" && t!=="EDGAR") : null;
  const code=String(input.filingForm || input.form || tag || "").trim().toUpperCase();
  const field=input.filingForm?"filingForm":input.form?"form":"tags";
  const form=code.replace(/\/A$/, "");
  const ids = /^(?:3|4|5|SCHEDULE 13[DG]|SC 13[DG])$/.test(form) ? ["company.finance","markets.equity"]
    : /^(?:10-K|10-Q|20-F|40-F)$/.test(form) ? ["company.earnings"]
    : /^(?:425|DEFM14A|PREM14A)$/.test(form) ? ["company.deal"]
    : /^(?:424B[1-8]|D|FWP|S-1|S-3|F-1|F-3)$/.test(form) ? ["company.offering"]
    : /^(?:NPORT-P|N-CEN|N-CSR|N-CSRS|N-1A|497K)$/.test(form) ? ["markets.fund"]
    : /^(?:DEF 14A|PRE 14A|DEFA14A|DEF 14C)$/.test(form) ? ["company.governance"] : [];
  for (const id of ids) put(id,field,"sec_form:"+code,"filing");
  if (!/^8-K(?:12B|12G|15D)?$/.test(form)) return;
  for (const [key,value] of fields.slice(0,3)) {
    for (const [,number] of value.matchAll(/\bitem\s+(\d\.\d{2})\b/g)) {
      if (secItems.has(number)) put(secItems.get(number),key,"sec_item:"+number,"filing");
    }
  }
}

// Mask only the local term. A different clause can still describe an election,
// public finances, a memory chip or an explicit subscription limit.
const governance = /董事|董監|監察人|理事|股東|公司改選|改選公司|選任人員/;
const political = /總統|政黨|國會|立委|立法委員|縣市長|市長|議員|議會|選民|投票所|內閣|國民黨|民進黨|共和黨|民主黨|政局|期中選舉|地方選舉|全國大選/;
const equityStock = /\b(?:common|preferred|ordinary|listed|treasury|company|tech|dividend|growth|value|penny)\s+stock\b|\bstock\s+(?:prices?|investors?|exchanges?|ticker|index|indices|futures?|split|dividends?|buyback|valuation|portfolio|wavers?|wavered|rall(?:y|ies|ied)|soars?|tumbles?|jumps?|slumps?|surges?|gains?|climbs?|dips?|falls?|drops?|rises?|rose|fell|plunges?|trading|trades|is (?:up|down)|up \d|down \d)\b/;
// Match a local corporate election, including abbreviated Taiwan headlines.
// Separate clauses still independently supply political topics.
const boardRole = /董事|董監|董座|監察人|股臨會|股東會|股東常會|股東臨時會|股東大會|永續發展委員/;
const financialFeed = "yahoo-us-stock-news";
const inventory = /\b(?:out of stock|stock(?:ing|ed|s)? up on|stock of (?:merchandise|goods|inventory|supplies|products|food|oil|coal|grain|weapons|equipment|materials|housing)|(?:food|poultry|turkey|chicken|fish|beef|vegetable|bone|seafood|pork|lamb|meat|soup|housing|rolling|breeding|livestock|cattle|inventory|warehouse|retail inventory|shelf|surplus|spare|safety|seed|paper|card) stock|stock (?:of (?!the (?:day|week|year)|20\d\d)|available|shortage|replenishment|photos?|photographs?|photography|footage|images?|videos?|pictures?|music|room|inventory|levels?|supplies|quantities|cubes?|broth|soup|pot|pile|taking)|take stock of|taking stock of|back in stock|items? in stock|in stock (?:now|at|again|online|today))\b/g;
const stockSignal = /\bstock (?:up|down|gains?|loses?)\s+[+-]?\d+(?:\.\d+)?%|\bstock (?:wavered|dropped|rose|soared|plunged|tumbled|slid|rallied|jumped|climbed|gained|slumped|surged|fell|slides?|sinks?|skids?|declines?|pops?|moves? (?:higher|lower|[+-]?\d)|picks?|price targets?|options?)\b|\bstock\b.{0,45}\b(?:undervalued|overvalued|a buy|a sell|price target|sales boost)\b/;
const financialTerms = /\b(?:investors?|shareholders?|nasdaq|nyse|wall street|bullish|bearish|analysts?|trading|bargain|rally|profit|losses|dividends?|valuation|cash flow|shares?|momentum|growth|guidance|earnings|buy|buying|sell|selling|sold|hold|upgrade|downgrade|upside|downside|estimates?|portfolio|quarter|investments?|outperform|market|fair value|returns?|risks?|s&p|ticker|magnificent seven|forecast|price|split|picks?|worth|trade)\b|[$%]|\([a-z]{1,5}\)/;
function equityContext(text,input,field) {
  if (!/\bstock\b/.test(text)) return false;
  const clean=text.replace(/\bin stock\b(?! (?:options|trading|prices|markets?))/g,m=>/\bsold\b.{0,25}\bin stock\b/.test(text)?m:" ");
  if (!/\bstock\b/.test(clean)) return false;
  if (equityStock.test(clean) || stockSignal.test(clean)) return true;
  if (input.sourceId!==financialFeed || field!=="title") return false;
  // The issuer-news feed's headlines conventionally name an issuer or
  // ticker immediately before Stock. Reject generic inventory senses first.
  if (/\b(?:soup|broth|recipe|inventory|livestock|food supplies|pantry|warehouses?|shelves|grocery|ingredients?|supplies|photograph(?:s|y)?|photos?|images?|footage)\b/.test(clean)) return false;
  const nameBeforeStock=/\b[A-Z][A-Za-z0-9&.-]+(?:[’']s|’)? [Ss]tock\b/.test(input.title);
  return financialTerms.test(clean.replace(/\bstock\b/g," ")) ||
    /\b(?:buys?|sells?|bought|sold|own(?:ing)?|outperforming|underperforming|dow|retirees?|bulls?|bears?|worth|portfolio|upgrade|target|fundamentals|valuation|expensive|yield|cheap|holding|gaining|ticker|repurchases?|risk(?:y)?|undervalued|overvalued|options?|beats?|outlook|bear case|bull case|better value|stock reports?|stock movers|stock holders|stock fans|stock to own|single-stock|stock setup|stock offering|stock plays?|losing year|new highs?|closed at|ceo succession|cfo|(?:how|what) the stock (?:did|does|performed|would|could)|stock (?:keeps|falling|surges?|rising|hits?|loses?|reaches?|stands out|closes?|closed|foundered)|better stock|stock[’']s (?:worries|outlook)|stock i[’']d|for the stock)\b/.test(clean) ||
    (nameBeforeStock && /[?:]|[’']s|\b(?:what|why|how|after|amid|following|as|on|could|took|going|just|can|under|new|now|in|falling|today|this|rising|rises?|slips?|rose|moves?|might|looking|bumped|stronger|higher|lower|will|is|ahead|before|gets?|loses?|tumbling|woes|faces?|remains?|next|pain|outlook|has|suffered|was|recover|leads?|and|soars?|sinks?|202\d)\b/.test(clean)) ||
    /\b[a-z0-9.&'-]{2,}(?:'s)? stock(?:$|\s+(?:is|has|was|gets?|looks?|appears?|still|today|after|before|amid|following|as|on|ahead|outlook|news|hit|falls?|loses?|faces?|could|under|in|may|can|will|should|just|now|might|sees?|goes|set|leaps?|rises?|drops?|remains?|dives?|closed?|bounces?|plummets?|steadies|struggles?|pulls?|losing|slips?)\b)/.test(clean);
}
const fiscalPeriod = /\b(?:fiscal (?:year )?(?:20\d\d|q[1-4]|first|second|third|fourth)|(?:first|second|third|fourth)[ -]quarter|q[1-4]|fy ?20\d\d)\b/;
function financialTopics(value,field,input,hits) {
  const add=(id,reason)=>{
    if(!hits.has(id))hits.set(id,{id,field,reason});
  };
  if (/合併\s*(?:自結)?(?:獲利|營運報告|營運成績|淨利|虧損|盈餘|損益)|(?:月份?|季|年度?)(?:自結)?(?:稅前|稅後|累積)?(?:損益|虧損|盈餘|淨利|營運成績)|每股(?:稅後)?盈餘|累積虧損達實收資本額/.test(value)) {
    add("company.earnings","period_income");
  }
  if (/(?:法人|獨立)?董事(?:之?代表人)?(?:辭任|辭職|辭世|逝世|異動|解任|變更|補選)|(?:辭任|辭去)(?:本公司)?(?:法人|獨立)?董事/.test(value)) {
    add("company.people","director_change");
  }
  if (/(?:買回|回購)(?:本)?公司股份|股份買回|買回股份/.test(value)) add("company.finance","share_repurchase");
  if (/簽署.{0,20}(?:合作.{0,8}備忘錄|合作協議|合作契約|合作意向書)/.test(value)) add("company.deal","cooperation_agreement");
  // Only use issuer-specific shorthand in a filing or issuer announcement.
  // A lease/right of use alone does not establish a capex amount or a purchase.
  const disclosure=twDisclosures.has(input.sourceId) ||
    (input.sourceId==="yahoo-tw-stock-news" && /【公告】|代子公司|本公司|受邀參加/.test(input.title));
  if (disclosure && field==="title") {
    if (/(?:增加|減少)持有被控股公司家數|持有被控股公司家數變動/.test(value)) {
      add("company.governance","controlled_company_count");
    }
    if (/關係人交易|(?:向|與)關係人.{0,22}(?:取得|處分|租賃|交易)|(?:取得|處分).{0,18}予關係人/.test(value)) {
      add("company.governance","related_party_transaction");
    }
    if (/(?:取得|購置|採購|購買|買入).{0,16}(?:機器設備|機械設備|廠務工程|廠房|生產設備|廠區土地)/.test(value) && !/使用權資產|租賃|承租/.test(value)) {
      add("company.capital","equipment_or_plant_purchase");
    }
    if (/業績發表會|重大訊息\s*(?:說明)?記者會|(?:受邀|應邀|參加|舉辦).{0,74}(?:投資論壇|corporate day|investor forum|投資研討會)/.test(value)) {
      add("company.briefing","issuer_presentation");
    }
    if (/(?:取得|處分|買賣|買進|出售).{0,12}(?:上市股份|普通股|特別股)|(?:取得|處分|投資).{0,24}股份之投資案/.test(value)) {
      add("company.finance","issuer_security_transaction");
    }
    if (/損害賠償|判決|檢調.{0,12}搜索|地方法院公告/.test(value)) add("company.legal","issuer_legal_proceeding");
  }
  if (/合併財務預測|財務預測資訊/.test(value)) add("company.outlook","financial_forecast");
  if (/合併\s*(?:財務報(?:表|告|部分)|資產負債表|綜合損益表|報表自結|(?:自結)?損益|營業(?:收入|額|利益|淨|損|毛利|報告)|稅\s*[前後](?:淨|損|利|獲|盈餘|自結損益))|自結合併(?:獲利|損益)/.test(value)) {
    add("company.earnings","consolidated_statements");
  }
  if (!fiscalPeriod.test(value) || input.sourceId==="federal-register" ||
      !(input.sourceId===financialFeed || /\bfiscal (?:year )?(?:20\d\d|q[1-4])\b/.test(value))) return;
  if (/\b(?:results|financial performance|sales growth|profit growth|quarterly profit)\b/.test(value)) {
    add("company.earnings","period_results");
  }
  if (/\b(?:outlook|guidance|sales forecast|profit forecast)\b/.test(value)) {
    add("company.outlook","period_guidance");
  }
}
function contextualText(value,input) {
  let text=value.replace(resourceUsage," ").replace(inventory," ")
    .replace(/\bshares (?:a |an |the |new |first |his |her |its ){0,3}(?:images?|photos?|videos?|pictures?|footage|details|memories|stories|story|advice|thoughts|tips|experiences?)\b/g," ")
    .replace(/\b(?:james bond|as bond in cinemas|double bond chemical|chemical bonds?|hydrogen bonds?|family bonds?)\b/g," ")
    .replace(/合併(?=\s*(?:自結)?(?:獲利|營運報告|營運成績|淨利|虧損|盈餘))/g,"")
    .replace(/(?:ifrs\s*合併|合併(?:核閱數|自結數|\/個別報表)|查核\s*\(合併\))/g," ")
    .replace(/董事會或股東會決議通過\s*\(請輸入[^)]{0,42}\)\s*:\s*(?:不適用|無|不需)/g," ")
    .replace(/\bacquisition (?:corp(?:oration)?|gaps?)\b|\b(?:data|evidence|knowledge|language|signal|image) acquisition\b/g," ")
    .replace(/(?:無法|沒法|想法|方法|違法|做法|(?<!公)司法|依法|立法|用法|說法)說/g," ")
    .replace(/財政局/g,"財政機關")
    .replace(/改\s+選/g,"改選").replace(/選\s+舉/g,"選舉")
    .replace(/(?:董事會|股東會)(?:決議|通過|核准)?日期\s*:\s*(?:不適用|無|不需)/g," ")
    .replace(/(?:獲配股數|獲配股份|領息或配股|分配股數|分配股份)/g," ")
    .replace(/(?:無|未見|未發現)輻射異常/g," ")
    .replace(/\bfiscal[ -]+(?:years?|quarters?|periods?|q[1-4]|20\d\d)\b/g," ")
    .replace(/\b(?:re[- ]?)?elections? of (?:the )?(?:board of |independent |class \w+ )?directors?\b|\b(?:director|board|shareholder)s? elections?\b/g," ")
    .replace(/\b(?:out of stock|stock(?:ing)? up on|stock (?:room|inventory)|stocks of)\b/g," ")
    .replace(/合併(?=\s*(?:財務|財報|營收|報表|綜合損益|資產負債|(?:自結)?損益|營業(?:收|額|利|淨|損|毛|報|外)|稅\s*[前後]|母公司(?:業主|\s+合併|\s+稅)|營運概況|毛利率|本期淨利))/g,"");
  if (/改選|選舉|大選/.test(text)) {
    text=text.replace(/[^。，,；;！？\n]+/g,clause=>{
      const local=clause.replace(/(?:改選|選舉)(?:第.{1,5}屆)?(?:獨立)?(?:董事|董監事|監察人)|(?:董事|董監事|監察人)(?:全面)?(?:改選|選舉)/g,m=>m.replace(/改選|選舉/g," "));
      return (boardRole.test(clause) || governance.test(clause) || twDisclosures.has(input.sourceId) || /【公告】/.test(input.title)) && !political.test(clause)
        ? local.replace(/改選|選舉|大選/g," ") : local;
    });
  }
  if (input.sourceId==="tw-ncdr-active-cap-alerts") text=text.replace(/(?:違者|違反|違規)[^。;；\n]{0,100}(?:裁罰|罰款|罰鍰)/g," ");
  return text;
}

// Attribute a qualifier only to its local action. A board may be the
// decision maker on another subject, not the object of that decision.
const subjects = new Map([
  ["company.briefing",/法說|法人說|投資人(?:說明會|會議|論壇)|投資者說明會|投資論壇|業績發表會|重大訊息\s*(?:說明)?記者會|corporate day|investor (?:conference|briefing|day|presentation|forum)|earnings call/],
  ["company.dividend",/股利|股息|除權|除息|配息|配股|派息|現金分派|dividend/],
  ["company.governance",/股東(?:大|臨時|常)?會|臨時股東會|董事會|改選董事|董事改選|董事.{0,8}改選/],
  ["company.guarantees",/資金貸與|資金貸放|背書保證/],
  ["company.people",/董事異動|人事任命|改選董事|董事改選|營運長異動|主管異動/]
]);
function topicContext(id,title) {
  const subject=subjects.get(id);
  if (!subject) return null;
  for (const part of title.split(/[，,。；;、！？\n]|並且?|同時|以及|另行|暨/)) {
    if (!subject.test(part)) continue;
    if (id==="company.dividend" && /(?:不予|不擬|不再|不|未|無|暫緩)(?:予以)?(?:分配|發放|分派|配發|配息|配股|派發|股利)|no dividend/.test(part)) return "no_distribution";
    if (id==="company.governance" && /董事會(?:決議|通過|核准)/.test(part) && !/召開|改選|股東.{0,2}會/.test(part)) continue;
    if (/取消|撤銷|撤回|不予辦理|不召開|未通過|否決/.test(part)) return "negative";
    if (/預計|受邀|邀請|將於|將舉行|擬召開|決議召開|訂於|預定|預告|將召開|擬分配|擬配發|\b(?:scheduled|will hold|invited)\b/.test(part)) return "announced";
    if (/已發放|已召開|已舉行|改選完成|當選名單/.test(part)) return "reported";
    if (/決議|通過|核准/.test(part)) return "resolution";
  }
  return null;
}
function unmatched(input,fields) {
  if (!fields.some(([,value])=>value)) return "no_content";
  if (secSources.has(input.sourceId)) return "filing_without_subject";
  if (input.sourceId==="federal-register" && (input.noticeType || input.documentType==="government_notice")) return "notice_without_subject";
  if (!fields[1][1] && !fields[2][1] && input.sourceId) return "insufficient_detail";
  return "no_rule_match";
}
const plans = [
  ["anthropic.claude", "Claude", /\bclaude(?: code)?\s+(?:for )?(free|pro|max|team|enterprise)\b/],
  ["openai.chatgpt", "ChatGPT", /\bchatgpt\s+(free|plus|pro|business|team|enterprise|go|edu)\b/],
  ["google.ai", "Google AI", /\bgoogle ai\s+(plus|pro|ultra)\b/],
];
function objectsIn(text) {
  const result = [];
  for (const [id, name, type, pattern] of aliases) {
    if (pattern.test(text)) result.push({ id, name, type });
  }
  for (const [prefix, product, pattern] of plans) {
    for (const match of text.matchAll(new RegExp(pattern, "g"))) {
      const tier = match[1];
      result.push({ id: prefix + "." + tier, name: product + " " + tier[0].toUpperCase() + tier.slice(1), type: "plan" });
    }
  }
  for (const [prefix, product] of [["google.gemini", "gemini"], ["anthropic.claude", "claude"], ["openai.gpt", "gpt"]]) {
    if (!text.includes(product)) continue;
    const version = new RegExp("\\b" + product + "[- ](opus |sonnet |haiku )?(\\d{1,2}(?:\\.\\d{1,2})?)\\b", "g");
    for (const [label] of text.matchAll(version)) result.push({ id: prefix + "." + label.slice(product.length+1).replaceAll(" ", "."), name: label, type: "version" });
  }
  return result;
}

// Text matches are document claims only. Confirmation belongs to event promotion.
const productActions = [
  ["quota_reset", /(?:額度|额度|配額|用量|使用量|上限).{0,14}(?:重置|重設|恢復|リセット|초기화)|(?:重置|重設|恢復).{0,12}(?:額度|额度|配額|用量|上限)|\b(?:quota|usage|limits?|manual|credits?).{0,25}\bresets?\b|\breset(?:ting|s)?\b.{0,26}\b(?:quota|usage|limits?|credits?)\b|한도.{0,8}초기화/],
  ["limit_change", /(?:用量|額度|上限|配額|使用量).{0,10}(?:提高|調整|翻倍|調降|調升|折算|加倍|削減)|(?:提高|調整|降低|增加|加倍|折算).{0,10}(?:用量|額度|上限|配額)|\b(?:doubl\w*|increas\w*|reduc\w*|chang\w*|2x).{0,24}\b(?:quota|limits?|usage)\b|\b(?:quota|limits?|usage).{0,24}\b(?:doubled|increased|reduced|changed|discount|2x)\b/],
  ["promotion", /促銷|優惠活動|限時優惠|假期方案|假期活動|キャンペーン|프로모션|\b(?:holiday offer|promotion|limited time offer)\b/],
  ["price_change", /調價|漲價|降價|價格調整|値上げ|値下げ|\bprice (?:changes?|increase|cut|drop)\b/],
  ["release", /正式發布|推出新版|正式上線|新機能|リリース|\b(?:launches|launched|now available|released|introducing)\b/],
  ["deprecation", /停止支援|即將停用|停止服務|終止支援|提供終了|\b(?:deprecated|deprecation|end of support|retiring|sunsetting)\b/],
];
const actions = [
  ["incident", /火災|起火|火警|爆炸|工安事故|服務中斷|系統故障|系統當機|地震|화재|\b(?:outage|explosion|earthquake|factory fire|plant fire|service disruption)\b/],
  ["repair", /已修復|恢復服務|服務恢復|已排除故障|復旧|\b(?:service restored|outage resolved|issue resolved|fix deployed)\b/],
  ["protest", /抗議|示威|集會|抗议|集会|집회|행진|시위|항의|\b(?:protests?|demonstration|protesters)\b/],
  ["shutdown", /停工|停產|關廠|操業停止|조업 중단|\b(?:production halted|production halt|plant shutdown|factory shutdown|factory closure)\b/],
  ["restart", /復工|復產|操業再開|조업 재개|\b(?:production resumed|resumed production|plant reopened)\b/]
];
const correction = /^(?:【|\[)?(?:更正|勘誤|修正公告|訂正|correction\b|corrected\b|erratum\b)|(?:聲明|公告|活動|方案|日期|期限)更正|更正(?:為|公告)/;
const withdrawal = /^(?:【|\[)?(?:撤稿|撤回|撤銷公告|取消公告|撤銷活動|withdrawn\b|retraction\b|cancelled\b)|(?:公告|活動|方案|優惠|通知|文稿|計畫|集會|消息|報導)(?:已|正式)?(?:取消|撤回|撤銷)|(?:取消|撤銷)(?:本次|此次)?(?:活動|優惠|方案)|\b(?:promotion|announcement|event|offer|report) (?:has been |is |was )?(?:withdrawn|retracted|cancell?ed)\b/;
const future = /預計|將於|即將|預定|預告|預訂|予定|예정|계획|예고|소집 의결|개최키로|열기로|\b(?:will|scheduled|plans? to|upcoming|announced)\b/;
const uncertain = /尚未|還未|未能|不會|沒有|並未|並無|尚無|無法|要求|呼籲|否認|傳聞|不予|未(?:復工|停工|重置|恢復|發生|調整)|能否|是否|恐將|可能|未定|未確認|\b(?:not|never|no|rumors?|could|might|denied|denies|if|demand|asking|calls? for)\b/;
const isoDay = /(20\d\d)[年./-](\d{1,2})[月./-](\d{1,2})日?(?!\d)(?:[t ](\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?)\s*(z|[+-]\d\d:\d\d))?/g;
function period(text) {
  let effectiveFrom = null, effectiveTo = null;
  for (const m of text.matchAll(isoDay)) {
    const day = m[1] + "-" + m[2].padStart(2, "0") + "-" + m[3].padStart(2, "0");
    const value = m[4] ? day + "T" + m[4] + m[5].toUpperCase() : day;
    const prefix = text.slice(0, m.index).trimEnd();
    const suffix = text.slice(m.index + m[0].length).trimStart();
    if (!m[4] && /^t?\d\d?:\d\d/.test(suffix)) continue; // wall clock without an offset
    if (/(?:至|到|截止|截止日|迄|\buntil|\bthrough|\bends?|\bexpires?|\bto|~|–|-)$/.test(prefix) || /^(?:截止|結束|到期)/.test(suffix)) effectiveTo = value;
    else if (/(?:自|從|始於|生效日|\bfrom|\bstarting|\bstarts?|\beffective|\bbegins?)$/.test(prefix) || /^(?:起|生效|開始|至|到|through|to\b|~|–|-)/.test(suffix)) effectiveFrom = value;
  }
  const timeZone = text.match(/\butc[+-]\d\d:\d\d\b|\butc\b/)?.[0].toUpperCase() || null;
  return { effectiveFrom, effectiveTo, timeZone };
}

function validTime(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d))?$/.test(value)) return null;
  const date = value.slice(0,10);
  return Number.isFinite(Date.parse(value)) && new Date(date).toISOString().startsWith(date) ? value : null;
}

// A date-only end includes that whole local day. Resolve the NEXT civil
// midnight independently, including daylight-saving changes. Never assume UTC.
function instant(value, zone, end) {
  if (!value) return null;
  if (value.length > 10) return new Date(value).toISOString();
  if (!zone) return null;
  const day = new Date(Date.parse(value) + (end ? 86400000 : 0)).toISOString().slice(0,10);
  if (/^(?:UTC)?(?:Z|[+-]\d\d:\d\d)?$/.test(zone)) {
    const date = new Date(day + "T00:00:00" + (zone.replace(/^UTC/, "") || "Z"));
    return Number.isFinite(+date) ? date.toISOString() : null;
  }
  try {
    const fmt = new Intl.DateTimeFormat("sv-SE", { timeZone: zone, dateStyle: "short", timeStyle: "medium", hourCycle: "h23" });
    const epoch = Date.parse(day);
    const wall = ms => Date.parse(fmt.format(ms).replace(" ", "T") + "Z");
    const matches = new Set();
    for (const origin of [epoch - 86400000, epoch, epoch + 86400000]) {
      const candidate = epoch - (wall(origin) - origin);
      if (wall(candidate) === epoch) matches.add(candidate);
    }
    return matches.size === 1 ? new Date([...matches][0]).toISOString() : null;
  } catch { return null; }
}

function withClock(claim) {
  const effectiveFrom = validTime(claim.effectiveFrom);
  const effectiveTo = validTime(claim.effectiveTo);
  const timeZone = claim.originalTimeZone || claim.timeZone || (effectiveFrom || effectiveTo)?.match(/(?:Z|[+-]\d\d:\d\d)$/)?.[0] || null;
  const lengths = [effectiveFrom, effectiveTo].filter(Boolean).map(t => t.length > 10 ? "instant" : "date");
  const precision = new Set(lengths).size === 1 ? lengths[0] : null;
  const startAt = instant(effectiveFrom, timeZone, false), endAt = instant(effectiveTo, timeZone, true);
  const invalid = !precision || (startAt && endAt && startAt >= endAt) || claim.status === "withdrawn";
  return { ...claim, effectiveFrom, effectiveTo, timeZone, precision, startAt: invalid ? null : startAt, endAt: invalid ? null : endAt };
}

function qualifiers(text) {
  const conditions = [];
  if (/新用戶|新訂戶|\bnew (?:users|subscribers|customers)\b/.test(text)) conditions.push("new_subscribers");
  if (/付費用戶|付費訂戶|\bpaid (?:users|subscribers|customers)\b/.test(text)) conditions.push("paid_subscribers");
  if (/非尖峰|離峰|\boff[- ]peak\b/.test(text)) conditions.push("off_peak");
  const manualActionRequired = /自動重置|無須手動|無需手動|\b(?:automatic(?:ally)?|no action required)\b/.test(text) ? false
    : /手動|手工|需點擊|\b(?:manual(?:ly)?|opt[- ]in|click to reset)\b/.test(text) ? true : null;
  return { conditions, manualActionRequired };
}

const knownTypes = new Set([...productActions, ...actions].map(([type]) => type).concat("correction","withdrawal"));
const strings = input => Array.isArray(input) ? input.filter(s => typeof s === "string") : [];
// Yonhap headlines often give only the day of month, in Korean civil time.
// Only a later day in the same month is unambiguous. Never infer an instant.
function assemblyPreview(input, text) {
  if (!/^yonhap-/.test(input.sourceId) || !/학생\s*총회|집회|행진|시위/.test(text)) return false;
  if (future.test(text) || /내일|모레|오는\s*\d{1,2}일/.test(text)) return true;
  const match = text.match(/(?:(\d{1,2})월\s*)?(\d{1,2})일(?!간)/);
  if (!match || !input.publishedAt || /개최했다|열렸다|마쳤다|종료|지난\s*\d/.test(text)) return false;
  const date = new Date(Date.parse(input.publishedAt) + 9 * 3600_000);
  const day = Number(match[2]);
  return (!match[1] || Number(match[1]) === date.getUTCMonth() + 1)
    && day > date.getUTCDate() && day <= new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,0)).getUTCDate();
}

function evidenceText(value, sourceId) {
  // The same ambiguity affects both topic and action extraction.
  if (sourceId==="arxiv-ai" && !/\b(?:street|political|mass|anti-government|student) demonstrations?\b/.test(value)) {
    value=value.replace(/\bdemonstrations?\b/g," ");
  }
  if (sourceId==="arxiv-ai" && /\bevidence acquisition\b/.test(value)) {
    value=value.replace(/\bincumbent acquisition\b/g," ");
  }
  if (sourceId==="federal-register") value=value.replace(/\b(?:demonstration project|protest deadline)\b/g," ");
  // Winning streaks and the possessive suffix in 'airport' are not protests.
  return value.replace(/(?:연승|무패|상승|하락|고공|독주|신기록)\s*행진/g," ")
    .replace(/爆炸式(?:成長|增長|增长|擴張|增加|爆發)/g," ")
    .replace(/(공항|조항|사항|저항|포항)의/g,"$1");
}
function readClaims(fields, objects, input, aiContext) {
  const title = fields[0][1];
  const cancelled = input.withdrawn === true || input.withdrawn === 1 || input.withdrawn === "true"
    || /^(withdrawn|retracted|cancell?ed)$/.test(input.providerStatus) || withdrawal.test(title);
  const corrected = input.providerStatus === "corrected" || correction.test(title);
  // A provider-specific extraction may know about distinct actions and
  // deadlines that the title/teaser omits. Do not supplement it with guesses.
  const structured = (Array.isArray(input.claims) ? input.claims : []).filter(c =>
    knownTypes.has(c?.type) && ["withdrawn", "corrected", "reported", "announced"].includes(c.status));
  if (structured.length) {
    return structured.map(c => withClock({
      type: c.type, field: c.field || "metadata", status: cancelled || c.status === "withdrawn" ? "withdrawn" : corrected ? "corrected" : c.status,
      scope: strings(c.scope), conditions: strings(c.conditions),
      manualActionRequired: typeof c.manualActionRequired === "boolean" ? c.manualActionRequired : null,
      deadlineAt: validTime(c.deadlineAt), effectiveFrom: c.effectiveFrom, effectiveTo: c.effectiveTo, timeZone: c.originalTimeZone || c.timeZone || null
    }));
  }
  const claims = new Map();
  const productIds = objects.filter(o => o.type === "product").map(o => o.id);
  const add = (type, field, text, status, scope) => {
    const claim = { type, status, field, scope, ...qualifiers(text), ...period(text) };
    if (status === "withdrawn") claim.effectiveFrom = claim.effectiveTo = null;
    // Ignore a repeated teaser while retaining distinct dated resets and plans.
    const key = JSON.stringify({ ...claim, field: null });
    if (!claims.has(key)) claims.set(key, withClock(claim));
  };
  if (cancelled || corrected) add(cancelled ? "withdrawal" : "correction", withdrawal.test(title) || correction.test(title) ? "title" : "metadata",
    "", cancelled ? "withdrawn" : "corrected", []);
  for (const [field, value] of fields) {
    if (!value || field === "tags" || field === "product") continue;
    for (const text of value.split(/[。！？；;\n]|[.!?](?:\s+|$)/).map(s => s.trim()).filter(Boolean)) {
      const withdrawn = cancelled || withdrawal.test(text);
      if (uncertain.test(text) && !withdrawn) continue;
      const status = withdrawn ? "withdrawn" : corrected || correction.test(text) ? "corrected" : future.test(text) ? "announced" : "reported";
      const evidence = evidenceText(text, input.sourceId);
      const detected = actions.filter(([, rule]) => rule.test(evidence));
      const preview = assemblyPreview(input,text);
      if (preview && /학생\s*총회/.test(text) && /규탄|반대|항의/.test(text) && !detected.some(([type])=>type==="protest")) {
        detected.push(["protest"]);
      }
      if (aiContext && !credit.test(text)) {
        const productText = text.replace(resourceUsage, " ");
        for (const item of productActions) if (item[1].test(productText)) detected.push(item);
      }
      if (!detected.length && (status === "corrected" || status === "withdrawn") && !cancelled && !corrected) {
        detected.push([withdrawn ? "withdrawal" : "correction"]);
      }
      if (!detected.length) continue;
      const scope = objects.length ? objectsIn(text).map(o => o.id) : [];
      if (!scope.length && productIds.length === 1) scope.push(productIds[0]);
      for (const [type] of detected) {
        if (type==="protest" && /(?:집회|행진|학생\s*총회|시위)(?:를|가|는|을)?\s*(?:개최\s*)?취소(?!\s*요구)/.test(text)) {
          add(type,field,text,"withdrawn",[...new Set(scope)]);
          continue;
        }
        add(type, field, text, type==="protest" && preview && status==="reported" ? "announced" : status, [...new Set(scope)]);
      }
    }
  }
  return [...claims.values()];
}

// Narrow headline fallback for otherwise unmatched documents. The same
// predicate selects historical candidates without reclassifying every body.
export function unmatchedHeadlineTopics(sourceId, title) {
  const text = title.normalize("NFKC").toLowerCase();
  const results = [];
  const add = (id, reason, context) => results.push({ id, field: "title", reason, ...(context && { context }) });
  const issuer = twDisclosures.has(sourceId) || (sourceId === "yahoo-tw-stock-news" &&
    /【公告】|代(?:重要)?子公司|本公司|受邀參加/.test(text));
  if (issuer) {
    if (/(?:取得|處分|出售|買入).{0,14}有價證券/.test(text) &&
        /達實收資本額|一年內累積|代(?:重要)?子公司|櫃檯買賣市場|集中交易市場/.test(text)) {
      add("company.finance","issuer_security_transaction");
    }
    if (/受邀(?:參加|出席).{0,60}(?:證券|投信|投資銀行|goldman sachs|morgan stanley|美銀).{0,50}(?:論壇|座談會|conference|summit|forum)/.test(text)
        && !/研討會|永續|公益|取消/.test(text)) add("company.briefing","broker_investor_forum","announced");
    if (/法人董事.{0,12}(?:改派|指派|重新委派).{0,8}代表人|改派法人董事代表人/.test(text)) {
      add("company.people","director_representative_change");
    }
    if (/到期應付款.{0,15}應償還借款.{0,30}現金收支/.test(text)) add("company.finance","issuer_debt_schedule");
  }
  if (sourceId === "tw-ncdr-active-cap-alerts" && !/測試|演練|test/i.test(text)) {
    if (/^河川高水位.*已達[一二三]級警戒|^分洪警報.*已達分洪標準/.test(text)) add("hazard.flood","ncdr:water_level");
    if (/^空氣品質.*aqi大於150/.test(text)) add("hazard.pollution","ncdr:aqi_warning");
  }
  if (/\b(?:nuclear weapons?|ballistic missiles?|nuclear warheads?|military drills?)\b/.test(text)) add("world.defense","strategic_weapons_or_exercise");
  if (/\b(?:air strikes?|drone attacks?|missile attacks?|missile strikes?|cross-border shelling)\b/.test(text)) add("world.conflict","armed_attack");
  if (/槍擊送醫|持刀傷人|酒駕肇事|\b(?:mass shooting|fatal stabbing|deadly crash|shooting spree)\b/.test(text)) add("society.safety","public_safety_incident");
  return results;
}

export function classifyTopics(input = {}) {
  const { title, summary, excerpt } = input;
  const tags = strings(input.tags).map(t=>t.trim()).filter(t=>t && !/^\[object Object\]$/i.test(t));
  const fields = Object.entries({ title, summary, excerpt, product: input.product, tags: tags.join(" ") })
    .map(([field, value]) => [field, String(value || "").normalize("NFKC").toLowerCase().trim()]);
  const text = fields.map(([, value]) => value).join("\n").trim();
  const aiContext = ai.test(text);
  const hits = new Map();
  for (const [field, value] of fields) {
    if (!value) continue;
    if (/(?:董事|董監事|監察人)(?:任期屆滿|全面)?改\s*選|改\s*選(?:第.{1,5}屆)?(?:獨立)?(?:董事|董監事|監察人)/.test(value)) {
      for (const id of ["company.governance","company.people"]) {
        if (!hits.has(id)) hits.set(id,{id,field,reason:"board_election"});
      }
    }
    if (/改\s*選/.test(value) && boardRole.test(value) && value.split(/[。;；！？\n]/).some(sentence=>
      boardRole.test(sentence) && /改\s*選/.test(sentence) &&
      (!political.test(sentence) || sentence.split(/[,，]/).some(c=>boardRole.test(c)&&/改\s*選/.test(c)&&!political.test(c))))) {
      for (const id of ["company.governance","company.people"]) {
        if (!hits.has(id)) hits.set(id,{id,field,reason:"board_renewal"});
      }
    }
    if (input.sourceId==="tw-ncdr-active-cap-alerts" && /疏散避難|evacuation and shelter/.test(value)) {
      if (!hits.has("society.safety")) hits.set("society.safety",{id:"society.safety",field,reason:"cap_evacuation"});
    }
    financialTopics(value,field,input,hits);
    const local = contextualText(evidenceText(value,input.sourceId),input);
    scan(local, field, hits);
    if (/法說(?:$|[，,。:：；;！!？?\s]|會後|登場|釋出|揭露|報喜|簡報|重點|行情|前|後|訊息|聚焦|宣告|預告|展望|看好)|(?:召開|參加|舉行|舉辦|受邀|線上)法說/.test(local) && !hits.has("company.briefing")) {
      hits.set("company.briefing",{id:"company.briefing",field,reason:"investor_briefing"});
    }
    if (equityContext(local,input,field) && !hits.has("markets.equity")) hits.set("markets.equity",{id:"markets.equity",field,reason:"stock_market_context"});
    if (/공장(?:에)?서\s*불(?=$|[\s.,…·"'’]|이|나|났)/.test(local)) {
      for (const id of ["hazard.industry","hazard.fire"]) hits.set(id,{id,field,reason:"factory_fire_ko"});
    }
    if (/(?:工廠|廠區|湖口廠|工場|廠房|[廠厂]|공장|plant|factory).{0,24}(?:火警|火災|起火|大火|爆炸|事故|火灾|화재|fire\b|explosion\b)/.test(local)) {
      hits.set("hazard.industry", { id: "hazard.industry", field, reason: "industrial_incident" });
    }
  }
  if (!aiContext || credit.test(text)) hits.delete("ai.usage");
  structuredTopics(input,tags,fields,hits);
  for (const hit of hits.values()) {
    if (!hit.context && hit.id.startsWith("company.")) {
      const context = topicContext(hit.id,fields[0][1]);
      if (context) hit.context=context;
    }
  }
  const objects = [...new Map(objectsIn(text).map(o => [o.id, o])).values()];
  const claims = readClaims(fields, objects, input, aiContext);
  if (statusFeeds.has(input.sourceId) && claims.some(c => c.type === "incident") && !hits.has("security.outage")) {
    hits.set("security.outage", { id: "security.outage", field: "claims", reason: "service_incident" });
  }
  if (claims.some(c => ["promotion", "quota_reset", "limit_change"].includes(c.type)) && aiContext && !hits.has("ai.usage")) {
    hits.set("ai.usage", { id: "ai.usage", field: "claims", reason: "usage_claim" });
  }
  if (input.product === "Claude") {
    for (const tier of new Set(claims.flatMap(c => c.scope))) {
      if (!/^(?:Free|Pro|Max|Ultra|Team|seat-based Enterprise)$/.test(tier)) continue;
      const id = "anthropic.claude." + tier.toLowerCase().replace("seat-based ", "");
      if (!objects.some(o => o.id === id)) objects.push({ id, type: "plan", name: "Claude " + tier });
    }
  }
  if (!hits.size && typeof title === "string" && !secSources.has(input.sourceId) && input.sourceId !== "federal-register") {
    for (const hit of unmatchedHeadlineTopics(input.sourceId,title)) hits.set(hit.id,hit);
  }
  const topics = [...hits.values()];
  return { topics, objects, unknownReason: topics.length ? null : unmatched(input,fields), claims };
}

