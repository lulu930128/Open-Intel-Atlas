import assert from "node:assert/strict";
import test from "node:test";
import { initializeAtlasSchema, SCHEMA_VERSION } from "../src/atlasSchema.js";
import { openAtlasStore } from "../src/atlasStore.js";

const indexes = [
  "idx_event_locations_event", "idx_event_stories_story", "idx_events_latest", "idx_documents_latest"
];

test("現有資料庫重開會補上新聞索引，不改寫既有版本紀錄", t => {
  const store = openAtlasStore(":memory:");
  t.after(() => store.close());
  const { db } = store;
  const versions = () => db.prepare("SELECT * FROM schema_migrations ORDER BY version").all();
  const before = versions();
  assert.equal(before.at(-1).version, SCHEMA_VERSION);
  for (const index of indexes) db.exec("DROP INDEX " + index);
  initializeAtlasSchema(db);
  initializeAtlasSchema(db);
  assert.deepEqual(versions(), before);
  const installed = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map(row => row.name));
  for (const index of indexes) assert.ok(installed.has(index), index);
  const columns = db.prepare("PRAGMA index_info('idx_event_locations_event')").all();
  assert.deepEqual(columns.map(column => column.name), ["event_id", "is_primary", "country_code"]);
});

function reader(t) {
  const store = openAtlasStore(":memory:");
  t.after(() => store.close());
  const prepare = store.db.prepare.bind(store.db);
  let plan;
  t.mock.method(store.db, "prepare", sql => {
    const params = Array(sql.match(/\?/g)?.length ?? 0).fill(null);
    plan = prepare("EXPLAIN QUERY PLAN " + sql).all(...params).map(row => row.detail).join("\n");
    return prepare(sql);
  });
  return query => { plan = ""; query(store); return plan; };
}

test("精選、地區清單與事件詳情依事件 ID 查找地點，避免逐筆全表掃描", t => {
  const explain = reader(t);
  for (const plan of [
    explain(store => store.newsroomCandidates("technology", "2026-12-12T12:00:00Z", "2026-12-19T12:00:00Z")),
    explain(store => store.listEvents({ limit: 5, relevance_regions: ["TW", "US"] })),
    explain(store => store.getEvent("event:fixture"))
  ]) {
    assert.match(plan, /SEARCH el USING (?:COVERING )?INDEX idx_event_locations_event/);
    assert.doesNotMatch(plan, /SCAN el\b/);
  }
});

test("地區新聞先按故事查找事件，最新清單使用時間與 ID 索引", t => {
  const explain = reader(t);
  const filters = { limit: 5, relevance_regions: ["TW", "US"], order: "latest" };
  const stories = explain(store => store.listStories(filters));
  assert.match(stories, /SEARCH es USING (?:COVERING )?INDEX idx_event_stories_story \(story_id=\?\)/);
  const events = explain(store => store.listEvents(filters));
  const documents = explain(store => store.listDocuments({ limit: 5 }));
  assert.match(events, /USING INDEX idx_events_latest/);
  assert.match(documents, /USING INDEX idx_documents_latest/);
  for (const plan of [events, documents]) assert.doesNotMatch(plan, /TEMP B-TREE FOR ORDER BY/);
});
