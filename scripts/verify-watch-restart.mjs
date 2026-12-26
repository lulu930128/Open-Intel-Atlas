// Operator-invoked, loopback-only acceptance with an explicit temporary marker.
// Requires a separate authorization for this mutation and for the restart.
import {createHash} from "node:crypto";
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import assert from "node:assert/strict";
import {verificationRoot} from "./lib/verification-output.mjs";
const [phase,name,receipt] = process.argv.slice(2);
assert.match(name,/^OLA-R\d+-API-[a-f0-9]{7,12}$/);
assert.ok(["create","finish"].includes(phase));
const file=join(verificationRoot(),"watch-"+phase+".json");
const hash=data=>createHash("sha256").update(JSON.stringify(data)).digest("hex");
const r={name,phase,at:new Date().toISOString(),requests:[]};
const save=()=>writeFileSync(file,JSON.stringify(r,null,2));
const query="Codex reset";
async function api(route,method="GET",body){
  const start=Date.now();
  const response=await fetch("http://127.0.0.1:8790/api/v1/"+route,{method,redirect:"error",
    signal:AbortSignal.timeout(20000),headers:{"x-atlas-personal":"1","content-type":"application/json"},
    body:body?JSON.stringify(body):undefined});
  const data=await response.json();
  r.requests.push({resource:route.split(/[/?]/)[0],method,status:response.status,ms:Date.now()-start});
  save();
  assert.ok(response.ok);
  return data;
}
const all=async()=> (await api("watches")).items;
const others=items=>hash(items.filter(i=>i.id!==r.id).sort((a,b)=>a.id.localeCompare(b.id)));
const first=await all();
r.pid=(await api("runtime")).pid;
let expected;
if(phase==="create"){
  assert.ok(!first.some(i=>i.name===name),"marker in use");
  r.otherDigest=others(first);
  const {item}=await api("watches","POST",{name,filters:{q:query}});
  r.id=item.id;
  r.createdAt=item.createdAt;
  expected=r.itemDigest=hash(item);
  save();
}else{
  const before=JSON.parse(readFileSync(receipt,"utf8"));
  assert.ok(before.name===name && before.phase==="create" && before.pid!==r.pid && before.ok);
  r.id=before.id;
  r.createdAt=before.createdAt;
  expected=before.itemDigest;
  r.otherDigest=before.otherDigest;
}
function owned(items){
  const matches=items.filter(i=>i.name===name);
  assert.ok(matches.length===1 && matches[0].id===r.id && matches[0].createdAt===r.createdAt &&
    matches[0].filters.q===query && hash(matches[0])===expected,"marker changed or ambiguous");
  return matches[0];
}
const saved=await all();
const item=owned(saved);
r.readBack=true;
r.sameOthers=others(saved)===r.otherDigest;
const page=await api("timeline?watchId="+encodeURIComponent(r.id)+"&limit=2");
r.total=page.total;
if(phase==="finish"){
  const changed=await api("watches/"+r.id,"PUT",{name,filters:{q:query},muted:true});
  expected=hash(changed.item);
  const check=await all();
  r.updated=owned(check).muted;
  assert.ok(r.updated);
  r.deleted=(await api("watches/"+r.id,"DELETE")).deleted;
  const last=await all();
  r.absent=!last.some(i=>i.id===r.id);
  r.otherRowsUnchanged=others(last)===others(first);
  r.sameOthers=r.sameOthers && others(last)===r.otherDigest;
  assert.ok(r.deleted && r.absent && r.otherRowsUnchanged);
}
r.ok=true;
save();
console.log(phase,r.pid,r.readBack,r.total,r.sameOthers,r.ok,r.requests.map(x=>x.ms));
