import test from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.js";
import { createAtlasRuntime } from "../src/atlasServer.js";
import { SEC_HISTORY, US_NEWS } from "../src/sources/finance/usStockTargets.js";

test("US issuer sources bind exact listings, replay 90 days, isolate failures and require headline evidence", async t => {
  const config = loadConfig({ ATLAS_AUTO_COLLECT: "false", ATLAS_US_STOCK_TARGETS: "NYSE:TEST,NASDAQ:TEST",
    ATLAS_CONTENT_USAGE_CONTEXT: "personal_noncommercial", SEC_USER_AGENT: "Atlas test@fixture.test" });
  assert.equal(loadConfig({ SEC_USER_AGENT: "test contact@example.com" }).providers.secUserAgent, null);
  config.dbPath = ":memory:";
  const now = "2026-12-12T00:00:00.000Z";
  const fields = ["cik", "name", "ticker", "exchange"];
  const master = { fields, data: [[123, "Example Inc", "TEST", "NYSE"], [123, "Example Inc", "TEST-B", "NYSE"]] };
  const records = Array.from({ length: 43 }, (_, i) => ({
    accessionNumber: "0000000123-26-" + String(i).padStart(6, "0"), acceptanceDateTime: i === 42 ? "2026-05-10T12:00:00Z" : "2026-12-01T12:00:00Z",
    form: i === 1 ? "10-Q/A" : "10-Q", filingDate: "2026-12-01", reportDate: "2026-09-30"
  }));
  const recent = Object.fromEntries(Object.keys(records[0]).map(k => [k, records.map(row => row[k])]));
  const history = { cik: "0000000123", name: "Example Inc", tickers: ["TEST"], filings: { recent, files: [] } };
  const http = {
    async getJson(url) {
      const data = url.includes("company_tickers") ? master : history;
      return { url, status: 200, data, rawPayload: JSON.stringify(data) };
    },
    async getText(url) {
      const items = ["Example reports revenue", "Unrelated issuer"].map((title, i) =>
        "<item><title>" + title + "</title><pubDate>Fri, 11 Dec 2026 23:00:00 GMT</pubDate><link>https://finance.yahoo.com/news/" + i + "</link></item>");
      const data = "<rss><channel>" + items.join("") + "</channel></rss>";
      return { url, status: 200, data, rawPayload: data };
    }
  };
  const rt = createAtlasRuntime({ config, http, clock: () => new Date(now) });
  t.after(() => rt.close());
  const run = id => rt.collector.runSource(id);
  const stock = { exchange: "NYSE", symbol: "TEST", limit: 50 };
  assert.equal((await run("sec-company-tickers")).status, "success");
  assert.equal(rt.store.listSourceTargets(SEC_HISTORY).length, 1);
  assert.equal(rt.store.resolveStockNewsIdentity("NYSE", "TEST.B").stock.company_id, "company:sec:0000000123");
  assert.equal((await run(SEC_HISTORY)).processed_item_count, 42);
  const disclosures = rt.capabilities.companyDisclosures(stock);
  assert.equal(disclosures.data.length, 42);
  assert.equal(disclosures.data.filter(d => d.filing.amendment).length, 1);
  const filings = rt.capabilities.companyDisclosures({ ...stock, view: "filings", limit: 2 });
  assert.equal(filings.data.length, 2);
  assert.ok(filings.data.every(row => row.filing.accession));
  const changes = rt.capabilities.companyDisclosures({ ...stock, view: "changes" });
  assert.equal(changes.coverage.time_basis, "first_seen_at");
  assert.equal(changes.data.filter(row => row.change_kind === "amendment_or_correction").length, 1);
  assert.ok(filings.pagination.next_cursor);
  assert.throws(() => rt.capabilities.companyDisclosures({ ...stock, view: "changes", cursor: filings.pagination.next_cursor }));
  assert.equal((await run(US_NEWS)).processed_item_count, 1);
  const news = rt.capabilities.companyNewsStock(stock);
  assert.equal(news.data.length, 1);
  const brief = rt.capabilities.companyIntelligence(stock);
  assert.equal(brief.coverage.status, "partial");
  assert.equal(brief.data.find(s => s.section === "news_groups").items[0].originals[0].id, news.data[0].id);
  assert.equal(brief.data.find(s => s.section === "review_notices").items.length, 1);
  assert.equal(news.coverage.status, "current");
  const counts = rt.capabilities.companyNewsLatest({ markets:["NYSE"] }).coverage;
  assert.equal(counts.current_targets,1);
  assert.equal(counts.enabled_targets,1);
  assert.equal(rt.store.getUsNewsTargetCounts(["NYSE"],"2026-12-12T06:01:00.000Z").stale_targets,1);
  assert.equal(news.data[0].event_eligible, false);
  const first = disclosures.data[0];
  rt.store.db.prepare("UPDATE documents SET source_id='sec-current-filings',raw_metadata_json=json_remove(raw_metadata_json,'$.filing') WHERE id=?").run(first.id);
  rt.store.db.prepare("DELETE FROM document_entity_mentions WHERE document_id=?").run(first.id);
  rt.store.db.exec("UPDATE source_targets SET next_due_at='2026-12-01' WHERE source_id='sec-issuer-submissions'");
  assert.equal((await run(SEC_HISTORY)).inserted_count, 0);
  const replay = rt.capabilities.companyDisclosures(stock);
  assert.equal(replay.data.length, 42);
  assert.equal(replay.data.find(d => d.id === first.id).filing.accession, first.filing.accession);
  rt.store.db.exec("UPDATE source_targets SET next_due_at='2026-12-01' WHERE source_id='sec-issuer-submissions'");
  history.cik = "0000000124";
  assert.equal((await run(SEC_HISTORY)).status, "partial");
  assert.equal(rt.capabilities.companyDisclosures(stock).coverage.sources.find(s => s.source_id === SEC_HISTORY).status, "failed");
  assert.equal(rt.capabilities.companyDisclosures(stock).data.length, 42);
});
