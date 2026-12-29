import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { loadConfig } from "../src/config.js";
import { openAtlasStore } from "../src/atlasStore.js";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { buildCatchupWindow, createCollector, startCollectorScheduler } from "../src/atlasCollector.js";
import { completionState, saveRecovery } from "../src/atlasRecovery.js";
import { selectHeadlines } from "../src/atlasNewsroom.js";
import { track } from "../src/newsroom/daily.js";
import { createVerificationDirectory } from "../scripts/lib/verification-output.mjs";

const config = loadConfig({ ATLAS_AUTO_COLLECT:"false" });
const federal = buildSourceRegistry(config).get("federal-register");
const before = "2026-12-24T00:00:00.000Z";
const now = "2026-12-25T00:00:00.000Z";
function registryFor(source) {
  return { all:[source], enabled:[source], get:id => id === source.id ? source : null };
}
function response(url, data) {
  return { url:String(url), status:200, data, rawPayload:JSON.stringify(data) };
}
function notice(id, date, title) {
  return { document_number:id, title, html_url:"https://www.federalregister.gov/documents/" + id, publication_date:date, type:"Rule" };
}

test("an older eligible notice reaches the newsroom after 240 newer events and trade after 400 newer notices", async t => {
  const store = openAtlasStore(":memory:");
  t.after(() => store.close());
  store.registerSources([federal], before);
  const title = "Export controls on advanced semiconductor equipment";

  const insert = store.db.prepare(`INSERT INTO documents
    (id, source_id, document_type, canonical_url, title, language, published_at, fetched_at, publisher, publisher_key,
    title_hash, content_hash, dedupe_key, title_tokens_json, tags_json, raw_metadata_json, first_seen_at, last_seen_at)
    VALUES (?, 'federal-register','government_notice',?,?,'en',?,?, 'GPO','GPO',?,?,?, '[]','[]','{}',?,?)`);
  const event = store.db.prepare(`INSERT INTO events
    (id,event_type,title,primary_domain,lifecycle,verification_status,event_severity,confidence,first_seen_at,
    last_updated_at,geo_scope,representative_document_id,derivation_method,derivation_version,created_at,updated_at)
    VALUES (?,'politics.regulation',?,'politics','ongoing','official_confirmed','low',1,?,?,'US',?,'test','1',?,?)`);
  const evidence = store.db.prepare("INSERT INTO event_evidence VALUES (?,?,'official',1,1)");
  store.transaction(() => {
    for (let i=0;i<408;i++) {
      const id = String(i), time = i ? now : before;
      const headline = i ? "Administrative notice " + i : title;
      insert.run(id,notice(id).html_url,headline,time,time,id,id,id,time,time);
      event.run(id,headline,time,time,id,time,time);
      evidence.run(id,id);
    }
  });
  const rows = store.newsroomCandidates("politics", before, now);
  assert.equal(rows.length,408);
  assert.equal(rows.at(-1).title, title);
  assert.equal(selectHeadlines(rows,now)[0]?.title, title);
  assert.equal(track(store,now).find(item=>item.name==="出口管制").reports[0]?.title,title);
});

// Reopen the real SQLite scheduler on each tick. Only the injected clock moves.
// No requestRun, markSchedulesDue or manual collector calls are involved.
async function scheduled(dbPath, source, at, getJson) {
  const store = openAtlasStore(dbPath);
  const clock = () => new Date(at);
  const registry = registryFor(source);
  const options = { ...config, collector:{ ...config.collector, schedulerEnabled:true, collectOnStart:at===before, pollMs:10, jitterRatio:0 } };
  store.registerSources([source], at);
  const collector = createCollector({store, registry, clock, config:options, http:{getJson}, logger:{warn() {}}});
  const scheduler = startCollectorScheduler({store, registry, clock, config:options, collector});
  try {
    for (let i=0;i<500;i++) {
      const result = scheduler.status().last_tick_results[0];
      if (result) return { result, state:store.listSources()[0].recovery, count:store.getStats().documents };
      await wait(10);
    }
    assert.fail("Scheduler did not resume " + JSON.stringify(store.getScheduleState(source.id)));
  } finally {
    await scheduler.stop();
    store.close();
  }
}

