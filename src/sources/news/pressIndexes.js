import { createSourceResult } from "../../atlasContracts.js";
import { cleanText, contentHash } from "../../core/utils.js";
import { createIntelDocument, dedupeDocuments } from "../../documents/normalize.js";

// Read only the official listing. Do not request linked stories, scripts or PDFs.
function whiteHouse(html) {
  return [...html.matchAll(/<h2\b[^>]*wp-block-post-title[^>]*>\s*<a href="([^"]+)"[^>]*>([^<]+)<\/a>\s*<\/h2>([\s\S]{0,1500}?)<time datetime="([^"]+)"/gi)]
    .map(([, link, title, , time]) => ({ link, title, time }));
}

function tradeOffice(html) {
  return [...html.matchAll(/<li\b[^>]*>\s*(\d{4}-\d\d-\d\d)\s*<br\s*\/?>\s*<a href="([^"]+)">([^<]+)<\/a>/gi)]
    .map(([, day, link, title]) => ({ day, link, title }));
}

function tokyoElectron(html) {
  return [...html.matchAll(/<a\b[^>]*href="(\/news\/[^"]+\.html)"[^>]*>([\s\S]{0,5000}?)<\/a>/gi)]
    .flatMap(([, link, body]) => {
      const day = /<time datetime="(\d{4}-\d\d-\d\d)"/.exec(body)?.[1];
      const title = /<p class="c-topnews__summary[^"]*">([^<]+)<\/p>/.exec(body)?.[1];
      return day && title ? [{ day, link, title }] : [];
    });
}

function asml(html) {
  return [...html.matchAll(/search-results__date-posted">([A-Za-z]+ \d{1,2}, 20\d\d)<\/div>.{0,300}?search-results__title">\s*<span><a href="([^"]+)">([^<]+)<\/a>/gi)]
    .map(([, date, link, title]) => {
      const ms = Date.parse(date + " 00:00:00 GMT");
      return { day: Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : null, link, title };
    });
}

const definitions = [
  { id: "white-house-actions", publisher: "The White House", name: "美國白宮總統行政措施",
    homepage: "https://www.whitehouse.gov/presidential-actions/", path: /^\/presidential-actions\/20\d\d\//,
    parse: whiteHouse, minutes: 10 },
  { id: "white-house-statements", publisher: "The White House", name: "美國白宮聲明",
    homepage: "https://www.whitehouse.gov/briefings-statements/", path: /^\/briefings-statements\/20\d\d\//,
    parse: whiteHouse, minutes: 15 },
  { id: "ustr-press", publisher: "Office of the United States Trade Representative", name: "美國貿易代表署新聞稿",
    homepage: "https://ustr.gov/about-us/policy-offices/press-office/press-releases",
    path: /^\/about(?:-us)?\/policy-offices\/press-office\/press-releases\/20\d\d\//,
    parse: tradeOffice, minutes: 30 },
  { id: "tokyo-electron-news", publisher: "© 東京エレクトロン株式会社", name: "東京威力科創最新消息",
    homepage: "https://www.tel.co.jp/", docsUrl: "https://www.tel.co.jp/copyright/",
    path: /^\/news\/[^?#]+\.html$/, parse: tokyoElectron, minutes: 60, issuer: true, country: "JP", language: "ja" },
  { id: "asml-press", publisher: "ASML", name: "ASML 投資人新聞稿",
    homepage: "https://investor.asml.com/news/press-releases-and-announcements",
    path: /^\/news-releases\/news-release-details\//, parse: asml, minutes: 60, issuer: true, country: "NL" }
];

function project(def, source, row, now) {
  const url = URL.parse(row.link, def.homepage);
  const title = cleanText(row.title, 1000);
  if (!url || !title || url.origin !== new URL(def.homepage).origin || url.username || url.password ||
      url.search || url.hash || !def.path.test(url.pathname)) return undefined;
  // A calendar day does not identify the publication instant. Keep its precision
  // and use the day boundary only for deterministic ordering, never for latency.
  if (row.time && !/(Z|[+-]\d\d:\d\d)$/.test(row.time)) return undefined;
  const ms = Date.parse(row.time || (row.day + "T00:00:00Z"));
  if (!Number.isFinite(ms) || (row.day && new Date(ms).toISOString().slice(0, 10) !== row.day)) return undefined;
  if (ms > Date.parse(now) || Date.parse(now) - ms > 7 * 86400000) return null;
  return createIntelDocument(source, {
    externalId: url.href, canonicalUrl: url.href, title, publisher: def.publisher,
    publisherKey: url.hostname.replace(/^www\./, ""), publishedAt: row.time || null, observedAt: new Date(ms).toISOString(),
    fetchedAt: now, rawMetadata: {
      source_feed: def.homepage, timestamp_semantics: row.day ? "publication_day" : "published",
      publication_day: row.day || null, time_precision: row.day ? "day" : "second",
      rights: { usage_context: "personal_noncommercial", attribution_required: true, source_link_required: true,
        requires_unmodified_display: true, local_summary_allowed: false, full_text_stored: false, advertising_allowed: false }
    }
  }, now);
}

export const pressIndexes = definitions.map(def => ({
  id: def.id, name: def.name, homepage: def.homepage, docsUrl: def.docsUrl || def.homepage, attribution: def.publisher,
  providerType: "html", sourceClass: def.issuer ? "issuer_newsroom" : "official_feed",
  authorityClass: def.issuer ? "primary_statement" : "official", documentType: def.issuer ? "news" : "official_statement",
  domains: [def.issuer ? "technology" : "politics"], languages: [def.language || "en"], countries: [def.country || "US"],
  policyNote: "Personal non-commercial headline, date, credit and link only. No article bodies. Day-only entries have no publication instant.",
  allowedContentUsageContexts: ["personal_noncommercial"], cadenceMs: def.minutes * 60000, timeoutMs: 15000,
  catchupMode: "latest_only", coverage: { guarantee: "best_effort", notes: "Latest listing, at most 40 entries within seven days." },
  async run({ source, http, now }) {
    const startedAt = now();
    const response = await http.getText(def.homepage, { timeoutMs: source.timeoutMs, retries: 0, conditional: "successful_only" });
    const finishedAt = now();
    if (response.status === 304) return createSourceResult({ source, startedAt, finishedAt, fetches: response,
      counts: { upstream_item_count: null }, completeness: { status: "unknown" }, warnings: ["not_modified_reuses_prior_feed"] });
    const items = def.parse(response.data);
    const projected = items.slice(0, 40).map(row => project(def, source, row, finishedAt));
    const failed = projected.filter(row => row === undefined).length;
    if (failed === projected.length) throw new Error("No valid dated press index links");
    const documents = dedupeDocuments(projected);
    const archive = { representation: "press_index_metadata", sha256: contentHash(response.data),
      items: documents.map(d => ({ title: d.title, link: d.canonical_url, day: d.raw_metadata.publication_day, time: d.published_at })) };
    return createSourceResult({ source, startedAt, finishedAt, documents, fetches: {
      ...response, contentType: "application/json", rawPayload: JSON.stringify(archive), payloadTruncated: false
    }, counts: { upstream_item_count: items.length, processed_item_count: documents.length,
      intentionally_skipped_count: items.length - documents.length - failed, failed_count: failed },
    warnings: [...(failed ? ["invalid_press_index_link_or_time"] : []), ...(documents.length ? [] : ["no_recent_press_entries"])] });
  }
}));
