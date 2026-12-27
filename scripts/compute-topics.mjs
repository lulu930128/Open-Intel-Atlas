import { spawnSync } from "node:child_process";
import { constants } from "node:buffer";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { topicBundle } from "./lib/topic-bundle.mjs";
import { planTopics, readSnapshot, reference, validateReply } from "./lib/topic-snapshot.mjs";

function hubRequest(plan) {
  const env={};
  for(const name of ["SystemDrive","ProgramData","SystemRoot","PATH","PATHEXT","USERPROFILE","LOCALAPPDATA",
    "APPDATA","TEMP","TMP","TMPDIR","PROJECT_TEST_TEMP"]) {
    if(process.env[name]) env[name]=process.env[name];
  }
  const child=spawnSync("py",["-3.12","-I","-X","utf8","-B",
    "C:/project/Compute Hub/integrations/shards_v1.py"],{
    windowsHide:true,env,input:JSON.stringify(plan),encoding:"utf8",timeout:330000,
    maxBuffer:constants.MAX_STRING_LENGTH
  });
  if(child.error || child.status!==0) {
    let code="HUB_UNCONFIRMED";
    try {
      const msg=JSON.parse(child.stderr);
      if(/^[A-Z_0-9]{1,64}$/.test(msg.code)) code=msg.code;
      if(/^[0-9a-f]{32}$/.test(msg.job_id)) console.error(JSON.stringify({job_id:msg.job_id}));
    } catch { /* Never echo child errors or data. */ }
    throw Error(code);
  }
  return JSON.parse(child.stdout);
}

async function audit() {
  const {values}=parseArgs({options:{
    "expect-key":{type:"string"},
    before:{type:"string"},pending:{type:"boolean"},limit:{type:"string"},
    "batch-size":{type:"string",default:"8"},target:{type:"string",default:"auto"},hub:{type:"boolean"}
  }});
  if(values.hub && values.limit===undefined) throw Error("EXPLICIT_COUNT_REQUIRED");
  const limit=values.limit===undefined ? undefined : Number(values.limit);
  const {loadConfig}=await import("../src/config.js");
  const {openAtlasStore}=await import("../src/atlasStore.js");
  const {dbPath}=loadConfig();
  const read=()=>{
    const store=openAtlasStore(dbPath,{readOnly:true});
    try {
      return readSnapshot(store.db,{before:values.before,pending:values.pending,limit});
    } finally { store.close(); }
  };
  const start=performance.now();
  const snapshot=read();
  const settings={target:values.target,batchSize:Number(values["batch-size"])};
  const plan=planTopics(snapshot,settings);
  if (values["expect-key"]!==undefined && values["expect-key"]!==plan.idempotency_key) {
    throw Error("SOURCE_OR_PLAN_CHANGED");
  }
  const {mode,schema,version,cursor,watermark,before,records}=snapshot;
  const identity={mode,schema,version,cursor,watermark,before,node:process.version,records:records.length,
    requested:snapshot.requested,has_more:snapshot.has_more,batch_size:settings.batchSize,
    first_seq:records[0].seq,last_seq:records.at(-1).seq,prior:records.filter(r=>r.prior).length,
    shards:plan.items.length,target:plan.target,key:plan.idempotency_key,source_sha256:plan.source_sha256,
    handler_sha256:plan.handler_sha256,input_bytes:Buffer.byteLength(JSON.stringify(plan.items))};
  const begin=performance.now();
  const useStored=Boolean(values.hub && mode==="history");
  const expected=reference(snapshot,{useStored});
  const local_ms=performance.now()-begin;
  const summary={...identity,read_plan_ms:begin-start,local_ms,reference:useStored?"stored":"classifier",
    stored_checked:mode==="history"?expected.length:0,
    topics:expected.reduce((n,r)=>n+r.topics.length,0),objects:expected.reduce((n,r)=>n+r.objects.length,0),
    claims:expected.reduce((n,r)=>n+r.claims.length,0),unclassified:expected.filter(r=>r.unknownReason).length};
  if(!values.hub) return {...summary,submitted:false};
  console.error(JSON.stringify({key:plan.idempotency_key,source_sha256:plan.source_sha256}));
  const sent=performance.now();
  const reply=hubRequest(plan);
  const hub_ms=performance.now()-sent;
  const proof=validateReply(plan,expected,reply);
  const after=read();
  if(planTopics(after,settings).idempotency_key!==plan.idempotency_key ||
      (useStored && !isDeepStrictEqual(reference(after,{useStored}),expected))) throw Error("SOURCE_CHANGED");
  return {...summary,hub_verified:true,hub_ms,...proof,source_rechecked:true,atlas_writes:0};
}

if (process.argv.length===3 && process.argv[2]==="--bundle") {
  process.stdout.write(topicBundle());
} else {
  try { console.log(JSON.stringify(await audit())); }
  catch(e) {
    const error=/^[A-Z_0-9]{1,64}$/.test(e.message)?e.message:"TOPIC_AUDIT_FAILED";
    console.error(JSON.stringify(error==="INSUFFICIENT_ELIGIBLE_DOCUMENTS"
      ? {error,requested:e.requested,available:e.available} : {error}));
    process.exitCode=1;
  }
}
