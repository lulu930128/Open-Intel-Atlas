import {resolve} from "node:path";
import {statSync} from "node:fs";
import {openAtlasStore} from "../src/atlasStore.js";
import {applyEffectiveMediaPolicy,projectMedia} from "../src/documents/media.js";
import {sourceFingerprint} from "../src/atlasSourceFingerprint.js";
import {projectRoot} from "./lib/repository-files.mjs";

// Usage: node scripts/audit-media.mjs <main path>. Only metadata and
// grouped counts leave the read snapshot. Keep missing published_at in all.
const path=resolve(process.argv[2]);
const store=openAtlasStore(path,{readOnly:true}),db=store.db;
const from="2026-12-20T16:00:00.000Z",to="2026-12-27T12:15:00.000Z";
const start=performance.now(),asOf=new Date().toISOString();
const counts=()=>({docs:0,candidates:0,displayable:0});
try {
  db.exec("PRAGMA query_only=ON;BEGIN");
  const bySource=new Map(db.prepare(`SELECT s.id,s.enabled,s.media_policy_json FROM sources s ORDER BY id`).all()
    .map(s=>[s.id,{source:s.id,enabled:!!s.enabled,policy:JSON.parse(s.media_policy_json),all:counts(),window:counts()}]));
  const media=new Map();
  for (const m of db.prepare("SELECT * FROM document_media").iterate()) {
    const src=bySource.get(m.source_id);
    const effective=applyEffectiveMediaPolicy(m,src.policy);
    if (!effective || effective.display_policy==="blocked") continue;
    const entry=media.get(m.document_id)||{source:m.source_id,visible:false};
    if (m.is_representative && src.enabled && projectMedia(effective)) entry.visible=true;
    media.set(m.document_id,entry);
  }
  const all=counts(),window=counts();
  for (const d of db.prepare("SELECT source_id,id,published_at FROM documents").iterate()) {
    const src=bySource.get(d.source_id), m=media.get(d.id);
    const buckets=[src.all,all];
    if(d.published_at>=from&&d.published_at<to) buckets.push(src.window,window);
    for(const b of buckets) {
      b.docs++;
      if(m?.source===d.source_id) { b.candidates++; if(m.visible) b.displayable++; }
    }
  }
  function rates(b) {
    b.candidate_pct=b.docs?+(100*b.candidates/b.docs).toFixed(3):null;
    b.display_pct=b.docs?+(100*b.displayable/b.docs).toFixed(3):null;
  }
  const sources=[...bySource.values()].map(({policy,...s})=>{rates(s.all); rates(s.window);return s;});
  rates(all);rates(window);
  const recovery=db.prepare("SELECT 1 FROM sqlite_schema WHERE name='media_recovery'").get()
    ? db.prepare(`SELECT d.source_id,r.reason,count(*) n,count(r.due_at) pending FROM media_recovery r JOIN documents d ON d.id=r.document_id
      GROUP BY 1,2 ORDER BY 1,2`).all():null;
  const pages=db.prepare("PRAGMA page_count").get().page_count;
  const bytes=pages*db.prepare("PRAGMA page_size").get().page_size;
  db.exec("COMMIT");
  console.log(JSON.stringify({asOf,from,toExclusive:to,all,window,sources,recovery,bytes,
    wal:statSync(path+"-wal",{throwIfNoEntry:false})?.size||0,archive:store.externalRaw?.status(),
    read_ms:Math.round(performance.now()-start),auditor:sourceFingerprint(projectRoot)},null,2));
} finally {store.close();}
