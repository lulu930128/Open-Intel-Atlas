import { affectedCountryAssertions, indirectImpactEvidenceForRegion, projectEventGeography } from "../atlasPromotion.js";

// Reader navigation groups. Membership is one-way: an EU issuer does not
// imply a particular member state. The Middle East overlaps continents.
const groups = {
  ASIA: "AF AM AZ BH BD BT BN KH CN CY GE HK IN ID IR IQ IL JP JO KZ KP KR KW KG LA LB MO MY MV MN MM NP OM PK PS PH QA SA SG LK SY TW TJ TH TL TR TM AE UZ VN YE",
  EUROPE: "AD AL AT AX BA BE BG BY CH CZ DE DK EE ES FI FO FR GB GG GI GR HR HU IE IM IS IT JE LI LT LU LV MC MD ME MK MT NL NO PL PT RO RS RU SE SI SJ SK SM UA VA EU",
  N_AMERICA: "AG AI AW BB BL BM BQ BS BZ CA CR CU CW DM DO GD GL GP GT HN HT JM KN KY LC MF MQ MS MX NI PA PM PR SV SX TC TT US VC VG VI",
  S_AMERICA: "AR BO BR BV CL CO EC FK GF GS GY PE PY SR UY VE",
  AFRICA: "AO BF BI BJ BW CD CF CG CI CM CV DJ DZ EG EH ER ET GA GH GM GN GQ GW IO KE KM LR LS LY MA MG ML MR MU MW MZ NA NE NG RE RW SC SD SH SL SN SO SS ST SZ TD TF TG TN TZ UG YT ZA ZM ZW",
  OCEANIA: "AS AU CC CK CX FJ FM GU HM KI MH MP NC NF NR NU NZ PF PG PN PW SB TK TO TV UM VU WF WS",
  MIDDLE_EAST: "AE BH EG IL IR IQ JO KW LB OM PS QA SA SY TR YE"
};
const parents = new Map([["AQ", []]]);
for (const [group, members] of Object.entries(groups)) {
  for (const code of members.split(" ")) {
    if (!parents.has(code)) parents.set(code, []);
    parents.get(code).push(group);
  }
}
export const regionCodes = new Set([...Object.keys(groups), ...parents.keys()]);

function decode(value) {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return null; }
}

function addCountry(target, code) {
  if (!parents.has(code)) return;
  target.add(code);
  for (const group of parents.get(code)) target.add(group);
}

