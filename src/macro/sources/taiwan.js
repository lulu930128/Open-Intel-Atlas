import { cleanText } from "../../core/utils.js";
import { createSourceResult } from "../../atlasContracts.js";
import { createIntelDocument } from "../../documents/normalize.js";
import { buildReleaseId, dateOnly } from "../period.js";
import { taiwanGroups } from "../taiwanIndicators.js";
import { officialUrl } from "./officialParsing.js";

const indexes = {
  tw_prices: "https://www.stat.gov.tw/News.aspx?n=2668&sms=11023",
  tw_gdp: "https://www.stat.gov.tw/News.aspx?n=2677&sms=10980",
  tw_cbc: "https://www.cbc.gov.tw/tw/lp-357-1.html"
};
const titles = {
  tw_prices: /^\d{2,3}年\d{1,2}月消費者物價指數/,
  tw_gdp: /^\d{2,3}年第[1-4]季經濟成長率/,
  tw_cbc: /^中央銀行(?:常務理事會|理監事聯席會議)決議新聞稿$/
};

export function taiwanReleaseLinks(index, group) {
  const links = new Map();
  for (const anchor of index.matchAll(/<a\b[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const title = cleanText(anchor[2], 0);
    if (!titles[group].test(title)) continue;
    const url = new URL(anchor[1].replaceAll("&amp;", "&"), indexes[group]);
    links.set(officialUrl(url.href, taiwanGroups[group].host), title);
  }
  if (!links.size) throw new Error("No matching official Taiwan release links");
  return [...links.entries()];
}

// DC.Date changes when an old bulletin is edited. The visible posting date
// identifies the initial publication, even if the page metadata has moved.
export function statisticsDates(html) {
  const metadata = html.match(/name="DC\.Date"\s+content="([\d-]+)"/i)?.[1];
  const posted = html.match(/張貼日期\s*[：:]\s*(\d{2,3})-(\d{1,2})-(\d{1,2})\s*</);
  if (!posted && html.includes("張貼日期")) throw new TypeError("Invalid DGBAS posting date");
  const date = posted
    ? [Number(posted[1]) + 1911, posted[2].padStart(2, "0"), posted[3].padStart(2, "0")].join("-")
    : metadata;
  return { date: dateOnly(date), metadata, hasPostingDate: Boolean(posted) };
}

const rateTriple = /(?:年息)?\s*(\d+(?:\.\d+)?)%[、,]\s*(\d+(?:\.\d+)?)%及\s*(\d+(?:\.\d+)?)%/.source;
const directRates = new RegExp(/^,\s*分別(維持|調整為|調升為|調降為)/.source + rateTriple);
const adjustedRates = new RegExp(/^各(調升|調降)(\d+(?:\.\d+)?)個百分點,\s*分別由/.source + rateTriple + "調整為" + rateTriple);

function cbcRates(body, date) {
  const parts = body.split("重貼現率、擔保放款融通利率及短期融通利率");
  if (parts.length !== 2) throw new Error("Missing or ambiguous CBC three-rate decision");
  const direct = parts[1].match(directRates);
  const adjustment = parts[1].match(adjustedRates);
  const match = direct || adjustment;
  if (!match) throw new Error("Unrecognized CBC three-rate decision wording");
  const type = ({維持:"hold",調升為:"hike",調降為:"cut",調升:"hike",調降:"cut",調整為:"change"})[match[1]];
  let bps = type === "hold" ? 0 : null;
  if (adjustment) {
    // The first triple is the old policy. Check all three movements in exact
    // decimal units before accepting the second triple as the new observations.
    const sign = type === "hike" ? 1 : -1;
    const values = adjustment.slice(2);
    const scale = Math.max(...values.map(v => v.split(".")[1]?.length || 0));
    const [step, ...levels] = values.map(v => Number(v + "e" + scale));
    if (!Number.isSafeInteger(step) || step <= 0 || !levels.every(Number.isSafeInteger) ||
        levels.slice(0,3).some((rate,i) => levels[i+3] - rate !== sign * step)) {
      throw new Error("CBC rates disagree with announced adjustment");
    }
    bps = sign * Number(values[0] + "e2");
  }
  const start = parts[1].slice(match[0].length).match(/^,\s*自本年(\d{1,2})月(\d{1,2})日起實施/);
  const effectiveDate = start && dateOnly([date.slice(0,4),start[1].padStart(2,"0"),start[2].padStart(2,"0")].join("-"));
  if (effectiveDate && effectiveDate < date) throw new Error("CBC effective date precedes announcement");
  return {rates:match.slice(-3).map(Number),type,bps,effectiveDate};
}

export function readTaiwanRelease(group, html, url, title, rawIndex) {
  const meta = taiwanGroups[group];
  officialUrl(url, meta.host);
  const cbc = group === "tw_cbc";
  const date = cbc
    ? dateOnly(html.match(/class="publish_time"[^>]*>[\s\S]*?<time>([\d-]+)<\/time>/i)?.[1])
    : statisticsDates(html).date;
  const pageTitle = cbc ? cleanText(html.match(/<h[1-3]\b[^>]*>([^<]*決議新聞稿)<\/h[1-3]>/)?.[1] || "",0)
    : cleanText(html.match(/property="og:title"\s+content="([^"]+)"/i)?.[1] || "",0);
  if (pageTitle !== title) throw new Error("Taiwan release title differs from the official listing");
  const body = cleanText(html,0).normalize("NFKC");
  const heading = title.normalize("NFKC");
  const observations = [];
  let key, stage = "not_applicable", decision;
  function value(id, actual, column) {
    if (!Number.isFinite(actual)) throw new Error("Missing Taiwan official observation: " + id);
    observations.push({indicator_id:id,actual,source_column:column,source_url:url,raw_fetch_index:rawIndex,
      preliminary:stage==="advance",index_base:null});
  }
  if (group==="tw_prices") {
    const month = heading.match(/^(\d+)年(\d+)月/);
    key = String(Number(month[1])+1911) + "-" + month[2].padStart(2,"0");
    for (const [code, label] of [["CPI","消費者物價指數"],["PPI","生產者物價指數"]]) {
      const match = heading.match(new RegExp(label + "\\(" + code + "\\)年增率(漲|跌|上漲|下跌)([\\d.]+)%"));
      if (!match) throw new Error("Unrecognized " + code + " year-on-year statement");
      value("TW_"+code+"_YOY", Number(match[2])*(match[1].includes("跌")?-1:1), label+"年增率");
    }
  } else if (group==="tw_gdp") {
    const match = heading.match(/^(\d+)年第([1-4])季經濟成長率(概估統計)?\s*saar為([+-]?[\d.]+)%[，,]\s*yoy為([+-]?[\d.]+)%/i);
    if (!match) throw new Error("Unrecognized DGBAS quarterly growth release");
    key = String(Number(match[1])+1911)+"-Q"+match[2];
    stage = match[3] ? "advance" : "not_applicable";
    value("TW_GDP_YOY",Number(match[5]),"yoy");
    value("TW_GDP_SAAR",Number(match[4]),"saar");
  } else {
    key = date;
    const {rates,type,bps,effectiveDate} = cbcRates(body,date);
    for (const [i,id] of ["DISCOUNT_RATE","SECURED_RATE","SHORT_RATE"].entries())
      value("TW_CBC_"+id,rates[i],["重貼現率","擔保放款融通利率","短期融通利率"][i]);
    decision = {decision_type:type,discount_rate:rates[0],secured_rate:rates[1],short_rate:rates[2],
      announced_change_bps:bps,source_url:url,raw_fetch_index:rawIndex,
      ...(effectiveDate ? {effective_date:effectiveDate,effective_time_status:"date_only"} : {})};
  }
  const p = cbc ? {period_start:date, period_end:new Date(Date.parse(date)+86400000).toISOString().slice(0,10)} : {};
  const id = buildReleaseId("TW",group,meta.period_kind,key,stage);
  const release = {...p,id,reference_period:key,release_group:group,period_kind:meta.period_kind,release_stage:stage,
    ...(decision?.effective_date ? {effective_date:decision.effective_date} : {}),
    source_published_at:new Date(date+"T00:00:00+08:00").toISOString(),timestamp_semantics:"official_date_lower_bound_asia_taipei",release_url:url};
  return {kind:"release",release,observations:observations.map(o=>({...o,...p,reference_period:key})),...(decision?{decision}:{})};
}

function listedPeriodMatches(group, title, releases) {
  const heading = title.normalize("NFKC");
  const match = group === "tw_prices" ? heading.match(/^(\d+)年(\d+)月/) : heading.match(/^(\d+)年第([1-4])季/);
  if (!match) return true; // If the official heading changes, fetch the original for verification.
  const year = Number(match[1]) + 1911;
  const period = group === "tw_prices" ? year + "-" + match[2].padStart(2, "0") : year + "-Q" + match[2];
  const stage = group === "tw_gdp" && heading.includes("概估統計") ? "advance" : "not_applicable";
  return releases.some(release => release.reference_period === period && release.release_stage === stage);
}

async function collect({source,http,now,watchReleases=[]}) {
  const group=source.macroGroup, startedAt=now(), options={retries:0,accept:"text/html",conditional:"successful_only"};
  const index=await http.getText(indexes[group],{...options,conditional:false});
  const fetches=[index], batches=[], documents=[], warnings=[];
  // Process the entire current official bulletin index, oldest first for vintage lineage.
  const listed=taiwanReleaseLinks(index.data,group).reverse();
  // During an official watch, avoid waiting for old detail requests before saving the due release.
  // Outside that window the same collector revisits the whole index, including historical corrections.
  const links=source.watchListedPeriods && watchReleases.length
    ? listed.filter(([,title]) => listedPeriodMatches(group,title,watchReleases)) : listed;
  let unchanged=listed.length-links.length;
  for (const [url,title] of links) {
    try {
      const f=await http.getText(url,options), rawIndex=fetches.push(f)-1;
      if(f.status===304) { unchanged++; continue; }
      const b=readTaiwanRelease(group,f.data,url,title,rawIndex);
      const doc=createIntelDocument(source,{externalId:b.release.id,canonicalUrl:url,title,
        fetchedAt:now(),observedAt:now(),publisher:source.attribution,language:"zh-TW",
        domains:[{domain:"finance",confidence:1}],tags:["macro",group],rawMetadata:{event_eligible:false,
          macro_release_id:b.release.id,raw_fetch_index:rawIndex,timestamp_semantics:b.release.timestamp_semantics}},now());
      doc.dedupe_key="macro_release:"+b.release.id;
      batches.push(b);documents.push(doc);
    } catch(error) { warnings.push(url+" "+error.message); }
  }
  if(links.length && warnings.length===links.length) throw new Error(warnings.join(" | "));
  return createSourceResult({source,startedAt,finishedAt:now(),fetches,documents,macroBatch:{kind:"release_set",batches},
    counts:{upstream_item_count:listed.length,processed_item_count:batches.length,intentionally_skipped_count:unchanged,failed_count:warnings.length},warnings,
    completeness:{status:warnings.length?"partial":"complete"}});
}

export const taiwanMacroSources=Object.entries(taiwanGroups).map(([group,m])=>({
  id:m.source_id,name:m.name,macroGroup:group,run:collect,providerType:"official_html",sourceClass:"official_release",
  authorityClass:"official",documentType:"market_observation",domains:["finance"],languages:["zh-TW"],countries:["TW"],
  homepage:"https://"+m.host,docsUrl:indexes[group],attribution:group==="tw_cbc"?"中央銀行":"行政院主計總處",
  watchListedPeriods:group==="tw_gdp" || group==="tw_prices",
  defaultEnabled:true,cadenceMs:21600000,timeoutMs:15000,catchupMode:"provider_history",
  policyNote:"Official statistical and policy bulletins. Preserve Taiwan publication date precision and source links.",
  coverage:{capabilities:["macro.observations"],markets:["TW"],guarantee:"best_effort",recoverability:"provider_history"}
}));
