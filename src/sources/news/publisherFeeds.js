import { createSourceResult } from "../../atlasContracts.js";
import { parseFeedItems, readTag } from "../../atlasParsers.js";
import { cleanText, contentHash, toIsoTimestamp } from "../../core/utils.js";
import { createIntelDocument, dedupeDocuments } from "../../documents/normalize.js";
import { cnaLead } from "./cna.js";

const cna = {
  publisher: "中央通訊社", country: "TW", language: "zh-TW", rights: "cna",
  homepage: "https://www.cna.com.tw/", docsUrl: "https://www.cna.com.tw/about/rss.aspx",
  policy: "Personal RSS. Preserve the complete CNA dateline and lead, original title, credit and link."
};
const sources = [
  { ...cna, id: "cna-technology", name: "中央通訊社科技新聞", domain: "technology",
    feed: "https://feeds.feedburner.com/rsscna/technology", minutes: 23 },
  { ...cna, id: "cna-world", name: "中央通訊社國際新聞", domain: "politics",
    feed: "https://feeds.feedburner.com/rsscna/intworld", minutes: 13 },
  { id: "ithome-technology", name: "iThome 科技新聞", domain: "technology", country: "TW", language: "zh-TW",
    publisher: "iThome", homepage: "https://www.ithome.com.tw/", docsUrl: "https://www.ithome.com.tw/terms",
    feed: "https://www.ithome.com.tw/rss.xml", minutes: 19, rights: "headline",
    policy: "Personal RSS headline and link only. Discard rich HTML descriptions, including full articles." },
  { id: "nist-news", name: "NIST 技術與標準", domain: "technology", country: "US", agency: true,
    publisher: "NIST", homepage: "https://www.nist.gov/", docsUrl: "https://www.nist.gov/copyrights-disclaimers",
    feed: "https://www.nist.gov/news-events/news/rss.xml", minutes: 120, rights: "agency",
    policy: "Official NIST news. Credit NIST and available bylines. Exclude third-party material." },
  { id: "nasa-technology", name: "NASA 太空科技", domain: "technology", country: "US", agency: true,
    publisher: "NASA", homepage: "https://www.nasa.gov/", docsUrl: "https://www.nasa.gov/nasa-brand-center/images-and-media/",
    feed: "https://www.nasa.gov/technology/feed/", minutes: 120, rights: "agency",
    policy: "NASA technology updates for factual use with credit. No third-party content, images, branding or endorsement." },
  { id: "linux-foundation-press", name: "Linux Foundation 產業公告", domain: "technology", country: "US", firstParty: true,
    publisher: "The Linux Foundation", homepage: "https://www.linuxfoundation.org/", docsUrl: "https://www.linuxfoundation.org/legal/terms",
    feed: "https://www.linuxfoundation.org/press/rss.xml", minutes: 90, rights: "foundation",
    license: "https://creativecommons.org/licenses/by/3.0/",
    policy: "CC BY 3.0. Only institutional bylines. Attribute The Linux Foundation, link to the original and licence, label adaptations." },
  { id: "nvidia-developer", name: "NVIDIA 開發者技術", domain: "technology", country: "US", firstParty: true,
    publisher: "NVIDIA", publisherKey: "nvidianews.nvidia.com", homepage: "https://developer.nvidia.com/",
    docsUrl: "https://www.nvidia.com/en-us/about-nvidia/rss/", feed: "https://developer.nvidia.com/blog/feed/",
    atom: true, minutes: 60, rights: "headline",
    policy: "Personal, non-commercial developer RSS. Original headline, credit and link only. Same publisher as NVIDIA Newsroom." },
  { id: "voa-world", name: "美國之音國際新聞", domain: "politics", country: "US",
    publisher: "Voice of America", homepage: "https://www.voanews.com/", docsUrl: "https://www.voanews.com/p/5338.html",
    feed: "https://www.voanews.com/api/", minutes: 37, rights: "voa",
    policy: "Only VOA desk bylines from the VOA RSS. No wire-service or third-party material. Credit Voice of America." },
  { id: "uk-fcdo", name: "英國外交部國際動態", domain: "politics", country: "GB", agency: true,
    publisher: "UK FCDO · Crown copyright · OGL v3.0",
    homepage: "https://www.gov.uk/government/organisations/foreign-commonwealth-development-office",
    docsUrl: "https://www.gov.uk/help/terms-conditions",
    feed: "https://www.gov.uk/search/news-and-communications.atom?organisations%5B%5D=foreign-commonwealth-development-office",
    atom: true, minutes: 60, rights: "agency", license: "https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/",
    policy: "Contains public sector information licensed under the Open Government Licence v3.0. Official UK statements, not independent corroboration of third-party claims." }
];

