import test from "node:test";
import assert from "node:assert/strict";
import {join} from "node:path";
import {createVerificationDirectory} from "../scripts/lib/verification-output.mjs";
import {createAtlasRuntime} from "../src/atlasServer.js";
import {openAtlasStore} from "../src/atlasStore.js";
import {loadConfig} from "../src/config.js";
import {buildSourceRegistry} from "../src/atlasSourceRegistry.js";
import {contentHash} from "../src/core/utils.js";
import {createIntelDocument} from "../src/documents/normalize.js";
import {timelineCapabilities} from "../src/documents/timeline.js";
import {rebuildBatch} from "../src/documents/projection.js";
import {projectMedia} from "../src/documents/media.js";
import {createMediaRecovery,recoverArchivedMedia} from "../src/sources/news/mediaRecovery.js";

const now="2026-12-27T10:00:00.000Z",later=ms=>new Date(Date.parse(now)+ms).toISOString();
const config=loadConfig({ATLAS_AUTO_COLLECT:"false",ATLAS_MEDIA_USAGE_CONTEXT:"personal_noncommercial",
  ATLAS_CONTENT_USAGE_CONTEXT:"personal_noncommercial"});
const registry=buildSourceRegistry(config);
function save(store,source,canonicalUrl,media=[],raw=null,id=canonicalUrl) {
  const run=store.beginSourceRun(source,now);
  const fetchId=raw && store.saveRawFetches(run,source.id,[{id:"raw:"+id,request_url:source.homepage,http_status:200,
    content_type:"application/json",etag:null,last_modified:null,content_hash:contentHash(raw),
    payload_text:raw,payload_truncated:0}],now)[0];
  const d=createIntelDocument(source,{externalId:id,canonicalUrl,title:"News "+id,media,publishedAt:now},now);
  return store.upsertDocument(d,run,fetchId,now).document.id;
}
test("Bound archive replay preserves lineage across restart and processes later rows",t=>{
  const path=join(createVerificationDirectory("atlas-search"),"media.sqlite");
  let store=openAtlasStore(path);
  t.after(()=>store.close());
  const s=registry.get("tw-president-office-news"),bbc=registry.get("bbc-business");
  store.registerSources([s,bbc],now);
  const URL="https://www.president.gov.tw/NEWS/40558",FileUrl="https://www.president.gov.tw/img/Image/news.jpg";
  const id=save(store,s,URL,[{url:FileUrl,origin:"official",displayPolicy:"candidate"}],JSON.stringify([{URL,Images:[{FileUrl}]}]));
  const read=()=>store.db.prepare("SELECT source_run_id,raw_fetch_id,content_hash,last_seen_at FROM documents WHERE id=?").get(id);
  const before=read();
  // Replay the originally approved revision first. The current source policy
  // must also suppress existing remote rows before any rescan occurs.
  const old={...s,mediaPolicy:{...s.mediaPolicy,version:"president-open-data-v1",default_display_policy:"remote_embed"}};
  store.registerSources([old,bbc],now);
  const job=createMediaRecovery(store,{all:registry.all.map(x=>x.id===s.id?old:x)},{});
  assert.equal(store.getDocument(id).representative_media.display_policy,"candidate");
  assert.ok(job.scan(now));
  assert.equal(store.getDocument(id).representative_media.display_policy,"remote_embed");
  store.upsertDocumentMedia(id,s.id,[]);
  assert.equal(store.getDocument(id).representative_media.url,FileUrl);
  rebuildBatch(store.db);
  const image=()=>timelineCapabilities({store,config},()=>now).timelineDetail({documentId:id}).item.representative_media;
  assert.equal(image().url,FileUrl);
  store.registerSources([s,bbc],later(1));
  assert.ok(!image());
  assert.equal(projectMedia(store.getDocument(id).representative_media),null);
  assert.equal(store.db.prepare("SELECT display_policy FROM document_media WHERE document_id=?").get(id).display_policy,"remote_embed");
  const current=createMediaRecovery(store,registry,{});
  assert.equal(current.scan(later(1)),true);
  assert.equal(store.db.prepare("SELECT reason FROM media_recovery WHERE document_id=?").get(id).reason,"candidate_only");
  assert.equal(store.getDocument(id).representative_media.url,FileUrl);
  assert.ok(!image());
  store.close();store=openAtlasStore(path);
  assert.ok(!image());
  const resumed=createMediaRecovery(store,registry,{});
  assert.equal(resumed.scan(later(1)),false);
  const next=save(store,bbc,"https://www.bbc.co.uk/news/articles/b",[],JSON.stringify({representation:"publisher_feed_metadata",items:[]}));
  assert.equal(resumed.scan(later(2)),true);
  assert.equal(resumed.scan(later(3)),false);
  assert.equal(store.db.prepare("SELECT reason FROM media_recovery WHERE document_id=?").get(next).reason,"metadata_only");
  assert.deepEqual(read(),before);
  assert.deepEqual(store.db.prepare("PRAGMA foreign_key_check").all(),[]);
  const doc={id,raw_fetch_id:"x",source_id:s.id,canonical_url:URL};
  const raw={id:"x",source_id:s.id,payload_text:JSON.stringify([{URL:URL+"1",Images:[{FileUrl}]}])};
  assert.equal(recoverArchivedMedia(s,doc,()=>raw,now).reason,"no_unique_link");
  assert.equal(recoverArchivedMedia(s,doc,()=>({...raw,payload_digest:"bad"}),now).reason,"digest_mismatch");
});

