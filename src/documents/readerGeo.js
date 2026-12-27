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
  NZ: "紐西蘭|新西兰|ニュージーランド|뉴질랜드|New Zealand"
};
const aliases = new Map(Object.entries(names).flatMap(([code, list]) =>
  list.split("|").map(name => [name.toLowerCase(), code])));
const terms = [...aliases.keys()].sort((a, b) => b.length - a.length);
const place = new RegExp(terms.map(name => /^[a-z]/.test(name) ? "\\b" + name + "\\b" : name).join("|"), "gi");

function directTitleRegions(title, indirect) {
  if (typeof title !== "string" || !title) return [];
  const text = title.normalize("NFKC");
  const result = new Set();
  function include(code) {
    if (indirect?.has(code)) return;
    if (parents.has(code)) addCountry(result, code);
    else result.add(code);
  }
  for (const match of text.matchAll(place)) {
    const before = text.slice(Math.max(0, match.index - 20), match.index);
    const after = text.slice(match.index + match[0].length, match.index + match[0].length + 20);
    if (match[0] === "日本" && /^(?:武士|忍者|和服|動漫角色|卡通人物|扮相)/.test(after)) continue;
    if (match[0] === "日本" && (/[今昨明毎每當当同]$/.test(before) || /^站/.test(after))) continue;
    if (match[0] === "台中" && /[平舞電电]$/.test(before)) continue;
    if (/^南[亞亚]$/.test(match[0]) && /^(科|塑膠|塑胶)/.test(after)) continue;
    // Travel metaphors, language/style labels and cuisine are not locations.
    if (/(?:秒飛|秒飞|彷彿|仿佛|宛如|偽出國|置身|神似|媲美|小京都|feels like|just like)[到去在\s「『"]*$/i.test(before)
      || /^(?:語|语|風情|风情|風格|风格|料理|美食|式餐|菜系|っぽい|風の|어\s|[- ](?:style|inspired|language|cuisine|food|lessons?)\b)/i.test(after)) continue;
    if (/(?:間接|间接)(?:影響|影响|衝擊|冲击|波及|牽動|牵动)\s*$|indirectly (?:affects?|impacts?)\s*$/i.test(before)) continue;
    include(aliases.get(match[0].toLowerCase()));
  }
  // Uppercase only: "us" is also a pronoun.
  for (const [abbr, code] of [[/\b(?:US|USA|U\.S)\b/, "US"], [/\bEU\b/, "EU"], [/\bUK\b/, "GB"]]) {
    if (abbr.test(text)) include(code);
  }
  return [...result];
}

export function titleRegions(title) {
  return directTitleRegions(title);
}

// Read normalized document evidence and, when available, the published
// event's geography. Only visible supporting documents can attest impacts.
// A source's jurisdiction, language or relevance score alone is insufficient.
export function readerGeo({ sourceId, title, locationJson, affectedCountriesJson, locations = [], relevance = [], supportingSources = [] } = {}) {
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
  return { directRegions: [...direct], relatedRegions: [...related].filter(code => !direct.has(code)) };
}
