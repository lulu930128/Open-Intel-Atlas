// Roll back all probes on an isolated copy. Never profile writes on an installed DB.
import {resolve,dirname} from "node:path";
import {writeFileSync} from "node:fs";
import assert from "node:assert/strict";
import {openAtlasStore} from "../src/atlasStore.js";
import {processSourceResult} from "../src/atlasPipeline.js";
import {claimDue,finishDue} from "../src/entities/tracking.js";
import {verificationRoot} from "./lib/verification-output.mjs";
const path=resolve(process.env.TRIAL);
assert.ok(path.endsWith("\\trial.db") && dirname(dirname(path))===resolve("temp"));
const store=openAtlasStore(path),db=store.db;
assert.equal(resolve(db.prepare("select main_path from raw_archive_binding").get().main_path),path);
const rollback=new Error("probe");
const now=new Date().toISOString(),report={now};
const real=db.prepare.bind(db);
let map;
db.prepare=function(text){
  const stmt=real(text);
  for(const op of ["run","all","get"]) {
    const original=stmt[op].bind(stmt);
    stmt[op]=(...params)=>{
      const t=performance.now();
      try{return original(...params)} finally {
        const key=text.replace(/\s+/g," ").trim();
        const acc=map.get(key)||{sql:key.slice(0,170),count:0,total:0,max:0};
        const ms=performance.now()-t;
        acc.total+=ms; acc.max=Math.max(acc.max,ms);acc.count++;
        if(ms>5&&!acc.plan)try{acc.plan=real("EXPLAIN QUERY PLAN "+text).all(...params).map(r=>r.detail).slice(0,12);}catch{}
        map.set(key,acc);
      }
    };
  }
  return stmt;
};
function measure(key,list,fn){
  map=new Map();
  const ts=list.map(x=>{const t=performance.now();fn(x);return performance.now()-t}).sort((a,b)=>a-b);
  const top=[...map.values()].sort((a,b)=>b.total-a.total).slice(0,6);
  report[key]={count:ts.length,p50:ts[Math.floor(ts.length*.5)],p95:ts[Math.floor(ts.length*.95)],max:ts.at(-1),top};
  console.log(key,ts.length,report[key].p50,report[key].p95,ts.at(-1),top[0]?.sql);
}
try {
  const batch=()=>{
    measure("due",Array.from({length:100}),()=>{
      const job=claimDue(store,"bench",now);
      if(!job||!finishDue(store,job,now,now))throw Error("claim");
    });
    for(const source_id of ["ltn-world","cna-technology","intel-newsroom","twse-material-info"]) {
      const docs=real("SELECT * FROM documents WHERE source_id=? ORDER BY published_at DESC LIMIT 16").all(source_id);
      measure(source_id,docs,d=>{
        const doc={...d,...store.getDocument(d.id,true),title_tokens:JSON.parse(d.title_tokens_json)};
        processSourceResult(store,d.source_run_id,{source_id,fetches:[],documents:[doc],status:"success",counts:{processed_item_count:1}},now);
      });
    }
    if(!process.argv.includes("--commit-fixture"))throw rollback;
  };
  if(process.argv.includes("--commit-fixture")) {
    assert.equal(store.externalRaw.status().available,false);
    batch();
  } else store.transaction(batch);
} catch(e){if(e!==rollback)throw e;}
store.close();
writeFileSync(resolve(verificationRoot(),"profile.json"),JSON.stringify(report,null,2));
