import { createSourceResult } from "../../atlasContracts.js";
import { parseFeedItems } from "../../atlasParsers.js";
import { cleanText, contentHash } from "../../core/utils.js";
import { createIntelDocument, dedupeDocuments } from "../../documents/normalize.js";

const antigravity = "https://antigravity.google/docs/";
const studio = "https://aistudio.google.com/docs/";
const help = "https://support.google.com/gemini/";
const limitsId = "16275805";
const ledger = "https://www.geminireset.net/";
const cloud = "https://status.cloud.google.com/";
const longDate = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" });

function releaseDay(label) {
  const ms = Date.parse(label + " 00:00:00 GMT");
  if (!Number.isFinite(ms)) return null;
  const date = new Date(ms);
  return longDate.format(date) === label.replace(/ 0(\d)/, " $1").replace(/(\d) (20\d\d)$/, "$1, $2")
    ? date.toISOString().slice(0, 10) : null;
}

function antigravityUpdates(text) {
  return [...text.matchAll(/<article\b([^>]*\brelease-entry\b[^>]*)>([\s\S]*?)<\/article>/gi)].map(([, attrs, body]) => {
    const id = /\bid="(rel-[\w.-]+)"/.exec(attrs)?.[1];
    const headline = cleanText(/<h3 class="rn-headline[^"]*">([\s\S]*?)<\/h3>/.exec(body)?.[1]);
    const day = releaseDay(/<time\b[^>]*>([^<]+)<\/time>/.exec(body)?.[1]);
    if (!id || !day || !headline) return undefined;
    return { url: antigravity + "changelog/#" + id, title: "Antigravity " + id.slice(4) + " — " + headline,
      day, body: body.replace(/<span class="rn-latest-tag">[^<]*<\/span>/g, "") };
  });
}

