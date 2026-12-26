import test from "node:test";
import assert from "node:assert/strict";
import { googleSources } from "../src/sources/expanded/google.js";

const now = () => "2026-03-10T00:00:00.000Z";
const run = (id, data, status = 200) => {
  const source = googleSources.find(s => s.id === id);
  return source.run({ source, now, http: { async getText(url, options) {
    assert.equal(url, source.homepage);
    assert.equal(options.conditional, "successful_only");
    assert.equal(options.retries, 0);
    return { url, status, data, rawPayload: data || "" };
  } } });
};

test("Google sources restrict content use, 304 does not assert coverage and selector loss fails", async () => {
  for (const source of googleSources) {
    assert.deepEqual(source.allowedContentUsageContexts, ["personal_noncommercial"]);
    assert.equal(source.catchupMode, "latest_only");
    const unchanged = await run(source.id, null, 304);
    assert.equal(unchanged.completeness.status, "unknown");
    assert.deepEqual(unchanged.documents, []);
    await assert.rejects(run(source.id, "<html>no entries</html>"));
  }
});

test("Antigravity preserves distinct releases on one page, publication precision and malformed rows", async () => {
  const row = version => '<article class="rn-row release-entry" id="rel-cli-' + version +
    '"><time>March 9, 2026</time><h3 class="rn-headline">New CLI</h3></article>';
  const result = await run("google-antigravity-changelog", row(1) + row(2) + row(1) + row(3).replace("March 9", "February 30"));
  assert.equal(result.status, "partial");
  assert.equal(result.counts.failed_count, 1);
  assert.equal(result.counts.intentionally_skipped_count, 1);
  assert.equal(result.documents.length, 2);
  const [first, second] = result.documents;
  assert.notEqual(first.canonical_url, second.canonical_url);
  assert.equal(first.published_at, null);
  assert.equal(first.raw_metadata.publication_day, "2026-03-09");
});

