import test from "node:test";
import assert from "node:assert/strict";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { loadConfig } from "../src/config.js";
import { openAtlasStore } from "../src/atlasStore.js";
import { createCollector } from "../src/atlasCollector.js";
import { evaluateDocumentPromotion } from "../src/atlasPromotion.js";
import { issuerSourceForListing } from "../src/sources/finance/usIssuerIdentity.js";

const now = () => "2026-12-21T06:00:00.000Z";
const config = loadConfig({ ATLAS_AUTO_COLLECT: "false", ATLAS_CONTENT_USAGE_CONTEXT: "personal_noncommercial" });
const registry = buildSourceRegistry(config);
const response = (url, data) => ({ status: 200, url, data, rawPayload: typeof data === "string" ? data : JSON.stringify(data) });
const run = (id, data, extra) => {
  const source = registry.get(id);
  return source.run({ source, now, http: { getText: url => response(url, data), getJson: url => response(url, data) }, ...extra });
};
const rss = link => "<rss><channel><item><title>環球晶 6488</title><link>" + link +
  "</link><description>private body</description><pubDate>Mon, 21 Dec 2026 09:00:00 +0800</pubDate></item></channel></rss>";

test("publication links stay on issuer hosts and only approved Taiwan press links retain queries", async () => {
  const news = await run("ltn-finance", rss("https://ec.ltn.com.tw/article/1"), { matchTitle: title => [{ matched_text: title }] });
  assert.equal(news.documents[0].raw_metadata.entity_hints[0].matched_text, "環球晶 6488");
  assert.ok(registry.get("ltn-finance").coverage.capabilities.includes("company.news"));
  assert.doesNotMatch(news.fetches[0].payload_text, /private body/);
  assert.equal((await run("twse-news", rss("/rwd/zh/news/newsDetail/abc"))).documents[0].canonical_url,
    "https://www.twse.com.tw/rwd/zh/news/newsDetail/abc");
  assert.match((await run("tw-trade-press", rss("http://www.trade.gov.tw/Pages/Detail.aspx?nodeid=40&amp;pid=123"))).documents[0].canonical_url, /pid=123/);
  assert.match((await run("boj-news", rss("http://www.boj.or.jp/en/1"))).documents[0].canonical_url, /^https:/);
  await assert.rejects(run("twse-news", rss("//example.com/news")), /no valid/);
  await assert.rejects(run("tw-trade-press", rss("https://www.trade.gov.tw/Pages/Detail.aspx?redirect=1")), /no valid/);
  assert.equal(registry.get("sk-hynix-newsroom").enabled, false);
  for (const [symbol, id, cik] of [["AMD","amd-newsroom","0000002488"],["INTC","intel-newsroom","0000050863"]]) {
    assert.equal(issuerSourceForListing("NASDAQ", symbol), id);
    const release = await run(id, rss(registry.get(id).homepage + "/detail/1"));
    assert.equal(release.relations[0].from_entity_id, "company:sec:" + cik);
    assert.equal(release.relations[0].to_entity_id, "security:nasdaq:" + symbol);
  }
});

function halt(time, day = "12/18/2026", extra = "") {
  return "<item><title>TEST</title><ndaq:IssueSymbol>TEST</ndaq:IssueSymbol><ndaq:Market>NASDAQ</ndaq:Market>" +
    "<ndaq:HaltDate>" + day + "</ndaq:HaltDate><ndaq:HaltTime>" + time + "</ndaq:HaltTime>" +
    "<ndaq:ReasonCode>T1</ndaq:ReasonCode>" + extra + "</item>";
}
const list = (...rows) => "<rss><channel><ndaq:numItems>" + rows.length + "</ndaq:numItems>" + rows.join("") + "</channel></rss>";
const halts = "nasdaq-trade-halts";
test("Nasdaq resolves Eastern clocks, handles empty lists and fails closed on count or timestamp drift", async () => {
  assert.equal((await run(halts, list())).documents.length, 0);
  const row = (await run(halts, list(halt("09:32:11.083", "07/15/2026")))).documents[0];
  assert.equal(row.observed_at, "2026-07-15T13:32:11.083Z");
  assert.equal(row.published_at, null);
  assert.equal((await run(halts, list(halt("09:00:00"), halt("wrong")))).status, "partial");
  await assert.rejects(run(halts, list(halt("01:30:00", "11/01/2026"))), /No valid/);
  await assert.rejects(run(halts, list(halt("02:30:00", "03/08/2026"))), /No valid/);
  await assert.rejects(run(halts, list().replace(">0<", ">1<")), /item count/);
  assert.ok(registry.get(halts).cadenceMs >= 60000);
});

