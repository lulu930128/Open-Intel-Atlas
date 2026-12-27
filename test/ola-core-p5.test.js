import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {initializeIssuerRecovery,planIssuerDays,claimIssuerHistory,finishIssuerHistory} from "../src/atlasRecovery.js";
import {createCollector} from "../src/atlasCollector.js";
import {bindExternalRaw} from "../src/externalRawArchive.js";
import {claimDue,finishDue,syncListings} from "../src/entities/tracking.js";
import {readFileSync} from "node:fs";
import {createIntelDocument} from "../src/documents/normalize.js";
import {issuerPeriods} from "../src/entities/issuerPeriods.js";
import {openAtlasStore} from "../src/atlasStore.js";
import {buildSourceRegistry} from "../src/atlasSourceRegistry.js";
import {loadConfig} from "../src/config.js";
import {issuerHistory} from "../src/sources/finance/issuerHistory.js";
import {createHash} from "node:crypto";

const source_id="twse-material-info",source=buildSourceRegistry(loadConfig()).get(source_id);
const at="2026-12-27T01:00:00.000Z";

test("P5 full scheduler input, read-only extraction and in-memory replay",{skip:!process.env.OLA_P5_READONLY_DB},t=>{
  const live=new DatabaseSync(process.env.OLA_P5_READONLY_DB,{readOnly:true});
  const db=new DatabaseSync(":memory:");
  t.after(()=>db.close());
  live.exec("PRAGMA query_only=ON; PRAGMA temp_store=memory; BEGIN");
  db.exec("PRAGMA foreign_keys=OFF; BEGIN");
  const counts={};
  try {
    for(const name of ["ct_history_clock","ct_history_window","ct_due","ct_listing","ct_item","ct_window"]) {
      const schema=live.prepare("SELECT sql FROM sqlite_schema WHERE tbl_name=? AND sql IS NOT NULL AND type IN ('table','index') ORDER BY type DESC").all(name);
      for(const {sql} of schema) db.exec(sql);
      const cols=db.prepare("pragma table_info("+name+")").all();
      const insert=db.prepare("INSERT INTO "+name+" VALUES("+cols.map(()=>"?").join(",")+")");
      const read=live.prepare("SELECT * FROM "+name+(name==="ct_item"?" WHERE id IN (SELECT item_id FROM ct_due)":""));
      read.setReturnArrays(true);
      counts[name]=0;
      for(const row of read.iterate()){insert.run(...row);counts[name]++;}
    }
  } finally {live.close();}
  db.exec("COMMIT");
  const plans=[];
  const wrapped={prepare(sql){
    if(sql.includes("ct_listing")||sql.includes("FROM ct_history_window")){
      const plan=db.prepare("EXPLAIN QUERY PLAN "+sql).all(...Array(sql.match(/\?/g)?.length||0).fill(null)).map(r=>r.detail);
      assert.ok(!plan.some(s=>/^SCAN (l|ct_listing)\b/.test(s)),JSON.stringify(plan));
      plans.push(...plan);
    }
    return db.prepare(sql);
  }};
  const stats=[];
  for(let i=0;i<3;i++){
    const start=performance.now();
    const added=planIssuerDays(i?db:wrapped,at);
    stats.push({added,ms:Math.round(performance.now()-start)});
    if(i)assert.equal(added,0);
  }
  const period=issuerPeriods(db);
  const windows=db.prepare("SELECT * FROM ct_history_window").all();
  const conflicts=windows.filter(w=>!period(w)).length;
  t.diagnostic(JSON.stringify({counts,plans,stats,conflicts}));
  assert.equal(windows.length,counts.ct_history_window+stats[0].added);
});

