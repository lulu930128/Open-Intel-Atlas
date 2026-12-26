import { createHash } from "node:crypto";

const topics = [
  ["financial_results", /財務報告|財報|財務報表|自結損益|financial results/i],
  ["guidance", /財務預測|財測|業績展望|guidance|outlook/i],
  ["conference", /法人說明會|法說會|earnings call/i],
  ["distribution", /股利|除權|除息|dividend/i],
  ["buyback", /庫藏股|買回本公司股份|share repurchase/i],
  ["financing", /增資|公司債|發行新股|convertible notes/i],
  ["merger", /合併案|併購|收購|merger|acquisition/i],
  ["investment", /重大投資|取得或處分|處分資產|資本支出/],
  ["management", /董事長|總經理|財務主管|執行長|chief executive/i],
  ["litigation", /訴訟|仲裁|判決|lawsuit/i],
  ["contract", /重大契約|供應協議|簽訂合約|停止業務往來/],
  ["operations", /停工|停產|復工|火災|停業/],
  ["clarification", /澄清|否認|不實|更正|重編|retract|correction/i]
];

export function disclosureLabels(doc) {
  const labels = topics.filter(([, pattern]) => pattern.test(doc.title)).map(([name]) => name);
  if (/^(10-K|10-Q|20-F|40-F)(\/A)?$/.test(doc.filing?.form)) labels.push("periodic_filing");
  if (/^(8-K|6-K)(\/A)?$/.test(doc.filing?.form)) labels.push("current_report");
  const revision = doc.filing?.amendment || /更正|重編|修正|補充公告/.test(doc.title);
  return { topics: labels, change_kind: revision ? "amendment_or_correction" : "first_observed",
    original_document_id: null };
}

function evidence(doc) {
  return { id: doc.id, title: doc.title, source_id: doc.source_id, canonical_url: doc.canonical_url,
    source_attribution: doc.source_attribution || doc.source_name, publisher: doc.publisher,
    authority_class: doc.authority_class, rights: doc.rights, published_at: doc.published_at,
    first_seen_at: doc.first_seen_at, accession: doc.filing?.accession || null };
}

function range(text, pattern, unit) {
  const matches = [...text.matchAll(pattern)];
  if (matches.length !== 1) return null;
  const [low, high] = matches[0].slice(1).map(v => Number(v.replaceAll(",", "")));
  return Number.isFinite(low) && Number.isFinite(high) && low <= high ? { low, high, unit } : null;
}

export function guidance(doc) {
  if (!doc.topics.includes("guidance") || /未(?:曾)?(?:提供|發布|公[布告]|上修|下修)|否認|並無|不提供|澄清/.test(doc.title)) return null;
  const text = (doc.summary || "").normalize("NFKC").replace(/\s+/g, "");
  const outlook = [...text.matchAll(/展望(20\d\d)年第([一二三四1-4])季/g)];
  const action = /撤回|取消|withdraws?|suspends?/i.test(doc.title) ? "withdrawn"
    : /上調|上修|raises?/i.test(doc.title) ? "raised" : /下調|下修|lowers?/i.test(doc.title) ? "lowered"
    : /更新|更正|調整|修正|revises?/i.test(doc.title) ? "revised" : "statement";
  const out = { action, period: null, revenue: null, eps: null, gross_margin: null,
    basis: "issuer_outlook", consensus: null, evidence: evidence(doc) };
  if (outlook.length !== 1 || action === "withdrawn") return out;
  const [label, year, quarter] = outlook[0];
  out.period = year + "-Q" + ("一二三四".indexOf(quarter) + 1 || quarter);
  const future = text.slice(outlook[0].index + label.length);
  out.revenue = range(future, /預估營業收入為NT\$((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)億元至(?:NT\$)?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)億元/g, "TWD_100_million");
  out.eps = range(future, /預估EPS為NT\$(-?\d+(?:\.\d+)?)元至(?:NT\$)?(-?\d+(?:\.\d+)?)元/g, "TWD/shares");
  out.gross_margin = range(future, /預估毛利率介於(\d+(?:\.\d+)?)%至(\d+(?:\.\d+)?)%/g, "percent");
  return out;
}

