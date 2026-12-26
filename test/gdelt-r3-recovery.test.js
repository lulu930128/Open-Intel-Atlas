import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { createVerificationDirectory } from "../scripts/lib/verification-output.mjs";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { createCollector, startCollectorScheduler } from "../src/atlasCollector.js";
import { createHttpClient, SourceHttpError } from "../src/atlasHttp.js";
import { completionState, initializeRecovery, recoveryRows, saveRecovery } from "../src/atlasRecovery.js";
import { openAtlasStore } from "../src/atlasStore.js";
import { loadConfig } from "../src/config.js";

const config = loadConfig({ ATLAS_AUTO_COLLECT:"false" });
const source = { ...buildSourceRegistry(config).get("gdelt-doc"), enabled:true, disabledReason:null };
const registry = { all:[source], enabled:[source], get:id=>id===source.id?source:null };
const from = "2026-12-17T02:28:30.376Z", to = "2026-12-17T02:58:30.376Z";
const plan = {mode:"window",from,to,page:1};
const article = {title:"Release",url:"https://example.org/doc",seendate:"20261217T024500Z"};
const response = (url,articles) => ({url:String(url),status:200,contentType:"application/json",
  rawPayload:JSON.stringify({articles}),data:{articles}});
function run(articles,catchup=plan) {
  return source.run({source,now:()=>to,catchup,http:{getJson(url,options){
    assert.equal(options.retries,0);
    assert.equal(options.timeoutMs,45000);
    return response(url,articles);
  }}});
}
function transition(result,window=plan) {
  return completionState(null,window,{...result,http_status:200,completeness_status:result.completeness.status,
    ...result.counts,truncated:result.completeness.truncated},to);
}

test("GDELT preserves the pending range across a 24-hour 429 backoff and SQLite reopen",async()=>{
  const path = join(createVerificationDirectory("gdelt-recovery"),"schedule.sqlite");
  const resume = "2026-12-18T02:58:30.376Z", requests=[];
  async function tick(at,initial,expectCall) {
    const store=openAtlasStore(path), clock=()=>new Date(at);
    store.registerSources([source],at);
    const http={getJson(url,options){
      requests.push(String(url));
      assert.equal(options.retries,0);
      if(initial) throw new SourceHttpError("limited",{status:429,retryAfterAt:resume});
      return response(url,[article]);
    }};
    const settings={...config,collector:{...config.collector,collectOnStart:initial,schedulerEnabled:true,pollMs:10,jitterRatio:0}};
    const collector=createCollector({store,clock,registry,http,config:settings,logger:{warn(){}}});
    const scheduler=startCollectorScheduler({store,clock,registry,collector,config:settings});
    try {
      if(expectCall) {
        for(let i=0;i<500&&!scheduler.status().last_tick_results.length;i++) await wait(10);
        assert.ok(scheduler.status().last_tick_results.length);
      } else await wait(350);
      return {recovery:store.listSources()[0].recovery,schedule:store.getScheduleState(source.id)};
    } finally { await scheduler.stop();store.close(); }
  }
  const first=await tick(to,true,true);
  assert.equal(first.recovery.reason,"rate_limited");
  assert.equal(first.schedule.backoff_until,resume);
  assert.equal(first.recovery.provider_retry_at,resume);
  assert.equal(first.recovery.local_retry_at,new Date(Date.parse(to)+source.cadenceMs).toISOString());
  const offline=openAtlasStore(path);
  try {
    assert.equal(offline.markSchedulesDue([source.id],"2026-12-18T02:58:30.375Z"),0);
  } finally {offline.close();}
  assert.equal(first.recovery.pending_from,from);
  assert.equal(first.recovery.pending_to,to);
  assert.equal(first.recovery.complete_through,null);
  await tick("2026-12-18T02:58:30.375Z",false,false);
  assert.equal(requests.length,1);
  const after=await tick(resume,false,true);
  assert.equal(requests.length,2);
  assert.equal(requests[1],requests[0]);
  assert.equal(after.recovery.complete_from,from);
  assert.equal(after.recovery.complete_through,to);
  assert.equal(after.recovery.gap_status,"recovering");
  assert.equal(after.recovery.provider_retry_at,null);
  assert.equal(after.recovery.local_retry_at,null);
});

test("scheduler-only backoff never becomes provider evidence, including legacy recovery records",()=>{
  const store=openAtlasStore(":memory:"), db=store.db;
  try {
    store.registerSources([source],to);
    store.initializeScheduleState([source],{now:to,collectOnStart:true});
    const local="2026-12-17T03:58:30.376Z";
    saveRecovery(db,source.id,completionState(null,plan,{status:"rate_limited",local_retry_at:local},to));
    assert.equal(recoveryRows(db).get(source.id).provider_retry_at,null);
    assert.equal(store.markSchedulesDue([source.id],to),0);
    assert.equal(store.markSchedulesDue([source.id],local),1);
    db.exec("ALTER TABLE source_recovery DROP COLUMN local_retry_at; ALTER TABLE source_recovery DROP COLUMN provider_retry_at");
    assert.equal(recoveryRows(db).get(source.id).local_retry_at,null);
    initializeRecovery(db);
    initializeRecovery(db);
    const state=recoveryRows(db).get(source.id);
    assert.equal(state.pending_from,from);
    assert.equal(state.local_retry_at,null);
    assert.equal(state.provider_retry_at,null);
  } finally {store.close();}
});

