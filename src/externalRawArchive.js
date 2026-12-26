import { realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

// Standalone copies must never inherit access to the production payload archive.
export function bindExternalRaw(db, mainPath, readOnly) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='raw_archive_binding'").get()) return null;
  const binding = db.prepare("SELECT * FROM raw_archive_binding WHERE singleton=1").get();
  if (!binding) throw new Error("RAW_ARCHIVE_BINDING_MISSING");
  let archive, lookup, insert, reason, identity;
  const canonical = realpathSync(mainPath);
  function connect() {
    if (resolve(canonical) !== resolve(binding.main_path)) throw new Error("RAW_ARCHIVE_MAIN_PATH_MISMATCH");
    const file = statSync(binding.archive_path, { bigint: true });
    if (archive && file.dev === identity.dev && file.ino === identity.ino) return;
    archive?.close();
    archive = null;
    const url = pathToFileURL(binding.archive_path);
    url.searchParams.set("mode", readOnly ? "ro" : "rw");
    const candidate = new DatabaseSync(url.href, { readOnly });
    try {
      // Identity is the first SQLite read and can itself encounter WAL recovery.
      candidate.exec("PRAGMA busy_timeout=5000");
      if (candidate.prepare("SELECT archive_id FROM raw_archive_identity WHERE singleton=1").get()?.archive_id !== binding.archive_id)
        throw new Error("RAW_ARCHIVE_IDENTITY_MISMATCH");
      lookup = candidate.prepare("SELECT CAST(payload_text AS BLOB) AS bytes FROM raw_payloads WHERE digest=?");
      if (!readOnly) {
        candidate.exec("PRAGMA synchronous=FULL");
        insert = candidate.prepare("INSERT INTO raw_payloads(digest,payload_text) VALUES(?,CAST(coalesce(?,X'') AS TEXT))");
      }
      archive = candidate;
      identity = file;
      reason = null;
    } catch (error) { candidate.close(); throw error; }
  }
  function ready() {
    try { connect(); } catch (error) {
      reason = error.message.startsWith("RAW_ARCHIVE_") ? error.message : "RAW_ARCHIVE_UNAVAILABLE";
      throw new Error(reason, { cause: error });
    }
  }
  function read(digest) {
    if (digest === null) return null;
    ready();
    const row = lookup.get(digest);
    if (!row) throw new Error("RAW_ARCHIVE_PAYLOAD_MISSING: " + digest);
    // node:sqlite marshals an empty Uint8Array returned by a UDF as SQL NULL.
    return row.bytes.length ? row.bytes : "";
  }
  db.function("atlas_raw_bytes", read);
  return {
    status() {
      try {
        ready();
        if (!archive.prepare("SELECT 1 FROM raw_archive_identity WHERE singleton=1 AND archive_id=?").get(binding.archive_id))
          throw new Error("RAW_ARCHIVE_IDENTITY_MISMATCH");
        return { mode: "external", available: true };
      }
      catch (error) { return { mode: "external", available: false, reason: reason || error.message }; }
    },
    // E commits before C. Retrying a rolled-back C transaction can reuse the
    // immutable bytes left by its first attempt.
    put(digest, bytes) {
      ready();
      const row = lookup.get(digest);
      if (row) {
        if (!Buffer.from(row.bytes).equals(bytes)) throw new Error("RAW_ARCHIVE_BYTE_MISMATCH");
      } else insert.run(digest, bytes);
    },
    close() { archive?.close(); }
  };
}
