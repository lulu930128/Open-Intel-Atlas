export const SEC_HISTORY = "sec-issuer-submissions";
export const US_NEWS = "yahoo-us-stock-news";

// Registration and coverage must resolve a listing to the same source ID.
export const usIssuers = Object.freeze([
  Object.freeze({
    id: "amd-newsroom", company: "ADVANCED MICRO DEVICES INC", symbol: "AMD", cik: "0000002488",
    feed: "https://ir.amd.com/news-events/press-releases/rss", homepage: "https://ir.amd.com/news-events/press-releases"
  }),
  Object.freeze({
    id: "intel-newsroom", company: "INTEL CORP", symbol: "INTC", cik: "0000050863",
    feed: "https://www.intc.com/news-events/press-releases/rss", homepage: "https://www.intc.com/news-events/press-releases"
  }),
  Object.freeze({
    id: "apple-newsroom", company: "Apple Inc.", symbol: "AAPL", cik: "0000320193",
    feed: "https://www.apple.com/newsroom/rss-feed.rss", homepage: "https://www.apple.com/newsroom/"
  }),
  Object.freeze({
    id: "nvidia-newsroom", company: "NVIDIA Corporation", symbol: "NVDA", cik: "0001045810",
    feed: "https://nvidianews.nvidia.com/releases.xml", homepage: "https://nvidianews.nvidia.com/",
    linkedHosts: Object.freeze(["blogs.nvidia.com"])
  })
]);

export function issuerSourceForListing(exchange, symbol) {
  return exchange === "NASDAQ" ? usIssuers.find(issuer => issuer.symbol === symbol)?.id || null : null;
}
