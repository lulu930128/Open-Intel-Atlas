import test from "node:test";
import assert from "node:assert/strict";
import { mergeDocumentMetadata } from "../src/atlasStore.js";
import { industrySources } from "../src/sources/expanded/industry.js";
import { evaluateDocumentPromotion } from "../src/atlasPromotion.js";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { loadConfig } from "../src/config.js";

const now = () => "2026-12-26T04:00:00.000Z";
const mit = "https://news.mit.edu/2026/test-item-1222";
const item = (url = mit, title = "Chip research", time = "Tue, 22 Dec 2026 05:00:00 -0500") =>
  `<item><title>${title}</title><link>${url}</link><pubDate>${time}</pubDate>
   <dc:creator>Research Desk</dc:creator><description>Private teaser</description>
   <content:encoded><![CDATA[<p>Private article</p>]]></content:encoded>
   <media:thumbnail url="https://example.org/image.jpg"/></item>`;
const rss = rows => `<rss version="2.0"><channel>${rows}</channel></rss>`;
const get = id => industrySources.find(s => s.id === id);

test("P5 industrial source registration honors the private-use gate and operator flags", () => {
  const personal = { ATLAS_CONTENT_USAGE_CONTEXT: "personal_noncommercial" };
  const allowed = buildSourceRegistry(loadConfig(personal));
  const unreviewed = buildSourceRegistry(loadConfig({ SOURCE_ARM_NEWSROOM_ENABLED: "true" }));
  const disabled = buildSourceRegistry(loadConfig({ ...personal, SOURCE_ARM_NEWSROOM_ENABLED: "false" }));
  assert.equal(disabled.get("arm-newsroom").enabled, false);
  for (const source of industrySources) {
    assert.equal(allowed.get(source.id).enabled, true);
    assert.equal(unreviewed.get(source.id).enabled, false);
    assert.equal(allowed.get(source.id).coverage.recoverability, "latest_only");
  }
});

async function collect(source, xml, status = 200) {
  const http = {
    async getText(url, options) {
      assert.equal(options.conditional, "successful_only");
      assert.equal(options.retries, 0);
      assert.equal(options.timeoutMs, source.timeoutMs);
      assert.equal(new URL(url).origin, new URL(source.homepage).origin);
      return { url, status, rawPayload: xml || "", data: xml, etag: "feed-v1" };
    }
  };
  return source.run({ source, http, now });
}

test("P5 industrial and science feeds keep private, attributed metadata even in raw archives", async () => {
  for (const source of industrySources) {
    const url = source.id === "nsf-news" ? "https://www.nsf.gov/news/research-result"
      : source.id === "arm-newsroom" ? "https://newsroom.arm.com/blog/test-chip" : mit;
    assert.deepEqual(source.allowedContentUsageContexts, ["personal_noncommercial"]);
    assert.equal(source.catchupMode, "latest_only");
    assert.equal(source.coverage.guarantee, "best_effort");
    const result = await collect(source, rss(item(url)));
    assert.equal(result.status, "success");
    assert.equal(result.documents.length, 1);
    const [doc] = result.documents;
    assert.equal(doc.canonical_url, url);
    assert.equal(doc.author, "Research Desk");
    assert.equal(doc.published_at, "2026-12-22T10:00:00.000Z");
    assert.equal(doc.raw_metadata.source_timestamp, "Tue, 22 Dec 2026 05:00:00 -0500");
    assert.equal(doc.raw_metadata.rights.local_summary_allowed, false);
    assert.equal(doc.raw_metadata.rights.full_text_stored, false);
    assert.equal(doc.raw_metadata.rights.requires_unmodified_display, true);
    assert.equal(evaluateDocumentPromotion(doc, now()).eligible, false);
    assert.doesNotMatch(JSON.stringify(result), /Private|image\.jpg/);
    const [archive] = result.fetches;
    assert.equal(archive.etag, "feed-v1");
    assert.equal(JSON.parse(archive.payload_text).items[0].link, url);
  }
});

test("P5 cross-edition overlap, duplicate rows and headline corrections retain identity", async () => {
  const source = get("mit-manufacturing");
  const overlap = await collect(source, rss(item() + item()));
  assert.equal(overlap.counts.intentionally_skipped_count, 1);
  assert.equal(overlap.documents.length, 1);
  const [first] = overlap.documents;
  const [other] = (await collect(get("mit-semiconductors"), rss(item()))).documents;
  const [revised] = (await collect(source, rss(item(mit, "Corrected headline")))).documents;
  assert.equal(other.publisher_key, first.publisher_key);
  assert.equal(other.dedupe_key, first.dedupe_key);
  assert.equal(revised.id, first.id);
  assert.notEqual(revised.content_hash, first.content_hash);
});

test("P5 incomplete rows, foreign links and timezone omissions cannot claim complete coverage", async () => {
  const source = get("mit-supply-chains");
  const result = await collect(source, rss(item() + item("https://news.mit.edu.example.org/2026/x")
    + item(mit, "Local", "Tue, 22 Dec 2026 05:00:00") + item(mit, "Future", "Sun, 27 Dec 2026 05:00:00 -0500")));
  assert.equal(result.status, "partial");
  assert.equal(result.counts.failed_count, 3);
  assert.equal(result.counts.processed_item_count, 1);
  assert.equal(result.completeness.snapshot_complete, false);
  for (const invalid of [rss(""), rss(item("https://example.org/")), rss(item()).slice(0, -6), "<html>login</html>"]) {
    await assert.rejects(collect(source, invalid));
  }
});

test("P5 not-modified has no new completeness claim and rate limits propagate", async () => {
  const source = get("nsf-news");
  const result = await collect(source, null, 304);
  assert.equal(result.counts.upstream_item_count, null);
  assert.equal(result.completeness.status, "unknown");
  assert.equal(result.documents.length, 0);
  const limit = Object.assign(new Error("rate limited"), { status: 429 });
  await assert.rejects(source.run({ source, now, http: { async getText() { throw limit; } } }), err => err === limit);
});

test("P5 retain older MIT articles and explicit publisher categories, not feed-level guesses", async () => {
  const source = get("mit-quantum-computing");
  const raw = item(mit, "Laboratory news", "Thu, 02 Jan 2025 05:00:00 -0500");
  const tagged = raw.replace("</item>", "<category>Quantum computing</category><category>Materials science</category></item>");
  const [doc] = (await collect(source, rss(tagged))).documents;
  assert.equal(doc.observed_at, now());
  assert.equal(doc.published_at, "2025-01-02T10:00:00.000Z");
  assert.deepEqual(doc.raw_metadata.tags, ["Materials science", "Quantum computing"]);
  const [plain] = (await collect(source, rss(raw))).documents;
  assert.deepEqual(plain.raw_metadata.tags, []);
  assert.notEqual(plain.raw_metadata.revision_hash, doc.raw_metadata.revision_hash);
  assert.deepEqual(mergeDocumentMetadata(doc.raw_metadata, plain.raw_metadata, source.id).tags, []);
});
