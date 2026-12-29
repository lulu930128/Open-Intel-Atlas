import { createSourceResult } from "../../atlasContracts.js";
import { parseFeedItems, readTag } from "../../atlasParsers.js";
import { cleanText, contentHash, toIsoTimestamp } from "../../core/utils.js";
import { createIntelDocument, dedupeDocuments } from "../../documents/normalize.js";
import { cnaLead } from "./cna.js";
import { archivedFeedMedia, feedMedia, publisherMediaPolicy } from "./feedMedia.js";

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
// Only the publisher-advertised RSS/Atom URL. No article HTML, third-party
// mirrors, linked media or body text. Historical slices are best-effort.
const readerFeeds = [
  ["openai-news", "OpenAI", "https://openai.com/news/", "https://openai.com/news/rss.xml", 60,
    {firstParty:true, history:"snapshot"}],
  ["google-research", "Google Research", "https://research.google/blog/", "https://research.google/blog/rss/", 120,
    {firstParty:true}],
  ["google-deepmind", "Google DeepMind", "https://deepmind.google/blog/", "https://deepmind.google/blog/rss.xml", 120,
    {firstParty:true, country:"GB"}],
  ["huggingface-blog", "Hugging Face", "https://huggingface.co/blog", "https://huggingface.co/blog/feed.xml", 60,
    {history:"linked"}],
  ["techcrunch-ai", "TechCrunch", "https://techcrunch.com/category/artificial-intelligence/",
    "https://techcrunch.com/category/artificial-intelligence/feed/", 30, {docsUrl:"https://techcrunch.com/rss-terms-of-use/"}],
  ["verge-ai", "The Verge", "https://www.theverge.com/ai-artificial-intelligence",
    "https://www.theverge.com/rss/ai-artificial-intelligence/index.xml", 30, {atom:true}],
  ["ars-technology", "Ars Technica", "https://arstechnica.com/rss-feeds/",
    "https://feeds.arstechnica.com/arstechnica/technology-lab", 60],
  ["wired-ai", "WIRED", "https://www.wired.com/about/rss-feeds/", "https://www.wired.com/feed/tag/ai/latest/rss", 60]
].map(([id,publisher,homepage,feed,minutes,options]) => ({
  id, name: publisher + (id.endsWith("-ai") ? " AI" : id === "ars-technology" ? " Technology Lab" : id==="openai-news" ? " News" : " Blog"),
  publisher, homepage, docsUrl:homepage, feed, minutes, country:"US", domain:"technology", rights:"headline",
  readerFeed:true, policy:"Personal non-commercial subscription only. Original feed headline, publisher credit and article link. No redistribution.",
  ...options
}));
const sources = [
  ...[
    ["lifehealth", "生活", "life"], ["social", "社會", "life"], ["local", "地方", "life"],
    ["culture", "文化", "culture"], ["sport", "運動", "culture"], ["stars", "娛樂", "culture"]
  ].map(([slug, label, section]) => ({
    ...cna, id: "cna-" + slug, name: "中央通訊社" + label + "新聞", section, general: true,
    feed: "https://feeds.feedburner.com/rsscna/" + slug, minutes: 15
  })),
  { id: "ttv-latest", name: "台視新聞", publisher: "台視新聞", publisherKey: "ttv.com.tw",
    country: "TW", language: "zh-TW", section: "latest", general: true, rights: "headline",
    homepage: "https://news.ttv.com.tw/", docsUrl: "https://ttv.com.tw/group/15/rss/default.asp",
    feed: "https://www.ttv.com.tw/rss/RSSHandler.ashx?d=news", minutes: 60, // channel ttl
    policy: "Personal non-commercial RSS reader only. Original headline, attribution and source link. No redistribution." },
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
    minutes: 30, rights: "headline", policy: "Personal informational use. Preserve headline, attribution, reviewed RSS image and link." },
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
    atom: true, minutes: 60, rights: "headline", readerFeed: true,
    policy: "Personal, non-commercial developer RSS. Original headline, featured image, credit and link. Same publisher as NVIDIA Newsroom." },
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

