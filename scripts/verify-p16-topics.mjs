import {DatabaseSync} from "node:sqlite";
import {join} from "node:path";
import {writeFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {setTimeout as wait} from "node:timers/promises";
import assert from "node:assert/strict";
import {verificationRoot} from "./lib/verification-output.mjs";
import {createSearchReader} from "../src/atlasSearchReader.js";
import {installProjection,rebuildBatch,projectionStatus,projectionBudget} from "../src/documents/projection.js";
import {TOPIC_VERSION} from "../src/atlasClassification.js";
import {loadConfig} from "../src/config.js";
const mode=process.argv[2];
const copy=mode==="copy";
assert.ok(copy||mode==="read");
const dir=verificationRoot(), file=copy?join(dir,"working.sqlite"):loadConfig().dbPath;
const report={mode,at:new Date().toISOString(),measurements:{}};
const save=()=>writeFileSync(join(dir,"checks.json"),JSON.stringify(report,null,2));
function open(){
 const db=new DatabaseSync(file,{readOnly:!copy});
 if(copy) db.exec("PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000");
 else db.exec("PRAGMA query_only=ON; PRAGMA temp_store=MEMORY; BEGIN");
 return db;
}
let db=open();
function fingerprint(sql) {
 const h=createHash("sha256");
 for(const row of db.prepare(sql).iterate()) h.update(JSON.stringify(row));
 return h.digest("hex");
}
function times(){return fingerprint("SELECT id,published_at,observed_at,fetched_at,first_seen_at,last_seen_at FROM documents ORDER BY rowid")}
const gdacs={q:"Forest fires",sources:["gdacs-events"],limit:2};
const checks={
 all:{limit:30},gdacs,fire:{...gdacs,topics:["hazard.fire"]},q:{q:"Antigravity",limit:2},
 politics:{q:"總統大選",topics:["world.election"]},budget:{q:"預算赤字",topics:["macro.fiscal"]},
 gemini:{q:"Gemini",topics:["ai.usage"]},events:{mode:"events",limit:3},leads:{mode:"leads",limit:3}
};
async function measure(stage) {
 const reader=createSearchReader({dbPath:file,allowPersonalContent:()=>true,concurrency:4,maxQueued:16});
 const result=report.measurements[stage]={};
 async function get(key,input,kind="timeline") {
   const start=performance.now();
   const response=JSON.parse(await reader.read(kind,input));
   const item=response.item;
   result[key]={ms:Math.round(performance.now()-start),total:response.total,active:response.index?.activeVersion,
     pending:response.index?.remaining,ids:response.items?.map(x=>x.id),detail:item?.documentId,evidence:item?.evidence.length};
   save();
   return response;
 }
 try {
   const [all,first,fire]=await Promise.all(Object.entries(checks).map(([k,v])=>get(k,v)));
   const [b,g,detail]=await Promise.all([get("page2",{...checks.all,cursor:all.nextCursor}),
     get("gdacs2",{...gdacs,cursor:first.nextCursor}),get("detail",{documentId:first.items[0].documentId},"timelineDetail")]);
   assert.equal(detail.item.documentId,first.items[0].documentId);
   assert.equal(new Set([...all.items,...b.items].map(x=>x.id)).size,60);
   assert.equal(new Set([...first.items,...g.items].map(x=>x.id)).size,4);
   if(stage==="ready") {
     assert.equal(first.total,fire.total);
     assert.ok(fire.items.every(x=>x.topicEvidence.some(t=>t.id==="hazard.fire")));
     const next=await get("fire2",{...checks.fire,cursor:fire.nextCursor});
     assert.deepEqual(next.items.map(x=>x.id),g.items.map(x=>x.id));
   }
   console.log(stage,Object.entries(result).map(([k,v])=>[k,v.ms,v.total??v.evidence]));
 }finally{result.reader=reader.status();await reader.close();save()}
}
if(copy){
 report.initial=projectionStatus(db);
 report.timesBefore=times();
 let st=installProjection(db);
 assert.equal(st.activeVersion,report.initial.activeVersion);
 assert.notEqual(st.activeVersion,TOPIC_VERSION);
 let restore=projectionBudget(db);
 const started=performance.now();
 while(st.processed<12000)st=rebuildBatch(db,160);
 report.interrupted=st;
 db.close();db=open();
 assert.deepEqual(installProjection(db),st);
 restore=projectionBudget(db);
 save();console.log("reopened",st.processed,st.remaining);
 const pending=measure("rebuilding").then(()=>null,e=>e);
 let max=0;
 while(!st.ready||st.remaining){
   const t=performance.now();
   st=rebuildBatch(db,160);
   restore(st);
   max=Math.max(max,performance.now()-t);
   if(st.processed%16000===0)console.log(st.processed,Math.round(performance.now()-started));
   await wait(15);
 }
 const error=await pending;
 if(error)throw error;
 report.rebuildMs=Math.round(performance.now()-started);
 report.maxBatchMs=Math.round(max);
 assert.deepEqual(rebuildBatch(db),st);
 assert.deepEqual(installProjection(db),st);
 report.timesAfter=times();
 assert.equal(report.timesBefore,report.timesAfter);
}
report.final=projectionStatus(db);
const v=TOPIC_VERSION;
assert.equal(report.final.activeVersion,v);
const one=(sql,...args)=>Object.values(db.prepare(sql).get(...args))[0];
report.docs=one("SELECT count(*) FROM documents");
report.projection=one("SELECT count(*) FROM topic_projection WHERE version=?",v);
report.missing=one("SELECT count(*) FROM documents d LEFT JOIN topic_projection p ON d.id=p.document_id AND p.version=? WHERE p.document_id IS NULL",v);
report.duplicates=one("SELECT count(*)-count(DISTINCT document_id) FROM topic_projection WHERE version=?",v);
report.hashMismatch=one("SELECT count(*) FROM documents d JOIN topic_projection p ON d.id=p.document_id WHERE p.version=? AND d.content_hash IS NOT p.content_hash",v);
report.links={};
for(const [table,column,items] of [["topic_links","topic_id","topics_json"],["object_links","object_id","objects_json"],["claim_links","type","claims_json"]]){
 const left="SELECT document_id,"+column+(table==="claim_links"?",status":"")+" FROM "+table+" WHERE version=?";
 const right="SELECT p.document_id,json_extract(j.value,'$."+(column==="type"?"type":"id")+"')"+(column==="type"?",json_extract(j.value,'$.status')":"")+" FROM topic_projection p,json_each(p."+items+") j WHERE version=?";
 report.links[table]={n:one("SELECT count(*) FROM "+table+" WHERE version=?",v),expected:one("SELECT sum(json_array_length("+items+")) FROM topic_projection WHERE version=?",v),missing:one("SELECT count(*) FROM ("+right+" EXCEPT "+left+")",v,v),extra:one("SELECT count(*) FROM ("+left+" EXCEPT "+right+")",v,v)};
}
report.unmatched=db.prepare("SELECT unknown_reason,count(*) n FROM topic_projection WHERE version=? GROUP BY unknown_reason").all(v);
report.done=new Date().toISOString();save();db.close();
console.log(report.final,report.docs,report.missing,report.hashMismatch,report.links);
for(const k of Object.values(report.links)){assert.equal(k.expected,k.n);assert.equal(k.missing+k.extra,0)}
assert.equal(report.docs,report.projection);
assert.equal(report.missing+report.duplicates+report.hashMismatch+report.final.remaining,0);
await measure("ready");
