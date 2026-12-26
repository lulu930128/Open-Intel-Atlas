import assert from "node:assert/strict";
import test from "node:test";
import { openAtlasStore } from "../src/atlasStore.js";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { loadConfig } from "../src/config.js";
import { createIntelDocument } from "../src/documents/normalize.js";

function fixture(t) {
  const store = openAtlasStore(":memory:");
  t.after(() => store.close());
  return store;
}

test("wildcard miss uses ordered text indexes and scans old databases sequentially without changing scoped or chronological reads", t => {
  const store = fixture(t);
  const prepare = store.db.prepare.bind(store.db);
  const plans = [];
  t.mock.method(store.db, "prepare", sql => {
    const statement = prepare(sql);
    const all = statement.all.bind(statement);
    statement.all = (...args) => {
      if (sql.includes("LIKE")) plans.push(prepare("EXPLAIN QUERY PLAN " + sql).all(...args).map(r => r.detail));
      return all(...args);
    };
    return statement;
  });
  const result = store.search("Codex Reset", 4);
  assert.deepEqual(result.documents, []);
  assert.ok(plans[0].some(line => /^SCAN d USING (?:COVERING )?INDEX idx_docs_search/.test(line)), plans[0].join("\n"));
  assert.ok(plans[0].some(line => line.includes("idx_doc_reported")));
  assert.deepEqual(plans.slice(1,3).map(p => p[0]), ["SCAN s USING INDEX idx_stories_search","SCAN e"]);
  store.db.exec("DROP INDEX idx_docs_search; DROP INDEX idx_stories_search; DROP INDEX idx_doc_reported");
  plans.length=0;
  assert.deepEqual(store.search("Codex Reset",4),result);
  assert.deepEqual(plans.slice(0,3).map(p => p[0]), ["SCAN d","SCAN s","SCAN e"]);
  store.listDocuments({ q:"Codex Reset", source:"fixture" });
  assert.ok(plans.at(-1).some(detail => detail.includes("SEARCH d USING INDEX")));
});

test("Gemini quota reset uses publication then explicit announcement before observation, including cursor and ranges", t => {
  const store = fixture(t);
  const source = buildSourceRegistry(loadConfig()).enabled[0];
  const at = "2026-12-26T04:00:00.000Z";
  const q = "Gemini quota reset";
  store.registerSources([source],at);
  const run = store.beginSourceRun(source,at);
  const day = n => "2026-12-" + n + "T00:00:00.000Z";
  const add = (id,publishedAt,reported,observedAt) => {
    const doc = createIntelDocument(source, { externalId:id,title:q+" "+id,url:"https://example.org/"+id,
      publishedAt,observedAt,rawMetadata:{reported_announcement_at:reported,time_precision:id==="missing"?"day":"second"} },at);
    store.upsertDocument(doc,run,null,at);
    return doc.id;
  };
  const older = add("older",null,day(20),day(26));
  const recent = add("recent",day(25),day(19),day(25));
  const middle = add("middle",null,"2026-12-24T08:00:00+08:00",day(26));
  const missing = add("missing",null,day(26),day(22));
  for (const legacy of [false,true]) {
    if (legacy) store.db.exec("DROP INDEX idx_doc_reported");
    assert.deepEqual(store.search(q,4).documents.map(x=>x.id),[recent,middle]);
    const p = store.listDocuments({q,limit:2});
    assert.equal(JSON.parse(Buffer.from(p.next_cursor,"base64url")).time,day(24));
    const rest = store.listDocuments({q,limit:2,cursor:p.next_cursor});
    assert.deepEqual(rest.items.map(x=>x.id),[missing,older]);
    assert.deepEqual(store.listDocuments({q,from:day(24),to:day(24)}).items.map(x=>x.id),[middle]);
  }
});

test("mixed search preserves title/summary matching, ties, pagination and duplicate alias semantics", t => {
  const store = fixture(t);
  const source = buildSourceRegistry(loadConfig()).enabled[0];
  const at = "2026-12-26T04:00:00.000Z";
  const q = "Codex Reset";
  store.registerSources([source],at);
  const run = store.beginSourceRun(source,at);
  for (let i = 0; i < 6; i++) {
    const doc = createIntelDocument(source, {
      externalId: String(i), title: i%2 ? "codex reset " + i : "Other " + i, summary: i%2 ? "Summary" : "CODEX RESET",
      url: "https://example.org/" + i, publishedAt: at
    }, at);
    store.upsertDocument(doc,run,null,at);
  }
  store.db.exec(`INSERT INTO entities (id,entity_type,canonical_name,metadata_json,created_at,updated_at)
    VALUES ('fixture','company','Other','{}','2026-01-01','2026-01-01');
    INSERT INTO entity_aliases(entity_id,alias) VALUES ('fixture','Codex Reset 1'),('fixture','Codex Reset 2')`);
  const result = store.search(q,4);
  const expected = store.listDocuments({ limit:6 }).items.map(i => i.id);
  assert.equal(expected.length,6);
  assert.deepEqual(result.documents.map(i => i.id),expected.slice(0,2));
  assert.deepEqual(result.entities.map(i => i.id),["fixture"]);
  const first = store.listDocuments({ q, limit:3 });
  const second = store.listDocuments({ q, limit:3, cursor:first.next_cursor });
  assert.deepEqual([...first.items, ...second.items].map(i => i.id), expected);
  assert.equal(second.next_cursor,null);
});
