import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { createServer } from "node:http";
import { setTimeout as wait } from "node:timers/promises";
import { createVerificationDirectory } from "../scripts/lib/verification-output.mjs";
import { loadConfig } from "../src/config.js";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { openAtlasStore } from "../src/atlasStore.js";
import { createCollector, computeScheduleOutcome, startCollectorScheduler } from "../src/atlasCollector.js";
import { buildCatchupWindow, completionState, saveRecovery } from "../src/atlasRecovery.js";
import { createHttpClient, createWorkerHttpClient, SourceHttpError } from "../src/atlasHttp.js";
import { publisherDisposition } from "../src/sources/news/publisherFeeds.js";
import { createAtlasRuntime } from "../src/atlasServer.js";
import { queryState } from "../src/atlasQueryState.js";
import { rebuildBatch } from "../src/documents/projection.js";
import { createIntelDocument } from "../src/documents/normalize.js";

const config = loadConfig({ATLAS_AUTO_COLLECT:"false",ATLAS_COLLECT_ON_START:"false",
  ATLAS_CONTENT_USAGE_CONTEXT:"personal_noncommercial"});
const registry = buildSourceRegistry(config);
const doc = {...registry.get("gdelt-doc"),enabled:true};
const at = "2026-12-27T00:00:00.000Z";
const from = "2026-12-15T23:43:00.000Z", to = "2026-12-16T00:13:00.000Z";
const history = {mode:"window",from,to,page:1};
const failure = {status:"rate_limited",http_status:429};
const complete = {status:"success",http_status:200,completeness_status:"complete",processed_item_count:1};
const shift = (time,ms)=>new Date(Date.parse(time)+ms).toISOString();

test("P126 real scheduler persists DOC live and historical turns with mock 429 and separate retry clocks",async()=>{
  const file=join(createVerificationDirectory("p126-scheduler"),"schedule.sqlite");
  const registry={all:[doc],enabled:[doc],get:id=>id===doc.id?doc:null};
  const requests=[];
  let now=at;
  for (let i=0;i<5;i++) {
    const store=openAtlasStore(file);
    store.registerSources([doc],now);
    const retry=shift(now,i%2?1000:7200000);
    const http={getJson(url) {
      requests.push(String(url));
      throw new SourceHttpError("busy",{status:429,retryAfterAt:retry});
    }};
    const options={store,registry,clock:()=>new Date(now),http,logger:{warn(){}},
      config:{...config,collector:{...config.collector,schedulerEnabled:true,collectOnStart:i===0,pollMs:10,jitterRatio:0}}};
    const scheduler=startCollectorScheduler({...options,collector:createCollector(options)});
    try {
      for (let n=0;n<500 && !scheduler.status().last_tick_results.length;n++) await wait(10);
      assert.equal(requests.length,i+1);
      const state=store.listSources()[0].recovery;
      assert.equal(state.provider_retry_at,retry);
      assert.equal(state.complete_through,null);
      assert.equal(state.scan_through,null);
      const schedule=store.getScheduleState(doc.id);
      assert.equal(schedule.backoff_until,[retry,state.local_retry_at].sort().at(-1));
      assert.equal(store.markSchedulesDue([doc.id],shift(schedule.backoff_until,-1)),0);
      now=schedule.next_due_at;
    } finally { await scheduler.stop(); store.close(); }
  }
  assert.equal(requests[0],requests[1]);
  assert.notEqual(requests[0],requests[2]);
  assert.equal(requests[0],requests[3]);
  assert.notEqual(requests[0],requests[4]);
});

test("P126 DOC first replay then alternating history and live across SQLite reopens and cooldowns",()=>{
  const file = join(createVerificationDirectory("p126-doc"),"doc.sqlite");
  let state = completionState(null,history,failure,at);
  let schedule = {consecutive_failures:1};
  let now = shift(at,86400000);
  // Live success at i=3 resets consecutive_failures. The first subsequent
  // failure earns one replay before alternating resumes.
  const turns=["history","live","history","live","history","history","live","history","live"];
  for (const [i,turn] of turns.entries()) {
    const store=openAtlasStore(file);
    try {
      store.registerSources([doc],now);
      saveRecovery(store.db,doc.id,state);
    } finally { store.close(); }
    const reopened=openAtlasStore(file,{readOnly:true});
    try { state=reopened.db.prepare("SELECT * FROM source_recovery WHERE source_id=?").get(doc.id); }
    finally { reopened.close(); }
    const plan=buildCatchupWindow(doc,schedule,now,86400000,state);
    assert.equal(Boolean(plan.refresh),turn==="live","turn "+i);
    if (plan.refresh) assert.equal(plan.to,now);
    else assert.deepEqual([plan.from,plan.to],[from,to]);
    const result = i===3 ? complete : {...failure,retry_after_at:shift(now,7200000)};
    const outcome = computeScheduleOutcome({result,schedule,source:doc,catchup:plan,finishedAt:now,
      config:config.collector,random:()=>0});
    state=completionState(state,plan,{...result,local_retry_at:outcome.backoffUntil},now);
    assert.deepEqual([state.pending_from,state.pending_to,state.scan_through,state.complete_through],[from,to,null,null]);
    assert.equal(state.provider_retry_at,result.retry_after_at??null);
    assert.equal(state.local_retry_at,outcome.backoffUntil);
    schedule={consecutive_failures:outcome.consecutiveFailures};
    now=result.retry_after_at || outcome.nextDueAt;
  }
});

