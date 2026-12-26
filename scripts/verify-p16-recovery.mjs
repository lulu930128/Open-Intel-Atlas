// Read-only loopback acceptance. Run under ProjectTestTemp, then retain only
// consumer.json as the receipt. Optional first argument names the post.json directory.
import {verificationRoot} from "./lib/verification-output.mjs";
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";

const root="http://127.0.0.1:8790", api=root+"/api/v1/";
const file=join(verificationRoot(),"consumer.json");
const report={at:new Date().toISOString(),paths:[],checks:{},ok:false};
const save=()=>writeFileSync(file,JSON.stringify(report,null,2)+"\n");
const protocol="2026-07-28";
const documents=[
  "doc:yahoo-tw-international:2e003e3acd33a664b39f3ccf",
  "doc:yahoo-tw-international:a8661bfacb45fbf60fa59e3f",
  "doc:yonhap-local:62d24f661778c39abd3782e8",
  "doc:yonhap-politics:74b48c558d10b58a4caf0884"
];
async function request(key,url,options={},statusOnly=false) {
  const start=performance.now(), entry={key};
  report.paths.push(entry);
  try {
    const res=await fetch(url,{...options,redirect:"error",signal:AbortSignal.timeout(29000)});
    entry.status=res.status;
    entry.ttfb=Math.round(performance.now()-start);
    if (statusOnly) {
      // Personal data must not be decoded, inspected or recorded.
      await res.body?.cancel();
      return res.status;
    }
    assert.equal(res.status,200);
    const text=await res.text();
    const event=text.startsWith("{")?null:text.split("\n").find(line=>line.startsWith("data: "));
    return JSON.parse(event?event.slice(6):text);
  } finally { entry.ms=Math.round(performance.now()-start); }
}
const get=(path,params={})=>request(path,api+path+"?"+new URLSearchParams(params));
async function tool(name,args={}) {
  const method="tools/call";
  const json=await request(name,root+"/mcp",{method:"POST",headers:{
    Accept:"application/json, text/event-stream","Content-Type":"application/json",
    "MCP-Protocol-Version":protocol,"Mcp-Method":method,"Mcp-Name":name},
    body:JSON.stringify({jsonrpc:"2.0",id:name,method,params:{name,arguments:args,_meta:{
      "io.modelcontextprotocol/protocolVersion":protocol,"io.modelcontextprotocol/clientCapabilities":{},
      "io.modelcontextprotocol/clientInfo":{name:"p16-recovery-acceptance",version:"1.0.0"}}}})});
  assert.ok(!json.result?.isError && json.result?.structuredContent);
  return json.result.structuredContent;
}
async function check(key,fn) {
  const result=report.checks[key]={ok:false};
  try { await fn(result); result.ok=true; }
  catch(error) {
    result.error=error.name;
    result.line=error.stack?.split("\n").find(s=>s.includes("verify-p16-recovery.mjs:"))?.match(/mjs:(\d+)/)?.[1];
  }
  save();
}
async function pair(rest,mcp,project) {
  const results=await Promise.allSettled([rest,mcp]);
  for (const r of results) if (r.status==="rejected") throw r.reason;
  const [a,b]=results.map(r=>project(r.value));
  assert.deepEqual(a,b);
  return a;
}
await check("runtime",async out=>{
  out.pid=(await get("runtime")).pid;
  assert.ok(out.pid);
  if (process.argv[2]) {
    const post=JSON.parse(readFileSync(join(process.argv[2],"post.json"),"utf8").replace(/^\uFEFF/,""));
    assert.equal(out.pid,post.pid);
  }
});
for (const [quarter,publication,actual] of [[2,"2026-09-30T12:30:00.000Z",2.2],[3,"2026-12-23T13:30:00.000Z",4.3]]) {
  const release_id="US_GDP_2026-Q"+quarter+"_THIRD";
  await check(release_id,async out=>{
    const row=await pair(get("macro/releases/"+release_id),tool("atlas.macro.release",{release_id}),r=>r.data);
    Object.assign(out,{published:row.source_published_at,observed:row.first_observed_at,coverage:row.acquisition_status,
      count:row.observations.length,realGdp:row.observations.find(o=>o.indicator_id==="US_REAL_GDP_QOQ_ANNUALIZED")?.actual});
    assert.equal(row.id,release_id);
    assert.equal(out.published,publication);
    assert.ok(out.observed>=publication);
    assert.equal(out.realGdp,actual);
    assert.equal(out.coverage,"complete");
    assert.equal(out.count,5);
    assert.ok(row.observations.every(o=>o.raw_fetch_id&&o.source_url===row.release_url));
  });
}
await check("tw_gdp",async out=>{
  const range={group:"tw_gdp",from:"2027-01-01",to:"2027-09-01"};
  const rows=await pair(get("macro/calendar",range),tool("atlas.macro.calendar",range),r=>r.deadlines);
  out.deadlines=rows.map(d=>[d.release_id,d.deadline_date,d.deadline_notice,d.scheduled_at]);
  assert.deepEqual(out.deadlines,[["TW_TW_GDP_2026-Q4","2027-02-26","26日以前",null],
    ["TW_TW_GDP_2027-Q1","2027-05-31","31日以前",null],["TW_TW_GDP_2027-Q2","2027-08-31","31日以前",null]]);
  assert.ok(rows.every(d=>d.raw_fetch_id&&d.schedule_precision==="deadline"&&d.schedule_timezone==="Asia/Taipei"));
});
await check("gdelt-doc",async out=>{
  const ids=["gdelt-doc","bea-gdp-calendar","bea-gdp-release","tw-dgbas-calendar","yahoo-tw-international"];
  const [doc,...snapshots]=await pair(get("sources",{profile:"source_status_v1"}),tool("atlas.sources.status"),
    r=>ids.map(id=>r.data.find(s=>s.id===id).recovery));
  out.recovery=doc;
  out.snapshots=snapshots;
  assert.ok(snapshots.every(s=>s.snapshot?.complete && s.snapshot.scope==="last_parsed_snapshot"));
  assert.ok(snapshots.slice(0,2).every(s=>s.due_releases?.known>=5 && s.due_releases.known===s.due_releases.verified));
  const state=out.recovery;
  assert.equal(state.source_id,"gdelt-doc");
  assert.ok(state.last_attempt_at&&state.gap_status&&Number.isInteger(state.unresolved_windows));
  assert.ok(Object.hasOwn(state,"provider_retry_at")&&Object.hasOwn(state,"local_retry_at"));
  if (state.first_gap_at && state.complete_through) assert.ok(state.complete_through<=state.first_gap_at);
});
for (const documentId of documents) await check(documentId,async out=>{
  const row=await pair(get("timeline/"+documentId),tool("atlas_timeline_detail",{documentId}),r=>r.item);
  Object.assign(out,{kind:row.kind,source:row.sourceId,status:row.status,topics:row.topics,published:row.publishedAt,
    claims:row.claims.map(c=>[c.type,c.status,c.startAt]),evidence:row.evidence.length,
    titleSha256:createHash("sha256").update(row.title).digest("hex")});
  assert.equal(row.documentId,documentId);
  assert.equal(row.sourceId,documentId.split(":")[1]);
  assert.ok(row.title.trim()&&row.publishedAt&&row.evidence.some(e=>e.documentId===documentId));
  if (documentId.includes(":yonhap-")) {
    assert.ok(out.topics.includes("society.student")&&out.topics.includes("society.protest"));
    assert.deepEqual(out.claims,[["protest","announced",null]]);
    assert.equal(out.status,"announced");
  } else {
    assert.equal(out.kind,"lead");
    assert.equal(row.eventId,null);
  }
});
await Promise.all([
  ...[false,true].map(personal=>check(personal?"personal":"anonymous",async()=>{
    const key=personal?"watches-personal":"watches-anonymous";
    const status=await request(key,api+"watches",{headers:personal?{"X-Atlas-Personal":"1"}:{}},true);
    assert.equal(status,personal?200:403);
  })),
  check("disclosures",async out=>{
    const ids=await pair(get("company-disclosures",{limit:20}),tool("atlas.company.disclosures",{limit:20}),r=>{
      assert.equal(r.profile,"company_disclosures_v1");
      return r.data.map(d=>d.id);
    });
    out.count=ids.length;
    assert.ok(ids.length&&ids.every(Boolean)&&new Set(ids).size===ids.length);
  }),
  check("company-news",async out=>{
    const r=await get("company-news",{limit:20});
    assert.equal(r.profile,"company_news_latest_v1");
    out.count=r.data.length;
    assert.ok(out.count);
  }),
  check("newsroom",async out=>{
    const r=await get("newsroom");
    out.profile=r.profile;
    assert.equal(out.profile,"personal_newsroom_v1");
    out.highlights=r.data.highlights.length;
    assert.ok(out.highlights);
  })
]);
await check("sameRuntime",async out=>{
  out.pid=(await get("runtime")).pid;
  assert.equal(out.pid,report.checks.runtime.pid);
});
report.ok=Object.values(report.checks).every(r=>r.ok);
report.finishedAt=new Date().toISOString();
save();
console.log(file,report.ok,Object.keys(report.checks).filter(k=>!report.checks[k].ok));
if (!report.ok) process.exitCode=1;
