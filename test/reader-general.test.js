import test from "node:test";
import assert from "node:assert/strict";
import { readerGeneralFacets, readerCategories, readerFilterCodes } from "../src/documents/readerCategories.js";
import { readerGeo, titleRegionEvidence, readerPublisherCountry, companyEvidenceForTitle, titleRegions } from "../src/documents/readerGeo.js";
import { openAtlasStore } from "../src/atlasStore.js";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { loadConfig } from "../src/config.js";
import { createIntelDocument } from "../src/documents/normalize.js";
import { rebuildBatch } from "../src/documents/projection.js";
import { timelineCapabilities } from "../src/documents/timeline.js";

test("P6 multilingual reader filters retain independent literal evidence and broad desks", () => {
  for (const [title, expected] of [
    ["新北市府加開流感疫苗接種站", ["local","health"]],
    ["立法院三讀通過兒童用藥法案", ["politics","policy","health"]],
    ["衛福部擬修法增列健保給付", ["health","policy","politics"]],
    ["北市議會討論國小教師退休法案", ["local","education","policy"]],
    ["교통사고로 구속된 운전자, 법원서 실형", ["transport","justice"]],
    ["경북도, 교육 지원금 확대", ["local","education","policy"]],
    ["고병원성 AI 방역 대책", ["health"]],
    ["美術館で高校生の展覧会", ["culture"]],
    ["大学の研究者が新しいワクチンを発表", ["education","health"]],
    ["京都市役所が新幹線の駅について市議会で答弁", ["local","transport"]],
    ["City council approves new bus route near a hospital", ["local","transport","health"]],
    ["Chipmakers challenge export controls in court ruling", ["industry","policy","justice"]],
    ["Lawsuit challenges school curriculum on cinema", ["justice","education","culture"]],
    ["供應鏈擴產，伺服器出貨推升股價", ["industry","technology","finance"]],
    ["Investment in stocks still rising", ["finance"]],
    ["Police arrest suspects after missile attack", ["society","international"]],
    ["기온 급강하…한파에 피해자 구조", ["society","hazards"]]
  ]) {
    const doc={title}, {generalCategories,categoryEvidence}=readerGeneralFacets(doc);
    const all=[...readerCategories(doc),...generalCategories];
    for (const code of expected) {
      assert.ok(readerFilterCodes.has(code) && all.includes(code), title+" "+code);
      const hit=categoryEvidence.find(e=>e.category===code);
      assert.ok(hit && hit.field==="title" && title.normalize("NFKC").includes(hit.term), title+" "+code);
    }
    assert.equal(new Set(all).size,all.length);
    assert.equal(new Set(categoryEvidence.map(hit=>hit.category)).size,categoryEvidence.length);
  }
});

test("P6 avoid navigation from sections, homonyms, product policies or personal names", () => {
  for (const title of [
    "官網隱私政策更新", "舞台鐵架拆除", "投手破紀錄", "서울 오늘의 인물", "전남편과 재회",
    "Trial version for web traffic analysis", "Christmas stock photos", "The court of public opinion",
    "Office hours at the basketball court", "Free concerted effort", "Top shelf is out of stock"
  ]) {
    const input={title,sourceId:"yonhap-society",language:"ko",publisher_country:"KR",domains:["politics"]};
    assert.deepEqual(readerGeneralFacets(input).categoryEvidence,[],title);
  }
  for (const [title,excluded] of [
    ["立法院通過新法案","justice"],["對台積電影響有限","culture"],
    ["無人機攻擊釀傷亡","technology"],["양산시, 주민 지원 확대","industry"],
    ["台大學校辦公室沿革","justice"]
  ]) assert.ok(!readerGeneralFacets({title}).categoryEvidence.some(e=>e.category===excluded),title);
});

