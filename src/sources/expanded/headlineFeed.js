import { createSourceResult } from "../../atlasContracts.js";
import { parseFeedItems, readTag } from "../../atlasParsers.js";
import { archivedFeedMedia, feedMedia } from "../news/feedMedia.js";
import { contentHash, toIsoTimestamp } from "../../core/utils.js";
import { createIntelDocument, dedupeDocuments } from "../../documents/normalize.js";

export async function readHeadlineFeed(def, { source, http, now }) {
  const kind = def.kind || "headline";
  const origin = new URL(def.homepage).origin;
  const startedAt = now();
  const response = await http.getText(def.feed, {
    timeoutMs: source.timeoutMs, retries: 0, conditional: "successful_only"
  });
  const finishedAt = now();
  if (response.status === 304) return createSourceResult({
    source, startedAt, finishedAt, fetches: response, counts: { upstream_item_count: null },
    completeness: { status: "unknown" }, warnings: ["not_modified_reuses_prior_feed"]
  });
  const xml = response.data;
  const items = parseFeedItems(xml);
  if (!/<rss\b[^>]*>\s*<channel\b/i.test(xml) || !/<\/channel>\s*<\/rss>\s*$/i.test(xml) ||
      !items.length || items.length !== (xml.match(/<item\b/gi) || []).length) {
    throw new Error("Invalid " + kind + " RSS structure or missing items");
  }
  const rows = [];
  let failed = 0;
  for (const item of items) {
    const link = URL.parse(item.link);
    const rawTime = readTag(item.raw, "pubDate");
    const publishedAt = toIsoTimestamp(rawTime);
    if (!link || link.origin !== origin || link.username || link.password ||
        !def.path.test(link.pathname) || link.search || link.hash || !item.title || item.title.length >= 1000 ||
        !/(?:GMT|UTC|[+-]\d{4})$/i.test(rawTime) || !publishedAt || publishedAt > finishedAt) {
      failed++;
      continue;
    }
    const author = def.withAuthor ? item.author : null;
    if (author && (author.length > 160 || /[@<>]/.test(author))) continue;
    const tags = def.withCategories ? [...new Set(item.categories.filter(label =>
      label && label.length <= 100 && !/[@<>]|https?:/i.test(label)))].sort() : [];
    rows.push(createIntelDocument(source, {
      tags,
      media: feedMedia(source, item),
      externalId: link.href, canonicalUrl: link.href, title: item.title,
      // A headline can change without a new pubDate. Keep the observation clock distinct.
      publishedAt, observedAt: finishedAt, fetchedAt: finishedAt,
      author, publisher: def.publisher, publisherKey: def.key, language: def.language,
      rawMetadata: {
        ...(def.withCategories && { revision_hash: contentHash(JSON.stringify([item.title, author, tags])) }),
        source_feed: def.feed, publisher_country: def.country, timestamp_semantics: "published",
        source_timestamp: rawTime, evidence_kind: def.evidenceKind || (def.official ? "official" : "secondary"),
        ...(def.section === "life" && { domain_hints: [] }),
        ...((def.noEvent || def.section === "life") && { event_eligible: false, evidence_support: false }),
        rights: {
          usage_context: "personal_noncommercial", attribution_required: true, source_link_required: true,
          advertising_allowed: false, full_text_stored: false, requires_unmodified_display: true,
          local_summary_allowed: false, ...(author && { author })
        }
      }
    }, finishedAt));
  }
  if (failed === items.length) throw new Error("No valid " + kind + " RSS headlines, publisher links or timestamps");
  const documents = dedupeDocuments(rows);
  // XML can contain complete articles and media. Even the raw archive is metadata only.
  const archive = {
    representation: "publisher_feed_metadata", decoded_feed_sha256: contentHash(xml),
    ...(source.mediaPolicy?.allowed_origins?.includes("feed") && {media_revision:source.mediaPolicy.version}),
    items: documents.map(d => ({ title: d.title, link: d.canonical_url, publishedAt: d.published_at,
      ...archivedFeedMedia(d),
      source_timestamp: d.raw_metadata.source_timestamp, ...(def.withCategories && { categories: d.raw_metadata.tags }), ...(d.author && { author: d.author }) }))
  };
  return createSourceResult({
    source, startedAt, finishedAt, documents,
    fetches: { ...response, contentType: "application/json", rawPayload: JSON.stringify(archive), payloadTruncated: false },
    counts: {
      upstream_item_count: items.length, processed_item_count: documents.length, failed_count: failed,
      intentionally_skipped_count: items.length - documents.length - failed
    },
    completeness: { status: failed ? "partial" : "unknown" },
    warnings: [...(failed ? ["invalid_" + kind + "_title_url_or_time"] : []),
      ...(documents.length ? [] : ["no_eligible_" + kind + "_entries"])]
  });
}
