import { quantityKeys as quantities } from "./quantities.js";

// A reading aid for *already qualified* reports. Never changes Story membership,
// independent evidence counts, or the verification status of any event.
export function reportPublisher(row) {
  const key = (row.publisher_key?.trim() || row.source_id?.trim() ||
    URL.parse(row.representative_url)?.hostname || "").toLowerCase().replace(/^www\./, "");
  if (/^(?:bbc(?:\.com|\.co\.uk|-.+)?|feeds\.bbci\.co\.uk)$/.test(key)) return "bbc";
  if (/^(?:cna(?:\.com\.tw|-.+)?|focustaiwan\.tw)$/.test(key)) return "cna";
  return key;
}

// Known bilingual names let unlike headlines match on specific facts. A company,
// an industry or a country alone never identifies an event.
const ACTORS = [
  /台積電|台積公司|\btsmc\b/, /輝達|\bnvidia\b/, /美光|\bmicron\b/, /蘋果|\bapple\b/,
  /微軟|\bmicrosoft\b/, /超微(?!電腦)|\bamd\b/, /英特爾|\bintel\b/, /高通|\bqualcomm\b/,
  /聯發科|\bmediatek\b/, /三星|\bsamsung\b/, /鴻海|\bfoxconn\b/, /特斯拉|\btesla\b/,
  /亞馬遜|\bamazon\b/, /谷歌|\bgoogle\b/, /\bopenai\b/, /\banthropic\b/, /\bmeta\b/,
  /超微電腦|\bsupermicro\b/, /博通|\bbroadcom\b/, /海力士|\bhynix\b/, /\bspacex\b/,
  /聯準會|美聯儲|\b(?:federal reserve|fed|fomc)\b/, /日本央行|日銀|\b(?:bank of japan|boj)\b/,
  /歐洲央行|\b(?:european central bank|ecb)\b/,
  /美國|美方|美股|\b(?:usa|united states)\b/, /中國|中方|北京|\b(?:china|chinese|beijing)\b/,
  /台灣|台海|台股|\btaiwan(?:ese)?\b/, /日本|日股|\bjapan(?:ese)?\b/, /南韓|韓股|\bsouth korea\b/,
  /台南|\btainan\b/, /高雄|\bkaohsiung\b/, /台中|\btaichung\b/, /新竹|\bhsinchu\b/,
  /港股|香港|\bhong kong\b/, /歐股|歐洲|\beurope(?:an)?\b/, /印度|\bindia(?:n)?\b/,
  /歐盟|\b(?:eu|european union)\b/, /北約|\bnato\b/, /聯合國|\b(?:un|united nations)\b/,
  /烏克蘭|俄烏|烏俄|\bukrain(?:e|ian)\b/, /俄羅斯|俄烏|烏俄|\brussia(?:n)?\b/,
  /莫斯科|\bmoscow\b/, /基輔|\bkyiv\b/, /克里米亞|\bcrimea\b/,
  /以色列|以軍|\bisrael(?:i)?\b/, /哈瑪斯|哈馬斯|\bhamas\b/, /加薩|\bgaza\b/,
  /伊朗|\biran(?:ian)?\b/, /德州|德克薩斯|\btexas\b/, /亞利桑那|\barizona\b/,
  /川普|特朗普|\btrump\b/, /普丁|普京|\bputin\b/, /習近平|\bxi jinping\b/
];
const ACTIONS = [
  /推出|發表|發布|亮相|問世|\b(?:launch(?:es|ed)?|unveils?|introduces?|debuts?|releases?)\b/,
  /量產|\b(?:mass|volume) production\b/, /建廠|設廠|擴廠|興建|\b(?:builds?|constructs?|breaks? ground)\b/,
  /合作|攜手|攜(?=[a-z])|結盟|\b(?:partnership|collaborat(?:es?|ion)|teams? up|partners?)\b/,
  /投資|\binvest(?:s|ed|ment)?\b/, /收購|併購|\b(?:acquires?|acquisition|buys?|takeover)\b/,
  /融資|募資|籌資|\b(?:funding|raises?|financing)\b/, /裁員|\b(?:layoffs?|lays? off|cuts? jobs)\b/,
  /中斷|當機|停擺|故障|\b(?:outage|goes down|disruption)\b/, /提告|反告|起訴|\b(?:sues?|lawsuit|indicts?)\b/,
  /管制|限制出口|\bexport (?:controls?|curbs?|restrictions?)\b/, /制裁|\bsanctions?\b/,
  /關稅|\btariffs?\b/,
  /難以預測|難以解釋|無法解釋|仍不清楚|\b(?:can.t explain|don.t know how|unpredictable)\b/
];
// Specific two-party actions don't always mention a third entity or a product.
const BILATERAL = [
  /停火|休戰|\b(?:ceasefire|truce)\b/,
  /換俘|交換(?:戰俘|囚犯)|戰俘交換|\b(?:prisoner (?:swap|exchange)|(?:swap|exchange) prisoners)\b/,
  /簽署貿易協定|簽署貿易協議|\bsigns? (?:a )?trade (?:deal|agreement)\b/
];
const RATES = [
  /升息|加息|\b(?:hikes?|raises?|lifts?) (?:interest )?rates?\b/,
  /降息|減息|\b(?:cuts?|lowers?) (?:interest )?rates?\b/,
  /利率不變|利率按兵不動|\b(?:holds?|keeps?) (?:interest )?rates?\b/
];
const DETAILS = [
  /半導體|晶片|顯示卡|繪圖處理器|\b(?:semiconductors?|chips?|gpus?)\b/, /記憶體|\b(?:memory|dram|hbm)\b/,
  /顯示卡|繪圖處理器|\bgpus?\b/, /資料中心|\bdata cent(?:er|re)s?\b/,
  /晶圓廠|建廠|設廠|\b(?:fabs?|plants?|factories|factory)\b/, /模型|\bmodels?\b/,
  /執行長|\b(?:ceo|chief executive|boss)\b/, /人工智慧|\bai\b/, /手機|\bsmartphones?\b/,
  /國防預算|國防支出|\bdefen[cs]e (?:budget|spending)\b/, /原油|油價|\boil\b/,
  /戰機|\bfighter jets?\b/, /飛彈|導彈|\bmissiles?\b/,
  /商業機密|營業秘密|\btrade secrets?\b/, /光學引擎|\boptical engines?\b/,
  /設施|基建|基礎建設|\binfrastructure\b/
];
const PRODUCTS = /\b(?:[a-z]{1,12}-?\d+(?:\.\d+)?[a-z]*|(?:gpt|rtx|iphone|pixel|galaxy|ryzen|hbm) \d+(?:\.\d+)?[a-z]*|blackwell|rubin|gemini|claude|grok|siri|chatgpt|copilot|deepseek)\b/g;

