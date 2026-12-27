import { readerFocusScore } from "../atlasNewsroom.js";
import { readerGeo } from "./readerGeo.js";
import { readerEligible, readerCategories, unmatchedCategories } from "./readerCategories.js";
import { TOPIC_VERSION, unmatchedHeadlineTopics } from "../atlasTopics.js";
import { briefCandidatePolicy } from "../atlasBriefSelector.js";

// A compact covering projection for the reader. Article text stays in documents.
// No per-session materialization or server-local cursor state.
export function installReaderIndex(db) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='sources'").get()) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS reader_rows (
      version TEXT NOT NULL,sort_at TEXT NOT NULL,document_id TEXT NOT NULL,
      revision INTEGER NOT NULL,source_id TEXT NOT NULL,usage_context TEXT,
      categories TEXT NOT NULL,direct TEXT NOT NULL,related TEXT NOT NULL,
      event_id TEXT,focus INTEGER NOT NULL,eligible INTEGER NOT NULL,
      PRIMARY KEY(version,sort_at DESC,document_id DESC),
      FOREIGN KEY(version,document_id) REFERENCES topic_projection(version,document_id) ON DELETE CASCADE
    ) WITHOUT ROWID;
    CREATE UNIQUE INDEX IF NOT EXISTS reader_document ON reader_rows(document_id,version);
    CREATE INDEX IF NOT EXISTS reader_event ON reader_rows(event_id,version,sort_at DESC,document_id DESC);
    CREATE INDEX IF NOT EXISTS reader_event_visibility ON events(id,lifecycle,verification_status,occurred_at)
      WHERE publication_status='published';
    CREATE TABLE IF NOT EXISTS reader_state (singleton INTEGER PRIMARY KEY CHECK(singleton=1), epoch INTEGER NOT NULL);
    INSERT OR IGNORE INTO reader_state VALUES(1,0);
    CREATE TRIGGER IF NOT EXISTS reader_deleted AFTER DELETE ON reader_rows BEGIN
      UPDATE reader_state SET epoch=epoch+1;
    END;
    CREATE TRIGGER IF NOT EXISTS reader_regroup AFTER UPDATE OF event_id ON reader_rows
      WHEN NEW.event_id IS NOT OLD.event_id BEGIN UPDATE reader_state SET epoch=epoch+1; END;
    CREATE TRIGGER IF NOT EXISTS reader_source AFTER UPDATE OF enabled,name,attribution ON sources
      WHEN NEW.enabled IS NOT OLD.enabled OR NEW.name IS NOT OLD.name OR NEW.attribution IS NOT OLD.attribution BEGIN
        UPDATE reader_state SET epoch=epoch+1;
        INSERT INTO topic_changes(version,document_id)
          SELECT version,document_id FROM reader_rows WHERE source_id=NEW.id AND version IN (SELECT version FROM topic_build WHERE target=1);
    END;
    CREATE TRIGGER IF NOT EXISTS reader_location AFTER UPDATE OF location_json ON documents
      WHEN OLD.location_json IS NOT NEW.location_json BEGIN
        INSERT INTO topic_changes(version,document_id) SELECT version,NEW.id FROM topic_build WHERE target=1
          AND NOT EXISTS(SELECT 1 FROM topic_changes WHERE document_id=NEW.id AND prior IS NULL);
    END;
    CREATE TRIGGER IF NOT EXISTS reader_event_change AFTER UPDATE OF publication_status,verification_status,lifecycle,occurred_at ON events
      WHEN OLD.publication_status IS NOT NEW.publication_status OR OLD.verification_status IS NOT NEW.verification_status
        OR OLD.lifecycle IS NOT NEW.lifecycle OR OLD.occurred_at IS NOT NEW.occurred_at BEGIN
        UPDATE reader_rows SET event_id=(${mapping("reader_rows.document_id")})
          WHERE document_id IN (SELECT document_id FROM event_evidence WHERE event_id=NEW.id);
        UPDATE reader_state SET epoch=epoch+1 WHERE changes()>0;
    END;
  `);
  // This is a reader-only rule revision. Never reset the active P16 version
  // or enqueue the whole archive. Installation and the marker commit together.
  db.exec("CREATE TABLE IF NOT EXISTS reader_rules (revision INTEGER PRIMARY KEY)");
  if (db.prepare("INSERT OR IGNORE INTO reader_rules VALUES(2)").run().changes) {
    queueReaderCorrections(db);
  }
  if (db.prepare("INSERT OR IGNORE INTO reader_rules VALUES(37)").run().changes) {
    queueImpactAndTopicCorrections(db);
  }
  for (const op of ["INSERT","DELETE","UPDATE"]) {
    const event=op==="DELETE"?"OLD":"NEW";
    db.exec(`CREATE TRIGGER IF NOT EXISTS reader_place_${op} AFTER ${op} ON event_locations
      WHEN EXISTS(SELECT 1 FROM reader_rows WHERE event_id=${event}.event_id)
      BEGIN UPDATE reader_state SET epoch=epoch+1; END`);
    const ids = op==="INSERT" ? "NEW.document_id" : op==="DELETE" ? "OLD.document_id" : "OLD.document_id,NEW.document_id";
    db.exec(`CREATE TRIGGER IF NOT EXISTS reader_evidence_${op} AFTER ${op} ON event_evidence BEGIN
      UPDATE reader_rows SET event_id=(${mapping("reader_rows.document_id")}) WHERE document_id IN (${ids});
    END`);
  }
}

// Same-version correction. Revisit completed rows even during a partially
// built target. Pending old snapshots never replace the current work item.
export function queueImpactAndTopicCorrections(db, {rollback=false}={}) {
  if (!db.prepare("SELECT 1 FROM topic_build WHERE version=? AND target=1").get(TOPIC_VERSION)) return 0;
  const candidates = db.prepare(`SELECT document_id,source_id,title FROM topic_projection
    WHERE version=? AND (? OR source_id='gdacs-events' OR unknown_reason IN ('no_rule_match','insufficient_detail'))`);
  const enqueue = db.prepare(`INSERT INTO topic_changes(version,document_id)
    SELECT ?,? WHERE NOT EXISTS (SELECT 1 FROM topic_changes WHERE document_id=? AND prior IS NULL)`);
  let queued = 0;
  for (const row of candidates.iterate(TOPIC_VERSION,+rollback)) {
    if (row.source_id !== "gdacs-events" && !unmatchedHeadlineTopics(row.source_id,row.title).length
        && !unmatchedCategories(row.source_id,row.title).length) continue;
    queued += enqueue.run(TOPIC_VERSION,row.document_id,row.document_id).changes;
  }
  return queued;
}

// Also used when rehearsing rollback. Only the projection worker writes
// the derived facets. Source records and the topic history remain intact.
export function queueReaderCorrections(db) {
  return db.prepare(`INSERT INTO topic_changes(version,document_id)
    SELECT p.version,p.document_id FROM topic_projection p JOIN topic_build b USING(version)
    WHERE b.target=1 AND b.active=1 AND p.version='1.2.0'
      AND (instr(p.title,'日本武士') OR instr(p.title,'日本忍者') OR instr(p.title,'日本和服')
        OR instr(p.title,'日本動漫角色') OR instr(p.title,'日本卡通人物') OR instr(p.title,'日本扮相')
        OR instr(p.title,'市集') OR instr(p.title,'寒流'))
      AND NOT EXISTS(SELECT 1 FROM topic_changes c WHERE c.version=p.version
        AND c.document_id=p.document_id AND c.prior IS NULL)`).run().changes;
}

const mapping = id => `SELECT min(ee.event_id) FROM event_evidence ee JOIN events e ON e.id=ee.event_id
  WHERE ee.document_id=${id} AND ee.supports=1 AND e.publication_status='published'`;
const packed = list => ","+list.join(",")+",";
export const unpack = text => text.split(",").filter(Boolean);

export function readerWriter(db) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='reader_rows'").get()) return null;
  const meta=db.prepare(`SELECT location_json locationJson, s.name sourceName,s.attribution sourceAttribution
    FROM documents d JOIN sources s ON d.source_id=s.id WHERE d.id=?`);
  const insert=db.prepare(`INSERT INTO reader_rows VALUES(?,?,?,?,?,?,?,?,?,(${mapping("?")}),?,?)
    ON CONFLICT(version,sort_at,document_id) DO UPDATE SET categories=excluded.categories,
      direct=excluded.direct,related=excluded.related,focus=excluded.focus,eligible=excluded.eligible
    WHERE categories!=excluded.categories OR direct!=excluded.direct OR related!=excluded.related
      OR focus!=excluded.focus OR eligible!=excluded.eligible`);
  const advance=db.prepare("UPDATE reader_state SET epoch=epoch+1");
  return (version,id,revision,sort,doc,topics,day,existing,claims)=>{
    const input={...doc,...meta.get(id),day,claims};
    const categories=readerCategories(input,topics);
    const {directRegions,relatedRegions}=readerGeo(input);
    const result=insert.run(version,sort,id,revision,doc.sourceId,doc.usageContext,packed(categories),
      packed(directRegions),packed(relatedRegions),id,readerFocusScore(input,categories),+readerEligible(input));
    if(existing && result.changes) advance.run();
  };
}

export function readerEventGate(at,covering=false) {
  const policy=briefCandidatePolicy(null,at);
  return {sql:`(p.event_id IS NULL OR EXISTS(SELECT 1 FROM events ev ${covering?"INDEXED BY reader_event_visibility":""} WHERE ev.id=p.event_id
    AND ev.publication_status='published' AND ev.lifecycle NOT IN (SELECT value FROM json_each(?))
    AND ev.verification_status NOT IN (SELECT value FROM json_each(?))
    AND (ev.occurred_at IS NULL OR ev.occurred_at<=?)))`,
    values:[JSON.stringify(policy.exclude_lifecycles),JSON.stringify(policy.exclude_verifications),at]};
}
