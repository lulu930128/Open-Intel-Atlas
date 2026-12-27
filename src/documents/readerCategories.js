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
  ["ai", /人工智(?:慧|能)|語言模型|生成式模型|程式代理|智能體|인공지능|\b(?:ai|artificial intelligence|llms?|openai|anthropic|chatgpt|codex|claude|gemini|antigravity|gpt[- ]?\d+|deepseek|qwen\d*|coding agents?|agent memory)\b/i],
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

export function readerCategories(doc, topics) {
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
  if (doc.sourceId === "arxiv-ai") found.add("ai");
  if (doc.documentType === "research") found.add("science");
  if (doc.documentType === "hazard_observation") found.add("hazards");
  if (doc.documentType === "security_advisory") found.add("technology");
  if (["financial_release","market_observation"].includes(doc.documentType)) found.add("finance");
  if (found.has("semiconductor") || (found.has("ai") && doc.documentType !== "research")) found.add("technology");
  return [...categoryCodes].filter(code => found.has(code));
}
