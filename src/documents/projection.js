import { installReaderIndex, readerWriter, readerRepairPending, repairReaderRange } from "./readerIndex.js";
import { classifyTopics, TOPIC_VERSION } from "../atlasClassification.js";

// The legacy domain/promotion projection remains authoritative for its consumers.
// This projection owns no document timestamps, event lifecycle or raw content.
const projectionColumns = `
  version TEXT NOT NULL, document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL, sort_at TEXT NOT NULL, classified_at TEXT NOT NULL,
  topics_json TEXT NOT NULL, objects_json TEXT NOT NULL, claims_json TEXT NOT NULL,
  unknown_reason TEXT, raw_fetch_id TEXT, source_run_id TEXT, title TEXT NOT NULL, url TEXT,
  source_id TEXT NOT NULL, published_at TEXT, observed_at TEXT, content_hash TEXT NOT NULL, revision_hash TEXT,
  usage_context TEXT, language TEXT NOT NULL`;

// Only the subset of metadata actually consumed by the rules invalidates the
// projection. Refreshing last_seen_at or attaching another ticker is a no-op.
function inputs(alias) {
  const meta = (name) => `CASE WHEN json_valid(${alias}.raw_metadata_json)
    THEN json_extract(${alias}.raw_metadata_json,'$.${name}') END`;
  return {
    title: `${alias}.title`, summary: `${alias}.summary`, excerpt: `${alias}.body_excerpt`,
    url: `${alias}.canonical_url`, sourceId: `${alias}.source_id`, publishedAt: `${alias}.published_at`,
    language: `${alias}.language`, firstSeenAt: `${alias}.first_seen_at`, tagsJson: `${alias}.tags_json`,
    eventTypeCandidate: `${alias}.event_type_candidate`, documentType: `${alias}.document_type`,
    hazardCode: meta("event_type"), filingForm: meta("filing.form"), form: meta("form"),
    noticeType: meta("document_type"), clause: meta("clause"),
    contentHash: `${alias}.content_hash`, revisionHash: meta("revision_hash"),
    providerStatus: meta("provider_status"), withdrawn: meta("withdrawn"),
    claimsJson: meta("claims"), product: meta("product"),
    evidenceKind: meta("evidence_kind"), originalUrl: meta("original_url"),
    usageContext: meta("rights.usage_context"),
    reportedAnnouncementAt: meta("reported_announcement_at"), timePrecision: meta("time_precision"),
    publicationDay: meta("publication_day"), affectedCountriesJson: meta("affected_countries"),
    rightsJson: meta("rights"), unchanged: meta("weekly_refresh_unchanged")
  };
}

function snapshot(alias) {
  return { ...inputs(alias), observedAt: `${alias}.observed_at`,
    rawFetchId: `${alias}.raw_fetch_id`, sourceRunId: `${alias}.source_run_id` };
}

const changed = Object.entries(inputs("OLD")).map(([key, value]) =>
  `${value} IS NOT ${inputs("NEW")[key]}`).join(" OR ");
const oldSnapshot = Object.entries(snapshot("OLD")).map(([key, value]) => `'${key}',${value}`).join(",");
const current = Object.entries(snapshot("d")).map(([key, value]) => `${value} AS ${key}`).join(",");

function transaction(db, operation) {
  const nested = db.isTransaction;
  db.exec(nested ? "SAVEPOINT topic_rebuild" : "BEGIN IMMEDIATE");
  try {
    const result = operation();
    db.exec(nested ? "RELEASE topic_rebuild" : "COMMIT");
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec(nested ? "ROLLBACK TO topic_rebuild; RELEASE topic_rebuild" : "ROLLBACK");
    throw error;
  }
}

