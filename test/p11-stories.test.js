import test from "node:test";
import assert from "node:assert/strict";
import { openAtlasStore } from "../src/atlasStore.js";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { loadConfig } from "../src/config.js";
import { createIntelDocument } from "../src/documents/normalize.js";
import { rebuildBatch, installProjection, repairAiReaderBatch } from "../src/documents/projection.js";
import { reportAliases, reportRelation, reportKey } from "../src/documents/readerStories.js";
import { DatabaseSync } from "node:sqlite";
import { timelineCapabilities, readerJournal } from "../src/documents/timeline.js";

const now="2026-12-29T05:00:00.000Z";
function report(id,title,hours=0,extra={}) {
  const publishedAt=new Date(Date.parse(now)-hours*3600000).toISOString();
  return {document_id:id,title,source_id:id,published_at:publishedAt,
    signature:reportKey({title,publishedAt,documentType:"news"}),...extra};
}
const search="立委張明華國會辦公室遭搜索 檢調帶走文件";
const bail="張明華涉貪遭搜索約談 以100萬元交保";
const reduced="籌不出百萬交保金 張明華改降保28萬";
test("judicial developments cross midnight, not other cases or non-singleton event families",()=>{
  const group=[report("a",reduced,0,{event_id:"ev1",event_single:1}),report("b",bail,3),
    report("c",search,16,{event_id:"ev2",event_single:1})];
  assert.equal(reportRelation(group),"progression");
  const negative=[report("d","張明華涉詐欺遭約談"),report("e","張明華另案涉貪遭搜索約談"),
    report("f",bail,48),report("g","張明華出席預算審查"),report("h",bail.replace("明","銘")),
    report("i",search,17,{origin:"warning:12"})];
  const aliases=reportAliases([...group,...negative]);
  assert.deepEqual([...aliases],[["b","ev1"],["ev2","ev1"]]);
  group[0].event_single=0;
  assert.equal(reportAliases(group).size,0);
  assert.equal(reportRelation([report("a","高雄市議員張明華涉貪遭約談"),report("b","新竹市議員張明華涉貪交保")]),null);
});

test("station, district, institution and time distinguish otherwise similar incidents",()=>{
  const same=(a,b,h=1)=>reportAliases([report("a",a),report("b",b,h)]).size;
  assert.equal(same("台鐵新自強號第4車廂台南柳營站出軌","台鐵新自強號柳營站 7:20完成復軌",19),1);
  assert.equal(same("台鐵新自強號台南柳營站出軌","高鐵柳營站出軌調查"),0);
  assert.equal(same("台中大肚區火警母女獲救","台中大里區火警母女命危"),0);
  assert.equal(same("台中大肚區火警母女獲救","台中大肚透天厝火警 女嬰與母送醫"),1);
  assert.equal(same("台中大肚區火警母女獲救","台中大肚區火警母女送醫",14),0);
  assert.equal(same("台中榮總醫材收賄550萬遭起訴","中榮主任涉貪550萬起訴"),1);
  assert.equal(same("台中榮總醫材收賄550萬遭起訴","高榮主任涉貪550萬起訴"),0);
});

test("sliding incident windows cross New Year and include exactly 12 or 36 hours",()=>{
  const end=Date.parse("2027-01-01T00:03:00+08:00");
  for (const [a,b,hours] of [
    ["台北信義區大火母女獲救","台北信義區火警母女送醫",12],
    ["台鐵莒光號新竹站出軌 調查中","台鐵莒光號新竹站完成復軌",36],
    ["KL202 emergency landing investigation","KL202 emergency landing reported",12],
    [reduced,search,36]
  ]) {
    const item=(title,lag)=>report(title,title,(Date.parse(now)-end+lag)/3600000);
    const result=lag=>reportAliases([item(a,0),item(b,lag)]).size;
    assert.equal(result(6*60000),1,a);
    assert.equal(result(hours*3600000),1,a);
    assert.equal(result(hours*3600000+1),0,a);
  }
});

