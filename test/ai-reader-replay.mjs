import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { publisherId } from "../src/documents/readerRanking.js";
import { timelineCapabilities } from "../src/documents/timeline.js";
import { rebuildBatch, installProjection } from "../src/documents/projection.js";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { loadConfig } from "../src/config.js";
import assert from "node:assert/strict";

// Diagnostic labels use document suffixes, never translated text. Technical
// changes to AI systems, training, inference, agents or hardware are core.
// Local use, editorials, quotas and stock commentary are not.
const core="39257f 37072e e67792 44b044 31e98c 958b52 d618f4 68e654 45206d 10056f 079908".split(" ");
const general="a3fb4c b2680a 040c8e b774fd 3140ef 71283d 399c31 95e2c9 5f42a9 9a39ea 9e40a8 7d1902 9fd2cf 27e0cf e21294 24774b 649da8 7aff1c 1fb63d 4d0500 dcbf07 38c052 e3c69f 24ad7a cae5ef 6f4f04 b41dd8 21429e b4e1ff ae2397 b6ef57 9dfd36 d6941b 086abe 812ed4".split(" ");
const us="649da8 1fb63d f6b93b 982f3a 31e98c e3c69f 24ad7a cae5ef c838da b41dd8 e84cda 4fe81d d556d9 f160ec 21429e b4e1ff".split(" ");
const kr="a3fb4c b2680a 040c8e 3140ef 71283d 399c31 95e2c9 5f42a9 9a39ea 9e40a8 7d1902 ec7819 c54103 24774b e21294".split(" ");
const [, ,path,baseline,extra]=process.argv;
if (!process.env.PROJECT_TEST_TEMP || !extra) throw Error("ProjectTestTemp: <db> <baseline> <added docs>");
const old=async name=>import(pathToFileURL(baseline+"/src/"+name+".js"));
const source=new DatabaseSync(path,{readOnly:true});
const store=(await old("atlasStore")).openAtlasStore(":memory:"),db=store.db;
const usage="personal_noncommercial";
const start="2026-12-28T16:00:00.000Z",end="2026-12-29T02:40:00.000Z";
const added=JSON.parse(readFileSync(extra)).filter(r=>r.source_id!=="nvidia-newsroom" && r.published_at>=start && r.published_at<end);
const providers=new Set(added.map(r=>r.source_id));
const digest=items=>createHash("sha256").update(JSON.stringify(items)).digest("hex");
function copy(table,rows) {
  let stmt;
  for (const row of rows) {
    stmt??=db.prepare(`INSERT INTO ${table} (${Object.keys(row)}) VALUES (${Object.keys(row).map(()=>"?")})`);
    stmt.run(...Object.values(row));
  }
}
try {
  source.exec("BEGIN");
  db.exec("BEGIN");
  copy("sources",source.prepare("SELECT * FROM sources").all().filter(r=>!providers.has(r.id)));
  const docs=source.prepare(`SELECT d.* FROM reader_rows r CROSS JOIN documents d ON d.id=r.document_id
    WHERE r.version='1.2.0' AND r.sort_at>=? AND r.sort_at<? AND (r.usage_context IS NULL OR r.usage_context=?)
    AND d.first_seen_at<'2026-12-29T03:00:00.000Z' ORDER BY d.id`).all(start,end,usage).filter(d=>!providers.has(d.source_id));
  for (const doc of docs) doc.source_run_id=doc.raw_fetch_id=null;
  copy("documents",docs);
  const ids=JSON.stringify(docs.map(d=>d.id));
  const evidence=source.prepare("SELECT * FROM event_evidence WHERE document_id IN (SELECT value FROM json_each(?))").all(ids);
  const keys=JSON.stringify(evidence.map(e=>e.event_id));
  const events=source.prepare("SELECT * FROM events WHERE id IN (SELECT value FROM json_each(?))").all(keys);
  for (const event of events) event.representative_document_id=null;
  copy("events",events);
  copy("event_evidence",evidence);
  copy("event_locations",source.prepare("SELECT * FROM event_locations WHERE event_id IN (SELECT value FROM json_each(?))").all(keys));
  db.exec("COMMIT");
  // Separate earlier window, held out from rule development. Label by
  // original headline before scoring. Include substring collisions.
  const positive="b1f4cf 31244e 5ad0b5 1e03a6".split(" ");
  const negative="997b9d 0cc0bc 5dd097 e41c9a 702efe 83189e 4bc8e4 334ce3 e31661 43226a 5c9e3d 4f7d7b 0fefe6 9c46c5 0d1533 adfd4a e19544 089613 752179 c8b0af".split(" ");
  const holdout=source.prepare(`SELECT d.* FROM reader_rows r CROSS JOIN documents d ON d.id=r.document_id
    WHERE r.version='1.2.0' AND r.sort_at>='2026-12-27T16:00:00.000Z' AND r.sort_at<?
    AND substr(d.id,-6) IN (SELECT value FROM json_each(?))`).all(start,JSON.stringify([...positive,...negative]));
  assert.equal(holdout.length,24);
  source.exec("COMMIT");
  const publishers=new Map([...docs,...added].map(d=>[d.id,publisherId(d.source_id,d.publisher_key)]));
  const suffix=id=>id.slice(-6);
  for(const id of new Set([...core,...general,...us,...kr])) assert.equal(docs.filter(d=>suffix(d.id)===id).length,1,id);
  const delay=docs.filter(d=>d.published_at).map(d=>Date.parse(d.first_seen_at)-Date.parse(d.published_at)).sort((a,b)=>a-b);
  const report={start,end,documents:docs.length,sample:digest(docs.map(d=>[d.id,d.content_hash])),added:added.map(d=>d.id),
    negativeDelay:delay.filter(n=>n<0).length,minMs:delay[0],medianMs:delay[Math.floor(delay.length/2)],stages:[]};
  function rebuild(batch) {
    let status;
    do {status=batch(db,500);} while (status.remaining || status.readerRepairPending);
    assert.ok(status.ready);
  }
  function measure(stage,cap,sort) {
    const api=cap({store,config:{contentUsageContext:usage}},()=>end);
    const page=opts=>api.timeline({reader:true,category:"ai",from:start,to:end,limit:20,...(sort?{sort}:{}),...opts});
    const times=[];
    for(let i=0;i<7;i++) {
      const before=performance.now();
      page();
      times.push(Math.round((performance.now()-before)*10)/10);
    }
    const items=[];
    let cursor;
    do {
      const p=page({cursor});
      items.push(...p.items);
      assert.equal(items.length+p.remaining,p.total);
      cursor=p.nextCursor;
    } while(cursor);
    const ids=items.map(i=>i.documentId);
    assert.equal(new Set(ids).size,ids.length);
    const scores=(pred,pos,neg)=>({
      tp:pos.filter(id=>pred.has(id)).length,fp:neg.filter(id=>pred.has(id)).length,
      fn:pos.filter(id=>!pred.has(id)).length,tn:neg.filter(id=>!pred.has(id)).length
    });
    const by=i=>suffix(i.documentId);
    const regions=code=>new Set(items.filter(i=>[...i.directRegions,...i.relatedRegions].includes(code)).map(by));
    const stats=list=>{
      const keys=list.map(i=>publishers.get(i.documentId));
      let max=0,run=0;
      keys.forEach((k,i)=>{run=keys[i-1]===k?run+1:1;max=Math.max(max,run);});
      return {publishers:new Set(keys).size,maxRun:max,core:list.filter(i=>i.aiLevel==="core").length,markedCore:list.filter(i=>core.includes(by(i))).length};
    };
    report.stages.push({stage,n:items.length,order:digest(ids),set:digest([...ids].sort()),first20:stats(items.slice(0,20)),all:stats(items),
      core:scores(new Set(items.filter(i=>i.aiLevel==="core").map(by)),core,general),
      us:scores(regions("US"),us,["7aff1c",...kr.filter(id=>id!=="399c31")]),kr:scores(regions("KR"),kr,[...us,"7aff1c"]),
      missedCore:core.filter(id=>!items.some(i=>by(i)===id && i.aiLevel==="core")),
      latencyMs:times.sort((a,b)=>a-b),yonhap:items.filter(i=>i.sourceId.startsWith("yonhap-")).length,yahoo:items.filter(i=>i.sourceId==="yahoo-us-stock-news").length});
  }
  rebuild((await old("documents/projection")).rebuildBatch);
  measure("baseline",(await old("documents/timeline")).timelineCapabilities);
  installProjection(db);
  rebuild(rebuildBatch);
  report.upgrade=db.prepare("SELECT * FROM reader_repair").all();
  measure("facets",timelineCapabilities,"latest");
  measure("ranking",timelineCapabilities,"recommended");
  assert.equal(report.stages[1].set,report.stages[2].set);
  const registry=buildSourceRegistry({...loadConfig(),contentUsageContext:usage});
  store.registerSources([...providers].map(id=>registry.get(id)),end);
  for (const d of added) d.source_run_id=d.raw_fetch_id=null;
  copy("documents",added);
  rebuild(rebuildBatch);
  measure("sources",timelineCapabilities,"recommended");
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(),[]);
  for (const d of holdout) d.source_run_id=d.raw_fetch_id=null;
  copy("documents",holdout);
  rebuild(rebuildBatch);
  const classified=db.prepare("SELECT categories FROM reader_rows WHERE document_id=?");
  const selected=holdout.filter(d=>classified.get(d.id).categories.includes(",ai_core,")).map(d=>suffix(d.id));
  const tp=selected.filter(id=>positive.includes(id)).length;
  report.holdout={tp,fp:selected.length-tp,fn:positive.length-tp,tn:negative.length-selected.length+tp,selected};
  console.log(JSON.stringify(report));
} finally {store.close();source.close();}