// Reader-only title evidence, following the bilingual place/actor convention
// in newsroom/storyGroups. Never assign a story's location from its publisher.
// Keep longest names first so Indonesia does not count as India in Chinese.
const names = {
  EU: "歐盟|欧盟|欧州連合|유럽연합|European Union|European Commission",
  EUROPE: "歐洲|欧洲|歐元區|欧元区|欧州|ユーロ圏|유럽|Europe|European|eurozone|euro area",
  ASIA: "亞洲|亚洲|東南亞|东南亚|東亞|东亚|南亞|南亚|アジア|아시아|Asia|Asian",
  N_AMERICA: "北美洲|北美|北米|북미|North America|North American",
  S_AMERICA: "南美洲|南美|南米|남미|South America|South American",
  MIDDLE_EAST: "中東|中东|중동|Middle East|Middle Eastern",
  AFRICA: "非洲|アフリカ|아프리카|Africa|African",
  OCEANIA: "大洋洲|オセアニア|오세아니아|Oceania",
  TW: "台灣|臺灣|台湾|台北|臺北|台中|臺中|台南|臺南|高雄|新竹|台股|臺股|대만|Taiwan|Taiwanese|Taipei|Taichung|Kaohsiung",
  JP: "日本|東京|东京|大阪|北海道|日銀|日股|일본|Japan|Japanese|Tokyo|Osaka|Hokkaido",
  KR: "南韓|南韩|韓國|韩国|韓国|首爾|首尔|한국|대한민국|South Korea|South Korean|Seoul",
  KP: "北韓|北韩|北朝鮮|북한|North Korea|North Korean",
  CN: "中國|中国|北京|上海|深圳|중국|China|Chinese|Beijing|Shanghai|Shenzhen",
  HK: "香港|홍콩|Hong Kong",
  US: "美國|美国|米国|美股|聯準會|美聯儲|美联储|アメリカ|미국|United States|Federal Reserve|White House",
  RU: "俄羅斯|俄罗斯|莫斯科|ロシア|러시아|Russia|Russian|Moscow",
  UA: "烏克蘭|乌克兰|基輔|基辅|ウクライナ|우크라이나|Ukraine|Ukrainian|Kyiv",
  FI: "芬蘭|芬兰|フィンランド|핀란드|Finland|Finnish|Helsinki",
  DE: "德國|德国|ドイツ|독일|Germany|German|Berlin",
  FR: "法國|法国|フランス|프랑스|France|French",
  GB: "英國|英国|倫敦|伦敦|イギリス|영국|United Kingdom|Britain|British|London",
  IT: "義大利|意大利|イタリア|이탈리아|Italy|Italian",
  ES: "西班牙|スペイン|스페인|Spain|Spanish",
  PL: "波蘭|波兰|ポーランド|폴란드|Poland",
  IN: "印度|インド|인도|India|Indian",
  ID: "印度尼西亞|印度尼西亚|印尼|インドネシア|인도네시아|Indonesia|Indonesian",
  SG: "新加坡|シンガポール|싱가포르|Singapore",
  VN: "越南|ベトナム|베트남|Vietnam",
  TH: "泰國|泰国|태국|Thailand",
  PH: "菲律賓|菲律宾|フィリピン|필리핀|Philippines",
  IL: "以色列|イスラエル|이스라엘|Israel|Israeli",
  IR: "伊朗|イラン|Iran|Iranian",
  EG: "埃及|エジプト|이집트|Egypt",
  ZA: "南非|South Africa|South African",
  CA: "加拿大|カナダ|캐나다|Canada|Canadian",
  MX: "墨西哥|メキシコ|멕시코|Mexico|Mexican",
  BR: "巴西|ブラジル|브라질|Brazil|Brazilian",
  AU: "澳洲|澳大利亞|澳大利亚|オーストラリア|호주|Australia|Australian",
  NZ: "紐西蘭|新西兰|ニュージーランド|뉴질랜드|New Zealand",
  CD: "民主剛果|民主刚果|剛果民主共和國|刚果民主共和国|剛果(金)|刚果(金)|Democratic Republic of the Congo|Democratic Republic of Congo|DR Congo",
  CG: "剛果共和國|刚果共和国|剛果(布)|刚果(布)|Republic of the Congo|Republic of Congo",
  PS: "巴勒斯坦|Palestine",
  TT: "千里達及托巴哥",
  DO: "多明尼加|多米尼加",
  CU: "古巴|Cuba|キューバ|쿠바",
  HN: "宏都拉斯|洪都拉斯|Honduras|ホンジュラス|온두라스"
};
// Only unambiguous administrative names or qualified local names. Bare
// 中山, 新店, 太平山, 松山, 中央區, 光州 and 大田 occur in several countries.
const localNames = {
  CD: { administrative: "金夏沙|金沙薩|金沙萨|Kinshasa" },
  CG: { administrative: "布拉薩市|布拉柴維爾|布拉柴维尔|Brazzaville" },
  TW: {
    administrative: "新北|基隆|桃園|苗栗|彰化|南投|雲林|嘉義|屏東|宜蘭|花蓮|台東|臺東|澎湖|金門縣|馬祖列島|苗縣|彰縣|屏縣|雲縣府|北市府|竹市府|北市議會|北市警|竹市議會|中壢|板橋區|萬華區|柳營區|New Taipei|Taoyuan|Keelung|Hsinchu|Hualien|Taitung|Yilan|Chiayi|Nantou|Changhua|Pingtung",
    landmark: "合歡山|合欢山|大禹嶺|雪山隧道|蘇花公路|蘇花改|太魯閣|日月潭|阿里山|玉山國家公園|太平山國家森林遊樂區|Hehuanshan|Taroko Gorge",
    transport: "台鐵|臺鐵|台铁|台灣高鐵|臺灣高鐵|北捷|桃捷|中捷公司|高捷公司|台北捷運|臺北捷運|新北捷運|桃園機場|桃園機捷|新自強號|普悠瑪號|太魯閣號|柳營站|新營站|Taiwan Railways|Taiwan High Speed Rail|Taoyuan International Airport"
  },
  JP: {
    administrative: "京都府|京都市|京都|神奈川|橫濱|横浜|名古屋|札幌|仙台市|福岡|廣島縣|広島|沖繩|沖縄|熊本県|熊本縣|靜岡縣|静岡県|石川縣|石川県|新潟県|新潟縣|奈良縣|奈良県|千葉県|埼玉県|兵庫県|Kyoto|Yokohama|Nagoya|Sapporo|Fukuoka|Okinawa",
    landmark: "富士山|能登半島|桜島|Mount Fuji",
    transport: "新幹線|新干线|JR東日本|JR西日本|JR東海|JR九州|山手線|東海道線|羽田機場|羽田空港|成田機場|成田空港|Shinkansen|JR East|JR West"
  },
  KR: {
    administrative: "서울|부산|인천|제주도|제주시|대구시|강서구|대전시|광주광역시|울산시|경기도|경상남도|경상북도|강원특별자치도|전라남도|전북교육청|경북교육감|대전교육감|울주군|충주시|금천구|부천시|구미시|가덕신공항|충청남도|충청북도|釜山|仁川|濟州島|濟州市|首尔|京畿道|蔚山市|大邱市|Busan|Incheon|Jeju",
    landmark: "漢拏山|한라산|설악산",
    transport: "韓國鐵道公社|한국철도공사|코레일|서울교통공사|인천공항|仁川機場|KORAIL|KTX"
  }
};
const aliases = new Map();
function register(code, kind, list) {
  for (const name of list.split("|")) aliases.set(name.normalize("NFKC").toLowerCase(), { code, kind });
}
// Expand only the existing ISO navigation codes, once per worker. No free
// abbreviations, ambiguous bare Congo, common personal names or US states.
// Keep short Chinese names opt-in and let curated aliases take precedence.
const shortNames = new Set("不丹 汶萊 文莱 寮國 老挝 緬甸 缅甸 約旦 约旦 蒙古 卡達 葉門 也门 捷克 丹麥 丹麦 希臘 希腊 荷蘭 荷兰 瑞典 瑞士 挪威 冰島 冰岛 秘魯 秘鲁 智利 斐濟 斐济 帛琉 海地 蘇丹 苏丹".split(" "));
const ambiguousNames = new Set(["喬治亞","georgia","jordan","turkey","jersey","guernsey","réunion","dominica"]);
for (const locale of ["zh-TW","zh-CN","en"]) {
  const display = new Intl.DisplayNames(locale,{type:"region",fallback:"none"});
  for (const code of parents.keys()) {
    if (["EU","CG","CD","HK","MO"].includes(code)) continue;
    const name = display.of(code)?.normalize("NFKC").toLowerCase();
    if (!name || ambiguousNames.has(name)) continue;
    if (locale==="en" ? name.length<5 : !/\p{Script=Han}/u.test(name) || (name.length<3 && !shortNames.has(name))) continue;
    register(code,"country",name);
  }
}
for (const [code, list] of Object.entries(names)) register(code, "place_or_actor", list);
for (const [code, kinds] of Object.entries(localNames)) {
  for (const [kind, list] of Object.entries(kinds)) register(code, kind, list);
}
const terms = [...aliases.keys()].sort((a, b) => b.length - a.length);
// Share the leading word boundary so Latin alternatives are considered once
// at a word start, not at every character of every title.
function alternatives(latin) {
  return terms.filter(name=>/^[a-z]/.test(name)===latin).map(name=>
    name.replace(/[.*+?^{}$()|[\]\\]/g,"\\$&") + (/[a-z]$/.test(name) ? "\\b" : "")
  ).join("|");
}
const place = new RegExp(alternatives(false)+"|\\b(?:"+alternatives(true)+")","gi");