test("explicit publisher edition and correction match only the complete original headline",()=>{
  const title="소득세 과표구간 조정 추진…靑 월급쟁이 유리지갑 보호";
  const first=report("yonhap-politics",title,1),next=report("yonhap-local",title+"(종합)");
  assert.equal(reportRelation([next,first]),"progression");
  assert.equal(reportAliases([next,first]).size,1);
  assert.equal(reportAliases([{...next,source_id:"wire"},first]).size,0);
  const original=report("wire","Coastal management meeting postponed until June",2);
  const revised=report("wire","CORRECTED - "+original.title);
  assert.equal(reportRelation([revised,original]),"progression");
  assert.equal(reportRelation([revised,{...original,title:original.title+" 30"}]),null);
});

test("history resumes, aliases do not mutate canonical evidence, rollback and reapply",async t=>{
  const store=openAtlasStore(":memory:"),db=store.db;
  t.after(()=>store.close());
  const registry=buildSourceRegistry(loadConfig());
  const sources=["ltn-latest","cna-social","ttv-latest"].map(id=>({...registry.get(id),enabled:true}));
  store.registerSources(sources,now);
  const ids=[reduced,bail,search,"其他地方新聞"].map((title,i)=>{
    const source=sources[i%3],run=store.beginSourceRun(source,now);
    const doc=createIntelDocument(source,{title,externalId:String(i),documentType:"news",language:"zh-TW",
      url:"https://example.org/news/"+i,publishedAt:report(String(i),title,i*8).published_at},now);
    store.upsertDocument(doc,run,null,now);
    return doc.id;
  });
  rebuildBatch(db);
  const api=timelineCapabilities({store},()=>now);
  const page=(filters={})=>api.timeline({reader:true,...filters});
  for (const i of [0,2]) {
    db.prepare(`INSERT INTO events(id,event_type,title,primary_domain,lifecycle,verification_status,event_severity,confidence,
      first_seen_at,last_updated_at,geo_scope,derivation_method,derivation_version,created_at,updated_at,publication_status)
      VALUES(?,'sample','event','politics','ongoing','single_source','low',1,?,?,'global','test','1',?,?,'published')`)
      .run("event"+i,now,now,now,now);
    db.prepare("INSERT INTO event_evidence VALUES(?,?,'reporting',1,1)").run("event"+i,ids[i]);
  }
  const evidence=()=>db.prepare("SELECT revision,event_id,document_id FROM reader_rows ORDER BY document_id").all();
  const baseline=evidence();
  const verify=()=>{
    const hint=db.prepare("SELECT hint FROM reader_reports WHERE document_id=?").get(ids[1]).hint;
    assert.deepEqual(JSON.parse(hint).slice(1),[ids[0],122904,"progression"]);
    const first=page({limit:1});
    assert.equal(first.total,2);
    assert.deepEqual(first.items[0].relatedReports.map(r=>r.documentId),ids.slice(1,3));
    assert.equal(page({limit:1,cursor:first.nextCursor}).items[0].documentId,ids[3]);
    assert.deepEqual(evidence(),baseline);
  };
  verify();
  if (process.env.OLA_P11_PREVIOUS) {
    const prior=(await import(process.env.OLA_P11_PREVIOUS)).readerWriter;
    let state;
    do {state=repairAiReaderBatch(db,1,prior,122904);} while(!state.done);
    assert.equal(state.revisited,3);
    assert.equal(page().total,4);
  } else {
    db.exec("DELETE FROM reader_rules WHERE revision=122904; UPDATE reader_reports SET signature=NULL,hint=NULL,paired=0");
  }
  installProjection(db);
  assert.equal(rebuildBatch(db,1).readerRepairPending,true);
  installProjection(db);
  const state=()=>db.prepare("SELECT * FROM reader_repair WHERE revision=122904").get();
  assert.equal(state().scanned,1);
  while (rebuildBatch(db,1).readerRepairPending) {}
  assert.equal(state().revisited,3);
  const end=state();
  verify();
  installProjection(db);
  rebuildBatch(db);
  assert.deepEqual(state(),end);
});