test("P5 406 reopens only for a later matching issuer filing in the requested period",t=>{
  const {db,listing,one,store}=fixture(t);
  listing();
  planIssuerDays(db,at);
  db.exec("UPDATE ct_history_window SET reason='no_identity_proof',next_at=NULL,finished_at='2026-12-26T16:05:00.000Z'");
  const link=issuer=>db.prepare(`INSERT INTO ct_association(input_seq,document_id,links_json,unresolved_json,rule_version,recorded_at,source_id)
    SELECT seq,document_id,?,'[]','test',?,? FROM ct_input`).run(JSON.stringify([{role:"issuer",method:"structured_identifier",entity_id:issuer}]),at,source_id);
  link("different");
  assert.equal(claimIssuerHistory(store,at,new Map()),undefined);
  link("issuer");
  assert.equal(one("select next_at from ct_history_window").next_at,at);
  const job=claimIssuerHistory(store,at,new Map());
  assert.equal(job.reason,"recheck_filing_proof");
  finishIssuerHistory(store,job,{status:"partial",warnings:["MOPS_NO_MATCH_WITHOUT_ISSUER_PROOF"]},at);
  link("issuer");
  assert.equal(claimIssuerHistory(store,at,new Map()),undefined);
});

test("P5 scheduled proof requires original collector receipt, archived list and exact scope",async t=>{
  const {db,store,listing,one}=fixture(t,source,"5555");
  listing();
  const job=claimIssuerHistory(store,at,new Map());
  const params={companyId:"1234",marketKind:"sii",enterDate:"1151203",serialNumber:"1"};
  const http={async getJson(url,{mopsQuery:q}){
    const result={companyId:"1234",marketName:"上市公司",
      titles:["公司代號","公司名稱","發言日期","發言時間","主旨"].map(main=>({main})),
      data:q.serialNumber?[["1","115/12/03","17:00:00",null,null,null,"公告","1","1151203","詳細說明"]]:
        [["1234","公司","115/12/03","17:00:00","公告",{parameters:params,apiName:"t05st01_detail"}]]};
    return {url,status:200,data:{code:200,result}};
  }};
  const config=loadConfig(),registry=buildSourceRegistry(config);
  const app=createCollector({store,http,config,registry,clock:()=>new Date(at)});
  const result=await app.runSource(source_id,{triggerKind:"issuer_history",history:job,
    catchupFrom:job.start_at,catchupTo:job.end_at,catchupMode:"window"});
  assert.equal(result.inserted_count,1,JSON.stringify(result));
  finishIssuerHistory(store,job,result,at);
  assert.equal(one("select reason from ct_history_window").reason,"verified");
  assert.equal(planIssuerDays(db,at),0);
  assert.equal(claimIssuerHistory(store,at,new Map()),undefined);
});

test("P5 read-only archive replay, no network or production writes",{skip:!process.env.OLA_P5_READONLY_DB},async t=>{
  const path=process.env.OLA_P5_READONLY_DB,db=new DatabaseSync(path,{readOnly:true});
  const ext=bindExternalRaw(db,path,true);
  t.after(()=>{db.close();ext?.close();});
  db.exec("PRAGMA query_only=on; PRAGMA temp_store=memory; BEGIN");
  const registry=buildSourceRegistry(loadConfig()),stats={},mismatches=[];
  const fetch=db.prepare(`select f.payload_text,r.payload_digest from raw_fetches f join raw_fetch_records r on r.id=f.id
    where f.source_run_id=? and f.request_url=? and f.source_id=? and f.http_status=200 and f.payload_truncated=0`);
  const all=db.prepare("select rowid,* from ct_history_window where reason in ('verified','no_identity_proof','unverified_response')").all();
  for(const w of all) {
    const http={async getJson(url,{mopsQuery}){
      const f=fetch.get(w.run_id,url,w.source_id);
      assert.ok(f);
      assert.equal(createHash("sha256").update(f.payload_text).digest("hex"),f.payload_digest);
      const {query,response}=JSON.parse(f.payload_text);
      assert.deepEqual(query,mopsQuery);
      return {url,status:200,data:response};
    }};
    const result=await issuerHistory({source:registry.get(w.source_id),now:()=>w.finished_at,http},w,db);
    const outcome=result.warnings[0]??result.status;
    stats[outcome]=(stats[outcome]||0)+1;
    if(["6949","3489","7767","2314"].includes(w.symbol)) t.diagnostic([w.symbol,w.start_at,outcome,result.counts.intentionally_skipped_count].join(" "));
    if(result.documents.length || (w.reason==="verified" && outcome!=="success") ||
        (w.reason==="no_identity_proof" && outcome!=="MOPS_NO_MATCH_WITHOUT_ISSUER_PROOF")) mismatches.push([w.symbol,w.run_id,outcome]);
  }
  t.diagnostic(JSON.stringify(stats));
  assert.deepEqual(mismatches,[]);
});

