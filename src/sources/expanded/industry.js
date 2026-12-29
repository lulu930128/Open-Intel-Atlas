import { mitMediaPolicy } from "../news/academicMedia.js";
import { readHeadlineFeed } from "./headlineFeed.js";

// The same MIT story can appear in several topical feeds. Preserve its URL
// and a single publisher key so this is not independent corroboration.
const feeds = [
  ...[
    ["semiconductors", "半導體", 120],
    ["manufacturing", "製造技術", 130],
    ["supply-chains", "供應鏈", 140],
    ["quantum-computing", "量子運算", 150]
  ].map(([slug, label, minutes]) => ({
    id: "mit-" + slug, name: "MIT News " + label, minutes,
    publisher: "MIT News", withCategories: true, key: "news.mit.edu", country: "US",
    homepage: "https://news.mit.edu/", docsUrl: "https://news.mit.edu/terms-of-use",
    feed: "https://news.mit.edu/rss/topic/" + slug, path: /^\/\d{4}\/[a-z0-9-]+$/i,
    sourceClass: "publisher", authorityClass: "primary_statement",
    policy: "MIT News RSS index and publisher categories for personal reading. No story republication. Only MIT-credited RSS covers under CC BY-NC-ND."
  })),
  {
    id: "arm-newsroom", name: "Arm 晶片與運算架構", minutes: 90,
    publisher: "Arm", key: "newsroom.arm.com", country: "GB",
    homepage: "https://newsroom.arm.com/", docsUrl: "https://www.arm.com/company/policies/terms-and-conditions",
    feed: "https://newsroom.arm.com/feed", path: /^\/(?:blog|news)\/[a-z0-9-]+\/?$/i,
    sourceClass: "issuer_newsroom", authorityClass: "primary_statement",
    policy: "Arm newsroom RSS for private reference only. No republication or onward distribution."
  },
  {
    id: "nsf-news", name: "美國國家科學基金會研究動態", minutes: 180,
    publisher: "U.S. National Science Foundation", key: "nsf.gov", country: "US",
    homepage: "https://www.nsf.gov/", docsUrl: "https://www.nsf.gov/policies/digital",
    feed: "https://www.nsf.gov/rss/rss_www_news.xml", path: /^\/news\/[a-z0-9-]+$/i,
    sourceClass: "official_feed", authorityClass: "official",
    policy: "Official NSF news index only. No media, third-party articles or endorsement."
  }
];

export const industrySources = feeds.map(feed => {
  const def = {
    ...feed, kind: "industry", language: "en", section: "technology",
    withAuthor: true, noEvent: true, evidenceKind: feed.authorityClass
  };
  return {
    id: def.id, name: def.name, providerType: "rss", newsSection: def.section,
    sourceClass: def.sourceClass, authorityClass: def.authorityClass,
    documentType: def.authorityClass === "official" ? "official_statement" : "news",
    domains: ["technology"], countries: [def.country], languages: [def.language],
    homepage: def.homepage, docsUrl: def.docsUrl, attribution: def.publisher,
    ...(def.id.startsWith("mit-") && {mediaPolicy:mitMediaPolicy}),
    policyNote: def.policy + " Keep original headline, credit and link. No automatic event confirmation.",
    allowedContentUsageContexts: ["personal_noncommercial"], requiredConfig: [], defaultEnabled: true,
    cadenceMs: def.minutes * 60000, timeoutMs: 15000, catchupMode: "latest_only",
    coverage: {
      guarantee: "best_effort",
      notes: "Latest RSS only. Headline revisions only. Not a paper or factory status register."
    },
    run: context => readHeadlineFeed(def, context)
  };
});
