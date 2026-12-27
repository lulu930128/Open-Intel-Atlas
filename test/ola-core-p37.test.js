import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdtempSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { verificationRoot } from "../scripts/lib/verification-output.mjs";
import { repairGdacs } from "../scripts/repair-gdacs-p37.mjs";
import { openAtlasStore } from "../src/atlasStore.js";
import { createAtlasRuntime } from "../src/atlasServer.js";
import { loadConfig } from "../src/config.js";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { processSourceResult } from "../src/atlasPipeline.js";
import { installProjection, rebuildBatch } from "../src/documents/projection.js";
import { timelineCapabilities } from "../src/documents/timeline.js";
import { readerGeo } from "../src/documents/readerGeo.js";
import { readerCategories, categoryCodes } from "../src/documents/readerCategories.js";
import { classifyTopics } from "../src/atlasTopics.js";
import { affectedCountryAssertions, deriveRegionalRelevance, iso3ToIso2 } from "../src/atlasPromotion.js";

const at = "2026-12-26T06:00:00.000Z";
const jp = {iso2:"JP",iso3:"JPN",countryname:"Japan"};
const sourceId = "gdacs-events";
const config = loadConfig({ATLAS_AUTO_COLLECT:"false"});
const registry = buildSourceRegistry(config);
const source = registry.get(sourceId);
const fixture = () => join(mkdtempSync(join(verificationRoot(),"p37-")),"atlas.sqlite");
const filters = {reader:true,sources:[sourceId],from:"2026-10-24T22:00:00.000Z",to:"2026-10-24T22:00:01.000Z"};
async function ingest(store, affectedcountries=[jp], legacy=false, episodeid=1) {
  store.registerSources([source],at);
  const properties = {eventtype:"TC",eventid:1001343,episodeid,name:"Tropical Cyclone IN-FA-26",iso3:"MHL",
    country:"Japan, Marshall Islands",alertlevel:"Green",source:"JTWC",affectedcountries,
    fromdate:filters.from,datemodified:"2026-11-05T00:06:09.000Z",url:{report:"https://www.gdacs.org/report.aspx?eventid=1001343"}};
  const data = {type:"FeatureCollection",features:[{type:"Feature",properties,geometry:{type:"Point",coordinates:[141.5,29.4]}}]};
  const result = await source.run({source,now:()=>at,http:{getJson:async url=>({url,data,status:200,rawPayload:JSON.stringify(data)})}});
  const document = result.documents[0];
  if (legacy) {
    const meta = document.raw_metadata;
    delete meta.primary_iso3;
    delete meta.revision_hash;
    meta.location.country_code = null;
    meta.tags = ["gdacs","TC","Green","MHL","[object Object]","JPN"];
    document.raw_metadata_json = JSON.stringify(meta);
  }
  processSourceResult(store,store.beginSourceRun(source,at),result,at);
  while (rebuildBatch(store.db).remaining) {}
  const {event_id} = store.db.prepare("SELECT event_id FROM event_evidence WHERE document_id=?").get(document.id);
  if (legacy) {
    store.db.prepare("DELETE FROM event_regional_relevance WHERE event_id=?").run(event_id);
    store.db.exec("UPDATE reader_rows SET direct=',,'; DELETE FROM reader_rules WHERE revision=37");
  }
  return {id:document.id,event:event_id};
}

test("P37 source proof, mixed countries, conflicts, indirect support and direct priority",()=>{
  assert.equal(iso3ToIso2("mhl"),"MH");
  assert.equal(iso3ToIso2("ZAF"),"ZA");
  const bad = [null, "Japan", {countryname:"Japan"}, {iso2:"ZZ"}, {iso3:"JPN",iso2:"US"},
    {iso2:"JP",impact:"possible"}, {iso2:"JP",country_code:"JP",impact:"direct"}];
  assert.deepEqual(affectedCountryAssertions(sourceId,bad),[]);
  assert.deepEqual(affectedCountryAssertions("other",[jp]),[]);
  const items = [...bad,jp,jp,{iso3:"BRA"},{country_code:"TW",impact:"indirect",evidence_ref:"§2"},
    {country_code:"US",impact:"indirect",evidence_ref:"§3"}];
  const doc = {source_id:sourceId,id:"d",raw_metadata:{affected_countries:items}};
  const relevance = deriveRegionalRelevance({},[doc,doc]);
  assert.equal(relevance.find(r=>r.region_code==="JP").evidence.length,1);
  const result = readerGeo({sourceId,affectedCountriesJson:items,locationJson:{country_code:"US"}});
  assert.deepEqual(result,{directRegions:["US","N_AMERICA","JP","ASIA","BR","S_AMERICA"],relatedRegions:["TW"]});
  assert.deepEqual(readerGeo({relevance,supportingSources:[]}),{directRegions:[],relatedRegions:[]});
  assert.deepEqual(readerGeo({relevance,supportingSources:[doc]}).relatedRegions,["TW","US","N_AMERICA"]);
});

