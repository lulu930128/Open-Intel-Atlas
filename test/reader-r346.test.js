import test from "node:test";
import { sourceQuality } from "../src/atlasApi.js";
import assert from "node:assert/strict";
import { openAtlasStore } from "../src/atlasStore.js";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { loadConfig } from "../src/config.js";
import { createIntelDocument } from "../src/documents/normalize.js";
import { rebuildBatch, installProjection } from "../src/documents/projection.js";
import { timelineCapabilities } from "../src/documents/timeline.js";

const now="2026-10-15T13:00:00.000Z";
function fixture(t) {
  const store=openAtlasStore(":memory:"),db=store.db;
  t.after(()=>store.close());
  const registry=buildSourceRegistry(loadConfig());
  const sources=["ltn-latest","cna-world","bbc-world-rss"].map(id=>({...registry.get(id),enabled:true}));
  store.registerSources(sources,now);
  const runs=sources.map(src=>store.beginSourceRun(src,now));
  function add(n,title,site=0,extra={}) {
    const doc=createIntelDocument(sources[site],{externalId:String(n),title,documentType:"news",
      url:"https://example.org/news/"+n,publishedAt:new Date(Date.parse(now)-60000*n).toISOString(),
      language:site===2?"en":"zh-TW",...extra},now);
    store.upsertDocument(doc,runs[site],null,now);
    return doc.id;
  }
  const api=timelineCapabilities({store},()=>now);
  const page=(scope={})=>api.timeline({reader:true,...scope});
  const watch=async filters=>(await api.saveWatch({method:"POST",body:{filters,name:"reader",muted:false}})).item.id;
  return {store,db,page,watch,api,add};
}

test("daily developments survive different publishers, filters, counts, saved and opened scopes",async t=>{
  const {db,page,watch,api,add}=fixture(t);
  const id=await watch({q:"柳營"});
  const newest=add(1,"台鐵新自強號柳營站出軌 運安會立案調查");
  const middle=add(2,"台鐵柳營站出軌新自強號車廂拖往新營站 又發生馱運車脫落");
  const prior=add(3,"台鐵新自強號柳營站出軌 上午9時恢復雙線雙向通車",1);
  const other=add(4,"台鐵柳營站發生落石事故 交通受阻");
  add(5,"台鐵新自強號柳營站出軌搶修完成",1,{rawMetadata:{rights:{usage_context:"personal_noncommercial"}}});
  add(6,"台鐵新自強號柳營站出軌 立案調查",0,{publishedAt:"2026-10-15T14:00:00.000Z"});
  add(7,"Government announces emergency evacuation after power outage",2);
  add(8,"寒流來襲 20縣市低溫特報");
  add(9,"日本寒流 北陸大雪停駛");
  add(10,"台中市集不畏寒流");
  rebuildBatch(db);
  const home=page({limit:1});
  assert.equal(home.focus.documentId,newest);
  assert.deepEqual(home.highlights[0],home.focus);
  assert.ok(home.highlights.some(h=>h.language==="en"));
  assert.deepEqual(home.focus.relatedReports,home.items[0].relatedReports);
  assert.deepEqual(home.focus.relatedReports.map(r=>r.documentId),[middle,prior]);
  for (const r of home.focus.relatedReports) {
    assert.deepEqual(Object.keys(r).sort(),["documentId","sortAt","sourceName","title"]);
    assert.equal(api.timelineDetail(r).item.title,r.title);
  }
  assert.equal(page({q:"寒流"}).total,3);
  assert.equal(page({savedIds:[prior]}).items[0].documentId,prior);
  assert.equal(page({savedIds:[middle,prior]}).total,1);
  assert.equal(page({sources:["cna-world"]}).items[0].documentId,prior);
  assert.equal(page({watchId:id,excludeIds:[newest]}).items[0].id,other);
  const count=excludeIds=>page({watchId:"all",countsOnly:true,excludeIds}).watchCounts[0].total;
  assert.equal(count([]),2);
  assert.equal(count([prior]),1);
  const scope={watchId:"all",limit:1}, first=page(scope);
  assert.equal(first.total,2);
  assert.equal(first.focus,null);
  assert.equal(first.remaining,1);
  add(0,"台鐵新自強號柳營站出軌搶修完成");
  rebuildBatch(db);
  const next=page({...scope,cursor:first.nextCursor});
  assert.equal(next.items[0].id,other);
  assert.equal(next.remaining,0);
  assert.equal(next.nextCursor,null);
  add(2,"台鐵柳營站售票處改建");
  rebuildBatch(db);
  assert.throws(()=>page({...scope,cursor:first.nextCursor}),{status:409});
  assert.equal(page(scope).total,3);
});

