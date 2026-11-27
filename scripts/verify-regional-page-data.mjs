import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
const [base, path] = process.argv.slice(2);
if (!base || !path || !["127.0.0.1", "localhost", "[::1]"].includes(new URL(base).hostname)) {
  throw new Error("Usage: node scripts/verify-regional-page-data.mjs <loopback base URL> <matching SQLite copy path>");
}
const db = new DatabaseSync(path, { readOnly: true });
db.exec("PRAGMA query_only=ON");
const json = async (path) => { const response = await fetch(`${base}${path}`); assert.equal(response.status, 200, path); return response.json(); };
const before = await json("/api/v1/health");
const summaries = [];
for (const [presentation, region] of [["global", null], ["taiwan_focus", "TW"], ["japan_focus", "JP"], ["east_asia", "EAST_ASIA"]]) {
  for (const kind of ["events", "stories"]) {
    let cursor;
    const ids = [];
    let pages = 0;
    do {
      const query = new URLSearchParams({ presentation, limit: "200" });
      if (cursor) query.set("cursor", cursor);
      const page = await json(`/api/v1/${kind}?${query}`);
      ids.push(...page.data.map((item) => item.id));
      cursor = page.pagination.next_cursor;
      assert.ok(++pages < 20, "bounded page traversal");
    } while (cursor);
    const alias = kind === "events" ? "e" : "s";
    const time = kind === "events" ? "last_updated_at" : "last_seen_at";
    const relation = kind === "events"
      ? "SELECT 1 FROM event_regional_relevance rr WHERE rr.event_id=e.id AND rr.region_code=? AND rr.score>0"
      : "SELECT 1 FROM event_stories es JOIN event_regional_relevance rr ON rr.event_id=es.event_id WHERE es.story_id=s.id AND rr.region_code=? AND rr.score>0";
    const expected = db.prepare(`SELECT ${alias}.id FROM ${kind} ${alias} ${region ? `WHERE EXISTS (${relation})` : ""} ORDER BY ${time} DESC,id DESC`).all(...(region ? [region] : [])).map((row) => row.id);
    assert.deepEqual(ids, expected);
    assert.equal(new Set(ids).size, ids.length);
    summaries.push({ presentation, kind, rows: ids.length, pages, sql_parity: true });
  }
}
const companies = [];
for (const locator of ["TWSE/2330", "TPEX/6488"]) {
  const news = await json(`/api/v1/stocks/${locator}/news?limit=50`);
  const ids = [];
  let cursor;
  do {
    const page = await json(`/api/v1/stocks/${locator}/news?limit=10${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    ids.push(...page.data.map((item) => item.id));
    cursor = page.pagination.next_cursor;
  } while (cursor);
  assert.deepEqual(ids, news.data.map((item) => item.id));
  assert.ok(news.data.every((item) => item.source_attribution && item.rights?.usage_context === "personal_noncommercial"));
  companies.push({ locator, count: ids.length, status: news.coverage.status, ids });
}
for (const q of ["2330", "台積電"]) {
  const result = await json(`/api/v1/companies?q=${encodeURIComponent(q)}&limit=8`);
  assert.ok(result.data.some((company) => company.securities.some((security) => security.exchange === "TWSE" && security.ticker === "2330")));
}
const after = await json("/api/v1/health");
assert.deepEqual(after.storage, before.storage);
assert.equal(after.scheduler.enabled, false);
const future = db.prepare("SELECT id,title,last_updated_at FROM events WHERE last_updated_at > ? ORDER BY last_updated_at DESC LIMIT 3").all(new Date().toISOString());
db.close();
console.log(JSON.stringify({ ok: true, summaries, companies, read_only_parity: true, existing_future_event_timestamps: future }, null, 2));
