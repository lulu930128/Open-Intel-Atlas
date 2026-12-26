import test from "node:test";
import timers from "node:timers/promises";
import assert from "node:assert/strict";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { loadConfig } from "../src/config.js";
import { openAtlasStore } from "../src/atlasStore.js";
import { createCollector } from "../src/atlasCollector.js";
import { rebuildBatch } from "../src/documents/projection.js";
import { timelineCapabilities } from "../src/documents/timeline.js";
import { evaluateDocumentPromotion } from "../src/atlasPromotion.js";
import { expandedSources } from "../src/sources/expanded/index.js";
import { offerTerms, reportedResets } from "../src/sources/expanded/usage.js";

const config = loadConfig({ ATLAS_CONTENT_USAGE_CONTEXT: "personal_noncommercial", ATLAS_AUTO_COLLECT: "false" });
const registry = buildSourceRegistry(config);
const now = () => "2026-07-05T07:00:00.000Z";
const rss = items => "<rss><channel>" + items.join("") + "</channel></rss>";
function item(url, title, description = "private-test-body") {
  return "<item><title>" + title + "</title><link>" + url + "</link>" +
    "<pubDate>Tue, 02 Jan 2024 10:00:00 -0800</pubDate><description>" + description + "</description></item>";
}
function run(id, data, status = 200) {
  const source = registry.get(id);
  return source.run({ source, now, http: { async getText(url, options) {
    assert.equal(options.conditional, "successful_only");
    return { url, status, data, rawPayload: data };
  } } });
}

test("P3/P5 definitions retain registry usage gates and explicit disable flags", () => {
  const unreviewed = buildSourceRegistry(loadConfig({}));
  for (const { id } of expandedSources) {
    assert.equal(unreviewed.get(id).enabled, false);
    assert.equal(registry.get(id).enabled, id !== "openai-usage-help");
    assert.equal(registry.get(id).catchupMode, "latest_only");
    assert.equal(registry.get(id).coverage.guarantee, "best_effort");
  }
  assert.equal(buildSourceRegistry(loadConfig({ ATLAS_CONTENT_USAGE_CONTEXT: "personal_noncommercial",
    SOURCE_CLAUDE_USAGE_HELP_ENABLED: "false" })).get("claude-usage-help").enabled, false);
});

