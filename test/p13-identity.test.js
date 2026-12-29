import assert from "node:assert/strict";
import test from "node:test";
import { openAtlasStore } from "../src/atlasStore.js";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { loadConfig } from "../src/config.js";
import { createIntelDocument } from "../src/documents/normalize.js";
import { resumeEvidence, refreshPublisherLinks } from "../src/atlasPipeline.js";
import { normalizeEntityMaster, normalizeEntityRelation } from "../src/entities/normalize.js";
import { initializeResolution } from "../src/entities/resolve.js";
import { trackingSlice, requeueDelegatedReview } from "../src/entities/tracking.js";
import { buildPublisherMatcher } from "../src/entities/companyNewsRelevance.js";
import { delegatedSubject } from "../src/entities/trackingRules.js";

const at="2026-12-29T03:00:00.000Z";
const first="2026-12-27T16:00:00.000Z";
const later="2026-12-28T16:00:00.000Z";
const parent="company:tw:10000001", child="company:tw:10000002", security="security:twse:7000";
const ticker=(exchange="TWSE")=>({namespace:"ticker",authority:exchange,scope:exchange,value:"7000"});
const hint={identifier:ticker(),role:"issuer",name:"同名"};
function fixture(t) {
  const store=openAtlasStore(":memory:"),db=store.db;
  t.after(()=>store.close());
  const source=buildSourceRegistry(loadConfig({ATLAS_AUTO_COLLECT:"false",ATLAS_DB_PATH:":memory:"})).get("twse-material-info");
  store.registerSources([source],at);
  const run=store.beginSourceRun(source,at);
  store.ingestEntityMaster({sourceId:source.id,sourceRunId:run,entities:[
    {id:parent,entity_type:"company",canonical_name:"母公司",aliases:[{alias:"同名",valid_to:"2026-12-29"}]},
    {id:child,entity_type:"company",canonical_name:"子公司",aliases:[{alias:"同名",valid_from:"2026-12-29"}],
      identifiers:[ticker("TPEX")]},
    {id:security,entity_type:"security",canonical_name:"測試股",identifiers:[{...ticker(),valid_from:"2026-12-28"}]}
  ].map(e=>normalizeEntityMaster({...e,country_code:"TW"},source.id)),relations:[
    {from_entity_id:parent,to_entity_id:child,relation_type:"parent_of"},
    {from_entity_id:parent,to_entity_id:security,relation_type:"listed_as",valid_to:"2026-12-29"},
    {from_entity_id:child,to_entity_id:security,relation_type:"listed_as",valid_from:"2026-12-29"}
  ].map(normalizeEntityRelation),completeness:{}},at);
  db.exec("UPDATE ct_control SET enabled=1");
  const one=(sql,...args)=>db.prepare(sql).get(...args);
  function put(id,publishedAt=first,h=hint,title="母公司預計擴廠") {
    const doc=createIntelDocument(source,{externalId:id,canonicalUrl:"https://example.test/"+id,
      title,publishedAt,rawMetadata:{entity_hints:[h]}},at);
    store.upsertDocument(doc,run,null,at);
    return doc.id;
  }
  const mention=id=>one("SELECT * FROM document_entity_mentions WHERE document_id=?",id);
  const missing=id=>one("SELECT reason FROM unresolved_entity_mentions WHERE document_id=?",id)?.reason;
  function drain() {
    const inputs=[...resumeEvidence(store,at)];
    for(let n=0;trackingSlice(store,"test",at,1000);n++) assert.ok(n<10);
    return inputs.length;
  }
  return {store,db,one,put,drain,mention,missing};
}

test("P13 exchange, date-only TW boundaries, owner succession, explicit conflicting company",t=>{
  const {put,drain,mention,missing,one}=fixture(t);
  const a=put("a"), b=put("b",later), c=put("c","2026-12-27T15:59:59.999Z");
  const d=put("d",first,{...hint,identifier:ticker("TPEx")});
  const e=put("e",first,{...hint,identifier:{...ticker(),scope:"TPEX"}});
  const f=put("f",first,{...hint,company_id:child});
  const g=put("g",first,{...hint,identifier:{namespace:"ticker",value:"7000"}});
  drain();
  assert.equal(mention(a).entity_id,parent);
  assert.equal(mention(b).entity_id,child);
  assert.equal(mention(c),undefined);
  assert.equal(mention(d).entity_id,child);
  assert.equal(missing(e),"missing_or_conflicting_exchange");
  assert.equal(missing(f),"company_identifier_conflict");
  assert.equal(missing(g),"missing_or_conflicting_exchange");
  assert.equal(one("SELECT count(*) n FROM ct_work WHERE disposition='pending_identity'").n,4);
});

