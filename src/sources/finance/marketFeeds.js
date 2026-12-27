import { createHash } from "node:crypto";
import { createSourceResult } from "../../atlasContracts.js";
import { parseFeedItems } from "../../atlasParsers.js";
import { createIntelDocument, dedupeDocuments } from "../../documents/normalize.js";
import { cnaFinanceLead } from "../news/cna.js";
import { archivedFeedMedia, feedMedia, publisherMediaPolicy } from "../news/feedMedia.js";

const fed = {
  publisher: "Federal Reserve Board", country: "US", language: "en", official: true,
  homepage: "https://www.federalreserve.gov/", docsUrl: "https://www.federalreserve.gov/feeds/feeds.htm"
};
const definitions = [
  { ...fed, id: "fed-board-press", name: "Federal Reserve Board press releases", feed: "https://www.federalreserve.gov/feeds/press_all.xml" },
  { ...fed, id: "fed-board-speeches", name: "Federal Reserve Board speeches", feed: "https://www.federalreserve.gov/feeds/speeches.xml" },
  { id: "cna-finance", name: "中央通訊社財經新聞", publisher: "中央通訊社", language: "zh-TW", country: "TW",
    homepage: "https://www.cna.com.tw/", docsUrl: "https://www.cna.com.tw/about/rss.aspx", feed: "https://feeds.feedburner.com/rsscna/finance" },
  { id: "bbc-business", name: "BBC Business", publisher: "BBC News", language: "en", country: "GB",
    homepage: "https://www.bbc.com/business", docsUrl: "https://www.bbc.co.uk/usingthebbc/terms/", feed: "https://feeds.bbci.co.uk/news/business/rss.xml" }
];

export const marketFeeds = definitions.map(def => ({
  matchPublisherTitle: def.id === "cna-finance", newsSection: "finance",
  id: def.id, name: def.name, providerType: "rss", sourceClass: def.official ? "official_feed" : "publisher",
  authorityClass: def.official ? "official" : "professional_media", documentType: def.official ? "official_statement" : "news",
  domains: ["finance"], languages: [def.language], countries: def.official ? [def.country] : [],
  homepage: def.homepage, docsUrl: def.docsUrl, attribution: def.publisher,
  mediaPolicy: publisherMediaPolicy(def.id),
  policyNote: "Publisher feed metadata, original title and link. Publisher location is separate from article subject.",
  allowedContentUsageContexts: def.official ? [] : ["personal_noncommercial"],
  cadenceMs: 5 * 60 * 1000, timeoutMs: 12000, catchupMode: "latest_only",
  ...(def.id === "cna-finance" && { coverage: { capabilities: ["company.news"], markets: ["TWSE", "TPEX"], guarantee: "best_effort" } }),
  async run({ source, http, now, matchTitle }) {
    const startedAt = now();
    const response = await http.getText(def.feed, { timeoutMs: source.timeoutMs });
    const fetchedAt = now();
    if (response.status === 304) return createSourceResult({source, fetches: response, startedAt, finishedAt: fetchedAt,
      counts: {upstream_item_count: null, processed_item_count: 0}, completeness: {status: "unknown"},
      warnings: ["not_modified_reuses_prior_feed"]});
    if (!/<(?:rss|rdf:RDF|feed)\b/i.test(response.data)) throw new Error("Publisher did not return RSS/Atom");
    const items = parseFeedItems(response.data);
    const valid = items.filter(item => item.title && /^https?:\/\//i.test(item.link));
    const projected = valid.map(item => createIntelDocument(source, {
      media: feedMedia(source, item),
      externalId: item.id || item.link, canonicalUrl: item.link, title: item.title, publishedAt: item.publishedAt,
      fetchedAt, publisher: def.publisher, publisherKey: new URL(def.homepage).hostname.replace(/^www\./, ""),
      language: def.language, domains: [{domain: "finance", confidence: 0.9}],
      tags: item.categories, rawMetadata: { publisher_country: def.country, source_feed: def.feed,
        ...(def.id === "cna-finance" && {
          ...(matchTitle && { entity_hints: matchTitle(item.title) }),
          rights: { usage_context: "personal_noncommercial", full_text_stored: false, attribution_required: true,
            advertising_allowed: false, source_link_required: true, requires_unmodified_display: true,
            local_summary_allowed: false, ...cnaFinanceLead(item) }
        }) }
    }, fetchedAt));
    const documents = dedupeDocuments(projected);
    const archive = def.official ? response : {...response, contentType:"application/json",payloadTruncated:false,
      rawPayload:JSON.stringify({representation:"publisher_feed_metadata",decoded_feed_sha256:createHash("sha256").update(response.data).digest("hex"),
        items:valid.map(({id,title,link,publishedAt},index)=>({id,title,link,publishedAt,...archivedFeedMedia(projected[index])}))})};
    return createSourceResult({source, fetches: archive, documents, startedAt, finishedAt: fetchedAt,
      counts: {upstream_item_count: items.length, processed_item_count: valid.length, intentionally_skipped_count: items.length-valid.length},
      warnings: valid.length !== items.length ? ["missing_publisher_title_or_link"] : []});
  }
}));
