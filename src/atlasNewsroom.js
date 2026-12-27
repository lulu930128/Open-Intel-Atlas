import { briefCandidatePolicy, passesQualityGate } from "./atlasBriefSelector.js";
import { isPublicHostname } from "./documents/media.js";
import { compatibleReport, groupReports, reportPublisher } from "./newsroom/storyGroups.js";
import { summarizeReports } from "./newsroom/localSummaries.js";

// Reading preferences affect this projection only. Canonical domains and OMI evidence stay unchanged.
const TECH = /晶片|晶圓|半導體|先進製程|台積電|輝達|聯發科|記憶體|光通訊|機器人|伺服器|資料中心|雲端|資安|人工智慧|生成式|電動車|量子|衛星|(?:^|[^a-z])(?:ai|gpu|tsmc|hbm|nvidia|openai|anthropic|apple|microsoft|google|chips?|robotics?|cyber\w*|semiconductors?|datacent(?:er|re)s?)(?![a-z])/i;
const MARKETS = /台股|美股|歐股|日股|外資|股市|股價|股指|大盤|加權指數|道瓊|那斯達克|標普|期貨|債券|殖利率|美債|匯率|日圓|新台幣|升息|降息|利率|聯準會|央行|通膨|物價指數|失業率|非農|財報|營收|獲利|油價|金價|原油|融資|併購|掛牌|財測|資本支出|經濟成長|\b(?:stocks?|markets?|nasdaq|wall street|dow jones|s&p|shares|earnings|bonds?|yields?|inflation|central bank|fed|interest rates?|gdp|cpi|ppi|oil prices?|tariffs?|ipo|imf)\b/i;
const WORLD = /地緣|關稅|軍演|衝突|戰爭|制裁|外交|難民|協議|峰會|國防|軍售|台海|海峽|禁運|貿易|供應鏈中斷|出口管制|列管實體|黑名單|能源危機|航運|中東|俄烏|聯合國|\b(?:war|missiles?|troops?|attacks?|strikes?|peace|ceasefire|sanctions?|geopolitic\w*|defen[cs]e|diploma\w*|summit|elections?|tariffs?|export controls?|trade|conflict|refugees?|nato|blockade|strait|ukraine|gaza|iran|taiwan)\b/i;
const POLICY = /通過|生效|實施|上路|公布|立法|審議|預算|法案|條例|補貼|減稅|修法|管制|政策|協定|決議/;
const PARTISAN = /藍綠|藍白|綠白|朝野|綠營|藍營|黨團|黨內|國民黨|民進黨|民眾黨|黨主席|立委|議員|政黨|初選|罷免|口水戰|隔空互嗆|互批|怒嗆|開酸|爆料|內鬥|黨爭|抹黑|造勢|擋案|跑票|派系|\b(?:kmt|dpp|tpp)\b/i;
const BULLETIN = /開獎|大樂透|今彩|威力彩|彩券|統一發票中獎|樂透彩|^(?:CVE-|GHSA-|CISA Adds|Winter Storm Warning|Flood Warning)|\b(?:football|premiere|sports?|celebrity|costume)\b/i;

// Reduce repetition from the same publisher without combining distinct evidence records.
const RECURRING_TOPICS = [
  /出口管制|實體清單|列管實體|出口.*黑名單|\bexport controls?\b/i,
  /聯準會|美國利率決議|\b(?:FOMC|federal reserve)\b/i,
  /台股.*(?:開盤|收盤|收紅|收黑|盤中)/,
  /美股.*(?:收盤|收紅|收黑|走揚|走低)|wall street/i,
  /輝達|\bnvidia\b/i,
  /台積電|\btsmc\b/i,
  /(?:汽柴油|油價).*(?:調整|調漲|調降)/
];

