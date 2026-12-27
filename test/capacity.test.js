import test from "node:test";
import assert from "node:assert/strict";
import {openAtlasStore} from "../src/atlasStore.js";
import {createCollector} from "../src/atlasCollector.js";
import {loadConfig} from "../src/config.js";
import {buildSourceRegistry} from "../src/atlasSourceRegistry.js";
import {initializeIssuerRecovery,finishIssuerHistory,claimIssuerHistory} from "../src/atlasRecovery.js";

test("issuer proof: same second, resume, unbound empty month and latest health",async()=>{
  const config=loadConfig(),registry=buildSourceRegistry(config);
  const source_id="twse-material-info",source=registry.get(source_id);
  const store=openAtlasStore(":memory:"), db=store.db;
  try {
    store.registerSources([source]);
    const at=new Date().toISOString();
    const prior=store.beginSourceRun(source,at);
    store.finishSourceRun(prior,{status:"success",finishedAt:at});
    const running=store.beginSourceRun(source,at+"1");
    const health=()=>store.listSourceHealth()[0].health.status;
    assert.equal(health(),"healthy");
    store.finishSourceRun(running,{status:"rate_limited",httpStatus:429,finishedAt:at});
    assert.equal(health(),"failed");
    const job={source_id,symbol:"6807",company_id:"company",start_at:"2025-10-31T16:00:00.000Z",end_at:"2025-11-30T15:59:59.999Z"};
    let empty=false, calls=0;
    const http={async getJson(url,{mopsQuery:p}) {
      calls++;
      const enterDate="1141026",companyId=job.symbol,marketName="上市公司";
      const rows=["1","2","3","4"].map(serialNumber=>[companyId,"測試","114/11/09","17:19:09","主旨"+serialNumber,
        {apiName:"t05st01_detail",parameters:{companyId,enterDate,marketKind:"sii",serialNumber}}]);
      const result={companyId,marketName,titles:["公司代號","公司名稱","發言日期","發言時間","主旨"].map(main=>({main})),
        data:p.serialNumber?[[p.serialNumber,...rows[0].slice(2,4),null,null,null,"主旨"+p.serialNumber,"1",enterDate,"詳細說明"]]:rows};
      return {url,status:200,data:empty?{code:406,message:"查無相符資料"}:{code:200,result}};
    }};
    const app=createCollector({store,http,config,registry});
    const run=()=>app.runSource(source_id,{history:job,triggerKind:"issuer_history"});
    const outcome=await run();
    assert.equal(outcome.inserted_count,4,JSON.stringify(outcome));
    assert.equal(calls,5);
    assert.equal(db.prepare("select count(*) n from documents where published_at='2025-11-09T09:19:09.000Z' and json_extract(raw_metadata_json,'$.mops_entry')='1141026'").get().n,4);
    assert.equal((await run()).intentionally_skipped_count,4);
    assert.equal(calls,6);
    assert.equal(health(),"failed");
    assert.equal(db.prepare("SELECT count(*) n FROM ct_window").get().n,1);
    empty=true;
    db.prepare("INSERT INTO ct_history_window(source_id,company_id,symbol,start_at,end_at,days,attempt,reason) VALUES(?,?,?,?,?,'[]',1,'planned')")
      .run(source_id,job.company_id,job.symbol,job.start_at,job.end_at);
    const result=await run();
    finishIssuerHistory(store,{...job,rowid:1,attempt:0},result,at);
    const w=db.prepare("select * from ct_history_window").get();
    assert.equal(w.reason,"no_identity_proof");
    assert.equal(w.next_at,null);
    assert.equal(health(),"failed");
    assert.equal(db.prepare("SELECT count(*) n FROM raw_fetches where source_run_id=?").get(result.run_id).n,1);
    db.exec("UPDATE ct_control SET enabled=1");
    assert.equal(claimIssuerHistory(store,at,new Map()),undefined);
    db.exec("UPDATE ct_history_clock SET filing_rule=1");
    initializeIssuerRecovery(db);
    assert.equal(db.prepare("SELECT next_at FROM ct_history_window").get().next_at,null);
    db.exec("UPDATE ct_history_clock SET filing_rule=1;UPDATE ct_history_window SET reason='unverified_response'");
    initializeIssuerRecovery(db);
    assert.equal(db.prepare("SELECT next_at FROM ct_history_window").get().next_at,job.start_at);
    db.exec("UPDATE ct_history_window SET reason='unverified_response',next_at=NULL");
    initializeIssuerRecovery(db);
    assert.equal(db.prepare("SELECT next_at FROM ct_history_window").get().next_at,null);
  } finally { store.close(); }
});

