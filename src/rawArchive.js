import { createHash } from "node:crypto";

export function migrateRawArchive(db, now) {
  if (db.prepare("SELECT 1 FROM schema_migrations WHERE version=12").get()) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(`
      ALTER TABLE raw_fetches RENAME TO raw_fetch_records;
      CREATE TABLE raw_payloads (digest TEXT PRIMARY KEY, payload_text TEXT NOT NULL) WITHOUT ROWID;
      ALTER TABLE raw_fetch_records ADD COLUMN payload_digest TEXT REFERENCES raw_payloads(digest);
      CREATE INDEX idx_raw_unarchived ON raw_fetch_records(payload_digest)
        WHERE payload_digest IS NULL AND payload_text IS NOT NULL;
      CREATE VIEW raw_fetches AS SELECT r.id,r.source_run_id,r.source_id,r.fetched_at,r.request_url,r.http_status,
        r.content_type,r.etag,r.last_modified,r.content_hash,coalesce(p.payload_text,r.payload_text) AS payload_text,
        r.payload_truncated,r.rowid AS rowid FROM raw_fetch_records r LEFT JOIN raw_payloads p ON p.digest=r.payload_digest;
    `);
    db.prepare("INSERT INTO schema_migrations(version,applied_at) VALUES(12,?)").run(now);
    db.exec("COMMIT");
  } catch (error) { db.exec("ROLLBACK"); throw error; }
}

// Hash only the bytes actually archived. The fetch row retains its own upstream
// hash semantics, truncation flag, timestamps and lineage even for shared bytes.
export function createRawArchive(db, external = null) {
  const insert = external
    ? db.prepare("INSERT INTO raw_payloads(digest) VALUES(?) ON CONFLICT(digest) DO NOTHING")
    : db.prepare("INSERT INTO raw_payloads(digest,payload_text) VALUES(?,CAST(coalesce(?,X'') AS TEXT)) ON CONFLICT(digest) DO NOTHING");
  const same = !external && db.prepare("SELECT 1 FROM raw_payloads WHERE digest=? AND CAST(payload_text AS BLOB)=coalesce(?,X'')");
  const next = db.prepare(`SELECT id,CAST(payload_text AS BLOB) AS bytes FROM raw_fetch_records
    WHERE payload_digest IS NULL AND payload_text IS NOT NULL LIMIT 1`);
  const replace = db.prepare("UPDATE raw_fetch_records SET payload_digest=?,payload_text=NULL WHERE id=?");
  function intern(bytes) {
    if (bytes == null) return null;
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (external) {
      external.put(digest, bytes);
      insert.run(digest);
    } else {
      insert.run(digest, bytes);
      if (!same.get(digest, bytes)) throw new Error("Raw archive byte parity failed");
    }
    return digest;
  }
  return {
    intern,
    // Caller owns the transaction. Slice by elapsed writer time, so large
    // payloads yield to the live HTTP loop without limiting migration coverage.
    drainSlice(budgetMs) {
      const start = performance.now();
      let count = 0;
      do {
        const row = next.get();
        if (!row) break;
        replace.run(intern(row.bytes), row.id);
        count++;
      } while (performance.now() - start < budgetMs);
      return count;
    }
  };
}
