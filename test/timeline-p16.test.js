import { classifyTopics } from "../src/atlasClassification.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { openAtlasStore, mergeDocumentMetadata } from "../src/atlasStore.js";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { loadConfig } from "../src/config.js";
import { createIntelDocument } from "../src/documents/normalize.js";
import { rebuildBatch } from "../src/documents/projection.js";
import { timelineCapabilities } from "../src/documents/timeline.js";
import { contentHash } from "../src/core/utils.js";

const at="2026-12-26T04:00:00.000Z";
function setup(t) {
  const store=openAtlasStore(":memory:");
  t.after(()=>store.close());
  const source=buildSourceRegistry(loadConfig()).enabled[0];
  store.registerSources([source],at);
  const run=store.beginSourceRun(source,at);
  const api=timelineCapabilities({store,config:{contentUsageContext:"personal_noncommercial"}},()=>at);
  function add(id,tail=id,metadata={}) {
    const doc=createIntelDocument(source,{externalId:id,title:"Claude Pro usage limits",url:"https://example.org/"+id,
      rawMetadata:{product:"Claude",revision_hash:contentHash(tail),...metadata}},at);
    store.upsertDocument(doc,run,null,at);
    rebuildBatch(store.db);
    return doc.id;
  }
  return {api,add,db:store.db};
}
test("snapshot excludes late inserts, rejects changed scope, revision or evidence regrouping",t=>{
  const {api,add,db}=setup(t);
  for (let n=0;n<8;n++) add(String(n));
  const first=api.timeline({limit:3});
  add("late");
  const next=api.timeline({limit:3,cursor:first.nextCursor});
  const end=api.timeline({limit:3,cursor:next.nextCursor});
  assert.equal(new Set([...first.items,...next.items,...end.items].map(i=>i.id)).size,8);
  assert.equal(end.remaining,0);
  assert.throws(()=>api.timeline({cursor:first.nextCursor,q:"new"}),{status:400});
  const id=next.items[0].id;
  db.prepare("UPDATE documents SET summary='edited',content_hash='edited' WHERE id=?").run(id);
  rebuildBatch(db);
  assert.throws(()=>api.timeline({cursor:first.nextCursor}),{code:"snapshot_changed"});
  const refreshed=api.timeline({limit:3});
  db.prepare(`INSERT INTO events(id,event_type,title,primary_domain,lifecycle,verification_status,event_severity,confidence,
    first_seen_at,last_updated_at,geo_scope,derivation_method,derivation_version,created_at,updated_at,publication_status)
    VALUES('e','sample','event','technology','ongoing','multi_source','low',1,?,?,'global','test','1',?,?,'published')`).run(at,at,at,at);
  for(const row of next.items) db.prepare("INSERT INTO event_evidence VALUES('e',?,'reporting',1,1)").run(row.id);
  assert.throws(()=>api.timeline({cursor:refreshed.nextCursor}),{code:"snapshot_changed"});
  const events=api.timeline({mode:"events"});
  assert.equal(events.total,1);
  assert.equal(events.items[0].evidence.length,3);
});
test("same URL trailing correction, withdrawal and original link remain traceable",t=>{
  const {api,add}=setup(t);
  assert.deepEqual(mergeDocumentMetadata({revision_hash:"a",tags:["obsolete"]},{revision_hash:"b",tags:["new"]},"mit-manufacturing").tags,["new"]);
  const metadata={rights:"Public Domain",original_url:"https://example.org/post",original_verified:false,evidence_kind:"secondary"};
  const id=add("a","tail1",metadata);
  add("a","tail2",{...metadata,provider_status:"corrected"});
  add("a","tail3",{...metadata,withdrawn:true});
  const {item,revisions}=api.timelineDetail({documentId:id});
  assert.equal(item.rights.notice,"Public Domain");
  assert.equal(item.evidence[0].originalVerified,false);
  assert.equal(item.evidence[0].originalUrl,metadata.original_url);
  assert.equal(item.kind,"lead");
  assert.equal(item.status,"withdrawn");
  assert.equal(revisions.length,3);
  assert.equal(revisions[1].claims[0].status,"corrected");
  assert.equal(new Set(revisions.map(r=>r.contentHash)).size,3);
});
test("upcoming and active compare instants per claim, including Taipei midnight",async t=>{
  const {api,add}=setup(t);
  const claim={type:"promotion",scope:["Pro"],status:"announced",effectiveFrom:"2026-12-26T13:00:00+08:00",effectiveTo:"2026-12-27T13:00:00+08:00"};
  add("a","1",{claims:[claim,{...claim,type:"quota_reset",effectiveFrom:"2026-12-26T01:00:00+08:00"}]});
  add("b","2",{claims:[{...claim,effectiveFrom:"2026-12-26",effectiveTo:"2026-12-27"}]});
  add("c","3",{claims:[{...claim,effectiveFrom:"2026-12-27",effectiveTo:"2026-12-27",originalTimeZone:"Asia/Taipei"}]});
  assert.equal(api.timeline({upcoming:true}).total,2);
  assert.equal(api.timeline({active:true,type:"promotion"}).total,0);
  assert.equal(api.timeline({active:true,type:"quota_reset"}).total,1);
  const {item}=await api.saveWatch({method:"POST",body:{name:"later",filters:{upcoming:true}}});
  assert.equal(api.timeline({watchId:item.id}).total,2);
  assert.equal(api.timeline({active:true}).items[0].claims[1].active,true);
});
test("Korean march remains a plan, Eastar outage is distinct and a reported deadline is not execution",()=>{
  const planned=classifyTopics({title:"학생 행진 계획"});
  assert.equal(planned.claims[0].status,"announced");
  assert.equal(planned.claims[0].type,"protest");
  const airline=classifyTopics({title:"易斯達航空報到系統當機"});
  assert.equal(airline.claims[0].type,"incident");
  assert.ok(airline.objects.some(o=>o.id==="kr.eastarjet"));
  const deadlineAt="2026-12-26T19:00:00.000Z";
  const reset=classifyTopics({title:"Claude",claims:[{type:"quota_reset",status:"reported",deadlineAt}]}).claims[0];
  assert.equal(reset.deadlineAt,deadlineAt);
  assert.equal(reset.startAt,null);
});
