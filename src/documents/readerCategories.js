import { canDisplay } from "../atlasNewsroom.js";

// In display order. Reader categories overlap and never promote a document
// into an Event or change canonical domains, topic IDs or evidence.
export const categoryCodes = new Set([
  "ai", "technology", "semiconductor", "finance", "politics",
  "international", "society", "science", "hazards"
]);

// Keep the document exclusions from atlasStore.newsroomCandidates. Source
// enablement, usage context and time are checked against the live read scope.
const excluded = new Set(["sec-current-filings", "sec-issuer-submissions", "osv-dev", "cisa-kev"]);

export function readerEligible(doc) {
  if (excluded.has(doc.sourceId)) return false;
  let rights = doc.rightsJson;
  if (typeof rights === "string" && rights.trimStart().startsWith("{")) {
    try { rights = JSON.parse(rights); } catch { return false; }
  }
  return Boolean(canDisplay({
    title: doc.title, representative_url: doc.url, representative_source: doc.sourceName,
    source_attribution: doc.sourceAttribution, unmodified: rights?.requires_unmodified_display,
    attribution_required: rights?.attribution_required, license_url: rights?.license_url,
    credit_author: rights?.author
  }));
}

const groupCategories = new Map([
  ["ai", "ai"], ["software", "technology"], ["security", "technology"],
  ["semiconductor", "semiconductor"], ["company", "finance"], ["markets", "finance"],
  ["macro", "finance"], ["policy", "politics"], ["world", "international"],
  ["society", "society"], ["science", "science"], ["hazard", "hazards"]
]);

// Fill gaps in the narrower P16 topics using the headline and declared
// product only. A bare version number, country or ticker is not a subject.
const headlines = [
  ["technology", /科技|軟體|資安|軟件|雲端|機器人|資料中心|光通訊|量子運算|\b(?:technology|software|robotics|cybersecurity|data cent(?:er|re)s?|quantum computing)\b/i],
  ["semiconductor", /半導[體体]|半导体|晶片|芯片|晶圓|반도체|\b(?:semiconductors?|microchips?|chipmakers?|gpus?|cpus?|chipmaking)\b/i],
  ["finance", /創投|資金|財經|股市|台股|美股|財報|營收|經濟|出口統計|利率|匯率|通膨|\b(?:economy|economic|earnings|financial|stock market|inflation|gdp)\b/i],
  ["politics", /政府|修法|歐盟譴責|(?<!隱私|隐私|退款|退貨|公司|平台|企業|商店|用戶|網站)政策|法案|立法|國會|議會|內閣|總統|大選|關稅|出口規則|\b(?:legislation|parliament|presidential|government policy|elections?|tariffs?)\b/i],
  ["international", /國際局勢|地緣政治|外交|停火|戰爭|軍演|飛彈|空襲|制裁|關稅|\b(?:geopolitics|diplomacy|ceasefire|sanctions|tariffs)\b/i],
  ["society", /社會|公共安全|公共衛生|民生|教育|醫療|交通|鐵路|\b(?:public safety|public health|healthcare|education|public transport)\b/i],
  ["science", /科學|科學家|論文|天文|星系|生態|物理學|生物學|\b(?:science|scientists?|astronomy|galaxies|physics|biology|preprints?)\b/i],
  ["hazards", /災害|地震|強震|颱風|水災|山火|\b(?:disasters?|earthquakes?|typhoons?|wildfires?)\b/i]
];

// A financial disclosure need not be a capital purchase. A clinical trial
// need not be a published paper. Keep these signals in navigation only.
export function unmatchedCategories(sourceId, title) {
  const result = [];
  if (["twse-material-info","tpex-material-info","yahoo-tw-stock-news"].includes(sourceId)
      && /(?:取得|處分|承租|租賃).{0,18}使用權資產|(?:取得|處分)有價證券|衍生性商品交易資訊|股務代理機構|上櫃首日|上市首日/.test(title)) result.push("finance");
  if (/臨床試驗|新增適應症|\bclinical trials?\b/i.test(title)) result.push("science");
  if (/聲押|判刑.{0,12}(?:年|月|定讞)|檢方相驗|長照給付|\b(?:sentenced to prison|charged with murder)\b/i.test(title)) result.push("society");
  if (/修正三讀|憲政運作|重返執政|在野黨|\b(?:prime minister|vetoes .{1,45} bill|no-confidence vote)\b/i.test(title)) result.push("politics");
  return result;
}