test("P126 existing DOC streak hands off the overdue refresh, retaining the first retry guarantee",()=>{
  const stalled={...completionState(null,history,failure,at),refresh_due:1};
  const plan=failures=>buildCatchupWindow(doc,{consecutive_failures:failures},at,86400000,stalled);
  assert.equal(plan(1).from,from);
  assert.equal(plan(42).refresh,true);
  const after=completionState(stalled,plan(42),failure,at);
  const retry=buildCatchupWindow(doc,{consecutive_failures:43},shift(at,3600000),86400000,after);
  assert.deepEqual([retry.from,retry.to],[from,to]);
});

test("P126 DOC live failure cannot replace split, empty, saturated or deferred history",()=>{
  const empty={status:"partial",responded:true,window_page:{empty:true}};
  const split={...complete,status:"partial",window_page:{split:true}};
  const earlier={complete_through:from,scan_through:from,deferred_from:shift(from,-7200000),deferred_to:from};
  for (const result of [empty,split]) {
    const pending=completionState(earlier,history,result,to);
    const plan=buildCatchupWindow(doc,{},at,86400000,pending);
    assert.ok(!plan.refresh);
    const failed=completionState(pending,plan,failure,at);
    const replay=buildCatchupWindow(doc,{},shift(at,3600000),86400000,failed);
    assert.deepEqual([replay.from,replay.to],[plan.from,plan.to]);
    const repeated=completionState(failed,replay,failure,shift(at,3600000));
    const live=buildCatchupWindow(doc,{},shift(at,7200000),86400000,repeated);
    assert.ok(live.refresh);
    for (const response of [empty,split,failure,complete]) {
      const after=completionState(repeated,live,response,live.to);
      for (const key of ["complete_through","scan_through","pending_from","pending_to","next_page",
        "page_keys_json","deferred_from","deferred_to","first_gap_at","reason"]) assert.equal(after[key],repeated[key]);
      assert.equal(after.gap,undefined);
      assert.deepEqual(buildCatchupWindow(doc,{},shift(at,10800000),86400000,after),replay);
    }
  }
});

test("P126 non-DOC pending pages keep the original refresh rule",()=>{
  const source={id:"federal-register",catchupMode:"window",cadenceMs:900000};
  const prior={pending_from:from,pending_to:to,reason:"next_page",next_page:2};
  const plan=buildCatchupWindow(source,{},at,86400000,prior);
  assert.equal(plan.page,2);
  const next=completionState(prior,plan,{status:"failed"},at);
  assert.equal(next.refresh_due,1);
  assert.equal(buildCatchupWindow(source,{},at,86400000,next).refresh,true);
});

