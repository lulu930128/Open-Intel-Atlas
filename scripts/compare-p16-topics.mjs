// Run with node --experimental-vm-modules via ProjectTestTemp. First argument is a read-only Atlas path. Second is
// the archived, checksum-pinned 1.0.1, 1.1.0 or 1.1.1 atlasTopics.js from the release receipt.
import { SourceTextModule } from "node:vm";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, closeSync, openSync, writeSync } from "node:fs";
import { join } from "node:path";
import { verificationRoot } from "./lib/verification-output.mjs";
import { projectionInputs, classifyProjectionInput } from "../src/documents/projection.js";
import { topicCatalog, TOPIC_VERSION } from "../src/atlasClassification.js";

const [file,archive,cutoff="266299"]=process.argv.slice(2);
const hash = value=>createHash("sha256").update(value).digest("hex");
const old=readFileSync(archive);
if(!["994793e570e091df362425b6b979d0b151d844e853463608c72e21a31eb061d9",
  "0e04508d3a2c931b0a0e82200265accf96d965011433abb97412cfe5e757aa64",
  "b7b0a2c91112cdc3d76089f2f3642a57e62980ab74e0a092870c72b57cbd0b4f"].includes(hash(old))) throw Error("Wrong baseline");
const reference=new SourceTextModule(old.toString("utf8"));
await reference.link(()=>{throw Error("Expected self-contained baseline")});
await reference.evaluate();
const baseline=reference.namespace;
const db = new DatabaseSync(file,{readOnly:true});
db.exec("PRAGMA query_only=ON; PRAGMA temp_store=MEMORY; BEGIN");
const dir=verificationRoot();
const out=openSync(join(dir,"changes.jsonl"),"wx");
const r={version:TOPIC_VERSION,baseline:baseline.TOPIC_VERSION,cutoff:Number(cutoff),
  newIds:topicCatalog.filter(t=>!baseline.topicCatalog.some(x=>x.id===t.id)).map(t=>t.id),
  index:db.prepare("SELECT version,cursor,processed FROM topic_build WHERE active=1").get(),
  all:{},consistent:{},cohort:{},cases:{},sources:{},languages:{},candidates:{},types:{},unknown:{},added:{},removed:{},retained:{},sample:{}};