function classify(row) {
  const { title, source_id: source, primary_domain: domain } = row;
  if (!title?.trim() || BULLETIN.test(title)) return null;
  if (/^.+,\s*(?:opening|welcoming|introductory) remarks$/i.test(title)) return null;
  const tech = TECH.test(title), markets = MARKETS.test(title);
  // A chip supply contract alone does not turn a company story into diplomacy.
  const world = WORLD.test(tech ? title.replace(/協議/g, "") : title);
  const partisan = PARTISAN.test(title);
  const domestic = row.country_code === "TW" || /台灣|臺灣|藍綠|藍白|綠營|藍營|民進黨|國民黨|民眾黨|立委|朝野/.test(title);
  if (domestic && /口水|互嗆|互批|開酸|怒嗆|抹黑|酸爆|內鬥|搶功|黨爭|隔空交火|互槓|互轟|造勢/.test(title)) return null;
  if (partisan && (domestic || !row.country_code) && !((tech || markets || world) && POLICY.test(title))) return null;
  if (domain === "hazards") return world && ["high", "critical"].includes(row.event_severity) ? "world" : null;
  if (source === "federal-register" && !/export controls?|sanctions?|tariffs?|semiconductors?/i.test(title)) return null;
  if (source === "cisa-advisories-rss" && !/exploited|ransomware|critical infrastructure/i.test(title)) return null;
  if (domain === "technology" && /cyber[- ]?attacks?|網路攻擊|open source defen[cs]e|開源防禦/i.test(title)) return "technology";
  if (world && !markets) return "world";
  if (markets || source === "fed-board-press") return "finance";
  if (tech || domain === "technology") return "technology";
  if (domain === "politics" && ["bbc-world-rss", "cna-world", "uk-fcdo", "voa-world"].includes(source)) return "world";
  return null;
}

function rank(row, desk, now) {
  const ageHours = (now - Date.parse(row.published_at || row.last_updated_at)) / 3600000;
  if (ageHours > 168) return -Infinity;
  const focused = (desk === "technology" ? TECH : desk === "finance" ? MARKETS : WORLD).test(row.title);
  const evidence = row.verification_status === "official_confirmed" ? 2 : row.independent_source_count > 1 ? 1.5 : 0;
  const localLanguage = /[\u3400-\u9fff]/.test(row.title);
  const priority = /台股|美股|股市|財報|財測|聯準會|降息|升息|利率|晶片|半導體|台積電|輝達|出口管制|軍演|央行|\b(?:interest rate|s&p|nasdaq|fed|earnings|nvidia|tsmc|chips?|ukraine|strait|ceasefire)\b/i.test(row.title);
  return -ageHours / 4 + evidence + (focused ? 5 : 0) + (localLanguage ? 2 : 0)
    + (row.verbatim_lead || (row.local_summary_allowed && !row.unmodified) ? 2 : 0)
    + (desk === "world" ? 0 : 2) + (row.event_severity === "critical" ? 3 : 0) + (priority ? 4 : 0);
}

export function canDisplay(row) {
  const field = (text, limit) => typeof text === "string" && text.trim() && text.length <= limit && !/[\x00-\x1f]/.test(text);
  if (!field(row.title, 2048) || !field(row.representative_url, 4096) || !field(row.representative_source, 512)) return false;
  if (row.credit_author != null && !field(row.credit_author, 256)) return false;
  if (row.license_url && !/^https:\/\/(?:creativecommons\.org\/licenses\/by\/[234]\.0\/|www\.nationalarchives\.gov\.uk\/doc\/open-government-licence\/version\/3\/)$/.test(row.license_url)) return false;
  if ((row.unmodified || row.attribution_required || row.source_attribution?.trim()) && !field(row.source_attribution, 512)) return false;
  const url = URL.parse(row.representative_url);
  return url && ["http:", "https:"].includes(url.protocol) && !url.username && !url.password &&
    isPublicHostname(url.hostname) && url.hostname !== "local" && url.href.length <= 4096;
}

export function byline(row) {
  const { title, source_id, representative_source, source_attribution, representative_url, published_at,
    license_url, credit_author } = row;
  return { title, source_id, representative_source, representative_url, published_at,
    source_attribution: source_attribution?.trim() ? source_attribution : null,
    ...(license_url ? { license_url } : {}), ...(credit_author ? { credit_author } : {}),
    rights: { requires_unmodified_display: Boolean(row.unmodified),
      ...(row.verbatim_lead === 1 ? { verbatim_lead: true } : {}),
      ...(row.local_summary_allowed === 1 && !row.unmodified ? { local_summary_allowed: true } : {}) } };
}