function guidanceHistory(docs) {
  const rows = docs.map(guidance).filter(Boolean);
  for (const [index, row] of rows.entries()) {
    if (!row.period || !row.evidence.published_at) continue;
    const prior = rows.slice(index + 1).find(r => r.period === row.period && r.evidence.published_at
      && r.evidence.published_at < row.evidence.published_at);
    if (!prior) continue;
    row.previous_document_id = prior.evidence.id;
    row.range_changes = {};
    for (const key of ["revenue", "eps", "gross_margin"]) {
      const a = row[key], b = prior[key];
      if (!a || !b || a.unit !== b.unit) continue;
      row.range_changes[key] = { unit: a.unit, low_delta: Number((a.low-b.low).toFixed(6)),
        high_delta: Number((a.high-b.high).toFixed(6)) };
    }
  }
  return rows;
}

function calendarRows(docs, now) {
  const today = new Date(Date.parse(now) + 8 * 3600000).toISOString().slice(0, 10);
  const events = docs.filter(d => ["investor_conference", "results_board_meeting"].includes(d.report?.kind));
  return events.map(d => {
    const { stated_time: when, precision, status, kind } = d.report;
    const date = when.slice(0, 10);
    const laterChange = events.some(other => other.report.kind === kind && other.published_at > d.published_at
      && other.report.status !== "announced" && other.report.stated_time === when);
    const timing = laterChange || status !== "announced" ? "review_required"
      : precision === "date" && date === today ? "today_time_unknown"
      : (precision === "date" ? date > today : Date.parse(when) > Date.parse(now)) ? "upcoming" : "past_schedule";
    return { ...d.report, timing, occurrence_confirmed: false,
      calendar_days_until: timing === "review_required" ? null : (Date.parse(date) - Date.parse(today)) / 86400000,
      evidence: evidence(d) };
  }).sort((a,b) => Number(b.timing === "upcoming") - Number(a.timing === "upcoming")
    || (a.timing === "upcoming" ? 1 : -1) * a.stated_time.localeCompare(b.stated_time));
}

// Only curated assertions with a locally retained issuer document and both
// listing identities can bridge markets. A co-mention never adds an edge.
const partnerships = [{
  source: "mediatek-newsroom", type: "technology_partnership",
  issuer: ["TWSE", "2454", "company:tw:84149961"], partner: ["NASDAQ","NVDA","company:sec:0001045810"],
  url: "https://www.mediatek.com/press-room/nvidia-and-mediatek-deepen-long-standing-partnership-to-build-ai-edge-to-cloud-computing-platforms",
  title: "NVIDIA and MediaTek Deepen Long-Standing Partnership to Build AI Edge to Cloud Computing Platforms"
}];

export function relationships(store, stock, docs, allowNews) {
  const rows = [];
  for (const d of docs) {
    if (!["twse-material-info","tpex-material-info"].includes(d.source_id)) continue;
    const match = (d.summary || "").normalize("NFKC").match(/(?:主要買主或供應商名稱|契約或承諾相對人)\s*:\s*(.{1,100}?)\s*3\.\s*(?:最近|與公司關係)/);
    const name = match?.[1]?.trim();
    if (!name || /保密|不適用|某(?:供應商|客戶|公司)|未揭露|不公開|無法|^無$/.test(name)) continue;
    rows.push({ type: /供應商/.test(d.title) ? "supplier" : "contract_counterparty", name, listing: null,
      status: /停止|終止|解除/.test(d.title) ? "termination_notice" : "disclosed",
      evidence: evidence(d), causal_impact: null });
  }
  if (allowNews) for (const link of partnerships) {
    const pair = [link.issuer, link.partner];
    const i = pair.findIndex(([exchange, symbol, id]) => exchange === stock.exchange && symbol === stock.symbol && id === stock.company_id);
    if (i < 0) continue;
    const [exchange, symbol, id] = pair[1-i];
    const peer = store.resolveStockNewsIdentity(exchange, symbol).stock;
    const source = store.issuerEvidence(link.source, link.url, link.issuer[2]);
    if (peer?.company_id !== id || source?.title !== link.title || source.rights?.usage_context !== "personal_noncommercial") continue;
    rows.push({ type: link.type, listing: peer, status: "announced", evidence: evidence(source), causal_impact: null });
  }
  return rows;
}

