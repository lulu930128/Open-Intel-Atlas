import assert from "node:assert/strict";
import test from "node:test";
import { TOPIC_VERSION } from "../src/atlasTopics.js";
import { classifyProjectionInput } from "../src/documents/projection.js";
import { classifyBatch } from "../scripts/lib/topic-bundle.mjs";
import { measure, parseMeasurement } from "../scripts/measure-topics.mjs";

const settings=parseMeasurement(["--size","3","--batch-size","2","--prefix","demo-r1","--hub",
  "--targets","direct,auto,local,f17,auto,direct"]);

function snapshot() {
  const records=[1,2,3].map(seq=>{
    const doc={title:"Claude Code usage limits #private-"+seq,summary:"測試",tagsJson:"[]",claimsJson:"[]"};
    return {seq,document_id:"test-"+seq,prior:false,doc,projected:classifyProjectionInput(doc)};
  });
  return {mode:"history",schema:16,version:TOPIC_VERSION,before:settings.before,has_more:true,records};
}

function fixtureReply(spec) {
  const {kind,idempotency_key,target}=spec;
  const job_id="job-"+idempotency_key;
  const items=spec.items.map(({id,input},ordinal)=>{
    const node_id=target==="auto"?(ordinal?"local":"f17"):target;
    const task_id="t"+ordinal;
    const receipt={node_id,task_id,receipt_id:"r"+ordinal,version:"0.5",attempt_id:"a"+ordinal};
    const output=classifyBatch(input);
    output.records=output.records.map(r=>Object.fromEntries(Object.entries(r).reverse()));
    return {id,ordinal,node_id,task_id,receipt,output,result:{handler_sha256:spec.handler_sha256}};
  });
  return {kind,idempotency_key,job_id,status:"completed",items,receipt:{job_id,kind,receipt_id:"r"},
    perf:{client_ms:12.34}};
}

test("direct-only default, exact size, explicit Hub prefix and safe defaults",()=>{
  for (const [size,batch] of [[32,8],[512,128],[4096,256],[10000,256]]) {
    const parsed=parseMeasurement(["--size",String(size)]);
    assert.deepEqual(parsed.targets,["direct"]);
    assert.equal(parsed.batchSize,batch);
  }
  assert.throws(()=>parseMeasurement(["--size","0"]),/INVALID_COUNT/);
  assert.throws(()=>parseMeasurement(["--size","3","--batch-size","2001"]),/INVALID_BATCH_SIZE/);
  assert.throws(()=>parseMeasurement(["--size","3","--targets","f17"]),/EXPLICIT_HUB/);
  assert.throws(()=>parseMeasurement(["--size","3","--hub","--targets","f17"]),/EXPLICIT_HUB/);
  assert.throws(()=>parseMeasurement(["--size","3","--targets","direct,f17,"]),/INVALID_TARGET/);
  assert.throws(()=>parseMeasurement(["--size","3","--prefix","../unsafe"]),/INVALID_PREFIX/);
});

test("ordered repeated targets retain performance, identical canonical result, receipts and no text",()=>{
  const rows=[],keys=[];
  const request=spec=>{
    assert.equal(spec.idempotency_key,keys.at(-1));
    return fixtureReply(spec);
  };
  const run=()=>measure(settings,snapshot,request,row=>rows.push(row),entry=>keys.push(entry.key));
  run();
  assert.deepEqual(rows.map(r=>r.target),settings.targets);
  assert.ok(rows.every(r=>r.checked===3 && r.size===3 && r.wall_ms>=0 && r.verify_ms>=0));
  assert.deepEqual(rows.map(r=>[r.local,r.f17]),[[0,0],[1,1],[2,0],[0,2],[1,1],[0,0]]);
  assert.ok(rows.filter(r=>r.key).every(r=>r.perf.client_ms===12.34 && r.shards.length===2 && r.job_id));
  for(const k of ["input_sha256","source_sha256","output_sha256"]) {
    assert.match(rows[0][k],/^[a-f0-9]{64}$/);
    assert.equal(new Set(rows.map(r=>r[k])).size,1);
  }
  assert.ok(!JSON.stringify(rows).includes("private-"));
  assert.equal(new Set(keys).size,4);
  assert.ok(keys.every(k=>k.startsWith("demo-r1.") && k.length<=96));
  run();
  assert.deepEqual(keys.slice(4),keys.slice(0,4));
});

test("no measurements accepted on source drift, invalid responses or an uncertain write",()=>{
  const noOutput=()=>assert.fail("unexpected output");
  const run=(read,request,options={})=>measure({...settings,targets:["auto","f17"],...options},
    read,request,noOutput,()=>{});
  assert.throws(()=>run(snapshot,noOutput,{expectSource:"stale"}),/SOURCE_CHANGED/);
  assert.throws(()=>run(snapshot,noOutput,{size:4}),/INCOMPLETE_SNAPSHOT/);
  let count=0;
  assert.throws(()=>run(snapshot,()=>{count++;throw Error("UNKNOWN_WRITE");}),/UNKNOWN_WRITE/);
  assert.equal(count,1);
  assert.throws(()=>run(snapshot,spec=>{
    const reply=fixtureReply(spec);
    reply.items.at(-1).output.records[0].prior=true;
    return reply;
  }),/TOPIC_MISMATCH/);
  let reads=0;
  assert.throws(()=>run(()=>{
    const doc=snapshot();
    if(reads++) doc.records.at(-1).doc.summary="changed";
    return doc;
  },fixtureReply),/SOURCE_CHANGED/);
  assert.throws(()=>run(()=>{
    const doc=snapshot();
    doc.records.at(-1).projected.unknownReason="different";
    return doc;
  },noOutput,{targets:["direct"]}),/STORED_PROJECTION_MISMATCH/);
});
