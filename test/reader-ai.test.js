import test from "node:test";
import assert from "node:assert/strict";
import { classifyTopics } from "../src/atlasTopics.js";
import { readerAIFacets, readerCategories } from "../src/documents/readerCategories.js";
import { readerGeo, companyEvidenceForTitle } from "../src/documents/readerGeo.js";
import { openAtlasStore } from "../src/atlasStore.js";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { loadConfig } from "../src/config.js";
import { createIntelDocument } from "../src/documents/normalize.js";
import { rebuildBatch, installProjection, repairAiReaderBatch } from "../src/documents/projection.js";
import { timelineCapabilities } from "../src/documents/timeline.js";

test("AI facets preserve technical, policy, social, industry and uncertain evidence",()=>{
  for (const [title,level,codes] of [
    ["OpenAI releases a new model for coding agents","core",["ai_models","ai_agents"]],
    ["人工智慧模型推論加速研究","core",["ai_models","ai_research","ai_infra"]],
    ["生成AIモデルを発表","core",["ai_models"]],
    ["AI 데이터센터 고용 불안","general",["ai_business","ai_infra","ai_society"]],
    ["AI 윤리 학교 교육","general",["ai_governance","ai_society"]],
    ["校園 AI 應用與治理","general",["ai_governance","ai_society"]],
    ["AI","unknown",[]],
    ["美股 AI 概念股","general",["ai_business"]]
  ]) {
    const {topics}=classifyTopics({title});
    const ai=readerAIFacets({title},topics);
    assert.equal(ai.aiLevel,level,title);
    for (const category of codes) assert.ok(ai.aiCategories.includes(category),title);
    for (const e of ai.aiEvidence) assert.ok(e.field==="title" && title.includes(e.term),title);
    assert.ok(readerCategories({title},topics).includes("ai"));
  }
  for (const title of ["조류 인플루엔자(AI) 발생","고병원성 AI 살처분","鳥インフルエンザ(AI)","禽流感 (AI) 疫情",
    "Bird flu (AI) found in poultry", "New Claude Monet exhibition", "Gemini zodiac", "RAIL strike"]) {
    const {topics}=classifyTopics({title});
    assert.ok(!readerCategories({title},topics).includes("ai"),title);
  }
});

test("publisher, listing venue, comparisons and product mentions cannot locate an event",()=>{
  for (const title of ["Forget NVIDIA: AI stocks to buy","AI research using Google Maps","AI in the Amazon rainforest",
    "AI investment via Microsoft","US-based company to build in Seoul"]) {
    const doc={title,sourceId:"yahoo-us-stock-news",publisherCountry:"US",entity_hints:[{identifier:{scope:"US"}}]};
    const g=readerGeo(doc);
    assert.ok(!g.directRegions.includes("US"),title);
    assert.equal(g.relatedRegions.includes("US"),title.startsWith("US-based"),title);
  }
  for (const title of ["Microsoft builds AI infrastructure in Seoul","微軟在韓國投資 AI 資料中心",
    "美國企業在韓國興建資料中心","마이크로소프트, 서울 데이터센터 투자"]) {
    assert.deepEqual(readerGeo({title}),{directRegions:["KR","ASIA"],relatedRegions:["US","N_AMERICA"]},title);
    assert.equal(companyEvidenceForTitle(title)[0].code,"US");
  }
});

