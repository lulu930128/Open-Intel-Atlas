import { setTimeout as delay } from "node:timers/promises";
import { createSourceResult } from "../../atlasContracts.js";
import { createIntelDocument, dedupeDocuments } from "../../documents/normalize.js";
import { parseFeedItems } from "../../atlasParsers.js";
import { loadSecConcepts, secReport } from "./equityReports.js";
import { SEC_HISTORY, US_NEWS } from "./usIssuerIdentity.js";

export { SEC_HISTORY, US_NEWS };

const forms = /^(?:8-K|6-K|10-K|10-Q|20-F|40-F)(?:\/A)?$/;
const day = 86400000;

export function stockSources(config) {
  if (!config.usStockTargets?.length) return [];
  const common = {
    domains: ["finance"], languages: ["en"], countries: ["US"],
    targetBatchSize: 5, cadenceMs: 300000, timeoutMs: 12000, drainDueTargets: true
  };
  return [{
    ...common, id: SEC_HISTORY, name: "SEC issuer submissions", attribution: "U.S. Securities and Exchange Commission",
    providerType: "json_api", sourceClass: "official_api", authorityClass: "official", documentType: "financial_release",
    homepage: "https://www.sec.gov/", docsUrl: "https://www.sec.gov/search-filings/edgar-application-programming-interfaces",
    requiredConfig: ["secUserAgent"], catchupMode: "provider_history",
    coverage: { capabilities: ["company.disclosures"], markets: ["NASDAQ", "NYSE"], guarantee: "bounded_window" },
    policyNote: "Recent issuer submissions, up to 90 days. Filing acceptance time, not the earnings release time.",
    runTarget: collectSubmissions
  }, {
    ...common, id: US_NEWS, name: "Yahoo Finance US company news", attribution: "Yahoo Finance",
    providerType: "targeted_rss", sourceClass: "news_aggregator", authorityClass: "aggregator", documentType: "news",
    homepage: "https://finance.yahoo.com/", docsUrl: "https://feeds.finance.yahoo.com/",
    mediaPolicy: {
      default_display_policy: "blocked", rights_class: "restricted",
      reason: "US company RSS is headline and original link only. Taiwan RSS terms do not cover partner images."
    },
    allowedContentUsageContexts: ["personal_noncommercial"], catchupMode: "latest_only",
    coverage: { capabilities: ["company.news"], markets: ["NASDAQ", "NYSE"], guarantee: "best_effort" },
    policyNote: "Personal use only. Headline and original link only. Feed membership alone does not identify the issuer.",
    runTarget: collectNews
  }];
}

// Resolve the local list against the latest SEC mapping. Only an observed listing
// may be requested. Keep target history across restarts and remove obsolete jobs.
export function registerStockTargets(store, registry, config, now) {
  const sources = [registry.get(SEC_HISTORY), registry.get(US_NEWS)].filter(Boolean);
  if (!sources.length) return;
  const snapshot = store.db.prepare(
    "SELECT id FROM entity_master_snapshots WHERE source_id='sec-company-tickers' AND status='complete' ORDER BY observed_at DESC LIMIT 1"
  ).get();
  if (!snapshot) return;
  const member = store.db.prepare("SELECT 1 FROM entity_master_snapshot_members WHERE snapshot_id=? AND entity_id=?");
  const listings = [];
  const seen = new Set();
  for (const key of config.usStockTargets) {
    const [exchange, symbol] = key.split(":");
    const { stock } = store.resolveStockNewsIdentity(exchange, symbol);
    if (!stock || !member.get(snapshot.id, stock.security_id) || !/^company:sec:\d{10}$/.test(stock.company_id)) continue;
    if (seen.has(stock.security_id)) continue;
    seen.add(stock.security_id);
    const ticker = stock.security_id.slice(stock.security_id.lastIndexOf(":") + 1);
    listings.push({ ...stock, symbol: ticker, key: exchange + ":" + ticker });
  }
  store.registerSourceTargets(sources.map(source => ({
    ...source,
    targets: listings.map((stock, index) => ({
      id: [source.id, stock.key, stock.company_id].join(":"),
      priorityTier: index + 1,
      entityId: stock.company_id, securityId: stock.security_id, requestKey: stock.symbol,
      identifier: { authority: stock.exchange, value: stock.symbol },
      policy: { company_name: stock.company_name,
        ...(source.id === SEC_HISTORY && config.usFactTargets?.includes(stock.key) && { sec_concepts: true }) },
      cadenceMs: source.id === SEC_HISTORY ? day / 4 : day / 8
    }))
  })), now);
  return { requested: config.usStockTargets.length, registered: listings.length };
}

