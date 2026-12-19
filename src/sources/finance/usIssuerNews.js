import { createHash } from "node:crypto";
import { parseFeedItems } from "../../atlasParsers.js";
import { createSourceResult } from "../../atlasContracts.js";
import { createIntelDocument, dedupeDocuments } from "../../documents/normalize.js";

const issuers = [
  { id: "apple-newsroom", company: "Apple Inc.", symbol: "AAPL", cik: "0000320193", feed: "https://www.apple.com/newsroom/rss-feed.rss", homepage: "https://www.apple.com/newsroom/" },
  { id: "nvidia-newsroom", company: "NVIDIA Corporation", symbol: "NVDA", cik: "0001045810", feed: "https://nvidianews.nvidia.com/releases.xml", homepage: "https://nvidianews.nvidia.com/", linkedHosts:["blogs.nvidia.com"] }
];

export function issuerSourceForListing(exchange, symbol) {
  return exchange === "NASDAQ" ? issuers.find(issuer => issuer.symbol === symbol)?.id || null : null;
}

export const usIssuerNews = issuers.map(issuer => issuerFeed(issuer));

export const taiwanIssuerNews = [
  { id: "mediatek-newsroom", company: "聯發科技股份有限公司", symbol: "2454", exchange: "TWSE", businessNumber: "84149961",
    feed: "https://www.mediatek.com/press-room/rss.xml", homepage: "https://www.mediatek.com/press-room" },
  { id: "globalwafers-newsroom", company: "環球晶圓股份有限公司", symbol: "6488", exchange: "TPEX", businessNumber: "28113286",
    feed: "https://www.sas-globalwafers.com/feed/", homepage: "https://www.sas-globalwafers.com/", language: "zh-TW" }
].map(issuer => issuerFeed(issuer));

function issuerFeed(issuer) {
  const { exchange = "NASDAQ", language = "en" } = issuer;
  const country = issuer.businessNumber ? "TW" : "US";
  return {
  id: issuer.id, name: issuer.company + " newsroom", providerType: "rss", sourceClass: "issuer_newsroom",
  authorityClass: "official", documentType: "news", domains: ["finance"], languages: [language], countries: [country],
  homepage: issuer.homepage, docsUrl: issuer.feed, attribution: issuer.company,
  cadenceMs: country === "TW" ? 3600000 : 300000, timeoutMs: 15000, catchupMode: "latest_only",
  ...(issuer.businessNumber && { issuerListing: { exchange, symbol: issuer.symbol, companyId: "company:tw:" + issuer.businessNumber } }),
  policyNote: "Issuer-origin news. Link and headline only. The release archive stores feed metadata and a digest of the decoded feed.",
  allowedContentUsageContexts: ["personal_noncommercial"],
  coverage: {capabilities:["company.news"], markets:[exchange], guarantee:"best_effort", recoverability:"latest_only"},
  async run({source,http,now}) {
    const startedAt = now();
    const fetch = await http.getText(issuer.feed, {timeoutMs: source.timeoutMs,conditional:"successful_only"});
    const finishedAt = now();
    if (fetch.status === 304) return createSourceResult({source,fetches:fetch,startedAt,finishedAt,
      counts:{upstream_item_count:null},completeness:{status:"unknown"},warnings:["not_modified_reuses_prior_feed"]});
    if (!/<(?:rss|feed)\b/i.test(fetch.data)) throw new Error("Expected issuer RSS or Atom");
    const items = parseFeedItems(fetch.data);
    const valid = items.filter(item => {
      if (!item.title || !URL.canParse(item.link)) return false;
      const url = new URL(item.link);
      return url.protocol === "https:" && !url.username && !url.password && !url.port
        && [new URL(issuer.homepage).hostname,...(issuer.linkedHosts || [])].includes(url.hostname);
    });
    if (items.length && !valid.length) throw new Error("No issuer-owned article links in feed");
    const companyId = "company:sec:"+issuer.cik;
    const securityId = "security:nasdaq:"+issuer.symbol;
    const ticker = {namespace:"ticker",authority:exchange,scope:exchange,value:issuer.symbol};
    const entities = issuer.businessNumber ? [] : [
      {id:companyId,entity_type:"company",canonical_name:issuer.company,country_code:"US",master_authority:"official",
        identifiers:[{namespace:"cik",authority:"SEC",scope:"US",value:issuer.cik}],metadata:{website:issuer.homepage}},
      {id:securityId,entity_type:"security",canonical_name:issuer.company+" "+issuer.symbol,country_code:"US",master_authority:"official",
        identifiers:[ticker],metadata:{exchange:"NASDAQ",ticker:issuer.symbol,issuer_entity_id:companyId}}
    ];
    const documents = dedupeDocuments(valid.map(item => createIntelDocument(source,{
      externalId:item.id || item.link,canonicalUrl:item.link,title:item.title,publishedAt:item.publishedAt,
      fetchedAt:finishedAt,publisher:issuer.company,publisherKey:new URL(issuer.homepage).hostname,
      language,domains:[{domain:"finance",confidence:1}],eventTypeCandidate:"finance.corporate",
      location:{label:issuer.company,countryCode:country,precision:"issuer",confidence:1},
      rawMetadata:{news_kind:new URL(item.link).hostname === "blogs.nvidia.com" ? "issuer_blog" : "issuer_press_release",exchange,ticker:issuer.symbol,
        entity_hints:[{name:issuer.company,role:"issuer",identifier:ticker,confidence:1}],
        rights:{usage_context:"personal_noncommercial",full_text_stored:false,attribution_required:true,
          advertising_allowed:false,source_link_required:true,requires_unmodified_display:true}}
    },finishedAt)));
    const archive = {representation:"issuer_feed_metadata",decoded_feed_sha256:createHash("sha256").update(fetch.data).digest("hex"),
      issuer:{cik:issuer.cik,business_number:issuer.businessNumber,exchange,symbol:issuer.symbol},items:valid.map(({id,title,link,publishedAt})=>({id,title,link,publishedAt}))};
    return createSourceResult({source,startedAt,finishedAt,entities,documents,
      relations:issuer.businessNumber ? [] : [{from_entity_id:companyId,to_entity_id:securityId,relation_type:"listed_as",confidence:1,method:"issuer_listing"}],
      fetches:{...fetch,contentType:"application/json",rawPayload:JSON.stringify(archive),payloadTruncated:false},
      counts:{upstream_item_count:items.length,processed_item_count:documents.length,intentionally_skipped_count:valid.length-documents.length,
        failed_count:items.length-valid.length}});
  }
  };
}