// The broad desks remain stable. Like AI facets, the more specific filters
// are additive in reader_rows. Neither type of match promotes a story to an
// event or infers a subject from its feed, language, author or publisher.
const generalRules = {
  health: [
    /醫療|医疗|醫院|医院|醫師|医师|醫生|醫：|醫:|醫護|藥物|用藥|食藥署|臨床試驗|急診|病患|患者|癌症|抗癌|肺癌|血糖|糖尿病|高血壓|心肌梗塞|腦中風|慢性病|健保|長照|公共衛生|衛福部|疾管署|疫苗|防疫|禽流感|登革熱|流感疫情|傳染病|疫情|口蹄疫|確診|病歷|篩檢|診所|病情|(?:手術|疾病|感染)風險|心理健康|罕見疾病|急救|心臟病|腎臟病|大腸癌|病例|病媒蚊|慢性疲勞|疫區/,
    /医療|病院|診療|感染症|インフルエンザ|ワクチン|厚生労働省|의료|의대|병원|보건소|진료|건강보험|치료제|응급실|요양원|환자|감염|백신|인플루엔자|독감|방역|구제역|고병원성\s*AI/,
    /\b(?:public health|mental health|medical care|medical records?|health care|healthcare|hospitals?|patients?|vaccin(?:es?|ation)|clinical trials?|cancer|diabetes|influenza|bird flu|avian flu|infectious diseases?|disease outbreak)\b/i
  ],
  policy: [
    /(?<!隱私|隐私|退款|退貨|公司|平台|企業|商店|用戶|網站)政策|法規|法案|修法|新制上路|修正(?:草案|三讀)|條例(?:草案|修正|上路)|最低工資|基本工資|減稅|加稅|稅改|(?:年度|中央|地方|總)預算|(?:補助|津貼)(?:延長|加碼|調整|發放|金額)|出口管制|關稅|关税/,
    /法改正|規制緩和|閣議決定|補正予算|最低賃金|법안|개정안|조례안|규제\s*(?:완화|강화|개혁)|국정과제|최저임금|복지정책|정부\s*정책|정부\s*예산|지원금|세법|관세/,
    /\b(?:legislation|lawmakers|public policy|government polic(?:y|ies)|tax (?:reform|hikes?|cuts?)|minimum wage|(?:federal|state|government) (?:budget|regulations?)|export controls?|tariffs?|subsidies)\b/i
  ],
  local: [
    /(?:縣|市|區|鄉|鎮)公所|(?:縣|市)政府|(?:市|縣)政(?:會議|建設|報告|規劃)|(?:縣|市)府|(?:縣|市)議會|縣市長|地方(?:政府|自治|選舉|創生|公職)|都市更新|都市計畫|(?:市長|縣長|鄉長|鎮長|區長).{0,10}(?:就任|就職|連任|施政|視察|宣布|選舉)|(?:就任|就職|選出|連任).{0,10}(?:市長|縣長|鄉長|鎮長|區長)/,
    /市役所|区役所|市議会|県議会|知事選|市長選|自治体|지자체|지방자치|지방선거|시의회|도의회|군의회|구의회|도지사|구청장|군수(?:가|\s*선거)|주민센터|(?:시|군|구|도),\s*.{0,22}(?:예산|사업|지원|모집|추진|조성|개통|확대)/,
    /\b(?:city (?:hall|council)|town council|county (?:board|commissioners?)|municipal(?:ities|ity)?|mayoral|local government|zoning (?:rules|plans?|board))\b/i
  ],
  justice: [
    /(?<!立)法院|檢察官|地檢署|檢方|起訴|判刑|判決|判處|徒刑|緩刑|定讞|終審|羈押|聲押|交保|收押|抗告|無罪|有罪|提告|挨告|送辦|移送法辦|訴訟|敗訴|勝訴|官司|監護權/,
    /裁判所|検察庁|実刑|判決|逮捕|訴訟|법원|헌재|재판|구속|압수수색|기소(?:된|유예|돼|해|를|한|\s|$)|검찰|소송|선고|실형|징역|벌금형|무죄|유죄|판결|교도소/,
    /\b(?:lawsuits?|supreme court|appeals court|court (?:orders?|rules?|rulings?|rejects?|hearing)|indict(?:s|ed|ment)?|prosecutors?|convict(?:ed|ion)|acquitted|sentenced|charged with|pleads? (?:not )?guilty|sues|sued)\b/i
  ],
  transport: [
    /交通(?:事故|部|局|路線|運輸|管制|安全|違規|設施|壅塞|建設)|大眾運輸|鐵路|高鐵|聯結車|砂石車|貨車|肇事|駕駛(?:人|座|員|執照)|(?<![平舞電电天陽露櫃窗看一兩\d])[台臺]鐵(?!皮|架|板|鍋)|捷運|地鐵|輕軌|高架橋|客運|公車|計程車|國道|公路|高速公路|交流道|自行車道|封路|交管|塞車|車禍|酒駕|機場|航班|迫降|客機|渡輪/,
    /鉄道|地下鉄|新幹線|交通事故|運転見合わせ|通行止|空港|航空便|철도|지하철|고속도로|교통|기차역|열차|공항|항공편|항공사|대한항공|운항|버스(?:가|에|를|\s|$)|택시|음주운전|차량.{0,8}(?:고립|충돌|사고|추돌)/,
    /\b(?:railways?|railroads?|public transit|public transport(?:ation)?|subway|traffic (?:jams?|accidents?|restrictions?)|road closures?|highways?|airports?|airlines?|bus (?:routes?|services?)|flight (?:delays?|cancellations?)|(?:bus|train|plane|car) (?:crash|accident)|train derailment)\b/i
  ],
  education: [
    /教育|教改|教師|教職員|校園|學生|學校|學費|學測|會考|學區|幼兒園|入學|招生|教學課程|獎學金|大學(?!(?:醫院|附醫|附設醫院))|中學|國小(?:師生|學童|學生|校長|新生|教師)/,
    /学校|学生|大学(?!病院)|受験|入試|入学|教員|授業|학부모|교육|학생|학교|대학(?!병원)|고교|교사(?:가|를|들|\s|$)|내신|수능|입시|입학|유학|장학금|교원|유치원/,
    /\b(?:education(?:al)?|schools?|university|universities|students?|teachers?|tuition|scholarships?|college admissions?|curriculum)\b/i
  ],
  culture: [
    /文化(?:部|局|資產|遺產|交流|節|中心)|藝術|美術館|博物館|音樂(?:會|節|祭|獎|專輯|劇)|演唱會|交響樂|樂團|電影(?!響)|影展|戲劇|舞台劇|文學獎|書展|展覽|文物|非遺|遶境|舞團|金馬獎|金曲獎|金鐘獎/,
    /美術館|博物館|映画|展覧会|音楽|歌舞伎|공연|미술관|박물관|음악회|영화제|문화재|문화유산|전시회|콘서트|연극|오케스트라/,
    /\b(?:museums?|cinema|film festivals?|concerts?|symphony|orchestra|cultural heritage|art (?:gallery|exhibition)|music festivals?|literary prize)\b/i
  ],
  industry: [
    /產業|产业|供應鏈|供應商|製造業|製造商|建廠|設廠|擴廠|量產|擴產|產能|接單|出貨|市占|市佔|外銷|工業區|科學園區|科技園區|新創企業|零售業|建商|航空業|半導體廠|車廠|造船廠|併購|收購(?:案|股權|公司)/,
    /製造業|工業団地|生産拠点|工場建設|量産|自動車産業|산업|제조업|조선업|생산시설|공장|수출|공급망|수주(?!일)|양산(?!시)|기업\s*투자|인수합병|스타트업/,
    /\b(?:supply chains?|industrial (?:park|production|output)|manufacturers?|manufacturing|automakers?|chipmakers?|factory (?:output|orders?|closures?)|factories|startups?|mergers?|acquisitions?|to acquire|market share|mass production)\b/i
  ],
  society: [
    /警察|警方|員警|嫌犯|被害人|疑犯|竊賊|偷竊|詐騙|詐欺|家暴|性侵|性騷擾|霸凌|殺人案|兇殺|遺體|失蹤|遭逮|被逮|受困|受傷送醫|搶救|火警|火災|燒成火海|慘死|溺斃|喪命|送醫不治|竊盜|慘案|命案|毒品|工安|出獄|無家者|社福|托育|育兒|少子化|高齡化|身障|社會住宅|食安|勞資|過勞|監護權/,
    /警察|消防署|行方不明|容疑者|いじめ|少子化|경찰|소방|피해자|피의자|스토킹|교도소|검거|미성년자|가정폭력|성폭력|실종|살인|사망|숨져|추락|화재|체포|구조대|참변|출산율|저출생|고령화|장애인|노동자|근로자|노동청|복지시설/,
    /\b(?:police|arrests?|homicide|murder|missing persons?|domestic violence|homelessness|child care|food safety|strike action|workplace safety)\b/i
  ],
  international: [
    /軍艦|軍機|航艦|國軍|共軍|解放軍|潛艦|操演|實彈射擊|軍備|戰備|戰場|軍方|兵役|義務役|教召|軍事援助|和平協議|動武|武力威脅|邊境衝突|無人機(?:、飛彈)?(?:攻擊|空襲)|邦交|領事館|領空|領海|戰俘|叛軍|俄烏|中東戰事/,
    /武力攻撃|自衛隊|防衛省|ミサイル|大使館|軍事|외교부|대사관|군사|미사일|휴전|전쟁|방위비|공습|드론\s*공격|무력충돌|핵무기|정상회담/,
    /\b(?:foreign affairs|foreign policy|fighter jets?|aircraft carriers?|warships?|missile[s]?|airstrikes?|armed conflict|military aid|peace talks|peacekeepers?|embass(?:y|ies)|diplomats?)\b/i
  ],
  technology: [
    /作業系統|智慧型?手機|電競(?:螢幕|滑鼠|主機|筆電)|智慧穿戴|無人機(?:研發|測試|量產|機型|技術|系統|產業|製造|設計)|伺服器|處理器|顯示卡|驅動程式|電腦病毒|勒索軟體|惡意程式|衛星通訊|星鏈|網路安全|個資外洩|資安漏洞/,
    /スマートフォン|ソフトウェア|データセンター|サイバー|스마트폰|소프트웨어|데이터센터|로봇|해킹|사이버|드론\s*(?:기술|개발|산업|제조)|자율주행|인공지능/,
    /\b(?:smartphones?|operating system|malware|vulnerabilities|security patch|graphics cards?|processors?|cyberattacks?|satellite internet|self-driving|drone (?:technology|manufacturing|development))\b/i
  ],
  finance: [
    /股價|股息|股利|股東|股票|個股|股款|民間投資|投資報酬率|選股|台指期|大盤(?:指數|漲|跌)|道瓊|日經指數|指數期貨|美元指數|(?:台幣|歐元|英鎊|日圓|人民幣|美元)兌(?:美元|歐元|台幣|英鎊|日圓|人民幣)|結構性存款|本益比|殖利率|市值|市盈率|除權息|漲停|跌停|融資|券商|虧損|稅後(?:淨利|盈餘)|毛利率|淨值|投資組合|債券|證交所|期交所|資本市場|央行|聯準會|(?:聖誕|跨年|封關)行情|交易所買賣基金/,
    /株価|株式市場|投資家|日経平均|為替相場|증시|주식|주가(?:가|는|를|상승|하락|\s|$)|시총|시가총액|배당금|기준금리|환율|코스피|코스닥|상장사|영업이익/,
    /\b(?:(?:(?<!out of |in |chicken |beef |vegetable |taking )stock|stocks)(?! (?:photo|image|footage|inventory|broth|pot|cubes?|room|shortage|levels?))|share (?:price|buyback)|price targets?|investment portfolio|dividends?|market (?:returns?|cap(?:italization)?|valuation)|valuation|cash flow|bond yields?|52-week (?:high|low)|Wall Street analysts?|analyst ratings?|ETFs?|IPOs?|NASDAQ|S&P 500|Dow Jones|interest rates?)\b/i
  ],
  politics: [
    /立委|議長|立法院|行政院|立法委員|國民黨|民進黨|民眾黨|執政|黨團|藍綠(?:陣營|政黨|攻防|配|合|議員)|宣誓就職|不信任案|罷免案|(?:市長|縣長|議員).{0,12}(?:選戰|投票|連任|改選|就職)/,
    /国会|首相|大統領|内閣|衆議院|参議院|대통령|국회|여당|야당|시의원|도의원|대선|총리|연정|정치권|탄핵|백악관/,
    /\b(?:lawmakers?|Prime Minister|senators?|congressional|White House|vetoes|impeachment)\b/i
  ],
  hazards: [
    /寒流警報|暴雨警報|豪雨特報|低溫特報|暴風雪|土石流|大雨警報|津波警報|大雪警報|台風接近|폭설|한파|강풍|대설주의보|산불|지진|홍수|태풍|호우특보/,
    /\b(?:flood warnings?|storm warnings?|tornadoes|severe thunderstorms?|blizzards?|heat waves?)\b/i
  ]
};
const generalFilters = Object.keys(generalRules).filter(code => !categoryCodes.has(code));
// Reuse headline matches in the evidence array, once per category.
for (const [code, pattern] of headlines) (generalRules[code] ??= []).push(pattern);
const titleRules = Object.entries(generalRules);

