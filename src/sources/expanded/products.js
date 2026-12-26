import timers from "node:timers/promises";
import { createSourceResult } from "../../atlasContracts.js";
import { parseFeedItems } from "../../atlasParsers.js";
import { cleanText, contentHash, toIsoTimestamp } from "../../core/utils.js";
import { createIntelDocument, dedupeDocuments } from "../../documents/normalize.js";
import { offerTerms, reportedResets } from "./usage.js";

const openai = { publisher: "OpenAI", key: "openai.com", product: "ChatGPT" };
const claude = { publisher: "Anthropic", key: "anthropic.com", product: "Claude" };
const definitions = [
  { ...openai, id: "openai-changelog", name: "ChatGPT & Codex changelog", minutes: 60, kind: "release",
    homepage: "https://learn.chatgpt.com/docs/changelog", link: /^https:\/\/(?:developers\.openai\.com\/codex|learn\.chatgpt\.com\/docs)\/changelog\/?#.+/,
    url: "https://learn.chatgpt.com/docs/changelog/rss.xml" },
  { ...claude, id: "claude-changelog", name: "Claude changelog", minutes: 60, kind: "release",
    homepage: "https://claude.com/changelog", link: /^https:\/\/claude\.com\/changelog\/[\w-]+/,
    url: "https://claude.com/changelog/rss.xml" },
  ...[openai, claude].map(org => {
    const host = org === openai ? "status.openai.com" : "status.claude.com";
    return { ...org, product: org.publisher, id: host.split(".")[1] + "-status", name: org.publisher + " service status",
      minutes: 15, kind: "status", homepage: "https://" + host, url: "https://" + host + "/history.rss",
      link: new RegExp("^https://" + host.replaceAll(".", "\\.") + "/+incidents/[\\w-]+") };
  }),
  { publisher: "Retro AI Tracker", key: "retroaitracker.com", id: "retro-ai-resets", name: "Retro AI Tracker · Codex & Claude",
    minutes: 20, kind: "secondary", homepage: "https://retroaitracker.com/resets", url: "https://retroaitracker.com/resets/rss.xml",
    link: /^https:\/\/retroaitracker\.com\/(?:codex|claude)-resets\/[\w-]+/ },
  { ...openai, id: "openai-usage-docs", name: "ChatGPT & Codex · plans and usage", minutes: 90, kind: "help",
    homepage: "https://learn.chatgpt.com/docs/", url: "https://learn.chatgpt.com/llms.txt", markdown: true },
  { ...openai, enabled: false, id: "openai-usage-help", name: "OpenAI Help · Codex & ChatGPT usage", minutes: 90, kind: "help",
    homepage: "https://help.openai.com/en/", url: "https://help.openai.com/en/collections/20001766-usage-limits-credits-and-resets",
    other: "https://help.openai.com/en/collections/3742473-chatgpt" },
  { ...claude, id: "claude-usage-help", name: "Claude Help · usage & promotions", minutes: 60, kind: "help",
    homepage: "https://support.claude.com/en/", url: "https://support.claude.com/llms.txt", markdown: true }
];

const rights = { usage_context: "personal_noncommercial", full_text_stored: false, attribution_required: true,
  advertising_allowed: false, source_link_required: true, requires_unmodified_display: true, local_summary_allowed: false };

function project(def, source, input, observedAt, metadata, revisionText) {
  // Verification covers the issuer's dated offer, never a particular account.
  // A general FAQ, an incident headline or a restated social post is not a trigger.
  const announcement = def.kind === "help" && metadata.claims?.find(c =>
    c.status === "announced" && c.effectiveFrom && c.effectiveTo && c.effectiveFrom < c.effectiveTo);
  const cancelled = def.kind === "help" && metadata.claims?.some(c => c.status === "withdrawn");
  return createIntelDocument(source, {
    eventKey: announcement || cancelled ? "usage-offer:" + def.key + ":" + input.externalId : null,
    eventTypeCandidate: announcement?.type,
    ...input, publisher: def.publisher, publisherKey: def.key, observedAt, preserveUrlFragment: true,
    rawMetadata: {
      rights, event_eligible: Boolean(announcement), evidence_support: Boolean(announcement),
      original_verified: def.kind !== "secondary", product: def.product,
      evidence_kind: def.kind === "secondary" ? "secondary" : "official",
      ...(cancelled && { provider_status: "cancelled", withdrawn: true }),
      revision_hash: contentHash(input.title + "\n" + revisionText), ...metadata
    }
  }, observedAt);
}

