import {DatabaseSync} from "node:sqlite";
import {join} from "node:path";
import {SourceTextModule} from "node:vm";
import {createHash} from "node:crypto";
import * as live from "../src/documents/projection.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import {verificationRoot} from "./lib/verification-output.mjs";
const dir=verificationRoot();
function archived(file,expected){
  const bytes=fs.readFileSync(join(process.argv[3],'before',file));
  assert.equal(createHash("sha256").update(bytes).digest("hex"),expected);
  return new SourceTextModule(bytes.toString("utf8"));
}
const rules=archived("atlasTopics.js","0e04508d3a2c931b0a0e82200265accf96d965011433abb97412cfe5e757aa64");
const projection=archived("projection.js","681d443974a623eec945282ca694200b075aaaeeb554a76f9669e733fc5a5dfc");
await projection.link(name=>{
  assert.equal(name,"../atlasClassification.js");
  return rules;
});
await projection.evaluate();
const old=projection.namespace;
const db=new DatabaseSync(':memory:');
db.exec("pragma foreign_keys=on");
const def=fs.readFileSync('test/projection-p16.test.js','utf8').match(/CREATE TABLE documents \([\s\S]*?\n  \)/)[0];
db.exec(def);
const src=new DatabaseSync(process.argv[2],{readOnly:true});
const cols=db.prepare('pragma table_info(documents)').all().map(r=>r.name).filter(k=>k!=='classification_json');
const insert=db.prepare('insert into documents('+cols+') values('+cols.map(()=>'?')+')');
for(const r of src.prepare('select '+cols+" from documents where title like '%改選%' or title like '%合併營業%' or (source_id='yahoo-us-stock-news' and title like '%stock%')").iterate())insert.run(...Object.values(r));
src.close();
const stages=[];
for(const [m,v] of [[old,'1.1.1'],[live,'1.1.2'],[old,'1.1.1']]){
 m.installProjection(db);
 let s=m.rebuildBatch(db,41);
 const mid=s.activeVersion;
 if(stages.length)assert.equal(mid,stages.at(-1).activeVersion);
 while(!s.ready)s=m.rebuildBatch(db,160);
 assert.equal(s.activeVersion,v);
 const row=db.prepare('select count(*) n,count(distinct p.document_id) distinctIds,sum(p.content_hash<>d.content_hash) bad from topic_projection p join documents d on d.id=p.document_id where version=?').get(v);
 assert.equal(row.n,db.prepare('select count(*) n from documents').get().n);
 assert.equal(row.distinctIds,row.n);assert.equal(row.bad,0);
 stages.push({...s,mid,...row});
 if(v==='1.1.2'){
 db.exec("insert into documents(id,title) values('fixture','Stock Up 6%');update documents set title='株価',content_hash='changed' where rowid=1");
 while(!m.rebuildBatch(db,160).ready){}
 }
}
assert.equal(db.prepare("select count(*) n from topic_projection where document_id='fixture'").get().n,2);
fs.writeFileSync(join(dir,'rollback.json'),JSON.stringify(stages,null,2));
console.log(stages.map(s=>[s.activeVersion,s.n,s.bad,s.mid]));db.close();