export function installProjection(db, version = TOPIC_VERSION) {
  if (typeof version !== "string" || !version.trim()) throw new Error("Missing topic version");
  return transaction(db, () => {
    // Schema 16 already has this trigger. Refresh it atomically when its
    // input set changes, without touching pending snapshots on a restart.
    const trigger = db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='topic_changed'").get();
    if (trigger && !trigger.sql.includes(changed)) db.exec("DROP TRIGGER topic_changed");
    db.exec(`
      CREATE TABLE IF NOT EXISTS topic_build (
        version TEXT PRIMARY KEY, active INTEGER NOT NULL DEFAULT 0, target INTEGER NOT NULL DEFAULT 0,
        started_at TEXT NOT NULL, activated_at TEXT, baseline INTEGER NOT NULL DEFAULT 0,
        watermark INTEGER NOT NULL DEFAULT 0, cursor INTEGER NOT NULL DEFAULT 0,
        processed INTEGER NOT NULL DEFAULT 0, errors INTEGER NOT NULL DEFAULT 0, last_error TEXT);
      CREATE TABLE IF NOT EXISTS topic_changes (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, version TEXT NOT NULL,
        document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE, prior TEXT);
      CREATE INDEX IF NOT EXISTS topic_pending ON topic_changes(version,seq);
      CREATE INDEX IF NOT EXISTS topic_dirty ON topic_changes(document_id);
      CREATE TABLE IF NOT EXISTS topic_projection (
        ${projectionColumns}, PRIMARY KEY(version,document_id)) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS topic_sort ON topic_projection(version,sort_at DESC,document_id DESC);
      CREATE TABLE IF NOT EXISTS topic_history (
        ${projectionColumns}, PRIMARY KEY(version,document_id,revision)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS topic_links (
        version TEXT NOT NULL, document_id TEXT NOT NULL, topic_id TEXT NOT NULL,
        PRIMARY KEY(version,document_id,topic_id),
        FOREIGN KEY(version,document_id) REFERENCES topic_projection(version,document_id) ON DELETE CASCADE
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS topic_by_id ON topic_links(version,topic_id,document_id);
      CREATE TABLE IF NOT EXISTS object_links (
        version TEXT NOT NULL, document_id TEXT NOT NULL, object_id TEXT NOT NULL,
        PRIMARY KEY(version,document_id,object_id),
        FOREIGN KEY(version,document_id) REFERENCES topic_projection(version,document_id) ON DELETE CASCADE
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS object_by_id ON object_links(version,object_id,document_id);
      CREATE TABLE IF NOT EXISTS claim_links (
        version TEXT NOT NULL, document_id TEXT NOT NULL, ordinal INTEGER NOT NULL,
        type TEXT NOT NULL, status TEXT NOT NULL, effective_from TEXT, effective_to TEXT,
        PRIMARY KEY(version,document_id,ordinal),
        FOREIGN KEY(version,document_id) REFERENCES topic_projection(version,document_id) ON DELETE CASCADE
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS claims_by_type ON claim_links(version,type,status,document_id);
      CREATE INDEX IF NOT EXISTS claims_by_status ON claim_links(version,status,effective_to,document_id);
      CREATE TRIGGER IF NOT EXISTS topic_new AFTER INSERT ON documents BEGIN
        INSERT INTO topic_changes(version,document_id) SELECT version,NEW.id FROM topic_build WHERE target=1;
      END;
      CREATE TRIGGER IF NOT EXISTS topic_changed AFTER UPDATE OF title,summary,body_excerpt,language,
        document_type,event_type_candidate,
        canonical_url,source_id,published_at,first_seen_at,tags_json,content_hash,raw_metadata_json ON documents
        WHEN ${changed} BEGIN
        -- If another revision arrives before the worker reads this row, retain
        -- just its old inputs until classified. No excerpt or body in history.
        UPDATE topic_changes SET prior=json_object(${oldSnapshot}) WHERE document_id=OLD.id AND prior IS NULL;
        INSERT INTO topic_changes(version,document_id) SELECT version,NEW.id FROM topic_build WHERE target=1;
      END;
    `);
    installReaderIndex(db);
    if (!db.prepare("SELECT 1 FROM topic_build WHERE target=1 AND version=?").get(version)) {
      db.exec("UPDATE topic_build SET target=0 WHERE target=1");
      // Hand off pending snapshots in sequence, including multiple edits that
      // have not yet reached the previous worker. Keep the old projection live.
      db.prepare("UPDATE topic_changes SET version=? WHERE version<>?").run(version, version);
      // Physical order improves subsequent batch locality. Unary plus allows
      // SQLite to sort the covering ID index instead of scanning article bodies.
      db.prepare(`INSERT INTO topic_changes(version,document_id)
        SELECT ?,d.id FROM documents d WHERE NOT EXISTS (
          SELECT 1 FROM topic_changes c WHERE c.document_id=d.id AND c.prior IS NULL
        ) ORDER BY +d.rowid`).run(version);
      // A rollback reuses the version's projection, history and diagnostic
      // counters. Only the work snapshot changes. A same-version restart
      // bypasses this branch entirely and resumes the original checkpoint.
      const { baseline, watermark } = db.prepare(`SELECT count(*) AS baseline,
        coalesce(max(seq),0) AS watermark FROM topic_changes WHERE prior IS NULL`).get();
      db.prepare(`INSERT INTO topic_build(version,target,started_at,baseline,watermark)
        VALUES (?,1,?,?,?) ON CONFLICT(version) DO UPDATE SET
        target=1, started_at=excluded.started_at, baseline=excluded.baseline, watermark=excluded.watermark,
        processed=(SELECT count(*) FROM topic_projection WHERE version=excluded.version)`)
        .run(version, new Date().toISOString(), baseline, watermark);
      if (!baseline) activate(db);
    }
    return projectionStatus(db);
  });
}