const HOUR = 3_600_000;
const STOP = new Set("a an and as at by for from how in is it more new of on or over says the to vs with after".split(" "));
const MARKET = /[台美日歐港韓]股|股市|盤中|開盤|收盤|收漲|收跌|\b(?:stocks?|shares|markets?|nasdaq|wall street)\b/;
const DIRECTION = [
  /收漲|收高|上漲|走高|走揚|收紅|調升|升息|大漲|股漲|\b(?:rises?|gains?|higher|hikes?)\b/,
  /收跌|收低|下跌|走低|下挫|收黑|調降|降息|重挫|大跌|股跌|\b(?:falls?|drops?|lower|cuts?)\b/
];
const STAGES = [
  /取消|撤回|否認|不會|拒絕|駁回|否決|破局|違反|\b(?:not|never|denies|rejects?|cancels?|vetoes?|violates?)\b/,
  /解除|撤銷|解禁|廢止|廢除|終止|中止|暫停|失效|到期|屆滿|\b(?:lift(?:s|ed|ing)?(?! (?:interest )?rates?)|repeal(?:s|ed)?|revokes?|revoked|suspends?|suspended|expires?|expired|ends?|ended|terminates?|terminated)\b/,
  /擬|考慮|傳出|洽談|提案|研議|談判|協商|\b(?:may|could|plans?|talks|considering|proposes?)\b/,
  /開盤|早盤|\bopens?\b/, /收盤|收漲|收高|收紅|收跌|收低|收黑|\bcloses?\b/
];

// "May be deported" describes exposure to a policy. A proposal, an actual
// removal, and a court blocking one are different developments. Require both
// the jurisdiction and the population; place names alone have no direction.
const ELIGIBILITY = /准許?遣返|允許遣返|可被遣返|恐遭遣返|\b(?:may|can|could) be deported\b/;
const AMBIGUOUS_NOTICE = /[不未拒]准|[不未]允許|不可被|禁止|阻止|暫緩|拒絕|研議|考慮|計畫|是否|擬|已遣返|否認|上訴|[與或、]|\b(?:not|were|already|whether|and|or|(?:ban|halt|block|stop|prevent|reject|consider|weigh|plan|propos|appeal|denie)[a-z]*)\b/;
const JURISDICTIONS = [
  /美國|美政府|\b(?:usa|united states)\b/, /英國|英政府|\b(?:uk|britain|united kingdom)\b/,
  /德國|\bgermany\b/, /法國|\bfrance\b/, /加拿大|\bcanada\b/, /澳洲|澳大利亞|\baustralia\b/,
  /日本|\bjapan\b/, /土耳其|\b(?:turkey|türkiye)\b/, /巴基斯坦|\bpakistan\b/
];
const DISPLACED = [
  /索馬利亞籍?難民|\bsomali refugees?\b/, /敘利亞籍?難民|\bsyrian refugees?\b/,
  /阿富汗籍?難民|\bafghan refugees?\b/, /南蘇丹籍?難民|\bsouth sudanese refugees?\b/,
  /(?<!南)蘇丹籍?難民|(?<!south )\bsudanese refugees?\b/, /烏克蘭籍?難民|\bukrainian refugees?\b/,
  /緬甸籍?難民|\b(?:burmese|myanmar) refugees?\b/, /羅興亞難民|\brohingya refugees?\b/
];

