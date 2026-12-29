import { requiresEventKey, storyIdentity } from "../atlasStories.js";
import { hazardTerms, hazardRelation } from "./readerHazard.js";
import { conflictingActions, followTerms, relatedProgress, reportAliases, reportKey, reportRelation, reportSet, revisitReport, reportTerms, semanticRelation } from "./readerStories.js";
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
  if (!semanticSchema(db)) {
    const columns=new Set(db.prepare("PRAGMA table_info(reader_reports)").all().map(c=>c.name));
    for (const key of ["cross_key","cross_kind"]) {
      if (!columns.has(key)) db.exec(`ALTER TABLE reader_reports ADD COLUMN ${key} TEXT`);
    }
    db.exec(`CREATE INDEX reader_cross ON reader_reports(version,cross_key,document_id,cross_kind)
      WHERE cross_key IS NOT NULL`);
  }
  if (!followSchema(db)) {
    const columns=new Set(db.prepare("PRAGMA table_info(reader_reports)").all().map(c=>c.name));
    for (const key of ["follow_id","follow_kind"]) {
      if (!columns.has(key)) db.exec(`ALTER TABLE reader_reports ADD COLUMN ${key} TEXT`);
    }
    db.exec(`CREATE INDEX reader_follow ON reader_reports(version,follow_id,document_id)
      WHERE follow_id IS NOT NULL;
      CREATE TRIGGER IF NOT EXISTS reader_follow_detach AFTER DELETE ON reader_reports BEGIN
        UPDATE reader_reports SET follow_id=NULL,follow_kind=NULL WHERE version=OLD.version AND follow_id=OLD.document_id;
      END;`);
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
  // Rebuilding event_evidence can briefly remove and reattach the same
  // Event. Its ID is not part of a semantic pair. Visibility and singleton
  // membership are checked against the current Event at every read.
  const reattach=!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='reader_repair'").get() ||
    !db.prepare("SELECT 1 FROM reader_rules WHERE revision=122907").get();
  if (reattach) db.exec("DROP TRIGGER IF EXISTS reader_detach_UPDATE");
  for (const op of ["DELETE","UPDATE OF signature,paired,origin"]) {
    db.exec(`CREATE TRIGGER IF NOT EXISTS reader_detach_${op.split(" ")[0]} AFTER ${op} ON reader_reports
      WHEN OLD.cross_key IS NOT NULL BEGIN
        UPDATE reader_reports SET cross_key=NULL,cross_kind=NULL WHERE version=OLD.version AND cross_key=OLD.cross_key;
        UPDATE reader_state SET epoch=epoch+1;
      END`);
  }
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
  if (db.prepare("INSERT OR IGNORE INTO reader_rules VALUES(122904)").run().changes) {
    db.prepare("INSERT OR REPLACE INTO reader_repair(revision,direction,done) VALUES(122904,'upgrade',?)").run(+!!full);
  }
  if (db.prepare("INSERT OR IGNORE INTO reader_rules VALUES(122905)").run().changes) {
    db.prepare("INSERT OR REPLACE INTO reader_repair(revision,direction,done) VALUES(122905,'upgrade',?)").run(+!!full);
  }
  if (db.prepare("INSERT OR IGNORE INTO reader_rules VALUES(122906)").run().changes) {
    db.prepare("INSERT OR REPLACE INTO reader_repair(revision,direction,done) VALUES(122906,'upgrade',?)").run(+!!full);
  }
  if (db.prepare("INSERT OR IGNORE INTO reader_rules VALUES(122907)").run().changes) {
    db.prepare("INSERT OR REPLACE INTO reader_repair(revision,direction,done) VALUES(122907,'upgrade',?)").run(+!!full);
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
    !!db.prepare("SELECT 1 FROM reader_repair WHERE revision IN (122902,122903,122904,122905,122906,122907) AND direction='upgrade' AND done=0").get();
}

export function repairReaderRange(db,limit,refresh,{rollback=false,revision=122902}={}) {
  if (!db.isTransaction) throw new Error("Reader repair needs a transaction");
  if (rollback) {
    if (![122902,122904,122905,122906].includes(revision)) throw new Error("Unknown rollback revision");
    db.prepare(`UPDATE reader_repair SET direction='rollback',sort_at=NULL,document_id=NULL,scanned=0,revisited=0,done=0
      WHERE revision=? AND direction='upgrade'`).run(revision);
  }
  const state=rollback ? db.prepare("SELECT * FROM reader_repair WHERE revision=?").get(revision)
    : db.prepare("SELECT * FROM reader_repair WHERE revision IN (122902,122903,122904,122905,122906,122907) ORDER BY done,revision LIMIT 1").get();
  if (state?.direction!==(rollback?"rollback":"upgrade")) throw new Error("Unexpected reader repair state");
  if (state.done) return state;
  const rows=db.prepare(`SELECT sort_at,document_id,eligible,event_id FROM reader_rows
    WHERE version=? ${state.sort_at?"AND (sort_at,document_id)<(?,?)":""}
    ORDER BY sort_at DESC,document_id DESC LIMIT ?`)
    .all(TOPIC_VERSION,...(state.sort_at?[state.sort_at,state.document_id]:[]),limit);
  const compare=state.revision===122903 && db.prepare(`SELECT p.source_id,p.title,k.reader_evidence
    FROM topic_projection p LEFT JOIN reader_reports k USING(version,document_id)
    WHERE p.version=? AND p.document_id=?`);
  const report=state.revision===122904 && db.prepare(`SELECT p.title,p.published_at,k.origin,k.signature
    FROM topic_projection p LEFT JOIN reader_reports k USING(version,document_id)
    WHERE p.version=? AND p.document_id=?`);
  const match=state.revision>=122905 && !rollback && reportMatcher(db);
  const undoFollow=state.revision===122906 && rollback && db.prepare(
    "UPDATE reader_reports SET follow_id=NULL,follow_kind=NULL WHERE version=? AND document_id=? AND follow_id IS NOT NULL");
  const unlink=state.revision===122905 && rollback && db.prepare(
    "UPDATE reader_reports SET cross_key=NULL,cross_kind=NULL WHERE version=? AND document_id=? AND cross_key IS NOT NULL");
  let count=0;
  for (const row of rows) {
    if (undoFollow) {
      count+=undoFollow.run(TOPIC_VERSION,row.document_id).changes;
      if (row.document_id.startsWith("doc:federal-register:") || row.document_id.startsWith("doc:yahoo-tw-")) refresh(row.document_id);
      continue;
    }
    if (unlink) {count+=unlink.run(TOPIC_VERSION,row.document_id).changes;continue;}
    if (!row.eligible) continue;
    if (match) {
      if (state.revision===122907 && !row.event_id) continue;
      if (match(row.document_id,state.revision===122906,state.revision===122907)) count++;
      continue;
    }
    if (report && !revisitReport(report.get(TOPIC_VERSION,row.document_id),rollback)) continue;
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
  if (unlink && count) db.exec("UPDATE reader_state SET epoch=epoch+1");
  if (rollback && result.done) db.exec(revision===122906 ? "DELETE FROM reader_rules WHERE revision=122906" : revision===122905 ? "DELETE FROM reader_rules WHERE revision=122905" : revision===122904 ?
    "DELETE FROM reader_rules WHERE revision=122904" :
    "DELETE FROM reader_rules WHERE revision IN (122902,122903,122904,122905,122906,122907)");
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

export const officialReaderSource=id=>id==="federal-register" || requiresEventKey(id);
export const readerOrigin=row=>row.source_id==="federal-register" ?
  row.event_key?.trim() || row.id : storyIdentity(row);
export function followSchema(db) {
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='reader_follow'").get();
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
  // A recurrent incident key may span years. Avoid rewriting its entire
  // history for each arrival. The exact-set check falls back to visible rows.
  const large=db.prepare(`SELECT 1 FROM reader_reports INDEXED BY reader_signature
    WHERE version=? AND signature=? LIMIT 1 OFFSET 128`);
  const mark=db.prepare("UPDATE reader_reports SET hint=? WHERE version=? AND document_id=?");
  const advance=db.prepare("UPDATE reader_state SET epoch=epoch+1");
  const match=followSchema(db) && reportMatcher(db);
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
    const origin=officialReaderSource(doc.sourceId) ? readerOrigin({id,source_id:doc.sourceId,event_key:input.eventKey}) : null;
    const signature=origin?null:reportKey(input);
    const linked=link.run(version,id,signature,origin,version,id);
    const detail=ai.aiLevel || companyEvidence.length || categoryEvidence.length ? JSON.stringify({...ai,companyEvidence,categoryEvidence}) : null;
    const changed=evidence.run(detail,version,id,detail);
    if (signature && linked.changes && pair.run(version,signature,version,signature,id).changes &&
        !large.get(version,signature)) {
      const rows=members.all(version,signature);
      const aliases=reportAliases(rows), set=reportSet(rows);
      const groups=Map.groupBy(rows,row=>aliases.get(row.document_id)??row.document_id);
      for (const [anchor,group] of groups) {
        const hint=JSON.stringify(signature.startsWith("11:") ?
          [set,anchor,122904,reportRelation(group)] : [set,anchor]);
        for (const row of group) mark.run(hint,version,row.document_id);
      }
    }
    if (match && version===TOPIC_VERSION && linked.changes && (articleTypes.has(doc.documentType) || doc.sourceId==="tw-ncdr-active-cap-alerts")) match(id);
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

// The inverted index is a bounded writer scratch structure. Only verified
// edges persist, on the original report projection. Reopening a day reads
// that day via the Reader time key. No Reader request builds postings.
const windows=new WeakMap();
const dayMs=86400000;
export function semanticSchema(db) {
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='reader_cross'").get();
}
const articleTypes=new Set(["news","government_notice","official_statement"]);
function eligibleReport(row) {
  return row && row.eligible && !row.origin && !row.paired && row.published_at &&
    articleTypes.has(row.document_type) && !/^(?:twse-material-info|tpex-material-info|sec-|nws-|tw-ncdr-|yahoo-..-stock-news)/.test(row.source_id);
}

function reportMatcher(db) {
  if (windows.has(db)) return windows.get(db);
  const days=new Map();
  const read=db.prepare(`SELECT d.id document_id,d.source_id,d.publisher_key,d.document_type,d.title,d.summary,
    d.published_at,d.observed_at,d.event_key,d.external_id,d.raw_metadata_json,
    d.canonical_url representative_url,p.eligible,k.paired,k.origin,k.cross_key,k.follow_id,k.signature,k.hint
    FROM reader_rows p INDEXED BY reader_document CROSS JOIN documents d ON d.id=p.document_id
    CROSS JOIN reader_reports k ON k.document_id=p.document_id AND k.version=p.version WHERE p.version=? AND p.document_id=?`);
  const range=db.prepare(`SELECT d.id document_id,d.title,d.source_id,d.document_type,d.published_at,d.observed_at,d.event_key,d.external_id,d.summary,
    CASE WHEN d.source_id='tw-ncdr-active-cap-alerts' THEN d.raw_metadata_json END raw_metadata_json,p.eligible,k.origin,k.paired
    FROM reader_rows p CROSS JOIN reader_reports k USING(version,document_id)
    CROSS JOIN documents d ON d.id=p.document_id
    WHERE p.version=? AND p.sort_at>=? AND p.sort_at<? AND p.eligible=1 AND (k.origin IS NULL OR p.source_id='tw-ncdr-active-cap-alerts')`);
  const save=db.prepare("UPDATE reader_reports SET cross_key=?,cross_kind=? WHERE version=? AND document_id=?");
  const advance=db.prepare("UPDATE reader_state SET epoch=epoch+1");
  const clockPeer=db.prepare(`SELECT 1 FROM reader_reports k INDEXED BY reader_signature
    CROSS JOIN documents d ON d.id=k.document_id WHERE k.version=? AND k.signature=? AND k.document_id<>?
      AND d.published_at=? AND d.summary IS NOT NULL LIMIT 1`);
  const dropHint=db.prepare("UPDATE reader_reports SET hint=NULL WHERE version=? AND document_id=? AND hint IS NOT NULL");
  const follow=db.prepare("UPDATE reader_reports SET follow_id=?,follow_kind=? WHERE version=? AND document_id=? AND follow_id IS NULL");
  const federal=db.prepare("UPDATE reader_reports SET origin=?,signature=NULL,hint=NULL,paired=0 WHERE version=? AND document_id=? AND origin IS NULL");
  const split=db.prepare("UPDATE reader_reports SET cross_key=NULL,cross_kind=NULL WHERE version=? AND cross_key=?");
  const partner=db.prepare("SELECT document_id FROM reader_reports WHERE version=? AND cross_key=? AND document_id<>?");
  const edgeTerms=row=>[...followTerms(row),...hazardTerms(row)];
  const add=(index,id,terms)=>{
    for (const term of terms) {
      if (!index.has(term)) index.set(term,new Set());
      const posting=index.get(term);
      if (posting.size<=32) posting.add(id);
    }
  };
  function load(day) {
    const index=days.get(day)??new Map();
    if (!days.has(day)) {
      const iso=n=>new Date(n*dayMs).toISOString();
      for (const row of range.iterate(TOPIC_VERSION,iso(day),iso(day+1))) {
        if (eligibleReport(row)) add(index,row.document_id,reportTerms(row));
        add(index,row.document_id,edgeTerms(row));
      }
    }
    days.delete(day);days.set(day,index);
    if (days.size>4) days.delete(days.keys().next().value);
    return index;
  }
  function match(id,repair=false,reattachOnly=false) {
    const row=read.get(TOPIC_VERSION,id);
    if (!row?.eligible || !row.published_at) return false;
    if (reattachOnly && (!eligibleReport(row) || row.cross_key)) return false;
    if (row.source_id==="federal-register") {
      if (!federal.run(readerOrigin({...row,id}),TOPIC_VERSION,id).changes) return false;
      advance.run();
      return true;
    }
    let changed=false;
    if (repair && row.cross_key) {
      const other=partner.get(TOPIC_VERSION,row.cross_key,id);
      if (other && conflictingActions(row,read.get(TOPIC_VERSION,other.document_id))) {
        split.run(TOPIC_VERSION,row.cross_key);
        advance.run();
        changed=true;
      }
    }
    if (row.paired && !row.summary && row.document_type==="news" && !row.origin &&
        (repair && row.source_id.startsWith("yahoo-tw-") && row.hint &&
         clockPeer.get(TOPIC_VERSION,row.signature,id,row.published_at) ||
         !repair && row.title.match(/[a-z]{3,}/ig)?.length>=7 && URL.parse(row.representative_url)?.pathname.includes("-"))) {
      if (dropHint.run(TOPIC_VERSION,id).changes) {advance.run();changed=true;}
    }
    const ordinary=!repair && eligibleReport(row) && !row.cross_key;
    const terms=[...(ordinary?reportTerms(row):[]),...(reattachOnly?[]:edgeTerms(row))];
    if (!terms.length) return changed;
    const day=Math.floor(Date.parse(row.published_at)/dayMs);
    if (!Number.isFinite(day)) return false;
    const center=load(day);
    add(center,id,terms);

    const near=[load(day-1),center,load(day+1)], candidates=new Map();
    for (const term of terms) {
      const lists=near.map(index=>index.get(term)).filter(Boolean);
      if (lists.reduce((n,list)=>n+list.size,0)>32) continue;
      for (const posting of lists) for (const peer of posting) {
        if (peer===id) continue;
        if (!candidates.has(peer)) candidates.set(peer,[]);
        candidates.get(peer).push(term);
      }
    }
    // Re-read both documents, never trust cached text or a stale posting.
    // Require reciprocal exclusive evidence; avoid transitive A-B-C joins.
    const ranked=[...candidates].filter(([,keys])=>keys.length>=3 || keys.some(k=>k.startsWith("h:") || /^f:[a-z]{5,}$/.test(k)) ||
      (keys.length===2 && keys.every(k=>k.startsWith("x:"))))
      .sort(([a,x],[b,y])=>y.length-x.length || a.localeCompare(b));
    // Keep directional links separate from the card alias map. Follow
    // just one evidence edge, never the entire chain of subsequent stories.
    for (const [peer,shared] of ranked) {
      const hazard=shared.some(k=>k.startsWith("h:"));
      if (!hazard && !shared.some(k=>/^f:[a-z]{5,}$/.test(k)) && shared.filter(k=>k.startsWith("f:")).length<3) continue;
      const other=read.get(TOPIC_VERSION,peer);
      if (!other?.eligible || !other.published_at) continue;
      const relation=hazard ? hazardRelation(row,other) :
        (relatedProgress(row,other,shared) ? "progression":null);
      if (!relation) continue;
      const alert=r=>r.source_id==="tw-ncdr-active-cap-alerts";
      const newer=alert(row)!==alert(other) ? !alert(row) : row.published_at>other.published_at;
      if (follow.run(newer?peer:id,relation,TOPIC_VERSION,newer?id:peer).changes) changed=true;
    }
    if (!ordinary) return changed;
    for (const [peer,shared] of ranked) {
      if (shared.every(k=>k.startsWith("f:") || k.startsWith("h:"))) continue;
      const other=read.get(TOPIC_VERSION,peer);
      if (!eligibleReport(other) || other.cross_key) continue;
      const kind=semanticRelation(row,other,shared);
      if (!kind) continue;
      const key="122905:"+[id,peer].sort()[0];
      save.run(key,kind,TOPIC_VERSION,id);
      save.run(key,kind,TOPIC_VERSION,peer);
      advance.run();
      return true;
    }
    return changed;
  }
  windows.set(db,match);
  return match;
}