test("three-day outage and partial Federal Register page resume after reopening, even across malformed response", async () => {
  const path = join(createVerificationDirectory("p1-outage"), "atlas.sqlite");
  const requests = [];
  const http = async url => {
    requests.push([url.searchParams.get("conditions[publication_date][gte]"),
      url.searchParams.get("conditions[publication_date][lte]"),url.searchParams.get("page")]);
    switch (requests.length) {
      case 2: return response(url, {count:41, total_pages:2, results:Array.from({length:40}, (_,i)=>
        notice("n"+i,"2026-12-24","Regional administrative permit "+i))});
      case 3: return response(url, {count:41, total_pages:2, results:[notice("last","2026-12-24","Export controls")]});
      case 4: return response(url, {renamed:[]});
      default: return response(url, {count:0,results:[]});
    }
  };
  const initial = await scheduled(path, federal, before, http);
  assert.equal(initial.state.complete_through,before);
  let tick = await scheduled(path, federal, "2026-12-27T00:00:00.000Z", http);
  assert.equal(tick.result.status,"partial");
  assert.equal(tick.state.next_page,2);
  assert.equal(tick.state.complete_through,before);
  assert.equal(tick.state.gap_status,"recovering");
  assert.equal(tick.count,40);
  tick = await scheduled(path, federal, tick.result.next_due_at, http);
  assert.deepEqual(requests[2],[...requests[1].slice(0,2),"2"]);
  assert.equal(requests[1][0],"2026-12-23");
  assert.equal(tick.count,41);
  assert.equal(tick.state.reason,"next_window");
  const checkpoint = tick.state;
  tick = await scheduled(path, federal, tick.result.next_due_at, http);
  assert.equal(tick.result.status,"failed");
  assert.equal(tick.state.last_response_at,tick.result.finished_at);
  assert.equal(tick.state.last_parse_at,checkpoint.last_parse_at);
  assert.equal(tick.state.complete_through,checkpoint.complete_through);
  for (let i=0;i<6 && tick.state.gap_status!=="none";i++) {
    tick = await scheduled(path, federal, tick.result.next_due_at, http);
  }
  assert.deepEqual(requests[4],requests[3]);
  assert.equal(tick.state.gap_status,"none");
  assert.equal(tick.state.complete_through,tick.result.finished_at);
  assert.equal(tick.state.pending_from,null);
  assert.equal(tick.count,41);
});

test("latest-only snapshots compare anchors and leave a missing interval unknown after a successful poll", async () => {
  const path = join(createVerificationDirectory("p1-latest"), "atlas.sqlite");
  const source = { ...federal, catchupMode:"latest_only" };
  const snapshot = id => url => response(url,{results:[notice(id,"2026-12-24","Public review "+id)]});
  await scheduled(path,source,before,snapshot("old"));
  const poll = await scheduled(path,source,now,snapshot("new"));
  assert.equal(poll.state.anchor_overlap,false);
  assert.equal(poll.state.gap_status,"unknown");
  assert.equal(poll.state.complete_through,null);
  const replay = await scheduled(path,source,poll.result.next_due_at,snapshot("new"));
  assert.equal(replay.state.anchor_overlap,true);
  assert.equal(replay.state.gap_status,"unknown");
  assert.equal(replay.count,2);
});