// This reader keeps reviewed item metadata only. It never fetches images or articles.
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

// Replay the validation decision without retaining untrusted strings, third
// party material, URL components or bylines. Precedence matches projection.
export function publisherDisposition(facts) {
  const reject = reason => ({ outcome:"rejected", reason });
  const skip = reason => ({ outcome:"excluded", reason });
  if (!facts.has_date) return reject("time_missing");
  if (facts.age_ms === null) return reject("time_invalid");
  if (!facts.zoned) return reject("time_zone_missing");
  if (facts.age_ms < 0) return reject("time_future");
  if (!facts.reader_feed && facts.age_ms > 7 * 86400000) return skip("outside_window");
  if (!facts.title_length) return reject("title_missing");
  if (facts.title_length >= 1000) return reject("title_limit");
  if (!facts.has_link) return reject("url_missing");
  if (facts.link_length >= 2000) return reject("url_limit");
  if (!facts.parsed) return reject("url_invalid");
  if (facts.credentials) return reject("url_credentials");
  if (!facts.https) return reject("url_protocol");
  if (!facts.allowed_origin) return reject("url_origin");
  if (facts.unapproved_query) return reject("url_query");
  if (facts.fragment) return reject("url_fragment");
  if (facts.root) return reject("url_root");
  if (facts.invalid_article_path) return reject("url_article_path");
  if (facts.other_edition) return skip("other_edition");
  if (facts.restricted) return skip("rights_policy");
  return null;
}