export function readerGeneralFacets(doc) {
  const generalCategories = [], broadCategories = [], categoryEvidence = [];
  const title = (doc.title || "").normalize("NFKC");
  for (const [category, patterns] of titleRules) {
    for (const pattern of patterns) {
      const match = title.match(pattern);
      if (!match) continue;
      (categoryCodes.has(category) ? broadCategories : generalCategories).push(category);
      categoryEvidence.push({ field:"title", term:match[0], category });
      break;
    }
  }
  return { generalCategories, broadCategories, categoryEvidence };
}

export function readerCategories(doc, topics=[], facets=readerAIFacets(doc,topics), general=readerGeneralFacets(doc)) {
  const found = new Set(general.broadCategories);
  const title = [doc.title, doc.product].filter(Boolean).join(" ").normalize("NFKC");
  if (!topics.length) for (const category of unmatchedCategories(doc.sourceId, doc.title || "")) found.add(category);
  // Remove only the incidental weather phrase. Keep actual warnings, effects,
  // other hazards and structured observations, even in the same headline.
  const context = title.replace(/(?:不畏|無懼|不怕|冒著|頂著)(?:強烈)?寒流/g, "");
  if (/市集/.test(title)) found.add("society");
  for (const { id,field } of topics) {
    if (id==="hazard.snow" && field==="title" && context!==title &&
        !/大雪|寒害|寒流|暴雪|低溫特報|吹雪|警報|凍傷|凍死|災情|受困|停駛|停航|snowstorm|blizzard/i.test(context)) continue;
    const category = groupCategories.get(id.split(".")[0]);
    if (category) found.add(category);
    if (/^industrial\.(automation|robot|machine_tool|server|thermal|photonics|data_center)$/.test(id)) found.add("technology");
    if (["policy.export","policy.sanction","policy.tariff"].includes(id)) found.add("international");
    if (id === "world.election" || id === "ai.governance") found.add("politics");
    if (id === "policy.tariff") found.add("finance");
  }
  if (doc.product) for (const [category, pattern] of headlines) {
    if (!found.has(category) && pattern.test(title)) found.add(category);
  }
  if (facets.aiLevel) found.add("ai");
  else found.delete("ai");
  if (doc.documentType === "research") found.add("science");
  if (doc.documentType === "hazard_observation") found.add("hazards");
  if (doc.documentType === "security_advisory") found.add("technology");
  if (["financial_release","market_observation"].includes(doc.documentType)) found.add("finance");
  if (found.has("semiconductor") || (found.has("ai") && doc.documentType !== "research")) found.add("technology");
  return [...categoryCodes].filter(code => found.has(code));
}

