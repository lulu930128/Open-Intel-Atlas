import assert from "node:assert/strict";
import test from "node:test";
import { openAtlasStore } from "../src/atlasStore.js";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { loadConfig } from "../src/config.js";
import { createIntelDocument } from "../src/documents/normalize.js";
import { installProjection, rebuildBatch } from "../src/documents/projection.js";
import { timelineCapabilities } from "../src/documents/timeline.js";
import { topicCatalog } from "../src/atlasClassification.js";

test("ordered scan, event-first and text-first choose the same permitted evidence",t=>{
  const store=openAtlasStore(":memory:"), {db}=store;
  t.after(()=>store.close());
  const at="2026-12-26T04:00:00.000Z";
  const src=buildSourceRegistry(loadConfig()).enabled[0];
  store.registerSources([src],at);
  const run=store.beginSourceRun(src,at);
  const ids=[];
  for(let i=0;i<5;i++){
    const doc=createIntelDocument(src,{title:"Claude Code "+i,url:"https://example.org/"+i,
      bodyExcerpt:"searchable phrase",publishedAt:"2026-12-2"+i+"T00:00:00.000Z",
      rawMetadata:i===4?{rights:{usage_context:"personal_noncommercial"}}:{}},at);
    store.upsertDocument(doc,run,null,at);
    ids.push(doc.id);
  }
  rebuildBatch(db);
  db.exec("CREATE INDEX IF NOT EXISTS timeline_order ON topic_projection(version,sort_at DESC,document_id DESC,revision,usage_context)");
  db.prepare(`INSERT INTO events(id,event_type,title,primary_domain,lifecycle,verification_status,event_severity,confidence,
    first_seen_at,last_updated_at,geo_scope,derivation_method,derivation_version,created_at,updated_at,publication_status)
    VALUES('e','sample','event','technology','ongoing','multi_source','low',1,?,?,'global','test','1',?,?,'published')`).run(at,at,at,at);
  for(const id of ids.slice(2)) db.prepare("INSERT INTO event_evidence VALUES('e',?,'reporting',1,1)").run(id);
  const api=timelineCapabilities({store},()=>at);
  const all=api.timeline({limit:1});
  assert.equal(all.total,3);
  assert.equal(all.items[0].documentId,ids[3]);
  assert.equal(all.items[0].evidence.length,2);
  assert.deepEqual(api.timeline({mode:"events"}).items,all.items);
  assert.deepEqual(api.timeline({q:"searchable phrase",mode:"events"}).items,all.items);
  assert.deepEqual(api.timeline({cursor:all.nextCursor}).items,api.timeline({mode:"leads"}).items);
  assert.deepEqual(api.timeline({groups:["ai"]}).items,api.timeline({}).items);
  assert.deepEqual(all.items[0].topics,all.items[0].topicEvidence.map(o=>o.id));
  assert.equal(api.timeline({topics:topicCatalog.map(o=>o.id)}).total,3);
  assert.throws(()=>api.timeline({topics:[...topicCatalog.map(o=>o.id),"ai.coding"]}),{status:400});
  for (const field of ["groups","objects","sources","exclude"]) {
    assert.throws(()=>api.timeline({[field]:Array(115).fill("ai")}),{status:400});
  }

  // Inspect this capability's actual SQL, including the event detail lookup.
  const plans=[];
  const observed={prepare(sql) {
    const stmt=db.prepare(sql);
    if(sql.includes("p.sort_at sort")||sql.includes("ee.evidence_role role")){
      const plan = db.prepare("EXPLAIN QUERY PLAN "+sql);
      const method = sql.includes("p.sort_at sort") ? "iterate" : "all";
      const execute=stmt[method].bind(stmt);
      stmt[method]=(...args)=>{
        plans.push(plan.all(...args).map(row=>row.detail));
        return execute(...args);
      };
    }
    return stmt;
  }};
  const traced=timelineCapabilities({store:{db:observed}},()=>at);
  const query={q:"searchable phrase",sources:[src.id],limit:1};
  const page=traced.timeline(query);
  assert.deepEqual(page.items,all.items);
  assert.ok(plans[0].some(detail=>detail.includes("topic_by_source")));
  assert.match(plans[1][0],/SEARCH ee .*event_id=/);
  assert.ok(plans[1].some(detail=>detail.includes("version=? AND document_id=?")));
  assert.deepEqual(traced.timelineDetail({documentId:ids[3]}).item,page.items[0]);
  assert.deepEqual(traced.timeline({...query,cursor:page.nextCursor}).items.map(i=>i.documentId),[ids[1]]);
  db.exec("DROP INDEX topic_by_source");
  assert.deepEqual(api.timeline(query),page);
});

test("unrestricted search keeps prior titles while new rules are building, then sees the amendment",t=>{
  const store=openAtlasStore(":memory:"), {db}=store;
  t.after(()=>store.close());
  const at="2026-12-26T04:00:00.000Z";
  const src=buildSourceRegistry(loadConfig()).enabled[0];
  store.registerSources([src],at);
  const run=store.beginSourceRun(src,at);
  const doc=createIntelDocument(src,{title:"Forest fires",url:"https://example.org/fire",
    summary:"regional alert",bodyExcerpt:"continued tomorrow"},at);
  store.upsertDocument(doc,run,null,at);
  rebuildBatch(db);
  const {timeline}=timelineCapabilities({store},()=>at);
  assert.equal(timeline({q:"forest FIRES"}).total,1);
  assert.equal(timeline({q:"regional alert",exclude:["tomorrow"]}).total,0);
  assert.equal(timeline({q:"tomorrow",exclude:["extinguished"]}).total,1);
  installProjection(db,"next-perf-test");
  db.prepare("UPDATE documents SET title='Extinguished' WHERE id=?").run(doc.id);
  assert.equal(timeline({q:"forest fires"}).total,1);
  assert.equal(timeline({q:"extinguished"}).total,0);
  assert.equal(rebuildBatch(db,20,"next-perf-test").remaining,0);
  assert.equal(timeline({q:"forest fires"}).total,0);
  assert.equal(timeline({q:"extinguished"}).total,1);
});