function reviewedItem(def, item, fetchedAt, audit) {
  const time = toIsoTimestamp(item.publishedAt);
  const url = def.id === "twse-news" && /^\/rwd\/zh\/news\/newsDetail\/[a-z0-9]+$/i.test(item.link)
    ? URL.parse(item.link, def.homepage) : URL.parse(item.link);
  if (url?.protocol === "http:" && ["tw-trade-press", "boj-news"].includes(def.id)) url.protocol = "https:";
  const tradeLink = def.id === "tw-trade-press" && url && /^\/Pages\/Detail\.aspx\?nodeid=40&pid=\d+$/i.test(url.pathname + url.search);
  const linked = url?.protocol === "https:" && !url.port && def.linkedHosts?.includes(url.hostname);
  const facts = {
    ...(def.readerFeed && {reader_feed:true}),
    has_date: Boolean(item.publishedAt), age_ms: time ? Date.parse(fetchedAt)-Date.parse(time) : null,
    zoned: /(?:Z|GMT|UTC|[+-]\d\d:?\d\d)$/i.test(item.publishedAt),
    title_length: item.title?.length || 0, has_link: Boolean(item.link), link_length:item.link?.length || 0,
    parsed: Boolean(url),
    credentials: Boolean(url?.username || url?.password), https: url?.protocol === "https:",
    allowed_origin: Boolean(linked || url?.origin === new URL(def.homepage).origin),
    unapproved_query: Boolean(url?.search && !tradeLink), fragment: Boolean(url?.hash), root: url?.pathname === "/",
    ...(def.id === "ttv-latest" && { invalid_article_path: !/^https:\/\/news\.ttv\.com\.tw\/news\/\d{14}[A-Z0-9]$/.test(item.link) }),
    other_edition: Boolean(url && (
      (def.id === "ltn-latest" && (url.hostname === "ec.ltn.com.tw" || /^\/news\/(world|def)\//.test(url.pathname))) ||
      (def.rights === "cna" && !/^\/news\/(?!afe\/)[a-z]+\/\d+\.aspx$/i.test(url.pathname)) ||
      (def.id === "uk-fcdo" && !/^\/government\/(?:speeches|news)\//.test(url.pathname))))
  };
  let decision = publisherDisposition(facts);
  const credit = decision ? null : articleCredit(def,item);
  if (!decision && !credit) {
    facts.restricted = true;
    decision = publisherDisposition(facts);
  }
  if (decision) {
    Object.assign(audit, decision, { facts });
    return null;
  }
  return {url,credit,time};
}

function projectItem(def, source, item, fetchedAt, matchTitle, audit) {
  const reviewed = reviewedItem(def,item,fetchedAt,audit);
  if (!reviewed) return null;
  const {url,credit,time} = reviewed;
  const updatedOnly = def.atom && !readTag(item.raw, "published");
  return createIntelDocument(source, {
    externalId: item.link, canonicalUrl: url.href, title: item.title, summary: credit.summary,
    media: feedMedia(source, item),
    publishedAt: updatedOnly ? null : time, observedAt: time, fetchedAt,
    author: credit.author, publisher: def.discovery ? "Unknown publisher" : def.publisher,
    publisherKey: def.publisherKey || url.hostname.replace(/^www\./, ""),
    language: def.language || "en", domains: def.general ? [] : [{ domain: def.domain, confidence: 0.85 }],
    rawMetadata: {
      ...(def.readerFeed && {publisher_snapshot:1}),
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

// Only keep the approved feed tuple or a redacted disposition. Never cache
// the XML, article body, byline, foreign URLs or a serialized document.
const itemDigest = item => contentHash(JSON.stringify([item.id,item.link,item.publishedAt,item.title]));
function freezeItems(def,source,items,capturedAt) {
  return items.map(item=>{
    const audit={};
    return reviewedItem(def,item,capturedAt,audit)
      ? {title:item.title,link:item.link,publishedAt:item.publishedAt,
         ...archivedFeedMedia({source_id:source.id,media:feedMedia(source,item)})}
      : {audit:{...audit,item_sha256:itemDigest(item)}};
  });
}

function resumeFeed(def,plan,payload,at) {
  if (def.history!=="snapshot" || !plan?.readerSnapshot) return null;
  if (!payload || contentHash(payload)!==plan.readerSnapshot.digest) throw new Error("Missing or corrupt publisher snapshot");
  const archive=JSON.parse(payload);
  if (archive.representation!=="publisher_feed_metadata" || archive.page!==0 ||
      archive.validation_version!==1 || !Array.isArray(archive.snapshot_items) ||
      archive.snapshot_items.length!==archive.feed_item_count || archive.feed_item_count!==plan.readerSnapshot.total ||
      toIsoTimestamp(archive.evaluated_at)!==archive.evaluated_at || archive.evaluated_at>at)
    throw new Error("Invalid publisher snapshot");
  return archive;
}

function readerPage(def, page, xml, items, frozen) {
  if (!def.history) return {items};
  if (def.history === "snapshot") {
    // Rolling newest-first snapshot. Replay a small overlap as rows shift.
    // The same capture cannot shift. Do not write its ten-row overlap twice.
    const start = page * 90 + (frozen && page ? 10 : 0);
    // Keep live polls small. A history request already received the entire
    // snapshot; consume adjacent slices before asking for that URL again.
    // Page numbers remain in units of 90 for old and rolled-back collectors.
    const pages = page ? 2 : 1;
    const end = (page + pages) * 90 + 10;
    return { items:items.slice(start,end), next:end < items.length ? page+pages : null };
  }
  // Do not follow arbitrary provider URLs. Check self and a strictly
  // contiguous successor against the same official endpoint.
  const links = xml.match(/<atom:link\b[^>]*>/gi) || [];
  const rel = key => links.filter(link=>link.includes('rel="'+key+'"'))
    .map(link=>link.match(/href="([^"]+)"/)?.[1]);
  const self = rel("self"), next = rel("next");
  if (self.length !== 1 || self[0] !== def.feed || next.length > 1 ||
      (next.length && next[0] !== def.feed.split("?")[0]+"?p="+(page+1))) {
    throw new Error("Invalid publisher history link");
  }
  return {items,next:next.length ? page+1 : null};
}

async function readFeed(def, { source, http, now, matchTitle, pendingVideos = [], catchup, refreshSnapshot, readerPayload }) {
  const page = def.history ? catchup?.readerPage ?? 0 : 0;
  if (!Number.isSafeInteger(page) || page<0) throw new Error("Invalid publisher history page");
  if (page && def.history === "linked") def = {...def, feed:def.feed+"?p="+page};
  const startedAt = now();
  const frozen=resumeFeed(def,catchup,readerPayload,startedAt);
  const response = frozen ? {url:def.feed,status:null} : await http.getText(def.feed, { timeoutMs: source.timeoutMs, retries: 0,
    ...((def.id === "ttv-latest" || def.readerFeed) && { redirect:"error" }),
    ...(def.readerFeed && {requireValidator:true}),
    conditional: pendingVideos.length || page || catchup?.readerBootstrap || refreshSnapshot ? false : "successful_only" });
  const finishedAt = frozen?.evaluated_at ?? now();
  if (response.status === 304) return createSourceResult({
    source, fetches: response, startedAt, finishedAt, counts: { upstream_item_count: null },
    completeness: { status: "unknown" }, warnings: ["not_modified_reuses_prior_feed"]
  });
  if (!frozen && !/<(?:rss|feed)\b/i.test(response.data)) throw new Error("Expected newsroom RSS or Atom");
  const all = frozen?.snapshot_items ?? parseFeedItems(response.data);
  if (!frozen && def.readerFeed && (def.atom ? !/<\/feed>\s*$/i.test(response.data) : !/<\/rss>\s*$/i.test(response.data)))
    throw new Error("Incomplete reader feed");
  const {items,next} = readerPage(def,page,response.data,all,frozen);
  const capture = def.history==="snapshot" && catchup?.readerBootstrap && !page && next && !frozen;
  if (!items.length) throw new Error("No parseable newsroom entries");
  if (def.id === "ttv-latest" && (!/<\/rss>\s*$/i.test(response.data) ||
      items.length !== (response.data.match(/<item\b/gi) || []).length)) throw new Error("Incomplete TTV RSS");
  const international = def.id === "yahoo-tw-international";
  const videoKey = item => JSON.stringify([item.link,toIsoTimestamp(item.publishedAt)]);
  const current = international && new Set(items.map(videoKey));
  const replay = international ? pendingVideos.filter(i => videoCandidate(i,finishedAt) &&
    !current.has(videoKey(i))) : [];
  const rows = [...items,...replay];
  const {evidence,limited,retryAfterAt} = international ? await resolveVideoTitles(rows,http,finishedAt) : {};
  const unresolved = [];
  const audit = rows.map(()=>({}));
  const projected = rows.map((item,index) => {
    if (frozen && item.audit) {
      Object.assign(audit[index],item.audit);
      return null;
    }
    const candidate = international && videoCandidate(item,finishedAt);
    const match = candidate && evidence.get(item.link);
    if (!match || candidate.publishedAt!==match.publishedAt) {
      if (candidate) unresolved.push(candidate);
      return projectItem(def,source,item,finishedAt,matchTitle,audit[index]);
    }
    const doc = projectItem(def,source,{...item,title:match.title},finishedAt,matchTitle,audit[index]);
    if (doc) doc.raw_metadata.title_evidence = {kind:"yahoo_video_sitemap",url:match.url,
      sha256:match.sha256, published_at:match.publishedAt, rss_title_missing:true,
      ...(item.originalRawId && {original_raw_id:item.originalRawId})};
    return doc;
  });
  const documents = dedupeDocuments(projected);
  const accepted = new Set(documents);
  const exceptions = [];
  const reasons = new Map();
  const counts = {accepted:documents.length,excluded:0,duplicate:0,rejected:0};
  for (const [index,doc] of projected.entries()) {
    if (accepted.has(doc)) continue;
    const entry = audit[index];
    if (doc) Object.assign(entry,{outcome:"duplicate",reason:"duplicate_document"});
    counts[entry.outcome]++;
    reasons.set(entry.reason,(reasons.get(entry.reason) || 0)+1);
    const item = rows[index];
    exceptions.push({...entry, ordinal:index+1,
      item_sha256:entry.item_sha256 ?? itemDigest(item)});
  }
  const archive = {
    representation: "publisher_feed_metadata", decoded_feed_sha256: frozen?.decoded_feed_sha256 ?? contentHash(response.data),
    ...(capture && {snapshot_items:freezeItems(def,source,all,finishedAt)}),
    ...(frozen && {snapshot_run:catchup.readerSnapshot.run}),
    ...(source.mediaPolicy?.allowed_origins?.includes("feed") && {media_revision:source.mediaPolicy.version}),
    rss_item_count:items.length, replay_count:replay.length, evaluated_at:finishedAt,
    validation_version:1, counts, exceptions, reason_counts:Object.fromEntries(reasons),
    ...(international && {unresolved}),
    ...(def.history && {page,next,feed_item_count:all.length}),
    items: documents.map(d => ({
      ...archivedFeedMedia(d),
      ...(d.raw_metadata?.title_evidence && {titleEvidence:d.raw_metadata.title_evidence}),
      title: d.title, link: d.canonical_url, publishedAt: d.published_at, observedAt: d.observed_at,
      author: d.author, summary: d.summary
    }))
  };
  const result = createSourceResult({
    source, startedAt, finishedAt:now(), documents,
    fetches: {
      ...response, contentType: "application/json", rawPayload: JSON.stringify(archive), payloadTruncated: false,
      // Historical slices of the same URL must not validate unseen live data.
      ...(page && def.history === "snapshot" && {etag:null,lastModified:null})
    },
    counts: {
      upstream_item_count: rows.length, processed_item_count: counts.accepted,
      intentionally_skipped_count: counts.excluded + counts.duplicate, failed_count: counts.rejected
    },
    warnings: [
      ...(frozen ? ["publisher_snapshot_replay"] : []),
      ...(documents.length ? [] : ["no_eligible_newsroom_entries"]),
      ...(unresolved.length ? ["missing_yahoo_video_title:"+unresolved.length] : []),
      ...(limited ? ["yahoo_video_rate_limited"] : []),
      ...(replay.length ? ["replayed_rss_candidates:"+replay.length] : []),
      ...[...reasons].map(([reason,count]) => "newsroom_"+reason+":"+count)
    ]
  });
  if (def.history) result.window_page = {next,
    ...(capture && {snapshot:{digest:result.fetches[0].content_hash,total:all.length}}),
    ...(frozen && {offline:true,...(!page && {snapshot:catchup.readerSnapshot})}),
    ...((capture || frozen) && {rejected:counts.rejected}),
    ...(def.history==="linked" && {digest:contentHash(JSON.stringify(documents.map(d=>d.id).sort()))})
  };
  if (catchup?.readerSeen?.includes(result.window_page?.digest)) throw new Error("Repeated publisher history page");
  if (limited) result.retry_after_at = retryAfterAt || new Date(Date.parse(now())+source.cadenceMs).toISOString();
  if (!frozen && counts.rejected === rows.length && !unresolved.length) {
    throw Object.assign(new Error("Newsroom feed has no valid dated publisher links"), { rejectedFeed:result });
  }
  return result;
}

// Offline, explicitly pinned personal-reader capture. A recovered rejection
// must match the original RSS tuple exactly, including GUID and source time.
// Re-project every row with today's rules. Never deserialize documents.
function replayTtv(def, { source, now, matchTitle }, { payload, sha256, recovered = [] }) {
  const check = valid => { if (!valid) throw new Error("Invalid TTV publisher receipt"); };
  check(typeof payload === "string" && contentHash(payload) === sha256);
  const { url, capturedAt, receipt, ttl } = JSON.parse(payload);
  check(/^https:\/\/www\.ttv\.com\.tw\/rss\/RSSHandler\.ashx\?d=news(?:&t=[ACP])?$/.test(url)
    && ttl === String(def.minutes) && typeof capturedAt === "string" && toIsoTimestamp(capturedAt) === capturedAt && capturedAt <= now()
    && receipt.representation === "publisher_feed_metadata" && receipt.validation_version === 1
    && receipt.evaluated_at === capturedAt && /^[a-f0-9]{64}$/.test(receipt.decoded_feed_sha256)
    && receipt.replay_count === 0 && receipt.rss_item_count === receipt.items.length + receipt.exceptions.length
    && receipt.exceptions.length === recovered.length && receipt.items.length === receipt.counts.accepted);
  const rows = receipt.items.map(({title,link,publishedAt}) => ({title,link,publishedAt}));
  for (const [i,entry] of receipt.exceptions.entries()) {
    const {id,link,publishedAt,title} = recovered[i];
    check(entry.outcome === "rejected" && entry.reason === "url_article_path" &&
      publisherDisposition(entry.facts)?.reason === entry.reason &&
      contentHash(JSON.stringify([id,link,publishedAt,title])) === entry.item_sha256 &&
      entry.ordinal >= 1 && entry.ordinal <= rows.length+1);
    rows.splice(entry.ordinal-1,0,{link,title,publishedAt});
  }
  const documents = rows.map(item => {
    check(typeof item.title === "string" && item.title === cleanText(item.title,1000)
      && typeof item.link === "string" && typeof item.publishedAt === "string");
    const doc = projectItem({...def,feed:url},source,item,capturedAt,matchTitle,{});
    check(doc && doc.canonical_url === item.link && doc.title === item.title);
    return doc;
  });
  check(documents.length && dedupeDocuments(documents).length === documents.length);
  const metadata = { representation:"publisher_feed_metadata", decoded_feed_sha256:receipt.decoded_feed_sha256,
    captured_at:capturedAt, receipt_sha256:sha256, replay_count:documents.length,
    recovered_sha256:receipt.exceptions.map(item=>item.item_sha256),
    items:documents.map(d=>({title:d.title,link:d.canonical_url,publishedAt:d.published_at})) };
  // The pipeline keys raw records by the underlying capture. The collector
  // independently times and labels the offline run, with no HTTP exchange.
  return createSourceResult({ source, documents, startedAt:capturedAt, finishedAt:capturedAt,
    fetches:{url,status:null,contentType:"application/json",rawPayload:JSON.stringify(metadata)},
    completeness:{status:"unknown"}, warnings:["publisher_archive_replay","history_unverified"] });
}

const publisherDefinition = def => ({
  id: def.id, name: def.name, providerType: def.atom ? "atom" : "rss",
  sourceClass: def.discovery ? "news_aggregator" : def.agency ? "official_feed" : def.firstParty ? "issuer_newsroom" : "publisher",
  authorityClass: def.discovery ? "aggregator" : def.agency ? "official" : def.firstParty ? "primary_statement" : "professional_media",
  documentType: def.agency ? "official_statement" : "news",
  domains: def.general ? [] : [def.domain],
  languages: [def.language || "en"], countries: def.agency ? [def.country] : [],
  homepage: def.homepage, docsUrl: def.docsUrl, attribution: def.publisher, policyNote: def.policy,
  mediaPolicy: publisherMediaPolicy(def.id),
  allowedContentUsageContexts: ["personal_noncommercial"], defaultEnabled: def.defaultEnabled ?? true, requiredConfig: [],
  cadenceMs: def.minutes * 60000, timeoutMs: 12000, catchupMode: def.history ? "provider_history" : "latest_only",
  ...(def.history && {readerHistory:true,readerSnapshot:def.history==="snapshot"}),
  ...(def.id === "ttv-latest" && { minimumPollMs:def.minutes*60000,
    replayPublisher: (context, input) => replayTtv(def,context,input) }),
  newsSection: def.section || def.domain,
  matchPublisherTitle: def.language === "zh-TW" && !def.agency,
  coverage: { guarantee: "best_effort", notes: def.readerFeed
    ? def.history ? "Rolling feed with incremental historical slices. No completeness guarantee." : "Available publisher feed only."
    : "Latest feed only. Last seven days, subject to rights.",
    ...(def.language === "zh-TW" && !def.agency && { capabilities: ["company.news"], markets: ["TWSE", "TPEX"] }) },
  run: context => readFeed(def, context)
});
export const newsroomFeeds = sources.map(publisherDefinition);
export const aiReaderFeeds = readerFeeds.map(publisherDefinition);
