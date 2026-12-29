import test from "node:test";
import assert from "node:assert/strict";
import { openAtlasStore } from "../src/atlasStore.js";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { loadConfig } from "../src/config.js";
import { createIntelDocument } from "../src/documents/normalize.js";
import { rebuildBatch } from "../src/documents/projection.js";
import { timelineCapabilities } from "../src/documents/timeline.js";

const now="2026-12-29T03:00:00.000Z";
function setup(t) {
  const store=openAtlasStore(":memory:"),db=store.db;
  t.after(()=>store.close());
  const registry=buildSourceRegistry(loadConfig());
  const sources=["yonhap-local","yonhap-society","bbc-world-rss","yonhap-international","yonhap-politics"]
    .map(id=>({...registry.get(id),enabled:true}));
  store.registerSources(sources,now);
  const runs=sources.map(src=>store.beginSourceRun(src,now));
  function add(n,site=0,title="OpenAI launches new GPT-5 AI model",publishedAt=now) {
    const doc=createIntelDocument(sources[site],{externalId:String(n),title:title+" "+n,documentType:"news",
      url:"https://example.org/story/"+n,publishedAt,language:"en"},now);
    store.upsertDocument(doc,runs[site],null,now);
    return doc.id;
  }
  const api=timelineCapabilities({store},()=>now);
  return {add,db,api,page:(args={})=>api.timeline({reader:true,category:"ai",...args})};
}

test("single publisher, identical timestamps, late arrivals and changing page size",t=>{
  const {add,page,db}=setup(t);
  for(let i=0;i<73;i++) add(i);
  add(74,0,undefined,"2026-12-29T03:00:01.000Z");
  rebuildBatch(db);
  const expected=page({limit:100}).items.map(r=>r.documentId);
  assert.equal(expected.length,73);
  let next=page({limit:3});
  const ids=next.items.map(r=>r.documentId);
  add(90);
  add(91,2,undefined,"2026-12-29T02:59:00.000Z");
  rebuildBatch(db);
  assert.throws(()=>page({cursor:next.nextCursor,sort:"latest"}),{status:400});
  while (next.nextCursor) {
    next=page({limit:11,cursor:next.nextCursor});
    ids.push(...next.items.map(r=>r.documentId));
    assert.equal(next.remaining,73-ids.length);
  }
  assert.deepEqual(ids,expected);
  assert.equal(page().total,75);
});

test("publisher rotation across Yonhap channels, saved, watches and latest",async t=>{
  const {add,page,api,db}=setup(t);
  const savedIds=[0,1,3,4,2,2].map((s,i)=>add(i,s,undefined,new Date(Date.parse(now)-60000*(i+1)).toISOString()));
  const general=add(10,1,"AI education in local schools");
  const prior=add(11,2,undefined,"2026-12-28T15:59:59.000Z");
  rebuildBatch(db);
  const items=page().items;
  assert.equal(items.length,8);
  assert.equal(items[0].aiLevel,"core");
  assert.equal(items[1].sourceId,"bbc-world-rss");
  assert.equal(items.at(-1).documentId,prior);
  assert.ok(items.every(r=>r.recommendationReason));
  assert.equal(page({sort:"latest"}).items[0].documentId,general);
  assert.equal(page({savedIds}).total,6);
  const watch=await api.saveWatch({method:"POST",body:{name:"AI",filters:{category:"ai"}}});
  assert.equal(page({watchId:watch.item.id,excludeIds:[general]}).total,7);
  assert.equal(page({watchId:"all",countsOnly:true}).watchCounts[0].total,8);
  assert.equal(page({to:"2026-12-28T16:00:00Z"}).items[0].documentId,prior);
  assert.throws(()=>page({sort:"best"}),{status:400});
  assert.throws(()=>page({category:"finance",sort:"recommended"}),{status:400});
  assert.ok(api.timeline({reader:true}).items.every(i=>!i.recommendationReason));
});

test("daily seek crosses midnight, ignores later backfills, validates anchor and matches latest",t=>{
  const {add,db,page}=setup(t);
  for(let i=0;i<124;i++) {
    const publishedAt=new Date(Date.parse("2026-12-28T16:00:00.000Z")-Math.floor(i/9)*21600000).toISOString();
    add(i,i%5,i%3?"OpenAI releases an AI model":"AI education in schools",publishedAt);
  }
  rebuildBatch(db);
  const list=(limit,sort)=>{
    let cursor;
    const ids=[];
    do {
      const current=page({limit,sort,cursor});
      ids.push(...current.items.map(i=>i.documentId));
      cursor=current.nextCursor;
    } while(cursor);
    return ids;
  };
  const reference=list(100,"recommended");
  assert.equal(reference.length,124);
  assert.deepEqual(list(13,"recommended"),reference);
  assert.deepEqual(new Set(list(30,"latest")),new Set(reference));
  let first=page({limit:9});
  const cursor=JSON.parse(Buffer.from(first.nextCursor,"base64url"));
  cursor.dayHash="changed";
  assert.throws(()=>page({cursor:Buffer.from(JSON.stringify(cursor)).toString("base64url")}),{status:409});
  add(500,2,undefined,"2026-12-27T16:00:00.000Z");
  rebuildBatch(db);
  const ids=first.items.map(i=>i.documentId);
  while(first.nextCursor) {
    first=page({cursor:first.nextCursor,limit:17});
    ids.push(...first.items.map(i=>i.documentId));
  }
  assert.deepEqual(ids,reference);
});
