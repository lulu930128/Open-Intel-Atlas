import { contentHash } from "../../core/utils.js";
import { createSourceResult } from "../../atlasContracts.js";
import { parseFeedItems, readTag } from "../../atlasParsers.js";
import { createIntelDocument, dedupeDocuments } from "../../documents/normalize.js";

const feed = "https://www.nasdaqtrader.com/rss.aspx?feed=tradehalts";
const eastern = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "America/New_York", dateStyle: "short", timeStyle: "medium", hourCycle: "h23"
});

// Nasdaq supplies Eastern wall time. RSS pubDate can be midnight for all
// symbols. Reject ambiguous DST folds and nonexistent local times.
function instant(day, clock) {
  const date = /^(\d{2})\/(\d{2})\/(20\d{2})$/.exec(day);
  if (!date || !/^\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?$/.test(clock)) return null;
  const wall = date[3] + "-" + date[1] + "-" + date[2] + " " + clock;
  const candidates = ["-04:00", "-05:00"].map(offset => Date.parse(wall.replace(" ", "T") + offset))
    .filter(ms => Number.isFinite(ms) && eastern.format(ms) === wall.slice(0, 19));
  return candidates.length === 1 ? new Date(candidates[0]).toISOString() : null;
}

// A whole-second notice and a fractional halt in that same second overlap.
// Preserve both clocks as published, never advance an earlier second.
function validNotice(clock, stamp, at) {
  return !clock || (stamp && (stamp >= at || (clock.length === 8 && stamp.slice(0,19) === at.slice(0,19))));
}

function halt(source, item, now, rejected) {
  const field = key => readTag(item.raw, "ndaq:" + key);
  const symbol = field("IssueSymbol"), market = field("Market"), reason = field("ReasonCode");
  const at = instant(field("HaltDate"), field("HaltTime"));
  // A trailing "=" is part of some exchange symbols. Preserve it in the
  // identity and do not use this feed to resolve an equity listing.
  if (!/^(?=.{1,24}$)(?=.*[A-Z0-9])[A-Z0-9. $/^+-]+=?$/.test(symbol) || !market || !reason)
    return rejected("invalid_halt_identity");
  if (!at || at > now) return rejected("invalid_halt_clock");
  const date = field("ResumptionDate");
  const quote = field("ResumptionQuoteTime"), trade = field("ResumptionTradeTime");
  const quoteAt = instant(date, quote), tradeAt = instant(date, trade);
  if (!validNotice(quote, quoteAt, at) || !validNotice(trade, tradeAt, at))
    return rejected("invalid_resumption_clock");
  const key = ["nasdaq-halt", market, symbol, at].join(":");
  const details = { market, symbol, reason, halted_at: at, resumption_date_et: date || null,
    ...(quoteAt && quoteAt < at && { quote_precision: "second" }),
    ...(tradeAt && tradeAt < at && { trade_precision: "second" }),
    resumption_quote_at: quoteAt, resumption_trade_at: tradeAt, issue_name: field("IssueName") };
  return createIntelDocument(source, {
    externalId: key, eventKey: key, eventTypeCandidate: "finance.trading_halt",
    title: symbol + " (" + market + ") trading halt " + at + " · " + reason,
    summary: [details.issue_name, quoteAt && "Quote resumption time " + quoteAt,
      tradeAt && "Trade resumption time " + tradeAt].filter(Boolean).join(" · "),
    observedAt: at, fetchedAt: now, publisher: "Nasdaq Trader", publisherKey: "nasdaqtrader.com",
    rawMetadata: { event_eligible: true, halt: details, source_feed: feed, discovered_url: source.homepage,
      timestamp_semantics: "halt_time", rights: { usage_context: "personal_noncommercial",
        local_summary_allowed: false, requires_unmodified_display: true,
        attribution_required: true, full_text_stored: false, advertising_allowed: false } }
  }, now);
}