function activate(db) {
  db.exec("UPDATE topic_build SET active=0 WHERE active=1");
  db.prepare("UPDATE topic_build SET active=1,activated_at=? WHERE target=1").run(new Date().toISOString());
}

export function projectionStatus(db) {
  // installProjection transfers all outstanding work to the sole target.
  // An unfiltered COUNT lets SQLite count b-tree entries without stepping
  // through every queued document on each progress check.
  const row = db.prepare(`SELECT version, active AS ready, processed, cursor, baseline, watermark,
    started_at AS startedAt, activated_at AS activatedAt, errors, last_error AS lastError,
    (SELECT version FROM topic_build WHERE active=1) AS activeVersion,
    (SELECT count(*) FROM topic_changes) AS remaining
    FROM topic_build WHERE target=1`).get();
  return { ...row, ready: Boolean(row.ready) };
}

export function catalogObjects(db, version, usage) {
  if (!version) return [];
  // Walk the object_by_id covering index. Look up just the first permitted
  // document for each ID, never a label from a restricted article.
  const rows = db.prepare(`SELECT ids.object_id, (
      SELECT p.objects_json FROM object_links l CROSS JOIN topic_projection p
      WHERE l.version=ids.version AND l.object_id=ids.object_id
        AND p.version=l.version AND p.document_id=l.document_id
        AND (p.usage_context IS NULL OR p.usage_context=?)
      ORDER BY l.document_id LIMIT 1
    ) AS objects_json
    FROM (SELECT DISTINCT version,object_id FROM object_links WHERE version=?) ids`);
  const objects = [];
  for (const row of rows.iterate(usage, version)) {
    if (!row.objects_json) continue;
    const object = JSON.parse(row.objects_json).find(o => o.id === row.object_id);
    if (object) objects.push(object);
  }
  return objects.sort((a,b) => a.id.localeCompare(b.id));
}

function statements(db) {
  return {
    reader: readerWriter(db),
    previous: db.prepare("SELECT * FROM topic_projection WHERE version=? AND document_id=?"),
    archive: db.prepare(`INSERT INTO topic_history SELECT * FROM topic_projection WHERE version=? AND document_id=?`),
    remove: db.prepare("DELETE FROM topic_projection WHERE version=? AND document_id=?"),
    insert: db.prepare(`INSERT INTO topic_projection (version,document_id,revision,sort_at,classified_at,
      topics_json,objects_json,claims_json,unknown_reason,raw_fetch_id,source_run_id,
      title,url,source_id,published_at,observed_at,content_hash,revision_hash,usage_context,language)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`),
    topic: db.prepare("INSERT INTO topic_links VALUES(?,?,?)"),
    object: db.prepare("INSERT INTO object_links VALUES(?,?,?)"),
    claim: db.prepare("INSERT INTO claim_links VALUES(?,?,?,?,?,?,?)")
  };
}

