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

function halt(source, item, now) {
  const field = key => readTag(item.raw, "ndaq:" + key);
  const symbol = field("IssueSymbol"), market = field("Market"), reason = field("ReasonCode");
  const at = instant(field("HaltDate"), field("HaltTime"));
  if (!at || at > now || !/^[A-Z0-9. $/^+-]{1,24}$/.test(symbol) || !market || !reason) return undefined;
  const date = field("ResumptionDate");
  const quote = field("ResumptionQuoteTime"), trade = field("ResumptionTradeTime");
  const quoteAt = instant(date, quote), tradeAt = instant(date, trade);
  if ((quote && (!quoteAt || quoteAt < at)) || (trade && (!tradeAt || tradeAt < at))) return undefined;
  const key = ["nasdaq-halt", market, symbol, at].join(":");
  const details = { market, symbol, reason, halted_at: at, resumption_date_et: date || null,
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
    const count = readTag(response.data, "ndaq:numItems");
    const items = parseFeedItems(response.data);
    if (!/<rss\b/i.test(response.data) || !/^\d+$/.test(count) || Number(count) !== items.length) {
      throw new Error("Invalid Nasdaq trade halt feed or item count");
    }
    const rows = items.map(item => halt(source, item, finishedAt));
    const failed = rows.filter(row => !row).length;
    if (failed && failed === items.length) throw new Error("No valid Nasdaq halt identities or times");
    const documents = dedupeDocuments(rows);
    return createSourceResult({ source, startedAt, finishedAt, fetches: response, documents,
      counts: { upstream_item_count: items.length, processed_item_count: documents.length,
        failed_count: failed, intentionally_skipped_count: items.length - documents.length - failed },
      warnings: failed ? ["invalid_halt_identity_or_clock"] : [] });
  }
};
