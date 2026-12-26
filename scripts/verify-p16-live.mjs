import {verificationRoot} from "./lib/verification-output.mjs";
import {readFileSync,writeFileSync} from "node:fs";
import assert from "node:assert/strict";
import {join} from "node:path";
import {resolve} from "node:path";
const dir=resolve(process.argv[2]);
const run=process.argv[3];
const post=JSON.parse(readFileSync(join(dir,"post.json"),"utf8").replace(/^\uFEFF/,""));
const base="http://127.0.0.1:8790/api/v1/";
const report={at:new Date().toISOString(),paths:[]}, paths=report.paths;
const save=()=>writeFileSync(join(verificationRoot(),run+".json"),JSON.stringify(report,null,2));
const gdacs={q:"Forest fires",sources:["gdacs-events"],limit:2};
const fire={...gdacs,topics:["hazard.fire"]};
const checks={all:{limit:30},gdacs,fire,politics:{q:"總統大選",topics:["world.election"]},budget:{q:"預算赤字",topics:["macro.fiscal"]},gemini:{q:"Gemini",topics:["ai.usage"]},events:{mode:"events",limit:3},leads:{mode:"leads",limit:3},text:{q:"Antigravity",limit:2}};
async function api(path,input={},key=path){
 const t=performance.now();
 const res=await fetch(base+path+"?"+new URLSearchParams(input),{signal:AbortSignal.timeout(29000)});
 const ttfb=Math.round(performance.now()-t);
 const x=await res.json();
 paths.push({key,status:res.status,ttfb,ms:Math.round(performance.now()-t),total:x.total,remaining:x.remaining,index:x.index?.activeVersion,pending:x.index?.remaining,ids:x.items?.map(e=>e.id),error:x.error?.code});
 save();
 assert.equal(res.status,200);
 return x;
}
async function tool(name,args){
 const protocol="2026-07-28", method=name?"tools/call":"tools/list", t=Date.now();
 const r=await fetch("http://127.0.0.1:8790/mcp",{method:"POST",headers:{Accept:"application/json, text/event-stream","Content-Type":"application/json","MCP-Protocol-Version":protocol,"Mcp-Method":method,...(name?{"Mcp-Name":name}:{})},
 body:JSON.stringify({jsonrpc:"2.0",id:name||"list",method,params:{name,arguments:args,_meta:{
 "io.modelcontextprotocol/protocolVersion":protocol,"io.modelcontextprotocol/clientCapabilities":{},"io.modelcontextprotocol/clientInfo":{name:"p16-acceptance",version:"1.0.0"}}}})});
 const txt=await r.text();
 const data=JSON.parse(!txt.startsWith("{")&&txt.includes("data: ")?txt.split("\n").find(l=>l.startsWith("data: ")).slice(6):txt);
 report.paths.push([name||method,r.status,Date.now()-t]);
 if(!name) return data.result.tools.map(x=>x.name);
 if(!data.result?.structuredContent||data.result.isError) throw Error(name+" failed "+(data.error?.message||data.result?.structuredContent?.error?.code));
 return data.result.structuredContent;
}

try{
 assert.ok(["during","ready"].includes(run));
 const rt=await api("runtime");
 assert.equal(rt.pid,post.pid);
 report.pid=rt.pid;
 const topics=await api("topics");
 report.index=topics.index;report.groups=topics.groups.length;report.ids=topics.groups.flatMap(x=>x.topics).length;
 const queries=Object.entries(checks);
 const results=await Promise.all(queries.map(([k,input])=>api("timeline",input,k)).concat(tool("atlas_timeline",gdacs)));
 const [all,g,f]=results;
 const [a2,g2,d]=await Promise.all([api("timeline",{...checks.all,cursor:all.nextCursor},"all2"),api("timeline",{...gdacs,cursor:g.nextCursor},"gdacs2"),api("timeline/"+g.items[0].documentId,{},"detail")]);
 report.gdacsDetail={id:d.item.documentId,evidence:d.item.evidence.length,revisions:d.revisions.length,topics:d.item.topicEvidence};
 assert.equal(d.item.documentId,g.items[0].documentId);
 const ids=a=>a.items.map(x=>x.id);
 assert.deepEqual(ids(g),ids(results.at(-1)));
 assert.equal(new Set([...ids(g),...ids(g2)]).size,4);
 assert.equal(new Set([...ids(all),...ids(a2)]).size,60);
 if(run==="ready"){
  assert.equal(topics.index.activeVersion,"1.1.2");
  assert.equal(f.total,g.total);
  assert.deepEqual(ids(f),ids(g));
  const [m,m2,detail,t]=await Promise.all([tool("atlas_timeline",fire),tool("atlas_timeline",{...fire,cursor:f.nextCursor}),tool("atlas_timeline_detail",{documentId:d.item.documentId}),tool("atlas_topics",{})]);
  assert.deepEqual(ids(m),ids(g));assert.deepEqual(ids(m2),ids(g2));
  assert.equal(detail.item.documentId,d.item.documentId);
  report.mcp={first:ids(m),second:ids(m2),detail:detail.item.documentId,index:t.index.activeVersion};
  const x=await api("timeline",{topics:topics.groups.flatMap(g=>g.topics.map(t=>t.id)),limit:1},"allTopicIds");
  assert.ok(x.total);
 }
 const health=await api("health");
 report.health={storage:health.storage?.schema_version,scheduler:health.scheduler?.enabled,reader:health.search_readers};
 report.ok=true;
}finally{save();console.log(run,report.index,report.paths.map(x=>x.key?[x.key,x.status,x.ttfb,x.total]:x))}
