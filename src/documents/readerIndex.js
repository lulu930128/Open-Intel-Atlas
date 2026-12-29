import { requiresEventKey, storyIdentity } from "../atlasStories.js";
import { reportAliases, reportKey, reportSet } from "./readerStories.js";
import { readerFocusScore } from "../atlasNewsroom.js";
import { readerGeo, readerPublisherCountry, companyEvidenceForTitle } from "./readerGeo.js";
import { readerEligible, readerCategories, unmatchedCategories, readerAIFacets, readerGeneralFacets } from "./readerCategories.js";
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
  // Additive reader index. Keep reader_rows compatible with older writers.
  // Repeated signatures alone need title comparison on the read path.
  db.exec(`
    CREATE TABLE IF NOT EXISTS reader_reports (
      version TEXT NOT NULL,document_id TEXT NOT NULL,signature TEXT,paired INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(version,document_id),
      FOREIGN KEY(version,document_id) REFERENCES topic_projection(version,document_id) ON DELETE CASCADE
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS reader_signature ON reader_reports(version,signature) WHERE signature IS NOT NULL;
    CREATE INDEX IF NOT EXISTS reader_pairs ON reader_reports(version,document_id,signature) WHERE paired=1;
  `);
  if (!db.prepare("PRAGMA table_info(reader_reports)").all().some(c=>c.name==="reader_evidence")) {
    db.exec("ALTER TABLE reader_reports ADD COLUMN reader_evidence TEXT");
  }
  const upgraded=readerReportSchema(db);
  if (!upgraded) {
    const columns=new Set(db.prepare("PRAGMA table_info(reader_reports)").all().map(c=>c.name));
    for (const column of ["origin","hint","event_ref"]) {
      if (!columns.has(column)) db.exec(`ALTER TABLE reader_reports ADD COLUMN ${column} TEXT`);
    }
    // An earlier candidate may already have populated signatures. Revisit
    // those decisions and bind them to the current canonical membership.
    db.exec("UPDATE reader_reports SET paired=0,signature=NULL,hint=NULL,origin=NULL");
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS reader_origin ON reader_reports(version,origin,document_id) WHERE origin IS NOT NULL;
    CREATE INDEX IF NOT EXISTS reader_origin_event ON reader_reports(version,event_ref,origin)
      WHERE event_ref IS NOT NULL;
    CREATE TRIGGER IF NOT EXISTS reader_report_attach AFTER INSERT ON reader_reports WHEN NEW.event_ref IS NULL BEGIN
      UPDATE reader_reports SET event_ref=(SELECT event_id FROM reader_rows WHERE version=NEW.version AND document_id=NEW.document_id)
        WHERE version=NEW.version AND document_id=NEW.document_id;
    END;
    CREATE TRIGGER IF NOT EXISTS reader_report_move AFTER UPDATE OF event_id ON reader_rows
      WHEN NEW.event_id IS NOT OLD.event_id BEGIN
        UPDATE reader_reports SET event_ref=NEW.event_id WHERE version=NEW.version AND document_id=NEW.document_id;
    END;
    CREATE INDEX IF NOT EXISTS reader_link_check ON reader_rows(document_id,version,revision,eligible,source_id,usage_context,event_id);
    CREATE INDEX IF NOT EXISTS reader_hint ON reader_reports(version,signature,document_id,hint) WHERE paired=1;
    CREATE TRIGGER IF NOT EXISTS reader_key_change AFTER UPDATE OF event_key,publisher_key ON documents
      WHEN OLD.event_key IS NOT NEW.event_key OR OLD.publisher_key IS NOT NEW.publisher_key BEGIN
        UPDATE reader_reports SET hint=NULL WHERE version IN (SELECT version FROM topic_build WHERE target=1)
          AND document_id=NEW.id;
        INSERT INTO topic_changes(version,document_id) SELECT version,NEW.id FROM topic_build WHERE target=1
          AND NOT EXISTS(SELECT 1 FROM topic_changes WHERE document_id=NEW.id AND prior IS NULL);
    END;
  `);
  for (const op of ["DELETE","UPDATE OF signature"]) {
    db.exec(`CREATE TRIGGER IF NOT EXISTS reader_unpair_${op.split(" ")[0]} AFTER ${op} ON reader_reports
      WHEN OLD.paired=1 BEGIN
        UPDATE reader_reports SET paired=0 WHERE version=OLD.version AND document_id IN (SELECT document_id FROM reader_reports WHERE version=OLD.version AND signature=OLD.signature)
          AND (SELECT count(*) FROM reader_reports WHERE version=OLD.version AND signature=OLD.signature)<2;
      END`);
  }
  db.exec("CREATE TABLE IF NOT EXISTS reader_rules (revision INTEGER PRIMARY KEY)");
  if (db.prepare("INSERT OR IGNORE INTO reader_rules VALUES(2)").run().changes) {
    queueReaderCorrections(db);
  }
  if (db.prepare("INSERT OR IGNORE INTO reader_rules VALUES(37)").run().changes) {
    queueImpactAndTopicCorrections(db);
  }
  // Include previously classified titles too. Reuse the target queue and
  // its pending snapshot order. A partial upgrade resumes at the same cursor.
  const installed=db.prepare("INSERT OR IGNORE INTO reader_rules VALUES(1227)").run().changes;
  if (installed || !upgraded) {
    db.prepare(`INSERT INTO topic_changes(version,document_id)
      SELECT p.version,p.document_id FROM topic_projection p JOIN topic_build b USING(version)
      WHERE b.target=1 AND p.version=? AND (? OR NOT EXISTS (
        SELECT 1 FROM reader_reports r WHERE r.version=p.version AND r.document_id=p.document_id))
      AND NOT EXISTS(SELECT 1 FROM topic_changes c WHERE c.document_id=p.document_id AND c.prior IS NULL)
      ORDER BY p.sort_at DESC,p.document_id DESC`).run(TOPIC_VERSION,+!upgraded);
  }
  db.exec(`CREATE TABLE IF NOT EXISTS reader_repair (
    revision INTEGER PRIMARY KEY,direction TEXT NOT NULL,sort_at TEXT,document_id TEXT,
    scanned INTEGER NOT NULL DEFAULT 0,revisited INTEGER NOT NULL DEFAULT 0,done INTEGER NOT NULL DEFAULT 0)`);
  const full=db.prepare("INSERT OR IGNORE INTO reader_rules VALUES(122902)").run().changes;
  if (full) {
    db.prepare(`INSERT OR REPLACE INTO reader_repair(revision,direction,done)
      VALUES(122902,'upgrade',NOT EXISTS(SELECT 1 FROM reader_rows WHERE version=?))`).run(TOPIC_VERSION);
  }
  if (db.prepare("INSERT OR IGNORE INTO reader_rules VALUES(122903)").run().changes) {
    // A fresh full pass already uses the corrected rules. On an existing
    // installation compare stored evidence and refresh only affected rows.
    db.prepare("INSERT OR REPLACE INTO reader_repair(revision,direction,done) VALUES(122903,'upgrade',?)").run(+!!full);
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

// The regular projection writer drains a bounded range only when no source
// changes are pending. Advance in the same transaction as the updates. Rows
// remain readable throughout and inserts are already written by current rules.
export function readerRepairPending(db) {
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='reader_repair'").get() &&
    !!db.prepare("SELECT 1 FROM reader_repair WHERE revision IN (122902,122903) AND direction='upgrade' AND done=0").get();
}

export function repairReaderRange(db,limit,refresh,{rollback=false}={}) {
  if (!db.isTransaction) throw new Error("Reader repair needs a transaction");
  if (rollback) {
    db.exec(`UPDATE reader_repair SET direction='rollback',sort_at=NULL,document_id=NULL,scanned=0,revisited=0,done=0
      WHERE revision=122902 AND direction='upgrade'`);
  }
  const state=rollback ? db.prepare("SELECT * FROM reader_repair WHERE revision=122902").get()
    : db.prepare("SELECT * FROM reader_repair WHERE revision IN (122902,122903) ORDER BY done,revision LIMIT 1").get();
  if (state?.direction!==(rollback?"rollback":"upgrade")) throw new Error("Unexpected reader repair state");
  if (state.done) return state;
  const rows=db.prepare(`SELECT sort_at,document_id,eligible FROM reader_rows
    WHERE version=? ${state.sort_at?"AND (sort_at,document_id)<(?,?)":""}
    ORDER BY sort_at DESC,document_id DESC LIMIT ?`)
    .all(TOPIC_VERSION,...(state.sort_at?[state.sort_at,state.document_id]:[]),limit);
  const compare=state.revision===122903 && db.prepare(`SELECT p.source_id,p.title,k.reader_evidence
    FROM topic_projection p LEFT JOIN reader_reports k USING(version,document_id)
    WHERE p.version=? AND p.document_id=?`);
  let count=0;
  for (const row of rows) {
    if (!row.eligible) continue;
    if (compare) {
      const p=compare.get(TOPIC_VERSION,row.document_id);
      const old=JSON.parse(p.reader_evidence||"{}").companyEvidence||[];
      if (!(p.source_id==="tw-mol-press" && p.title?.includes("勞動部")) &&
          JSON.stringify(old)===JSON.stringify(companyEvidenceForTitle(p.title))) continue;
    }
    refresh(row.document_id);
    count++;
  }
  const last=rows.at(-1) || state;
  const result=db.prepare(`UPDATE reader_repair SET sort_at=?,document_id=?,scanned=scanned+?,
    revisited=revisited+?,done=? WHERE revision=? RETURNING *`)
    .get(last.sort_at,last.document_id,rows.length,count,+(rows.length<limit),state.revision);
  if (rollback && result.done) db.exec("DELETE FROM reader_rules WHERE revision IN (122902,122903)");
  return result;
}

export function readerEvidence(db,version,id) {
  const publisher=db.prepare(`SELECT source_id,CASE WHEN json_valid(raw_metadata_json)
      THEN json_extract(raw_metadata_json,'$.publisher_country') END country FROM documents WHERE id=?`).get(id);
  const publisherCountry=readerPublisherCountry(publisher?.source_id,publisher?.country);
  const details=db.prepare("SELECT 1 FROM sqlite_schema WHERE name='reader_reports'").get() && db.prepare("SELECT * FROM reader_reports WHERE version=? AND document_id=?").get(version,id)?.reader_evidence;
  return {publisherCountry, categoryEvidence:[], aiLevel:null, aiEvidence:[], aiCategories:[], companyEvidence:[], ...JSON.parse(details || "{}")};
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

export function readerReportSchema(db) {
  return db.prepare("SELECT count(*) n FROM sqlite_schema WHERE name IN ('reader_link_check','reader_origin_event','reader_hint')").get().n===3;
}

export function readerWriter(db) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='reader_rows'").get()) return null;
  const meta=db.prepare(`SELECT d.event_key eventKey, location_json locationJson, s.name sourceName,s.attribution sourceAttribution
    FROM documents d JOIN sources s ON d.source_id=s.id WHERE d.id=?`);
  const insert=db.prepare(`INSERT INTO reader_rows VALUES(?,?,?,?,?,?,?,?,?,(${mapping("?")}),?,?)
    ON CONFLICT(version,sort_at,document_id) DO UPDATE SET categories=excluded.categories,
      direct=excluded.direct,related=excluded.related,focus=excluded.focus,eligible=excluded.eligible
    WHERE categories!=excluded.categories OR direct!=excluded.direct OR related!=excluded.related
      OR focus!=excluded.focus OR eligible!=excluded.eligible`);
  const link=db.prepare(`INSERT INTO reader_reports(version,document_id,signature,origin,event_ref) VALUES(?,?,?,?,(SELECT event_id FROM reader_rows WHERE version=? AND document_id=?))
    ON CONFLICT(version,document_id) DO UPDATE SET signature=excluded.signature,origin=excluded.origin,event_ref=excluded.event_ref,paired=0,hint=NULL
    WHERE signature IS NOT excluded.signature OR origin IS NOT excluded.origin OR event_ref IS NOT excluded.event_ref`);
  const evidence=db.prepare(`UPDATE reader_reports SET reader_evidence=? WHERE version=? AND document_id=?
    AND reader_evidence IS NOT ?`);
  const pair=db.prepare(`UPDATE reader_reports INDEXED BY reader_signature SET paired=1 WHERE version=? AND signature=? AND paired=0
    AND EXISTS(SELECT 1 FROM reader_reports WHERE version=? AND signature=? AND document_id<>?)`);
  // Each hint is a decision on an exact ordered set of source documents.
  // Recheck subsets and changed membership against the current snapshot.
  const members=db.prepare(`SELECT k.signature,k.document_id,d.source_id,d.publisher_key,d.title,
    d.canonical_url representative_url,d.published_at,d.summary
    FROM reader_reports k INDEXED BY reader_signature CROSS JOIN documents d ON d.id=k.document_id
    WHERE k.version=? AND k.signature=? ORDER BY d.published_at DESC,k.document_id DESC`);
  const mark=db.prepare("UPDATE reader_reports SET hint=? WHERE version=? AND document_id=?");
  const advance=db.prepare("UPDATE reader_state SET epoch=epoch+1");
  return (version,id,revision,sort,doc,topics,day,existing,claims)=>{
    const input={...doc,...meta.get(id),day,claims};
    const ai=readerAIFacets(input,topics);
    const general=readerGeneralFacets(input);
    const {categoryEvidence}=general;
    const categories=readerCategories(input,topics,ai,general);
    categories.push(...general.generalCategories);
    if (ai.aiLevel) categories.push(...ai.aiCategories,"ai_"+ai.aiLevel);
    const companyEvidence=companyEvidenceForTitle(input.title);
    const {directRegions,relatedRegions}=readerGeo({...input,companyEvidence});
    const result=insert.run(version,sort,id,revision,doc.sourceId,doc.usageContext,packed(categories),
      packed(directRegions),packed(relatedRegions),id,readerFocusScore(input,categories),+readerEligible(input));
    const origin=requiresEventKey(doc.sourceId) ? storyIdentity({id,source_id:doc.sourceId,event_key:input.eventKey}) : null;
    const signature=origin?null:reportKey(input);
    const linked=link.run(version,id,signature,origin,version,id);
    const detail=ai.aiLevel || companyEvidence.length || categoryEvidence.length ? JSON.stringify({...ai,companyEvidence,categoryEvidence}) : null;
    const changed=evidence.run(detail,version,id,detail);
    if (signature && linked.changes && pair.run(version,signature,version,signature,id).changes) {
      const rows=members.all(version,signature);
      const aliases=reportAliases(rows), set=reportSet(rows);
      for (const row of rows) {
        const anchor=aliases.get(row.document_id)??row.document_id;
        mark.run(JSON.stringify([set,anchor]),version,row.document_id);
      }
    }
    if(existing && (result.changes || linked.changes || changed.changes)) advance.run();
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
