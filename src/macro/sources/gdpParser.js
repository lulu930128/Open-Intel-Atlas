import { bounded,text,only,officialUrl,release,observation,number,rows } from "./officialParsing.js";
import { easternTimestamp } from "../time.js";
import { shiftReference } from "../period.js";
export const GDP_INDEX="https://www.bea.gov/data/gdp/gross-domestic-product";
export function discoverGdp(html){
  const urls=[...new Set([...bounded(html).matchAll(/href="([^"]*\/news\/20\d{2}\/(?:gdp|gross-domestic-product)-[^"]+)"/gi)].map(m=>officialUrl(m[1],"www.bea.gov")))];
  return only(urls,"current GDP release");
}
function identity(title){const stage=title.match(/\((Advance|Second|Third) Estimate\)/i)?.[1]?.toLowerCase(),q=title.match(/([1-4])(?:st|nd|rd|th) Quarter(?: and Year)? (20\d{2})/i);if(!stage||!q)throw new TypeError("Unsupported GDP estimate identity");return {stage,key:`${q[2]}-Q${q[1]}`};}
export const GDP_ARCHIVE = "https://www.bea.gov/news/archive?title=GDP";

export function archivedGdpUrl(html, expected) {
  const urls = new Set();
  for (const a of bounded(html).matchAll(/<a\b[^>]*\bhref="([^"]*\/news\/20\d\d\/(?:gdp|gross-domestic-product)-[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const title = text(a[2]);
    if (!/\((Advance|Second|Third) Estimate\)/i.test(title)) continue;
    if (!/[1-4](?:st|nd|rd|th) Quarter(?: and Year)? 20\d{2}/i.test(title)) continue;
    const {stage,key} = identity(title);
    if (stage === expected.release_stage && key === expected.reference_period)
      urls.add(officialUrl(a[1],"www.bea.gov"));
  }
  return only([...urls],"archived GDP release");
}

function verifyUrl(html, url, stage, key, published) {
  const u = new URL(url);
  const quarter = Number(key.at(-1));
  const ordinal = ["","1st","2nd","3rd","4th"][quarter];
  const prefix = "/news/" + published.slice(0,4) + "/";
  const slug = u.pathname.slice(prefix.length);
  const long = new RegExp("-" + ordinal + "-quarter(?:-and-year)?-" + key.slice(0,4) + "(?:-|$)");
  const full = slug.startsWith("gdp-") || slug.startsWith("gross-domestic-product-");
  const regular = full && slug.includes(stage + "-estimate") &&
    long.test(slug);
  // Long combined BEA titles stop at the quarter ordinal in the canonical URL.
  // Require this specific truncated shape, publication year and matching canonical link.
  const compact = stage === "third" && Number(key.slice(0,4)) + Number(quarter === 4) === Number(published.slice(0,4)) &&
    slug === "gdp-third-estimate-industries-corporate-profits-state-gdp-and-state-personal-income-" + ordinal;
  const canonical = [...html.matchAll(/<link\b[^>]*\brel="canonical"[^>]*\bhref="([^"]+)"[^>]*>/gi)];
  if (!u.pathname.startsWith(prefix) || u.hash || u.search || !(regular || compact) ||
      ((compact || canonical.length) && (canonical.length !== 1 || canonical[0][1] !== u.href))) {
    throw new TypeError("GDP URL identity mismatch");
  }
}

export function parseGdp(html,url){
  officialUrl(url,"www.bea.gov");bounded(html);
  const heading=only([...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)].map(m=>text(m[1])).filter(v=>/GDP|Gross Domestic Product/i.test(v)),"GDP heading");
  const {stage,key}=identity(heading),all=text(html);
  const embargo=all.match(/EMBARGOED UNTIL RELEASE AT (\d{1,2}:\d{2}\s*[ap]\.m\.) E[DS]T, [A-Za-z]+, ([A-Za-z]+ \d{1,2}, 20\d{2})/i);if(!embargo)throw new TypeError("Missing GDP embargo");
  const published=easternTimestamp(embargo[2],embargo[1]);
  verifyUrl(html,url,stage,key,published);
  const observations=[],warnings=[];
  const table=only([...html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)].filter(m=>text(m[1]).includes("Real GDP")&&/Percent change .* from 20\d{2}:Q[1-4] to/i.test(text(m[1])) && text(m[1]).includes("Estimate")),"GDP comparison table")[1];
  const tableRows=rows(table),header=tableRows.find(r=>r.some(c=>c===`${stage[0].toUpperCase()+stage.slice(1)} Estimate`));
  const tablePeriod=text(table).match(/Percent change \(SAAR\) from (20\d{2}):Q([1-4]) to (20\d{2}):Q([1-4])/i);
  if(!header||!tablePeriod||`${tablePeriod[3]}-Q${tablePeriod[4]}`!==key||`${tablePeriod[1]}-Q${tablePeriod[2]}`!==shiftReference("quarter",key,-1))throw new TypeError("GDP units or reference quarter changed");
  const column=header.indexOf(`${stage[0].toUpperCase()+stage.slice(1)} Estimate`);
  const mapping={"Real GDP":"REAL_GDP_QOQ_ANNUALIZED","Current-dollar GDP":"NOMINAL_GDP_QOQ_ANNUALIZED","Real final sales to private domestic purchasers":"REAL_FINAL_SALES_PRIVATE_QOQ_ANNUALIZED","PCE price index":"GDP_RELEASE_PCE_QOQ_ANNUALIZED","PCE price index excluding food and energy":"GDP_RELEASE_CORE_PCE_QOQ_ANNUALIZED"};
  for(const [label,id] of Object.entries(mapping)){
    const matched=tableRows.filter(r=>r[0]?.replace(", excluding"," excluding")===label);if(matched.length>1)throw new TypeError("Ambiguous GDP row");
    if(matched[0]&&matched[0].length!==header.length)throw new TypeError("GDP column count changed");
    const value=number(matched[0]?.[column]);if(value===null){warnings.push(`missing_value:US_${id}`);continue;}
    observations.push(observation(id,key,value,url,`${stage} estimate SAAR`,1,{revision_reason:stage==="advance"?"unknown":"routine_revision"}));
  }
  if(!observations.some(o=>o.indicator_id==="US_REAL_GDP_QOQ_ANNUALIZED"))throw new TypeError("Missing real GDP");
  const r=release("gdp","quarter",key,published,url,{release_stage:stage});
  const calendars=[{...r,scheduled_at:published,calendar_source_url:url,raw_fetch_index:1}];
  const next=all.match(/Next release: ([A-Za-z]+ \d{1,2}, 20\d{2}), at (\d{1,2}:\d{2}\s*[ap]\.m\.) E[DS]T (.{0,250}?Quarter(?: and Year)? 20\d{2})/i);
  if(next){const n=identity(next[3]);calendars.push({...release("gdp","quarter",n.key,easternTimestamp(next[1],next[2]),url,{release_stage:n.stage}),scheduled_at:easternTimestamp(next[1],next[2]),calendar_source_url:url,raw_fetch_index:1});}
  else warnings.push("next_gdp_calendar_unavailable");
  return {release:r,observations,warnings,calendars};
}
