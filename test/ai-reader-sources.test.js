import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { join } from "node:path";
import { createVerificationDirectory } from "../scripts/lib/verification-output.mjs";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { openAtlasStore } from "../src/atlasStore.js";
import { loadConfig } from "../src/config.js";
import { aiReaderFeeds } from "../src/sources/news/publisherFeeds.js";
import { createCollector, startCollectorScheduler } from "../src/atlasCollector.js";
import { SourceHttpError } from "../src/atlasHttp.js";

const now = "2026-12-29T03:00:00.000Z";
const env = { ATLAS_AUTO_COLLECT:"false", ATLAS_CONTENT_USAGE_CONTEXT:"personal_noncommercial" };
const config = loadConfig(env);
const registry = buildSourceRegistry(config);
const item = (url,atom=false) => atom ?
  '<entry><title>AI agents</title><published>2026-12-01T00:00:00Z</published><link href="'+url+'"/><summary>private</summary></entry>' :
  '<item><title>AI agents</title><pubDate>Tue, 01 Dec 2026 00:00:00 GMT</pubDate><link>'+url+'</link><description>private</description></item>';
const xml = (body,atom=false) => atom ? "<feed>"+body+"</feed>" : "<rss><channel>"+body+"</channel></rss>";
const link = (rel,url) => '<atom:link rel="'+rel+'" href="'+url+'"/>';
const response = (url,data,etag="v1") => ({url,status:200,data,rawPayload:data,etag});
const unmodified = url => ({url,status:304,data:null,rawPayload:"",etag:"v1"});

test("AI subscriptions require personal usage and tolerate per-source rollback, fail closed on empty, invalid or off-host data",async()=>{
  const flags = {};
  for (const {id} of aiReaderFeeds) flags[registry.get(id).flagName]="true";
  const blocked = buildSourceRegistry(loadConfig(flags));
  const disabled = buildSourceRegistry(loadConfig({...env,...Object.fromEntries(Object.keys(flags).map(k=>[k,"false"]))}));
  assert.equal(aiReaderFeeds.length,8);
  for (const {id} of aiReaderFeeds) {
    assert.equal(blocked.get(id).enabled,false);
    assert.equal(disabled.get(id).enabled,false);
    const source=registry.get(id);
    assert.ok(source.enabled);
    const atom=source.providerType==="atom";
    const run = body => source.run({source,now:()=>now,http:{getText(url,options) {
      assert.equal(options.redirect,"error");
      assert.equal(options.retries,0);
      return response(url,xml((id==="huggingface-blog"?link("self",url):"")+body,atom));
    }}});
    await assert.rejects(run(""),/No parseable/);
    await assert.rejects(run(item("https://fake.example/stolen",atom)),/no valid dated/);
    const article = new URL("/article/a",source.homepage).href;
    const result=await run(item(article,atom).repeat(2));
    assert.equal(result.documents.length,1);
    assert.equal(result.documents[0].canonical_url,article);
    assert.equal(result.documents[0].raw_metadata.rights.local_summary_allowed,false);
    assert.doesNotMatch(JSON.stringify(result),/private/);
  }
});

for (const id of ["nvidia-newsroom","nvidia-developer"]) {
  test(id+" reuses only successful validators, survives DNS failure, 304 and new 200",async t=>{
    const store=openAtlasStore(":memory:");
    t.after(()=>store.close());
    store.registerSources(registry.all,now);
    const atom=id.endsWith("developer");
    const origin = new URL(registry.get(id).homepage).origin;
    const calls=[];
    const http={getText(url,opts) {
      calls.push(opts.headers?.["If-None-Match"]);
      if (calls.length===1 || calls.length===5) return unmodified(url);
      if (calls.length===3) throw new SourceHttpError("ENOTFOUND",{code:"ENOTFOUND"});
      if (calls.length===4) return response(url,xml("",atom),"bad");
      return response(url,xml(item(origin+"/article/"+calls.length,atom),atom));
    }};
    const collector=createCollector({config,registry,store,http});
    const runs=[];
    for (let i=0;i<6;i++) runs.push(await collector.runSource(id));
    assert.deepEqual(runs.map(r=>r.status),["failed","success","failed","failed","success","success"]);
    assert.equal(runs[4].not_modified,true);
    assert.equal(runs[4].inserted_count,0);
    assert.deepEqual(calls,[undefined,undefined,"v1","v1","v1","v1"]);
    assert.equal(store.db.prepare("SELECT COUNT(*) n FROM documents").get().n,2);
    if (atom) {
      store.db.exec("UPDATE documents SET raw_metadata_json='{}'");
      assert.equal((await collector.runSource(id)).status,"success");
      assert.equal(calls.at(-1),undefined);
    }
  });
}

