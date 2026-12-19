// Compare values within the same currency and unit. Do not round large amounts
// or convert currencies. A sign, a percentage point and a basis point all matter.
const SCALES = new Map([
  ["百", 2], ["千", 3], ["萬", 4], ["十萬", 5], ["百萬", 6], ["千萬", 7], ["億", 8],
  ["十億", 9], ["百億", 10], ["千億", 11], ["兆", 12], ["萬億", 12], ["thousand", 3],
  ["million", 6], ["mn", 6], ["m", 6], ["billion", 9], ["bn", 9], ["b", 9], ["trillion", 12]
]);
const CURRENCY = new Map([
  ["$", "usd"], ["us$", "usd"], ["美元", "usd"], ["美金", "usd"], ["dollar", "usd"], ["dollars", "usd"],
  ["€", "eur"], ["歐元", "eur"], ["euro", "eur"], ["euros", "eur"], ["£", "gbp"], ["英鎊", "gbp"],
  ["日圓", "jpy"], ["日元", "jpy"], ["yen", "jpy"], ["新台幣", "twd"], ["台幣", "twd"], ["nt$", "twd"],
  ["人民幣", "cny"], ["rmb", "cny"], ["yuan", "cny"], ["港元", "hkd"], ["港幣", "hkd"], ["hk$", "hkd"],
  ["澳元", "aud"], ["澳幣", "aud"], ["a$", "aud"], ["au$", "aud"], ["australian dollar", "aud"], ["australian dollars", "aud"],
  ["加元", "cad"], ["加幣", "cad"], ["c$", "cad"], ["ca$", "cad"], ["canadian dollar", "cad"], ["canadian dollars", "cad"],
  ["紐元", "nzd"], ["紐幣", "nzd"], ["nz$", "nzd"], ["新加坡元", "sgd"], ["星幣", "sgd"], ["s$", "sgd"],
  ["韓元", "krw"], ["韓圜", "krw"], ["韓幣", "krw"], ["₩", "krw"], ["won", "krw"]
]);
const UNIT = new Map([
  ["個百分點", "pp"], ["百分點", "pp"], ["percentage point", "pp"], ["percentage points", "pp"],
  ["個基點", "bps"], ["基點", "bps"], ["basis point", "bps"], ["basis points", "bps"], ["percent", "%"],
  ["奈米", "nm"], ["公里", "km"], ["公斤", "kg"], ["公尺", "metres"]
]);
// Consume the entire currency prefix. An unfamiliar regional dollar marker
// must stay distinct from a bare $, and 百 in 百分點 is never a scale.
const CODE = /usd|eur|twd|gbp|jpy|rmb|cny|hkd|aud|cad|nzd|sgd|krw/;
const PRODUCT_HYPHEN = new RegExp(String.raw`(?<=[a-z])(?<!${CODE.source})-(?=\d)`, "g");
const MONEY = /美元|美金|新台幣|台幣|日圓|日元|人民幣|歐元|英鎊|港元|港幣|澳元|澳幣|加元|加幣|紐元|紐幣|新加坡元|星幣|韓元|韓圜|韓幣/;
const SCALE = /十萬|百萬|千萬|十億|百億|千億|萬億|兆|億|萬|千|百(?!分點)/;
const AMOUNT = new RegExp([
  String.raw`([+-]?)\s*([a-z]{1,3}\$|${CODE.source}|${MONEY.source}|[$€£¥₩])?\s*([+-]?)\s*(\d+(?:\.\d+)?)\s*`,
  String.raw`(${SCALE.source}|(?:thousand|million|billion|trillion|bn|mn|m|b)\b)?\s*`,
  String.raw`(${MONEY.source}|元|(?:(?:(?:australian|canadian) )?dollars?|euros?|yen|yuan|won|${CODE.source})\b)?\s*`,
  String.raw`(%|個?百分點|個?基點|年|月|日|奈米|公里|公斤|公尺|(?:basis points?|percentage points?|percent|bps|nm|km|kg|gb|tb|mw|gw)\b)?`
].join(""), "g");

// The numeric parser accepts 10 億美元. Spelled-out amounts such as 五澳元
// cannot be checked by it and should never silently bypass the summary filter.
const DIGIT_SCALE = new RegExp(String.raw`\d\s*(?:${SCALE.source})`, "g");
const UNSUPPORTED_NUMERALS = new RegExp(String.raw`百分之|[零〇一二三四五六七八九十百千萬億兆兩點]+\s*(?:[十百千萬億兆]|個?基點|個?百分點|${MONEY.source}|元(?!\p{Script=Han})|%)`, "u");
export function hasUnsupportedNumerals(text) {
  return UNSUPPORTED_NUMERALS.test(text.normalize("NFKC").replaceAll("臺", "台").replace(DIGIT_SCALE, ""));
}

function decimalKey(value, power) {
  const [whole, fraction = ""] = value.split(".");
  const digits = (whole + fraction).replace(/^0+/, "");
  if (!digits) return "0";
  const main = digits.replace(/0+$/, "");
  return main + "e" + (power - fraction.length + digits.length - main.length);
}

export function quantityKeys(text) {
  const normalized = text.normalize("NFKC").toLowerCase().replaceAll("臺", "台").replaceAll("−", "-").replace(/\s+/g, " ")
    .replace(/(?<=\d),(?=\d{3}(?:\D|$))/g, "").replace(PRODUCT_HYPHEN, "")
    .replace(/([一二三四1-4])碼/g, (_, n) => (Number(n) || " 一二三四".indexOf(n)) * 25 + "bps");
  const result = new Set();
  for (const [, sign, prefix = "", sign2, value, scale, suffix = "", unit = ""] of normalized.matchAll(AMOUNT)) {
    // A currency can be written before or after the amount.
    const before = CURRENCY.get(prefix) || prefix, after = CURRENCY.get(suffix) || suffix;
    const currency = before && (before === after || after === "元") ? before : before + after;
    const size = decimalKey(value, SCALES.get(scale) || 0);
    const label = unit === "年" && /^(19|20)\d\d$/.test(value) ? "" : UNIT.get(unit) || unit;
    result.add([sign + sign2, currency, size, label].join(":"));
  }
  return result;
}