const item = (link,title="headline",date=at)=>`<item><title>${title}</title><link>${link}</link><pubDate>${date}</pubDate><description>PRIVATE_BODY</description></item>`;
const feed = rows=>({getText(url){
  const data="<rss>"+rows.join("")+"</rss>";
  return {url,status:200,data,rawPayload:data,etag:"v1"};
}});
const good="https://news.ltn.com.tw/news/life/breakingnews/781";
test("P126 LTN receipts replay without content or credentials, including an all-rejected run",async t=>{
  const store=openAtlasStore(":memory:");
  t.after(()=>store.close());
  const source=registry.get("ltn-latest");
  store.registerSources([source],at);
  const bad=[item(good,""),item(good,"PRIVATE".repeat(200)),item(good+"?token=PRIVATE"),
    item("https://PRIVATE:user@news.ltn.com.tw/PRIVATE"),item(good,"title","PRIVATE_DATE"),
    item(good,"title","2026-12-26"),item(good,"title",shift(at,5000)),item("https://other.example/PRIVATE")];
  const rows=[item(good),item(good),item(good.replace("life","world")),item(good,"old",shift(at,-8*86400000)),...bad];
  let time=at;
  const collector=createCollector({store,registry,http:feed(rows),config,clock:()=>new Date(time),logger:{warn(){}}});
  for (let i=0;i<3;i++) {
    if (i===2) rows.splice(0,4);
    const result=await collector.runSource(source.id);
    const run=store.db.prepare("SELECT * FROM source_runs WHERE id=?").get(result.run_id);
    const raw=store.db.prepare("SELECT payload_text FROM raw_fetches WHERE source_run_id=?").all(result.run_id);
    assert.equal(raw.length,1);
    assert.doesNotMatch(raw[0].payload_text,/PRIVATE|other\.example|token=/);
    const receipt=JSON.parse(raw[0].payload_text);
    assert.equal(run.status,i===2?"failed":"partial");
    assert.equal(run.http_status,200);
    assert.deepEqual([run.upstream_item_count,run.processed_item_count,run.intentionally_skipped_count,run.failed_count],
      [rows.length,i===2?0:1,i===2?0:3,bad.length]);
    assert.equal(receipt.items.length+receipt.exceptions.length,rows.length);
    assert.deepEqual(receipt.counts,{accepted:i===2?0:1,excluded:i===2?0:2,duplicate:i===2?0:1,rejected:bad.length});
    assert.equal(receipt.reason_counts.duplicate_document,i===2?undefined:1);
    assert.equal(receipt.reason_counts.other_edition,i===2?undefined:1);
    assert.equal(receipt.reason_counts.url_credentials,1);
    assert.equal(receipt.reason_counts.title_limit,1);
    assert.equal(receipt.reason_counts.time_future,1);
    for (const {outcome,reason,item_sha256,facts} of receipt.exceptions) {
      assert.match(item_sha256,/^[a-f0-9]{64}$/);
      if (outcome!=="duplicate") assert.deepEqual(publisherDisposition(facts),{outcome,reason});
    }
    assert.equal(store.db.prepare("SELECT count(*) n FROM documents").get().n,1);
    time=shift(time,1000);
  }
  assert.equal(store.listSources()[0].health.status,"failed");
});

for (const old of [false,true]) test("P126 BOJ after item 40: "+(old?"expired":"eligible"),async()=>{
  const source=registry.get("boj-news");
  const rows=Array.from({length:57},(_,n)=>item("http://www.boj.or.jp/en/news/"+n,"BOJ "+n,
    n>=40 && old ? shift(at,-8*86400000) : at));
  const result=await source.run({source,now:()=>at,http:feed(rows)});
  const receipt=JSON.parse(result.fetches[0].payload_text);
  assert.equal(result.counts.upstream_item_count,57);
  assert.equal(result.documents.length,old?40:57);
  assert.equal(receipt.reason_counts.outside_window??0,old?17:0);
  assert.equal(result.counts.intentionally_skipped_count,old?17:0);
  assert.equal(result.counts.failed_count,0);
  if (!old) assert.equal(result.documents.at(-1).title,"BOJ 56");
});

test("P126 transport errors preserve allowed codes in client and worker without leaking request or response",async t=>{
  const server=createServer((req,res)=>req.url.startsWith("/invalid")?res.end("PRIVATE_JSON"):req.socket.destroy());
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base="http://127.0.0.1:"+server.address().port;
  const options={userAgent:"test",timeoutMs:3000,maxResponseBytes:4096,rawPayloadBytes:4096};
  for (const client of [createHttpClient(options),createWorkerHttpClient(options)]) {
    try {
      for (const path of ["/PRIVATE","/invalid"]) {
        await assert.rejects(client.getJson(base+path+"?q=PRIVATE",{retries:0,headers:{Authorization:"PRIVATE"}}),e=>{
          assert.doesNotMatch(String(e)+JSON.stringify(e),/PRIVATE|\?/);
          if (path==="/invalid") assert.match(e.message,/Invalid JSON/);
          else {
            assert.match(e.code,/^(UND_ERR_SOCKET|ECONNRESET)$/);
            assert.ok(e.message.includes(e.code));
          }
          return true;
        });
      }
    } finally { await client.close?.(); }
  }
  t.mock.method(globalThis,"fetch",async()=>{throw Object.assign(new Error("PRIVATE"),{code:"PRIVATE_CODE"});});
  await assert.rejects(createHttpClient(options).getText(base+"/PRIVATE",{retries:0}),e=>e.code===null && !String(e).includes("PRIVATE"));
});

