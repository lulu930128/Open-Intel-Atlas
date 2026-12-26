import assert from "node:assert/strict";
import test from "node:test";
import { openAtlasStore } from "../src/atlasStore.js";
import { installProjection, projectionStatus, rebuildBatch, reportedAnnouncementInstant } from "../src/documents/projection.js";
import { timelineCapabilities } from "../src/documents/timeline.js";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { loadConfig } from "../src/config.js";

test("1.0.0 → 1.0.1 switches a single intake batch to reported clocks only after convergence", async t => {
  const store = openAtlasStore(":memory:");
  t.after(() => store.close());
  const { db } = store;
  const old = "1.0.0", next = "1.0.1";
  installProjection(db, old);
  const source = buildSourceRegistry(loadConfig()).get("antigravity-geminireset");
  const now = () => "2026-12-26T04:00:00.000Z";
  store.registerSources([source], now());
  const run = store.beginSourceRun(source, now());
  const api = timelineCapabilities({ store, config: { contentUsageContext: "personal_noncommercial" } }, now);
  const item = (slug, day, hour, id) => `<item><title>Gemini reset</title>
    <link>https://www.geminireset.net/${slug}2026-12-${day}/</link>
    <pubDate>${day===24?"Thu":"Fri"}, ${day} Dec 2026 ${hour}:00:00 GMT</pubDate>
    <description>https://x.com/example/status/${id}</description></item>`;
  const data = "<rss>" + item("resets/",24,12,11) + item("promise-",24,18,12) + item("resets/",25,15,13) + "</rss>";
  const result = await source.run({ source, now, http: { async getText(url) {
    return { url, status: 200, data, rawPayload: data };
  } } });
  assert.equal(result.documents.length, 3);
  for (const doc of result.documents) store.upsertDocument(doc,run,null,now());
  rebuildBatch(db, 20, old);
  const dec24 = { from: "2026-12-24T00:00:00Z", to: "2026-12-25T00:00:00Z" };
  assert.equal(api.timeline(dec24).total, 0);
  // A pre-existing schema 16 trigger without the announcement inputs.
  db.exec(`DROP TRIGGER topic_changed;
    CREATE TRIGGER topic_changed AFTER UPDATE OF title ON documents BEGIN SELECT 1; END`);
  const start = installProjection(db, next);
  assert.equal(start.activeVersion, old);
  assert.equal(start.remaining, 3);
  const order = db.prepare("SELECT document_id FROM topic_changes ORDER BY seq").all().map(r => r.document_id);
  assert.deepEqual(order, result.documents.map(d=>d.id));
  const partial = rebuildBatch(db, 1, next);
  assert.deepEqual(installProjection(db, next), partial);
  assert.equal(api.timeline(dec24).total, 0);
  assert.equal(api.timeline({}).total, 3);
  assert.equal(rebuildBatch(db, 2, next).activeVersion,next);
  const page = api.timeline(dec24);
  assert.equal(page.total, 2);
  assert.deepEqual(page.items.map(i=>i.sortAt), ["2026-12-24T18:00:00.000Z","2026-12-24T12:00:00.000Z"]);
  for (const row of page.items) {
    assert.equal(row.firstSeenAt, now());
    assert.equal(row.publishedAt, null);
    assert.equal(row.sortBasis, "reported_announcement");
    assert.equal(row.reportedAnnouncementAt, row.sortAt);
    assert.equal(row.timePrecision, "second");
    assert.equal(row.kind, "lead");
    assert.equal(api.timelineDetail({ documentId:row.documentId }).revisions.length,1);
  }
  db.prepare(`UPDATE documents SET raw_metadata_json=json_set(raw_metadata_json,
    '$.reported_announcement_at','2026-12-25T11:00:00.000Z') WHERE id=?`).run(page.items[0].documentId);
  assert.equal(projectionStatus(db).remaining, 1);
  rebuildBatch(db, 1, next);
  assert.equal(api.timeline(dec24).total, 1);
  assert.equal(db.prepare("SELECT sort_at FROM topic_history WHERE version=?").get(next).sort_at, page.items[0].sortAt);
  assert.equal(db.prepare("SELECT count(*) n FROM topic_projection WHERE version=? AND sort_at=?").get(old,now()).n, 3);
  assert.equal(db.prepare("SELECT count(*) n FROM documents WHERE published_at IS NOT NULL OR first_seen_at<>?").get(now()).n,0);
});

test("reported clock requires a valid zoned instant and never upgrades day or unknown precision", () => {
  for (const stamp of ["2026-12-24","2026-12-24T12:00:00","2026-02-30T12:00:00Z","2026-12-24T25:00:00Z",null]) {
    assert.equal(reportedAnnouncementInstant(stamp,"second"), null);
  }
  for (const precision of ["day","unknown"]) {
    assert.equal(reportedAnnouncementInstant("2026-12-24T00:00:00Z",precision), null);
  }
  assert.equal(reportedAnnouncementInstant("2026-12-25T01:00+08:00","minute"), "2026-12-24T17:00:00.000Z");
});