test("Only personal reports for the actual URL can suppress an image. A stale report cannot suppress its replacement",async t=>{
  const runtime=createAtlasRuntime({config:{...config,dbPath:join(createVerificationDirectory("atlas-search"),"report.sqlite"),
    host:"127.0.0.1",port:0},clock:()=>new Date(now),endpointStatePath:null});
  t.after(()=>runtime.close());
  const store=runtime.store,s=registry.get("bbc-world-rss");
  const url="https://ichef.bbci.co.uk/ace/standard/240/story.jpg";
  const id=save(store,s,"https://www.bbc.co.uk/news/articles/story",[{url,role:"thumbnail",origin:"feed"}]);
  const image=()=>projectMedia(store.getDocument(id).representative_media);
  const m=image();
  assert.equal(m.url_hash,contentHash(url));
  const data={documentId:id,mediaId:m.id,urlHash:m.url_hash};
  const base="http://127.0.0.1:"+(await runtime.listen()).port;
  const report=(payload,headers={"X-Atlas-Personal":"1"})=>fetch(base+"/api/v1/media/failure",{method:"POST",headers,body:JSON.stringify(payload)});
  assert.equal((await report(data,{})).status,403);
  assert.equal((await report(data,{origin:"https://example.org","X-Atlas-Personal":"1"})).status,403);
  assert.equal((await report({...data,url})).status,400);
  assert.deepEqual(await (await report(data)).json(),{accepted:true});
  assert.deepEqual(await (await report(data)).json(),{accepted:false});
  assert.equal(image(),null);
  const job=createMediaRecovery(store,registry,{});
  await job.refresh(later(1));assert.equal(image(),null);
  await job.refresh(later(86400000));assert.equal(image().id,m.id);
  store.transaction(()=>store.upsertDocumentMedia(id,s.id,[{...m,normalized_url:url,url:url+"?sig=z",is_representative:true}],later(86400001)));
  assert.deepEqual(await (await report(data)).json(),{accepted:false});
  assert.equal(image().url,url+"?sig=z");
});

test("Article 429 respects the original deadline and scheduler backoff. Permanent failure terminates without losing the document", async t=>{
  const store=openAtlasStore(":memory:");t.after(()=>store.close());
  const s=registry.get("tw-mofa-press-releases");
  store.registerSources([s],now);
  const id=save(store,s,"https://www.mofa.gov.tw/News_Content.aspx?n=96&s=123668");
  let calls=0;
  const job=createMediaRecovery(store,registry,{getText:async()=>++calls===1 ?
    {status:429,retryAfterAt:later(86400000)}:{status:403}});
  job.scan(now);
  await job.refresh(now);
  await job.refresh(later(86399999));assert.equal(calls,1);
  await job.refresh(later(86400000));assert.equal(calls,2);
  await job.refresh(later(86400001));assert.equal(calls,2);
  const row=store.db.prepare("SELECT * FROM media_recovery WHERE document_id=?").get(id);
  assert.equal(row.reason,"article_http_403");assert.equal(row.due_at,null);
  assert.ok(store.getDocument(id));
});

