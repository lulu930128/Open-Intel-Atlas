import test from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.js";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { openAtlasStore } from "../src/atlasStore.js";
import { createCollector } from "../src/atlasCollector.js";
import { buildCatchupWindow, completionState, historyAssessment, runIssue } from "../src/atlasRecovery.js";

const config = loadConfig({ATLAS_AUTO_COLLECT:"false",ATLAS_CONTENT_USAGE_CONTEXT:"personal_noncommercial"});
const registry = buildSourceRegistry(config);
const at = "2026-12-29T04:00:00.000Z";
const plan = { mode:"window", from:"2026-12-28T20:00:00.000Z", to:"2026-12-28T20:30:00.000Z", page:1 };
const response = (url,data) => ({ status:200, url:String(url), data, rawPayload:typeof data==="string"?data:JSON.stringify(data) });
const halt = (symbol,quote="",clock="11:29:20.350") => `<item><title>Halt</title>
  <ndaq:IssueSymbol>${symbol}</ndaq:IssueSymbol><ndaq:Market>NYSE</ndaq:Market>
  <ndaq:ReasonCode>M1</ndaq:ReasonCode><ndaq:HaltDate>12/28/2026</ndaq:HaltDate>
  <ndaq:HaltTime>${clock}</ndaq:HaltTime><ndaq:ResumptionDate>12/28/2026</ndaq:ResumptionDate>
  <ndaq:ResumptionQuoteTime>${quote}</ndaq:ResumptionQuoteTime></item>`;
const feed = (...items) => "<rss><ndaq:numItems>"+items.length+"</ndaq:numItems>"+items.join("")+"</rss>";

test("exchange suffix and mixed precision preserve one identity, reject strictly earlier clocks",async()=>{
  const source=registry.get("nasdaq-trade-halts");
  const parse=(...rows)=>source.run({source,now:()=>at,http:{getText:url=>response(url,feed(...rows))}});
  const one=await parse(halt("ABC="));
  const next=await parse(halt("ABC=","11:29:20"),halt("ABC","11:29:20.300"),halt("ZZZ","11:29:19"),
    halt("ABC=Q"),halt("KKK","","99:32:44"),halt("ABC","11:30:10"));
  assert.equal(next.documents.length,2);
  assert.equal(next.documents[0].id,one.documents[0].id);
  assert.notEqual(next.documents[0].id,next.documents[1].id);
  assert.equal(next.documents[0].external_id,"nasdaq-halt:NYSE:ABC=:2026-12-28T16:29:20.350Z");
  assert.equal(next.documents[0].raw_metadata.halt.resumption_quote_at,"2026-12-28T16:29:20.000Z");
  assert.equal(next.documents[0].raw_metadata.halt.quote_precision,"second");
  assert.equal(next.counts.failed_count,4);
  assert.deepEqual(next.warnings,["invalid_resumption_clock","invalid_halt_identity","invalid_halt_clock"]);
});

test("offline Nasdaq recovery is bound to the captured digest, inserts missing only and reruns empty",async t=>{
  const store=openAtlasStore(":memory:");t.after(()=>store.close());
  const source=registry.get("nasdaq-trade-halts");
  store.registerSources([source],at);
  const payload=feed(halt("ABC=","11:29:20"),halt("DEF"));
  const result=await source.run({source,now:()=>at,http:{getText:url=>response(url,payload)}});
  const run=store.beginSourceRun(source,at,{triggerKind:"scheduler"});
  const [rawId]=store.saveRawFetches(run,source.id,result.fetches,at);
  store.finishSourceRun(run,{finishedAt:at,status:"partial",httpStatus:200});
  const collector=createCollector({store,config,registry,http:{}});
  const replay=()=>collector.runSource(source.id,{publisherReplay:{db:store.db,rawId}});
  assert.equal((await replay()).inserted_count,2);
  assert.equal((await replay()).reason,"already_present");
  assert.equal(store.db.prepare("SELECT COUNT(*) n FROM documents").get().n,2);
  store.db.exec("UPDATE raw_payloads SET payload_text='wrong'");
  await assert.rejects(replay(),/Invalid Nasdaq halt archive/);
});

