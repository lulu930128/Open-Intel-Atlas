// Run against an offline database after stopping its owning runtime. Rehydrate
// all fetches, including arrivals since migration, in the same DDL transaction.
import { DatabaseSync } from "node:sqlite";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

export function rollbackRawArchive(db) {
  db.exec("PRAGMA foreign_keys=ON; BEGIN IMMEDIATE");
  try {
    const version = db.prepare("SELECT max(version) v FROM schema_migrations").get().v;
    if (![12,13].includes(version)) throw new Error("Expected schema 12 or 13");
    const missing = db.prepare(`SELECT 1 FROM raw_fetch_records r LEFT JOIN raw_payloads p ON p.digest=r.payload_digest
      WHERE r.payload_digest IS NOT NULL AND p.digest IS NULL LIMIT 1`).get();
    if (missing) throw new Error("Missing raw payload");
    const restored = db.prepare(`UPDATE raw_fetch_records AS r SET payload_text=(SELECT p.payload_text
      FROM raw_payloads p WHERE p.digest=r.payload_digest), payload_digest=NULL WHERE payload_digest IS NOT NULL`).run().changes;
    db.exec(`DROP VIEW raw_fetches; DROP INDEX idx_raw_unarchived;
      ALTER TABLE raw_fetch_records DROP COLUMN payload_digest;
      ALTER TABLE raw_fetch_records RENAME TO raw_fetches;
      DROP TABLE raw_payloads; DELETE FROM schema_migrations WHERE version IN (12,13);`);
    if (db.prepare("PRAGMA foreign_key_check").get()) throw new Error("Foreign key mismatch after rollback");
    db.exec("COMMIT");
    return {from:version,to:11,restored,retained_change_journal:version===13};
  } catch (error) { db.exec("ROLLBACK"); throw error; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 4 || process.argv[2] !== "--offline-db") throw new Error("Expected --offline-db <existing database>");
  const db = new DatabaseSync(realpathSync(process.argv[3]));
  try { console.log(JSON.stringify(rollbackRawArchive(db))); } finally { db.close(); }
}
