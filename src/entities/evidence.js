import { createHash } from "node:crypto";

// Version bodies are never copied into the journal. The locator points at the
// retained raw fetch, when available. Re-observing A after B reuses A's digest
// but appends a new transition.
export function migrateEvidence(db, now) {
  db.exec("BEGIN IMMEDIATE");
  try {
    if (!db.prepare("SELECT 1 FROM schema_migrations WHERE version=14").get()) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS ct_evidence (
          id INTEGER PRIMARY KEY, document_id TEXT NOT NULL REFERENCES documents(id),
          source_key TEXT NOT NULL, origin_key TEXT NOT NULL, content_version TEXT NOT NULL,
          locator TEXT NOT NULL, canonical_url TEXT, published_at TEXT, observed_at TEXT,
          recorded_at TEXT NOT NULL, source_run_id TEXT, raw_fetch_id TEXT,
          rights_json TEXT NOT NULL, provenance TEXT NOT NULL,
          title_hash TEXT NOT NULL, summary_hash TEXT, raw_digest TEXT, reconstruction TEXT NOT NULL,
          UNIQUE(source_key,origin_key,content_version,locator));
        CREATE TABLE IF NOT EXISTS ct_input (
          seq INTEGER PRIMARY KEY, evidence_id INTEGER NOT NULL REFERENCES ct_evidence(id),
          document_id TEXT NOT NULL REFERENCES documents(id), recorded_at TEXT NOT NULL,
          source_id TEXT, source_run_id TEXT, raw_fetch_id TEXT,
          state TEXT NOT NULL CHECK(state IN ('pending','resolved','unresolved','superseded','macro','baseline')));
        CREATE INDEX IF NOT EXISTS ct_input_document ON ct_input(document_id,seq);
        CREATE INDEX IF NOT EXISTS ct_input_retry ON ct_input(state,seq);
        CREATE TRIGGER IF NOT EXISTS ct_input_identity BEFORE UPDATE OF seq,evidence_id,document_id,recorded_at ON ct_input
          BEGIN SELECT RAISE(ABORT,'immutable input'); END;
        CREATE TRIGGER IF NOT EXISTS ct_input_delete BEFORE DELETE ON ct_input
          BEGIN SELECT RAISE(ABORT,'immutable input'); END;
        CREATE TABLE IF NOT EXISTS ct_association (
          seq INTEGER PRIMARY KEY, input_seq INTEGER NOT NULL REFERENCES ct_input(seq),
          document_id TEXT NOT NULL, links_json TEXT NOT NULL, unresolved_json TEXT NOT NULL,
          rule_version TEXT NOT NULL, recorded_at TEXT NOT NULL, resolution_run_id TEXT,
          source_id TEXT,source_run_id TEXT,raw_fetch_id TEXT);
        CREATE INDEX IF NOT EXISTS ct_assoc_document ON ct_association(document_id,seq);
      `);
      for (const table of ["ct_evidence","ct_association"]) for (const op of ["UPDATE","DELETE"]) {
        db.exec(`CREATE TRIGGER IF NOT EXISTS ${table}_${op} BEFORE ${op} ON ${table}
          BEGIN SELECT RAISE(ABORT,'immutable evidence'); END`);
      }
      db.prepare("INSERT INTO schema_migrations VALUES(14,?)").run(now);
    }
    db.exec("COMMIT");
  } catch (error) { db.exec("ROLLBACK"); throw error; }
}

function latest(db, id) {
  return db.prepare("SELECT * FROM ct_input WHERE document_id=? ORDER BY seq DESC LIMIT 1").get(id);
}

export function capture(db, id, state, lineage = {}, signature = null) {
  const d = db.prepare(`SELECT id,source_id,external_id,canonical_url,title,summary,body_excerpt,
    content_hash,published_at,observed_at,source_run_id,raw_fetch_id,raw_metadata_json
    FROM documents WHERE id=?`).get(id);
  const rights = JSON.parse(d.raw_metadata_json)?.rights || {};
  const policy = JSON.stringify({
    usage_context: rights.usage_context, requires_unmodified_display: rights.requires_unmodified_display,
    attribution_required: rights.attribution_required, local_summary_allowed: rights.local_summary_allowed,
    rights_class: rights.rights_class, source_link_required: rights.source_link_required,
    advertising_allowed: rights.advertising_allowed, full_text_stored: rights.full_text_stored
  });
  // Never dereference the external payload inside the write transaction.
  const raw = d.raw_fetch_id && db.prepare(`SELECT payload_digest,payload_truncated,
    payload_text IS NOT NULL AS inline FROM raw_fetch_records WHERE id=? AND source_id=?`).get(d.raw_fetch_id,d.source_id);
  const reconstruction = !raw ? "NO_RAW_REFERENCE" : raw.payload_truncated ? "RAW_TRUNCATED"
    : !raw.payload_digest && !raw.inline ? "RAW_MISSING" : "RAW_UNVERIFIED";
  const digest = createHash("sha256").update(JSON.stringify([d.title,d.summary,d.body_excerpt,
    d.content_hash,d.published_at,d.canonical_url,policy])).digest("hex");
  const at = new Date().toISOString();
  const key = [d.source_id,d.external_id || id,digest,id];
  db.prepare(`INSERT INTO ct_evidence(source_key,origin_key,content_version,locator,document_id,
    canonical_url,published_at,observed_at,recorded_at,source_run_id,raw_fetch_id,rights_json,provenance,
    title_hash,summary_hash,raw_digest,reconstruction)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`).run(...key,id,d.canonical_url,
    d.published_at,d.observed_at,at,d.source_run_id,d.raw_fetch_id,policy,state === "baseline" ? "legacy_current_only" : "observed",
    createHash("sha256").update(d.title).digest("hex"),
    d.summary == null ? null : createHash("sha256").update(d.summary).digest("hex"),
    raw?.payload_digest ?? null,reconstruction);
  const evidence = db.prepare(`SELECT id FROM ct_evidence WHERE source_key=? AND origin_key=?
    AND content_version=? AND locator=?`).get(...key);
  const prev = latest(db,id);
  if (prev?.evidence_id === evidence.id) {
    if (state === "pending" && signature && ["resolved","unresolved"].includes(prev.state) &&
        db.prepare("SELECT 1 FROM ct_resolved WHERE input_seq=? AND signature=?").get(prev.seq,signature)) return true;
    if (state === "pending") db.prepare(`UPDATE ct_input SET state='pending',source_id=?,source_run_id=?,raw_fetch_id=?
      WHERE seq=?`).run(lineage.sourceId,lineage.sourceRunId,lineage.rawFetchId,prev.seq);
    return;
  }
  if (prev) db.prepare("UPDATE ct_input SET state='superseded' WHERE document_id=? AND state IN ('pending','unresolved')").run(id);
  db.prepare(`INSERT INTO ct_input(evidence_id,document_id,recorded_at,state,source_id,source_run_id,raw_fetch_id)
    VALUES(?,?,?,?,?,?,?)`).run(evidence.id,id,at,state,lineage.sourceId ?? d.source_id,
    lineage.sourceRunId ?? d.source_run_id,lineage.rawFetchId ?? d.raw_fetch_id);
}

export function preserveBaseline(db,id) {
  if (latest(db,id)) return;
  capture(db,id,"baseline");
  recordLinks(db,id,{},null);
}

export function recordLinks(db,id,lineage,run) {
  const input = latest(db,id);
  const links = JSON.stringify(db.prepare(`SELECT entity_id,role,method,confidence FROM document_entity_mentions
    WHERE document_id=? ORDER BY entity_id,role`).all(id));
  const pending = db.prepare(`SELECT normalized_text,reason,candidate_json FROM unresolved_entity_mentions
    WHERE document_id=? AND resolved_at IS NULL ORDER BY normalized_text`).all(id);
  const missing = JSON.stringify(pending.map(r => [createHash("sha256").update(r.normalized_text).digest("hex"),
    r.reason,JSON.parse(r.candidate_json).map(c => c.id).sort()]));
  const version = run ? db.prepare("SELECT version FROM entity_resolution_runs WHERE id=?").get(run).version : "legacy_unknown";
  const prev = db.prepare("SELECT * FROM ct_association WHERE document_id=? ORDER BY seq DESC LIMIT 1").get(id);
  if (prev?.input_seq !== input.seq || prev.links_json !== links || prev.unresolved_json !== missing || prev.rule_version !== version) {
    db.prepare(`INSERT INTO ct_association(input_seq,document_id,links_json,unresolved_json,rule_version,
      recorded_at,resolution_run_id,source_id,source_run_id,raw_fetch_id) VALUES(?,?,?,?,?,?,?,?,?,?)`)
      .run(input.seq,id,links,missing,version,new Date().toISOString(),run,lineage.sourceId ?? null,
        lineage.sourceRunId ?? null,lineage.rawFetchId ?? null);
  }
  if (run || pending.length) db.prepare("UPDATE ct_input SET state=? WHERE seq=?")
    .run(pending.length ? "unresolved" : "resolved",input.seq);
}
