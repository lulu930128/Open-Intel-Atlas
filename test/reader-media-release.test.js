import test from "node:test";
import assert from "node:assert/strict";
import { openAtlasStore } from "../src/atlasStore.js";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { loadConfig } from "../src/config.js";
import { createIntelDocument } from "../src/documents/normalize.js";
import { rebuildBatch,installProjection,repairAiReaderBatch } from "../src/documents/projection.js";
import { normalizeDocumentMedia,projectMedia } from "../src/documents/media.js";
import { recoverArticleMedia } from "../src/documents/mediaMetadata.js";
import { contentHash } from "../src/core/utils.js";
import { createMediaRecovery } from "../src/sources/news/mediaRecovery.js";

const now="2026-12-29T05:40:00.000Z";
const registry=buildSourceRegistry(loadConfig({ATLAS_CONTENT_USAGE_CONTEXT:"personal_noncommercial",ATLAS_MEDIA_USAGE_CONTEXT:"personal_noncommercial"}));
function fixture(t,key="yonhap-local"){
  const store=openAtlasStore(":memory:"),db=store.db,source=registry.get(key);
  t.after(()=>store.close());
  store.registerSources([source],now);
  const run=store.beginSourceRun(source,now);
  return {store,source,run,db};
}

test("Fresh reviewed feed can withdraw its own image, weak candidates and expired links cannot displace it",t=>{
  const {store,source,run}=fixture(t);
  const url="https://img.yna.co.kr/photo/yna/YH/2026/12/29/PYH2026122912345678901_P2.jpg";
  const item={title:"서울시 지하철 운행",url:"https://www.yna.co.kr/view/AKR20261229123456789",publishedAt:now};
  const save=media=>{
    const text=JSON.stringify({item,media});
    const raw=store.saveRawFetches(run,source.id,[{id:"raw:"+contentHash(text),request_url:source.homepage,http_status:200,
      content_type:"application/json",etag:null,last_modified:null,content_hash:contentHash(text),payload_text:text,payload_truncated:0}],now)[0];
    return store.upsertDocument(createIntelDocument(source,{...item,media},now),run,raw,now).document.id;
  };
  const id=save([{url,origin:"feed",width:800,height:500}]);
  const read=()=>projectMedia(store.getDocument(id).representative_media);
  assert.equal(read().url,url);
  store.upsertDocumentMedia(id,source.id,normalizeDocumentMedia(source,[{url:url.replace("P2","P3"),role:"thumbnail"}],id,now),now,{archive:true});
  assert.equal(read().url,url);
  assert.deepEqual(normalizeDocumentMedia(source,[{url:url+"?Expires=12345&Signature=old"}],id,now),[]);
  save([]);
  assert.equal(read(),null);
});

test("policy revision revisits metadata terminal once, requiring ministry identity and a licensed article photo",async t=>{
  const {store,db,source:actual,run}=fixture(t,"tw-mol-press");
  assert.equal(actual.mediaPolicy.default_display_policy,"candidate");
  // Simulate a future policy revision after the host lifts same-origin.
  const source={...actual,mediaPolicy:{...actual.mediaPolicy,default_display_policy:"remote_embed"}};
  store.registerSources([source],now);
  const testRegistry={all:[source]};
  const url="https://www.mol.gov.tw/1607/1632/1633/102816";
  const doc=createIntelDocument(source,{title:"勞動部新聞稿",url,publishedAt:now},now);
  const id=store.upsertDocument(doc,run,null,now).document.id;
  db.prepare("INSERT INTO media_recovery VALUES(?,'article_no_image',1,NULL,'2026-12-20')").run(id);
  let n=0;
  const http={getText:async()=>({status:200,contentType:"text/html",data:
    '<meta property="og:url" content="'+url+(n++ ? '/' : '9/')+'"><meta property="og:image" content="/media/abcdefgh/附圖_活動.jpg"><meta property="og:image:width" content="50%">'})};
  assert.equal((await recoverArticleMedia({source,document:doc,http,now})).media.length,0);
  const job=createMediaRecovery(store,testRegistry,http);
  job.scan(now);
  assert.ok(await job.refresh(now));
  assert.ok(projectMedia(store.getDocument(id).representative_media));
  const resumed=createMediaRecovery(store,testRegistry,http);
  assert.equal(resumed.scan(now),false);
  assert.equal(await resumed.refresh(now),undefined);
  assert.equal(n,2);
});