test("conflicting train numbers, duplicate labels and unrelated dates stay distinct",t=>{
  const {db,page,add}=fixture(t);
  add(1,"台鐵123車次花蓮站出軌 搶修完成");
  add(2,"台鐵321車次花蓮站出軌 立案調查",1);
  add(3,"市民活動中心年度最新重要公告與通知");
  add(4,"市民活動中心年度最新重要公告與通知",1);
  add(5,"AB123 emergency landing investigation",2);
  add(1440,"AB123 emergency landing",2);
  rebuildBatch(db);
  assert.equal(page().total,6);
  assert.equal(page().items.some(item=>item.relatedReports),false);
});

test("dispatch needs context, not independent confirmation; amendment, deletion and projection replay",t=>{
  const {db,page,add}=fixture(t);
  const title="經濟部宣布明年起全面調整進口稅率至12%";
  const summary="經濟部今日說明明年度施行的詳細辦法以及相關產業適用條件。";
  const a=add(1,title,0,{summary}), b=add(2,title,1,{summary});
  rebuildBatch(db);
  const paired=()=>db.prepare("SELECT count(*) n FROM reader_reports WHERE paired=1").get().n;
  assert.equal(paired(),2);
  const home=page();
  assert.equal(home.total,1);
  assert.equal(home.focus.relatedReports[0].documentId,b);
  assert.equal(home.focus.verification,null);
  assert.doesNotMatch(home.focus.reason,/多來源|佐證/);
  const signature=()=>db.prepare("SELECT signature FROM reader_reports WHERE document_id=?").get(a).signature;
  const old=signature();
  add(1,"經濟部宣布全面調整不同產業的新規定");
  rebuildBatch(db);
  assert.notEqual(signature(),old);
  assert.equal(paired(),0);
  assert.equal(page().total,2);
  add(1,title,0,{summary});
  rebuildBatch(db);
  assert.equal(paired(),2);
  db.exec("DELETE FROM reader_reports; DELETE FROM reader_rules WHERE revision=1227; UPDATE reader_rows SET focus=0,categories=',,',direct=',,'");
  assert.equal(installProjection(db).remaining,2);
  rebuildBatch(db,1);
  assert.equal(installProjection(db).remaining,1);
  rebuildBatch(db);
  assert.equal(installProjection(db).remaining,0);
  assert.deepEqual(page().focus,home.focus);
  db.prepare("DELETE FROM topic_projection WHERE document_id=?").run(b);
  assert.equal(paired(),0);
  assert.equal(page().items[0].relatedReports,undefined);
});

test("same flight developments and adjacent-day empty recommendations",t=>{
  const {db,page,add}=fixture(t);
  add(1,"AB123 emergency landing investigation begins",2);
  add(2,"AB123 emergency landing at the airport",2);
  add(3,"AB124 emergency landing at the airport",2);
  rebuildBatch(db);
  assert.equal(page().total,2);
  assert.equal(page().items[0].relatedReports.length,1);
  const tomorrow=timelineCapabilities({store:{db}},()=>"2026-10-15T16:00:00.000Z").timeline({reader:true});
  assert.equal(tomorrow.focus,null);
  assert.deepEqual(tomorrow.highlights,[]);
  assert.equal(tomorrow.total,2);
});

test("same-day alerts with matching headlines lack dispatch evidence when the leads contradict",t=>{
  const {db,page,add}=fixture(t);
  const title="氣象署發布高溫警報 今日多地可能超過38度";
  add(1,title,0,{summary:"北部地區出現焚風，警報範圍限北部地區。"});
  add(2,title,1,{summary:"中南部未來兩天持續高溫，北部不在警報範圍。"});
  rebuildBatch(db);
  assert.equal(page().total,2);
  assert.ok(page().items.every(r=>!r.relatedReports));
});