// The source owns its precision. A calendar day or an unzoned clock is not
// an instant, and a reported announcement is not a publication or occurrence.
export function reportedAnnouncementInstant(value, precision) {
  if (typeof value !== "string" || (precision != null && !["minute","second","millisecond"].includes(precision))) return null;
  const match = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/.exec(value);
  if (!match) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms) || !new Date(match[1]).toISOString().startsWith(match[1])) return null;
  return new Date(ms).toISOString();
}

export function publicationDay(value, precision) {
  if (precision !== "day" || typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value) ? value : null;
}

// Read-only audit and rebuild share inputs. Never fill a pending old snapshot
// with a later revision's metadata.
export function* projectionInputs(db) {
  yield* db.prepare(`SELECT d.id AS document_id,${current} FROM documents d ORDER BY d.rowid`).iterate();
}

// Point reads in an existing read transaction reuse the exact rebuild columns.
export function projectionInputReader(db) {
  const byId = db.prepare(`SELECT ${current} FROM documents d WHERE d.id=?`);
  return id => byId.get(id);
}

export function classifyProjectionInput(doc) {
  function asList(value) {
    if (typeof value === "string") {
      try { value = JSON.parse(value); } catch { return []; }
    }
    return Array.isArray(value) ? value : [];
  }
  return classifyTopics({
    ...doc, tags: asList(doc.tagsJson), claims: asList(doc.claimsJson)
  });
}

function project(sql, row, at, version) {
  const doc = row.prior ? JSON.parse(row.prior) : row;
  // Pre-1.2 builds sorted undated records by intake. A day boundary is
  // only an ordering key. Keep published_at null for date-only records.
  const day = !/^1\.[01]\./.test(version) && publicationDay(doc.publicationDay, doc.timePrecision);
  const { topics, objects, claims, unknownReason } = classifyProjectionInput(doc);
  const key = [version, row.document_id];
  const previous = sql.previous.get(...key);
  const evidence = {
    sort_at: doc.publishedAt || (version !== "1.0.0" &&
      reportedAnnouncementInstant(doc.reportedAnnouncementAt, doc.timePrecision)) ||
      (day && day + "T00:00:00.000Z") || doc.firstSeenAt,
    topics_json: JSON.stringify(topics),
    objects_json: JSON.stringify(objects), claims_json: JSON.stringify(claims), unknown_reason: unknownReason ?? null,
    title: doc.title, url: doc.url, source_id: doc.sourceId, published_at: doc.publishedAt,
    content_hash: doc.contentHash, revision_hash: doc.revisionHash, usage_context: doc.usageContext, language: doc.language
  };
  if (previous) {
    // Revisiting a version does not turn an unchanged poll into a revision.
    if (Object.keys(evidence).every(k => evidence[k] === previous[k])) {
      if (version===TOPIC_VERSION) sql.reader?.(...key,previous.revision,evidence.sort_at,doc,topics,day,true,claims);
      return 0;
    }
    sql.archive.run(...key);
    sql.remove.run(...key); // cascading removal of prior search links
  }
  sql.insert.run(...key, row.seq, evidence.sort_at, at, evidence.topics_json,
    evidence.objects_json, evidence.claims_json, evidence.unknown_reason, doc.rawFetchId, doc.sourceRunId,
    doc.title, doc.url, doc.sourceId, doc.publishedAt, doc.observedAt, doc.contentHash,
    doc.revisionHash, doc.usageContext, doc.language);
  if (version===TOPIC_VERSION) sql.reader?.(...key,row.seq,evidence.sort_at,doc,topics,day,false,claims);
  for (const id of new Set(topics.map((t) => t.id))) sql.topic.run(...key, id);
  for (const id of new Set(objects.map((o) => o.id))) sql.object.run(...key, id);
  claims.forEach((claim, index) => sql.claim.run(...key, index, claim.type, claim.status,
    claim.startAt ?? null, claim.endAt ?? null));
  return previous ? 0 : 1;
}