test("newsroom action evidence links distinct reports across languages, not nearby products",()=>{
  const launch=report("a","NVIDIA launches new RTX 7090 GPU",0);
  const related=report("b","輝達宣布推出 RTX 7090 顯示卡",2);
  const different=report("c","輝達宣布推出 RTX 6090 顯示卡",2);
  const sameActor=report("d","輝達宣布推出全新伺服器",2);
  assert.equal(reportRelation([launch,related]),"event");
  assert.deepEqual([...reportAliases([launch,related,different,sameActor])],[["b","a"]]);
});

test("sparse report edges resume, split and respect visibility and individual paging",t=>{
  const store=openAtlasStore(":memory:"),db=store.db;
  t.after(()=>store.close());
  const registry=buildSourceRegistry(loadConfig());
  const sources=["ltn-latest","cna-social","ttv-latest"].map(id=>({...registry.get(id),enabled:true}));
  store.registerSources(sources,now);
  const ids=["河岸整建保護水質 山林步道護溪工程完工","山林步道護溪工程今日動工 河岸整建兼顧水質","河岸整建以外的新聞"]
    .map((title,i)=>{
      const source=sources[i],run=store.beginSourceRun(source,now);
      const doc=createIntelDocument(source,{title,externalId:String(i),documentType:"news",language:"zh-TW",
        url:"https://example.org/news/"+i,publishedAt:report(String(i),title,i).published_at},now);
      store.upsertDocument(doc,run,null,now);
      return doc.id;
    });
  rebuildBatch(db);
  const api=timelineCapabilities({store},()=>now);
  const page=(args={})=>api.timeline({reader:true,sort:"latest",limit:1,...args});
  function verify(){
    const first=page();
    assert.equal(first.total,2);
    assert.deepEqual(first.items[0].relatedReports.map(r=>r.documentId),[ids[1]]);
    assert.equal(page({cursor:first.nextCursor}).items[0].documentId,ids[2]);
    assert.equal(page({grouping:"reports"}).total,3);
    assert.deepEqual(api.timelineDetail({documentId:ids[1]}).storyTimeline.map(s=>s.ruleVersion),[122905,122905]);
  }
  verify();
  // A source replay can temporarily change the event reference without
  // changing either document. Keep the edge, recheck the gate on read.
  db.prepare("UPDATE reader_reports SET event_ref='example' WHERE document_id=?").run(ids[0]);
  db.prepare("UPDATE reader_reports SET event_ref=NULL WHERE document_id=?").run(ids[0]);
  verify();
  let state;
  do {state=repairAiReaderBatch(db,1,()=>()=>{},122905);} while(!state.done);
  assert.equal(page().total,3);
  installProjection(db);
  assert.equal(rebuildBatch(db,1).readerRepairPending,true);
  installProjection(db);
  while (rebuildBatch(db,1).readerRepairPending) {}
  verify();
  db.prepare("UPDATE sources SET enabled=0 WHERE id=?").run(sources[1].id);
  assert.equal(page().total,2);
  assert.equal(api.timelineDetail({documentId:ids[0]}).storyTimeline.length,1);
  db.prepare("DELETE FROM reader_reports WHERE document_id=?").run(ids[1]);
  assert.equal(db.prepare("SELECT count(*) n FROM reader_reports WHERE cross_key IS NOT NULL").get().n,0);
});