// Offsets refer to NFKC text. Keep the literal matched span separate from
// navigation parents (e.g. ASIA) and from provider impact assertions.
export function titleRegionEvidence(title) {
  if (typeof title !== "string" || !title) return [];
  const text = title.normalize("NFKC");
  const result = [];
  for (const match of text.matchAll(place)) {
    const term = match[0];
    const before = text.slice(0, match.index);
    const after = text.slice(match.index + term.length);
    const alias = aliases.get(term.toLowerCase());
    if (companyModifier(alias.code,after)) continue;
    // A news attribution locates the reporting outlet, not its subject.
    if (/^(?:媒體|媒体|新聞社|通訊社|電視台|メディア|언론)\s*(?:報導|報道|报道|稱|指出|引述|が報じ|보도)/.test(after)) continue;
    if (alias.kind==="country" || /^(?:CU|HN|CD|CG|TT|DO|PS)$/.test(alias.code)) {
      // A registered issuer name or jurisdiction suffix is not a news location.
      if (/^\S+ - .+ \(\d{10}\) \((?:Filer|Issuer|Reporting|Subject)\)/i.test(text) ||
          /^(?:商\S*?股份有限公司|股份有限公司|有限公司|集團|控股|科技公司|電子公司|大道|大街|路(?:段|\d|口|$)|\)?[ ,]*(?:inc|corp|co|ltd|limited|llc|sdn|holdings|technologies|street|avenue|road)\b)/i.test(after)) continue;
      if (term==="古巴" && /^(?:比倫|比伦|黎|雪茄|三明治)/.test(after)) continue;
      if (/^Cuba$/i.test(term) && /^\s+Gooding\b/i.test(after)) continue;
      if (term==="百慕達" && /[「『“][^」』”]+$/.test(before) && /^[」』”]/.test(after)) continue;
      if (term==="海地" && !/^(?:共和國|共和国|首都|地震|政府|總統|总统|警方|外海|難民|難民營)/.test(after)) continue;
      if (/^[蘇苏]丹$/.test(term) && /(?:汶萊|文莱|馬來西亞|马来西亚|阿曼|柔佛)(?:的)?$/.test(before)) continue;
      if (/^哥[倫伦]比[亞亚]$/.test(term) && /^(?:大學|大学|廣播公司|广播公司|特區|特区)/.test(after)) continue;
      if (term==="瑞士" && /^(?:信貸|信贷|銀行|银行)/.test(after)) continue;
      if (term==="蒙古" && (/[內内]$/.test(before) || /^(?:烤肉|包|帝國|帝国)/.test(after))) continue;
      if (/^[約约]旦$/.test(term) && /^(?:河|球鞋)/.test(after)) continue;
      if (term==="孟加拉" && /^(?:灣|湾|虎|貓|猫)/.test(after)) continue;
      if (/^(?:瑞士|荷蘭|丹麥|土耳其|比利時|瑞典)$/.test(term) && /^(?:刀|捲|卷|鬆餅|麵包|烤肉|巧克力|肉丸)/.test(after)) continue;
    }
    // Overseas namesakes, addresses, and unrelated substrings.
    if (alias.code === "TW" && (alias.kind==="administrative" || alias.kind==="landmark" || term==="新竹")
        && /(?:中國|中国|香港|澳門|馬來西亞|新加坡|日本|東京|東京都|上海|深圳|香港島|廣東|廣州|福建|湖南|常州|江蘇|越南|韓國)(?:省|市|的)?\s*$/.test(before)) continue;
    if (/^(?:桃園|新北|台東|臺東|彰化|花蓮|基隆|南投|屏東|新竹|嘉義|雲林|仁川)$/.test(term)
        && /^(?:路(?!面|況|口|段)|街(?!頭)|胡同|大街)/.test(after)) continue;
    if (term==="桃園" && /^(?:三結義|結義|村|鎮|鄉|社區|里)/.test(after)) continue;
    if (term==="新北" && /^(?:區|京|疆|美|約|艦)/.test(after)) continue;
    if (/^[台臺]東$/.test(term) && /^(?:区|區)/.test(after)) continue;
    if (/^[台臺][鐵铁]$/.test(term) && (/[平舞電电天陽露櫃窗看一兩\d]$/.test(before) || /^(?:皮|架|板|鍋|鎚|錘)/.test(after))) continue;
    if (term==="台中" && /^(?:央|心)/.test(after)) continue;
    if (term==="京都" && (/[小南東北西]$/.test(before) || /^(?:念慈|風味)/.test(after))) continue;
    if (term==="仁川" && /^(?:鄉|鎮|村)/.test(after)) continue;
    if (term==="한국" && /^어/.test(after)) continue;
    if (/^(?:韓國|韩国)$/.test(term) && /^瑜(?!伽)/.test(after)) continue;
    if (term==="부산" && /^(?:물|한|하게|스럽)/.test(after)) continue;
    if (term==="新幹線" && /(?:台灣|臺灣|中國|印度|越南)的?$/.test(before)) continue;
    if (match[0] === "日本" && /^(?:武士|忍者|和服|動漫角色|卡通人物|扮相)/.test(after)) continue;
    if (match[0] === "日本" && (/[今昨明毎每當当同]$/.test(before) || /^站/.test(after))) continue;
    if (match[0] === "台中" && /[平舞電电]$/.test(before)) continue;
    if (/^南[亞亚]$/.test(match[0]) && /^(科|塑膠|塑胶)/.test(after)) continue;
    // Travel metaphors, language/style labels and cuisine are not locations.
    if (/(?:秒飛|秒飞|彷彿|仿佛|宛如|偽出國|置身|神似|媲美|小京都|feels like|just like)[到去在\s「『"]*$/i.test(before)
      || /^(?:語|语|風情|风情|風格|风格|料理|美食|式餐|菜系|っぽい|風の|어\s|[- ](?:style|inspired|language|cuisine|food|lessons?)\b)/i.test(after)) continue;
    if (/(?:間接|间接)(?:影響|影响|衝擊|冲击|波及|牽動|牵动)\s*$|indirectly (?:affects?|impacts?)\s*$/i.test(before)) continue;
    result.push({...alias,term,index:match.index});
  }
  // 대구 also means cod. Require municipal, business or local context.
  for (const match of text.matchAll(/대구(?=\s*(?:기업|교육청|지자체|경찰|소방|지역|시장|공항|시민|산업단지))/g)) {
    if (!result.some(item=>item.index===match.index && item.code==="KR"))
      result.push({code:"KR",term:match[0],index:match.index,kind:"administrative"});
  }
  for (const match of text.matchAll(/美(?=증시|\s+(?:\d+월|무역|정부|증시|대통령|연준)|정부|대통령|연준)/g)) {
    result.push({code:"US",term:match[0],index:match.index,kind:"abbreviation"});
  }
  // Uppercase only: "us" is also a pronoun.
  for (const match of text.matchAll(/\b(?:US|USA|U\.S|EU|UK)\b/g)) {
    const term=match[0];
    if (companyModifier("US",text.slice(match.index+term.length)) && term.startsWith("U") && term!=="UK") continue;
    if (/indirectly (?:affects?|impacts?)\s*$/i.test(text.slice(0,match.index))) continue;
    result.push({code:term==="UK"?"GB":term==="EU"?"EU":"US",term,index:match.index,kind:"abbreviation"});
  }
  return result;
}

