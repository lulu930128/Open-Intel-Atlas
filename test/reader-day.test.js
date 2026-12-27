import test from "node:test";
import assert from "node:assert/strict";
import { openAtlasStore } from "../src/atlasStore.js";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { loadConfig } from "../src/config.js";
import { installProjection, projectionStatus, publicationDay, rebuildBatch } from "../src/documents/projection.js";
import { timelineCapabilities } from "../src/documents/timeline.js";

test("calendar labels need an explicit day precision and a real calendar date", () => {
  assert.equal(publicationDay("2024-02-29", "day"), "2024-02-29");
  assert.equal(publicationDay("2025-02-29", "day"), null);
  for (const precision of [null, "second", "unknown"]) assert.equal(publicationDay("2024-02-29", precision), null);
});

test("Gemini changelog keeps older releases where their source dates put them and respects rights", async t => {
  const store = openAtlasStore(":memory:");
  t.after(() => store.close());
  const now = () => "2026-12-27T06:00:00.000Z";
  const source = buildSourceRegistry(loadConfig()).get("google-gemini-api-changelog");
  store.registerSources([source], now());
  const run = store.beginSourceRun(source, now());
  const data = "# Release notes\n## March 08, 2026 {#03-08-2026}\n* Model A\n## June 05, 2025 {#06-05-2025}\n* Model B";
  const { documents } = await source.run({ source, now, http: { getText: url => ({ url, status: 200, data, rawPayload: data }) } });
  for (const doc of documents) store.upsertDocument(doc, run, null, now());
  installProjection(store.db, "1.2.0");
  rebuildBatch(store.db, 10, "1.2.0");
  assert.equal(timelineCapabilities({ store }, now).timeline({}).total, 0);
  const api = timelineCapabilities({ store, config: { contentUsageContext: "personal_noncommercial" } }, now);
  assert.equal(api.timeline({ from: "2026-12-27T00:00:00Z" }).total, 0);
  const first = api.timeline({ limit: 1 });
  const last = api.timeline({ limit: 1, cursor: first.nextCursor });
  assert.equal(first.total, 2);
  assert.equal(last.nextCursor, null);
  const rows = [...first.items, ...last.items];
  assert.deepEqual(rows.map(r => r.sortAt), ["2026-03-08T00:00:00.000Z", "2025-06-05T00:00:00.000Z"]);
  for (const r of rows) {
    assert.equal(r.timePrecision, "day");
    assert.equal(r.firstSeenAt, now());
    assert.equal(r.publishedAt, null);
    assert.equal(r.kind, "lead");
    assert.equal(r.summary, null);
  }
});

test("day-only press releases keep their calendar dates through rebuild, correction and rollback", async t => {
  const store = openAtlasStore(":memory:");
  t.after(() => store.close());
  const { db } = store, old = "1.1.2", next = "1.2.0";
  const now = () => "2026-12-27T06:00:00.000Z";
  installProjection(db, old);
  const source = buildSourceRegistry(loadConfig()).get("ustr-press");
  store.registerSources([source], now());
  const run = store.beginSourceRun(source, now());
  const data = [22, 23].map(day => `<li > 2026-12-${day} <br><a href="/about/policy-offices/press-office/press-releases/2026/december/news-${day}">Trade statement ${day}</a></li>`).join("");
  const { documents } = await source.run({ source, now, http: { getText: url => ({ url, status: 200, data, rawPayload: data }) } });
  assert.equal(documents.length, 2);
  for (const doc of documents) store.upsertDocument(doc, run, null, now());
  const order = version => db.prepare("SELECT sort_at FROM topic_projection WHERE version=? ORDER BY sort_at DESC").all(version).map(r => r.sort_at);
  rebuildBatch(db, 2, old);
  assert.deepEqual(order(old), [now(), now()]);
  assert.equal(installProjection(db, next).activeVersion, old);
  const partial = rebuildBatch(db, 1, next);
  assert.equal(partial.activeVersion, old);
  assert.deepEqual(installProjection(db, next), partial);
  assert.equal(rebuildBatch(db, 1, next).activeVersion, next);
  const day = n => `2026-12-${n}T00:00:00.000Z`;
  assert.deepEqual(order(next), [day(23), day(22)]);
  const correct = db.prepare("UPDATE documents SET raw_metadata_json=json_set(raw_metadata_json,'$.publication_day',?) WHERE title='Trade statement 22'");
  correct.run("2026-12-21");
  correct.run("2026-12-20");
  assert.equal(projectionStatus(db).remaining, 2);
  rebuildBatch(db, 2, next);
  assert.deepEqual(order(next), [day(23), day(20)]);
  assert.deepEqual(db.prepare("SELECT sort_at FROM topic_history WHERE version=? ORDER BY revision").all(next).map(r => r.sort_at), [day(22), day(21)]);
  for (const invalid of ["2026-02-29", "2026-01-02T00:00Z", "unknown", null]) {
    correct.run(invalid);
    rebuildBatch(db, 1, next);
    assert.deepEqual(order(next), [now(), day(23)]);
  }
  assert.equal(db.prepare("SELECT count(*) n FROM documents WHERE published_at IS NULL AND first_seen_at=?").get(now()).n, 2);
  assert.equal(installProjection(db, old).activeVersion, next);
  assert.equal(rebuildBatch(db, 2, old).activeVersion, old);
  assert.deepEqual(order(old), [now(), now()]);
  assert.equal(installProjection(db, next).activeVersion, old);
  assert.equal(rebuildBatch(db, 2, next).activeVersion, next);
  assert.deepEqual(order(next), [now(), day(23)]);
});