function headline({ row, desk, reports }, evidence, summaries) {
  const { id, title, primary_domain, last_updated_at, occurred_at, verification_status, independent_source_count, evidence_count } = row;
  const summary = !row.unmodified && row.summary && row.summary !== title && row.summary.length <= 420
    ? row.summary : undefined;
  const included = [row];
  const sameEvent = reports.flatMap(r => evidence.get(r.id) || []);
  for (const extra of [...reports.slice(1), ...sameEvent]) {
    if (included.length === 5) break;
    if (!canDisplay(extra) || !compatibleReport(extra, included)) continue;
    included.push(extra);
  }
  // Grouping affects only this reading view. The verification badge and evidence counts
  // always refer to the lead event and never to the number of linked publishers.
  const related_reports = included.slice(1).map(r => ({ event_id: r.id, ...byline(r) }));
  const summary_zh = summarizeReports(included, summaries);
  return { id, desk, ...byline(row), summary, primary_domain, last_updated_at, occurred_at, verification_status,
    independent_source_count, evidence_count, related_reports, ...(summary_zh ? { summary_zh } : {}) };
}

// A useful second account can be much less recent than the current five
// headlines. Preserve the concise edition while offering a bounded reading
// list from the very same candidates, grouping and rights decisions.
function additionalReports(ranked, seen) {
  const extra = [], counts = new Map(), publishers = new Map();
  const eligible = ranked.filter(c => c.grouped || c.row.verbatim_lead ||
    (c.row.local_summary_allowed && !c.row.unmodified));
  eligible.sort((a, b) => Number(b.grouped) - Number(a.grouped) || b.score - a.score);
  for (const perPublisher of [1, 2]) {
    for (const candidate of eligible) {
      const { desk, row, keys, grouped } = candidate;
      const key = desk + ":" + reportPublisher(row);
      if ((counts.get(desk) || 0) >= 4 || keys.some(k => seen.has(k))) continue;
      if (!grouped && (publishers.get(key) || 0) >= perPublisher) continue;
      extra.push(candidate);
      counts.set(desk, (counts.get(desk) || 0) + 1);
      publishers.set(key, (publishers.get(key) || 0) + 1);
      keys.forEach(k => seen.add(k));
    }
  }
  return extra;
}

