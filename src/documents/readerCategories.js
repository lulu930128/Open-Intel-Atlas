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
  ["politics", /政府|修法|歐盟譴責|政策|法案|立法|國會|議會|內閣|總統|大選|關稅|出口規則|\b(?:legislation|parliament|presidential|government policy|elections?|tariffs?)\b/i],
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

export function readerCategories(doc, topics=[], facets=readerAIFacets(doc,topics)) {
  const found = new Set();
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
  for (const [category, pattern] of headlines) {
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
export const readerFilterCodes = new Set([...categoryCodes,...rules.map(([code])=>code),"ai_core","ai_general","ai_unknown"]);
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