test("canonical event and lead share a wire, keep distinct IDs and all matched evidence",async t=>{
  const {db,page,add,watch,api}=fixture(t);
  const title="外交部：台灣管轄東部海域逾70年 中國破壞區域安全";
  const lead=add(1,title);
  const eventDoc=add(2,title,1,{summary:"（中央社記者北部報導）外交部說明台灣管轄東部海域，呼籲維護區域安全。"});
  const other=add(3,"外交部提醒旅客留意海外安全");
  rebuildBatch(db);
  db.prepare(`INSERT INTO events(id,event_type,title,primary_domain,lifecycle,verification_status,event_severity,confidence,
    first_seen_at,last_updated_at,geo_scope,derivation_method,derivation_version,created_at,updated_at,publication_status)
    VALUES('e','sample','event','politics','ongoing','single_source','low',1,?,?,'global','test','1',?,?,'published')`).run(now,now,now,now);
  db.prepare("INSERT INTO event_evidence VALUES('e',?,'reporting',1,1)").run(eventDoc);
  await watch({q:"外交部"});
  assert.equal(page({watchId:"all",countsOnly:true}).watchCounts[0].total,2);
  assert.equal(page({savedIds:["e"]}).items[0].documentId,eventDoc);
  assert.equal(page({savedIds:[eventDoc]}).items[0].id,eventDoc);
  assert.equal(page({excludeIds:[eventDoc]}).items[0].id,lead);
  assert.equal(page({excludeIds:["e"]}).items[0].id,other);
  assert.equal(page({excludeIds:[lead]}).items[0].id,other);
  const first=page({limit:1});
  assert.equal(first.items[0].id,lead);
  assert.equal(first.items[0].relatedReports[0].documentId,eventDoc);
  const detail=api.timelineDetail({documentId:lead});
  assert.deepEqual(detail.storyTimeline.map(step=>step.documentId),[eventDoc,lead]);
  assert.equal(detail.storyTimeline[1].role,"reprint");
  const raw=page({grouping:"reports",limit:1});
  assert.equal(raw.total,3);
  assert.throws(()=>page({cursor:raw.nextCursor}),{status:400});
  const next=page({grouping:"reports",cursor:raw.nextCursor});
  assert.deepEqual(next.items.map(row=>row.id),[eventDoc,other]);
  assert.ok(next.items.every(row=>!row.relatedReports));
  assert.equal(page({cursor:first.nextCursor,limit:1}).items[0].id,other);
  assert.equal(page({mode:"events"}).items[0].id,"e");
  db.exec("UPDATE events SET lifecycle='cancelled'");
  assert.throws(()=>page({cursor:first.nextCursor,limit:1}),{status:409});
  assert.equal(page().items[0].relatedReports,undefined);
  assert.equal(api.timelineDetail({documentId:lead}).storyTimeline.length,1);
});
test("official identifiers partition legacy event fan-in without bypassing lifecycle or personal scopes",async t=>{
  const store=openAtlasStore(":memory:"),db=store.db;
  t.after(()=>store.close());
  const source={...buildSourceRegistry(loadConfig()).get("jp-jma-eqvol"),enabled:true};
  store.registerSources([source],now);
  const run=store.beginSourceRun(source,now);
  const ids=["jma:a","jma:b","jma:a","jma:a","jma:a",null,null,"jma:hidden"].map((eventKey,i)=>{
    const doc=createIntelDocument(source,{externalId:String(i),title:"震源・震度情報",eventKey,
      rawMetadata:i===7?{rights:{usage_context:"personal_noncommercial"}}:{},
      url:"https://example.org/report/"+i,publishedAt:new Date(Date.parse(now)-i*60000).toISOString()},now);
    store.upsertDocument(doc,run,null,now);
    return doc.id;
  });
  rebuildBatch(db);
  db.prepare(`INSERT INTO events(id,event_type,title,primary_domain,lifecycle,verification_status,event_severity,confidence,
    first_seen_at,last_updated_at,geo_scope,derivation_method,derivation_version,created_at,updated_at,publication_status)
    VALUES('eq','hazards.earthquake','event','hazards','ongoing','single_source','low',1,?,?,'global','test','1',?,?,'published')`).run(now,now,now,now);
  for (const id of ids) db.prepare("INSERT INTO event_evidence VALUES('eq',?,'observation',1,1)").run(id);
  const api=timelineCapabilities({store},()=>now);
  const page=(args={})=>api.timeline({reader:true,...args});
  await api.saveWatch({method:"POST",body:{name:"earthquakes",filters:{sources:[source.id]}}});
  const watch={watchId:"all",countsOnly:true};
  db.exec("INSERT INTO event_locations(id,event_id,country_code,geometry_type,confidence) VALUES('wrong','eq','US','point',1)");
  db.prepare("UPDATE reader_rows SET direct=',JP,ASIA,' WHERE document_id=?").run(ids[1]);
  for (const legacy of [false,true]) {
    if (legacy) db.exec("DROP TRIGGER reader_report_move; DROP TABLE reader_reports");
    const first=page({limit:1});
    assert.equal(first.total,4);
    assert.equal(first.items[0].id,ids[0]);
    assert.equal(first.items[0].eventId,"eq");
    assert.ok(!first.items[0].directRegions.includes("US"));
    assert.equal(page({regions:["US"]}).total,0);
    assert.equal(page({regions:["JP"]}).items.some(i=>i.id===ids[1]),true);
    assert.deepEqual(first.items[0].relatedReports.map(r=>r.documentId),ids.slice(2,5));
    const detail=api.timelineDetail({documentId:ids[0]});
    assert.equal(detail.item.id,ids[0]);
    assert.equal(detail.item.evidence.length,4);
    assert.equal(detail.revisions.length,4);
    assert.equal(page({cursor:first.nextCursor,limit:1}).items[0].id,ids[1]);
    assert.equal(page({q:"震源",mode:"events"}).total,4);
    assert.equal(page(watch).watchCounts[0].total,4);
    assert.equal(page({...watch,excludeIds:[ids[0]]}).watchCounts[0].total,3);
    assert.equal(page({savedIds:["eq"]}).total,4);
    assert.equal(page({savedIds:[ids[3]]}).items[0].documentId,ids[3]);
    assert.equal(page({excludeIds:["eq"]}).total,0);
    assert.equal(page({excludeIds:[ids[3]]}).total,3);
    db.exec("UPDATE events SET lifecycle='cancelled'");
    assert.equal(page().total,0);
    assert.throws(()=>page({cursor:first.nextCursor}),{status:409});
    db.exec("UPDATE events SET lifecycle='ongoing'");
  }
});

