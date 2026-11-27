import assert from "node:assert/strict";
import test from "node:test";
import { createAtlasRuntime } from "../src/atlasServer.js";
import { loadConfig } from "../src/config.js";
import { openAtlasStore } from "../src/atlasStore.js";

test("bounded Yahoo persistence serves runtime requests before the source run finishes", async () => {
  const config = loadConfig({ ATLAS_AUTO_COLLECT: "false", ATLAS_CONTENT_USAGE_CONTEXT: "personal_noncommercial" });
  config.port = 0;
  const store = openAtlasStore(":memory:");
  let firstSaved;
  const firstDocument = new Promise(resolve => { firstSaved = resolve; });
  const upsert = store.upsertDocument.bind(store);
  let saved = 0, requests = 0, active = 0, peak = 0;
  store.upsertDocument = (...args) => {
    const result = upsert(...args);
    if (++saved === 1) firstSaved();
    return result;
  };
  const runtime = createAtlasRuntime({ config, store, http: {
    async getText(url) {
      requests++; active++; peak = Math.max(peak, active);
      try {
        const ticker = new URL(url).searchParams.get("s");
        const xml = `<rss><channel>${Array.from({ length: 20 }, (_, i) => `<item><title>Fixture ${ticker} item ${i}</title><link>https://tw.stock.yahoo.com/news/responsive-${ticker}-${i}</link><pubDate>Sat, 31 Oct 2026 00:00:00 GMT</pubDate></item>`).join("")}</channel></rss>`;
        return { url, status: 200, data: xml, rawPayload: xml, contentType: "application/rss+xml" };
      } finally { active--; }
    }
  } });
  let pending;
  try {
    const address = await runtime.listen();
    pending = runtime.collector.runSource("yahoo-tw-stock-news");
    await firstDocument;
    const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/runtime`, { signal: AbortSignal.timeout(5000) });
    assert.equal(response.status, 200);
    assert.ok(saved < 100, `HTTP response must arrive during persistence; saved=${saved}`);
    assert.equal(store.transactionDepth, 0, "no transaction is held across a yield");
    assert.equal(store.db.prepare("SELECT status FROM source_runs WHERE source_id=? ORDER BY rowid DESC LIMIT 1").get("yahoo-tw-stock-news").status, "running");
    assert.equal((await runtime.collector.runSource("yahoo-tw-stock-news")).reason, "already_running");
    const result = await pending;
    assert.equal(result.status, "success");
    assert.equal(result.document_count, 100);
    assert.equal(saved, 100); assert.equal(requests, 5); assert.equal(peak, 1);
    assert.equal(store.db.prepare("SELECT COUNT(*) count FROM source_target_runs WHERE status='success'").get().count, 5);
    assert.equal(store.db.prepare("SELECT COUNT(*) count FROM document_observations").get().count, 100);
  } finally {
    if (pending) await pending;
    await runtime.close();
  }
});