function fixture(t,provider=source,code="1234") {
  const store=openAtlasStore(":memory:"),db=store.db;
  t.after(()=>store.close());
  store.registerSources([provider]);
  const run=store.beginSourceRun(provider,at);
  store.finishSourceRun(run,{status:"success",finishedAt:at});
  const doc=createIntelDocument(provider,{externalId:"goal",canonicalUrl:"https://example.test/goal",
    title:"測試公司預計量產",publishedAt:"2026-12-02T01:00:00.000Z",rawMetadata:{company_code:code}},at);
  store.upsertDocument(doc,run,null,at);
  db.exec("UPDATE ct_control SET enabled=1");
  db.prepare("INSERT OR REPLACE INTO source_schedule_state(source_id,next_due_at,updated_at) VALUES(?,'2026-12-30T01:00:00.000Z',?)").run(provider.id,at);
  db.prepare("INSERT INTO ct_item VALUES('goal','issuer','project','phase','lead','[]',?)").run(at);
  db.prepare("INSERT INTO ct_due(item_id,source_id,next_at,expected_revision,requested_from,requested_to) VALUES('goal',?,?,1,?,?)")
    .run(provider.id,at,"2026-12-01T00:00:00.000Z","2026-12-26T00:00:00.000Z");
  function listing(start=null,end=null,issuer="issuer",active=1) {
    db.prepare("INSERT INTO ct_listing(company_id,security_id,exchange,symbol,active,recorded_at,valid_from,valid_to) VALUES(?,?,'TWSE','1234',?,?,?,?)")
      .run(issuer,issuer+"-security",active,at,start,end);
  }
  const one=s=>db.prepare(s).get();
  return {one,store,db,listing,doc,run};
}

test("P5 historical exclusive boundary, midnight across two months, inactive and rerun",t=>{
  const {db,listing}=fixture(t);
  db.exec("UPDATE ct_due SET requested_from='2026-11-30T15:59:59.999Z'");
  listing("2026-11-30","2026-12-21","issuer",0);
  listing("2026-12-21",null,"next");
  assert.equal(planIssuerDays(db,at),2);
  const rows=db.prepare("select * from ct_history_window order by start_at").all();
  assert.deepEqual(JSON.parse(rows[0].days),["2026-11-30"]);
  assert.equal(rows[1].start_at,"2026-11-30T16:00:00.000Z");
  assert.equal(rows[1].end_at,"2026-12-20T15:59:59.999Z");
  assert.equal(JSON.parse(rows[1].days).length,20);
  assert.equal(planIssuerDays(db,at),0);
  listing("2026-12-19",null,"next");
  assert.equal(issuerPeriods(db)(rows[1]),null);
  assert.equal(planIssuerDays(db,at),1);
});

