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
 assert.ok(["during","ready","capacity"].includes(run));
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
 if(run==="ready" || run==="capacity"){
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
 if(run==="capacity"){
   const list=await tool();
   const call=(name,input)=>tool(list.includes(name)?name:name.replaceAll(".","_"),input);
   const item_id="ct-011fe7c2ee3d5bdb9c322bab2beaf18a861a9cf6b6ab64c17fdf331f943bd8aa";
   const params={as_of:"2026-12-26T14:32:05.785Z",limit:3};
   const route="company-tracking/items/"+item_id;
   const [r,m,s1,s2]=await Promise.all([api(route,params,"tracking"),call("atlas.company.tracking.detail",{item_id,...params}),
     api("sources",{profile:"source_status_v1"}),call("atlas.sources.status",{})]);
   report.asOf=r.data.map(x=>x.id);
   assert.deepEqual(report.asOf,["check-668715","check-666370","check-666354"]);
   assert.deepEqual(report.asOf,m.data.map(x=>x.id));
   const b=await api(route,{...params,cursor:r.pagination.next_cursor},"tracking2");
   report.asOf2=b.data.map(x=>x.id);
   assert.equal(new Set([...report.asOf,...report.asOf2]).size,6);
   assert.deepEqual(s1.data.map(x=>x.id),s2.data.map(x=>x.id));
   report.sources=s1.data.length;
   report.recovery=[];
   for(const id of ["twse-material-info","tpex-material-info","gdelt-doc"]){
     const [x,y]=[s1,s2].map(o=>o.data.find(k=>k.id===id));
     assert.ok(x.recovery&&y.recovery);
     if(id!=="gdelt-doc")assert.ok(x.recovery.issuer_history && y.recovery.issuer_history);
     report.recovery.push({id,rest:x.recovery.issuer_history,mcp:y.recovery.issuer_history,health:[x.health.status,y.health.status]});
   }
   report.running=s1.data.filter(x=>x.health.last_fetch_status==="running").map(x=>[x.id,x.health.status,!!x.health.last_success_at]);
   assert.ok(report.running.every(([,status,prior])=>!prior||status!=="unknown"));
 }
 const health=await api("health");
 report.capacity=health.storage?.capacity;
 report.health={storage:health.storage?.schema_version,scheduler:health.scheduler?.enabled,reader:health.search_readers};
 report.ok=true;
}finally{save();console.log(run,report.index,report.paths.map(x=>x.key?[x.key,x.status,x.ttfb,x.total]:x))}
