import { readHeadlineFeed } from "./headlineFeed.js";
import { publisherMediaPolicy } from "../news/feedMedia.js";
import { ministryMedia } from "../news/academicMedia.js";

// One publisher key across editions, including the existing ltn-latest feed.
const yonhap = {
  homepage: "https://www.yna.co.kr/", docsUrl: "https://www.yna.co.kr/rss/index",
  publisher: "연합뉴스", key: "yna.co.kr", country: "KR", language: "ko",
  path: /^\/view\/AKR\d+$/,
  policy: "Personal RSS reading only, including reviewed item images. No republication, redistribution, adaptation or AI use."
};
const ltn = {
  homepage: "https://news.ltn.com.tw/", docsUrl: "https://service.ltn.com.tw/RSS",
  publisher: "自由時報", key: "ltn.com.tw", country: "TW", language: "zh-TW",
  path: /^\/news\/(life|society)\/(breakingnews|paper)\/\d+$/,
  policy: "Personal non-commercial RSS reading with attribution."
};
const feeds = [
  ...[
    ["politics", "政治", 19, "politics"], ["international", "國際", 23, "politics"],
    ["society", "社會", 17, "life"], ["local", "地方", 29, "life"]
  ].map(([slug, label, minutes, section]) => ({
    ...yonhap, id: "yonhap-" + slug, name: "韓聯社" + label, minutes, section,
    feed: yonhap.homepage + "rss/" + slug + ".xml"
  })),
  ...[["life", "生活", 13], ["society", "社會", 17]].map(([slug, label, minutes]) => ({
    ...ltn, id: "ltn-" + slug, name: "自由時報" + label, minutes, section: "life",
    feed: ltn.homepage + "rss/" + slug + ".xml"
  })),
  {
    id: "tw-mol-press", name: "勞動部新聞稿", publisher: "勞動部", key: "mol.gov.tw",
    country: "TW", language: "zh-TW", official: true, section: "politics",
    homepage: "https://www.mol.gov.tw/", docsUrl: "https://www.mol.gov.tw/2578/2582/3271/",
    feed: "https://www.mol.gov.tw/1607/1632/1633/RssList", path: /^\/1607\/1632\/1633\/\d+\/$/,
    policy: "RSS for reading with reviewed official images. Ministry statements do not establish the union's position.",
    minutes: 3600 // RSS channel ttl is expressed in minutes.
  }
];

export const societySources = feeds.map(def => ({
  id: def.id, name: def.name, providerType: "rss", newsSection: def.section,
  mediaPolicy: publisherMediaPolicy(def.id),
  ...(def.id === "tw-mol-press" && ministryMedia),
  sourceClass: def.official ? "official_feed" : "publisher",
  authorityClass: def.official ? "official" : "professional_media",
  documentType: def.official ? "official_statement" : "news",
  domains: def.section === "life" ? [] : ["politics"], countries: def.official ? [def.country] : [],
  languages: [def.language], attribution: def.publisher, homepage: def.homepage, docsUrl: def.docsUrl,
  policyNote: def.policy + " Keep the original headline, credit and link.",
  allowedContentUsageContexts: ["personal_noncommercial"], requiredConfig: [], defaultEnabled: true,
  cadenceMs: def.minutes * 60000, timeoutMs: 12000, catchupMode: "latest_only",
  coverage: { guarantee: "best_effort", notes: "Latest RSS. Headline changes only." },
  // A headline alone cannot confirm that a planned march or strike occurred.
  run: context => readHeadlineFeed({ ...def, kind: "society", noEvent: true }, context)
}));