function issuerHint(target) {
  return { name: target.policy.company_name, role: "issuer", confidence: 1,
    identifier: { namespace: "cik", authority: "SEC", scope: "US", value: target.entity_id.slice(-10) } };
}

export async function collectSubmissions({ source, target, config, http, now }) {
  const startedAt = now();
  const cik = target.entity_id.slice(-10);
  if (!/^\d{10}$/.test(cik)) throw new Error("Missing SEC identity");
  await delay(400);
  const response = await http.getJson("https://data.sec.gov/submissions/CIK" + cik + ".json", {
    userAgent: config.providers.secUserAgent, conditional: false, retries: 0, archiveCompleteArtifact: true
  });
  const body = response.data;
  const rows = body?.filings?.recent;
  const count = rows?.accessionNumber?.length;
  const fields = ["accessionNumber", "acceptanceDateTime", "filingDate", "form", "reportDate"];
  if (String(body?.cik).padStart(10, "0") !== cik || !Array.isArray(body.tickers)
      || !body.tickers.includes(target.identifier.value)
      || !count || fields.some(key => !Array.isArray(rows[key]) || rows[key].length !== count)) {
    throw new Error("SEC submissions identity or column mismatch");
  }
  const finishedAt = now();
  const cutoff = Date.parse(finishedAt) - 90 * day;
  const documents = [];
  const seen = new Set();
  let oldest = Infinity;
  for (let i = 0; i < count; i++) {
    const form = rows.form[i];
    const accession = rows.accessionNumber[i];
    const accepted = rows.acceptanceDateTime[i];
    const time = Date.parse(accepted);
    if (!/^\d{10}-\d{2}-\d{6}$/.test(accession) || !form || !Number.isFinite(time) || !/Z$/.test(accepted)
        || time > Date.parse(finishedAt)) throw new Error("Invalid SEC submission row");
    oldest = Math.min(oldest, time);
    if (time < cutoff || !forms.test(form) || seen.has(accession)) continue;
    seen.add(accession);
    const url = "https://www.sec.gov/Archives/edgar/data/" + Number(cik) + "/" + accession.replaceAll("-", "") + "/" + accession + "-index.htm";
    documents.push(createIntelDocument(source, {
      externalId: accession, canonicalUrl: url, title: body.name + " — " + form + " (" + accession + ")",
      publishedAt: accepted, fetchedAt: finishedAt, publisher: body.name, publisherKey: "sec-filer:" + cik,
      eventKey: "sec-filing:" + accession, eventTypeCandidate: "finance.corporate", tags: ["sec", "edgar", form],
      rawMetadata: { entity_hints: [issuerHint(target)], source_scope: "US", event_eligible: true,
        filing: { accession, form, cik, accepted_at: accepted, filing_date: rows.filingDate[i],
          report_date: rows.reportDate[i] || null, amendment: form.endsWith("/A") } }
    }, finishedAt));
  }
  const gap = oldest > cutoff && (!Array.isArray(body.filings.files) || body.filings.files.length > 0);
  const warnings = gap ? ["sec_recent_window_shorter_than_90_days"] : [];
  const fetches = [response];
  const reports = documents.filter(d => /^10-[QK](?:\/A)?$/.test(d.raw_metadata.filing.form));
  if (target.policy.sec_concepts && reports.length) {
    try {
      const facts = await loadSecConcepts(cik, http, config.providers.secUserAgent, reports.map(d => d.raw_metadata.filing));
      fetches.push(...facts.fetches);
      for (const document of reports) {
        const filing = document.raw_metadata.filing;
        const report = secReport(filing, facts.metrics);
        if (report) filing.report = { ...report, observed_at: now() };
        else warnings.push("unmatched_sec_concepts:" + filing.accession);
      }
    } catch (error) {
      if (error.status === 429 || error.retryAfterAt) throw error;
      warnings.push("sec_concepts_unavailable:" + (error.status || error.name));
    }
  }
  return createSourceResult({ source, startedAt, finishedAt: now(), fetches, documents,
    counts: { upstream_item_count: count, intentionally_skipped_count: count - documents.length },
    warnings, completeness: { status: warnings.length ? "partial" : "complete" } });
}