function refugeeNotice(text) {
  // null = unrelated title. An empty key allows an exact headline only.
  if (!/遣返|\bdeport(?:ed|s|ing|ations?)?\b/.test(text) || !/難民|\brefugees?\b/.test(text)) return null;
  if (!ELIGIBILITY.test(text) || AMBIGUOUS_NOTICE.test(text)) return "";
  const hosts = matches(text, JURISDICTIONS), groups = matches(text, DISPLACED);
  return hosts.size === 1 && groups.size === 1 ? [...hosts][0] + "/" + [...groups][0] : "";
}

function matches(text, rules) {
  const hits = new Set();
  for (let i = 0; i < rules.length; i++) if (rules[i].test(text)) hits.add(i);
  return hits;
}

function terms(text) {
  const words = new Set();
  for (const token of text.match(/[\p{Script=Latin}\p{M}\d]{2,}|\p{Script=Han}+/gu) || []) {
    if (!/^\p{Script=Han}/u.test(token)) {
      if (!STOP.has(token)) words.add(token);
    } else {
      // A sliding pair preserves common Chinese phrases after an inserted character.
      for (let i = 1; i < token.length; i++) words.add(token.slice(i - 1, i + 1));
    }
  }
  return words;
}

function reportText(title) {
  return title.normalize("NFKC").replace(/\bU\.?S\.?(?![a-zA-Z])/g, "usa")
    .toLowerCase().replaceAll("臺", "台").replace(/(?<=\d),(?=\d{3}(?:\D|$))/g, "")
    .replace(/([一二三四1-4])碼/g, (_, n) => (Number(n) || " 一二三四".indexOf(n)) * 25 + "bps")
    .replace(/basis points?/g, "bps").replace(/([a-z])-(?=\d)/g, "$1");
}

// Only a seek key. Same-event and all conflict checks still run in groupReports.
export function reportActionKey(title) {
  const text=reportText(title);
  const action=ACTIONS.findIndex(re=>re.test(text));
  if (action<0) return null;
  const actors=matches(text,ACTORS);
  // Market recaps may mention the same announcement in unrelated stories.
  // Require a named product and matching quantities, including bare numbers.
  const products=text.match(PRODUCTS)?.map(s=>s.replace(/[- ]/g,"")).sort();
  if (!actors.size || !products?.length || MARKET.test(text)) return null;
  return [action,...actors,"product",...products,"numbers",...(text.match(/\d+(?:\.\d+)?/g)??[]).sort()];
}

function describe(row) {
  const text=reportText(row.title);
  const time = Date.parse(row.published_at || row.last_updated_at || row.occurred_at);
  const notice = refugeeNotice(text);
  return {
    row, time, notice, publisher: reportPublisher(row), exact: text.replace(/[\s\p{P}]+/gu, ""),
    words: terms(text), actors: matches(text, ACTORS), actions: matches(text, ACTIONS),
    details: matches(text, DETAILS), directions: matches(text, DIRECTION),
    stages: matches(notice ? text.replace(ELIGIBILITY, "") : text, STAGES),
    bilateral: matches(text, BILATERAL), rates: matches(text, RATES),
    // Product matching folds GPT-5 into GPT5. Quantities need the original
    // punctuation to distinguish a currency sign such as USD-2 from USD2.
    numbers: quantities(row.title),
    places: new Set(Array.from(row.title.matchAll(/\b(?:in|at|near|outside|across) ([A-Z][a-z]{2,})\b/g), m => m[1])),
    models: new Set(text.match(PRODUCTS)?.map(s => s.replace(/[- ]/g, ""))),
    market: MARKET.test(text)
  };
}

function overlap(left, right) {
  if (left.size > right.size) return overlap(right, left);
  let common = 0;
  for (const key of left) if (right.has(key)) common++;
  return common;
}

function incompatible(a, b) {
  return a.size && b.size && overlap(a, b) < Math.min(a.size, b.size);
}