test("P3 all RSS entries survive, including old release #61 with shared page fragments", async () => {
  const rows = Array.from({ length: 65 }, (_, i) => item("https://learn.chatgpt.com/docs/changelog/#v" + i, "Codex " + i));
  const result = await run("openai-changelog", rss([...rows, rows[0]]));
  assert.equal(result.documents.length, 65);
  assert.equal(result.counts.intentionally_skipped_count, 1);
  const d = result.documents[60];
  assert.match(d.canonical_url, /#v60$/);
  assert.equal(d.published_at, "2024-01-02T18:00:00.000Z");
  assert.equal(d.observed_at, now());
  assert.equal(d.raw_metadata.rights.local_summary_allowed, false);
  assert.doesNotMatch(JSON.stringify(result), /private-test-body/);
});

test("P3 RSS selectors, malformed dates, origin, 304 and partial quality", async () => {
  const row = item("https://claude.com/changelog/a", "An update");
  const result = await run("claude-changelog", rss([row, row.replace("-0800", ""), row.replace(".com", ".com.invalid")]));
  assert.equal(result.status, "partial");
  assert.equal(result.counts.failed_count, 2);
  for (const data of [rss([]), "<html>error</html>", rss([row, "<item>"]), rss([row.replace(".com", ".com.invalid")])]) {
    await assert.rejects(run("claude-changelog", data));
  }
  const unchanged = await run("claude-changelog", "", 304);
  assert.equal(unchanged.completeness.status, "unknown");
  assert.equal(unchanged.counts.upstream_item_count, null);
});

test("P3 separate manual reset, varied multipliers, cancellation, DST and eligibility", () => {
  const [solo] = offerTerms("Team users receive a manual reset. Use your reset by July 8, 2026 at 1:30pm PT.");
  assert.equal(solo.type, "quota_reset");
  assert.equal(solo.manualActionRequired, true);
  assert.equal(solo.effectiveFrom, null);
  assert.equal(solo.effectiveTo, "2026-07-08T20:30:00.000Z");
  const [promo, reset] = offerTerms("From July 1, 2026 at 9am PT to July 9, 2026 at 5pm PT, 3x usage for Team. " +
    "Plans get one limit reset. Use your reset by July 4 at 4pm PT. Only plans that started, and seats added, before July 1 at 8am PT.");
  assert.ok(promo.conditions.includes("usage_multiplier=3"));
  assert.equal(promo.effectiveFrom, "2026-07-01T16:00:00.000Z");
  assert.equal(reset.effectiveTo, "2026-07-04T23:00:00.000Z");
  assert.ok(reset.conditions.includes("plan_started_or_seat_added_before=2026-07-01T15:00:00.000Z"));
  assert.equal(offerTerms("Double your usage on Pro.")[0].conditions[0], "usage_multiplier=2");
  assert.equal(offerTerms("Claim your reset by November 1, 2026 at 1:30am PT.")[0].effectiveTo, null);
  assert.equal(offerTerms("Claim your reset by March 8, 2026 at 2:30am PT.")[0].effectiveTo, null);
  assert.equal(offerTerms("Offer withdrawn. 3x usage for Team.")[0].status, "withdrawn");
  assert.deepEqual(offerTerms("You will not get a reset. A bank credit limit was raised."), []);
});

test("P3 indirect reset bounds use Pacific posting date, not UTC date or observed clock", async () => {
  const description = "Mostly propagated. Another reset expected tomorrow by 4pm PST. https://x.com/example/status/999";
  const result = await run("retro-ai-resets", rss([item("https://retroaitracker.com/codex-resets/example", "Codex reset", description)]));
  const [doc] = result.documents;
  assert.equal(doc.raw_metadata.original_url, "https://x.com/example/status/999");
  assert.equal(doc.raw_metadata.original_verified, false);
  assert.equal(evaluateDocumentPromotion(doc).eligible, false);
  assert.equal(doc.raw_metadata.claims[1].deadlineAt, "2024-01-04T00:00:00.000Z");
  const [, next] = reportedResets(description, "2026-01-01T02:00:00Z");
  assert.equal(next.deadlineAt, "2026-01-02T00:00:00.000Z");
  assert.equal(next.effectiveFrom, null);
  assert.equal(next.effectiveTo, null);
  assert.equal(next.status, "reported");
  assert.equal(reportedResets(description, null)[1].deadlineAt, null);
  assert.doesNotMatch(JSON.stringify(result), /Mostly propagated/);
});

function isolated(t, getText) {
  const store = openAtlasStore(":memory:");
  t.after(() => store.close());
  store.registerSources(registry.all, now());
  let time = Date.parse(now());
  const api = timelineCapabilities({ store, config }, () => new Date(time).toISOString());
  return { store, api, async poll(id) {
    time += 60000;
    const collector = createCollector({ store, registry, config, clock: () => new Date(time), http: { getText } });
    const result = await collector.runSource(id);
    rebuildBatch(store.db);
    return result;
  } };
}

test("P3 unchanged publication date, same-url edit, 304 and replay preserve just two observed revisions", async t => {
  let state = "Investigating";
  const { poll, store, api } = isolated(t, async (url, options) => {
    const data = rss([item("https://status.openai.com/incidents/test", "Service status", state)]);
    if (state === "304") {
      assert.equal(options.headers["If-None-Match"], "Resolved");
      return { url, status: 304, rawPayload: "", etag: "Resolved" };
    }
    return { url, status: 200, data, rawPayload: data, etag: state };
  });
  for (state of ["Investigating", "Resolved", "Resolved", "304"]) assert.equal((await poll("openai-status")).status, "success");
  const { item: entry, revisions } = api.timelineDetail({ documentId: store.db.prepare("SELECT id FROM documents").get().id });
  assert.equal(revisions.length, 2);
  assert.equal(revisions[0].publishedAt, revisions[1].publishedAt);
  assert.notEqual(revisions[0].contentHash, revisions[1].contentHash);
  assert.notEqual(revisions[0].observedAt, revisions[1].observedAt);
  assert.equal(entry.evidence[0].originalVerified, true);
  assert.equal(entry.claims[0].conditions[0], "service_state=Resolved");
});

test("P3 help discovery, partial retry with fresh collector, revised terms and withdrawal", async t => {
  t.mock.method(timers, "setTimeout", async ms => assert.ok(ms >= 1000));
  let attempt = 0;
  const index = [1, 2, 1].map(id => "- [Usage offer](https://support.claude.com/en/articles/" + id + "-usage.md)").join("\n");
  const { poll, store, api } = isolated(t, async (url, options) => {
    if (url.endsWith("llms.txt")) {
      assert.equal(options.conditional, false);
      attempt++;
      return { url, status: 200, data: index, rawPayload: index };
    }
    assert.match(url, /^https:\/\/support\.claude\.com\/en\/articles\/[12]-usage\.md$/);
    if (attempt === 1 && url.includes("2-usage")) throw new Error("interrupted");
    const body = url.includes("2-usage") ? "General usage FAQ." : attempt === 4 ? "Offer cancelled." :
      "From July 1, 2026 at 9am PT to July 9, 2026 at 5pm PT, " + (attempt === 3 ? "4" : "3") + "x usage for Pro.";
    const data = "# Usage update\n" + "private-test-body ".repeat(300) + body;
    return { url, status: 200, data, rawPayload: data, etag: String(attempt) };
  });
  const id = "claude-usage-help";
  assert.equal((await poll(id)).status, "partial");
  assert.equal((await poll(id)).inserted_count, 1);
  assert.equal((await poll(id)).status, "success");
  const rows = store.db.prepare("SELECT id,canonical_url FROM documents ORDER BY canonical_url").all();
  assert.equal(rows.length, 2);
  const key = { documentId: rows[0].id };
  const detail = api.timelineDetail(key);
  assert.equal(detail.revisions.length, 2);
  assert.equal(detail.item.verification, "official_confirmed");
  assert.equal(detail.item.active, true);
  assert.equal(detail.item.claims[0].conditions[0], "usage_multiplier=4");
  assert.equal(detail.item.claims[0].timeZone, "America/Los_Angeles");
  assert.equal(detail.item.publishedAt, null);
  assert.equal(api.timelineDetail({ documentId: rows[1].id }).item.kind, "lead");
  assert.doesNotMatch(JSON.stringify(detail), /private-test-body/);
  assert.equal((await poll(id)).status, "success");
  const after = api.timelineDetail(key);
  assert.equal(after.revisions.length, 3);
  assert.equal(after.item.status, "withdrawn");
  assert.notEqual(after.item.active, true);
});


test("P3 no top-20 limit or off-site follow on usage discovery", async t => {
  t.mock.method(timers, "setTimeout", async ms => assert.ok(ms >= 1000));
  const source = registry.get("openai-usage-docs");
  const links = Array.from({ length: 21 }, (_, i) => "- [Usage " + i + "](https://learn.chatgpt.com/docs/usage-" + i + ".md)");
  links.push("- [Usage](https://learn.chatgpt.com.invalid/docs/offsite.md)", "- [Usage](https://learn.chatgpt.com/docs/../outside.md)");
  const result = await source.run({ source, now, http: { async getText(url) {
    if (url === source.docsUrl) return { url, status: 200, data: links.join("\n") };
    assert.match(url, /^https:\/\/learn\.chatgpt\.com\/docs\/usage-\d+\.md$/);
    return { url, status: 200, data: "# Usage information\nBody." };
  } } });
  assert.equal(result.status, "success");
  assert.equal(result.documents.length, 21);
  assert.equal(result.documents[20].raw_metadata.raw_fetch_index, 21);
  assert.equal(result.completeness.truncated, false);
});

test("P3 optional OpenAI HTML parser separates page controls and refuses layout drift", async t => {
  t.mock.method(timers, "setTimeout", async ms => assert.ok(ms >= 1000));
  const source = registry.get("openai-usage-help");
  assert.equal(source.enabled, false);
  const link = "/en/articles/12-usage";
  const result = await source.run({ source, now, http: { async getText(url) {
    const data = url.includes("/collections/") ? '<a href="' + link + '">Usage</a>' :
      '<title>Usage | Help</title><link rel="canonical" href="https://help.openai.com' + link +
      '"><article>Updated yesterday<div class="prose article-content test">private-test-body</div></article>';
    return { url, status: 200, data };
  } } });
  assert.equal(result.documents.length, 1);
  assert.doesNotMatch(JSON.stringify(result), /private-test-body|Updated yesterday/);
  await assert.rejects(source.run({ source, now, http: { async getText() { return { data: "<html>empty</html>" }; } } }), /Missing usage/);
});

test("P3 standalone automatic reset and rate-limit propagation", async () => {
  const [reset] = offerTerms("Your usage limits will automatically reset.");
  assert.equal(reset.manualActionRequired, false);
  assert.equal(reset.type, "quota_reset");
  const source = registry.get("claude-usage-help");
  const limit = Object.assign(new Error("limited"), { status: 429, retryAfterAt: now() });
  await assert.rejects(source.run({ source, now, http: { async getText() { throw limit; } } }), e => e === limit);
});