test("quality distinguishes missing polls from a fresh 304 and hides private documents", t=>{
  const {db,add}=fixture(t);
  const first=add(2,"台北捷運宣布加班車");
  add(1,"內部公告",0,{rawMetadata:{rights:{usage_context:"personal_noncommercial"}}});
  rebuildBatch(db);
  db.prepare("UPDATE source_runs SET status='success',http_status=304,not_modified=1,finished_at=?").run(now);
  const source={id:"ltn-latest",enabled:true,cadence_ms:60000,health:{expected_next_at:now},media_policy:{}};
  const writes=db.prepare("SELECT total_changes() n");
  const before=writes.get().n;
  sourceQuality(db,[source],"unreviewed",now);
  assert.equal(source.quality.activity,"unchanged");
  assert.equal(source.quality.runs[0].issue,null);
  assert.equal(source.quality.sample.size,1);
  assert.equal(source.quality.sample.documentId,first);
  assert.equal(source.quality.history.state,"unknown");
  sourceQuality(db,[source],"unreviewed","2026-10-15T14:00:00.000Z");
  assert.equal(source.quality.activity,"stalled");
  assert.equal(writes.get().n,before);
});

test("two original Stories, separate event journals, one reversible Reader relationship",async t=>{
  const {store,db,page,watch,api,add}=fixture(t);
  const ids=[add(1,"台鐵新自強號柳營站出軌 運安會立案調查"),
    add(2,"台鐵新自強號柳營站出軌 上午恢復雙線通車",1)];
  rebuildBatch(db);
  const stories=ids.map((id,i)=>{
    const doc=db.prepare("SELECT * FROM documents WHERE id=?").get(id);
    const story=store.createStory(doc,"test","1",now);
    store.linkDocumentToStory(story,id,1,true,now);
    const event="event:"+i;
    db.prepare(`INSERT INTO events(id,event_type,title,primary_domain,lifecycle,verification_status,event_severity,confidence,
      first_seen_at,last_updated_at,geo_scope,derivation_method,derivation_version,created_at,updated_at,publication_status)
      VALUES(?,'sample','event','politics','ongoing','single_source','low',1,?,?,'global','test','1',?,?,'published')`).run(event,now,now,now,now);
    db.prepare("INSERT INTO event_evidence VALUES(?,?,'reporting',1,1)").run(event,id);
    const state={id:event,primary_domain:"politics",verification_status:"single_source",event_severity:"low",evidence_ids:[id],entity_ids:[]};
    store.recordStoryUpdate(story,null,state,now);
    if (i===0) store.recordStoryUpdate(story,state,{...state,verification_status:"corrected"},now);
    return story;
  });
  await watch({q:"柳營"});
  assert.equal(page({watchId:"all",countsOnly:true}).watchCounts[0].total,1);
  assert.equal(page({watchId:"all"}).total,1);
  assert.equal(page({grouping:"reports"}).total,2);
  assert.deepEqual(page().items[0].relatedReports.map(i=>i.documentId),[ids[1]]);
  for(const [i,story] of stories.entries()) {
    const links=api.storyWithRelations(story).related_stories;
    assert.equal(links.length,1);
    assert.equal(links[0].related_story_id,stories[1-i]);
    assert.equal(links[0].rule_version,122904);
    const timeline=api.timelineDetail({documentId:ids[i]}).storyTimeline;
    assert.deepEqual(timeline.map(step=>step.sequence),[1,2,3]);
    assert.equal(timeline[1].role,"correction");
    assert.equal(timeline[1].version,2);
  }
  db.exec("UPDATE sources SET enabled=0 WHERE id='cna-world'");
  assert.equal(api.storyWithRelations(stories[0]).related_stories,undefined);
  assert.equal(api.timelineDetail({documentId:ids[0]}).storyTimeline.length,2);
});