test("P37 broad navigation vs narrow title evidence and negative controls",()=>{
  assert.equal(categoryCodes.size,9);
  for (const [title,sourceId,category,id] of [
    ["【公告】代子公司一年內累積取得同一有價證券達實收資本額20%","yahoo-tw-stock-news","finance","company.finance"],
    ["【公告】受邀參加中國信託證券舉辦之前瞻論壇","yahoo-tw-stock-news","finance","company.briefing"],
    ["【公告】代子公司公告取得使用權資產","yahoo-tw-stock-news","finance"],
    ["公告衍生性商品交易資訊","twse-material-info","finance"],
    ["河川高水位｜已達三級警戒","tw-ncdr-active-cap-alerts","hazards","hazard.flood"],
    ["空氣品質｜AQI大於150","tw-ncdr-active-cap-alerts","hazards","hazard.pollution"],
    ["新增適應症臨床試驗","twse-material-info","science"],
    ["New nuclear weapons","bbc-world-rss","international","world.defense"],
    ["女子判刑9年定讞","cna-social","society"],
    ["病主法修正三讀","cna-politics","politics"],
    ["【公告】澄清媒體報導","yahoo-tw-stock-news"],
    ["學校受邀參加永續發展研討會","yahoo-tw-stock-news","society","society.student"],
    ["System test","tw-ncdr-active-cap-alerts"],
    ["Watch: after the attack","bbc-world-rss"]
  ]) {
    const input = {title,sourceId,summary:"詳見原文"};
    const result = classifyTopics(input);
    assert.deepEqual(result.topics.map(t=>t.id),id?[id]:[],title);
    assert.deepEqual(readerCategories(input,result.topics),category?[category]:[],title);
    if (!id) assert.equal(result.unknownReason,"no_rule_match");
    else assert.equal(result.topics[0].field,"title");
  }
});

test("P37 new episodes keep the primary location separate and invalidate removed impacts",async t=>{
  const store=openAtlasStore(":memory:");
  t.after(()=>store.close());
  const api=timelineCapabilities({store},()=>at);
  const page=(regions,includeRelated=false)=>api.timeline({...filters,regions,includeRelated});
  const indirect={country_code:"TW",impact:"indirect",evidence_ref:"report §2"};
  const {event}=await ingest(store,[jp,{iso3:"BRA"},indirect]);
  const geo=store.getEvent(event).geography;
  assert.deepEqual(geo.affected_countries,["BR","JP"]);
  assert.deepEqual(geo.direct_countries,["BR","JP","MH"]);
  assert.deepEqual(geo.source_countries,[]);
  for(const region of ["MH","OCEANIA","BR","S_AMERICA","JP","ASIA"]) assert.equal(page([region]).total,1);
  assert.equal(page(["TW"]).total,0);
  assert.deepEqual(page(["TW"],true).items[0].relatedRegions,["TW"]);
  await ingest(store,[indirect,{iso2:"TW",iso3:"TWN"}],false,2);
  assert.equal(page(["JP","BR"],true).total,0);
  assert.deepEqual(page(["TW"]).items[0].relatedRegions,[]);
  assert.deepEqual(store.getEvent(event).geography.affected_countries,["TW"]);
});

test("P37 CLI repairs legacy tags and evidence once, restores exact inputs and protects revisions",async t=>{
  const file = fixture();
  let store = openAtlasStore(file);
  const {id,event} = await ingest(store,[jp],true);
  const snapshot = () => store.db.prepare("SELECT * FROM documents WHERE id=?").get(id);
  const before = snapshot();
  const raw = () => store.db.prepare("SELECT id,payload_text FROM raw_fetches WHERE id=?").get(before.raw_fetch_id);
  const original = raw();
  store.close();
  const cli = (...args) => JSON.parse(execFileSync(process.execPath,["scripts/repair-gdacs-p37.mjs",args[0],file,...args.slice(1)],
    {encoding:"utf8"}).split("\n")[0]);
  assert.equal(cli("check").documents,1);
  const receipt = cli("apply");
  assert.equal(receipt.documents,1);
  assert.equal(receipt.events,1);
  assert.equal(cli("apply").run,null);
  store = openAtlasStore(file);
  assert.doesNotMatch(snapshot().tags_json+snapshot().raw_metadata_json,/\[object Object\]/);
  assert.deepEqual(raw(),original);
  assert.deepEqual(store.getEvent(event).geography.affected_countries,["JP"]);
  assert.equal(store.getEvent(event).geography.affected_country_evidence[0].evidence_ref,"properties.affectedcountries[0]");
  assert.equal(store.db.prepare("SELECT direct FROM reader_rows").get().direct,",JP,ASIA,");
  store.close();
  assert.equal(cli("restore",receipt.run).documents,1);
  assert.equal(cli("restore",receipt.run).documents,0);
  store = openAtlasStore(file);
  t.after(()=>store.close());
  assert.deepEqual(snapshot(),before);
  assert.deepEqual(raw(),original);
  assert.deepEqual(store.getEvent(event).geography.affected_countries,[]);
  assert.ok(store.db.prepare("SELECT 1 FROM topic_changes WHERE document_id=? AND prior IS NULL").get(id));
  const again = repairGdacs(store,{apply:true});
  await ingest(store,[],false,2);
  assert.throws(()=>repairGdacs(store,{restore:again.run}),/Stale repair receipt/);
  assert.deepEqual(store.getEvent(event).geography.affected_countries,[]);
  assert.equal(store.db.prepare("SELECT direct FROM reader_rows").get().direct,",MH,OCEANIA,");
  assert.equal(repairGdacs(store,{apply:true}).run,null);
});