function selectEdition(rows, now, { store, summaries } = {}, extend = false) {
  const nowMs = Date.parse(now);
  const candidates = [];
  for (const row of rows) {
    if (!passesQualityGate(row, nowMs) || !canDisplay(row)) continue;
    const desk = classify(row);
    if (!desk) continue;
    const score = rank(row, desk, nowMs);
    if (Number.isFinite(score)) {
      const topic = RECURRING_TOPICS.findIndex(pattern => pattern.test(row.title));
      candidates.push({ row, desk, score, topic });
    }
  }
  candidates.sort((a, b) => b.score - a.score || b.row.last_updated_at.localeCompare(a.row.last_updated_at)
    || a.row.id.localeCompare(b.row.id));
  const byRow = new Map(candidates.map(item => [item.row, item]));
  const ranked = groupReports(candidates.map(c => c.row)).map(reports => {
    const lead = byRow.get(reports[0]);
    const grouped = reports.length > 1;
    const keys = reports.flatMap(r => [r.id, r.representative_url, r.title.normalize("NFKC").toLowerCase().replace(/[\s\p{P}]/gu, "")]);
    return { ...lead, reports, grouped, keys, score: lead.score + (grouped ? 1.5 : 0) };
  }).sort((a, b) => b.score - a.score);

  // One lead per available desk in the first round. Further rounds prefer a second publisher.
  const seen = new Set(), sources = new Map(), result = [];
  for (let round = 0; round < 5; round++) {
    // A burst from one wire service shouldn't fill the edition. For two of
    // the secondary slots prefer a recent, previously unseen publisher, then
    // return to regular rank. Keep the newest lead for each desk intact.
    if (round === 1 || round === 3) {
      const used = new Set(result.map(({ row, desk }) => desk + ":" + reportPublisher(row)));
      const diverse = ({ row, desk }) => {
        const recent = nowMs - Date.parse(row.published_at || row.last_updated_at) <= 36 * 3600000;
        return recent && !used.has(desk + ":" + reportPublisher(row)) ? 1 : 0;
      };
      ranked.sort((a, b) => diverse(b) - diverse(a));
    }
    // Reserve the last slot per desk for a comparison within the same freshness
    // window when the first four stories have all been single-publisher items.
    if (round === 4) {
      const compared = new Set(result.filter(r => r.grouped).map(r => r.desk));
      const priority = r => Number(r.grouped && !compared.has(r.desk));
      ranked.sort((a, b) => priority(b) - priority(a));
    }
    const picked = new Set();
    const best = new Map();
    for (const diversify of [true, false]) {
      for (const candidate of ranked) {
        const { row, desk, score, topic, keys } = candidate;
        if (picked.has(desk)) continue;
        if (keys.some(key => seen.has(key))) continue;
        if (!best.has(desk)) best.set(desk, score);
        if (diversify && !(round === 4 && candidate.grouped) &&
            (sources.get(desk) === reportPublisher(row) || best.get(desk) - score > 3)) continue;
        result.push(candidate);
        if (topic !== -1) {
          for (const other of ranked) {
            if (other.desk === desk && other.row.source_id === row.source_id && other.topic === topic) {
              other.score -= 6;
            }
          }
        }
        keys.forEach(key => seen.add(key));
        sources.set(desk, reportPublisher(row));
        picked.add(desk);
      }
    }
    if (!picked.size) break;
    ranked.sort((a, b) => b.score - a.score);
  }
  const more = extend ? additionalReports(ranked, seen) : [];
  const evidence = new Map();
  const events = [...result, ...more].flatMap(r => r.reports.slice(0, 5)).filter(r => r.evidence_count > 1);
  if (events.length && store?.newsroomEvidence) {
    const leads = new Map(events.map(r => [r.id, r]));
    for (const extra of store.newsroomEvidence([...leads.keys()], now)) {
      const lead = leads.get(extra.id);
      if (!lead || !passesQualityGate({ ...lead, published_at: extra.published_at }, nowMs)) continue;
      if (!evidence.has(extra.id)) evidence.set(extra.id, []);
      evidence.get(extra.id).push(extra);
    }
  }
  const project = candidate => headline(candidate, evidence, summaries);
  return { highlights: result.map(project), ...(more.length ? { more_reports: more.map(project) } : {}) };
}

export function selectHeadlines(rows, now, options) {
  return selectEdition(rows, now, options).highlights;
}

const INDICATOR = {
  employment: "US_NFP_CHANGE", claims: "US_INITIAL_CLAIMS", gdp: "US_REAL_GDP_QOQ_ANNUALIZED",
  ppi: "US_PPI_FINAL_DEMAND_YOY", cpi: "US_CPI_HEADLINE_YOY", pce: "US_PCE_HEADLINE_YOY",
  fomc: "US_FED_FUNDS_TARGET_UPPER", tw_prices: "TW_CPI_YOY", tw_gdp: "TW_GDP_YOY", tw_cbc: "TW_CBC_DISCOUNT_RATE"
};

function calendarRow(release) {
  const { id, country_code, release_group, status, acquisition_status, reference_period, scheduled_at, scheduled_date,
    release_stage_label, first_observed_at } = release;
  const indicator_id = INDICATOR[release_group];
  const value = status === "released" && release.observations.find(o => o.indicator_id === indicator_id
    && o.reference_period === reference_period && Number.isFinite(o.actual));
  return { id, country_code, release_group, status, acquisition_status, reference_period, scheduled_at, scheduled_date,
    release_stage_label, first_observed_at, indicator_id,
    actual: value ? value.actual : null, value_suffix: value ? value.display_semantics?.value_suffix || "" : null };
}