// Reader-only facets. Preserve the nine broad desks and the narrower topic
// catalog used by saved topic filters, claims and event promotion.
const rules = [
  ["ai_models", /生成[式型]|生成AI|模型|大模式|챗봇|생성형|모델|언어모형|モデル|チャットボット|\b(?:models?|llms?|chatbots?|generative|gpt[- ]?\d+|chatgpt|claude|gemini|deepseek|qwen\d*|copilot)\b/i],
  ["ai_agents", /智能[體体]|代理(?:人|程式|工具)?|程式(?:助手|設計)|編程|编程|開發者|エージェント|コーディング|에이전트|코딩|코덱스|\b(?:agentic|agents?|codex|antigravity|coding|developer tools?|github copilot|sdk|claude code)\b/i],
  ["ai_research", /研究|論文|论文|評[測估]|评测|訓練|训练|機器學習|深度學習|机器学习|推[論理]|幻覺|演算[法式]|学習|推論|評価|연구|논문|학습|평가|추론|오답|\b(?:benchmarks?|research|papers?|training|fine[- ]tuning|inference|evaluation|transformers?|neural networks?|reinforcement learning|machine learning|deep learning|reasoning|hallucinations?)\b/i],
  ["ai_business", /產業|产业|企業|公司|新創|投資|投资|融資|收購|營收|業績|股價|概念股|財報|市場|資金調達|산업|기업|스타트업|매출|증시|투자|금융|고용|일자리|전환|\b(?:stocks?|market(?:s|place)?|ipo|deals?|growth|debt|spending|revenue|earnings|invest(?:s|ments?|ing)?|funding|raises?|acqui(?:res?|sition)|enterprise|monetization|boom|startups?|shares?|surge[sd]?|Q[1-4])\b/i],
  ["ai_infra", /高頻寬記憶體|高带宽内存|算力|晶片|芯片|半導體|伺服器|資料中心|数据中心|加速器|推論|電力|データセンター|半導体|데이터센터|반도체|전력|추론|\b(?:gpu[s]?|tpu[s]?|cuda|hbm\d*[a-z]?|accelerators?|chips?|semiconductors?|compute|inference|infrastructure|servers?|data ?cent(?:er|re)s?|electric power|gigawatts?)\b/i],
  ["ai_governance", /治理|法[規案律]|監[管理]|监管|規範|禁[止令]|著作[權権]|個資|倫理|安全性|透明度|規制|규제|법안|금지|윤리|저작권|정책|적발|준수|부정행위|\b(?:governance|regulat(?:es?|ion[s]?|ory)|legislation|policy|ethics|safety|copyright|privacy|bans?|AI act|oversight|lawsuit)\b/i],
  ["ai_society", /應用|应用|教育|教室|醫療|医疗|金融|藝術|詐騙|就業|社會|ロボット|活用|学校|医療|활용|교육|학교|교실|강좌|교사|학생|학과|이용권|배움터|해킹|광고|모니터링|채용|직무|일자리|고용|로봇|공항|자율|서비스|시스템|운영|연수|군사|전투|\b(?:applications?|adoption|jobs?|workers?|shopping|robots?|healthcare|medical|schools?|education|teachers?|scams?|deepfakes?|transport|artists?|transactions?)\b/i]
];
export const readerFilterCodes = new Set([...categoryCodes,...generalFilters,...rules.map(([code])=>code),"ai_core","ai_general","ai_unknown"]);
const signal = /高頻寬記憶體|高带宽内存|\b(?:HBM[3-9][A-Z]?|AI accelerators?|tensor cores?)\b|人工智[慧能]|人工知能|語言模型|语言模型|生成式模型|程式代理|智能[體体]|機器學習|机器学习|機械学習|強化學習|인공지능|생성형\s*AI|언어\s*모델|머신러닝|딥러닝|오픈AI|코덱스|챗GPT|제미나이|クロード|ジェミニ|チャットGPT|\b(?:ai|artificial intelligence|machine learning|neural networks?|deep learning|llms?|openai|anthropic|chatgpt|codex|claude|gemini|antigravity|gpt[- ]?\d+|deepmind|deepseek|qwen\d*|coding agents?|agent memory|agentic|github copilot)\b/i;
const bird = /禽流感|禽流行性感冒|鳥インフル|조류\s*(?:독감|인플루엔자)|고병원성|가금류|살처분|야생조류|\b(?:bird flu|avian (?:influenza|flu)|H[57]N\d)\b/i;
const homonym = /Claude (?:Monet|Debussy)|Gemini (?:constellation|zodiac|exchange)|Project Gemini|Codex (?:Alimentarius|Sinaiticus)|(?:star sign|horoscope|星座|双子座|雙子座)/i;
// A use case or investment theme is insufficient technical evidence.
// Keep product behaviour and measurable system performance separate from
// the mere presence of a technology name.
const performanceMetric = /效能評測|評測結果|反應時間|推論成本|基準測試|運算時間|推理延遲|速度提升|성능 평가|\b(?:machine time|benchmarks?|inference cost|response times?|error rate)\b|運算效能|運算性能|算力效率|吞吐量|延遲降低|推[論理]速度|加速比|能效比|精[確準]度|準確率|記憶體占用|處理速度|処理速度|推論性能|정확도|처리량|추론 속도|\b(?:throughput|latency|accuracy|tokens per second|speedup|performance gains?)\b/i;
const modelBehaviour = /幻覺|幻觉|偏誤|偏見|對齊|越獄|拒答|推理能力|上下文視窗|ハルシネーション|편향|환각|\b(?:hallucinations?|bias|alignment|sycophancy|jailbreaks?|context window|reasoning ability)\b/i;
const adoption = /問卷|上班族|受訪|民調|使用率|普及率|學校|校園|授課|培訓課程|文案撰寫|教室|研修|강좌|학교|교사|\b(?:workers?|students?|classrooms?|survey|poll|job losses|employees?|schoolchildren)\b/i;
const speculation = /投資基金|基金募集|\b(?:funds?|portfolios?|asset management)\b|債務|债务|泡沫|匯率|估值|行情|台股|美股|交易策略|股價|選股|殖利率|借金|株価|부채|주가|\b(?:bubble|valuation|rally|selloff|shareholders?|dividends?|earnings|stock picks?)\b/i;
const milestone = /量產|量产|投產|投产|試產|開工|動工|興建|設立|建置|啟用|擴建|擴產|建設|研發完成|改版|整合|重整|增設|升級|推新|支援|新功能|預覽|訓練完成|最適化|優化|加速|評価|稼働|改良|양산|착공|건설|구축|완공|개선|개발 완료|\b(?:builds?|building|built|construction|breaks? ground|mass production|deploys?|deployed|ships?|unveils?|upgrades?|adds?|improves?|supports?|integrates?|rolls? out|preview|expands?|optimizes?|faster)\b/i;
const operatingIssue = /(?:擅自|強制|自動|暗中?|偷偷|背景|未經同意).{0,5}(?:安裝|下載|抓取?|部署|載入|執行)|\b(?:silently|automatically|secretly) (?:installs?|downloads?|runs?)\b|系統異常|服務中斷|故障|當機|宕機|斷線|無法登入|無法使用|障害|서비스 장애|\b(?:unresponsive|disruption|downtime|unavailable|outage|degraded|elevated errors?)\b/i;
const externalContext = /管制|禁令|走私|信評|受惠|受益|市占|佔比|占比|供應鏈|利用率|漲價|投資領域|貿易|出口限制|詐騙|詐欺|犯案|利用者|규제|수출 제한|밀수|\b(?:smuggling|sanctions?|export controls?|market share|trade war|beneficiaries|benefit from|scams?|fraud)\b/i;
const answerTest = /(?:回答|回覆|對話|應答|答案|responses?|answers?).{0,18}(?:錯誤|失準|誤導|改口|翻轉|正確|不一致|inaccurate|incorrect|reversal)/i;
const technical = /模型|智能體|算力|推[論理]|語言模型|晶片|資料中心|訓練|微調|量化模型|深度學習|データセンター|モデル|모델|에이전트|추론|학습|반도체|\b(?:models?|GPT[- ]?\d+|agentic|agents?|training|research|inference|compute|benchmarks?|gpu[s]?|infrastructure|data ?centers?|chips?|coding|fine[- ]tuning|llms?|neural networks?|machine learning|deep learning)\b/i;
const weak = /AI교실|지원|정식 운영|주최|교육|지자체|投資建議|股價|股市|股息|概念股|看好|증시|종목|\b(?:stocks?|shares?|etfs?|to buy|price target|investors?|bet|boom|market rally|marketplace|debt|transactions?|shares|what does|what could)\b/i;
const rollout = /推(?:出)?[^，。！？]{0,12}新(?:款|版|一代)?(?:模型|晶片|GPU|處理器)|亮相|發佈|發布|發表|開源|推出|上線|更新|発表|公開|출시|공개|\b(?:release[sd]?|launch(?:es|ed)?|introduc(?:e[sd]?|ing)|announc(?:e[sd]?|ing)|now available|is here|open[ -]source)\b/i;
const firstParty = new Set(["openai-news","openai-changelog","google-deepmind","huggingface-blog"]);
const dedicated = new Set(["arxiv-ai",...firstParty,"techcrunch-ai","wired-ai","verge-ai"]);
const systemIncident = /系統漏洞|系统漏洞|裝置掃描|惡意程式|間諜軟體|資料外洩|緊急(?:撤銷|下架)|脆弱性|취약점|정보\s*유출|\b(?:security flaw|vulnerabilit(?:y|ies)|spyware|malware|data breach|outage|rollback)\b/i;
const development = /開發(?:啟動|計畫)|啟動研發|開発に着手|개발\s*(?:착수|성공|시작)|\b(?:begins?|starts?) development\b/i;