for(const reason of ["listing_conflict","market_period_unknown"]) test("P5 same range wakes after corrected listing: "+reason,t=>{
  const {db,store,listing,one}=fixture(t);
  listing();
  assert.equal(planIssuerDays(db,at),1);
  db.prepare("UPDATE ct_history_window SET reason=?,next_at=NULL,finished_at=?").run(reason,at);
  db.exec("UPDATE ct_due SET next_at='2027-01-01T00:00:00.000Z'");
  assert.equal(claimIssuerHistory(store,at,new Map()),undefined);
  listing("2026-12-01","2027-01-01");
  assert.equal(one("SELECT next_at FROM ct_due").next_at,at);
  const job=claimIssuerHistory(store,at,new Map());
  assert.equal(job.reason,"recheck_filing_proof");
  assert.equal(one("select count(*) n from ct_history_window").n,1);
  finishIssuerHistory(store,job,{status:"partial",warnings:["MOPS_NO_MATCH_WITHOUT_ISSUER_PROOF"]},at);
  finishIssuerHistory(store,job,{status:"success",upstream_item_count:1},at);
  assert.equal(one("SELECT reason FROM ct_history_window").reason,"no_identity_proof");
  assert.equal(claimIssuerHistory(store,at,new Map()),undefined);
});

test("P5 complete dated batch wakes original due and suppresses stale lease",t=>{
  const {db,store,listing,one}=fixture(t);
  listing();
  db.exec("UPDATE ct_due SET requested_from=requested_to");
  planIssuerDays(db,at);
  db.exec("UPDATE ct_due SET next_at='2027-01-01T00:00:00.000Z';UPDATE ct_window SET start_at='2026-12-25T16:00:00.000Z',end_at='2026-12-26T15:59:59.999Z',reason='DATED_DISCLOSURE_BATCH'");
  assert.equal(one("SELECT next_at FROM ct_due").next_at,at);
  assert.equal(claimIssuerHistory(store,at,new Map()),undefined);
  assert.equal(one("SELECT reason FROM ct_history_window").reason,"covered_elsewhere");
});

test("P8A a complete day supersedes the failed monthly receipt only for the covered scope",t=>{
  const {db,store,listing,one,run}=fixture(t);
  listing();
  db.exec("UPDATE ct_due SET requested_to='2026-12-01T03:00:00.000Z'");
  assert.equal(planIssuerDays(db,at),1);
  const oldRun=store.beginSourceRun(source,at,{triggerKind:"issuer_history"});
  store.finishSourceRun(oldRun,{status:"partial",finishedAt:at});
  db.prepare("UPDATE ct_history_window SET reason='no_identity_proof',run_id=?,finished_at=?,next_at=NULL").run(oldRun,at);
  db.prepare(`INSERT INTO ct_association(input_seq,document_id,links_json,unresolved_json,rule_version,recorded_at,source_id)
    SELECT seq,document_id,'[{"entity_id":"issuer","role":"issuer","method":"structured_identifier"}]','[]','test',?,? FROM ct_input`).run(at,source.id);
  db.exec(`INSERT INTO ct_revision(item_id,revision,recorded_at,state,review,reason,target,rule,evidence_id,association,details)
    SELECT 'goal',1,recorded_at,'open','partial','SOURCE_GAP','2026-12-28','test',evidence_id,1,'{}' FROM ct_input;
    INSERT INTO ct_support SELECT 'goal',1,evidence_id,'supports',recorded_at FROM ct_input`);
  function check() {
    assert.ok(finishDue(store,claimDue(store,"owner",at),at,at));
    return JSON.parse(one("SELECT coverage FROM ct_check ORDER BY seq DESC LIMIT 1").coverage);
  }
  const previous=check();
  assert.equal(previous.proof_status,"no_identity_proof");
  assert.equal(previous.proof_run_id,oldRun);
  db.exec(`UPDATE ct_window SET start_at='2026-11-30T16:00:00.000Z',end_at='2026-12-01T15:59:59.999Z',reason='DATED_DISCLOSURE_BATCH'`);
  const current=check();
  assert.equal(current.required_scope_complete,true);
  assert.deepEqual(current.effective_runs,[run]);
  assert.equal(current.first_uncovered_at,null);
  assert.equal(current.proof_status,null);
  assert.equal(current.proof_run_id,null);
  assert.equal(one("SELECT run_id FROM ct_history_window").run_id,oldRun);
});

