import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { backupVerificationDatabase } from "./lib/verification-backup.mjs";
import { createVerificationDirectory } from "./lib/verification-output.mjs";
import { openAtlasStore } from "../src/atlasStore.js";
import { applyClassificationConvergence } from "../src/atlasReprocess.js";

const sourcePath = resolve(process.argv[2] || "data/db/atlas.sqlite");
const directory = createVerificationDirectory("classification-copy");
const copyPath = join(directory, "atlas.sqlite");
const source = new DatabaseSync(sourcePath, { readOnly: true });
try { source.exec("PRAGMA query_only = ON"); await backupVerificationDatabase(source, copyPath); } finally { source.close(); }
const store = openAtlasStore(copyPath);
const lineage = () => Object.fromEntries(["documents", "stories", "events", "event_evidence", "document_observations"].map((name) => [name, Number(store.db.prepare(`SELECT COUNT(*) count FROM ${name}`).get().count)]));
const preservedPayload = () => createHash("sha256").update(JSON.stringify(store.db.prepare("SELECT id, title, summary, raw_metadata_json, published_at, observed_at, fetched_at, first_seen_at, last_seen_at FROM documents ORDER BY id").all())).digest("hex");
try {
  const before = lineage();
  const payloadHash = preservedPayload();
  const first = applyClassificationConvergence(store);
  const after = lineage();
  const second = applyClassificationConvergence(store);
  assert.equal(before.documents, after.documents);
  assert.equal(before.stories, after.stories);
  assert.equal(before.document_observations, after.document_observations);
  assert.ok(after.events >= before.events);
  assert.equal(second.classification_writes + second.promotion_writes + second.event_writes + second.held_events, 0);
  assert.deepEqual(lineage(), after);
  assert.equal(preservedPayload(), payloadHash, "Original document payloads and source times must survive reclassification");
  assert.equal(store.db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
  assert.equal(store.db.prepare("PRAGMA foreign_key_check").all().length, 0);
  const result = { status: "passed", mode: "copy-only", source_database: sourcePath, copied_database: copyPath, before, after, first, second };
  writeFileSync(join(directory, "acceptance.json"), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
} finally { store.close(); }