function apiUpdates(text) {
  if (!/^# Release notes\s*$/m.test(text)) return [];
  return text.split(/^## /m).slice(1).map(section => {
    const match = /^([^\n{]+?) \{#([\d-]+)\}\s+([\s\S]+)/.exec(section);
    const day = releaseDay(match?.[1]);
    if (!match || !day) return undefined;
    const title = match[3].trim().split("\n")[0].replace(/^[*-]\s+|[*\x60]/g, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
    return { url: studio + "changelog#" + match[2], title: "Gemini API " + day + " — " + cleanText(title, 180),
      day, body: match[3] };
  });
}

// The help index has no publication clock. Monitor the dedicated limits article separately.
function helpIndex(text) {
  return [...text.matchAll(/<a class="article-link" href="([^"]+)">([\s\S]*?)<\/a>/g)].map(([, link, title]) => {
    if (link === "https://gemini.google.com/updates") return null;
    const id = /^\/gemini\/answer\/(\d+)(?:\?|$)/.exec(link)?.[1];
    if (!id || !cleanText(title)) return undefined;
    if (id === limitsId) return null;
    return { url: help + "answer/" + id + "?hl=en", title, body: title };
  });
}

function monitor(text, selector, expected) {
  const body = selector.exec(text)?.[1];
  const title = /<h1\b[^>]*>([^<]+)<\/h1>|^# (.+)$/m.exec(body || "");
  if (!body || !title || !expected.test(body)) return [];
  return [{ title: title[1] || title[2], body }];
}

function incidents(text) {
  return JSON.parse(text).map(item => {
    if (!Array.isArray(item?.affected_products)) return undefined;
    if (!item.affected_products.some(p => /\bGemini\b/i.test(p.title + " " + p.current_title))) return null;
    if (!/^[a-zA-Z0-9]+$/.test(item.id) || item.uri !== "incidents/" + item.id || !item.created) return undefined;
    return { url: cloud + item.uri, title: item.external_desc, published: item.created,
      details: { claims: [{ type: "incident", status: "reported", field: "affected_products",
        conditions: [], scope: ["Google Cloud Gemini"], manualActionRequired: null,
        effectiveFrom: item.begin || null, effectiveTo: item.end || null }] },
      body: JSON.stringify([item.modified, item.status_impact, item.begin, item.end, item.updates]) };
  });
}

function news(text) {
  return parseFeedItems(text).map(item => {
    if (!/^https:\/\/9to5google\.com\/20\d\d\/\d\d\/\d\d\/[\w-]+\/?$/.test(item.link) || !item.publishedAt) return undefined;
    const original = /https:\/\/x\.com\/\w+\/status\/\d+\b/.exec(item.raw)?.[0] || null;
    const reset = /\bAntigravity\b/i.test(item.title) && /\b(?:quota|usage)\b/i.test(item.title) && /\breset(?:s|ting)?\b/i.test(item.title);
    const claims = reset ? [{ type: "quota_reset", status: "reported", field: "title", scope: ["google.antigravity"],
      conditions: [], manualActionRequired: null, effectiveFrom: null, effectiveTo: null }] : [];
    return { url: item.link, title: item.title, published: item.publishedAt, body: item.description,
      details: { original_url: original, original_verified: false, claims } };
  });
}

// GeminiReset's licence covers the tracker, not the reposted social text. Keep
// factual fields only. Its feed clock belongs to the attributed announcement.
function quotaLedger(text) {
  return parseFeedItems(text).map(item => {
    const path = /^https:\/\/www\.geminireset\.net\/(resets\/|promise-|limit-change-)(20\d\d-\d\d-\d\d)(?:-[\w-]+)?\/$/.exec(item.link);
    const original = /https:\/\/x\.com\/\w+\/status\/\d+\b/.exec(item.description)?.[0];
    if (!path || !original || !item.publishedAt) return undefined;
    const kind = { "resets/": "quota reset", "promise-": "quota reset promise", "limit-change-": "quota limit change" }[path[1]];
    const unchanged = /weekly refresh time is unchanged/i.test(item.description);
    const conditions = [];
    if (unchanged) conditions.push("weekly_refresh_unchanged");
    if (path[1] === "promise-") conditions.push("promised_only");
    const claims = [{ type: path[1] === "limit-change-" ? "limit_change" : "quota_reset", status: "reported",
      scope: ["google.antigravity"], field: "feed", conditions, manualActionRequired: null, effectiveFrom: null, effectiveTo: null }];
    const model = /\bGemini\b/i.test(item.title + " " + item.description) ? "Gemini " : "";
    return { url: item.link, title: "Antigravity · " + model + kind + " · " + path[2], body: item.description,
      announcement: item.publishedAt, details: { original_url: original, original_verified: false, reported_kind: kind,
        claims, weekly_refresh_unchanged: unchanged || null } };
  });
}

const definitions = [
  { id: "google-antigravity-changelog", name: "Google Antigravity 版本更新", product: "Antigravity", type: "html",
    url: antigravity + "changelog/", parse: antigravityUpdates, minutes: 90 },
  { id: "google-antigravity-plans", name: "Google Antigravity 方案與額度", product: "Antigravity", type: "html",
    url: antigravity + "plans/", minutes: 180,
    parse: text => monitor(text, /(<h1 id="plans-and-ai-credits">[\s\S]*?)<footer\b/, /baseline quota/i) },
  { id: "google-gemini-api-changelog", name: "Gemini API 版本更新", product: "Gemini API", type: "markdown",
    url: studio + "changelog.md", parse: apiUpdates, minutes: 120 },
  { id: "google-gemini-api-limits", name: "Gemini API 使用限制", product: "Gemini API", type: "markdown",
    url: studio + "rate-limits.md", minutes: 240,
    parse: text => monitor(text, /(^# Rate limits\s+[\s\S]+)/m, /Gemini API/) },
  { id: "google-gemini-help", name: "Gemini Apps 說明目錄", product: "Gemini Apps", type: "html",
    url: help + "?hl=en", parse: helpIndex, minutes: 240 },
  { id: "google-gemini-limits", name: "Gemini Apps 使用限制", product: "Gemini Apps", type: "html",
    url: help + "answer/" + limitsId + "?hl=en", minutes: 180,
    parse: text => monitor(text, /<article\b[^>]*>([\s\S]*?)<\/article>/, /Gemini Apps limits/) },
  { id: "google-cloud-gemini-status", name: "Google Cloud Gemini 服務事件", product: "Google Cloud Gemini", type: "json",
    url: cloud + "incidents.json", parse: incidents, minutes: 20 },
  { id: "antigravity-9to5google", name: "9to5Google Antigravity 報導", product: "Antigravity", type: "rss",
    url: "https://9to5google.com/guides/antigravity/feed/", publisher: "9to5Google", parse: news, minutes: 60 },
  { id: "antigravity-geminireset", name: "GeminiReset.net 額度公告追蹤", product: "Antigravity", type: "rss",
    url: ledger + "feed.xml", terms: ledger + "terms-of-service/", publisher: "GeminiReset.net", parse: quotaLedger, minutes: 60 }
];

function project(def, source, row, now) {
  if (!row) return row;
  const url = row.url || def.url;
  const timestamp = row.published || row.announcement;
  if (timestamp && !/(?:Z|GMT|[+-]\d\d:?\d\d)$/i.test(timestamp)) return undefined;
  const ms = Date.parse(timestamp || (row.day ? row.day + "T00:00:00Z" : now));
  if (!Number.isFinite(ms) || ms > Date.parse(now)) return undefined;
  const title = cleanText(row.title, 1000);
  if (!title) return undefined;
  const observed = new Date(ms).toISOString();
  return createIntelDocument(source, {
    title, externalId: url, canonicalUrl: url, preserveUrlFragment: true, publisher: source.attribution,
    publisherKey: def.publisher ? new URL(url).hostname.replace(/^www\./, "") : "google.com",
    observedAt: now, publishedAt: row.published ? observed : null, fetchedAt: now,
    rawMetadata: {
      source_feed: def.url, product: def.product, evidence_kind: def.publisher ? "secondary" : "official",
      revision_hash: contentHash([title, cleanText(row.body, 0), timestamp].join("\n")),
      timestamp_semantics: row.day ? "publication_day" : row.published ? "published" : row.announcement ? "reported_announcement" : "observed",
      publication_day: row.day || null, time_precision: row.day ? "day" : timestamp ? "second" : "unknown", original_timestamp: timestamp || null,
      ...(row.announcement && { reported_announcement_at: observed }), ...row.details,
      event_eligible: false, evidence_support: false, original_verified: !def.publisher,
      rights: { usage_context: "personal_noncommercial", full_text_stored: false, attribution_required: true,
        source_link_required: true, local_summary_allowed: false, requires_unmodified_display: true, advertising_allowed: false,
        ...(row.announcement && { license_url: "https://creativecommons.org/licenses/by/4.0/" }) }
    }
  }, now);
}

async function run(def, { source, http, now }) {
  const startedAt = now();
  const response = await http.getText(def.url, { conditional: "successful_only", retries: 0, timeoutMs: source.timeoutMs });
  const finishedAt = now();
  if (response.status === 304) return createSourceResult({ source, startedAt, finishedAt, fetches: response,
    counts: { upstream_item_count: null }, completeness: { status: "unknown" }, warnings: ["not_modified_reuses_prior_feed"] });
  if (def.type === "rss" && (!/<rss\b/i.test(response.data) || !/<\/rss>/i.test(response.data))) {
    throw new Error("Invalid Google news feed");
  }
  const rows = def.parse(response.data);
  const items = rows.map(row => project(def, source, row, finishedAt));
  const failed = items.filter(item => item === undefined).length;
  if (failed === items.length) throw new Error("No valid Google source entries: " + source.id);
  const documents = dedupeDocuments(items);
  const archive = { representation: "google_source_metadata", sha256: contentHash(response.data),
    items: documents.map(d => ({ title: d.title, link: d.canonical_url, published: d.published_at,
      revision_hash: d.raw_metadata.revision_hash, original_url: d.raw_metadata.original_url,
      original_verified: d.raw_metadata.original_verified, announcement: d.raw_metadata.reported_announcement_at, day: d.raw_metadata.publication_day, claims: d.raw_metadata.claims })) };
  return createSourceResult({ source, startedAt, finishedAt, documents,
    fetches: { ...response, contentType: "application/json", rawPayload: JSON.stringify(archive), payloadTruncated: false },
    counts: { upstream_item_count: items.length, failed_count: failed, intentionally_skipped_count: items.length - documents.length - failed },
    completeness: { status: failed ? "partial" : "unknown" },
    warnings: [...(failed ? ["invalid_google_entry"] : []), ...(documents.length ? [] : ["no_matching_google_entries"])] });
}

export const googleSources = definitions.map(def => ({
  id: def.id, name: def.name, providerType: def.type, homepage: def.url, docsUrl: def.terms || def.url,
  attribution: def.publisher || "Google", domains: ["technology"], languages: ["en"], countries: [],
  sourceClass: def.parse === quotaLedger ? "news_aggregator" : def.publisher ? "publisher" : "official_feed",
  authorityClass: def.parse === quotaLedger ? "aggregator" : def.publisher ? "professional_media" : "primary_statement",
  documentType: def.publisher ? "news" : "official_statement", cadenceMs: def.minutes * 60000, timeoutMs: 15000,
  policyNote: "Personal non-commercial metadata only. Credit and link required. No full text, third-party quotes or images.",
  allowedContentUsageContexts: ["personal_noncommercial"], catchupMode: "latest_only",
  coverage: { guarantee: "best_effort", capabilities: ["documents.ai." + (def.publisher ? "secondary" :
    def.parse === incidents ? "status" : def.url.includes("changelog") ? "release" : "help")],
    notes: def.product + " only. Latest public listing or document. No account verification." },
  run: context => run(def, context)
}));