// Canonical Story links also use title similarity. A stored "supports" flag
// must not bypass the conflict checks used for cross-event reading links.
function conflicts(a, b, {edition=false}={}) {
  const lag = Math.abs(a.time - b.time);
  if (!Number.isFinite(lag) || lag > 30 * HOUR || (!edition && (a.publisher === b.publisher ||
    (a.row.source_id && a.row.source_id === b.row.source_id))) ||
    (a.row.representative_url && a.row.representative_url === b.row.representative_url)) return true;
  if ((a.market || b.market) && (lag > 12 * HOUR ||
    Math.floor((a.time + 8 * HOUR) / (24 * HOUR)) !== Math.floor((b.time + 8 * HOUR) / (24 * HOUR)))) return true;
  if ((a.notice !== null || b.notice !== null) && a.exact !== b.exact &&
      (!a.notice || a.notice !== b.notice || lag > 12 * HOUR)) return true;
  return incompatible(a.numbers, b.numbers) || incompatible(a.models, b.models) || incompatible(a.places, b.places) ||
    incompatible(a.directions, b.directions) || a.stages.size !== b.stages.size || incompatible(a.stages, b.stages) ||
    incompatible(a.actors, b.actors) || incompatible(a.actions, b.actions) || incompatible(a.details, b.details) ||
    incompatible(a.rates, b.rates) || incompatible(a.bilateral, b.bilateral);
}

export function compatibleReport(row, included, options) {
  const extra = describe(row);
  return Boolean(extra.publisher) && included.every(other => !conflicts(extra, describe(other), options));
}

function sameEvent(a, b) {
  if (conflicts(a, b)) return false;
  if (a.exact === b.exact || a.notice) return true;
  const lag = Math.abs(a.time - b.time);
  const actors = overlap(a.actors, b.actors);
  const common = overlap(a.words, b.words);
  const shorter = Math.min(a.words.size, b.words.size);
  const longer = Math.max(a.words.size, b.words.size);
  if (common >= 4 && common >= shorter * 0.72 && common >= longer * 0.5 &&
      (actors || a.words.has(b.words.values().next().value) || b.words.has(a.words.values().next().value))) return true;

  // Different languages can share almost no words. Require an action plus
  // several concrete anchors, never just the same company and an action.
  if (!actors) return false;
  if (actors >= 2 && lag <= 18 * HOUR && overlap(a.bilateral, b.bilateral)) return true;
  const numeric = overlap(a.numbers, b.numbers) > 0;
  if (lag <= 12 * HOUR && overlap(a.rates, b.rates) && (numeric || actors >= 2)) return true;
  if (!overlap(a.actions, b.actions)) return false;
  const details = overlap(a.details, b.details);
  const model = overlap(a.models, b.models);
  return model > 0 || (actors >= 2 && details > 0) ||
    (lag <= 12 * HOUR && (details >= 3 || (details && numeric)));
}

function indexKeys(item) {
  const keys = ["=" + item.exact];
  if (item.notice) keys.push(":refugees:" + item.notice);
  // Index actor/action pairs so generic words like "launch" don't compare every publisher.
  for (const actor of item.actors) {
    for (const verb of item.actions) keys.push(":" + actor + "a" + verb);
    for (const verb of item.bilateral) keys.push(":" + actor + "b" + verb);
    for (const verb of item.rates) keys.push(":" + actor + "r" + verb);
  }
  for (const word of item.words) keys.push(word);
  return keys;
}

// Keep rank order, and compare to every member so that A~B and B~C cannot
// silently join A to C. Index leads only, dropping saturated postings to
// bound work for common phrases repeated across the candidate window.
export function groupReports(rows) {
  const groups = [];
  const index = new Map();
  for (const row of rows) {
    const item = describe(row);
    if (!item.publisher || !Number.isFinite(item.time) || item.exact.length < 4) {
      groups.push([item]);
      continue;
    }
    const keys = indexKeys(item);
    const candidates = new Map();
    for (const key of keys) {
      // Four shared terms, one exact title or one actor/action pair can qualify.
      const weight = key[0] === "=" || key[0] === ":" ? 4 : 1;
      for (const group of index.get(key) || []) candidates.set(group, (candidates.get(group) || 0) + weight);
    }
    let best;
    let score = 3;
    for (const [group, count] of candidates) {
      if (count > score && group.every(other => sameEvent(item, other))) {
        best = group;
        score = count;
      }
    }
    if (best) {
      best.push(item);
    } else {
      const group = [item];
      groups.push(group);
      for (const key of keys) {
        const list = index.get(key);
        if (list === null) continue;
        if (!list) index.set(key, [group]);
        else if (list.length < 48) list.push(group);
        else if (key[0] !== "=") index.set(key, null);
      }
    }
  }
  return groups.map(group => group.map(item => item.row));
}