test("distinct Nasdaq halts stay separate on replay with resumption notices", async t => {
  const store = openAtlasStore(":memory:");
  t.after(() => store.close());
  store.registerSources(registry.all, now());
  let extra = "";
  const http = { getText(url, options) {
    assert.equal(options.retries, 0);
    return response(url, list(halt("09:31:01.020", "12/18/2026", extra), halt("09:32:01.020")));
  } };
  let tick = Date.parse(now());
  const collector = createCollector({ store, registry, config, http, clock: () => new Date(tick++) });
  assert.equal((await collector.runSource(halts)).status, "success");
  extra = "<ndaq:ResumptionDate>12/18/2026</ndaq:ResumptionDate><ndaq:ResumptionTradeTime>09:31:57</ndaq:ResumptionTradeTime>";
  assert.equal((await collector.runSource(halts)).status, "success");
  for (const table of ["documents", "stories", "events"]) assert.equal(store.db.prepare("SELECT COUNT(*) n FROM " + table).get().n, 2);
  assert.match(store.db.prepare("SELECT summary FROM documents ORDER BY observed_at LIMIT 1").get().summary, /14:31:57/);
});

test("press indexes preserve day precision and discard full page contents", async () => {
  const row = '<li > 2026-12-20 <br><a href="/about/policy-offices/press-office/press-releases/2026/december/example">Trade statement</a></li>';
  const result = await run("ustr-press", row + " PRIVATE");
  assert.equal(result.documents[0].published_at, null);
  assert.equal(result.documents[0].raw_metadata.publication_day, "2026-12-20");
  assert.doesNotMatch(result.fetches[0].payload_text, /PRIVATE/);
  await assert.rejects(run("ustr-press", row.replace("/about/", "https://example.org/about/")), /No valid/);
  assert.equal((await run("ustr-press", row.replace("12-20", "09-20"))).documents.length, 0);
  for (const id of ["asml-press", "tokyo-electron-news", "white-house-actions", "white-house-statements"]) {
    await assert.rejects(run(id, "<html>changed</html>"), /No valid/);
  }
});

test("dated press listings keep source paths, supplied offsets and day precision", async () => {
  const html = '<h2 class="wp-block-post-title"><a href="https://www.whitehouse.gov/presidential-actions/2026/12/statement/">Statement</a></h2>' +
    '<div><time datetime="2026-12-20T20:42:46-05:00">December 20</time></div>';
  assert.equal((await run("white-house-actions", html)).documents[0].published_at, "2026-12-21T01:42:46.000Z");
  await assert.rejects(run("white-house-statements", html), /No valid/);
  const asml = '<div class="search-results__date-posted">December 20, 2026</div><div class="search-results__title">' +
    '<span><a href="/news-releases/news-release-details/announcement">Announcement</a></span></div>';
  assert.equal((await run("asml-press", asml)).documents[0].raw_metadata.publication_day, "2026-12-20");
  const tel = '<a href="/news/2026/20261218.html"><time datetime="2026-12-18"></time><p class="c-topnews__summary">東京</p></a>';
  assert.equal((await run("tokyo-electron-news", tel)).documents[0].language, "ja");
});

test("conditional responses reuse prior observations and rate limits propagate without adapter retry", async () => {
  for (const id of [halts, "white-house-actions", "ltn-finance", "us-trade-public-inspection"]) {
    const unchanged = url => ({ url, status: 304, data: null, rawPayload: "" });
    const result = await run(id, null, { http: { getText: unchanged, getJson: unchanged } });
    assert.equal(result.documents.length, 0);
    assert.equal(result.completeness.status, "unknown");
    let calls = 0;
    const blocked = () => { calls++; throw new Error("HTTP 429"); };
    await assert.rejects(run(id, null, { http: { getText: blocked, getJson: blocked } }), /429/);
    assert.equal(calls, 1);
  }
});

test("public inspection is discovery only and links to the later federal register number", async () => {
  const filing = { agencies: [{ slug: "industry-and-security-bureau" }], document_number: "2026-12345",
    title: "Export restrictions", html_url: "https://www.federalregister.gov/public-inspection/2026-12345/notice",
    filed_at: "2026-12-17T11:15:00-05:00", publication_date: "2026-12-22" };
  const id = "us-trade-public-inspection";
  const result = await run(id, { count: 2, results: [filing, { agencies: [] }] });
  assert.equal(result.documents.length, 1);
  const doc = result.documents[0];
  assert.equal(doc.published_at, null);
  assert.equal(doc.raw_metadata.event_key, "federal-register:2026-12345");
  assert.equal(doc.raw_metadata.evidence_support, false);
  assert.equal(evaluateDocumentPromotion(doc).eligible, false);
  await assert.rejects(run(id, { count: 2, results: [] }), /Invalid/);
});