function matchesHeadline(title, target) {
  const symbol = RegExp.escape(target.identifier.value);
  const ticker = new RegExp("(?:\\((?:(?:NASDAQ|NYSE)\\s*:\\s*)?" + symbol + "\\)|\\$" + symbol + "\\b)");
  if (ticker.test(title)) return true;
  const name = target.policy.company_name.replace(/\s*\/[A-Z]{2}\/?$/i, "")
    .replace(/[,.\s]+(?:incorporated|inc|corp(?:oration)?|co|ltd|plc|holdings|group|company)\.?$/i, "").trim();
  const initials = name.split(/\s+/).map(word => word[0]).join("").toUpperCase();
  if (initials.length >= 3 && initials === target.identifier.value && new RegExp("\\b" + symbol + "\\b").test(title)) return true;
  const words = name.replace(/\s+&$/, "").split(/[\s-]+/);
  const pattern = words.map(word => RegExp.escape(word)).join("[\\s-]+");
  return words.join("").length >= 5 && new RegExp("(?<![a-z0-9])" + pattern + "(?![a-z0-9])", "i").test(title);
}

export async function collectNews({ source, target, config, http, now }) {
  if (config.contentUsageContext !== "personal_noncommercial") throw new Error("Personal use required");
  const startedAt = now();
  await delay(500);
  const url = "https://feeds.finance.yahoo.com/rss/2.0/headline?s=" + encodeURIComponent(target.identifier.value) + "&region=US&lang=en-US";
  const response = await http.getText(url, { retries: 0, conditional: target.last_match_at ? "successful_only" : false });
  const finishedAt = now();
  if (response.status === 304) return createSourceResult({ source, startedAt, finishedAt, fetches: response,
    counts: { upstream_item_count: null }, completeness: { status: "unknown" }, warnings: ["feed_not_modified"] });
  if (!/<channel\b/i.test(response.data) || !/<\/rss>/i.test(response.data)) throw new Error("Invalid Yahoo Finance RSS");
  const items = parseFeedItems(response.data);
  const documents = [];
  let failed = 0;
  for (const item of items) {
    if (!item.title || !matchesHeadline(item.title, target)) continue;
    const link = URL.parse(item.link);
    if (!link || link.protocol !== "https:" || link.username || link.password || link.port ||
        !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(link.hostname) || !Number.isFinite(Date.parse(item.publishedAt))) {
      failed++;
      continue;
    }
    documents.push(createIntelDocument(source, {
      externalId: link.href, canonicalUrl: link.href, title: item.title, publishedAt: item.publishedAt, fetchedAt: finishedAt,
      publisher: link.hostname, publisherKey: "unknown", tags: ["company_news"],
      rawMetadata: { event_eligible: false, discovery_provider: "Yahoo Finance", entity_hints: [issuerHint(target)],
        rights: { usage_context: config.contentUsageContext, full_text_stored: false, attribution_required: true,
          advertising_allowed: false, source_link_required: true, requires_unmodified_display: true } }
    }, finishedAt));
  }
  const unique = dedupeDocuments(documents);
  const archive = items.map(({title, link, publishedAt}) => ({title, link, publishedAt}));
  return createSourceResult({ source, startedAt, finishedAt, documents: unique,
    fetches: { ...response, rawPayload: JSON.stringify(archive), payloadTruncated: false, contentType: "application/json" },
    counts: { upstream_item_count: items.length, intentionally_skipped_count: items.length - unique.length - failed, failed_count: failed },
    warnings: [...(unique.length ? [] : ["no_verified_headline_match"]),
      ...(failed ? ["rejected_news_link_or_timestamp:" + failed] : [])] });
}