test("Gemini API Markdown supports zero-padded days, ignores navigation and retains older releases", async () => {
  const feed = "# Release notes\n## March 08, 2026 {#03-08-2026}\n* Model A\n## June 05, 2025 {#06-05-2025}\n* Model B";
  const result = await run("google-gemini-api-changelog", feed);
  assert.equal(result.documents.length, 2);
  assert.equal(result.counts.intentionally_skipped_count, 0);
  assert.equal(result.documents[1].raw_metadata.publication_day, "2025-06-05");
  assert.equal(result.documents[1].observed_at, now());
  assert.equal(result.documents[0].raw_metadata.publication_day, "2026-03-08");
  assert.match(result.documents[0].canonical_url, /#03-08-2026$/);
});

test("Gemini help index discovers new usage articles but skips external links and dedicated limits page", async () => {
  const link = id => '<a class="article-link" href="/gemini/answer/' + id + '?hl=en&amp;ref_topic=1">Plan offer</a>';
  const result = await run("google-gemini-help", link(101) + link(101) + link(16275805) + link(9).replace("/gemini", "https://other.invalid/gemini"));
  assert.equal(result.documents.length, 1);
  assert.equal(result.documents[0].canonical_url, "https://support.google.com/gemini/answer/101?hl=en");
  assert.equal(result.documents[0].published_at, null);
  assert.equal(result.counts.failed_count, 1);
});

test("Undated Google help pages keep stable identity on revision and do not archive bodies", async () => {
  for (const [id, body] of [
    ["google-gemini-limits", "<article><h1>Gemini Apps limits</h1><p>private-sample 100</p></article>"],
    ["google-antigravity-plans", '<h1 id="plans-and-ai-credits">Plans</h1><p>baseline quota private-sample 100</p><footer>'],
    ["google-gemini-api-limits", "\n# Rate limits\nGemini API private-sample 100"]
  ]) {
    const result = await run(id, body);
    const [first] = result.documents;
    const [same] = (await run(id, "navigation 2" + body)).documents;
    const [changed] = (await run(id, body.replace("100", "101"))).documents;
    assert.equal(first.id, changed.id);
    assert.equal(first.raw_metadata.revision_hash, same.raw_metadata.revision_hash);
    assert.notEqual(first.raw_metadata.revision_hash, changed.raw_metadata.revision_hash);
    assert.equal(first.raw_metadata.rights.local_summary_allowed, false);
    assert.equal(first.raw_metadata.time_precision, "unknown");
    assert.doesNotMatch(JSON.stringify(result), /private-sample/);
  }
});

test("Cloud incidents filter on affected products, preserve creation vs outage and track revisions", async () => {
  const row = { id: "test1", uri: "incidents/test1", external_desc: "Error rates", created: "2026-03-08T04:00:00-08:00",
    begin: "2026-03-08T01:00:00-08:00", affected_products: [{ title: "Vertex Gemini API" }] };
  const result = await run("google-cloud-gemini-status", JSON.stringify([row, { affected_products: [] }]));
  assert.equal(result.documents.length, 1);
  const [incident] = result.documents;
  assert.equal(incident.published_at, "2026-03-08T12:00:00.000Z");
  assert.equal(incident.raw_metadata.claims[0].effectiveFrom, row.begin);
  const resolved = await run("google-cloud-gemini-status", JSON.stringify([{ ...row, end: row.created }]));
  assert.notEqual(incident.raw_metadata.revision_hash, resolved.documents[0].raw_metadata.revision_hash);
});

test("Secondary reset records preserve origin, separate promises, exclude quotes and reject unzoned clocks", async () => {
  const item = (path, id, zone = "GMT") => "<item><title>Gemini test</title><link>https://www.geminireset.net/" +
    path + "2026-03-08/</link><pubDate>Sun, 08 Mar 2026 23:00:00 " + zone +
    "</pubDate><description>private-sample weekly refresh time is unchanged https://x.com/test/status/" + id + "</description></item>";
  const result = await run("antigravity-geminireset", "<rss>" + item("resets/", 11) + item("promise-", 12) +
    item("limit-change-", 13) + item("resets/", 14, "") + "</rss>");
  assert.equal(result.counts.failed_count, 1);
  const [reset, promise, change] = result.documents;
  assert.equal(reset.published_at, null);
  assert.equal(reset.raw_metadata.reported_announcement_at, "2026-03-08T23:00:00.000Z");
  assert.equal(reset.raw_metadata.original_url, "https://x.com/test/status/11");
  assert.equal(reset.raw_metadata.original_verified, false);
  assert.equal(reset.raw_metadata.evidence_kind, "secondary");
  const [claim] = reset.raw_metadata.claims;
  assert.equal(claim.status, "reported");
  assert.deepEqual(claim.scope, ["google.antigravity"]);
  assert.deepEqual(claim.conditions, ["weekly_refresh_unchanged"]);
  assert.equal(claim.effectiveFrom, null);
  assert.equal(claim.manualActionRequired, null);
  assert.ok(promise.raw_metadata.claims[0].conditions.includes("promised_only"));
  assert.equal(change.raw_metadata.claims[0].type, "limit_change");
  assert.doesNotMatch(JSON.stringify(result), /private-sample/);
});

test("9to5Google keeps publication offset and directs ambiguous failures to collector", async () => {
  const item = "<item><title>Antigravity update</title><link>https://9to5google.com/2026/03/08/example/</link>" +
    "<pubDate>Sun, 08 Mar 2026 23:00:00 -0700</pubDate><description>unlicensed</description></item>";
  const result = await run("antigravity-9to5google", "<rss>" + item + "</rss>");
  assert.equal(result.documents[0].published_at, "2026-03-09T06:00:00.000Z");
  assert.equal(result.documents[0].raw_metadata.event_eligible, false);
  assert.doesNotMatch(JSON.stringify(result), /unlicensed/);
  await assert.rejects(run("antigravity-9to5google", "<rss>" + item), /Invalid Google news feed/);
  const source = googleSources.find(d => d.id === "antigravity-9to5google");
  const error = Object.assign(new Error("busy"), { status: 429 });
  await assert.rejects(source.run({ source, now, http: { async getText() { throw error; } } }), e => e === error);
});
