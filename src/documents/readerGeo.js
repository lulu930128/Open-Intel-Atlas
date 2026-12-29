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
  US: {
    institution: "白宮|白宫|五角大廈|五角大楼|美軍|美航艦|美海軍|美眾院|美參院|美債|那斯達克指數|納斯達克指數|백악관|연준|ホワイトハウス|米連邦準備制度理事会|Federal Reserve Bank|U.S. Congress|US Congress|United States Congress|US Supreme Court|U.S. Supreme Court|New York Stock Exchange|US Treasury|U.S. Treasury",
    administrative: "紐約|纽约|華盛頓特區|华盛顿特区|洛杉磯|洛杉矶|舊金山|旧金山|西雅圖|芝加哥|波士頓|加州|加利福尼亞州|德州|德克薩斯州|佛州|佛羅里達州|夏威夷州|阿拉斯加州|뉴욕|로스앤젤레스|시카고|샌프란시스코|캘리포니아|텍사스|ニューヨーク|カリフォルニア州|テキサス州|ロサンゼルス|New York|New York City|Los Angeles|San Francisco|San Diego|Chicago|Seattle|Boston|Las Vegas|Washington State|Washington, D.C.|Washington DC|Washington D.C.|California|Colorado|Texas|Florida|Massachusetts|Michigan|Minnesota|Ohio|Arizona|Nevada|North Carolina|South Carolina|Pennsylvania|New Jersey|Alaska|Hawaii|New Mexico|Silicon Valley",
    landmark: "Golden Gate Bridge|Manhattan"
  },
  CN: { institution: "中共|共軍|中國人民解放軍|中國人民銀行|人民幣匯率" },
  CD: { administrative: "金夏沙|金沙薩|金沙萨|Kinshasa" },
  CG: { administrative: "布拉薩市|布拉柴維爾|布拉柴维尔|Brazzaville" },
  TW: {
    institution: "行政院|立法院|監察院|司法院|考試院|衛福部|健保署|交通部公路局|疾管署|中央氣象署|國發會|金管會|國土署|退輔會|國民黨|民進黨|台灣民眾黨|臺灣民眾黨|台海|臺海|台指期|台灣證交所|Taiwan Strait|Legislative Yuan|Executive Yuan",
    municipality: "北市議員|中市議員|高市議員|嘉市議員|新北議員|竹縣府|中市府|高市府|南市府|嘉市府|彰縣府|宜縣府|花縣府|屏縣府|新北地檢署|桃檢|竹檢|雄檢|橋檢|彰檢|高檢署|桃機|三重區|樹林區|汐止區|淡水區|大安森林公園|北投區|信義商圈|美麗島站|台北車站|烏日區|鳳山區|小港機場|松山機場|恆春半島|墾丁|屏鵝公路|台灣海峽|Taipei Main Station|Penghu|Kinmen|Miaoli|Yunlin|Tainan",
    administrative: "新北|基隆|桃園|苗栗|彰化|南投|雲林|嘉義|屏東|宜蘭|花蓮|台東|臺東|澎湖|金門縣|馬祖列島|苗縣|彰縣|屏縣|雲縣府|北市府|竹市府|北市議會|北市警|竹市議會|中壢|板橋區|萬華區|柳營區|New Taipei|Taoyuan|Keelung|Hsinchu|Hualien|Taitung|Yilan|Chiayi|Nantou|Changhua|Pingtung",
    landmark: "合歡山|合欢山|大禹嶺|雪山隧道|蘇花公路|蘇花改|太魯閣|日月潭|阿里山|玉山國家公園|太平山國家森林遊樂區|Hehuanshan|Taroko Gorge",
    transport: "台鐵|臺鐵|台铁|台灣高鐵|臺灣高鐵|北捷|桃捷|中捷公司|高捷公司|台北捷運|臺北捷運|新北捷運|桃園機場|桃園機捷|新自強號|普悠瑪號|太魯閣號|柳營站|新營站|Taiwan Railways|Taiwan High Speed Rail|Taoyuan International Airport"
  },
  JP: {
    institution: "日本銀行|日経平均|日經指數|東京証券取引所|厚生労働省|総務省|警視庁|文部科学省|国土交通省|防衛省|気象庁|自衛隊|Bank of Japan|Tokyo Stock Exchange",
    prefecture: "福島県|福島縣|山形県|山形縣|宮城県|宮城縣|青森県|青森縣|岩手県|岩手縣|秋田県|秋田縣|茨城県|茨城縣|栃木県|栃木縣|群馬県|群馬縣|山梨県|山梨縣|長野県|長野縣|富山県|富山縣|福井県|福井縣|岐阜県|岐阜縣|愛知県|愛知縣|三重県|三重縣|滋賀県|滋賀縣|和歌山県|和歌山縣|鳥取県|鳥取縣|島根県|島根縣|岡山県|岡山縣|山口県|山口縣|徳島県|德島縣|香川県|香川縣|愛媛県|愛媛縣|高知県|高知縣|佐賀県|佐賀縣|長崎県|長崎縣|大分県|大分縣|宮崎県|宮崎縣|鹿児島県|鹿兒島縣|那覇市|神戸市|神戶市|北九州市|渋谷区|新宿区|東海道新幹線|Haneda Airport|Narita Airport|Nagasaki|Hiroshima",
    administrative: "京都府|京都市|京都|神奈川|橫濱|横浜|名古屋|札幌|仙台市|福岡|廣島縣|広島|沖繩|沖縄|熊本県|熊本縣|靜岡縣|静岡県|石川縣|石川県|新潟県|新潟縣|奈良縣|奈良県|千葉県|埼玉県|兵庫県|Kyoto|Yokohama|Nagoya|Sapporo|Fukuoka|Okinawa",
    landmark: "富士山|能登半島|桜島|Mount Fuji",
    transport: "新幹線|新干线|JR東日本|JR西日本|JR東海|JR九州|山手線|東海道線|羽田機場|羽田空港|成田機場|成田空港|Shinkansen|JR East|JR West"
  },
  KR: {
    institution: "한국은행|청와대|여의도|질병관리청|금융감독원|인천국제공항|코스피|코스닥|KOSPI|KOSDAQ|Bank of Korea|青瓦台|韓國央行|韓股",
    province: "전북특별자치도|전라북도|강원도|경북도|경남도|충남도|충북도|전남도|제주특별자치도|제주|울산|수원시|세종시|의정부시|성남시|고양시|안양시|이천시|파주시|용인시|시흥시|남양주시|안산시|화성시|평택시|하남시|김포시|오산시|춘천|원주시|강릉|속초시|동해시|청주시|천안시|아산시|공주시|서산시|전주시|익산시|군산시|목포|순천시|여수시|광양시|포항|김천시|경주시|안동시|영주시|창원|김해시|진주시|밀양시|거제시|양산시|서귀포|해운대|강남구|서초구|구로구|성동구|동대문구|영등포구|송파구|종로구|관악구|마포구|용산구|경기북부|경기남부|가덕도|지리산|Daejeon|Suwon|Gwangju|Daegu|Ulsan|Pohang|Gyeonggi|Gangwon|Changwon",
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
// abbreviations, ambiguous bare Congo or common personal names.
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

// Ignore publisher credits, datelines and outlet names. Attribution is
// separate even when the article happens to be about another country.
function attribution(term,after) {
  return /^(?:媒體|媒体|新聞社?|日報|時報|通訊社|電視台|メディア|신문|일보|언론|ニュース|タイムズ|타임스)|^=연합뉴스|^\.?\s+(?:media|press(?! secretary)|newspapers?|news agency|times|post|journal|globe|herald|tribune|daily news)\b/i.test(after)
    || (term==="USA" && /^ Today\b/.test(after));
}

// Offsets refer to NFKC text. Keep the literal matched span separate from
// navigation parents (e.g. ASIA) and from provider impact assertions.
export function titleRegionEvidence(title, sourceId) {
  if (typeof title !== "string" || !title) return [];
  const text = title.normalize("NFKC");
  const result = [];
  // 勞動部 is not a unique place name. The ministry's own release must
  // name it as the acting authority, not merely quote a foreign ministry.
  if (sourceId==="tw-mol-press") {
    const actor = /(?:^|[,。!?;])\s*(勞動部)(?=(?:今(?:日|\(\d+日?\))?|將|正式|已|與[\p{Script=Han}]{1,6}部(?:共同|攜手)?|攜手[\p{Script=Han}]{1,6}|第\d+屆[\p{Script=Han}]{1,8}獎)?(?:發布|公布|公告|修正|推出|放寬|預告|表揚|擴大|補助|核定|舉辦|辦理|推動|擬定|頒獎|訂定|調整|啟動|簽署|強化))/u.exec(text);
    if (actor) result.push({code:"TW",kind:"institution",term:actor[1],index:actor.index+actor[0].length-actor[1].length});
  }
  for (const match of text.matchAll(place)) {
    const term = match[0];
    const before = text.slice(0, match.index);
    const after = text.slice(match.index + term.length);
    const alias = aliases.get(term.toLowerCase());
    if (companyModifier(alias.code,after)) continue;
    // A news attribution locates the reporting outlet, not its subject.
    if (attribution(term,after)) continue;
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
    if (alias.code === "TW" && (["administrative","landmark","municipality"].includes(alias.kind) || term==="新竹")
        && /(?:中國|中国|香港|澳門|馬來西亞|新加坡|日本|東京|東京都|上海|深圳|香港島|廣東|廣州|福建|湖南|常州|江蘇|越南|韓國)(?:省|市|的)?\s*$/.test(before)) continue;
    if (/^(?:桃園|新北|台東|臺東|彰化|花蓮|基隆|南投|屏東|新竹|嘉義|雲林|仁川)$/.test(term)
        && /^(?:路(?!面|況|口|段)|街(?!頭)|胡同|大街)/.test(after)) continue;
    if (term==="桃園" && /^(?:三結義|結義|村|鎮|鄉|社區|里)/.test(after)) continue;
    if (term==="新北" && /^(?:區|京|疆|美|約|艦)/.test(after)) continue;
    if (/^[台臺]東$/.test(term) && /^(?:区|區)/.test(after)) continue;
    if (/^[台臺][鐵铁]$/.test(term) && (/[平舞電电天陽露櫃窗看一兩\d]$/.test(before) || /^(?:皮|架|板|鍋|鎚|錘)/.test(after))) continue;
    if (term==="台中" && /^(?:央|心)/.test(after)) continue;
    if (/^[台臺]海$/.test(term) && /^(?:外|鮮|運)/.test(after)) continue;
    if (term==="德州" && (/(?:山東|山东)省?$/.test(before) || /^(?:市|撲克|扑克|烤肉)/.test(after))) continue;
    if (term==="加州" && /^(?:卷|捲|牛排|旅館)/.test(after)) continue;
    if (/^(?:California|Texas|Boston|Chicago|New York|Colorado|Florida|Georgia)$/i.test(term)
        && /^\s+(?:rolls?|toast|steak|tea party|instruments|hold['’ ]?em|pizza|cream pie|life|rangers|yankees|red sox|cubs|bulls|bears|united|fried chicken)\b/i.test(after)) continue;
    if (term==="中共" && /^(?:有|同|享|計|事|振|鳴|\s*\d)/.test(after)) continue;
    if (term==="東京" && /^威力科創/.test(after)) continue;
    if (term==="京都" && (/[小南東北西]$/.test(before) || /^(?:念慈|風味)/.test(after))) continue;
    if (term==="仁川" && /^(?:鄉|鎮|村)/.test(after)) continue;
    if (term==="한국" && /^어/.test(after)) continue;
    if (term==="제주" && /^항공/.test(after)) continue;
    if (term==="인도" && /^(?:네시아|적|주의|\s*(?:및\s*)?(?:조건|지연|완료|시기|주행|보행))/.test(after)) continue;
    if (term==="대만" && (/[가-힣0-9]$|(?:^|\s)(?:한|두|세|네|몇|\d+)\s*$/.test(before) || /^(?:족|큼)/.test(after))) continue;
    if (term==="경주시" && /^간/.test(after)) continue;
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
  // Abbreviated Korean provinces need a boundary or a local suffix.
  // 경기 alone may be the economy or a match, 전남 may prefix 전남편.
  for (const match of text.matchAll(/(?<![가-힣])(?:경북|경남|충북|충남|전남|전북|강원)(?=$|[^가-힣]|지역|경찰|교육청|소방|지사|북부|남부|도청|도의회|에서|에는|에도|은|는)|(?<![가-힣])경기(?=\s*(?:도청|남부|북부|교육청|경찰청))/g)) {
    if (!result.some(item=>item.index===match.index && item.code==="KR"))
      result.push({code:"KR",term:match[0],index:match.index,kind:"administrative"});
  }
  // 대구 also means cod. Require municipal, business or local context.
  for (const match of text.matchAll(/대구(?=\s*(?:기업|교육청|지자체|경찰|소방|지역|시장|공항|시민|산업단지))/g)) {
    if (!result.some(item=>item.index===match.index && item.code==="KR"))
      result.push({code:"KR",term:match[0],index:match.index,kind:"administrative"});
  }
  for (const match of text.matchAll(/美(?=\s*(?:\d+월|무역|정부|증시|대통령|연준|대선|본토|의회|국무부|재무부))/g)) {
    result.push({code:"US",term:match[0],index:match.index,kind:"abbreviation"});
  }
  // Uppercase only: "us" is also a pronoun.
  for (const match of text.matchAll(/\b(?:US|USA|U\.S|EU|UK)\b/g)) {
    const term=match[0];
    const after = text.slice(match.index+term.length);
    if (attribution(term,after) || result.some(item=>item.index===match.index)) continue;
    if (companyModifier("US",after) && term.startsWith("U") && term!=="UK") continue;
    if (/indirectly (?:affects?|impacts?)\s*$/i.test(text.slice(0,match.index))) continue;
    result.push({code:term==="UK"?"GB":term==="EU"?"EU":"US",term,index:match.index,kind:"abbreviation"});
  }
  return result;
}

function directTitleRegions(title, indirect, sourceId) {
  const result = new Set();
  for (const {code} of titleRegionEvidence(title,sourceId)) {
    if (indirect?.has(code)) continue;
    if (parents.has(code)) addCountry(result, code);
    else result.add(code);
  }
  return [...result];
}

export function titleRegions(title,sourceId) {
  return directTitleRegions(title,undefined,sourceId);
}

function companyModifier(code,after) {
  return ["US","KR","TW","JP"].includes(code) &&
    /^(?:\.?[- ](?:based |tech |software |AI )?(?:firm|company|startup|corporation|chipmaker)\b|(?:科技|AI|半導體)?(?:企業|公司|大廠)|(?:的)?(?:微軟|谷歌|三星電子|台積電|豐田汽車)|\s*기업)/i.test(after);
}

// Jurisdiction of a named participant is weaker than an event location.
// Do not infer it from a feed, listing venue, SEC filing, or publisher. Keep
// the literal original span so a reader can audit that association.
const companies = [
  ["US", /美企|美商|美國(?=(?:科技|AI|半導體)?(?:企業|公司|大廠))|미국(?=\s*기업)|\b(?:US|U\.S\.?|American|United States)(?=[- ](?:based |tech |software |AI )?(?:firm|company|startup|corporation|chipmaker)\b)/g],
  ["KR", /韓企|韓商|(?:韓國|南韓)(?=(?:科技|AI|半導體)?(?:企業|公司|大廠))|한국(?=\s*기업)|\bSouth Korea(?:n)?(?=[- ](?:based |tech |AI )?(?:company|firm|startup|chipmaker)\b)/g],
  ["TW", /台商|臺商|[台臺]灣(?=(?:科技|AI|半導體)?(?:企業|公司|大廠))|대만(?=\s*기업)|\bTaiwan(?:ese)?(?=[- ](?:based |tech |AI )?(?:company|firm|startup|chipmaker)\b)/g],
  ["JP", /日企|日本(?=(?:科技|AI|半導體)?(?:企業|公司|大廠))|일본(?=\s*기업)|\bJapan(?:ese)?(?=[- ](?:based |tech |AI )?(?:company|firm|startup|chipmaker)\b)/g],
  ["US", /\b(?:Microsoft|NVIDIA|OpenAI|Anthropic|Google|Alphabet Inc\.?|Amazon\.com|AWS|Meta Platforms|Broadcom|Western Digital|Dell Technologies|GE Vernova|Oracle Corp(?:oration)?|Advanced Micro Devices|Texas Instruments|Intel Corp(?:oration)?|Apple Inc\.?|Tesla Inc\.?|Qualcomm|IBM|Salesforce)\b|微軟|微软|輝達|英偉達|英伟达|谷歌|亞馬遜|亚马逊|博通|마이크로소프트|엔비디아|오픈AI|구글|아마존|マイクロソフト|エヌビディア|グーグル/gi],
  ["US", /\b(?:Amazon|Apple|Meta|Alphabet|Oracle|Caterpillar|AMD|Intel|Tesla|Dell|SpaceX|Micron Technology|Berkshire Hathaway|Goldman Sachs|Morgan Stanley|JPMorgan Chase|Walmart|Netflix|Palantir|Coinbase|Lockheed Martin|Eli Lilly|Super Micro Computer|Cisco(?: Systems)?|Adobe Inc\.?|Boeing|Ford Motor|General Motors|Procter & Gamble)\b|英特爾|美光科技|特斯拉|蘋果公司|테슬라|스페이스X|앤트로픽|テスラ/gu],
  ["CN", /\bAlibaba(?: Group)?\b|阿里巴巴/g],
  ["KR", /\b(?:Samsung(?: Electronics)?|SK[ -]?hynix|LG Electronics|Hyundai Motor|Kakao|Naver|Korean Air)\b|三星電子|三星电子|삼성전자|SK하이닉스|현대자동차|네이버|카카오|한화시스템|대한항공|제주항공|サムスン電子/gi],
  ["TW", /\b(?:TSMC|Foxconn|MediaTek|ASUSTeK|Gigabyte Technology)\b|台積電|臺積電|台积电|鴻海|聯發科|台達電|臺達電|(?<!串|互|物|關)聯電|華碩|廣達電腦|緯創|技嘉|微星科技/gi],
  ["JP", /\b(?:Sony Group|Toyota(?: Motor)?|Honda Motor|Nissan Motor|SoftBank|Mitsubishi Electric|Nintendo)\b|豐田汽車|本田技研|日產汽車|任天堂|東京威力科創|トヨタ自動車|ソニーグループ|도요타자동차/gi]
];
const businessRole = /投資|投資家|投资|建設|興建|建造|建置|設廠|擴建|擴廠|簽約|合作|開發|發表|發布|推出|製造|開工|投產|營收|股價|財報|收購|資本|지원|매출|투자|발표|건설|개발|주최|인수|증설|設立|発表|提携|\b(?:build(?:s|ing)?|opens?|plans?|spend(?:s|ing)?|deal|surge[sd]?|soar[s]?|launch(?:es|ed)?|announc(?:e[sd]?|ing)|join(?:s|ing)?|invest(?:s|ed|ments?|ing)?|acquir(?:e[sd]?|ing)|partners?|partnership|profits?|earnings|growth|revenue|shares?|stock|inference|chip[s]?|servers?|CEO|CFO|contract|layoffs?|IPO|go public|debt|marketplace|transactions?|risk(?:s|ier)?|warns?|monetization|backlog|sales)\b/i;
const incidental = /\b(?:not|forget|instead of|better than|next|rival to|according to|via|source|like|powered by|using|on|search on|compared (?:to|with)|as reported by)\s*:?\s*$|並非|不是|別買|媲美|使用|類似|據|超越|取代|下一個|透過|来源[:：]|來源[:：]|출처[:：]|집계[:：]/i;
const ambiguous = /\b(?:Amazon (?:river|rainforest|basin)|Apple (?:pie|tree|juice|orchard|sauce|cider|harvest|seeds?)|alphabet (?:soup|letters)|Oracle of|caterpillar larvae|Tesla coil|Google (?:Maps|Translate|Search)|Microsoft (?:Word|Excel)|Amazon Prime Video|Meta[- ]analysis|Alibaba and the Forty Thieves|Cisco fish)\b|阿里巴巴與四十大盜|亞馬遜(?:河|雨林)|亚马逊(?:河|雨林)|아마존\s*(?:강|열대우림)|特斯拉線圈|美商(?:店|品)|台商(?:店|品)/i;
const companyAction = /股息|虧損|市值|財測|出貨|股東|融資|營利|獲利|擴產|併購|裁員|量產|市佔|業績|實收資本|股利|接單|業務合作|時価総額|決算|増収|買収|業務提携|設備投資|시총|공급계약|상장|주가|영업이익|배당금|\b(?:dividends?|earnings|market cap|market returns?|valuations?|investors?|supply contract|price targets?|mergers?|expansion|manufacturing|production|acquisition|factory|deliver(?:s|ed|ies)?|demand|guidance)\b/i;

const issuerActivity = /銷售(?:額|量)?|銷量|組裝|裝配|持股|持倉|減持|增持|加碼買進|減碼賣出|買超|賣超|市值|売上高|保有株|주식\s*매도|판매량|\b(?:built|assembled?|assembles|assembling|manufactured|sells?|sold|selling|stakes?|holdings?|shareholdings?|outlook|operating profit|revenues?|share price|stock price)\b/i;
// "vs." and issuer suffixes occur inside comparisons; periods elsewhere
// must isolate unrelated announcements. Split before bounding the context so
// a word such as "profit" cannot be cut in half and lose its boundary.
const sentenceEnd = /[。!?;]|(?<!\bvs|\binc|\bcorp|\bltd)\.\s+/i;
const question = /股價|股市|股票|股息|投資標的|持股|股利/;
const assessment = /看好|看漲|看跌|有信心|沒信心|評等|低估|高估|目標價/;
function substantiveRole(before, term, after) {
  const left=before.split(sentenceEnd), right=after.split(sentenceEnd);
  const lead=left.at(-1), tail=right[0];
  const statement=lead+term+tail;
  // A long headline may run multiple clauses together. Require the action
  // to be close to the company, measuring the start of a complete token.
  for (const pattern of [businessRole,companyAction,issuerActivity]) {
    if (pattern.test(term)) return true;
    const hit=tail.match(pattern);
    if ((hit && hit.index<96) || pattern.test(lead.slice(-96))) return true;
  }
  // A stock question may name its subjects only in the analyst's reply.
  // Conversely a growth headline can put the actual figures in the deck.
  if (question.test(left.at(-2) || "") && assessment.test(statement)) return true;
  return /成長|衰退|展望|下滑|轉虧|轉盈/.test(tail) &&
    /^(?:\s*(?:第?\d{1,4}[年月季]|[上下本去今][年月季]|[QH]\d)){0,3}\s*(?:營收|獲利|銷售額|盈利|淨利|業績)/i.test(right[1] || "");
}

export function companyEvidenceForTitle(value) {
  if (!value) return [];
  const text=value.normalize("NFKC");
  if (!businessRole.test(text) && !companyAction.test(text) && !issuerActivity.test(text) && !question.test(text)) return [];
  const evidence=[];
  for (const [code,pattern] of companies) {
    for (const match of text.matchAll(pattern)) {
      const before=text.slice(0,match.index), after=text.slice(match.index+match[0].length);
      if (incidental.test(before) || ambiguous.test(text.slice(match.index)) ||
          /^(?:曰|表示來源|로 검색|によると|에 따르면|[- ](?:style|like|powered|compatible|slogan|motto)\b)/i.test(after)) continue;
      if (!substantiveRole(before,match[0],after)) continue;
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
  for (const code of directTitleRegions(title, related, sourceId)) direct.add(code);
  for (const {code} of companyEvidence) addCountry(related,code);
  return { directRegions: [...direct], relatedRegions: [...related].filter(code => !direct.has(code)) };
}