// Bulk work revisits the same B-tree pages across adjacent transactions.
// Bound the writer cache and coalesce checkpoints only while building.
// Each batch still commits atomically, with the same durability settings.
export function projectionBudget(db) {
  const bulk = db.prepare("SELECT 1 FROM topic_build WHERE target=1 AND active=0").get();
  if (!bulk) return ()=>{};
  const {cache_size:cache} = db.prepare("PRAGMA cache_size").get();
  const {wal_autocheckpoint:pages} = db.prepare("PRAGMA wal_autocheckpoint").get();
  db.exec("PRAGMA cache_size=-196608; PRAGMA wal_autocheckpoint=8192");
  let restored=false;
  return state=>{
    if (!state.ready || restored) return;
    db.exec(`PRAGMA cache_size=${cache}; PRAGMA wal_autocheckpoint=${pages}`);
    restored=true;
  };
}

// Same-version repair never changes document revisions or canonical topics.
// Rollback uses the previously approved writer under an exclusive offline owner.
export function repairAiReaderBatch(db,limit=160,previousWriter=null,revision=122902) {
  if (!Number.isInteger(limit) || limit<1 || limit>2000) throw new RangeError("Invalid reader batch size");
  return transaction(db,()=>{
    if (db.prepare("SELECT 1 FROM topic_changes LIMIT 1").get() ||
        !db.prepare("SELECT 1 FROM topic_build WHERE target=1 AND active=1 AND version=?").get(TOPIC_VERSION))
      throw new Error("Drain primary projection before reader repair");
    const read=projectionInputReader(db);
    const row=db.prepare("SELECT revision,sort_at,topics_json,claims_json FROM topic_projection WHERE version=? AND document_id=?");
    const write=(previousWriter || readerWriter)(db);
    // Clear before invoking the old writer: pre-AI versions have no evidence,
    // while the AI release reconstructs its own evidence in this transaction.
    const clear=previousWriter && db.prepare("UPDATE reader_reports SET reader_evidence=NULL WHERE version=? AND document_id=? AND reader_evidence IS NOT NULL");
    return repairReaderRange(db,limit,id=>{
      const doc=read(id),p=row.get(TOPIC_VERSION,id);
      clear?.run(TOPIC_VERSION,id);
      write(TOPIC_VERSION,id,p.revision,p.sort_at,doc,JSON.parse(p.topics_json),
        publicationDay(doc.publicationDay,doc.timePrecision),true,JSON.parse(p.claims_json));
    },{rollback:!!previousWriter,revision});
  });
}

export function rebuildBatch(db, limit = 200, version = TOPIC_VERSION) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 2000) throw new RangeError("Invalid topic batch size");
  const status = db.prepare(`SELECT version,active,EXISTS(SELECT 1 FROM topic_changes) AS pending
    FROM topic_build WHERE target=1`).get();
  if (status.version !== version) throw new Error("Topic rule version does not match migration");
  if (!status.pending && status.active) {
    if (version===TOPIC_VERSION && readerRepairPending(db)) {
      repairAiReaderBatch(db,limit);
      return {...projectionStatus(db),readerRepairPending:readerRepairPending(db)};
    }
    return projectionStatus(db);
  }
  let seq;
  try {
    return transaction(db, () => {
      const rows = db.prepare(`SELECT c.seq,c.document_id,c.prior,${current}
        FROM topic_changes c JOIN documents d ON d.id=c.document_id
        WHERE c.version=? ORDER BY c.seq LIMIT ?`).all(version, limit);
      const sql = statements(db);
      const now = new Date().toISOString();
      let count = 0;
      for (const row of rows) {
        seq = row.seq;
        count += project(sql, row, now, version);
      }
      if (rows.length) {
        db.prepare("DELETE FROM topic_changes WHERE version=? AND seq<=?").run(version, seq);
        db.prepare("UPDATE topic_build SET processed=processed+?, cursor=?, last_error=NULL WHERE version=?")
          .run(count, seq, version);
      }
      const result = projectionStatus(db);
      if (!result.ready && !result.remaining) {
        activate(db);
        return projectionStatus(db);
      }
      if (!result.remaining && version===TOPIC_VERSION && readerRepairPending(db)) result.readerRepairPending=true;
      return result;
    });
  } catch (error) {
    // No cursor advance on failure. Keep article content out of diagnostics.
    db.prepare("UPDATE topic_build SET errors=errors+1,last_error=? WHERE version=?")
      .run(`BATCH_FAILED:${seq ?? "unknown"}`, version);
    throw error;
  }
}