// This reader does not fetch articles, store the complete feed or import any image.
// Explicit item restrictions supersede the site's normal text policy.
const THIRD_PARTY = /(?:©|&(?:copy|#169|#xa9);|\b(?:AFP|AP|Associated Press|Agence France[- ]Presse|Reuters|copyright|all rights reserved|republished|reprinted|syndicated|originally published)\b|<(?:dc:|cc:|dcterms:)?(?:rights|license|copyright|source)\b)/iu;

function articleCredit(def, item) {
  if (def.rights === "cna" || def.rights === "headline") {
    return { summary: def.rights === "cna" ? cnaLead(item) : null, local: false };
  }
  if (THIRD_PARTY.test(item.raw)) return null;
  let author = item.author || null;
  if (def.rights === "voa") {
    author = /^webdesk@voanews\.com \((VOA [\p{L} -]{2,40})\)$/u.exec(author)?.[1];
    if (!author || !item.categories.some(value => /^VOA /.test(value))) return null;
  } else if (def.rights === "foundation") {
    if (!/^[^@\s]+@linuxfoundation\.org \((?:The )?Linux Foundation\)$/i.test(author)) return null;
    author = def.publisher;
  }
  if (author && (author.length > 160 || /[@<>]/.test(author))) return null;
  // Accept only a dedicated teaser, never Atom content or content:encoded.
  // Linux Foundation sends entity-escaped HTML. Decode, then remove markup
  // before storing text, without retaining the image or article body.
  const teaser = readTag(item.raw, def.atom ? "summary" : "description");
  const text = teaser.length <= 4000 ? cleanText(cleanText(teaser, 0), 0) : "";
  const summary = text && text.length <= 420 && !/[<>]/.test(text) ? text : null;
  return { author, summary, local: true };
}

function projectItem(def, source, item, fetchedAt) {
  // Undefined marks feed drift/malformed rows. Null means ineligible by policy.
  const time = toIsoTimestamp(item.publishedAt);
  if (!time || time > fetchedAt || !/(?:Z|GMT|UTC|[+-]\d\d:?\d\d)$/i.test(item.publishedAt)) return undefined;
  // A feed may retain old articles syndicated from other sites. An out-of-
  // window entry is ineligible before its publisher is considered.
  if (Date.parse(fetchedAt) - Date.parse(time) > 7 * 86400000) return null;
  const url = URL.parse(item.link);
  if (!item.title || item.title.length >= 1000 || !url || url.origin !== new URL(def.homepage).origin
      || url.username || url.password || url.search || url.hash || url.pathname === "/") return undefined;
  // CNA sometimes includes /news/afe stories in its technology feed. Preserve
  // the original company-title matcher and canonical owner in cna-finance.
  if (def.rights === "cna" && !/^\/news\/(?!afe\/)[a-z]+\/\d+\.aspx$/i.test(url.pathname)) return null;
  if (def.id === "uk-fcdo" && !/^\/government\/(?:speeches|news)\//.test(url.pathname)) return null;
  const credit = articleCredit(def, item);
  if (!credit) return null;
  const updatedOnly = def.atom && !readTag(item.raw, "published");
  return createIntelDocument(source, {
    externalId: item.link, canonicalUrl: item.link, title: item.title, summary: credit.summary,
    publishedAt: updatedOnly ? null : time, observedAt: time, fetchedAt,
    author: credit.author, publisher: def.publisher,
    publisherKey: def.publisherKey || url.hostname.replace(/^www\./, ""),
    language: def.language || "en", domains: [{ domain: def.domain, confidence: 0.85 }],
    rawMetadata: {
      source_feed: def.feed, publisher_country: def.country, timestamp_semantics: updatedOnly ? "updated" : "published",
      rights: {
        usage_context: "personal_noncommercial", full_text_stored: false, attribution_required: true,
        advertising_allowed: false, source_link_required: true, requires_unmodified_display: !credit.local,
        local_summary_allowed: credit.local, verbatim_lead: def.rights === "cna" && Boolean(credit.summary),
        ...(credit.author && { author: credit.author }), ...(def.license && { license_url: def.license })
      }
    }
  }, fetchedAt);
}

async function readFeed(def, { source, http, now }) {
  const startedAt = now();
  const response = await http.getText(def.feed, { timeoutMs: source.timeoutMs, retries: 0, conditional: "successful_only" });
  const finishedAt = now();
  if (response.status === 304) return createSourceResult({
    source, fetches: response, startedAt, finishedAt, counts: { upstream_item_count: null },
    completeness: { status: "unknown" }, warnings: ["not_modified_reuses_prior_feed"]
  });
  if (!/<(?:rss|feed)\b/i.test(response.data)) throw new Error("Expected newsroom RSS or Atom");
  const items = parseFeedItems(response.data);
  if (!items.length) throw new Error("No parseable newsroom entries");
  const projected = items.slice(0, 40).map(item => projectItem(def, source, item, finishedAt));
  const malformed = projected.filter(item => item === undefined).length;
  if (malformed === projected.length) throw new Error("Newsroom feed has no valid dated publisher links");
  const documents = dedupeDocuments(projected);
  const archive = {
    representation: "publisher_feed_metadata", decoded_feed_sha256: contentHash(response.data),
    items: documents.map(d => ({
      title: d.title, link: d.canonical_url, publishedAt: d.published_at, observedAt: d.observed_at,
      author: d.author, summary: d.summary
    }))
  };
  return createSourceResult({
    source, startedAt, finishedAt, documents,
    fetches: {
      ...response, contentType: "application/json", rawPayload: JSON.stringify(archive), payloadTruncated: false
    },
    counts: {
      upstream_item_count: items.length, processed_item_count: documents.length,
      intentionally_skipped_count: items.length - documents.length - malformed, failed_count: malformed
    },
    warnings: [
      ...(documents.length ? [] : ["no_eligible_newsroom_entries"]),
      ...(malformed ? ["invalid_newsroom_title_url_or_time"] : [])
    ]
  });
}

export const newsroomFeeds = sources.map(def => ({
  id: def.id, name: def.name, providerType: def.atom ? "atom" : "rss",
  sourceClass: def.agency ? "official_feed" : def.firstParty ? "issuer_newsroom" : "publisher",
  authorityClass: def.agency ? "official" : def.firstParty ? "primary_statement" : "professional_media",
  documentType: def.agency ? "official_statement" : "news",
  domains: [def.domain], languages: [def.language || "en"], countries: def.agency ? [def.country] : [],
  homepage: def.homepage, docsUrl: def.docsUrl, attribution: def.publisher, policyNote: def.policy,
  allowedContentUsageContexts: ["personal_noncommercial"], defaultEnabled: true, requiredConfig: [],
  cadenceMs: def.minutes * 60000, timeoutMs: 12000, catchupMode: "latest_only",
  coverage: { guarantee: "best_effort", notes: "Latest feed only. At most 40 items, last seven days, subject to rights." },
  run: context => readFeed(def, context)
}));