export function newsGroups(docs, stories) {
  const groups = new Map();
  for (const d of docs) {
    const key = d.title.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
    const id = createHash("sha256").update(key).digest("hex");
    const group = groups.get(id) || { headline_id: id, originals: [], independent_confirmations: null };
    const kind = d.source_class === "issuer_newsroom" ? "issuer" : d.source_class === "publisher" ? "publisher" : "aggregator";
    group.originals.push({ ...evidence(d), source_kind: kind, stories: stories.filter(s => s.document_id === d.id)
      .map(s => ({ id: s.id, status: s.status })) });
    group.possible_reprint = group.originals.length > 1;
    groups.set(id, group);
  }
  return [...groups.values()];
}

export function companyBrief({ stock, disclosures, news, limit, now, store, usageContext }) {
  const docs = disclosures.data;
  const articles = news?.data || [];
  const sections = {
    reports: () => docs.filter(d => d.report?.kind === "financial_report").map(d => ({ ...d.report, evidence: evidence(d) })),
    calendar: () => calendarRows(docs, now),
    guidance: () => guidanceHistory(docs),
    relationships: () => relationships(store, stock, docs, !!news && usageContext === "personal_noncommercial"),
    news_groups: () => newsGroups(articles, store.companyNewsStories(articles.map(d => d.id))),
    review_notices: () => docs.filter(d => d.topics.includes("clarification") || d.change_kind === "amendment_or_correction")
      .map(d => ({ ...evidence(d), reason: d.change_kind === "first_observed" ? "clarification" : d.change_kind }))
  };
  const warnings = [];
  const data = Object.entries(sections).map(([section, read]) => {
    try {
      const rows = read();
      return { section, items: rows.slice(0,limit), matched_in_window: rows.length, truncated: rows.length > limit };
    } catch (error) {
      if (error.name !== "TimeoutError" && error.code !== "ETIMEDOUT") throw error;
      warnings.push({code:"SECTION_TIMEOUT",section,message:"Section unavailable. Match count unknown."});
      return {section,items:[],matched_in_window:null,truncated:false};
    }
  });
  const newsStatus = news?.freshness.status || "unavailable";
  const status = !warnings.length && disclosures.freshness.status === "current" && newsStatus === "current" ? "current" : "partial";
  return { contract_version: disclosures.contract_version, profile: "company_intelligence_v1", generated_at: now, data,
    coverage: { stock, status: "partial", guarantee: "bounded_window", disclosures: disclosures.coverage,
      news: { status: newsStatus, sources: news?.coverage.source_ids || [] },
      documents_examined: docs.length, news_examined: articles.length,
      more_disclosures: !!disclosures.pagination.next_cursor, more_news: !!news?.pagination.next_cursor,
      absence_interpretation: "unknown_not_observed", calendar_scope: "announced_meetings_only",
      relationship_scope: "documented_counterparties_and_curated_partnerships" },
    freshness: { status, disclosures: disclosures.freshness, news: news?.freshness || null },
    warnings: [...warnings, ...disclosures.warnings, ...(news?.warnings || []),
      { code: "BOUNDED_RESEARCH", message: "Latest 50 documents per feed. No assurance of complete events, independent confirmation or causal impact." }] };
}
