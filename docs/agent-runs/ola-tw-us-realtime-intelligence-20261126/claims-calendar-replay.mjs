import { openAtlasStore } from "../../../src/atlasStore.js";
import { createCollector } from "../../../src/atlasCollector.js";
import { buildSourceRegistry } from "../../../src/atlasSourceRegistry.js";
import { loadConfig } from "../../../src/config.js";
import { createHttpClient } from "../../../src/atlasHttp.js";
const config=loadConfig(), registry=buildSourceRegistry(config), source=registry.get("dol-claims-calendar");
if(!source?.enabled)throw Error(source?.disabledReason ?? "DOL calendar source is missing");
const db=openAtlasStore(":memory:"),cache=new Map(),upstream=createHttpClient(config.http);
const http=Object.fromEntries(["getText","getBytes"].map(method=>[method,async(url,opts)=>{
  if(!cache.has(url))cache.set(url,await upstream[method](url,opts));
  return cache.get(url);
}]));
try{
  db.registerSources([source],new Date().toISOString());
  const collector=createCollector({store:db,registry,http,config});
  const first=await collector.runSource(source.id);
  const periods=db.db.prepare("SELECT id,scheduled_at,source_published_at,first_observed_at FROM macro_releases ORDER BY scheduled_at").all();
  const versions=()=>db.db.prepare("SELECT count(*) n FROM macro_calendar_versions").get().n;
  const initial=versions(),second=await collector.runSource(source.id);
  const links=db.db.prepare("SELECT v.source_url, r.request_url, count(*) n FROM macro_calendar_versions v JOIN raw_fetches r ON v.raw_fetch_id=r.id GROUP BY 1,2").all();
  const result={first,second,versions:[initial,versions()],history:periods[0],next:periods[1],last:periods.at(-1),links,
    fk:db.db.prepare("PRAGMA foreign_key_check").all()};
  console.log(JSON.stringify(result, null, 2));
  if(first.status!=="success"||second.status!=="success"||initial!==versions()||initial!==periods.length||initial<2||links.some(v=>v.source_url!==v.request_url)||result.fk.length||periods.some(r=>r.first_observed_at||r.source_published_at))throw Error("Calendar lineage mismatch");
}finally{db.close();}