test("P13 homonym, alias interval correction, revoked mapping and selective retry",t=>{
  const {db,put,drain,mention,missing}=fixture(t);
  const a=put("a",first,{name:"同名"}), b=put("b",later,{name:"同名"});
  const c=put("c",first,hint);
  drain();
  assert.equal(mention(a).entity_id,parent);
  assert.equal(mention(b).entity_id,child);
  db.prepare("UPDATE entity_aliases SET valid_to=NULL WHERE entity_id=? AND alias='同名'").run(parent);
  assert.equal(drain(),2);
  assert.equal(missing(b),"ambiguous_exact_name");
  assert.equal(mention(b),undefined);
  db.prepare("UPDATE entity_aliases SET status='inactive' WHERE entity_id=? AND alias='同名'").run(parent);
  assert.equal(drain(),2);
  assert.equal(mention(a),undefined);
  assert.equal(mention(b).entity_id,child);
  assert.equal(mention(c).entity_id,parent);
});

test("P13 overlapping owners and ticker expiry retract a claim without losing the source",t=>{
  const {db,one,put,drain,mention,missing}=fixture(t);
  const a=put("a");
  drain();
  db.prepare("UPDATE entity_relations SET valid_from=NULL WHERE from_entity_id=? AND relation_type='listed_as'").run(child);
  assert.equal(drain(),1);
  assert.equal(missing(a),"no_unique_listing_owner");
  assert.equal(one("SELECT state FROM ct_revision ORDER BY id DESC LIMIT 1").state,"retracted");
  assert.equal(one("SELECT count(*) n FROM ct_due").n,0);
  db.prepare("UPDATE entity_relations SET status='inactive' WHERE from_entity_id=? AND relation_type='listed_as'").run(child);
  assert.equal(drain(),1);
  assert.equal(mention(a).entity_id,parent);
  assert.equal(one("SELECT state FROM ct_revision ORDER BY id DESC LIMIT 1").state,"open");
  db.prepare("UPDATE entity_identifiers SET valid_to=? WHERE entity_id=?").run(first,security);
  assert.equal(drain(),1);
  assert.equal(mention(a),undefined);
  assert.equal(one("SELECT count(*) n FROM ct_revision WHERE state='retracted'").n,2);
  assert.equal(JSON.parse(one("SELECT raw_metadata_json FROM documents WHERE id=?",a).raw_metadata_json).entity_hints[0].name,"同名");
  assert.equal(drain(),0);
});

test("P13 delegated filings keep issuer mentions, leave direct action alone and requeue only once",t=>{
  const {db,one,put,drain,mention}=fixture(t);
  const a=put("a",first,hint,"母公司 (7000)：代本公司之重要子公司合作企業公告預計擴廠");
  put("b",first,hint,"母公司 (7000)：本公司預計擴廠並增資子公司");
  drain();
  assert.equal(mention(a).entity_id,parent);
  assert.equal(one("SELECT count(*) n FROM ct_item").n,1);
  assert.equal(one("SELECT count(*) n FROM ct_work WHERE reason='DELEGATED_SUBJECT'").n,1);
  db.exec("UPDATE ct_work SET disposition='accepted',rule='company-v2'");
  assert.equal(requeueDelegatedReview(db),1);
  drain();
  assert.equal(requeueDelegatedReview(db),0);
  assert.equal(delegatedSubject("更正代孫公司辦理增資"),true);
  assert.equal(delegatedSubject("取代子公司擔任代表人"),false);
  assert.equal(delegatedSubject("本公司代子公司背書保證"),false);
});

test("P13 1.0.1 upgrade selects only dated keys; trigger replacement survives restart",t=>{
  const {db,put,drain}=fixture(t);
  put("a"); put("b",first,{name:"同名"}); put("unrelated",first,{name:"母公司"});
  drain();
  db.exec("UPDATE ct_resolution_rule SET version='1.0.1'; DROP TRIGGER resolve_entity_aliases_UPDATE");
  initializeResolution(db);
  assert.equal(drain(),2);
  initializeResolution(db);
  assert.equal(drain(),0);
  db.prepare("UPDATE entity_aliases SET valid_to=NULL WHERE entity_id=? AND alias='同名'").run(parent);
  assert.equal(drain(),1);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(),[]);
});

test("P13 derived ticker needs its alias evidence, explicit ticker survives alias revocation",t=>{
  const {db,put,drain,mention,missing}=fixture(t);
  const derived={...hint,matched_text:"同名",provenance:{validator:"publisher-title-v2",
    matches:[{field:"title",text:"同名",kind:"issuer_context"}]}};
  const a=put("a",first,derived);
  const b=put("b",first,{...derived,provenance:{...derived.provenance,matches:[
    {field:"title",text:"同名",kind:"explicit_ticker"}]}});
  drain();
  assert.equal(mention(a).entity_id,parent);
  db.exec("DELETE FROM ct_resolution_key WHERE lookup LIKE '%name%';UPDATE ct_resolution_rule SET version='1.0.1'");
  initializeResolution(db);
  drain();
  db.prepare("UPDATE entity_aliases SET status='inactive' WHERE entity_id=? AND alias='同名'").run(parent);
  assert.equal(drain(),1);
  assert.equal(missing(a),"uncorroborated_alias");
  assert.equal(mention(a),undefined);
  assert.equal(mention(b).entity_id,parent);
});

