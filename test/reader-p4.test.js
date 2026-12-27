import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { openAtlasStore } from "../src/atlasStore.js";
import { processSourceResult } from "../src/atlasPipeline.js";
import { loadConfig } from "../src/config.js";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { createIntelDocument } from "../src/documents/normalize.js";
import { rebuildBatch } from "../src/documents/projection.js";
import { timelineCapabilities } from "../src/documents/timeline.js";
import { topicCatalog, TOPIC_VERSION } from "../src/atlasClassification.js";
import { createVerificationDirectory } from "../scripts/lib/verification-output.mjs";

const now="2026-12-27T05:10:00.000Z";
function fixture(t,path=":memory:") {
  const store=openAtlasStore(path), db=store.db;
  t.after(()=>store.close());
  const source={...buildSourceRegistry(loadConfig()).get("ustr-press"),enabled:true};
  store.registerSources([source],now);
  const run=store.beginSourceRun(source,now);
  function document(i,title,extra={}) {
    return createIntelDocument(source,{title,externalId:String(i),url:"https://example.org/"+i,
      publishedAt:new Date(Date.parse(now)-60000*i).toISOString(),...extra},now);
  }
  function add(i,title,extra) {
    const doc=document(i,title,extra);
    store.upsertDocument(doc,run,null,now);
    return doc.id;
  }
  const api=timelineCapabilities({store},()=>now);
  const save=async (filters,muted=false)=>(await api.saveWatch({method:"POST",body:{name:"watch",filters,muted}})).item.id;
  function collect(indices) {
    const documents=indices.map(i=>document(i,"Alpha news "+i,{rawMetadata:{event_eligible:false}}));
    return processSourceResult(store,store.beginSourceRun(source,now),
      {source_id:source.id,fetches:[],documents,status:"success"},now);
  }
  return {db,add,collect,save,page:input=>api.timeline({reader:true,...input})};
}

for (const legacy of [true,false]) test("P4 mixed watch parameters, evidence winners, search rechecks, legacy="+legacy,async t=>{
  const {db,add,save,page}=fixture(t);
  if(legacy) db.exec("DROP INDEX reader_event_visibility");
  const ids=[
    add(1,"Japan Alpha"),
    add(2,"Japan second",{bodyExcerpt:"AlPha"}),
    add(3,"Japan Alpha blocked"),
    add(4,"Japan fourth",{summary:"Alpha"}),
    add(5,"Japan Alpha hidden",{rawMetadata:{rights:{usage_context:"personal_noncommercial"}}}),
    add(6,"Japan Alpha last"),
    add(7,"Japan other")
  ];
  rebuildBatch(db);
  const topic=topicCatalog[0];
  db.exec("DELETE FROM topic_links");
  for(const i of [0,1,2,4,5,6]) db.prepare("INSERT INTO topic_links VALUES(?,?,?)").run(TOPIC_VERSION,ids[i],topic.id);
  db.prepare(`INSERT INTO events(id,event_type,title,primary_domain,lifecycle,verification_status,event_severity,confidence,
    first_seen_at,last_updated_at,geo_scope,derivation_method,derivation_version,created_at,updated_at,publication_status)
    VALUES('ev','sample','event','technology','ongoing','multi_source','low',1,?,?,'global','test','1',?,?,'published')`).run(now,now,now,now);
  for(const id of ids.slice(0,2)) db.prepare("INSERT INTO event_evidence VALUES('ev',?,'reporting',1,1)").run(id);

  const byTopic=await save({topics:[topic.id]});
  const byGroup=await save({groups:[topic.groupId]});
  const muted=await save({topics:[topic.id]},true);
  const counts=scope=>Object.fromEntries(page({watchId:"all",countsOnly:true,...scope}).watchCounts.map(w=>[w.id,w.total]));
  const common={sources:["ustr-press"],excludeIds:[ids[6]],from:"2026-12-26T00:00:00Z"};
  assert.deepEqual(counts(common),{[byTopic]:3,[byGroup]:3,[muted]:0});
  const scope={...common,q:"ALpha",exclude:["blocked","missing"]};
  assert.deepEqual(counts(scope),{[byTopic]:2,[byGroup]:2,[muted]:0});
  const mixed=await save({topics:[topic.id],q:"second",exclude:["first"]});
  const text=await save({q:"fourth",exclude:["blocked"]});
  assert.deepEqual(counts(scope),{[byTopic]:2,[byGroup]:2,[muted]:0,[mixed]:1,[text]:1});
  assert.equal(page({...scope,watchId:mixed}).items[0].documentId,ids[1]);
  assert.equal(page({q:"fourth\nAlpha"}).items[0].id,ids[3]);
  const query={...scope,watchId:"all",limit:1};
  const first=page(query);
  assert.equal(first.total,3);
  assert.equal(first.items[0].documentId,ids[0]);
  const next=()=>page({...query,cursor:first.nextCursor});
  const second=next();
  assert.equal(second.items[0].id,ids[3]);
  assert.equal(page({...query,cursor:second.nextCursor}).items[0].id,ids[5]);
  db.exec("UPDATE reader_state SET epoch=epoch+1");
  assert.deepEqual(next().items,second.items);
  // Even a losing evidence edit changes the ordered fingerprint.
  add(2,"Japan second revised",{bodyExcerpt:"Alpha"});
  assert.throws(next,{status:409});
  rebuildBatch(db);
  assert.throws(next,{status:409});
  assert.deepEqual(page({...query,limit:10}).items.map(item=>item.id),["ev",ids[3],ids[5]]);
  db.exec("UPDATE events SET lifecycle='cancelled'");
  assert.equal(page(query).total,2);
});

test("P4 file reader holds a WAL snapshot while the owner publishes late arrivals and unchanged polls",t=>{
  const file=join(createVerificationDirectory("reader-p4"),"writer.db");
  const {db,add,collect}=fixture(t,file);
  const ids=Array.from({length:120},(_,i)=>add(i,"Alpha news "+i,{rawMetadata:{event_eligible:false}}));
  rebuildBatch(db);
  const store=openAtlasStore(file,{readOnly:true});
  t.after(()=>store.close());
  const api=timelineCapabilities({store},()=>now);
  const query={reader:true,q:"Alpha",limit:5};
  let cursor,round=0;
  const read=[];
  do {
    store.db.exec("BEGIN");
    try {
      store.db.prepare("SELECT cursor FROM topic_build WHERE active=1").get();
      const turn=collect([round,200+round]);
      assert.deepEqual([turn.insertedCount,turn.updatedCount],[1,1]);
      rebuildBatch(db);
      const result=api.timeline({...query,cursor});
      assert.equal(result.total,120);
      read.push(...result.items.map(i=>i.id));
      cursor=result.nextCursor;
      round++;
    } finally { store.db.exec("ROLLBACK"); }
  } while(cursor);
  assert.deepEqual(read,ids);
  assert.equal(api.timeline(query).total,120+round);
  const rare={reader:true,q:"news 11",exclude:["110","111","112","113","114","115","116","117","118"],limit:1};
  const first=api.timeline(rare);
  assert.equal(first.total,2);
  assert.equal(api.timeline({...rare,cursor:first.nextCursor}).items[0].id,ids[119]);
});