const deployed=new Map();
if(r.index.version===TOPIC_VERSION){
  r.loaded={};
  for(const p of db.prepare("SELECT document_id,topics_json,unknown_reason FROM topic_projection WHERE version=?").iterate(TOPIC_VERSION)) deployed.set(p.document_id,p);
}
const records=new Map();
// Take the last revision per document as of the audit. Edited inputs cannot
// be reconstructed from titles alone. Count these separately from same-input replay.
for (const table of ["topic_projection","topic_history"]) {
  for (const row of db.prepare("SELECT document_id,revision,topics_json,content_hash,unknown_reason FROM "+table+
    " WHERE version=? AND revision<=?").iterate(r.baseline,r.cutoff)) {
    if((records.get(row.document_id)?.revision||0)<row.revision)records.set(row.document_id,row);
  }
}
const inc=(o,k,n=1)=>o[k]=(Object.hasOwn(o,k)?o[k]:0)+n;
for(const v of records.values())inc(r.cohort,v.unknown_reason||"matched");
r.cohort.size=records.size;
const cases=[
  ["stockTitle","markets.equity",/\bstock\b/i,"yahoo-us-stock-news",null,true],
  ["stockSpace","markets.equity",/ stock /i,"yahoo-us-stock-news",null,true],
  ["issuerBoard","company.governance",/^(?=.*(?:董|監察人))(?=.*改選)/,/^(?:twse-material-info|tpex-material-info|yahoo-tw-stock-news|yahoo-tw-latest)$/,null,true],
  ["issuerPeople","company.people",/^(?=.*(?:董|監察人))(?=.*改選)/,/^(?:twse-material-info|tpex-material-info|yahoo-tw-stock-news|yahoo-tw-latest)$/,null,true],
  ["issuerPolitics","world.election",/^(?=.*(?:董|監察人))(?=.*改選)/,/^(?:twse-material-info|tpex-material-info|yahoo-tw-stock-news|yahoo-tw-latest)$/,null,true],
  ["evacuation","society.safety",/^疏散避難/,"tw-ncdr-active-cap-alerts"],
  ["gdacs","hazard.fire",null,"gdacs-events","hazards.wildfire"],
  ["nasa","hazard.fire",null,"nasa-eonet","hazards.wildfire"],
  ["bls","macro.jobs",null,"bls-employment-release"],
  ["osv","security.advisory",null,"osv-dev"],["thunder","hazard.storm",/^雷雨/,"tw-ncdr-active-cap-alerts"],["osvBreach","security.breach",null,"osv-dev"],
  ["volcano","hazard.volcano",null,null,"hazards.volcano"],["landslide","hazard.landslide",null,null,"hazards.landslide"],
  ["cooling","hazard.radiation",/輻射冷卻/,"tw-ncdr-active-cap-alerts"],
  ["cold","hazard.snow",/輻射冷卻/,"tw-ncdr-active-cap-alerts"],
  ["capPenalty","company.legal",/裁罰/,"tw-ncdr-active-cap-alerts"],
  ["secElection","world.election",/election of directors/i,"sec-current-filings"],
  ["secFiscal","macro.fiscal",/fiscal year/i,"sec-current-filings"],
  ["secPeople","company.people",/Item 5\.02/i,"sec-current-filings"],
  ["secResults","company.earnings",/Item 2\.02/i,"sec-current-filings"],
  ["companyElection","world.election",/改\s*選|選\s*舉/,/^(?:twse|tpex)-material-info$/],
  ["twAnnouncement","world.election",/^【公告】.*(?:改選|選舉)/,"yahoo-tw-stock-news"],
  ["trueElection","world.election",/總統大選/],["budget","macro.fiscal",/預算赤字/],
  ["gemini","ai.usage",/gemini/i],["bond","ai.usage",/債券額度/],
  ["bun","semiconductor.memory",/Bun 1\.5/i],
  ["briefing","company.briefing",/(?<!無)法說會|法人說明會|投資人說明會/],
  ["falseBriefing","company.briefing",/無法說出電影/],
  ["dividend","company.dividend",/股利|除權|除息|配息/],
  ["governance","company.governance",/股東會|股東常會|股東臨時會|董事會/],
  ["attention","markets.market_rules",/注意交易|注意股|處置股|處置有價證券/],
  ["guarantees","company.guarantees",/資金貸與|背書保證/]
];
const digest=createHash("sha256"),resultHash=createHash("sha256");
const ids=v=>v.topics.map(t=>t.id).sort();
const list=s=>{try{return JSON.parse(s)}catch{return []}};
for (const doc of projectionInputs(db)) {
  const id=doc.document_id, row=records.get(id);
  const before=baseline.classifyTopics({...doc,tags:list(doc.tagsJson),claims:list(doc.claimsJson)});
  const now=classifyProjectionInput(doc), a=ids(before), b=ids(now);
  if(r.loaded){
    const p=deployed.get(id);
    inc(r.loaded,!p?"missing":p.topics_json===JSON.stringify(now.topics)&&p.unknown_reason===now.unknownReason?"identical":"different");
  }
  const inputHash=hash(JSON.stringify(doc));
  digest.update(inputHash);
  resultHash.update(JSON.stringify([id,now]));
  const added=b.filter(k=>!a.includes(k)),removed=a.filter(k=>!b.includes(k));
  const bucket=!a.length ? (b.length?"recovered":"unmatched") : !b.length?"lost": added.length&&removed.length?"switched":added.length?"expanded":removed.length?"reduced":"unchanged";
  const same=row && row.content_hash===doc.contentHash && row.topics_json===JSON.stringify(before.topics);
  if(row) records.delete(id);
  inc(r.cohort,!row?"later":same?"replayConsistent":"changedOrDifferent");
  for(const stats of [r.all,...(same?[r.consistent]:[]),r.sources[doc.sourceId]??={},r.languages[doc.language]??={},r.candidates[doc.eventTypeCandidate||"-"]??={},r.types[doc.documentType]??={}]) {
    inc(stats,"n");inc(stats,bucket);inc(stats,"beforeEmpty",+!a.length);inc(stats,"afterEmpty",+!b.length);
    inc(stats,"added",added.length);inc(stats,"removed",removed.length);inc(stats,"kept",b.length-added.length);
  }
  if(!b.length)inc(r.unknown,now.unknownReason);
  for(const k of added)inc(r.added,k);
  for(const k of removed)inc(r.removed,k);
  for(const k of b)if(a.includes(k))inc(r.retained,k);
  const text=[doc.title,doc.summary,doc.excerpt].join("\n");
  for(const [key,topic,pattern,source,candidate,titleOnly] of cases){
    if(source && (typeof source==="string"?doc.sourceId!==source:!source.test(doc.sourceId)))continue;
    if(candidate && candidate!==doc.eventTypeCandidate || pattern&&!pattern.test(titleOnly?doc.title:text))continue;
    const c=r.cases[key]??={topic,n:0,old:0,new:0,retained:0};
    if(!a.length && same){inc(c,"emptyBaseline");inc(c,"recoveredBaseline",+b.includes(topic));}
    if(!b.length)inc(c,"afterEmpty");
    if(key==="stockTitle"&&!a.includes(topic)){
      if(b.includes(topic)){
        if((r.sample.stockNew??=[]).length<10)r.sample.stockNew.push(id);
      }else (r.sample.stockRemaining??=[]).push(id);
    }
    c.n++;c.old+=a.includes(topic);c.new+=b.includes(topic);c.retained+=a.includes(topic)&&b.includes(topic);
    if((r.sample[key]??=[]).length<3)r.sample[key].push({id,a,b});
  }
  writeSync(out,JSON.stringify({id,inputHash,source:doc.sourceId,language:doc.language,event:doc.eventTypeCandidate,
    oldRevision:row?.revision??null,consistent:!!same,bucket,added,removed,retained:b.filter(k=>a.includes(k)),reason:now.unknownReason})+"\n");
}
closeSync(out);
r.cohort.absent=records.size;
r.inputDigest=digest.digest("hex");r.resultDigest=resultHash.digest("hex");
db.close();
writeFileSync(join(dir,"comparison.json"),JSON.stringify(r,null,2));
console.log(JSON.stringify({all:r.all,cohort:r.cohort,unknown:r.unknown,added:r.added,removed:r.removed,cases:r.cases}));