test("publisher history preserves live cadence under scheduler lease, persists across reopens and 429",async()=>{
  const file=join(createVerificationDirectory("reader-source"),"test.sqlite");
  const source=registry.get("huggingface-blog");
  const subset={all:[source],enabled:[source],get:id=>id===source.id ? source:null};
  const base="https://huggingface.co/blog/feed.xml";
  const calls=[];
  let at=now;
  for (let i=0;i<6;i++) {
    const store=openAtlasStore(file);
    store.registerSources([source],at);
    const http={getText(url,opts) {
      calls.push([url,opts.headers?.["If-None-Match"]]);
      if (i===1) throw new SourceHttpError("limited",{status:429,retryAfterAt:new Date(Date.parse(at)+7200000).toISOString()});
      if (i===2 || i===4) return unmodified(url);
      const next = i===5 ? "" : link("next",base+"?p="+(i===0 ? 1:2));
      return response(url,xml(link("self",url)+next+item("https://huggingface.co/blog/"+i)));
    }};
    const options={store,registry:subset,http,clock:()=>new Date(at),
      config:{...config,collector:{...config.collector,schedulerEnabled:true,collectOnStart:i===0,pollMs:10,jitterRatio:0}}};
    const scheduler=startCollectorScheduler({...options,collector:createCollector(options)});
    try {
      for(let k=0;k<300 && !scheduler.status().last_tick_results.length;k++) await wait(10);
      const state=store.db.prepare("SELECT * FROM source_recovery WHERE source_id=?").get(source.id);
      assert.equal(state.next_page,[1,1,1,2,2,null][i]);
      assert.equal(state.complete_through,null);
      at=store.getScheduleState(source.id).next_due_at;
      if(i===1) assert.ok(at>=state.provider_retry_at);
      if(i===3) {
        assert.ok(Date.parse(at)-Date.parse(state.last_attempt_at)<10000);
        // Simulate sleep across the live deadline while page two is pending.
        at=new Date(Date.parse(state.last_refresh_at)+source.cadenceMs).toISOString();
      }
      if(i===5) assert.equal(store.db.prepare("SELECT COUNT(*) n FROM documents").get().n,3);
    } finally { await scheduler.stop(); store.close(); }
  }
  assert.deepEqual(calls.map(c=>c[0]),[base,base+"?p=1",base,base+"?p=1",base,base+"?p=2"]);
  assert.deepEqual(calls.map(c=>c[1]),[undefined,undefined,"v1",undefined,"v1",undefined]);
});

test("snapshot drains a single receipt under successive leases across reopens; no HTTP replay or stale overwrite",async()=>{
  const file=join(createVerificationDirectory("reader-source"),"frozen.sqlite");
  const source=registry.get("openai-news");
  const subset={all:[source],enabled:[source],get:id=>id===source.id ? source:null};
  const article=i=>"https://openai.com/article/"+i;
  const data=xml(Array.from({length:282},(_,i)=>item(article(i))).join(""));
  let calls=0, at=now;
  const http={getText:url=>{calls++;return response(url,data);}};
  for(let i=0;i<3;i++){
    const store=openAtlasStore(file);
    store.registerSources([source],at);
    const options={store,registry:subset,http,clock:()=>new Date(at),
      config:{...config,collector:{...config.collector,schedulerEnabled:true,collectOnStart:i===0,pollMs:10,jitterRatio:0}}};
    if(i===1){
      const changed=await createCollector({...options,http:{getText:url=>response(url,xml(item(article(110)).replace("AI agents","Revision")))}})
        .runSource(source.id);
      assert.equal(changed.status,"success");
    }
    let scheduler;
    try {
      const collector=createCollector(options),run=collector.runSource;
      // Stop the timer at the first returned lease so we can reopen.
      const once={runSource:async(...args)=>{
        const res=await run(...args);
        void scheduler.stop();
        return res;
      }};
      scheduler=startCollectorScheduler({...options,collector:once});
      for(let k=0;k<3000 && !scheduler.status().last_tick_results.length;k++) await wait(10);
      const state=store.db.prepare("SELECT * FROM source_recovery WHERE source_id=?").get(source.id);
      assert.equal(state.next_page,[1,3,null][i]);
      assert.equal(state.last_response_at,now);
      assert.equal(state.complete_through,null);
      assert.equal(calls,1);
      const snapshot=JSON.parse(state.page_keys_json).snapshot;
      assert.equal(snapshot.total,282);
      const receipt=store.db.prepare("SELECT payload_text FROM raw_fetches WHERE source_run_id=?").get(snapshot.run);
      assert.doesNotMatch(receipt.payload_text,/private|description/);
      const result=scheduler.status().last_tick_results[0];
      assert.equal(result.upstream_item_count,[100,180,2][i]);
      if(i) assert.equal(result.http_status,null);
      at=new Date(Date.parse(at)+1000).toISOString();
      if(i===2){
        assert.equal(store.db.prepare("SELECT COUNT(*) n FROM documents").get().n,282);
        assert.equal(store.db.prepare("SELECT title FROM documents WHERE canonical_url=?").get(article(110)).title,"Revision");
        assert.equal(store.getScheduleState(source.id).next_due_at,new Date(Date.parse(now)+source.cadenceMs).toISOString());
      }
    } finally { await scheduler?.stop(); store.close(); }
  }
});