// This projection describes the channels behind the selected bylines. It
// cannot establish event completeness, corroboration or an article's age.
export function editionSources(edition, sources, now) {
  const visible = new Set();
  for (const lead of [...edition.highlights, ...(edition.more_reports || [])]) {
    for (const report of [lead, ...(lead.related_reports || [])]) {
      if (report.source_id) visible.add(report.source_id);
    }
  }
  const byId = new Map(sources.map(s => [s.id, s]));
  const asOf = Date.parse(now);
  return Array.from(visible, source_id => {
    const source = byId.get(source_id);
    const health = source?.health;
    const success = Date.parse(health?.last_success_at);
    const valid = Number.isFinite(success) && success <= asOf;
    return {
      source_id,
      status: source?.enabled === false ? "disabled" : health?.status || "unknown",
      freshness_status: valid ? health.freshness_status : "missing",
      last_success_at: valid ? health.last_success_at : null
    };
  });
}

export function personalNewsroom(store, macroCalendar, now, summaries) {
  const rows = ["technology", "finance", "politics", "hazards"].flatMap(domain =>
    store.newsroomCandidates(domain, briefCandidatePolicy(domain, now).from, now));
  const calendar = macroCalendar({ limit: 60 });
  const recent = calendar.data.filter(r => r.status === "released").reverse().slice(0, 2);
  const due = calendar.data.filter(r => r.status === "due").reverse().slice(0, 2);
  const upcoming = calendar.data.filter(r => r.status === "scheduled").slice(0, 3);
  return {
    ...selectEdition(rows, now, { store, summaries }, true),
    calendar: {
      status: calendar.pagination?.next_cursor ? "partial" : calendar.coverage.status,
      releases: [...recent, ...due, ...upcoming].map(calendarRow)
    }
  };
}

// Base signals for dated reader candidates. This
// score never changes an Event, topic, usage right, or the order of the feed.
export function readerFocusScore(doc, categories) {
  const title=doc.title.normalize("NFKC");
  if (doc.unchanged || doc.withdrawn || doc.providerStatus==="withdrawn" ||
      doc.claims?.some(c=>["quota_reset","limit_change","promotion"].includes(c.type) || c.status==="withdrawn") ||
      (!doc.publishedAt && !doc.day) ||
      /額度|配額|重置|用量|訂閱|quota|rate limits?|reset|usage limits?|weekly refresh|pricing|maintenance|deprecat|撤回|withdrawn/i.test(title)) return 0;
  const ordinary=categories.length>1 && !categories.includes("ai") ? 2 : 1;
  if (!categories.includes("technology") && !categories.includes("ai")) return ordinary;
  if (/反對開源|洽談|傳聞|據傳|傳升級|開源模型跑分|疑似|rumou?r|費率|調漲|戰略|報告|禁令|限制|封殺|遭濫用|政策|股價|投資|攻擊|駭侵|淪陷|漏洞|breach|attack|vulnerabilit/i.test(title)) return ordinary;
  const version=/(?:gpt|claude|opus|sonnet|gemini|codex|llama|qwen)[- ]?v?\d+\.\d|\bv?\d+\.\d+\.\d+\b/i.test(title);
  const official=doc.documentType==="official_statement" || /-changelog$/.test(doc.sourceId);
  const shipped=/推出|發布|發表|開放|新增|上線|升級|現已|released?|introducing|launch|now available|can now|is here|rollout|adds? support/i.test(title);
  const feature=/升級.{0,20}AI\s*代理.{0,12}納入|(?:推出|發布|發表|開源|新增|納入|開放).{0,16}(?:模型|AI\s*工具|推論引擎|代理|SDK|API)|(?:模型|AI\s*工具|SDK|API).{0,10}(?:發布|推出|升級)|(?:new|release[ds]?|introducing) .{0,30}(?:model|agent|sdk|api|tool)/i.test(title);
  if (categories.includes("ai")) {
    if ((version && (official || shipped)) || (official && shipped && doc.product)) return 6;
    if (feature && /[a-z]{3,}|[a-z]+[-.][a-z]+/i.test(title)) return 5;
    if (feature || /(?:效能提升|推論成本降低|推論成本減半|inference speed).{0,8}(?:\d|倍|半)/i.test(title)) return 4;
  }
  return feature && shipped ? 3 : ordinary;
}