function directTitleRegions(title, indirect) {
  const result = new Set();
  for (const {code} of titleRegionEvidence(title)) {
    if (indirect?.has(code)) continue;
    if (parents.has(code)) addCountry(result, code);
    else result.add(code);
  }
  return [...result];
}

export function titleRegions(title) {
  return directTitleRegions(title);
}

function companyModifier(code,after) {
  return ["US","KR"].includes(code) &&
    /^(?:\.?[- ](?:based |tech |software |AI )?(?:firm|company|startup|corporation|chipmaker)\b|(?:科技|AI|半導體)?(?:企業|公司|大廠)|(?:的)?(?:微軟|谷歌|三星電子)|\s*기업)/i.test(after);
}

// Jurisdiction of a named participant is weaker than an event location.
// Do not infer it from a feed, listing venue, SEC filing, or publisher. Keep
// the literal original span so a reader can audit that association.
const companies = [
  ["US", /美企|美商|美國(?=(?:科技|AI|半導體)?(?:企業|公司|大廠))|미국(?=\s*기업)|\b(?:US|U\.S\.?|American)(?=[- ](?:based |tech |software |AI )?(?:firm|company|startup|corporation|chipmaker)\b)/g],
  ["KR", /韓企|韓商|韓國(?=(?:科技|AI|半導體)?(?:企業|公司|大廠))|한국(?=\s*기업)|\bSouth Korean(?= (?:tech |AI )?(?:company|firm|startup)\b)/g],
  ["US", /\b(?:Microsoft|NVIDIA|OpenAI|Anthropic|Google|Alphabet Inc\.?|Amazon\.com|AWS|Meta Platforms|Broadcom|Western Digital|Dell Technologies|GE Vernova|Oracle Corp(?:oration)?|Advanced Micro Devices|Intel Corp(?:oration)?|Apple Inc\.?|Tesla Inc\.?|Qualcomm|IBM|Salesforce)\b|微軟|微软|輝達|英偉達|英伟达|谷歌|亞馬遜|亚马逊|博通|마이크로소프트|엔비디아|오픈AI|구글|아마존|マイクロソフト|エヌビディア|グーグル/gi],
  ["US", /\b(?:Amazon|Apple|Meta|Alphabet|Oracle|Caterpillar|AMD|Intel|Tesla|Dell)\b/g],
  ["KR", /\b(?:Samsung(?: Electronics)?|SK hynix|LG Electronics|Hyundai Motor|Kakao|Naver)\b|三星電子|三星电子|삼성전자|SK하이닉스|현대자동차|네이버|카카오|한화시스템|サムスン電子/gi],
  ["TW", /\b(?:TSMC|Foxconn|MediaTek)\b|台積電|臺積電|台积电|鴻海|聯發科/gi]
];
const businessRole = /投資|投資家|投资|建設|興建|建造|建置|設廠|擴建|擴廠|簽約|合作|開發|發表|發布|推出|營收|股價|財報|收購|資本|지원|매출|투자|발표|건설|개발|주최|인수|증설|設立|発表|提携|\b(?:build(?:s|ing)?|opens?|plans?|spend(?:s|ing)?|deal|surge[sd]?|soar[s]?|launch(?:es|ed)?|announc(?:e[sd]?|ing)|join(?:s|ing)?|invest(?:s|ed|ments?|ing)?|acquir(?:e[sd]?|ing)|partners?|partnership|profits?|earnings|growth|revenue|shares?|stock|inference|chip[s]?|servers?|CEO|CFO|contract|layoffs?|IPO|go public|debt|marketplace|transactions?|risk(?:s|ier)?|good news for|warns?|monetization|backlog|sales)\b/i;
const incidental = /\b(?:forget|instead of|better than|next|rival to|according to|via|source|like|powered by|using|on|search on)\s*:?\s*$|媲美|使用|類似|據|超越|取代|下一個|透過|来源[:：]|출처[:：]/i;
const ambiguous = /\b(?:Amazon (?:river|rainforest|basin)|Apple (?:pie|tree|juice|orchard|sauce)|alphabet (?:soup|letters)|Oracle of|caterpillar larvae|Tesla coil|Google (?:Maps|Translate|Search)|Microsoft (?:Word|Excel)|Amazon Prime Video)\b/i;