test("reader repair can return to the released AI writer without losing AI evidence", {skip:!process.env.OLA_TEST_AI_BASELINE},async t=>{
  const {db,store,source,run}=fixture(t);
  const previous=(await import(process.env.OLA_TEST_AI_BASELINE)).readerWriter;
  const doc=createIntelDocument(source,{title:"Microsoft 在韓國醫院發布 AI 模型",url:"https://www.yna.co.kr/view/AKR20261229123456789",publishedAt:now},now);
  store.upsertDocument(doc,run,null,now);
  rebuildBatch(db);
  const view=()=>db.prepare("SELECT categories,reader_evidence FROM reader_rows JOIN reader_reports USING(version,document_id)").get();
  const initial=view();
  assert.ok(initial.categories.includes(",health,"));
  while(!repairAiReaderBatch(db,1,previous).done) {}
  assert.ok(!view().categories.includes(",health,"));
  assert.deepEqual(JSON.parse(view().reader_evidence).aiEvidence,JSON.parse(initial.reader_evidence).aiEvidence);
  installProjection(db);
  while(rebuildBatch(db,1).readerRepairPending) {}
  assert.deepEqual(view(),initial);
});

test("same edition requires exact article identity, active rights, original and withdrawal",t=>{
  const {store,source,run,db}=fixture(t);
  const alt=registry.get("yonhap-politics");
  store.registerSources([alt],now);
  const other=store.beginSourceRun(alt,now);
  const image={url:"https://img.yna.co.kr/photo/yna/YH/2026/12/29/PYH2026122912345678901_P2.jpg",role:"main",mime_type:"image/jpeg"};
  const later="2026-12-29T06:00:00.000Z";
  const job=createMediaRecovery(store,registry,{});
  function bind(n,overrides) {
    const link="https://www.yna.co.kr/view/AKR2026122912345678"+n;
    const doc=createIntelDocument(source,{title:"서울시 지하철 운행 "+n,url:link,externalId:link,publisherKey:"yna.co.kr",publishedAt:now},now);
    const id=store.upsertDocument(doc,run,null,now).document.id;
    db.prepare("INSERT OR REPLACE INTO media_recovery VALUES(?,'metadata_only',0,NULL,?)").run(id,now);
    function observe(fields,at=later) {
      const text=JSON.stringify({representation:"publisher_feed_metadata",media_revision:alt.mediaPolicy.version,
        items:[{title:doc.title,link,publishedAt:now,media:[image],...fields}]});
      const raw=store.saveRawFetches(other,alt.id,[{id:"raw:"+contentHash(text),request_url:alt.homepage,http_status:200,
        content_type:"application/json",etag:null,last_modified:null,content_hash:contentHash(text),payload_text:text,payload_truncated:0}],at)[0];
      store.saveDocumentObservation(id,{sourceId:alt.id,discoveredUrl:link,sourceRunId:other,rawFetchId:raw},at);
      return raw;
    }
    return {id,observe,raw:observe(overrides),view:()=>projectMedia(store.getDocument(id).representative_media)};
  }
  const good=bind(1,{}),wrong=[bind(2,{title:"other"}),bind(3,{link:"https://www.yna.co.kr/view/AKR20261229123456789"}),bind(4,{publishedAt:later})];
  const revoked=bind(5,{});
  while(job.scan(later)) {}
  assert.equal(good.view().url,image.url);
  assert.equal(db.prepare("SELECT raw_fetch_id FROM media_original WHERE document_id=?").get(good.id).raw_fetch_id,good.raw);
  assert.equal(createMediaRecovery(store,registry,{}).scan(later),false);
  for (const d of wrong) assert.equal(d.view(),null);
  good.observe({media:[]},"2026-12-29T06:10:00.000Z");
  while(job.scan("2026-12-29T06:11:00.000Z")) {}
  assert.equal(good.view(),null);
  assert.ok(revoked.view());
  store.registerSources([{...alt,enabled:false}],later);
  assert.equal(revoked.view(),null);
});

test("incremental company repair resumes, refreshes changed evidence only and keeps AI",t=>{
  const {store,source,run,db}=fixture(t);
  for (const [i,title] of ["Microsoft 在韓國醫院發布 AI 模型","서울시 지하철 운행"].entries())
    store.upsertDocument(createIntelDocument(source,{title,url:"https://www.yna.co.kr/view/AKR2026122912345678"+i,publishedAt:now},now),run,null,now);
  rebuildBatch(db);
  const get=()=>db.prepare("SELECT related,categories,reader_evidence FROM reader_rows JOIN reader_reports USING(version,document_id) ORDER BY document_id").all();
  const before=get();
  assert.ok(before.some(r=>r.related.includes(",US,") && r.categories.includes(",ai,")));
  db.exec("DELETE FROM reader_rules WHERE revision=122903;UPDATE reader_reports SET reader_evidence=json_remove(reader_evidence,'$.companyEvidence')");
  installProjection(db);
  assert.equal(rebuildBatch(db,1).readerRepairPending,true);
  installProjection(db);
  while(rebuildBatch(db,1).readerRepairPending) {}
  assert.equal(db.prepare("SELECT revisited FROM reader_repair WHERE revision=122903").get().revisited,1);
  assert.deepEqual(get().map(r=>r.related),before.map(r=>r.related));
  assert.deepEqual(get().find(r=>r.related.includes(",US,")),before.find(r=>r.related.includes(",US,")));
});
