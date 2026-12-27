// V15 is reader-first. Only the collection owner consumes work after explicit activation.
export function migrateTracking(db,now) {
  if (db.prepare("SELECT 1 FROM schema_migrations WHERE version=15").get()) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS ct_control (
        id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL DEFAULT 0,
        started_at TEXT, watermark INTEGER, completed_at TEXT, last_error TEXT, last_attempt TEXT);
      INSERT OR IGNORE INTO ct_control(id) VALUES(1);
      CREATE TABLE IF NOT EXISTS ct_scope (
        pos INTEGER PRIMARY KEY, document_id TEXT UNIQUE NOT NULL, source_id TEXT NOT NULL, published_at TEXT,
        association INTEGER REFERENCES ct_association(seq), disposition TEXT, reason TEXT);
      CREATE INDEX IF NOT EXISTS ct_remaining ON ct_scope(pos) WHERE disposition IS NULL;
      CREATE INDEX IF NOT EXISTS ct_scope_association ON ct_scope(association);
      CREATE TABLE IF NOT EXISTS ct_work (
        association INTEGER PRIMARY KEY REFERENCES ct_association(seq), disposition TEXT, reason TEXT,
        rule TEXT, recorded_at TEXT, attempt INTEGER NOT NULL DEFAULT 0, retry_at TEXT);
      CREATE INDEX IF NOT EXISTS ct_work_pending ON ct_work(association) WHERE disposition IS NULL;
      CREATE TRIGGER IF NOT EXISTS ct_enqueue AFTER INSERT ON ct_association BEGIN
        INSERT INTO ct_work(association) VALUES(NEW.seq);
      END;
      INSERT OR IGNORE INTO ct_work(association) SELECT seq FROM ct_association;
      CREATE TABLE IF NOT EXISTS ct_listing (
        seq INTEGER PRIMARY KEY, company_id TEXT NOT NULL, security_id TEXT NOT NULL, exchange TEXT NOT NULL,
        symbol TEXT NOT NULL, industry TEXT, active INTEGER NOT NULL, recorded_at TEXT NOT NULL,
        valid_from TEXT, valid_to TEXT);
      CREATE INDEX IF NOT EXISTS ct_listing_key ON ct_listing(exchange,symbol,recorded_at,seq);
      CREATE INDEX IF NOT EXISTS ct_listing_owner ON ct_listing(company_id,security_id,seq);
      CREATE TABLE IF NOT EXISTS ct_item (
        id TEXT PRIMARY KEY, company_id TEXT NOT NULL, project_key TEXT NOT NULL, milestone TEXT NOT NULL,
        kind TEXT NOT NULL, securities TEXT NOT NULL, created_at TEXT NOT NULL,
        UNIQUE(company_id,project_key,milestone,kind));
      CREATE INDEX IF NOT EXISTS ct_company ON ct_item(company_id,created_at,id);
      CREATE TABLE IF NOT EXISTS ct_revision (
        id INTEGER PRIMARY KEY, item_id TEXT NOT NULL REFERENCES ct_item(id), revision INTEGER NOT NULL,
        previous INTEGER, baseline INTEGER NOT NULL DEFAULT 1, recorded_at TEXT NOT NULL, state TEXT NOT NULL,
        review TEXT NOT NULL, reason TEXT NOT NULL, target TEXT, actual TEXT, rule TEXT NOT NULL,
        evidence_id INTEGER NOT NULL REFERENCES ct_evidence(id), association INTEGER NOT NULL REFERENCES ct_association(seq),
        details TEXT NOT NULL, next_check_at TEXT, UNIQUE(item_id,revision), FOREIGN KEY(item_id,previous) REFERENCES ct_revision(item_id,revision),
        FOREIGN KEY(item_id,baseline) REFERENCES ct_revision(item_id,revision));
      CREATE INDEX IF NOT EXISTS ct_history ON ct_revision(item_id,recorded_at,id);
      CREATE TABLE IF NOT EXISTS ct_support (
        item_id TEXT NOT NULL REFERENCES ct_item(id), association INTEGER NOT NULL REFERENCES ct_association(seq),
        evidence_id INTEGER NOT NULL REFERENCES ct_evidence(id), role TEXT NOT NULL, recorded_at TEXT NOT NULL,
        PRIMARY KEY(item_id,association));
      CREATE INDEX IF NOT EXISTS ct_support_document ON ct_support(evidence_id,item_id);
      CREATE TABLE IF NOT EXISTS ct_pending_reference (
        association INTEGER NOT NULL,company_id TEXT NOT NULL,original_id TEXT NOT NULL,
        PRIMARY KEY(association,company_id));
      CREATE INDEX IF NOT EXISTS ct_ref ON ct_pending_reference(original_id,company_id);
      CREATE TABLE IF NOT EXISTS ct_due (
        item_id TEXT PRIMARY KEY REFERENCES ct_item(id), source_id TEXT NOT NULL, target_id TEXT, next_at TEXT NOT NULL,
        generation INTEGER NOT NULL DEFAULT 0, owner TEXT, lease_until TEXT, expected_revision INTEGER NOT NULL,
        last_complete_at TEXT,requested_from TEXT,requested_to TEXT);
      CREATE INDEX IF NOT EXISTS ct_wakeup ON ct_due(next_at,lease_until);
      CREATE INDEX IF NOT EXISTS ct_observations ON document_observations(source_run_id,source_target_id);
      CREATE INDEX IF NOT EXISTS ct_checks_run ON source_target_runs(source_target_id,finished_at);
      CREATE TABLE IF NOT EXISTS ct_check (
        seq INTEGER PRIMARY KEY, item_id TEXT NOT NULL REFERENCES ct_item(id), attempt INTEGER NOT NULL,
        revision INTEGER NOT NULL, due_at TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT NOT NULL,
        result TEXT NOT NULL, coverage TEXT NOT NULL, next_at TEXT NOT NULL, UNIQUE(item_id,attempt));
      CREATE INDEX IF NOT EXISTS ct_check_item ON ct_check(item_id,seq);
      CREATE TABLE IF NOT EXISTS ct_change (
        sequence INTEGER PRIMARY KEY REFERENCES atlas_change_sequence(sequence),company_id TEXT NOT NULL,
        revision_id INTEGER UNIQUE NOT NULL REFERENCES ct_revision(id));
      CREATE INDEX IF NOT EXISTS ct_changes_company ON ct_change(company_id,sequence);
      CREATE INDEX IF NOT EXISTS ct_target_company ON source_targets(source_id,entity_id,enabled);
      CREATE INDEX IF NOT EXISTS ct_evidence_document ON ct_evidence(document_id,id);
      CREATE INDEX IF NOT EXISTS ct_runs ON source_runs(source_id,finished_at,status);
      CREATE TABLE IF NOT EXISTS ct_window (
        run_id TEXT PRIMARY KEY,source_id TEXT NOT NULL,finished_at TEXT NOT NULL,
        start_at TEXT,end_at TEXT,reason TEXT,attempt INTEGER DEFAULT 0,retry_at TEXT);
      CREATE INDEX IF NOT EXISTS ct_windows ON ct_window(source_id,end_at,start_at);
      CREATE INDEX IF NOT EXISTS ct_window_due ON ct_window(retry_at) WHERE reason IS NULL;
      INSERT OR IGNORE INTO ct_window(run_id,source_id,finished_at)
        SELECT id,source_id,finished_at FROM source_runs WHERE source_id IN ('twse-material-info','tpex-material-info')
        AND status='success' AND not_modified=0 AND finished_at IS NOT NULL;
      CREATE TRIGGER IF NOT EXISTS ct_run_window AFTER UPDATE OF status ON source_runs
        WHEN NEW.trigger_kind<>'issuer_history' AND NEW.source_id IN ('twse-material-info','tpex-material-info') AND NEW.status='success'
          AND NEW.not_modified=0 AND NEW.finished_at IS NOT NULL BEGIN
          INSERT OR IGNORE INTO ct_window(run_id,source_id,finished_at) VALUES(NEW.id,NEW.source_id,NEW.finished_at);
        END;
      CREATE TRIGGER IF NOT EXISTS ct_run_insert AFTER INSERT ON source_runs
        WHEN NEW.source_id IN ('twse-material-info','tpex-material-info') AND NEW.status='success'
          AND NEW.not_modified=0 AND NEW.finished_at IS NOT NULL BEGIN
          INSERT OR IGNORE INTO ct_window(run_id,source_id,finished_at) VALUES(NEW.id,NEW.source_id,NEW.finished_at);
        END;
      CREATE TABLE IF NOT EXISTS ct_coverage (
        source_id TEXT NOT NULL, day TEXT NOT NULL, documents INTEGER NOT NULL, first_at TEXT,last_at TEXT,
        PRIMARY KEY(source_id,day));
    `);
    for(const table of ["ct_revision","ct_support","ct_check","ct_item","ct_change","ct_listing"])
      for(const op of ["UPDATE","DELETE"]) db.exec(`CREATE TRIGGER IF NOT EXISTS ${table}_${op}
        BEFORE ${op} ON ${table} BEGIN SELECT RAISE(ABORT,'immutable research'); END`);
    db.prepare("INSERT INTO schema_migrations VALUES(15,?)").run(now);
    db.exec("COMMIT");
  } catch(error) { db.exec("ROLLBACK"); throw error; }
}
