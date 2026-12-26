// Run against an offline database after stopping its owning runtime. Rehydrate
// all fetches, including arrivals since migration, in the same DDL transaction.
import { DatabaseSync } from "node:sqlite";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { bindExternalRaw } from "../src/externalRawArchive.js";
import { createHash } from "node:crypto";

export function rollbackRawArchive(db, { localOnly = false } = {}) {
  const location = db.prepare("PRAGMA database_list").all().find(row => row.name === "main").file;
  const external = bindExternalRaw(db, location, true);
  db.exec("PRAGMA foreign_keys=ON; BEGIN IMMEDIATE");
  try {
    const version = db.prepare("SELECT max(version) v FROM schema_migrations").get().v;
    if (![12,13,14,15,16].includes(version)) throw new Error("Expected schema 12 through 16");
    if (version>=15 && !localOnly && db.prepare("SELECT 1 FROM ct_control WHERE enabled OR started_at IS NOT NULL").get())
      throw new Error("Tracking requires a compatible reader. Refusing schema downgrade.");
    if (external) {
      db.exec("ALTER TABLE raw_payloads ADD COLUMN payload_text TEXT NOT NULL DEFAULT ''");
      const write = db.prepare("UPDATE raw_payloads SET payload_text=CAST(coalesce(?,X'') AS TEXT) WHERE digest=?");
      for (const {digest,bytes} of db.prepare("SELECT digest,atlas_raw_bytes(digest) bytes FROM raw_payloads ORDER BY digest").iterate()) {
        if (createHash("sha256").update(bytes ?? Buffer.alloc(0)).digest("hex") !== digest) throw new Error("Rollback raw digest mismatch");
        write.run(bytes,digest);
      }
      db.exec("DROP TABLE raw_archive_binding");
      db.exec(`DROP VIEW raw_fetches;
        CREATE VIEW raw_fetches AS SELECT r.id,r.source_run_id,r.source_id,r.fetched_at,r.request_url,r.http_status,
        r.content_type,r.etag,r.last_modified,r.content_hash,coalesce(p.payload_text,r.payload_text) AS payload_text,
        r.payload_truncated,r.rowid AS rowid FROM raw_fetch_records r LEFT JOIN raw_payloads p ON p.digest=r.payload_digest`);
    }
    if (localOnly) {
      if (db.prepare("PRAGMA foreign_key_check").get()) throw new Error("Foreign key mismatch after restore");
      db.exec("COMMIT");
      return {schema:version,layout:"local",restored:!!external};
    }
    const missing = db.prepare(`SELECT 1 FROM raw_fetch_records r LEFT JOIN raw_payloads p ON p.digest=r.payload_digest
      WHERE r.payload_digest IS NOT NULL AND p.digest IS NULL LIMIT 1`).get();
    if (missing) throw new Error("Missing raw payload");
    const restored = db.prepare(`UPDATE raw_fetch_records AS r SET payload_text=(SELECT p.payload_text
      FROM raw_payloads p WHERE p.digest=r.payload_digest), payload_digest=NULL WHERE payload_digest IS NOT NULL`).run().changes;
    db.exec(`DROP VIEW raw_fetches; DROP INDEX idx_raw_unarchived;
      ALTER TABLE raw_fetch_records DROP COLUMN payload_digest;
      ALTER TABLE raw_fetch_records RENAME TO raw_fetches;
      DROP TABLE raw_payloads; DELETE FROM schema_migrations WHERE version IN (12,13,14,15,16);`);
    if (db.prepare("PRAGMA foreign_key_check").get()) throw new Error("Foreign key mismatch after rollback");
    db.exec("COMMIT");
    return {from:version,to:11,restored,retained_change_journal:version>=13};
  } catch (error) { db.exec("ROLLBACK"); throw error; } finally { external?.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 4 || !["--offline-db","--restore-local-db"].includes(process.argv[2])) throw new Error("Expected --offline-db or --restore-local-db <existing offline database>");
  const db = new DatabaseSync(realpathSync(process.argv[3]));
  try { console.log(JSON.stringify(rollbackRawArchive(db,{localOnly:process.argv[2]==="--restore-local-db"}))); } finally { db.close(); }
}