function archive(response, documents, links) {
  if (response.status === 304) return response;
  const payload = {
    representation: "product_metadata", decoded_sha256: contentHash(response.data), links,
    items: documents.map(d => ({ title: d.title, url: d.canonical_url, published_at: d.published_at,
      revision_hash: d.raw_metadata.revision_hash, original_url: d.raw_metadata.original_url,
      original_verified: d.raw_metadata.original_verified, claims: d.raw_metadata.claims }))
  };
  return { ...response, rawPayload: JSON.stringify(payload), contentType: "application/json", payloadTruncated: false };
}

async function runFeed(def, { source, http, now }) {
  const startedAt = now();
  const response = await http.getText(def.url, { timeoutMs: source.timeoutMs, retries: 0, conditional: "successful_only" });
  const finishedAt = now();
  if (response.status === 304) return createSourceResult({ source, startedAt, finishedAt, fetches: response,
    counts: { upstream_item_count: null }, completeness: { status: "unknown" }, warnings: ["not_modified"] });
  const items = parseFeedItems(response.data);
  if (!/<rss\b/i.test(response.data) || !/<\/rss>/i.test(response.data) || !items.length || items.length !== (response.data.match(/<item\b/gi) || []).length) throw new Error("Invalid product RSS");
  let failed = 0;
  const projected = [];
  for (const item of items) {
    const publishedAt = /(?:GMT|UTC|[+-]\d{4}|Z)$/i.test(item.publishedAt) && toIsoTimestamp(item.publishedAt);
    if (!item.title || !publishedAt || !def.link.test(item.link) || Date.parse(publishedAt) > Date.parse(finishedAt) + 300000) {
      failed++;
      continue;
    }
    const metadata = { time_precision: "second", raw_fetch_index: 0, source_timestamp: item.publishedAt };
    if (def.kind === "secondary") {
      metadata.product = item.link.includes("/codex-resets/") ? "Codex" : "Claude";
      metadata.original_url = item.description.match(/https:\/\/x\.com\/\w+\/status\/\d+\b/i)?.[0] || null;
      metadata.reported_announcement_at = metadata.original_url ? publishedAt : null;
      metadata.claims = /\breset\b/i.test(item.title) ? reportedResets(item.description, metadata.original_url ? publishedAt : null).map(c => ({ ...c,
        scope: [metadata.product === "Codex" ? "openai.codex" : "anthropic.claude"] })) : [];
    } else if (def.kind === "status") {
      metadata.service_state = cleanText(item.description).match(/\b(Resolved|Monitoring|Identified|Investigating|Degraded)\b/i)?.[1] || null;
      metadata.claims = [{ type: "incident", status: "reported", field: "feed", scope: [],
        conditions: metadata.service_state ? ["service_state=" + metadata.service_state] : [],
        effectiveFrom: null, effectiveTo: null, manualActionRequired: null }];
    } else if (def.key === openai.key) {
      metadata.product = /\bcodex\b/i.test(item.title) ? "Codex" : /\bchatgpt\b/i.test(item.title) ? "ChatGPT" : "OpenAI";
    }
    projected.push(project(def, source, { title: item.title, url: item.link, publishedAt }, finishedAt, metadata,
      cleanText(item.raw, Infinity)));
  }
  const documents = dedupeDocuments(projected);
  if (!documents.length) throw new Error("No valid dated product links");
  return createSourceResult({ source, startedAt, finishedAt, documents, fetches: archive(response, documents),
    counts: { upstream_item_count: items.length, failed_count: failed,
      intentionally_skipped_count: items.length - documents.length - failed },
    completeness: { status: failed ? "partial" : "unknown" },
    warnings: failed ? ["invalid_product_feed_item"] : [] });
}

const usage = /usage|reset|promo|limit|credit|offer|holiday|quota|allowance|discount|trial|bonus|pricing/i;
function discover(def, html, index) {
  const links = [];
  if (def.markdown) {
    const pattern = def.key === claude.key ? /^articles\/\d+-[\w-]+\.md$/ : /^(?:[\w-]+\/)*[\w-]+\.md$/;
    for (const [, title, url] of html.matchAll(/^[-*] \[([^\n]+?)\]\((https:\/\/[^\s)]+\.md)\)/gm)) {
      if (!url.startsWith(def.homepage) || !pattern.test(url.slice(def.homepage.length))) continue;
      if (usage.test(title) && !/usage policy|analytics|offer zero data|offer linked billing|usage reporting/i.test(title)) links.push(url);
    }
  } else {
    for (const [, path] of html.matchAll(/href="(\/en\/articles\/\d+[-\w]*)"/g)) {
      if (!index || usage.test(path)) links.push(new URL(path, def.homepage).href);
    }
  }
  const valid = links.filter(url => typeof url === "string" && url.startsWith(def.homepage) &&
    (def.markdown || /^articles\/\d+(?:-[\w-]+)?$/.test(url.slice(def.homepage.length))));
  if (!valid.length) throw new Error("Missing usage article links");
  return [...new Set(valid)];
}