test("429 and HTML returned with status 200 cannot complete a DOC window or retry in transport",async t=>{
  const http=createHttpClient({timeoutMs:1000,maxResponseBytes:100000,rawPayloadBytes:10000,userAgent:"test"});
  const calls=t.mock.method(globalThis,"fetch",async()=>new Response("Slow down",{status:429,headers:{"Retry-After":"86400"}}));
  const options={source,http,now:()=>to,catchup:plan};
  await assert.rejects(source.run(options),error=>error.status===429 && !error.retryable && !!error.retryAfterAt);
  assert.equal(calls.mock.callCount(),1);
  calls.mock.mockImplementation(async()=>new Response("<html>busy</html>",{status:200,headers:{"Content-Type":"text/html"}}));
  await assert.rejects(source.run(options),/Invalid JSON/);
  calls.mock.mockImplementation(async()=>new Response('{"articles":[]}',{status:200,headers:{"Content-Type":"text/html"}}));
  await assert.rejects(source.run(options),/Invalid GDELT/);
  assert.equal(calls.mock.callCount(),3);
});

test("empty, invalid and saturated responses retain unknown coverage and never advance the complete watermark",async()=>{
  const empty=transition(await run([]));
  assert.equal(empty.reason,"gdelt_empty_unverified");
  assert.equal(empty.pending_from,from);
  assert.equal(empty.complete_through,null);
  const invalid=await run([article,article,null,{...article,seendate:"20261217T025831Z"},
    {...article,seendate:"20261217T022829Z"},{...article,seendate:"20260231T000000Z"},{...article,url:"not-a-url"}]);
  assert.equal(invalid.counts.failed_count,5);
  assert.equal(invalid.counts.intentionally_skipped_count,1);
  assert.equal(invalid.documents.length,1);
  assert.equal(transition(invalid).complete_through,null);
  const saturated=await run(Array(250).fill(article));
  assert.equal(saturated.window_page.split,true);
  assert.equal(transition(saturated).pending_to,"2026-12-17T02:43:30.376Z");
  assert.equal(transition(saturated).complete_through,null);
  await assert.rejects(run([article],{...plan,from:to}),/date window/);
  await assert.rejects(run([article],{...plan,to:"2026-12-17T03:00:00Z"}),/date window/);
});

test("bootstrap covers the entire legacy cap and zero, defers older runs and never rewinds again",()=>{
  const s=openAtlasStore(":memory:");
  const start="2026-12-15T23:43:05.740Z", earlier="2026-12-07T22:22:54.468Z";
  try {
    s.registerSources([source],to);
    for (const [begin,end,n] of [[earlier,"2026-12-08T22:22:54.468Z",40],
      [start,"2026-12-16T23:43:05.740Z",40],["2026-12-16T23:43:20.507Z",from,0]]) {
      const id=s.beginSourceRun(source,end,{catchupFrom:begin,catchupTo:end});
      s.saveRawFetches(id,source.id,[{id:"raw:"+id,request_url:"https://api.gdeltproject.org/?query=test&maxrecords=40&sort=HybridRel",
        http_status:200,content_type:"application/json",etag:null,last_modified:null,content_hash:id,payload_text:"{}",payload_truncated:0}],end);
      s.finishSourceRun(id,{status:"success",finishedAt:end,httpStatus:200,upstreamItemCount:n});
    }
    saveRecovery(s.db,source.id,completionState(null,plan,{status:"rate_limited",retry_after_at:to},from));
    s.initializeScheduleState([source],{now:to});
    const first=s.db.prepare("SELECT * FROM source_recovery").get();
    assert.equal(first.pending_from,start);
    assert.equal(first.pending_to,"2026-12-16T00:13:05.740Z");
    assert.equal(first.deferred_from,earlier);
    assert.equal(first.deferred_to,start);
    assert.equal(first.provider_retry_at,to);
    assert.equal(first.complete_through,null);
    const success={status:"success",http_status:200,completeness_status:"complete"};
    const next=completionState(first,plan,success,to);
    assert.equal(next.pending_from,earlier);
    assert.equal(next.complete_through,to);
    saveRecovery(s.db,source.id,next);
    s.initializeScheduleState([source],{now:to});
    assert.equal(recoveryRows(s.db).get(source.id).pending_from,earlier);
    const replay=completionState(next,{mode:"window",from:earlier,to:next.pending_to},success,to);
    assert.equal(replay.complete_through,to);
    assert.equal(replay.pending_from,next.pending_to);
    // A different pre-upgrade store with an expired local transport timeout.
    const id=s.beginSourceRun(source,"2026-12-17T02:58:15.376Z",{catchupFrom:from,catchupTo:to});
    s.finishSourceRun(id,{status:"failed",finishedAt:to,
      errorMessage:"Request timed out: https://api.gdeltproject.org/api/v2/doc/doc"});
    const local="2026-12-17T03:29:00.000Z";
    s.db.prepare("UPDATE source_schedule_state SET last_outcome='failed',last_attempt_at=?,next_due_at=?,backoff_until=?").run(to,local,local);
    saveRecovery(s.db,source.id,completionState(null,plan,{status:"failed",local_retry_at:local},to));
    s.initializeScheduleState([source],{now:to});
    assert.equal(s.getScheduleState(source.id).next_due_at,"2026-12-17T03:08:30.376Z");
    assert.equal(recoveryRows(s.db).get(source.id).local_retry_at,s.getScheduleState(source.id).next_due_at);
  } finally {s.close();}
});

test("second explicit empty leaves a durable hole and lets later windows run",()=>{
  const empty={status:"partial",responded:true,window_page:{empty:true}};
  const first=completionState(null,plan,empty,to);
  const next=completionState(first,plan,empty,"2026-12-19T00:00:00Z");
  assert.equal(next.gap.reason,"gdelt_empty_unverified");
  assert.equal(next.first_gap_at,from);
  assert.equal(next.complete_through,null);
  assert.equal(next.pending_from,to);
});