test("run codes separate provider refusal, connection, structure and unproven MOPS identity",()=>{
  for(const [run,code] of [
    [{status:"rate_limited",http_status:429},"http_429"],
    [{status:"rate_limited",http_status:200},"provider_throttle"],
    [{error_message:"Request failed (UND_ERR_CONNECT_TIMEOUT): ..."},"connect_timeout"],
    [{http_status:200,error_message:"Invalid JSON from ..."},"invalid_json"],
    [{error_message:"Invalid GDELT window structure"},"gdelt_response_structure"],
    [{warnings_json:'["MOPS_NO_MATCH_WITHOUT_ISSUER_PROOF"]'},"mops_no_match"],
    [{warnings:["MOPS_IDENTITY_OR_RANGE_UNVERIFIED"]},"mops_identity_or_range"],
    [{warnings:["MOPS_IDENTITY_OR_RANGE_UNVERIFIED","MOPS_REPEAT_PERIOD_UNVERIFIED"]},"mops_repeat_period"],
    [{status:"partial",warnings:["window_page_pending"]},null],
    [{status:"success",upstream_item_count:0},null]
  ]) assert.equal(runIssue(run),code);
});

test("DOC structure retries retain exact range through cooldown, padding excludes overlap",async()=>{
  const source=registry.get("gdelt-doc"), prior={...plan,docHistory:true};
  const request=(data,catchup=prior)=>source.run({source,now:()=>at,catchup,http:{getJson:url=>response(url,data)}});
  await assert.rejects(request({unexpected:"DO-NOT-LEAK"}),e=>e.status===200 && /articles_missing/.test(e.message) && !/DO-NOT-LEAK/.test(e.message));
  const fail={status:"failed",http_status:200,error_message:"Invalid GDELT window structure: articles_missing"};
  const state=completionState(null,prior,fail,at);
  const retry=buildCatchupWindow(source,{},at,86400000,state);
  assert.equal(retry.from,plan.from);assert.equal(retry.to,plan.to);assert(retry.docPad);
  const limited=completionState(state,retry,{status:"rate_limited",http_status:429,retry_after_at:at},at);
  assert.equal(limited.provider_retry_at,at);assert.equal(limited.pending_from,plan.from);
  const again=completionState(limited,retry,fail,at);
  assert.equal(again.pending_from,plan.from);assert.equal(again.complete_through,null);assert(!again.gap);
  const row={title:"A dated story",url:"https://example.org/1",seendate:"20261228T195000Z"};
  const out=await request({articles:[row,{...row,seendate:"20261228T201000Z"}]},retry);
  assert.equal(out.counts.intentionally_skipped_count,1);assert.equal(out.documents.length,1);
  assert.match(out.fetches[0].request_url,/startdatetime=20261228194500/);
});

test("Federal pages resume a pinned cursor, reject repeated, foreign and mismatched links",async()=>{
  const source=registry.get("federal-register");
  const row=i=>({title:"Document "+i,document_number:"N"+i,publication_date:"2026-12-28",html_url:"https://www.federalregister.gov/documents/"+i});
  const run=(catchup,data)=>source.run({source,now:()=>at,catchup,http:{getJson:url=>response(url,data)}});
  const link="https://www.federalregister.gov/api/v1/documents?conditions[publication_date][gte]=2026-12-28&conditions[publication_date][lte]=2026-12-28&format=json&order=newest&page=2&per_page=40&search_after_cursor=opaque_2";
  const data={count:41,total_pages:2,next_page_url:link,results:Array.from({length:40},(_,i)=>row(i))};
  const one=await run(plan,data);
  assert(!one.window_page.invalid);assert.equal(one.window_page.cursor,"opaque_2");
  const state=completionState(null,plan,{status:"partial",http_status:200,processed_item_count:40,
    window_page:one.window_page,anchor_keys:one.documents.map(d=>d.external_id)},at);
  const retry=buildCatchupWindow(source,{},at,86400000,JSON.parse(JSON.stringify(state)));
  const last=await run(retry,{count:41,total_pages:2,results:[row(40)]});
  assert.match(last.fetches[0].request_url,/search_after_cursor=opaque_2/);
  assert.equal(last.status,"success");
  for(const bad of [link.replace("page=2","page=1"),link.replace("www.","bad."),link.replace("12-28","12-29")])
    assert((await run(plan,{...data,next_page_url:bad})).window_page.invalid);
  assert((await run(plan,{...data,total_pages:1})).window_page.invalid);
  const revised=completionState(state,retry,{status:"success",http_status:200,window_page:last.window_page,
    completeness_status:"complete",anchor_keys:["N0"]},at);
  assert.equal(revised.reason,"unstable_page");assert.equal(revised.complete_through,null);
});