function parseHelp(def, source, response, link, observedAt, rawIndex) {
  const html = response.data;
  const id = link.match(/\/articles\/(\d+)/)?.[1];
  if (def.markdown) {
    const title = cleanText(html.match(/^# ([^\n]+)/)?.[1]);
    const body = cleanText(html.slice(html.indexOf("\n")), Infinity);
    if (!title || !body || /<html\b/i.test(html)) throw new Error("Unexpected Markdown article");
    const url = link.slice(0, -3);
    return project(def, source, { externalId: id || url, title, url }, observedAt, {
      product: def.key === openai.key && /codex/i.test(title) ? "Codex" : def.product,
      raw_fetch_index: rawIndex, time_precision: "unknown", claims: offerTerms(body)
    }, body);
  }
  const title = cleanText(html.match(/<title\b[^>]*>([^<]+)<\/title>/i)?.[1]?.split(" | ")[0]);
  const article = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[1];
  const section = article?.split(/<div class="[^"]*\barticle-content\b[^"]*">/)[1];
  const body = cleanText(section, Infinity);
  if (!title || !body || !html.includes('rel="canonical" href="' + def.homepage + "articles/" + id + "-")) {
    throw new Error("Unexpected help article");
  }
  const modified = html.match(/"dateModified":"([^"]+Z)"/)?.[1];
  return project(def, source, { externalId: id, title, url: link }, observedAt, {
    product: def.key === openai.key && /codex/i.test(title) ? "Codex" : def.product,
    raw_fetch_index: rawIndex, time_precision: "unknown", modified_at: toIsoTimestamp(modified),
    claims: offerTerms(body)
  }, body);
}

async function runHelp(def, { source, http, now }) {
  const startedAt = now();
  const fetches = [], urls = new Set(), documents = [], warnings = [];
  let failed = 0;
  let attempts = 0;
  const read = async (url, conditional) => {
    if (attempts++) await timers.setTimeout(1050);
    return http.getText(url, { timeoutMs: source.timeoutMs, retries: 0, conditional });
  };
  // Always re-read the index. A 304 there says nothing about the article bodies.
  for (const [i, index] of [def.url, def.other].filter(Boolean).entries()) {
    const response = await read(index, false);
    const links = discover(def, response.data, i);
    for (const url of links) urls.add(url);
    fetches.push(archive(response, [], links));
  }
  // Replay the entire discovered set after interruption. Only successful runs
  // may supply per-URL validators, and a failed parse must never advance one.
  for (const url of urls) {
    let response;
    try {
      response = await read(url, "successful_only");
      const article = response.status === 304 ? null : parseHelp(def, source, response, url, now(), fetches.length);
      if (article) documents.push(article);
      fetches.push(archive(response, article ? [article] : []));
    } catch (error) {
      if (error.status === 429 || error.retryAfterAt) throw error;
      if (response) fetches.push(archive(response, []));
      failed++;
      warnings.push("usage_article_failed:" + url.split("/").pop().split("-")[0]);
    }
  }
  if (failed === urls.size) throw new Error("No valid usage articles");
  const unique = dedupeDocuments(documents);
  return createSourceResult({ source, startedAt, finishedAt: now(), fetches, documents: unique, warnings,
    completeness: { status: failed ? "partial" : "unknown" },
    counts: { upstream_item_count: urls.size, failed_count: failed,
      intentionally_skipped_count: urls.size - failed - unique.length } });
}

export const productSources = definitions.map(def => ({
  id: def.id, name: def.name, providerType: def.markdown ? "markdown" : def.kind === "help" ? "html" : "rss",
  sourceClass: def.kind === "secondary" ? "aggregator" : def.kind === "help" ? "official_site" : "official_feed",
  authorityClass: def.kind === "secondary" ? "aggregator" : "official",
  documentType: def.kind === "secondary" ? "news" : "official_statement",
  domains: ["technology"], languages: ["en"], countries: [], homepage: def.homepage,
  docsUrl: def.url, attribution: def.publisher, allowedContentUsageContexts: ["personal_noncommercial"],
  defaultEnabled: def.enabled !== false, requiredConfig: [], cadenceMs: def.minutes * 60000, timeoutMs: 12000, catchupMode: "latest_only",
  policyNote: def.enabled === false ? "Disabled until explicit automated Help Center access permission is confirmed." : "Private reading. Attributed links, titles, factual fields and hashes only. No full text, model use or republication.",
  coverage: { guarantee: "best_effort", capabilities: ["documents.ai." + def.kind],
    notes: def.kind === "secondary" ? "Indirect reset reports only. X and account state unverified."
      : def.kind === "help" ? "Selected usage articles and revisions. No historic completeness."
        : "Current RSS listing. No historic completeness." },
  run: context => def.kind === "help" ? runHelp(def, context) : runFeed(def, context)
}));
