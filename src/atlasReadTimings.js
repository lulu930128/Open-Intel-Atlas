// Keep bounded, process-local diagnostics. Never retain a raw URL, a query,
// an article / company identifier, request contents, headers or the client.
const GROUPS = new Set(["timeline","topics","watches","newsroom", "health", "brief", "stories", "documents", "events", "search",
  "domains", "sources", "macro", "companies", "company-news", "company-disclosures", "company-intelligence", "company-tracking",
  "entities", "changes", "freshness"]);
const SLOW_MS = 500;

export function createReadTimings(now = () => performance.now()) {
  let count = 0, slow = 0, peak = null, last = null;
  return {
    track(pathname, response) {
      const group = pathname.split("/", 4)[3];
      const resource = GROUPS.has(group) ? group : "other";
      const start = now();
      response.once("finish", () => {
        count++;
        const ms = Math.max(0, now() - start);
        if (ms < SLOW_MS) return;
        slow++;
        last = { resource, duration_ms: Math.round(ms), status: response.statusCode, finished_at: new Date().toISOString() };
        if (!peak || last.duration_ms > peak.duration_ms) peak = last;
      });
    },
    read() {
      return { completed: count, slow_threshold_ms: SLOW_MS, slow_count: slow, slowest: peak, last_slow: last };
    }
  };
}