test("P37 reader correction, isolated REST and MCP, large event and legacy direct match",async t=>{
  const dbPath=fixture();
  const runtime=createAtlasRuntime({config:{...config,dbPath,port:0},registry,clock:()=>new Date(at),endpointStatePath:null});
  t.after(()=>runtime.close());
  const {store}=runtime, {db}=store;
  const {id,event}=await ingest(store,[jp],true);
  assert.equal(id,"doc:gdacs-events:de63d536ae46ae0f81f5e94c");
  assert.equal(installProjection(db).remaining,1);
  assert.equal(installProjection(db).remaining,1);
  assert.equal(rebuildBatch(db).remaining,0);
  assert.equal(db.prepare("SELECT direct FROM reader_rows").get().direct,",JP,ASIA,");
  // Repeat the production fan-in with distinct IDs, no added raw observations.
  const cols=db.prepare("PRAGMA table_info(documents)").all().map(r=>r.name);
  const copy=db.prepare("INSERT INTO documents SELECT "+cols.map(k=>["id","dedupe_key","canonical_url","external_id"].includes(k)?"?":k).join(",")+" FROM documents WHERE id=?");
  const link=db.prepare("INSERT INTO event_evidence VALUES(?,?,'observation',1,1)");
  store.transaction(()=>{
    for(let n=1;n<783;n++){
      const key=id+"-"+n;
      copy.run(key,key,"https://example.org/"+n,key,id);
      link.run(event,key);
    }
  });
  const start=performance.now();
  assert.equal(repairGdacs(store,{apply:true}).events,1);
  while(rebuildBatch(db).remaining){}
  const elapsed=performance.now()-start;
  const stored=db.prepare("SELECT evidence_json FROM event_regional_relevance WHERE region_code='JP'").get().evidence_json;
  assert.ok(stored.length>16000);
  assert.equal(JSON.parse(stored).length,783);
  assert.equal(store.getEvent(event).geography.affected_country_evidence.length,783);
  const {port}=await runtime.listen();
  const base="http://127.0.0.1:"+port;
  async function call(name,args) {
    const response=await fetch(base+"/mcp",{method:"POST",headers:{
      Accept:"application/json, text/event-stream","Content-Type":"application/json","MCP-Protocol-Version":"2026-07-28","Mcp-Method":"tools/call","Mcp-Name":name
    },body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args,_meta:{
      "io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{},
      "io.modelcontextprotocol/clientInfo":{name:"p37",version:"1"}
    }}})});
    const text=await response.text();
    assert.equal(response.status,200);
    const result=JSON.parse(text).result;
    assert.ok(!result.isError,text.slice(0,300));
    return {data:result.structuredContent,bytes:Buffer.byteLength(text)};
  }
  for(const [region,related,total] of [["JP",false,1],["JP",true,1],["ASIA",true,1],["TW",true,0]]) {
    const args={...filters,regions:[region],includeRelated:related};
    const rest=await (await fetch(base+"/api/v1/timeline?"+new URLSearchParams(args))).json();
    const mcp=await call("atlas_timeline",args);
    assert.equal(rest.total,total);
    assert.deepEqual(mcp.data.items,rest.items);
    if(total) assert.equal(rest.items[0].eventId,event);
    if(region==="JP") t.diagnostic(JSON.stringify({elapsed,stored:stored.length,timelineBytes:mcp.bytes}));
  }
  const args={presentation:"japan_focus",region_match:"direct",domain:"hazards",limit:1};
  const page=await (await fetch(base+"/api/v1/events?"+new URLSearchParams(args))).json();
  assert.equal(page.data[0].id,event);
  const latest=await call("atlas.latest",args);
  assert.equal(latest.data.data[0].id,event);
  t.diagnostic("latestBytes="+latest.bytes);
});