test("NDL advances by returned records, USGS keeps more than 100 and GDELT requests smaller windows", async () => {
  const run = async (id, data, page=1) => {
    const source = buildSourceRegistry(config).get(id);
    let request;
    const result = await source.run({ source, now:()=>now, catchup:{from:before,to:now,page},
      http:{ getJson: url => { request = url; return response(url,data); } } });
    return { request, result };
  };
  const ndl = await run("jp-ndl-diet-minutes", { numberOfRecords:33, startRecord:31, nextRecordPosition:32,
    meetingRecord:[{issueID:"A31", nameOfMeeting:"Session", meetingURL:"https://kokkai.ndl.go.jp/31", date:"2026-12-24"}] }, 31);
  assert.equal(ndl.request.searchParams.get("startRecord"),"31");
  assert.equal(ndl.result.window_page.next,32);
  assert.equal(ndl.result.status,"partial");
  const usgs = await run("usgs-earthquake", {features:Array.from({length:200},(_,i)=>({
    id:String(i), properties:{time:Date.parse(before), place:"District "+i, url:"https://earthquake.usgs.gov/"+i} }))});
  assert.equal(usgs.result.documents.length,200);
  assert.equal(usgs.result.window_page.next,201);
  const tail = await run("usgs-earthquake",{features:[]},201);
  assert.equal(tail.request.searchParams.get("offset"),"201");
  assert.equal(tail.result.status,"success");
  const gdelt = await run("gdelt-doc",{articles:Array.from({length:250},(_,i)=>({
    title:"Discovery "+i, url:"https://example.org/"+i, domain:"example.org", seendate:"20261224T000000Z"
  }))});
  assert.equal(gdelt.result.status,"partial");
  assert.equal(gdelt.result.window_page.split,true);
});

test("upgrade starts at the earlier unproven boundary even when the last attempt is seven days later", () => {
  const gdelt = buildSourceRegistry(config).get("gdelt-doc");
  const earlier = "2026-12-17T02:28:45.000Z";
  const later = "2026-12-24T23:30:54.000Z";
  for (const [last_success_at,last_catchup_from] of [[earlier,later],[later,earlier]]) {
    const plan = buildCatchupWindow(gdelt,{last_success_at,last_catchup_from},now,86400000);
    assert.ok(plan.from <= earlier && plan.to > earlier, JSON.stringify(plan));
    assert.ok(plan.to < later);
  }
});

test("a saturated one-minute gap survives a restart while the scheduler completes later intervals", async () => {
  const path = join(createVerificationDirectory("p1-saturated"), "atlas.sqlite");
  const gdelt = {...buildSourceRegistry(config).get("gdelt-doc"),enabled:true,disabledReason:null};
  const store = openAtlasStore(path);
  const end = "2026-12-24T00:01:00.000Z";
  const plan = {mode:"window",from:before,to:end,page:1};
  const evidence = {status:"partial",truncated:true,window_page:{split:true},processed_item_count:40,http_status:200};
  try {
    store.registerSources([gdelt],before);
    store.initializeScheduleState([gdelt],{now:before,collectOnStart:true});
    const state = completionState({complete_from:"2026-12-23T00:00:00.000Z", complete_through:before},plan,evidence,end);
    store.claimSchedule(gdelt.id,"prior-owner",before,end);
    store.transaction(()=>{
      store.completeSchedule(gdelt.id,"prior-owner",{ nextDueAt:end,consecutiveFailures:0,
        attemptedAt:end,successAt:end,status:"partial",gapStatus:"recoverable_partial",catchupFrom:before,catchupTo:end });
      saveRecovery(store.db,gdelt.id,state);
    });
    assert.equal(state.scan_through,end);
    assert.equal(state.complete_through,before);
  } finally { store.close(); }
  const urls = [];
  const getJson = url => { urls.push(url); return response(url,{articles:[]}); };
  const tick = await scheduled(path,gdelt,"2026-12-24T00:10:00.000Z",getJson);
  assert.equal(tick.state.complete_through,before);
  assert.ok(tick.state.scan_through > end);
  assert.equal(tick.state.gap_status,"unknown");
  assert.equal(tick.state.unresolved_windows,1);
  assert.equal(urls[0].searchParams.get("maxrecords"),"250");
  // The provider needs 30 minutes on the wire. Historical replay must
  // still begin beyond the unresolved hole, even with this overlap.
  assert.equal(urls[0].searchParams.get("startdatetime"),"20261223234000");
  assert.equal(urls[0].searchParams.get("enddatetime"),"20261224001000");
  assert.equal(tick.state.pending_from,"2026-12-24T00:00:45.000Z");
  assert.ok(tick.state.pending_from > before);
  const read = openAtlasStore(path,{readOnly:true});
  try {
    const gap = read.db.prepare("SELECT * FROM source_recovery_gaps").get();
    assert.equal(gap.window_from,before);
    assert.equal(gap.window_to,end);
    assert.equal(gap.reason,"window_limit_reached");
  } finally { read.close(); }
});