test("P5 latest-only remains partial, deadline, association and capability wake the same job",t=>{
  const feed=buildSourceRegistry(loadConfig()).get("apple-newsroom");
  const {db,store,one}=fixture(t,feed);
  const associate=()=>db.prepare(`INSERT INTO ct_association(input_seq,document_id,links_json,unresolved_json,rule_version,recorded_at,source_id)
    SELECT seq,document_id,'[{"entity_id":"issuer","role":"issuer","method":"structured_identifier"}]','[]','test',?,? FROM ct_input`).run(at,feed.id);
  associate();
  db.exec(`INSERT INTO ct_revision(item_id,revision,recorded_at,state,review,reason,target,rule,evidence_id,association,details)
    SELECT 'goal',1,recorded_at,'open','partial','SOURCE_GAP','2026-12-28','test',evidence_id,1,'{}' FROM ct_input;
    INSERT INTO ct_support SELECT 'goal',1,evidence_id,'supports',recorded_at FROM ct_input`);
  const check=time=>assert.ok(finishDue(store,claimDue(store,"owner",time),time,time));
  const due=()=>one("SELECT next_at FROM ct_due").next_at;
  check(at);
  assert.equal(due(),"2026-12-28T15:59:59.999Z");
  const coverage=JSON.parse(one("SELECT coverage FROM ct_check").coverage);
  assert.equal(coverage.proof_status,"no_proof_writer");
  assert.equal(coverage.required_scope_complete,false);
  associate();
  assert.equal(due(),at);
  check(at);
  assert.equal(one("SELECT count(*) n FROM ct_check").n,1);
  db.prepare("UPDATE sources SET catchup_mode='window',updated_at=?").run(at);
  assert.equal(due(),at);
  check(at);
  check(due());
  assert.equal(one("SELECT reason FROM ct_revision ORDER BY revision DESC").reason,"DUE_UNCONFIRMED");
  assert.equal(due(),"2027-01-04T15:59:59.999Z");
  const rollback=readFileSync(new URL("../docs/agent-runs/OLA-Core-P5.md",import.meta.url),"utf8").split("~~~sql")[1].split("~~~")[0];
  db.exec("UPDATE ct_due SET next_at='9999-12-31T23:59:59.999Z'");
  const before=one("select max(seq) n from ct_check").n;
  db.exec(rollback);
  const wake=due();
  assert.ok(wake<"9999");
  db.exec(rollback);
  assert.equal(due(),wake);
  assert.equal(one("select filing_rule from ct_history_clock").filing_rule,3);
  assert.equal(one("select count(*) n from sqlite_schema where name in ('wake_history_listing','wake_proof_capability','wake_history_filing')").n,0);
  assert.equal(one("select max(seq) n from ct_check").n,before);
  const restart=new Date(Math.max(Date.parse(wake),Date.parse("2026-12-29"))).toISOString();
  check(restart);
  assert.ok(due()>restart);
  initializeIssuerRecovery(db);
  assert.equal(one("select filing_rule from ct_history_clock").filing_rule,4);
});

test("P5 syncListings intersects the relation and ticker and retains a dated inactive period",t=>{
  const {db,one}=fixture(t);
  db.exec(`INSERT INTO entities(id,entity_type,canonical_name,metadata_json,created_at,updated_at)
    VALUES('issuer','company','issuer','{}','2026','2026'),('security','security','security','{}','2026','2026');
    INSERT INTO entity_identifiers(id,entity_id,namespace,authority,scope,normalized_value,display_value,
      confidence,method,metadata_json,created_at,updated_at,valid_from)
    VALUES('ticker','security','ticker','TWSE','TWSE','1234','1234',1,'official_identifier','{}','2026','2026','2026-12-01');
    INSERT INTO entity_relations(id,from_entity_id,to_entity_id,relation_type,confidence,method,metadata_json,created_at,updated_at,valid_from)
    VALUES('r','issuer','security','listed_as',1,'official_master','{}','2026','2026','2026-11-01')`);
  syncListings(db,at);
  db.exec("UPDATE entity_relations SET valid_to='2026-12-21',status='inactive' WHERE id='r'");
  syncListings(db,at);
  syncListings(db,at);
  assert.equal(one("select count(*) n from ct_listing").n,2);
  const r=one("select * from ct_listing order by seq desc");
  assert.equal(r.active,0);
  assert.equal(r.valid_from,"2026-12-01");
  assert.equal(r.valid_to,"2026-12-21");
});