// Candidate selection for the same-version repair. Existing ai rows are
// included separately, including rows whose original evidence was in tags.
export function isAiCandidate(title,sourceId) {
  return dedicated.has(sourceId) || signal.test(title.normalize("NFKC"));
}

export function readerAIFacets(doc, topics=[]) {
  const title=(doc.title || "").normalize("NFKC");
  const product=String(doc.product || "").normalize("NFKC");
  const no={aiLevel:null,aiEvidence:[],aiCategories:[]};
  // AI is the standard abbreviation for avian influenza in Korean news.
  const negative=bird.test(title) || homonym.test(title);
  const text=negative ? title.replace(/\b(?:AI|Claude|Gemini|Codex)\b/gi," ") : title;
  const main=text.match(signal), declared=product.match(signal);
  const hit=topics.find(t=>t.id.startsWith("ai."));
  const paper=doc.sourceId==="arxiv-ai";
  const scoped=dedicated.has(doc.sourceId);
  if (!main && !declared && (negative || (!hit && !scoped))) return no;
  const field=main?"title":declared?"product":scoped?"source":String(hit.field || "topic");
  const term=main?.[0] || declared?.[0] || (scoped?doc.sourceId:hit.id);
  const aiEvidence=[{field,term,category:"ai"}];
  const found=new Set();
  for (const [category,pattern] of rules) {
    const titleHit=text.match(pattern), match=titleHit || product.match(pattern);
    if (match) {
      found.add(category);
      aiEvidence.push({field:titleHit?"title":"product",term:match[0],category});
    }
  }
  if (paper && !found.has("ai_research")) {
    found.add("ai_research");
    aiEvidence.push({field:"source",term:doc.sourceId,category:"ai_research"});
  }
  const incident=main && !externalContext.test(text) && (text.match(systemIncident) ||
    (found.has("ai_models") && text.match(operatingIssue)));
  const building=main && text.match(development);
  if ((incident || building) && !found.has("ai_models")) {
    found.add("ai_models");
    aiEvidence.push({field:"title",term:(incident || building)[0],category:"ai_models"});
  }
  const behaviour=(main || declared) && (found.has("ai_models") || /OpenAI|Anthropic|DeepMind/i.test(text)) && text.match(modelBehaviour);
  const metric=(main || declared) && (text.match(performanceMetric) ||
    (/\d+(?:\.\d+)?\s*%/.test(text) && text.match(answerTest)));
  if (behaviour || metric) {
    found.add("ai_research");
    aiEvidence.push({field:"title",term:(behaviour || metric)[0],category:"ai_research"});
  }
  if (adoption.test(text)) {
    found.add("ai_society");
    aiEvidence.push({field:"title",term:text.match(adoption)[0],category:"ai_society"});
  }
  if (speculation.test(text)) {
    found.add("ai_business");
    aiEvidence.push({field:"title",term:text.match(speculation)[0],category:"ai_business"});
  }
  const official=firstParty.has(doc.sourceId) || doc.documentType==="official_statement";
  if (official && (main || declared) && rollout.test(text) && !found.size) {
    found.add("ai_models");
    aiEvidence.push({field:"title",term:text.match(rollout)[0],category:"ai_models"});
  }
  // Require both a technical subject and an action. Policy, demand and
  // market stories often name the same hardware as an engineering report.
  const subject=technical.test(text) || ["ai_models","ai_agents","ai_infra"].some(c=>found.has(c));
  const action=text.match(rollout) || text.match(milestone);
  const change=action && (subject || official);
  const contextOnly=adoption.test(text) || speculation.test(text) || weak.test(text) || externalContext.test(text);
  const mechanism=/推[論理]|微調|模型訓練|開發工具|程式代理|強化學習|エージェント|미세조정|\b(?:inference|fine[- ]tuning|coding agents?|reinforcement learning)\b/i.test(text);
  const core=paper || ((main || declared) && (incident || building || behaviour || metric ||
    (!contextOnly && (change || mechanism || found.has("ai_agents")))));
  if (core && change) aiEvidence.push({field:"title",term:action[0],category:"ai_core"});
  const aiLevel=core?"core":found.size?"general":"unknown";
  return {aiLevel,aiEvidence,aiCategories:[...found]};
}