test("separate reports link later evidence in both directions without merging cards",t=>{
  const store=openAtlasStore(":memory:"),db=store.db;
  t.after(()=>store.close());
  const registry=buildSourceRegistry(loadConfig());
  const sources=["ltn-latest","cna-social","ttv-latest"].map(id=>({...registry.get(id),enabled:true}));
  store.registerSources(sources,now);
  const ids=["藝術節《海洋行動日記》海報惹議","主辦方回應《海洋行動日記》圖片問題","異地的展覽《海洋自然小調》主辦回應"]
    .map((title,i)=>{
      const source=sources[i],run=store.beginSourceRun(source,now);
      const doc=createIntelDocument(source,{title,externalId:String(i),documentType:"news",language:"zh-TW",
        url:"https://example.org/news/"+i,publishedAt:report(String(i),title,3-i).published_at},now);
      store.upsertDocument(doc,run,null,now);
      return doc.id;
    });
  rebuildBatch(db);
  const api=timelineCapabilities({store},()=>now);
  const verify=()=>{
    assert.equal(api.timeline({reader:true}).total,3);
    for(const i of [0,1]) {
      const steps=api.timelineDetail({documentId:ids[i]}).storyTimeline;
      assert.equal(steps.length,2);
      const other=steps.find(s=>s.documentId===ids[1-i]);
      assert.equal(other.relation,"progression");
      assert.equal(other.ruleVersion,122906);
    }
  };
  verify();
  let state;
  do {state=repairAiReaderBatch(db,1,()=>()=>{},122906);} while(!state.done);
  assert.equal(api.timelineDetail({documentId:ids[0]}).storyTimeline.length,1);
  installProjection(db);
  while(rebuildBatch(db,1).readerRepairPending) {}
  verify();
  db.prepare("UPDATE sources SET enabled=0 WHERE id=?").run(sources[1].id);
  assert.equal(api.timelineDetail({documentId:ids[0]}).storyTimeline.length,1);
});
test("a precise wire clock and dateline corroborate a syndicated title, not a bare minute",()=>{
  const title="能源價格稽核報告發布 全國檢討下一年度供電量";
  const wire=report("a",title,0,{published_at:"2026-12-28T03:09:46.000Z",summary:"（中央社記者）重要年度數據出爐，詳細能源價格列表今日刊登。"});
  const copy=report("b",title,0,{published_at:wire.published_at,representative_url:"https://tw.news.yahoo.com/story-030946234.html"});
  assert.equal(reportRelation([wire,copy]),"dispatch");
  assert.equal(reportRelation([{...wire,summary:null},copy]),null);
  const delayed={...copy,document_id:"reissued",published_at:"2026-12-28T05:01:00.000Z",
    representative_url:"https://tw.news.yahoo.com/story-050100234.html"};
  const linked=reportAliases([delayed,copy,wire]);
  assert.deepEqual([...linked],[["a","b"]]);
});

test("Reader archives displaced warning states by evidence and keeps corrections, additions and ordinary updates",()=>{
  const db=new DatabaseSync(":memory:");
  try {
    db.exec(`CREATE TABLE story_updates(sequence,story_version,story_id,event_id,change_type,verification_status,
      created_at,evidence_ids_json,event_severity,reason_codes_json,current_state_json)`);
    const insert=db.prepare("INSERT INTO story_updates VALUES(?,?,'story','event',?,'official_confirmed',?,?,'low','[]',?)");
    const a="doc:nws-alerts:a",b="doc:nws-alerts:b";
    let n=0;
    const add=(area,kind="story_updated",ids=[a],clock=area)=>insert.run(++n,n,kind,now,JSON.stringify(ids),
      JSON.stringify({lifecycle:"emerging",location:{id:area},occurred_at:clock,title:area}));
    for(let i=0;i<100;i++) add("other"+i);
    add("other","story_corrected");
    add("other");
    add("other","evidence_added",[a,b]);
    add("other","story_updated",[b]);
    add("live");
    add("different","severity_changed",[a],"live");
    add("live");
    add("live","evidence_added",[a,b]);
    const rows=readerJournal(db,"event");
    assert.deepEqual(rows.map(r=>r.sequence),[1,101,102,103,104,105,106,107,108]);
    assert.equal(rows[0].historySummary.lastSequence,100);
    assert.equal(rows[0].historySummary.changes.story_updated,100);
    assert.equal(rows.reduce((sum,r)=>sum+(r.historySummary?.count??1),0),n);
    assert.deepEqual(rows.filter(r=>!r.historySummary).map(r=>r.sequence),[101,103,105,106,107,108]);
    db.exec("UPDATE story_updates SET evidence_ids_json=replace(evidence_ids_json,'nws-alerts','news')");
    assert.equal(readerJournal(db,"event").length,n);
  } finally { db.close(); }
});