// Reader-only ranking. No source count is inferred from republication.
// Keep the chronological feed untouched and score only the local day's rows.
function readerPriority(row,at) {
  const {title,focus,event_severity:severity,verification_status:status}=row;
  const safety=!/優惠|套裝|搶購|出軌戀情|婚外情|促銷|on sale/i.test(title) &&
    /撤離|疏散|封閉|停駛|停航|暫停航班|復駛|恢復.{0,6}通車|出軌|墜機|緊急狀態|海嘯警報|(?:低溫|大雨|豪雨|強風|高溫)特報|橙色燈號|紅色燈號|暴雨成災|土石流災情|停電|斷水|撤僑|警戒區|停班停課|evacuat|derail|state of emergency|power outage|tsunami warning|運転見合わせ|避難指示/i.test(title);
  const publicPolicy=/(外交部|國防部|政府|國會|法院|央行|聯準會|聯合國|議會|最高院|衛生部|白宮|歐盟|central bank|parliament|supreme court|government|congress|cabinet|united nations|federal reserve)/i.test(title)
    && /宣布|通過|裁定|決議|判決|禁令|制裁|關稅|實施|生效|安全|升息|降息|公布|警告|批准|approves?|passes|rules|sanctions?|cuts?|bans?|tariffs?|announces?/i.test(title);
  const world=/停火|空襲|軍演(?!訓)|飛彈襲擊|大選結果|政變|戒嚴|ceasefire|airstrikes?|missile attack|general election|military coup|空爆|停戦/i.test(title);
  const urgent=["high","critical"].includes(severity);
  const reason=row.progress?"同一事件有多項進展":safety?"交通與民生安全":publicPolicy?"公共政策與官方動態":world?"國際局勢進展":
    urgent?"重大事件更新":focus>=3?"科技發布與功能更新":status==="official_confirmed"?"官方確認":"今日報導";
  const impact=urgent?6:safety||world?5:publicPolicy?4:focus>=3?3:focus===2?1:0;
  const evidence=status==="official_confirmed"?1.25:row.event_id?0.5:0;
  const speculative=/投資指標|市場預期|押注|市場估|傳聞|投顧|預測|rumou?r|speculation/i.test(title);
  const language=/^zh[-_](tw|hant|hk)/i.test(row.language)&&/\p{Script=Han}/u.test(title)?"zh-Hant":row.language;
  // Date-only publications have no precise age.
  const hours=row.published_at?(Date.parse(at)-Date.parse(row.published_at))/3600000:12;
  return {row,reason,language,publisher:reportPublisher(row),
    score:impact+evidence+(row.progress?2:0)-(speculative?3:0)+(language==="zh-Hant"?1.5:0)-hours/8};
}

export function readerHighlights(rows,at) {
  // Cross-language and cross-publisher comparisons stay with the newsroom.
  const pool=groupReports(rows).map(group=>group.map(row=>readerPriority(row,at))
    .sort((a,b)=>b.score-a.score)[0]);
  const result=[], publishers=new Map(), languages=new Map(), subjects=new Map(), alerts=new Map();
  const alert=row=>row.event_type?.startsWith("hazards.") ? [row.source_id,row.event_type].join(":") : null;
  const count=(map,k)=>map.get(k)??0;
  const repeat=(map,k)=>Math.log2(1+count(map,k));
  while (pool.length) {
    let winner=-1, best=-Infinity;
    pool.forEach(({score,publisher,language,reason,row},i)=>{
      const value=score-1.5*repeat(publishers,publisher)-0.5*repeat(languages,language)-repeat(subjects,reason)
        -3*repeat(alerts,alert(row));
      if (value>best) {winner=i;best=value;}
    });
    if (result.length && best<2) break;
    const [pick]=pool.splice(winner,1);
    result.push(pick);
    const series=alert(pick.row);
    if (series) alerts.set(series,count(alerts,series)+1);
    for (const [map,k] of [[publishers,pick.publisher],[languages,pick.language],[subjects,pick.reason]]) {
      map.set(k,count(map,k)+1);
    }
  }
  return result;
}