test("only a bounded interval with no holes is verified even when the last poll succeeded",()=>{
  const sample={catchup_mode:"window",health:{status:"success"},recovery:{gap_status:"none",complete_from:plan.from,complete_through:plan.to}};
  const state=(patch={},r={})=>historyAssessment({...sample,...patch,recovery:{...sample.recovery,...r}},at).state;
  assert.equal(state(),"verified_window");
  assert.equal(state({},{unresolved_windows:1}),"unknown");
  assert.equal(state({},{next_page:2,pending_from:plan.from}),"recoverable");
  assert.equal(state({health:{consecutive_failures:4}},{pending_from:plan.from}),"recoverable");
  assert.equal(state({catchup_mode:"latest_only"}),"unknown");
  assert.equal(state({catchup_mode:"provider_history"}),"unknown");
  assert.equal(state({catchup_mode:"latest_only"},{gap_status:"unknown"}),"unknown");
});

test("checkpoint alarm needs repeated attempts on the exact pending window, not a successful continuation or late start",()=>{
  const source={id:"federal-register",catchup_mode:"window",health:{expected_next_at:plan.from},
    recovery:{gap_status:"recovering",pending_from:plan.from,pending_to:plan.to}};
  const prior=Array.from({length:3},(_,i)=>({id:String(i),trigger_kind:"catchup",status:"success",
    catchup_from:plan.from,catchup_to:plan.to}));
  const assess=()=>historyAssessment(source,at,prior);
  assert.deepEqual(assess(),{state:"stalled",reason:"checkpoint_not_advancing"});
  const alternating=prior.flatMap(r=>[{...r,catchup_to:at},r]);
  assert.equal(historyAssessment(source,at,alternating).state,"stalled");
  prior[1].warnings_json='["window_page_pending"]';
  assert.deepEqual(assess(),{state:"recoverable",reason:"checkpoint_overdue"});
  prior[1].warnings_json="[]";prior[1].catchup_to=at;
  assert.equal(assess().state,"recoverable");
  assert.deepEqual(historyAssessment({catchup_mode:"latest_only",recovery:{gap_status:"none"}},at),
    {state:"unknown",reason:"adapter_latest_only"});
});

test("rolling OpenAI snapshots reduce repeated reads, keeping prior page offsets and overlap",async()=>{
  const source=registry.get("openai-news");
  const items=Array.from({length:400},(_,i)=>"<item><title>Notice "+i+"</title><link>https://openai.com/index/"+i+"/</link>"+
    "<pubDate>Mon, 28 Dec 2026 00:00:00 GMT</pubDate></item>");
  const http={getText:url=>response(url,"<rss>"+items.join("")+"</rss>")};
  const run=readerPage=>source.run({source,http,now:()=>at,catchup:{readerPage}});
  const first=await run(0),mid=await run(first.window_page.next),last=await run(mid.window_page.next);
  assert.equal(first.documents.length,100);assert.equal(mid.documents.length,190);
  assert.equal(mid.window_page.next,3);assert.equal(last.window_page.next,null);
  assert.equal(new Set([first,mid,last].flatMap(r=>r.documents.map(d=>d.id))).size,400);
});

test("existing rolling cursor pins a fresh receipt, linked pages detect repeated membership and honor cadence",async()=>{
  const state={next_page:3,last_refresh_at:at,anchors_json:'["prior"]',page_keys_json:"{}"};
  const open=registry.get("openai-news"),hf=registry.get("huggingface-blog");
  const rolling=buildCatchupWindow(open,{},at,0,state);
  assert.equal(rolling.readerPage,0);
  assert.ok(rolling.readerBootstrap);
  assert.equal(buildCatchupWindow(hf,{},at,0,{...state,last_refresh_at:null}).readerPage,0);
  const linked=buildCatchupWindow(hf,{},at,0,state);
  assert.equal(linked.readerPage,3);
  const http={getText:url=>response(url,'<rss><atom:link rel="self" href="'+url+'"/>'+
    '<item><link>https://huggingface.co/blog/test</link><title>Notice</title><pubDate>Mon, 28 Dec 2026 00:00:00 GMT</pubDate></item></rss>')};
  const run=catchup=>hf.run({source:hf,now:()=>at,http,catchup});
  const page=await run(linked);
  assert.equal(page.window_page.next,null);
  await assert.rejects(run({...linked,readerSeen:[page.window_page.digest]}),/Repeated publisher/);
  const partial={status:"partial",truncated:false,completeness_status:"partial",processed_item_count:8,
    failed_count:1,window_page:{offline:true,next:5,rejected:1}};
  const recovery=completionState(state,linked,partial,at);
  assert.equal(recovery.next_page,5);
  assert.equal(recovery.gap_status,"unknown");
  assert.equal(completionState(state,linked,{...partial,failed_count:2},at).next_page,3);
  const plan={...rolling,readerSnapshot:{digest:"bad"}};
  await assert.rejects(open.run({source:open,now:()=>at,http,catchup:plan,readerPayload:"{}"}),/corrupt publisher/);
});