async function mcp(base,name,args) {
  const version="2026-07-28";
  const response=await fetch(base+"/mcp",{method:"POST",headers:{Accept:"application/json, text/event-stream",
    "Content-Type":"application/json","MCP-Protocol-Version":version,"Mcp-Method":"tools/call","Mcp-Name":name},
    body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args,_meta:{
      "io.modelcontextprotocol/protocolVersion":version,"io.modelcontextprotocol/clientCapabilities":{},
      "io.modelcontextprotocol/clientInfo":{name:"p126",version:"1"}}}})});
  const body=await response.text();
  const result=JSON.parse(body.match(/^data: (.+)$/m)?.[1]??body).result;
  assert.ok(result && !result.isError,body.slice(0,350));
  return result.structuredContent;
}

test("P126 REST and MCP agree on 37 current technology sources, 28 gaps and independent reader coverage",async t=>{
  const all=Array.from({length:38},(_,i)=>({...doc,id:"p126-"+i,name:"p126-"+i,domains:["technology"],enabled:i<37}));
  const runtime=createAtlasRuntime({config:{...config,port:0,host:"127.0.0.1",
    dbPath:join(createVerificationDirectory("p126-status"),"status.sqlite")},
    endpointStatePath:null,registry:{all,enabled:all.slice(0,37),get:id=>all.find(s=>s.id===id)},
    http:{getJson(){assert.fail("unexpected poll");}}});
  t.after(()=>runtime.close());
  const {store}=runtime;
  const time=new Date().toISOString();
  for (const [i,s] of all.entries()) {
    if (!s.enabled) continue;
    const id=store.beginSourceRun(s,time);
    if (i<2) {
      const article=createIntelDocument(s,{externalId:s.id,title:"Technology "+i,
        url:"https://example.org/"+i,publishedAt:time},time);
      store.upsertDocument(article,id,null,time);
    }
    store.finishSourceRun(id,{finishedAt:time,status:i===36?"partial":"success"});
    if (i<28) saveRecovery(store.db,s.id,completionState(null,{mode:"latest_only",gapStatus:"bounded"},complete,time));
  }
  rebuildBatch(store.db);
  const base="http://127.0.0.1:"+(await runtime.listen()).port;
  const rest=await (await fetch(base+"/api/v1/sources?domain=technology&profile=source_status_v1")).json();
  const remote=await mcp(base,"atlas.sources.status",{domain:"technology"});
  const axes=r=>r.data.map(({id,enabled,health:h})=>[id,enabled,h.status,h.freshness_status,h.last_gap_status]);
  assert.deepEqual(axes(rest),axes(remote));
  assert.deepEqual(rest.coverage,remote.coverage);
  assert.deepEqual(rest.warnings,remote.warnings);
  const c=rest.coverage;
  assert.deepEqual([c.status,c.healthy_sources,c.degraded_sources,c.expected_sources,c.current_sources,
    c.successful_sources,c.disabled_sources,c.gap_unknown_sources],["partial",36,1,37,37,37,1,28]);
  assert.equal(c.history_coverage.status,"unknown");
  assert.equal(c.filter_coverage.status,"unknown");
  assert.equal(rest.warnings.filter(w=>w.code==="SOURCE_GAP_UNKNOWN").length,28);
  assert.equal(rest.warnings.filter(w=>w.code==="SOURCE_DEGRADED").length,1);
  const fresh=await (await fetch(base+"/api/v1/freshness?domain=technology")).json();
  assert.deepEqual(fresh.coverage,c);
  assert.deepEqual(fresh.data.coverage,c);
  const page=await (await fetch(base+"/api/v1/timeline?reader=true&category=technology&limit=1")).json();
  const other=await mcp(base,"atlas_timeline",{reader:true,category:"technology",limit:1});
  assert.equal(page.index.ready,true);
  assert.equal(page.coverage.status,"unknown");
  assert.deepEqual(page.coverage,other.coverage);
  assert.deepEqual([page.total,page.coverage.returned,page.coverage.classified],[2,1,1]);
  assert.ok(page.nextCursor);
  assert.equal(store.db.prepare("SELECT count(*) n FROM source_runs").get().n,37);
});

test("P126 a single degraded, bounded or recovering source separately rules out full registry health",()=>{
  for (const [status,gap] of [["healthy","unknown"],["healthy","bounded"],["healthy","recoverable_partial"],
    ["healthy","unrecoverable"],["degraded","none"],["failed","none"]]) {
    const allSources=[{id:"one",enabled:true,health:{status,freshness_status:"current",last_success_at:at,last_gap_status:gap}}];
    const result=queryState({store:{getDataAsOf:()=>null}},{},{includeDomains:false,allSources});
    assert.equal(result.freshness.status,"current");
    assert.equal(result.coverage.status,"partial");
    assert.ok(result.warnings.length);
  }
});
