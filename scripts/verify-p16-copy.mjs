import { openAtlasStore } from "../src/atlasStore.js";
import { projectionStatus, rebuildBatch } from "../src/documents/projection.js";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { statSync } from "node:fs";
const dbPath=join(process.env.PROJECT_TEST_TEMP,"rehearsal.sqlite");
statSync(dbPath);
const store=openAtlasStore(dbPath);
const db=store.db;
if(!store.externalRaw?.status().available) throw new Error("Expected restored paired archive");
const sample=db.prepare("SELECT digest, atlas_raw_bytes(digest) bytes FROM raw_payloads LIMIT 1").get();
if(createHash("sha256").update(sample.bytes).digest("hex")!==sample.digest) throw new Error("Replay mismatch");
function timestamps(){
 const h=createHash("sha256");
 for(const r of db.prepare("SELECT id,published_at,first_seen_at,observed_at,fetched_at,last_seen_at FROM documents ORDER BY rowid").iterate()) h.update(JSON.stringify(r));
 return h.digest("hex");
}
console.log("before",timestamps());

const t=Date.now();
let state=projectionStatus(db), max=0;
console.log("resume",state);
while(!state.ready||state.remaining){
 const start=Date.now();
 state=rebuildBatch(db,200);
 max=Math.max(max,Date.now()-start);
 if(state.processed%10000===0) console.log(state.processed,Date.now()-t,max,statSync(dbPath+"-wal").size);
 if(process.argv.includes("--interrupt") && state.processed>=12000) break;
}
console.log("stop",state,Date.now()-t,max);
if(state.ready){
 console.log("rerun",rebuildBatch(db));
 console.log("after",timestamps(),db.prepare("SELECT count(*) n,count(distinct document_id) ids FROM topic_projection WHERE version=?").get(state.version));
}
store.close();
