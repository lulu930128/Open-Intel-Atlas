import { createHash, randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { resolve } from "node:path";
import { openAtlasStore } from "../src/atlasStore.js";
import { deriveRegionalRelevance } from "../src/atlasPromotion.js";
import { projectionStatus, rebuildBatch } from "../src/documents/projection.js";
import { queueImpactAndTopicCorrections } from "../src/documents/readerIndex.js";

const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const legacy = "source_id='gdacs-events' AND json_type(raw_metadata_json,'$.primary_iso3') IS NULL";
const broken = tag => typeof tag === "string" && /^\[object Object\]$/i.test(tag.trim());

function operations(store) {
  const {db} = store;
  const doc = db.prepare(`SELECT id,source_run_id,raw_fetch_id,content_hash,last_seen_at,tags_json,raw_metadata_json
    FROM documents WHERE id=? AND source_id='gdacs-events'`);
  const write = db.prepare("UPDATE documents SET tags_json=?,raw_metadata_json=? WHERE id=? AND source_id='gdacs-events'");
  const places = db.prepare("SELECT * FROM event_locations WHERE event_id=? ORDER BY is_primary DESC,id");
  const support = db.prepare(`SELECT d.id,d.source_id,d.raw_fetch_id,d.source_run_id,d.content_hash,d.last_seen_at,
      s.authority_class,s.countries_json,d.raw_metadata_json FROM event_evidence ee
    JOIN documents d ON d.id=ee.document_id JOIN sources s ON s.id=d.source_id
    WHERE ee.event_id=? AND ee.supports=1 ORDER BY d.id`);
  const stored = db.prepare("SELECT * FROM event_regional_relevance WHERE event_id=? ORDER BY region_code");
  function readEvent(id) {
    const relevance = stored.all(id).map(({reason_codes_json,evidence_json,event_id,...entry}) =>
      ({...entry,reason_codes:JSON.parse(reason_codes_json),evidence:JSON.parse(evidence_json)}));
    return { locations:places.all(id), support:support.all(id), relevance };
  }
  function updateTags(id, tags, metadata) {
    if (write.run(tags,metadata,id).changes !== 1) throw Error("Missing GDACS document " + id);
  }
  return {doc,readEvent,updateTags};
}

// Compare semantic sets. A poll with the same evidence in a different
// order must not generate a Story change or reset evaluation timestamps.
function signature(rows) {
  return digest(rows.map(r => [r.region_code,r.score,r.method,r.version,[...r.reason_codes].sort(),
    Array.isArray(r.evidence) ? r.evidence.map(item=>JSON.stringify(item)).sort() : r.evidence]).sort());
}

export function repairGdacs(store, {apply=false, restore=null}={}) {
  const {db} = store;
  const {doc,readEvent,updateTags} = operations(store);
  const run = restore || randomUUID(), now = new Date().toISOString();
  let documents = 0, events = 0;
  if (restore) return store.transaction(() => {
    const rows = db.prepare("SELECT * FROM gdacs_repair_p37 WHERE run=? ORDER BY kind DESC,id").all(run);
    if (!rows.length) throw Error("Unknown repair receipt");
    // Validate every dependency before changing any one of them.
    for (const row of rows) {
      if (row.restored_at) continue;
      const current = row.kind === "event" ? readEvent(row.id) : doc.get(row.id);
      if (!current || digest(current) !== row.after_hash) throw Error("Stale repair receipt: " + row.id);
    }
    for (const row of rows) {
      if (row.restored_at) continue;
      const prior = JSON.parse(row.prior);
      if (row.kind === "event") {
        store.replaceEventRegionalRelevance(row.id,prior,now);
        events++;
      } else {
        updateTags(row.id,prior.tags_json,prior.raw_metadata_json);
        documents++;
      }
    }
    db.prepare("UPDATE gdacs_repair_p37 SET restored_at=? WHERE run=? AND restored_at IS NULL").run(now,run);
    // The prior release must evaluate its own rules. Do not let the new
    // classifier publish the corrected facets again on the way out.
    const queued = documents || events ? queueImpactAndTopicCorrections(db,{rollback:true}) : 0;
    if (documents || events) db.exec("DELETE FROM reader_rules WHERE revision=37");
    return {run,documents,events,queued};
  });
  function processLegacy() {
    if (apply) db.exec(`CREATE TABLE IF NOT EXISTS gdacs_repair_p37 (
      run TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, prior TEXT NOT NULL,
      after_hash TEXT NOT NULL, applied_at TEXT NOT NULL, restored_at TEXT, PRIMARY KEY(run,kind,id)) WITHOUT ROWID`);
    const record = apply && db.prepare("INSERT INTO gdacs_repair_p37 VALUES (?,?,?,?,?,?,NULL)");
    const candidates = db.prepare(`SELECT id FROM documents WHERE ${legacy} ORDER BY id`).all();
    for (const {id} of candidates) {
      const row = doc.get(id);
      const metadata = JSON.parse(row.raw_metadata_json);
      const tags = JSON.parse(row.tags_json);
      if (!tags.some(broken) && !metadata.tags?.some(broken)) continue;
      // Preserve all non-sentinel values independently, including any
      // provider fields not understood by the current adapter.
      if (apply) {
        if (metadata.tags) metadata.tags = metadata.tags.filter(tag=>!broken(tag));
        updateTags(id,JSON.stringify(tags.filter(tag=>!broken(tag))),JSON.stringify(metadata));
        record.run(run,"document",id,JSON.stringify(row),digest(doc.get(id)),now);
      }
      documents++;
    }
    const ids = db.prepare(`SELECT DISTINCT event_id FROM event_evidence WHERE supports=1
      AND document_id IN (SELECT id FROM documents WHERE ${legacy}) ORDER BY event_id`).all();
    for (const {event_id:id} of ids) {
      const current = readEvent(id);
      const supporting = current.support.map(row => ({...row,source_countries:JSON.parse(row.countries_json),
        raw_metadata:JSON.parse(row.raw_metadata_json)}));
      const planned = deriveRegionalRelevance(current,supporting,now);
      if (signature(current.relevance) === signature(planned)) continue;
      if (apply) {
        store.replaceEventRegionalRelevance(id,planned,now);
        const after = readEvent(id);
        if (signature(after.relevance) !== signature(planned)) throw Error("Evidence mismatch " + id);
        record.run(run,"event",id,JSON.stringify(current.relevance),digest(after),now);
      }
      events++;
    }
    return {run:apply && (documents || events) ? run : null,scanned:candidates.length,documents,events};
  }
  if (apply) return store.transaction(processLegacy);
  db.exec("BEGIN");
  try { return processLegacy(); } finally { db.exec("ROLLBACK"); }
}

if (import.meta.main) {
  const [action,file,run,...extra] = process.argv.slice(2);
  if (!["check","apply","restore"].includes(action) || !file || !statSync(file).isFile() ||
      (action==="restore" ? !run : run!==undefined) || extra.length) {
    throw Error("Usage: node scripts/repair-gdacs-p37.mjs check|apply|restore <existing-atlas.sqlite> [restore-run]");
  }
  const store = openAtlasStore(resolve(file),{readOnly:action==="check"});
  try {
    const result = repairGdacs(store,{apply:action==="apply",restore:run});
    console.log(JSON.stringify({action,...result}));
    // An interrupted drain resumes on the next run or via the normal worker.
    if (action==="apply") {
      let state = projectionStatus(store.db);
      while (state.remaining) state = rebuildBatch(store.db,160);
      console.log(JSON.stringify(state));
    }
  } finally { store.close(); }
}
