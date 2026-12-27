import test from "node:test";
import assert from "node:assert/strict";
import { openAtlasStore } from "../src/atlasStore.js";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { loadConfig } from "../src/config.js";
import { createIntelDocument } from "../src/documents/normalize.js";
import { rebuildBatch } from "../src/documents/projection.js";
import { timelineCapabilities } from "../src/documents/timeline.js";
import { readerFocusScore } from "../src/atlasNewsroom.js";

const now="2026-12-27T04:00:00.000Z";
function fixture(t){
  const store=openAtlasStore(":memory:"), db=store.db;
  t.after(()=>store.close());
  const src={...buildSourceRegistry(loadConfig()).get("ustr-press"),enabled:true};
  store.registerSources([src],now);
  const run=store.beginSourceRun(src,now);
  let seq=0;
  function add(title,minutes=0,rawMetadata={}){
    const id=String(++seq);
    const doc=createIntelDocument(src,{externalId:id,title,url:"https://example.org/"+id,rawMetadata,
      publishedAt:new Date(Date.parse(now)-minutes*60000).toISOString()},now);
    store.upsertDocument(doc,run,null,now);
    return doc.id;
  }
  const api=timelineCapabilities({store},()=>now);
  const page=(q={})=>api.timeline({reader:true,...q});
  const save=async (filters,muted=false)=> (await api.saveWatch({method:"POST",body:{filters,muted,name:"test"}})).item;
  return {db,api,page,save,add};
}

test("empty, all muted, muted UUID, empty saved and counts-only queries stay empty",async t=>{
  const {page,save,db,add}=fixture(t);
  for(let n=0;n<80;n++)add("日本 科技 "+n);
  rebuildBatch(db);
  assert.equal(page().total,80);
  const counts=()=>page({watchId:"all",countsOnly:true}).watchCounts;
  assert.deepEqual(counts(),[]);
  const all=page({watchId:"all"});
  const w=await save({},true);
  for(const p of [all,page({watchId:"all"}),page({watchId:w.id}),page({savedIds:[]}),page({mode:"events"})]){
    assert.deepEqual([p.total,p.remaining,p.items,p.nextCursor,p.focus],[0,0,[],null,null]);
  }
  assert.deepEqual(counts(),[{id:w.id,total:0,muted:true}]);
  assert.deepEqual(page({reader:true,watchId:"all",regions:["US"],countsOnly:true}).watchCounts,counts());
  for(let i=0;i<64;i++)await save({},true);
  const batches=page({watchId:"all",regions:["US"],countsOnly:true}).watchCounts;
  assert.equal(batches.length,65);
  assert.ok(batches.every(w=>w.muted && w.total===0));
});

test("reader snapshot: active OR union intersects global scope, unopened/saved, late insert, 409 and end",async t=>{
  const {db,page,save,add,api}=fixture(t);
  const jp=await save({regions:["JP"],category:"ai"});
  await save({regions:["EUROPE"]});
  await save({category:"ai",regions:["ASIA"]});
  const muted=await save({category:"finance"},true);
  for(let n=0;n<40;n++)add("台股財報 "+n,n);
  const ids=Array.from({length:14},(_,i)=>add((i%2?"日本 AI 模型 ":"歐洲 AI 模型 ")+i,1440*(i+1)));
  add("日本 AI 模型 hidden",0,{rights:{usage_context:"personal_noncommercial"}});
  const indirect=add("產業動態",44,{affected_countries:[{country_code:"US",impact:"indirect",evidence_ref:"ref"}]});
  rebuildBatch(db);
  assert.equal(page({regions:["US"]}).total,0);
  assert.equal(page({regions:["US"],includeRelated:true}).items[0].id,indirect);
  assert.equal(page({watchId:jp.id,regions:["EUROPE"]}).total,0);
  assert.equal(page({watchId:jp.id,regions:["ASIA","US"],category:"technology"}).total,7);
  assert.equal(page({watchId:jp.id,category:"finance"}).total,0);
  assert.equal(page({watchId:jp.id,q:"日本"}).total,7);
  assert.equal(page({watchId:jp.id,mode:"leads"}).total,7);
  assert.deepEqual(page({savedIds:[ids[0],ids[13]],regions:["JP"]}).items.map(r=>r.id),[ids[13]]);
  const scope={watchId:"all",limit:3,excludeIds:[ids[1]]};
  const first=page(scope), opened=new Set(scope.excludeIds);
  assert.equal(first.total,13);
  opened.add(first.items[0].id);
  const counts=page({...scope,countsOnly:true,excludeIds:[...opened]}).watchCounts;
  assert.equal(counts.find(w=>w.id===jp.id).total,6);
  assert.equal(counts.find(w=>w.id===muted.id).total,0);
  assert.equal(counts.reduce((sum,w)=>sum+w.total,0),18);
  add("日本 AI 插入",20000); rebuildBatch(db);
  const read=[...first.items];
  let p=first;
  while(p.nextCursor){
    p=page({...scope,cursor:p.nextCursor});
    assert.equal(p.snapshot,first.snapshot);
    read.push(...p.items);
    assert.equal(p.remaining,13-read.length);
  }
  assert.deepEqual(read.map(i=>i.id),ids.filter(id=>id!==ids[1]));
  const next={...scope,cursor:first.nextCursor};
  db.exec("UPDATE reader_state SET epoch=epoch+1");
  const unchanged=page(next);
  assert.deepEqual(unchanged.items.map(r=>r.id),read.slice(3,6).map(r=>r.id));
  assert.equal(page({...scope,cursor:unchanged.nextCursor}).items[0].id,read[6].id);
  assert.throws(()=>page({...next,regions:["JP"]}),{status:400});
  assert.throws(()=>page({...next,excludeIds:[...opened]}),{status:400});
  db.prepare("UPDATE documents SET title='日本 AI corrected' WHERE id=?").run(ids[13]);
  assert.throws(()=>page(next),{status:409});
  rebuildBatch(db);
  assert.throws(()=>page(next),{status:409});
  const again=page(scope);
  await api.saveWatch({method:"PUT",id:jp.id,body:{...jp,muted:true}});
  assert.throws(()=>page({...scope,cursor:again.nextCursor}),{status:409});
});