test("P7 institutions, cities and provinces are distinct from publishers and businesses", () => {
  for (const [title,country] of [
    ["衛福部新增給付項目","TW"],["立法院三讀","TW"],["行政院研議對策","TW"],
    ["Bank of Japan publishes policy minutes","JP"],["宮城県で大雨","JP"],
    ["경북 경찰 단속 강화","KR"],["전남도 인구 증가","KR"],["춘천시 교통 대책","KR"],
    ["White House press secretary issues statement","US"],["California expands wildfire response","US"],
    ["美國媒體報導沖繩豪雨","JP"],["韓國媒體報導夏威夷州強震","US"],
    ["New York Times reports on Taipei schools","TW"],["서울=연합뉴스 일본 지진","JP"]
  ]) {
    const doc={title,sourceId:"yonhap-society",publisherCountry:"KR"};
    assert.equal(readerPublisherCountry(doc.sourceId),"KR");
    assert.deepEqual(readerGeo(doc).directRegions.filter(r=>r.length===2),[country],title);
    for (const {term,index} of titleRegionEvidence(title)) {
      assert.equal(title.normalize("NFKC").slice(index,index+term.length),term);
    }
  }
  for (const title of [
    "U.S. media report a rumour", "New York Times reports", "台灣媒體報導", "서울신문 보도",
    "게임 경기 결과","전남편 재혼","한 대만 구매","대만족 후기","德州撲克教學",
    "California roll cookbook","Texas Instruments earnings","韓國瑜最新談話","Washington wins",
    "獲獎者中共有五人獲邀","名冊中共12人出席","東京威力科創營收"
  ]) assert.deepEqual(readerGeo({title,sourceId:"yahoo-us-stock-news"}).directRegions,[],title);
});

test("P7 require a local corporate role and keep participant country separate from worksites", () => {
  for (const [title,direct,related] of [
    ["U.S. chipmaker building a factory in Seoul","KR","US"],
    ["Nintendo plans expansion in California","US","JP"],
    ["Texas Instruments opens factory in Tokyo","JP","US"],
    ["台灣企業在韓國設廠","KR","TW"],
    ["Samsung Electronics announces manufacturing investment in Tokyo","JP","KR"],
    ["日本企業在台南投資量產","TW","JP"],
    ["SK하이닉스 미국 공장 건설 발표","US","KR"],
    ["Toyota invests in Hsinchu","TW","JP"],
    ["SpaceX signs deal in Seoul","KR","US"]
  ]) {
    const result=readerGeo({title});
    assert.deepEqual(result.directRegions.filter(r=>r.length===2),[direct],title);
    assert.deepEqual(result.relatedRegions.filter(r=>r.length===2),[related],title);
  }
  for (const title of [
    "Microsoft Word tutorial. TSMC invests in Taipei", "Apple pie sales in Seoul",
    "Amazon rainforest risks", "AI investment via Microsoft", "Google Maps updates. Local investment grows",
    "據輝達提供，合作夥伴已開始投資", "三星電子新廣告。其他廠商在台灣投資"
  ]) assert.ok(!readerGeo({title}).relatedRegions.some(code=>code==="US" || code==="KR"), title);
});

test("P7 issuer actions survive sentence boundaries without borrowing roles from unrelated actors", () => {
  for (const [title,terms,countries] of [
    ["科技股股價轉強？分析師看好微軟、聯發科", ["微軟","聯發科"], ["US","TW"]],
    ["台積電展望轉強！下季營收將超過預期", ["台積電"], ["TW"]],
    ["Toyota assembled its first prototype", ["Toyota"], ["JP"]],
    ["Nintendo sold a new console", ["Nintendo"], ["JP"]],
    ["Fund cuts stake in Samsung Electronics", ["Samsung Electronics"], ["KR"]],
    ["TSMC vs. Cisco: which has the stronger cash flow and stock price?", ["Cisco","TSMC"], ["US","TW"]],
    ["Microsoft vs. Alibaba Group — which stock has better margins?", ["Microsoft","Alibaba Group"], ["US","CN"]],
    ["SK Hynix expects a growing contribution from new lines to its operating profit", ["SK Hynix"], ["KR"]],
    ["SK HYNIX sales beat estimates", ["SK HYNIX"], ["KR"]],
    ["SK-hynix and Dell sign a deal", ["Dell","SK-hynix"], ["US","KR"]]
  ]) {
    const evidence=companyEvidenceForTitle(title);
    assert.deepEqual(evidence.map(e=>e.term),terms,title);
    for (const e of evidence) {
      assert.equal(e.field,"title");
      assert.equal(title.slice(e.index,e.index+e.term.length),e.term,title);
    }
    assert.deepEqual(readerGeo({title}).relatedRegions.filter(r=>r.length===2),countries,title);
    assert.deepEqual(readerGeo({title}).directRegions,[],title);
  }
  for (const title of [
    "Stock of the year? Not Apple. Not Dell.", "Not Nvidia, not AMD, the next chip stock",
    "Not Microsoft. Investors buy more shares.", "The next Tesla is growing fast",
    "Transactions are changing. Great news for Alphabet", "Google slogan sparks debate about sales",
    "TSMC catches the eye. A startup announces revenue", "三星電子最新廣告！別家企業營收成長",
    "AI 時代看好Google", "《TAIPEI TIMES》Analysts expect corporate earnings growth",
    "Microsoft-style growth", "Alibaba and the Forty Thieves ticket sales"
  ]) assert.deepEqual(readerGeo({title}),{directRegions:[],relatedRegions:[]},title);
});