export const nasdaqHalts = {
  id: "nasdaq-trade-halts", name: "Nasdaq Trader 停牌與恢復時程", providerType: "rss",
  sourceClass: "official_feed", authorityClass: "official", documentType: "market_observation",
  domains: ["finance"], languages: ["en"], countries: ["US"], attribution: "Nasdaq Trader",
  homepage: "https://www.nasdaqtrader.com/Trader.aspx?id=TradeHalts",
  docsUrl: "https://nasdaqtrader.com/Trader.aspx?id=TradeHaltRSS",
  policyNote: "Current list only. Resumption times are notices, not evidence of execution. At most one request per minute.",
  allowedContentUsageContexts: ["personal_noncommercial"], cadenceMs: 60000, timeoutMs: 12000,
  catchupMode: "latest_only", coverage: { guarantee: "best_effort" },
  async run({ source, http, now }) {
    const startedAt = now();
    const response = await http.getText(feed, { timeoutMs: source.timeoutMs, retries: 0, conditional: "successful_only" });
    const finishedAt = now();
    if (response.status === 304) return createSourceResult({ source, startedAt, finishedAt, fetches: response,
      counts: { upstream_item_count: null }, completeness: { status: "unknown" }, warnings: ["not_modified_reuses_prior_feed"] });
    return parseHalts(source, response, startedAt, finishedAt);
  },
  // The collector owns the offline missing-ID check and persistence. Only
  // accept a complete, digest-verified capture from this exact feed.
  replayPublisher({ source, now }, { db, rawId }) {
    const row = db.prepare(`SELECT r.fetched_at,f.payload_text,r.payload_digest,r.content_type
      FROM raw_fetch_records r JOIN raw_fetches f ON f.id=r.id JOIN source_runs s ON s.id=r.source_run_id
      WHERE r.id=? AND r.source_id=? AND r.request_url=? AND r.http_status=200 AND r.payload_truncated=0
        AND s.trigger_kind!='publisher_replay' AND s.source_id=r.source_id`).get(rawId, source.id, feed);
    if (!row?.payload_text || contentHash(row.payload_text) !== row.payload_digest ||
        !Number.isFinite(Date.parse(row.fetched_at)) || row.fetched_at > now()) throw Error("Invalid Nasdaq halt archive");
    const result = parseHalts(source, { url: feed, status: 200, contentType: row.content_type,
      rawPayload: row.payload_text, data: row.payload_text }, row.fetched_at, row.fetched_at);
    if (result.counts.failed_count || result.counts.intentionally_skipped_count) throw Error("Incomplete Nasdaq halt archive");
    result.warnings.push("archive_replay:" + rawId);
    return result;
  }
};

function parseHalts(source, response, startedAt, finishedAt) {
  const count = readTag(response.data, "ndaq:numItems");
  const items = parseFeedItems(response.data);
  if (!/<rss\b/i.test(response.data) || !/^\d+$/.test(count) || Number(count) !== items.length) {
    throw new Error("Invalid Nasdaq trade halt feed or item count");
  }
  const issues = new Set();
  const rejected = reason => { issues.add(reason); };
  const rows = items.map(item => halt(source, item, finishedAt, rejected));
  const failed = rows.filter(row => !row).length;
  if (failed && failed === items.length) {
    const error = new Error("No valid Nasdaq halt identities or times");
    error.rejectedFeed = createSourceResult({ source, startedAt, finishedAt, fetches: response,
      counts: { upstream_item_count: items.length, failed_count: failed }, warnings: [...issues] });
    throw error;
  }
  const documents = dedupeDocuments(rows);
  return createSourceResult({ source, startedAt, finishedAt, fetches: response, documents,
    counts: { upstream_item_count: items.length, processed_item_count: documents.length,
      failed_count: failed, intentionally_skipped_count: items.length - documents.length - failed },
    warnings: [...issues] });
}