test("focus uses a dated candidate beyond 30 newer reports, independent of limit and quota resets",t=>{
  const {db,page,add}=fixture(t);
  for(let i=0;i<45;i++)add("台股財報 "+i,i);
  add("Codex quota reset",0);
  add("GPT-9.0 is here",5000);
  const yesterday=add("GPT-6.3 is here",1500);
  const id=add("GPT-6.4 is here",150);
  rebuildBatch(db);
  const one=page({limit:1}), thirty=page({limit:30});
  assert.equal(one.focus.id,id);
  assert.deepEqual(one.highlights[0],one.focus);
  assert.equal(one.highlights.some(i=>i.id===yesterday),false);
  assert.equal(thirty.focus.id,id);
  assert.equal(thirty.items.some(r=>r.id===id),false);
  assert.ok(page({cursor:thirty.nextCursor}).items.some(r=>r.id===id));
  assert.equal(page({regions:["TW"]}).focus,null);
  const score=title=>readerFocusScore({title,publishedAt:now,sourceId:"publisher"},["ai","technology"]);
  for(const title of ["AI自主代理技術突破 新型攻擊頻傳","跨國政府與開源軟體接連淪陷","高盛發布年度關鍵報告","傳亞馬遜洽談開放OpenAI與Meta代理人店內購物","反對開源AI模型！孫正義憂無人擔責"]) {
    assert.equal(score(title),1);
  }
  for(const title of ["輝達開源 AI 工具 nano-code2video","Jira 納入 AI 代理","Atlassian全面升級Jira 將AI代理寫程式納入付費方案"]) assert.equal(score(title),5);
});

test("reader de-duplicates matching event evidence before seek and counts",async t=>{
  const {db,add,page,save}=fixture(t);
  await save({category:"technology"});
  const ids=[add("日本 科技",1),add("歐洲 科技",2),add("台灣 科技",3)];
  rebuildBatch(db);
  const first=page({limit:1});
  db.prepare(`INSERT INTO events(id,event_type,title,primary_domain,lifecycle,verification_status,event_severity,confidence,
    first_seen_at,last_updated_at,geo_scope,derivation_method,derivation_version,created_at,updated_at,publication_status)
    VALUES('e','sample','event','technology','ongoing','multi_source','low',1,?,?,'global','test','1',?,?,'published')`).run(now,now,now,now);
  for(const id of ids.slice(0,2)) db.prepare("INSERT INTO event_evidence VALUES('e',?,'reporting',1,1)").run(id);
  assert.throws(()=>page({cursor:first.nextCursor}),{status:409});
  const q={watchId:"all",limit:1};
  const r=page(q);
  assert.equal(r.total,2);
  assert.equal(r.items[0].id,"e");
  assert.equal(page({...q,cursor:r.nextCursor}).items[0].id,ids[2]);
  assert.equal(page({...q,countsOnly:true}).watchCounts[0].total,2);
  assert.equal(page({regions:["EUROPE"]}).items[0].documentId,ids[1]);
  assert.equal(page({savedIds:["e"]}).total,1);
  assert.equal(page({excludeIds:["e"]}).total,1);
});

test("reader-only requeue preserves active R4, real markets and weather locations, no duplicate work",async t=>{
  const {db,add,page}=fixture(t);
  const local=add("秒飛日本！台中「潭子國小日式校舍」首辦市集 不畏寒流搶拍日本武士");
  const japan=add("日本大阪市集不畏寒流 仍因大雪停駛",2);
  const snow=add("大雪衝擊日本陸空交通 打亂大阪、北海道航班",3);
  rebuildBatch(db);
  const {installProjection}=await import("../src/documents/projection.js");
  db.exec("DELETE FROM reader_rules");
  db.prepare("UPDATE reader_rows SET direct=',TW,ASIA,JP,',categories=',hazards,' WHERE document_id=?").run(local);
  assert.equal(page({regions:["JP"]}).total,3);
  const status=installProjection(db);
  assert.equal(status.ready,true);
  assert.equal(status.remaining,2);
  assert.equal(installProjection(db).remaining,2);
  assert.equal(page().items[0].id,snow);
  rebuildBatch(db);
  const fixed=page({savedIds:[local]}).items[0];
  assert.deepEqual(fixed.directRegions,["TW","ASIA"]);
  assert.deepEqual(fixed.categories,["society"]);
  assert.deepEqual(page({regions:["JP"],category:"hazards"}).items.map(r=>r.id),[japan,snow]);
  assert.equal(installProjection(db).remaining,0);
});

test("yesterday's release remains reachable but cannot beat today's reports without a newer AI release",t=>{
  const {db,page,add}=fixture(t);
  for (let i=0;i<45;i++) add("台股財報 "+i,i);
  const yesterday=add("GPT-6.3 is here",1500);
  rebuildBatch(db);
  const home=page({limit:1});
  assert.equal(home.total,46);
  assert.ok(home.highlights.every(item=>item.documentId!==yesterday));
  assert.notEqual(home.focus?.documentId,yesterday);
  assert.equal(page({savedIds:[yesterday]}).items[0].documentId,yesterday);
});