test("MOPS monthly reconciliation requires an archived issuer-bound daily reprint inside the explicit period",async()=>{
  const {issuerHistory}=await import("../src/sources/finance/issuerHistory.js");
  const {createHash}=await import("node:crypto");
  const {DatabaseSync}=await import("node:sqlite");
  const source=buildSourceRegistry(loadConfig()).get("twse-material-info");
  const db=new DatabaseSync(":memory:");
  try {
    db.exec(`CREATE TABLE documents(id,source_id,raw_fetch_id,title,published_at,raw_metadata_json);
      CREATE TABLE ct_association(seq,document_id,links_json);
      CREATE TABLE raw_fetch_records(id,payload_digest);
      CREATE TABLE raw_fetches(id,source_id,request_url,http_status,payload_text,payload_truncated)`);
    const job={source_id:source.id,symbol:"1234",company_id:"issuer",start_at:"2025-10-31T16:00:00.000Z",end_at:"2025-11-30T15:59:59.999Z"};
    const subject="面額變更，公告期間：114年10月4日至114年11月5日。";
    let title=subject;
    const http={async getJson(url){
      const params={companyId:job.symbol,marketKind:"sii",serialNumber:"1",enterDate:"1141101"};
      return {url,status:200,data:{code:200,result:{marketName:"上市公司",companyId:job.symbol,
        titles:["公司代號","公司名稱","發言日期","發言時間","主旨"].map(main=>({main})),
        data:[[job.symbol,"新名","114/11/01","07:00:03",title,{apiName:"t05st01_detail",parameters:params}]]}}};
    }};
    function seed(id,{day="02",time="70004",issuer="issuer",text="完整說明",truncated=false,badDigest=false,raw=subject,display=subject}={}){
      for(const name of ["documents","raw_fetch_records","raw_fetches","ct_association"])
        db.prepare("DELETE FROM "+name+" WHERE "+(name==="ct_association"?"document_id":"id")+"=?").run(id);
      const row={"公司代號":job.symbol,"發言日期":"11411"+day,"發言時間":time,"主旨 ":raw,
        "說明":text,"符合條款":"第51款","事實發生日":"1140912"};
      const payload=truncated?'[\n'+JSON.stringify(row)+',\n{"next":':JSON.stringify([row]);
      const clock=time.padStart(6,"0").match(/../g).join(":");
      db.prepare("INSERT INTO documents VALUES(?,?,?,?,?,?)").run(id,source.id,id,"舊名 (1234)："+display,
        new Date("2025-11-"+day+"T"+clock+"+08:00").toISOString(),JSON.stringify({company_code:job.symbol}));
      db.prepare("INSERT INTO ct_association VALUES(?,?,?)").run(id,id,JSON.stringify([{entity_id:issuer,role:"issuer",method:"structured_identifier"}]));
      db.prepare("INSERT INTO raw_fetch_records VALUES(?,?)").run(id,badDigest?"x":createHash("sha256").update(payload).digest("hex"));
      db.prepare("INSERT INTO raw_fetches VALUES(?,?,?,200,?,?)").run(id,source.id,"https://openapi.twse.com.tw/v1/opendata/t187ap04_L",payload,+truncated);
    }
    const run=()=>issuerHistory({source,http,now:()=>"2026-01-01T00:00:00Z"},job,db);
    seed(1,{day:"01",time:"70003"});
    seed(2,{truncated:true});
    const ok=await run();
    assert.equal(ok.status,"success");
    assert.equal(ok.documents.length,0);
    assert.equal(ok.counts.intentionally_skipped_count,1);
    for(const change of [{day:"06"},{issuer:"another"},{time:"70504"},{time:"70003",day:"01"},
      {text:"更正說明"},{badDigest:true},{raw:"別的主旨"},{display:"無公告期間"}]){
      seed(2,change);
      assert.equal((await run()).status,"partial",JSON.stringify(change));
    }
    db.exec("DELETE FROM documents WHERE id=2");
    title="&LT;更正說明>董事會決議";
    seed(1,{day:"01",time:"70003",display:"<更正說明>董事會決議",raw:title});
    const escaped=await run();
    assert.equal(escaped.status,"success");
    assert.equal(escaped.documents.length,0);
    assert.equal(db.prepare("SELECT title FROM documents").get().title,"舊名 (1234)：<更正說明>董事會決議");
    title="&LT;另一份更正>董事會決議";
    assert.equal((await run()).status,"partial");
  } finally {db.close();}
});