test("P7 Taiwan's labour authority must be the named actor in its own release", () => {
  const sourceId="tw-mol-press";
  for (const title of [
    "勞動部公告補助規定", "職安新制！勞動部發布指引", "勞動部與經濟部共同簽署計畫",
    "保障就業，勞動部修正工作規則"
  ]) {
    const evidence=titleRegionEvidence(title,sourceId);
    assert.deepEqual(evidence,[{term:"勞動部",index:title.indexOf("勞動部"),code:"TW",kind:"institution"}],title);
    assert.deepEqual(titleRegions(title,sourceId),["TW","ASIA"]);
    assert.deepEqual(readerGeo({title,sourceId}).directRegions,["TW","ASIA"]);
    assert.deepEqual(readerGeo({title,sourceId:"bbc-world-rss"}).directRegions,[]);
  }
  for (const title of [
    "職場安全觀察報告","歡迎參考勞動部公告","美國勞動部發布就業統計",
    "日本 勞動部舉辦研討會","勞動部轉述韓國政府修正法令","外媒報導勞動部推出新措施"
  ]) assert.ok(!readerGeo({title,sourceId}).directRegions.includes("TW"),title);
});

test("P6/P7 index evidence, day archive, paging and direct/related counts use the same articles", async t=>{
  const store=openAtlasStore(":memory:"), now="2026-12-29T03:00:00.000Z";
  t.after(()=>store.close());
  const source={...buildSourceRegistry(loadConfig()).get("bbc-world-rss"), enabled:true};
  store.registerSources([source],now);
  const run=store.beginSourceRun(source,now);
  function upsert(key,title) {
    const doc=createIntelDocument(source,{title,externalId:key,documentType:"news",
      url:"https://example.org/news/"+key,language:"en",publishedAt:"2026-12-27T01:00:00.000Z",
      rawMetadata:{publisher_country:"GB"}},now);
    store.upsertDocument(doc,run,null,now);
    return doc.id;
  }
  const a=upsert("a","Microsoft invests in new hospitals in Seoul");
  const b=upsert("b","California hospitals extend public health guidelines");
  upsert("c","Hospital patient education outreach in London");
  rebuildBatch(store.db);
  const api=timelineCapabilities({store},()=>now);
  const query={reader:true,category:"health",regions:["US"],from:"2026-12-26T16:00:00.000Z",to:"2026-12-27T16:00:00.000Z",limit:1};
  const read=(args={})=>api.timeline({...query,...args});
  assert.equal(read().total,1);
  assert.equal(read().items[0].documentId,b);
  const p1=read({includeRelated:true});
  assert.equal(p1.total,2);
  const p2=read({includeRelated:true,cursor:p1.nextCursor});
  const rows=[...p1.items,...p2.items];
  assert.deepEqual(rows.map(r=>r.documentId).sort(),[a,b].sort());
  assert.equal(p2.remaining,0);
  for (const item of rows) {
    assert.ok(item.categories.includes("health"));
    assert.ok(item.categoryEvidence.some(e=>e.category==="health" && item.title.includes(e.term)));
    assert.equal(item.publisherCountry,"GB");
  }
  for (const includeRelated of [false,true]) {
    const filters={category:"health",regions:["US"],includeRelated};
    const watch=(await api.saveWatch({method:"POST",body:{filters,name:"Health "+includeRelated,muted:false}})).item;
    const counts=api.timeline({reader:true,watchId:"all",countsOnly:true}).watchCounts;
    assert.equal(counts.find(w=>w.id===watch.id).total,read({includeRelated}).total);
  }
  assert.equal(read({regions:["KR"]}).items[0].documentId,a);
  assert.equal(read({regions:["GB"]}).total,1);
  upsert("a","New school enrollment opens in Tokyo");
  rebuildBatch(store.db);
  assert.equal(read({includeRelated:true}).total,1);
  assert.equal(read({category:"education",regions:["JP"]}).items[0].documentId,a);
});
