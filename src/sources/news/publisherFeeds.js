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
const ltn = {
  publisher: "自由時報", publisherKey: "ltn.com.tw", country: "TW", language: "zh-TW",
  rights: "headline", homepage: "https://news.ltn.com.tw/", docsUrl: "https://service.ltn.com.tw/RSS",
  policy: "Personal non-commercial RSS. Preserve the original headline, link and attribution."
};
const yahoo = {
  publisher: "Yahoo股市", publisherKey: "unknown", country: "TW", language: "zh-TW", domain: "finance",
  rights: "headline", homepage: "https://tw.stock.yahoo.com/", docsUrl: "https://tw.stock.yahoo.com/rss-help",
  minutes: 5, discovery: true, linkedHosts: ["tw.news.yahoo.com"],
  policy: "Personal non-commercial RSS. Unmodified headline and link, credit Yahoo股市. Discovery only, original publisher unknown."
};
const sources = [
  ...[
    ["lifehealth", "生活", "life"], ["social", "社會", "life"], ["local", "地方", "life"],
    ["culture", "文化", "culture"], ["sport", "運動", "culture"], ["stars", "娛樂", "culture"]
  ].map(([slug, label, section]) => ({
    ...cna, id: "cna-" + slug, name: "中央通訊社" + label + "新聞", section, general: true,
    feed: "https://feeds.feedburner.com/rsscna/" + slug, minutes: 15
  })),
  { ...ltn, id: "ltn-latest", name: "自由時報即時新聞", section: "latest", general: true,
    linkedHosts: ["talk", "sports", "health", "ent", "estate", "art", "auto", "3c", "features", "playing", "food", "istyle", "ec", "stock"].map(h => h + ".ltn.com.tw"),
    feed: "https://news.ltn.com.tw/rss/all.xml", minutes: 5 },
  { ...ltn, id: "ltn-world", name: "自由時報國際新聞", domain: "politics",
    feed: "https://news.ltn.com.tw/rss/world.xml", minutes: 10 },
  { ...ltn, id: "ltn-defense", name: "自由時報軍武新聞", domain: "politics",
    feed: "https://news.ltn.com.tw/rss/def.xml", minutes: 15 },
  { ...yahoo, id: "yahoo-tw-latest", name: "Yahoo股市最新新聞", feed: "https://tw.stock.yahoo.com/rss?category=news" },
  { ...yahoo, id: "yahoo-tw-market", name: "Yahoo股市台股動態", feed: "https://tw.stock.yahoo.com/rss?category=tw-market" },
  { ...yahoo, id: "yahoo-tw-international", name: "Yahoo股市國際財經", feed: "https://tw.stock.yahoo.com/rss?category=intl-markets" },
  { ...cna, id: "cna-politics", name: "中央通訊社政治新聞", domain: "politics",
    feed: "https://feeds.feedburner.com/rsscna/politics", minutes: 11 },
  { ...cna, id: "cna-mainland", name: "中央通訊社兩岸新聞", domain: "politics",
    feed: "https://feeds.feedburner.com/rsscna/mainland", minutes: 17 },
  { id: "ltn-finance", name: "自由財經", domain: "finance", country: "TW", language: "zh-TW",
    publisher: "自由時報・自由財經", publisherKey: "ltn.com.tw", homepage: "https://ec.ltn.com.tw/",
    docsUrl: "https://service.ltn.com.tw/RSS", feed: "https://news.ltn.com.tw/rss/business.xml",
    minutes: 5, rights: "headline", policy: "Personal non-commercial RSS. Original headline, publisher credit and link only." },
  { id: "twse-news", name: "臺灣證券交易所新聞", domain: "finance", country: "TW", language: "zh-TW",
    agency: true, publisher: "臺灣證券交易所", homepage: "https://www.twse.com.tw/",
    docsUrl: "https://www.twse.com.tw/zh/terms/rss.html", feed: "https://www.twse.com.tw/rwd/zh/news/feed?type=rss",
    minutes: 10, rights: "headline", policy: "Exchange news for personal reading only. Separate from listed issuer disclosures." },
  { id: "tw-trade-press", name: "經濟部國際貿易署新聞稿", domain: "finance", country: "TW", language: "zh-TW",
    agency: true, publisher: "經濟部國際貿易署", homepage: "https://www.trade.gov.tw/",
    docsUrl: "https://www.trade.gov.tw/RSS.aspx", feed: "https://www.trade.gov.tw/RSS/List.aspx?nodeID=40",
    minutes: 30, rights: "headline", policy: "Agency press headlines and links. Not a complete export control register." },
  { id: "boj-news", name: "日本銀行最新消息", domain: "finance", country: "JP", agency: true,
    publisher: "Bank of Japan", homepage: "https://www.boj.or.jp/en/", docsUrl: "https://www.boj.or.jp/en/tips.htm",
    feed: "https://www.boj.or.jp/en/rss/whatsnew.xml", minutes: 5, rights: "headline",
    policy: "Official headline and link. Includes research and operational notices, not just policy decisions." },
  { id: "ecb-press", name: "歐洲央行新聞與演講", domain: "finance", country: "EU", agency: true,
    publisher: "European Central Bank", homepage: "https://www.ecb.europa.eu/",
    docsUrl: "https://www.ecb.europa.eu/home/html/rss.en.html", feed: "https://www.ecb.europa.eu/rss/press.html",
    minutes: 5, rights: "headline", policy: "ECB press, speech and interview headlines with original links." },
  { id: "samsung-semiconductors", name: "Samsung 半導體新聞室", domain: "technology", country: "KR", firstParty: true,
    publisher: "Samsung Electronics", homepage: "https://news.samsung.com/global/",
    docsUrl: "https://news.samsung.com/global/terms", feed: "https://news.samsung.com/global/category/products/semiconductors/feed",
    minutes: 30, rights: "headline", policy: "Personal informational use. Original headline and link only." },
  { id: "sk-hynix-newsroom", name: "SK hynix 新聞室", domain: "technology", country: "KR", firstParty: true,
    publisher: "SK hynix", homepage: "https://news.skhynix.com/en/", docsUrl: "https://news.skhynix.com/en/terms-of-use/",
    feed: "https://news.skhynix.com/en/feed/", minutes: 30, rights: "headline", defaultEnabled: false,
    policy: "Disabled pending explicit permission for automated RSS access and retention. Headline and link only." },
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

function projectItem(def, source, item, fetchedAt, matchTitle) {
  // Undefined marks feed drift/malformed rows. Null means ineligible by policy.
  const time = toIsoTimestamp(item.publishedAt);
  if (!time || time > fetchedAt || !/(?:Z|GMT|UTC|[+-]\d\d:?\d\d)$/i.test(item.publishedAt)) return undefined;
  // A feed may retain old articles syndicated from other sites. An out-of-
  // window entry is ineligible before its publisher is considered.
  if (Date.parse(fetchedAt) - Date.parse(time) > 7 * 86400000) return null;
  const url = def.id === "twse-news" && /^\/rwd\/zh\/news\/newsDetail\/[a-z0-9]+$/i.test(item.link)
    ? URL.parse(item.link, def.homepage) : URL.parse(item.link);
  if (url?.protocol === "http:" && ["tw-trade-press", "boj-news"].includes(def.id)) url.protocol = "https:";
  const tradeLink = def.id === "tw-trade-press" && url && /^\/Pages\/Detail\.aspx\?nodeid=40&pid=\d+$/i.test(url.pathname + url.search);
  const linked = url?.protocol === "https:" && !url.port && def.linkedHosts?.includes(url.hostname);
  if (!item.title || item.title.length >= 1000 || !url || (!linked && url.origin !== new URL(def.homepage).origin)
      || url.username || url.password || (url.search && !tradeLink) || url.hash || url.pathname === "/") return undefined;
  // Leave finance, international and military URLs to the dedicated editions.
  if (def.id === "ltn-latest" && (url.hostname === "ec.ltn.com.tw" || /^\/news\/(world|def)\//.test(url.pathname))) return null;
  // CNA sometimes includes /news/afe stories in its technology feed. Preserve
  // the original company-title matcher and canonical owner in cna-finance.
  if (def.rights === "cna" && !/^\/news\/(?!afe\/)[a-z]+\/\d+\.aspx$/i.test(url.pathname)) return null;
  if (def.id === "uk-fcdo" && !/^\/government\/(?:speeches|news)\//.test(url.pathname)) return null;
  const credit = articleCredit(def, item);
  if (!credit) return null;
  const updatedOnly = def.atom && !readTag(item.raw, "published");
  return createIntelDocument(source, {
    externalId: item.link, canonicalUrl: url.href, title: item.title, summary: credit.summary,
    publishedAt: updatedOnly ? null : time, observedAt: time, fetchedAt,
    author: credit.author, publisher: def.discovery ? "Unknown publisher" : def.publisher,
    publisherKey: def.publisherKey || url.hostname.replace(/^www\./, ""),
    language: def.language || "en", domains: def.general ? [] : [{ domain: def.domain, confidence: 0.85 }],
    rawMetadata: {
      source_feed: def.feed, publisher_country: def.country, timestamp_semantics: updatedOnly ? "updated" : "published",
      ...(def.general && { domain_hints: [], event_eligible: false, evidence_support: false }),
      ...(def.discovery && { discovery_provider: "Yahoo Taiwan Stock", discovery_source_id: source.id,
        event_eligible: false, evidence_support: false, discovered_url: url.href }),
      ...(matchTitle && { entity_hints: matchTitle(item.title) }),
      rights: {
        usage_context: "personal_noncommercial", full_text_stored: false, attribution_required: true,
        advertising_allowed: false, source_link_required: true, requires_unmodified_display: !credit.local,
        local_summary_allowed: credit.local, verbatim_lead: def.rights === "cna" && Boolean(credit.summary),
        ...(credit.author && { author: credit.author }), ...(def.license && { license_url: def.license })
      }
    }
  }, fetchedAt);
}

// A blank title in the international RSS is sometimes a Yahoo video.
// The RSS alone defines membership. Neither the URL slug nor the teaser
// supplies a title. Only match a unique video in Yahoo's UTC day index.
function videoCandidate(item, at) {
  const date = toIsoTimestamp(item.publishedAt);
  if (item.title || !date || date > at || Date.parse(at)-Date.parse(date)>7*86400000 ||
      !/(?:Z|GMT|UTC|[+-]\d\d:?\d\d)$/i.test(item.publishedAt) ||
      !/^https:\/\/tw\.news\.yahoo\.com\/[A-Za-z0-9%_.~-]+-\d{9}\.html$/.test(item.link)) return null;
  return {link:item.link, publishedAt:date};
}

async function resolveVideoTitles(rows, http, at) {
  const groups = new Map(), evidence = new Map();
  for (const item of rows) {
    const c = videoCandidate(item,at);
    if (!c) continue;
    const day = c.publishedAt.slice(0,10);
    if (!groups.has(day)) groups.set(day,new Map());
    groups.get(day).set(c.link,c.publishedAt);
  }
  for (const [day, expected] of groups) {
    const url = "https://tw.news.yahoo.com/video-sitemap-" + day + ".xml";
    let index;
    try {
      index = await http.getText(url,{timeoutMs:6000,retries:0,conditional:false,redirect:"error"});
    } catch (error) {
      // A limited request must stop further I/O and reach scheduler backoff.
      if (error.status === 429 || error.retryAfterAt) {
        return {evidence, limited:true, retryAfterAt:error.retryAfterAt};
      }
      continue;
    }
    if (index.status!==200 || index.url!==url || !/<urlset\b[^>]*\bxmlns:video=["']http:\/\/www.google.com\/schemas\/sitemap-video\/1\.1["']/i.test(index.data)
        || !/<\/urlset>\s*$/i.test(index.data)) continue;
    const seen = new Set(), sha256 = contentHash(index.data);
    for (const [,block] of index.data.matchAll(/<url>([\s\S]*?)<\/url>/gi)) {
      const link = readTag(block,"loc");
      if (!expected.has(link)) continue;
      if (seen.has(link)) { evidence.delete(link); continue; }
      seen.add(link);
      const title = cleanText(readTag(block,"video:title"),1000);
      const stamp = readTag(block,"video:publication_date");
      if (!title || title.length>=1000 || (block.match(/<video:video>/gi)||[]).length!==1 ||
          (block.match(/<video:title>/gi)||[]).length!==1 || (block.match(/<loc>/gi)||[]).length!==1 ||
          (block.match(/<video:publication_date>/gi)||[]).length!==1 ||
          !/(?:Z|[+-]\d\d:\d\d)$/i.test(stamp) || toIsoTimestamp(stamp)!==expected.get(link)) continue;
      evidence.set(link,{title, url, sha256, publishedAt:expected.get(link)});
    }
  }
  return {evidence};
}

async function readFeed(def, { source, http, now, matchTitle, pendingVideos = [] }) {
  const startedAt = now();
  const response = await http.getText(def.feed, { timeoutMs: source.timeoutMs, retries: 0, conditional: pendingVideos.length ? false : "successful_only" });
  const finishedAt = now();
  if (response.status === 304) return createSourceResult({
    source, fetches: response, startedAt, finishedAt, counts: { upstream_item_count: null },
    completeness: { status: "unknown" }, warnings: ["not_modified_reuses_prior_feed"]
  });
  if (!/<(?:rss|feed)\b/i.test(response.data)) throw new Error("Expected newsroom RSS or Atom");
  const items = parseFeedItems(response.data);
  if (!items.length) throw new Error("No parseable newsroom entries");
  const selected = items.slice(0, def.discovery ? 50 : 40);
  const international = def.id === "yahoo-tw-international";
  const replay = international ? pendingVideos.filter(i => videoCandidate(i,finishedAt) &&
    !selected.some(item => item.link===i.link && toIsoTimestamp(item.publishedAt)===i.publishedAt)) : [];
  const rows = [...selected,...replay];
  const {evidence,limited,retryAfterAt} = international ? await resolveVideoTitles(rows,http,finishedAt) : {};
  const unresolved = [];
  const projected = rows.map(item => {
    const candidate = international && videoCandidate(item,finishedAt);
    const match = candidate && evidence.get(item.link);
    if (!match || candidate.publishedAt!==match.publishedAt) {
      if (candidate) unresolved.push(candidate);
      return projectItem(def,source,item,finishedAt,matchTitle);
    }
    const doc = projectItem(def,source,{...item,title:match.title},finishedAt,matchTitle);
    if (doc) doc.raw_metadata.title_evidence = {kind:"yahoo_video_sitemap",url:match.url,
      sha256:match.sha256, published_at:match.publishedAt, rss_title_missing:true,
      ...(item.originalRawId && {original_raw_id:item.originalRawId})};
    return doc;
  });
  const malformed = projected.filter(item => item === undefined).length;
  if (malformed === projected.length && !unresolved.length) throw new Error("Newsroom feed has no valid dated publisher links");
  const documents = dedupeDocuments(projected);
  const archive = {
    representation: "publisher_feed_metadata", decoded_feed_sha256: contentHash(response.data),
    ...(international && {unresolved, rss_item_count:items.length, replay_count:replay.length}),
    items: documents.map(d => ({
      ...(d.raw_metadata?.title_evidence && {titleEvidence:d.raw_metadata.title_evidence}),
      title: d.title, link: d.canonical_url, publishedAt: d.published_at, observedAt: d.observed_at,
      author: d.author, summary: d.summary
    }))
  };
  const result = createSourceResult({
    source, startedAt, finishedAt:now(), documents,
    fetches: {
      ...response, contentType: "application/json", rawPayload: JSON.stringify(archive), payloadTruncated: false
    },
    counts: {
      upstream_item_count: items.length+replay.length, processed_item_count: documents.length,
      intentionally_skipped_count: items.length+replay.length - documents.length - malformed, failed_count: malformed
    },
    warnings: [
      ...(documents.length ? [] : ["no_eligible_newsroom_entries"]),
      ...(unresolved.length ? ["missing_yahoo_video_title:"+unresolved.length] : []),
      ...(limited ? ["yahoo_video_rate_limited"] : []),
      ...(replay.length ? ["replayed_rss_candidates:"+replay.length] : []),
      ...(malformed ? ["invalid_newsroom_title_url_or_time"] : [])
    ]
  });
  if (limited) result.retry_after_at = retryAfterAt || new Date(Date.parse(now())+source.cadenceMs).toISOString();
  return result;
}

export const newsroomFeeds = sources.map(def => ({
  id: def.id, name: def.name, providerType: def.atom ? "atom" : "rss",
  sourceClass: def.discovery ? "news_aggregator" : def.agency ? "official_feed" : def.firstParty ? "issuer_newsroom" : "publisher",
  authorityClass: def.discovery ? "aggregator" : def.agency ? "official" : def.firstParty ? "primary_statement" : "professional_media",
  documentType: def.agency ? "official_statement" : "news",
  domains: def.general ? [] : [def.domain],
  languages: [def.language || "en"], countries: def.agency ? [def.country] : [],
  homepage: def.homepage, docsUrl: def.docsUrl, attribution: def.publisher, policyNote: def.policy,
  allowedContentUsageContexts: ["personal_noncommercial"], defaultEnabled: def.defaultEnabled ?? true, requiredConfig: [],
  cadenceMs: def.minutes * 60000, timeoutMs: 12000, catchupMode: "latest_only",
  newsSection: def.section || def.domain,
  matchPublisherTitle: def.language === "zh-TW" && !def.agency,
  coverage: { guarantee: "best_effort", notes: "Latest feed only. Last seven days, subject to rights.",
    ...(def.language === "zh-TW" && !def.agency && { capabilities: ["company.news"], markets: ["TWSE", "TPEX"] }) },
  run: context => readFeed(def, context)
}));