test("reader upgrade resumes with live counts, preserves revisions and supports rollback and re-apply",async t=>{
  const now="2026-12-29T02:40:00.000Z",store=openAtlasStore(":memory:"),db=store.db;
  t.after(()=>store.close());
  const source={...buildSourceRegistry(loadConfig()).get("bbc-world-rss"), enabled:true};
  store.registerSources([source],now);
  const run=store.beginSourceRun(source,now);
  for (const [i,title] of ["Microsoft builds AI infrastructure in Seoul","Microsoft announces new AI model",
      "AI ethics in education","Science fair in Tokyo"].entries()) {
    const doc=createIntelDocument(source,{title,externalId:String(i),documentType:"news",
      url:"https://example.org/news/"+i,language:"en",publishedAt:new Date(Date.parse(now)-60000*i).toISOString(),
      rawMetadata:{publisher_country:"GB"}},now);
    store.upsertDocument(doc,run,null,now);
  }
  rebuildBatch(db);
  const revisions=()=>db.prepare("SELECT document_id,revision FROM topic_projection ORDER BY document_id").all();
  const prior=revisions();
  const api=timelineCapabilities({store},()=>now);
  const page=filters=>api.timeline({reader:true,...filters});
  const ai={category:"ai"},us={...ai,regions:["US"]},related={...us,includeRelated:true};
  assert.equal(page(us).total,0);
  assert.equal(page(related).total,2);
  const row=page({category:"ai_infra",regions:["KR"]}).items[0];
  assert.equal(row.publisherCountry,"GB");
  assert.equal(row.aiLevel,"core");
  assert.equal(row.companyEvidence[0].term,"Microsoft");
  assert.deepEqual(row.relatedRegions,["US","N_AMERICA"]);
  const watch=(await api.saveWatch({method:"POST",body:{filters:related,name:"US companies",muted:false}})).item.id;
  const count=()=>page({watchId:"all",countsOnly:true}).watchCounts.find(w=>(w.id??w.watchId)===watch).total;
  assert.equal(count(),page({watchId:watch}).items.length);
  // Remove only new facets, as the previous writer does.
  const previous=process.env.OLA_TEST_PREVIOUS_READER
    ? (await import(process.env.OLA_TEST_PREVIOUS_READER)).readerWriter
    : db=>{
      const old=db.prepare("UPDATE reader_rows SET categories=',ai,technology,',related=',,' WHERE version=? AND document_id=? AND categories LIKE '%,ai,%'");
      return (v,id)=>old.run(v,id);
    };
  const rollback=()=>repairAiReaderBatch(db,1,previous);
  assert.equal(rollback().done,0);
  assert.throws(()=>repairAiReaderBatch(db,1,()=>()=>{throw new Error("interrupted");}),/interrupted/);
  assert.equal(db.prepare("SELECT scanned FROM reader_repair WHERE revision=122902").get().scanned,1);
  while (!rollback().done) assert.equal(page(ai).total,3);
  assert.equal(page(related).total,0);
  assert.equal(page({category:"ai_infra"}).total,0);
  assert.deepEqual(revisions(),prior);
  installProjection(db);
  assert.equal(rebuildBatch(db,1).readerRepairPending,true);
  installProjection(db);
  assert.equal(db.prepare("SELECT scanned FROM reader_repair WHERE revision=122902").get().scanned,1);
  do {
    assert.equal(page(ai).total,3);
    assert.equal(page(related).total,count());
    assert.equal(db.prepare("SELECT count(*) n FROM topic_changes").get().n,0);
  } while (rebuildBatch(db,1).readerRepairPending);
  assert.equal(page(related).total,2);
  assert.deepEqual(revisions(),prior);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(),[]);
  assert.equal(db.prepare("PRAGMA quick_check").get().quick_check,"ok");
});


test("AI desks may supply scope, but technical priority requires article evidence",()=>{
  const title="An unexpected outcome";
  for (const sourceId of ["openai-news","google-deepmind","huggingface-blog","techcrunch-ai","verge-ai","wired-ai"]) {
    const ai=readerAIFacets({title,sourceId});
    assert.equal(ai.aiLevel,"unknown");
    assert.deepEqual(ai.aiEvidence,[{field:"source",term:sourceId,category:"ai"}]);
    assert.equal(readerAIFacets({title:"Funding for new startups",sourceId}).aiLevel,"general");
  }
  for (const sourceId of ["google-research","ars-technology"]) assert.equal(readerAIFacets({title,sourceId}).aiLevel,null);
  for (const title of ["Claude Desktop vulnerability confirmed","醫療 AI 系統漏洞導致資料外洩","자율 AI 개발 착수"]) {
    const ai=readerAIFacets({title});
    assert.equal(ai.aiLevel,"core");
    assert.ok(ai.aiEvidence.every(e=>typeof e.field==="string" && title.includes(e.term)));
  }
  assert.ok(readerGeo({title:"대구 기업 투자"}).directRegions.includes("KR"));
  assert.ok(readerGeo({title:"강서구, 안전 대책"}).directRegions.includes("KR"));
  assert.deepEqual(readerGeo({title:"대구 요리"}).directRegions,[]);
});

test("technology mentions in surveys and speculation differ from evaluated capabilities",()=>{
  for (const [title,level] of [
    ["Employee survey on generative AI models in the workplace","general"],
    ["AI data center bubble and stock valuation fears","general"],
    ["校園調查學生使用生成式 AI 比例","general"],
    ["AI 반도체 주가 하락","general"],
    ["New benchmark measures LLM inference throughput","core"],
    ["Gemini chatbot alignment and hallucination rates","core"],
    ["AI 影像處理器跨平台測試，運算效能提高","core"],
    ["AI モデル推論性能を検証","core"],
    ["AI 에이전트 추론 속도 개선","core"]
  ]) assert.equal(readerAIFacets({title}).aiLevel,level,title);
});

test("core hardware and reliability need a technical event, not merely a noun",()=>{
  for (const [title,expected] of [
    ["AI chip export controls tighten","general"],
    ["AI 資料中心投資展望與受益產業","general"],
    ["AI 模型可能助長金融詐騙","general"],
    ["New HBM4 memory enters mass production","core"],
    ["HBM3E ships in mass production","core"],
    ["AI chip investment fund launches","general"],
    ["科技公司推開源 AI 新模型","core"],
    ["AI 資料中心動工","core"],
    ["實測 AI 助理 30% 回答錯誤","core"],
    ["Gemini API unavailable for developers","core"]
  ]) assert.equal(readerAIFacets({title}).aiLevel,expected,title);
});
