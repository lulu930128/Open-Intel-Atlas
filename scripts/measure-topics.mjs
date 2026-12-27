import { createHash } from "node:crypto";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { classifyProjectionInput } from "../src/documents/projection.js";
import { planTopics, readSnapshot, reference, validateReply } from "./lib/topic-snapshot.mjs";
import { hubRequest } from "./lib/topic-hub.mjs";

const hash = text => createHash("sha256").update(text).digest("hex");
const ms = start => Number((performance.now()-start).toFixed(3));
const requireThat = (ok,code) => { if(!ok) throw Error(code); };
// Python and JS may emit object properties in different orders. Preserve
// revision, topic, object and claim sequence; sort object keys only.
const canonical = (_,v) => v && typeof v==="object" && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v;

export function parseMeasurement(args) {
  const {values}=parseArgs({args,options:{
    before:{type:"string",default:"2026-12-26T15:00:00.000Z"}, size:{type:"string"},
    "batch-size":{type:"string"}, "expect-source":{type:"string"},
    prefix:{type:"string"}, targets:{type:"string",default:"direct"}, hub:{type:"boolean"}
  }});
  const size=Number(values.size);
  const targets=values.targets.split(",");
  const batchSize=Number(values["batch-size"]??(size<=32?8:size<=512?128:256));
  requireThat(Number.isSafeInteger(size) && size>=1,"INVALID_COUNT");
  requireThat(Number.isInteger(batchSize) && batchSize>=1 && batchSize<=2000,"INVALID_BATCH_SIZE");
  requireThat(targets.every(t=>["direct","local","f17","auto"].includes(t)),"INVALID_TARGET");
  if(targets.some(t=>t!=="direct")) {
    requireThat(values.hub && values.prefix,"EXPLICIT_HUB_AND_PREFIX_REQUIRED");
  }
  const prefix=values.prefix??"dry";
  requireThat(/^[a-zA-Z0-9._:-]{1,31}$/.test(prefix),"INVALID_PREFIX");
  return {before:values.before,size,targets,batchSize,prefix,expectSource:values["expect-source"]};
}

// One closed read transaction for the series. Planning, validating and
// re-reading Atlas stay outside wall_ms for every target.
export function measure({before,size,targets,batchSize,prefix,expectSource},read,request,emit,announce) {
  const begin=performance.now();
  const snapshot=read();
  const read_ms=ms(begin);
  const prepare=performance.now();
  requireThat(snapshot.mode==="history" && snapshot.before===before && snapshot.records.length===size,
    "INCOMPLETE_SNAPSHOT");
  const plan=planTopics(snapshot,{batchSize});
  const {kind,source_sha256,handler_sha256}=plan;
  if(expectSource!==undefined) requireThat(expectSource===source_sha256,"SOURCE_CHANGED");
  const expected=reference(snapshot,{useStored:true});
  const input=JSON.stringify(plan.items);
  const common={kind,before,size,batch_size:batchSize,prefix,source_sha256,handler_sha256,
    input_bytes:Buffer.byteLength(input),input_sha256:hash(input),has_more:snapshot.has_more,
    schema:snapshot.schema,version:snapshot.version,engine:process.version,
    first_seq:expected[0].seq,last_seq:expected.at(-1).seq,read_ms,plan_ms:ms(prepare)};
  for(const [ordinal,target] of targets.entries()) {
    const direct=target==="direct";
    const key=direct?null:prefix+"."+hash(JSON.stringify({kind,size,batchSize,source_sha256,handler_sha256,ordinal,target}));
    const spec={...plan,target,idempotency_key:key};
    if(!direct) announce({ordinal,target,key,source_sha256});
    const started_at=new Date().toISOString();
    const start=performance.now();
    const raw=direct ? snapshot.records.map(r=>classifyProjectionInput(r.doc)) : request(spec);
    const wall_ms=ms(start);
    const verify=performance.now();
    let proof,records;
    if(direct) {
      records=snapshot.records.map(({seq,document_id,prior},i)=>({seq,document_id,prior,...raw[i]}));
      requireThat(isDeepStrictEqual(JSON.parse(JSON.stringify(records)),expected),"STORED_PROJECTION_MISMATCH");
      proof={job_id:null,receipt_id:null,shards:[],checked:records.length};
    } else {
      proof=validateReply(spec,expected,raw);
      records=raw.items.flatMap(item=>item.output.records);
    }
    const output=JSON.stringify(records,canonical);
    const counts={local:0,f17:0};
    for(const shard of proof.shards) counts[shard.node]++;
    const result={...common,ordinal,target,key,started_at,wall_ms,...proof,perf:direct?null:raw.perf??null,
      ...counts,shard_count:proof.shards.length,output_sha256:hash(output),output_bytes:Buffer.byteLength(output),
      verify_ms:ms(verify)};
    if(!direct) {
      const recheck=performance.now();
      const after=read();
      requireThat(planTopics(after,{batchSize}).source_sha256===source_sha256 &&
        isDeepStrictEqual(reference(after,{useStored:true}),expected),"SOURCE_CHANGED");
      result.recheck_ms=ms(recheck);
    }
    emit(result);
  }
}

async function main() {
  const settings=parseMeasurement(process.argv.slice(2));
  const {loadConfig}=await import("../src/config.js");
  const {openAtlasStore}=await import("../src/atlasStore.js");
  const {dbPath}=loadConfig();
  const read=()=>{
    const store=openAtlasStore(dbPath,{readOnly:true});
    try { return readSnapshot(store.db,{before:settings.before,limit:settings.size}); }
    finally { store.close(); }
  };
  measure(settings,read,hubRequest,row=>console.log(JSON.stringify(row)),row=>console.error(JSON.stringify(row)));
}

if(import.meta.main) {
  try { await main(); }
  catch(e) {
    const error=/^[A-Z_0-9]{1,64}$/.test(e.message)?e.message:"TOPIC_MEASURE_FAILED";
    console.error(JSON.stringify({error,requested:e.requested,available:e.available}));
    process.exitCode=1;
  }
}
