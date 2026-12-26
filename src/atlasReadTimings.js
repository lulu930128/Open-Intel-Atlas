// Keep bounded, process-local diagnostics. Never retain a raw URL, a query,
// an article / company identifier, request contents, headers or the client.
const GROUPS = new Set(["timeline","topics","watches","newsroom", "health", "brief", "stories", "documents", "events", "search",
  "domains", "sources", "macro", "companies", "company-news", "company-disclosures", "company-intelligence", "company-tracking",
  "entities", "changes", "freshness"]);
const SLOW_MS = 500;

export function createReadTimings(now = () => performance.now()) {
  const recent = [];
  let count = 0, slow = 0, peak = null, last = null;
  return {
    track(pathname, response) {
      const group = pathname.split("/", 4)[3];
      const resource = GROUPS.has(group) ? group : "other";
      const start = now();
      const started_at = new Date().toISOString();
      let done = false;
      function record(aborted) {
        if (done) return;
        done = true;
        const ms = Math.max(0, now() - start);
        if (aborted || ms >= SLOW_MS || ["watches","company-disclosures","company-news","newsroom"].includes(resource)) {
          recent.push({resource, started_at, duration_ms: Math.round(ms), aborted,
            status: aborted ? null : response.statusCode, finished_at: new Date().toISOString()});
          if (recent.length > 48) recent.shift();
        }
        if (aborted) return;
        count++;
        if (ms < SLOW_MS) return;
        slow++;
        last = { resource, duration_ms: Math.round(ms), status: response.statusCode, finished_at: new Date().toISOString() };
        if (!peak || last.duration_ms > peak.duration_ms) peak = last;
      }
      response.once("finish", () => record(false));
      response.once("close", () => record(true));
    },
    read() {
      return { completed: count, slow_threshold_ms: SLOW_MS, slow_count: slow, slowest: peak, last_slow: last, recent: recent.slice() };
    }
  };
}