test("A timeout only defers the failed article, preserves the configured deadline and yields to the next document", async t=>{
  const store=openAtlasStore(":memory:");t.after(()=>store.close());
  const s=registry.get("tw-mofa-press-releases");
  store.registerSources([s],now);
  for(const n of [123668,123669]) save(store,s,"https://www.mofa.gov.tw/News_Content.aspx?n=96&s="+n);
  const calls=[];
  const job=createMediaRecovery(store,registry,{getText:async(url,opts)=>{
    calls.push([url,opts.timeoutMs]);
    if(calls.length===1)throw {code:"ETIMEDOUT"};
    return {status:200,contentType:"text/html",data:"<head></head>"};
  }});
  job.scan(now);
  await job.refresh(now);
  const retry=store.db.prepare("select * from media_recovery where reason='article_timeout'").get();
  assert.ok(retry.due_at>=later(s.timeoutMs));
  assert.equal(store.db.prepare("select count(*) n from media_throttle").get().n,0);
  await job.refresh(later(1));
  assert.equal(calls.length,2);assert.notEqual(calls[0][0],calls[1][0]);assert.equal(calls[0][1],s.timeoutMs);
  await job.refresh(retry.due_at);
  assert.equal(calls[2][0],calls[0][0]);assert.equal(await job.refresh(later(86400000)),undefined);
});

test("429, 503, upstream deadline and legacy locks survive restarts without blocking other sources",async t=>{
  const store=openAtlasStore(":memory:");t.after(()=>store.close());
  const s=registry.get("tw-mofa-press-releases"),ey=registry.get("tw-executive-yuan-news");
  store.registerSources([s,ey],now);
  for(const n of [123668,123669,123670,123671])save(store,s,"https://www.mofa.gov.tw/News_Content.aspx?n=96&s="+n);
  const oldDeadline=later(3600000);
  store.db.prepare("insert into media_throttle values(?,?)").run(s.id,oldDeadline);
  const queue=[{status:503},{status:429},{status:500,retryAfterAt:later(86400000)}];
  const http={async getText(url){
    return url.startsWith("https://www.ey.gov.tw/")?{status:404}:queue.shift();
  }};
  const job=createMediaRecovery(store,registry,http);
  job.scan(now);await job.refresh(now);assert.equal(queue.length,3);
  await job.refresh(oldDeadline);assert.equal(queue.length,2);
  const gate=()=>store.db.prepare("select next_at from media_throttle where source_id=?").get(s.id).next_at;
  assert.ok(gate()>=later(3600000+s.cadenceMs));
  const next=createMediaRecovery(store,registry,http);
  save(store,ey,"https://www.ey.gov.tw/Page/9277F759E41CCD91//db348069-f5fb-471c-a132-648e0f474bdf");
  next.scan(oldDeadline);await next.refresh(oldDeadline);
  assert.equal(queue.length,2);
  assert.equal(store.db.prepare("select count(*) n from media_recovery where reason='article_http_404'").get().n,1);
  await next.refresh(gate());assert.equal(queue.length,1);
  await next.refresh(gate());assert.equal(queue.length,0);
  assert.equal(gate(),later(86400000));
  assert.deepEqual(store.db.prepare("select reason from media_recovery where attempts>0 order by reason").all().map(r=>r.reason),
    ["article_http_404","article_http_429","article_http_500_retry_after","article_http_503"]);
});

test("Three local failures terminate one article with the transport reason, no tight retry loop",async t=>{
  const store=openAtlasStore(":memory:");t.after(()=>store.close());
  const s=registry.get("tw-mofa-press-releases");store.registerSources([s],now);
  save(store,s,"https://www.mofa.gov.tw/News_Content.aspx?n=96&s=123668");
  let calls=0;
  const job=createMediaRecovery(store,registry,{getText(){calls++;throw {code:"ECONNRESET"};}});
  job.scan(now);
  for(let i=0;i<4;i++)await job.refresh(later(i*3600000));
  assert.equal(calls,3);
  const r=store.db.prepare("select * from media_recovery").get();
  assert.equal(r.due_at,null);assert.equal(r.reason,"article_transport_exhausted");
});