test("P13 an explicit ID separates two owners without permitting a different exchange",t=>{
  const {db,put,drain,mention,missing}=fixture(t);
  db.prepare("UPDATE entity_relations SET valid_from=NULL WHERE from_entity_id=? AND relation_type='listed_as'").run(child);
  const a=put("a",first,{...hint,company_id:parent});
  const b=put("b",first,{...hint,company_id:parent,identifier:ticker("TPEX")});
  const c=put("c",first);
  drain();
  assert.equal(mention(a).entity_id,parent);
  assert.equal(missing(b),"company_identifier_conflict");
  assert.equal(missing(c),"no_unique_listing_owner");
});

test("P13 publisher company meeting action distinguishes issuer, place and host",t=>{
  const {store,db}=fixture(t);
  db.prepare("UPDATE entity_relations SET status='inactive' WHERE from_entity_id=? AND relation_type='listed_as'").run(child);
  db.prepare("UPDATE entity_aliases SET alias='大同',normalized_alias='大同' WHERE entity_id=? AND alias='同名'").run(parent);
  const match=buildPublisherMatcher(store);
  assert.equal(match("【公告】大同召開115年度法人說明會")[0].company_id,parent);
  assert.equal(match("大同將召開第3次董事會")[0].identifier.value,"7000");
  assert.deepEqual(match("大同區召開區民大會"),[]);
  assert.deepEqual(match("公司受邀參加大同召開法說會"),[]);
});

test("P13 publisher checkpoint handles same-second tail, crash, restart and updated master", async t=>{
  const {db,store,one}=fixture(t);
  const source=buildSourceRegistry(loadConfig()).get("yahoo-tw-latest");
  store.registerSources([source],at);
  const run=store.beginSourceRun(source,at);
  const insert=(idx,observedAt)=>store.upsertDocument(createIntelDocument(source,{
    title:"測試新聞 "+idx,externalId:"p13-"+idx,canonicalUrl:"https://example.test/"+idx,observedAt,
    publishedAt:observedAt,rawMetadata:{event_eligible:false}
  },at),run,null,at);
  store.transaction(()=>{
    for(let i=0;i<533;i++) insert(i,first);
    insert("old","2026-12-01T00:00:00.000Z");
  });
  const progress=()=>one("SELECT * FROM ct_publisher_progress WHERE source_id=?",source.id);
  let seen=0;
  const matcher=()=>{ if(++seen===48) throw Error("interrupt"); return [hint]; };
  matcher.revision="a";
  await assert.rejects(refreshPublisherLinks(store,source.id,matcher,at),/interrupt/);
  assert.equal(progress().reviewed,32);
  assert.equal(progress().changed,32);
  assert.equal(progress().completed_at,null);
  assert.equal(await refreshPublisherLinks(store,source.id,matcher,"2027-01-06T01:00:00.000Z"),501);
  assert.equal(progress().reviewed,533);
  assert.equal(progress().changed,533);
  assert.ok(progress().completed_at);
  assert.equal(one("SELECT count(*) n FROM document_entity_mentions").n,533);
  seen=0;
  assert.equal(await refreshPublisherLinks(store,source.id,matcher,at),0);
  assert.equal(seen,0);
  matcher.revision="b";
  seen=100;
  assert.equal(await refreshPublisherLinks(store,source.id,matcher,at),0);
  assert.equal(seen,633);
  assert.equal(progress().revision,"b");
  assert.equal(progress().changed,0);
  const old=buildPublisherMatcher(store).revision;
  db.prepare("UPDATE entity_aliases SET alias='新別名' WHERE entity_id=? AND alias='同名'").run(parent);
  assert.notEqual(buildPublisherMatcher(store).revision,old);
});

test("P13 a second listing of the same owner is not an unrelated alias",t=>{
  const {store,db,put,drain,mention,missing}=fixture(t);
  const sourceId="twse-material-info",sourceRunId=db.prepare("SELECT id FROM source_runs LIMIT 1").get().id;
  const other="security:esb:7000";
  store.ingestEntityMaster({sourceId,sourceRunId,entities:[
    normalizeEntityMaster({id:other,entity_type:"security",canonical_name:"興櫃同名",aliases:["同名"],
      identifiers:[ticker("ESB")]},sourceId)
  ],relations:[normalizeEntityRelation({from_entity_id:parent,to_entity_id:other,relation_type:"listed_as"})]},at);
  const derived={...hint,matched_text:"同名",provenance:{validator:"publisher-title-v2",
    matches:[{field:"title",text:"同名",kind:"issuer_context"}]}};
  const a=put("listed",first,derived);
  drain();
  assert.equal(mention(a).entity_id,parent);
  db.prepare("UPDATE entity_relations SET from_entity_id=? WHERE to_entity_id=?").run(child,other);
  const b=put("other",first,derived);
  drain();
  assert.equal(missing(a),"uncorroborated_alias");
  assert.equal(missing(b),"uncorroborated_alias");
});