test("P5 changed market needs individually archived issuer rows and a bounded market period",async t=>{
  const db=new DatabaseSync(":memory:");
  t.after(()=>db.close());
  db.exec(`CREATE TABLE documents(id,source_id,raw_fetch_id,title,published_at,raw_metadata_json);
    CREATE TABLE ct_association(seq,document_id,links_json);
    CREATE TABLE raw_fetch_records(id,payload_digest);
    CREATE TABLE raw_fetches(id,source_id,request_url,http_status,payload_text,payload_truncated);
    CREATE TABLE ct_listing(seq,company_id,security_id,exchange,symbol,active,valid_from,valid_to);
    INSERT INTO ct_listing VALUES(1,'issuer','security','TWSE','1234',1,NULL,NULL);
    INSERT INTO ct_association VALUES(1,1,'[{"entity_id":"issuer","role":"issuer","method":"structured_identifier"}]');
    INSERT INTO documents VALUES(1,'twse-material-info',1,'公司 (1234)：公告','2026-12-01T16:00:00.000Z','{"company_code":"1234"}')`);
  const job={source_id,symbol:"1234",company_id:"issuer",start_at:"2026-11-30T16:00:00.000Z",end_at:"2026-12-26T15:59:59.999Z"};
  const raw=JSON.stringify([{"公司代號":"1234","公司名稱":"公司","發言日期":"1151202","發言時間":"0","主旨":"公告"}]);
  db.prepare("INSERT INTO raw_fetches VALUES(1,?,'https://openapi.twse.com.tw/v1/opendata/t187ap04_L',200,?,0)").run(source_id,raw);
  db.prepare("INSERT INTO raw_fetch_records VALUES(1,?)").run(createHash("sha256").update(raw).digest("hex"));
  const params={companyId:"1234",marketKind:"pub",enterDate:"1151201",serialNumber:"4"};
  const page={companyId:"1234",companyAbbreviation:"公司",marketName:"公開發行公司",
    titles:["公司代號","公司名稱","發言日期","發言時間","主旨"].map(main=>({main})),
    data:[["1234","公司","115/12/02","00:00:00","公告",{parameters:params,apiName:"t05st01_detail"}]]};
  const http={getJson:async url=>({url,status:200,data:{code:200,result:page}})};
  const run=()=>issuerHistory({source,now:()=>at,http},job,db);
  assert.deepEqual((await run()).warnings,["MOPS_ROWS_MATCHED_MARKET_PERIOD_UNKNOWN"]);
  db.exec("UPDATE ct_listing SET valid_from='2026-12-01',valid_to='2026-12-27',active=0");
  for(let i=0;i<2;i++){
    const result=await run();
    assert.equal(result.status,"success");
    assert.equal(result.documents.length,0);
  }
  for(const change of [{nextPage:2},{total:0},{totalPages:3},{marketName:"上櫃公司"},{companyAbbreviation:"異名"}]){
    const orig={...page};Object.assign(page,change);
    assert.equal((await run()).status,"partial");
    delete page[Object.keys(change)[0]];Object.assign(page,orig);
  }
  db.exec("UPDATE ct_association SET links_json='[]'");
  assert.equal((await run()).status,"partial");
});
