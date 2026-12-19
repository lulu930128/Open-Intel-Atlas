export const SEC_HISTORY = "sec-issuer-submissions";
export const US_NEWS = "yahoo-us-stock-news";

// Registration and coverage must resolve a listing to the same source ID.
export const usIssuers = Object.freeze([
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