test("archive WAL recovery keeps due work unclaimed until the binding is available", async t => {
  const store = openAtlasStore(":memory:");
  store.registerSources([federal], before);
  const registry = registryFor(federal), clock = () => new Date(before);
  const options = {...config, collector:{...config.collector, schedulerEnabled:true, collectOnStart:true, pollMs:10, jitterRatio:0}};
  let available = false;
  store.externalRaw = {status:()=>({available,reason:"RAW_ARCHIVE_UNAVAILABLE"}),close(){}};
  const http = {getJson:async url => response(url,{count:0,results:[]})};
  const collector = createCollector({store,registry,clock,config:options,http});
  const scheduler = startCollectorScheduler({store,registry,clock,config:options,collector});
  const initial = store.listScheduleStates();
  t.after(async()=>{await scheduler.stop();store.close();});
  for(let i=0;i<300 && !scheduler.status().archive_wait;i++) await wait(10);
  assert.equal(scheduler.status().archive_wait?.reason,"RAW_ARCHIVE_UNAVAILABLE");
  assert.deepEqual(store.listScheduleStates(),initial);
  assert.equal(store.db.prepare("SELECT count(*) n FROM source_runs").get().n,0);
  available = true;
  for(let i=0;i<300 && !scheduler.status().last_tick_results.length;i++) await wait(10);
  assert.equal(scheduler.status().archive_wait,null);
  assert.equal(scheduler.status().last_tick_results[0]?.status,"success");
  assert.equal(store.listSources()[0].recovery.complete_through,before);
});

test("Federal Register permits omitted results only on an explicitly empty first page", async () => {
  const path = join(createVerificationDirectory("p1-federal-empty"),"atlas.sqlite");
  const day = {description:"Documents published from 12/26/2026 to 12/26/2026",count:0};
  let tick = await scheduled(path,federal,before,url=>response(url,day));
  assert.equal(tick.result.status,"success");
  assert.equal(tick.state.complete_through,before);
  assert.equal(tick.count,0);
  tick = await scheduled(path,federal,tick.result.next_due_at,url=>response(url,{count:1}));
  assert.equal(tick.result.status,"failed");
  assert.equal(tick.state.complete_through,before);
  assert.equal(tick.state.gap_status,"recovering");
  for (const data of [{count:"0"},{count:0,results:null},{count:0,next_page_url:"next"},{count:0,total_pages:2}]) {
    await assert.rejects(federal.run({source:federal,catchup:{from:before,to:now},now:()=>now,
      http:{getJson:url=>response(url,data)}}),/Invalid Federal Register window structure/);
  }
});

test("Federal Register missing results on page two cannot advance a prior verified window", async () => {
  const path = join(createVerificationDirectory("p1-federal-page"),"atlas.sqlite");
  let tick = await scheduled(path,federal,before,url=>response(url,{count:0,results:[]}));
  tick = await scheduled(path,federal,tick.result.next_due_at,url=>response(url,{
    count:41,total_pages:2,results:Array.from({length:40},(_,i)=>notice("n"+i,"2026-12-24","Permit "+i))}));
  assert.equal(tick.state.next_page,2);
  const prior = tick.state;
  let page;
  tick = await scheduled(path,federal,tick.result.next_due_at,url=>{
    page = url.searchParams.get("page");
    return response(url,{count:0});
  });
  assert.equal(page,"2");
  assert.equal(tick.result.status,"failed");
  assert.equal(tick.state.next_page,2);
  assert.equal(tick.state.pending_from,prior.pending_from);
  assert.equal(tick.state.pending_to,prior.pending_to);
  assert.equal(tick.state.complete_through,before);
});
