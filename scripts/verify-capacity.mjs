import assert from "node:assert/strict";
import {join,resolve,dirname} from "node:path";
import {writeFileSync} from "node:fs";
import {verificationRoot} from "./lib/verification-output.mjs";
import {openAtlasStore} from "../src/atlasStore.js";
import {loadConfig} from "../src/config.js";
import {timelineCapabilities} from "../src/documents/timeline.js";
import {trackingRead} from "../src/entities/trackingRead.js";
import {resumeEvidence} from "../src/atlasPipeline.js";
import {planIssuerDays} from "../src/atlasRecovery.js";
import {issuerHistory} from "../src/sources/finance/issuerHistory.js";
import {buildSourceRegistry} from "../src/atlasSourceRegistry.js";
import {createHttpClient} from "../src/atlasHttp.js";
const cfg=loadConfig(),live=process.argv.includes("--live"),file=live?cfg.dbPath:resolve(process.env.TRIAL);
if(!live) assert.ok(dirname(file).startsWith(resolve("temp") + "\\run-")&&file.endsWith("\\trial.db"));
const out={at:new Date().toISOString()},now=()=>new Date().toISOString();
const store=openAtlasStore(file,{readOnly:live}),db=store.db;
const one=(q,...args)=>db.prepare(q).get(...args);
const sample="ct-011fe7c2ee3d5bdb9c322bab2beaf18a861a9cf6b6ab64c17fdf331f943bd8aa";
const input={item_id:sample,as_of:"2026-12-26T14:32:05.785Z",limit:3};
const timed=fn=>{const t=performance.now(),value=fn();return [Math.round(performance.now()-t),value]};
const [ms,page]=timed(()=>trackingRead(db,input,"company_tracking_detail_v1",now()));
const [ms2,page2]=timed(()=>trackingRead(db,{...input,cursor:page.pagination.next_cursor},"company_tracking_detail_v1",now()));
out.page=page.data.map(x=>x.id); out.page2=page2.data.map(x=>x.id);out.ms=[ms,ms2];
assert.deepEqual(out.page,["check-668715","check-666370","check-666354"]);
assert.equal(new Set([...out.page,...out.page2]).size,6);
out.revisions=timelineCapabilities({store},now).timelineDetail({documentId:"doc:coingecko-price:27c83faf164106ccec5f7dc0"}).revisions.length;
assert.ok(out.revisions>=57);
out.unresolved=one("select count(*) n from ct_input where state='unresolved'").n;
if(!live) {
  assert.equal(resolve(one("select main_path from raw_archive_binding").main_path),file);
  const done=new Error("Intentional rollback");
  try {
    store.transaction(()=>{
      const before=one("select max(seq) n from resolution_record").n;
      for(const [name,n] of [["Apple",20],["Intel",12]]) {
        for(let i=0;i<n;i++) store.ingestEntityMaster({entities:[{id:"test:"+name,entity_type:"company",canonical_name:name}]});
        assert.deepEqual([...resumeEvidence(store,now())],[]);
      }
      out.unrelated=one("select max(seq) n from resolution_record").n-before;
      const [namespace,authority,scope,normalized_value]=JSON.parse(one("select k.lookup from ct_input i join ct_resolution_key k on i.seq=k.input_seq where i.state='unresolved' and k.lookup like '[\"cik\"%' limit 1").lookup);
      const update=status=>store.ingestEntityMaster({entities:[{id:"test:issuer",entity_type:"company",canonical_name:"issuer fixture",
        identifiers:[{id:"test:id",namespace,authority,scope,normalized_value,display_value:normalized_value,status}]}]});
      update("active");
      out.related=[...resumeEvidence(store,now())].length;
      assert.ok(out.related>0);
      assert.equal(one("select count(*) n from document_entity_mentions where entity_id='test:issuer'").n,out.related);
      update("active");
      assert.deepEqual([...resumeEvidence(store,now())],[]);
      update("inactive");
      out.retracted=[...resumeEvidence(store,now())].length;
      assert.equal(out.retracted,out.related);
      assert.equal(one("select count(*) n from document_entity_mentions where entity_id='test:issuer'").n,0);
      const sampleCheck=one("select * from ct_check where seq=668715");
      const value=JSON.stringify({reason:"日文/한글 🔎",extra:{target_id:"非ASCII",x:[{},null,"引號"]}});
      db.prepare("insert into ct_check(item_id,attempt,revision,due_at,started_at,finished_at,result,coverage,next_at) values(?,?,?,?,?,?,?,?,?)")
        .run(sample,999999,sampleCheck.revision,now(),now(),now(),"partial",value,now());
      assert.equal(one("select coverage from ct_check order by seq desc limit 1").coverage,value);
      assert.throws(()=>db.exec("update ct_check_record set coverage='{}' where seq=668715"),/immutable/);
      assert.throws(()=>db.prepare("INSERT INTO ct_check(coverage) VALUES(?)").run("{broken"));
      assert.throws(()=>db.exec("DELETE FROM ct_check_record WHERE seq=668715"),/immutable/);
      out.checkRoundTrip=true;
      throw done;
    });
  } catch(e) { if(e!==done)throw e; }
  assert.equal(one("select count(*) n from ct_input where state='unresolved'").n,out.unresolved);
  out.rollback=true;
  store.transaction(()=>planIssuerDays(db,now()));
  const priority=process.argv.indexOf("--priority");
  if(priority!==-1) for(const symbol of process.argv[priority+1].split(",")) {
    assert.match(symbol,/^\d{4}$/);
    db.prepare("UPDATE ct_history_window SET next_at=start_at WHERE symbol=? AND attempt=0").run(symbol);
  }
  out.demand=db.prepare("select source_id,count(*) windows,count(distinct company_id) issuers,sum(json_array_length(days)) days from ct_history_window group by source_id").all();
  if(process.argv.includes("--probe")) {
    out.probes=[];
    for(const symbol of ["6807","3324"]) {
      const j=one("select * from ct_history_window where symbol=? order by start_at limit 1",symbol);
      if(!j) continue;
      const t=Date.now();
      const result=await issuerHistory({source:buildSourceRegistry(cfg).get(j.source_id),http:createHttpClient(cfg.http),now},j,db);
      out.probes.push({symbol,days:JSON.parse(j.days),ms:Date.now()-t,counts:result.counts,hash:result.fetches[0].content_hash});
    }
  }
}
store.close();
writeFileSync(join(verificationRoot(),"samples.json"),JSON.stringify(out,null,2));
console.log(out);