test("P13 legacy stub cannot veto an independently proven master or replace an ambiguous company", t=>{
  const {db,store,put,drain,mention,missing,one}=fixture(t);
  const stub="company:twse:7000";
  db.prepare("INSERT INTO entities(id,entity_type,canonical_name,country_code,metadata_json,created_at,updated_at) VALUES(?, 'company','同名','TW',?,?,?)")
    .run(stub,JSON.stringify({exchange:"TWSE",ticker:"7000"}),at,at);
  db.prepare("INSERT INTO entity_aliases(entity_id,alias,normalized_alias,language,alias_type,method,confidence,status,created_at,updated_at) VALUES(?,'同名','同名','zh','name','legacy',1,'active',?,?)")
    .run(stub,at,at);
  const derived={...hint,matched_text:"同名",company_id:parent,provenance:{validator:"publisher-title-v2",
    matches:[{field:"title",text:"同名",kind:"issuer_context"}]}};
  const a=put("stub",first,derived);
  const b=put("other",first,{name:"完全未知"});
  drain();
  assert.equal(missing(a),"uncorroborated_alias","ordinary source cannot attest to a listing");
  const master=buildSourceRegistry(loadConfig()).get("twse-company-master");
  store.registerSources([master],at);
  for (const table of ["entity_aliases","entity_identifiers","entity_relations"])
    db.prepare("UPDATE "+table+" SET source_id=? WHERE source_id IS NOT NULL").run(master.id);
  db.exec("UPDATE ct_resolution_rule SET version='1.0.2'");
  initializeResolution(db);
  assert.equal(one("SELECT count(*) n FROM ct_input WHERE state='pending'").n,1);
  assert.equal(drain(),1);
  assert.equal(mention(a).entity_id,parent);
  assert.equal(missing(a),undefined);
  assert.equal(missing(b),"no_canonical_match");
  initializeResolution(db);
  assert.equal(drain(),0);
  db.prepare("UPDATE entity_aliases SET method='official_master' WHERE entity_id=?").run(stub);
  const c=put("not-legacy",first,derived);
  drain();
  assert.equal(missing(c),"uncorroborated_alias");
});

test("P13 metro context excludes place hints without losing ticker or issuer evidence", t=>{
  const {store,db,put,drain,mention,one}=fixture(t);
  db.prepare("UPDATE entity_relations SET status='inactive' WHERE from_entity_id=? AND relation_type='listed_as'").run(child);
  db.prepare("UPDATE entity_aliases SET alias='大高雄',normalized_alias='大高雄' WHERE entity_id=? AND alias='同名'").run(parent);
  const match=buildPublisherMatcher(store);
  assert.deepEqual(match("大高雄沿海降雨機率升高"),[]);
  assert.deepEqual(match("西部及大高雄、南部山區防大雨"),[]);
  assert.deepEqual(match("上市企業簽訂大高雄地區工程案"),[]);
  assert.equal(match("大高雄（7000）發布營收")[0].company_id,parent);
  assert.equal(match("受颱風影響 大高雄董事會延期")[0].company_id,parent);
  assert.equal(match("大高雄地區降溫 大高雄股價上漲")[0].company_id,parent);
  const observed={identifier:ticker(),role:"mentioned",company_id:parent,matched_text:"大高雄",
    provenance:{validator:"publisher-title-v2",matches:[{field:"title",text:"大高雄",kind:"canonical_name_or_alias"}]}};
  const a=put("area",first,observed,"大高雄地區開發案");
  const b=put("issuer",first,observed,"大高雄董事會延期");
  const c=put("structured",first,{identifier:ticker(),role:"issuer"},"大高雄地區開發案");
  drain();
  assert.equal(mention(a),undefined);
  assert.equal(mention(b).entity_id,parent);
  assert.equal(mention(c).entity_id,parent);
  db.exec("UPDATE ct_resolution_rule SET version='1.0.2'");
  initializeResolution(db);
  assert.equal(one("SELECT count(*) n FROM ct_input WHERE state='pending'").n,2);
  assert.equal(drain(),2);
  assert.equal(mention(a),undefined);
  assert.equal(mention(b).entity_id,parent);
  initializeResolution(db);
  assert.equal(drain(),0);
});