export function companyEvidenceForTitle(value) {
  if (!value) return [];
  const text=value.normalize("NFKC");
  if (!businessRole.test(text)) return [];
  const evidence=[];
  for (const [code,pattern] of companies) {
    for (const match of text.matchAll(pattern)) {
      const before=text.slice(0,match.index), after=text.slice(match.index+match[0].length);
      if (incidental.test(before) || ambiguous.test(text.slice(match.index)) ||
          /^(?:曰|表示來源|로 검색|によると|[- ](?:style|like|powered|compatible)\b)/i.test(after)) continue;
      if (evidence.some(e=>e.index===match.index)) continue;
      evidence.push({code,field:"title",term:match[0],index:match.index});
    }
  }
  return evidence;
}

export function readerPublisherCountry(sourceId,country) {
  if (parents.has(country)) return country;
  if (sourceId?.startsWith("yonhap-")) return "KR";
  if (["yahoo-us-stock-news","nvidia-newsroom","nvidia-developer","openai-news","openai-changelog"].includes(sourceId)) return "US";
  return null;
}

// For visible supporting documents only, combine the published event's
// geography with structured assessments and original title evidence.
export function readerGeo({ sourceId, title, companyEvidence=companyEvidenceForTitle(title), locationJson, affectedCountriesJson, locations = [], relevance = [], supportingSources = [] } = {}) {
  const direct = new Set(), related = new Set();
  addCountry(direct, decode(locationJson)?.country_code);
  for (const item of affectedCountryAssertions(sourceId, decode(affectedCountriesJson))) {
    addCountry(item.impact === "direct" ? direct : related, item.country_code);
  }
  if (locations.length || relevance.length) {
    const entries = relevance.map(row => ({
      region_code: row.region_code, score: row.score,
      reason_codes: decode(row.reason_codes_json ?? row.reason_codes),
      evidence: decode(row.evidence_json ?? row.evidence)
    }));
    const geography = projectEventGeography(locations, entries, supportingSources);
    for (const code of geography.direct_countries) addCountry(direct, code);
    for (const item of entries.flatMap(indirectImpactEvidenceForRegion)) {
      if (supportingSources.some(doc => doc.id === item.document_id && doc.source_id === item.source_id)) {
        addCountry(related, item.country_code);
      }
    }
  }
  // Mentioning an explicitly indirect target is not stronger evidence than
  // the structured assertion. An independent direct location still wins.
  for (const code of directTitleRegions(title, related)) direct.add(code);
  for (const {code} of companyEvidence) addCountry(related,code);
  return { directRegions: [...direct], relatedRegions: [...related].filter(code => !direct.has(code)) };
}
