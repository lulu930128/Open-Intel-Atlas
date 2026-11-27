import { createHash } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { openAtlasStore } from "../src/atlasStore.js";
import { SCHEMA_VERSION } from "../src/atlasSchema.js";
import { deriveEventForStory } from "../src/atlasEvents.js";
import { DOCUMENT_NEWS_TIME_SQL } from "../src/documents/time.js";

// Administrative, explicit-ID repair. Never runs from GET, startup or migration.
// Only derived Story/Event recency changes; Documents and fact times stay intact.
export function planDisclosureTimeRepair(store, { documentIds, maxStories = 20, maxDocuments = 200 }) {
  if (!Array.isArray(documentIds) || !documentIds.length || documentIds.length > 100
      || documentIds.some(id => typeof id !== "string" || !id)) throw new Error("Specify 1..100 document IDs");
  if (!Number.isInteger(maxStories) || maxStories < 1 || maxStories > 100
      || !Number.isInteger(maxDocuments) || maxDocuments < 1 || maxDocuments > 2000) throw new Error("Invalid repair bounds");
  const ids = [...new Set(documentIds)].sort();
  for (const id of ids) {
    const document = store.getDocument(id, true);
    if (!document || document.document_type !== "financial_release"
        || !["tpex-material-info", "twse-material-info"].includes(document.source_id)) {
      throw new Error(`Not an official Taiwan material disclosure: ${id}`);
    }
  }
  const storyIds = store.db.prepare(`SELECT DISTINCT story_id FROM story_documents
    WHERE document_id IN (${ids.map(() => "?").join(",")}) ORDER BY story_id LIMIT ?`).all(...ids, maxStories + 1).map(r => r.story_id);
  if (storyIds.length > maxStories) throw new Error("Story bound exceeded");
  const changes = [], skippedEvents = [], snapshot = [];
  let documentCount = 0;
  for (const storyId of storyIds) {
    const count = store.db.prepare("SELECT COUNT(*) n FROM story_documents WHERE story_id=?").get(storyId).n;
    documentCount += count;
    if (documentCount > maxDocuments) throw new Error("Document bound exceeded");
    const documents = store.db.prepare(`SELECT d.* FROM documents d JOIN story_documents sd ON sd.document_id=d.id
      WHERE sd.story_id=? ORDER BY d.id`).all(storyId);
    const links = store.db.prepare("SELECT * FROM story_documents WHERE story_id=? ORDER BY document_id").all(storyId);
    const decisions = documents.map(d => store.db.prepare("SELECT * FROM document_promotion_decisions WHERE document_id=?").get(d.id) || null);
    const before = store.db.prepare("SELECT first_seen_at,last_seen_at FROM stories WHERE id=?").get(storyId);
    const after = store.db.prepare(`SELECT MIN(${DOCUMENT_NEWS_TIME_SQL}) first_seen_at,
      MAX(${DOCUMENT_NEWS_TIME_SQL}) last_seen_at FROM story_documents sd JOIN documents d ON d.id=sd.document_id WHERE sd.story_id=?`).get(storyId);
    if (!after.first_seen_at || !after.last_seen_at) throw new Error(`Missing news time: ${storyId}`);
    if (before.first_seen_at !== after.first_seen_at || before.last_seen_at !== after.last_seen_at) {
      changes.push({ table: "stories", id: storyId, before, after });
    }
    const events = store.db.prepare(`SELECT e.id,e.first_seen_at,e.last_updated_at,e.occurred_at FROM events e
      JOIN event_stories es ON es.event_id=e.id WHERE es.story_id=? AND es.relationship='primary' ORDER BY e.id LIMIT 2`).all(storyId);
    if (events.length > 1) throw new Error(`Multiple primary Events require separate review: ${storyId}`);
    const derived = events.length ? deriveEventForStory(store, storyId) : null;
    for (const event of events) {
      if (!derived || derived.id !== event.id) {
        skippedEvents.push({ id: event.id, reason: "no_current_eligible_derivation_preserve_held_evidence" });
        continue;
      }
      const eventBefore = { first_seen_at: event.first_seen_at, last_updated_at: event.last_updated_at };
      const eventAfter = { first_seen_at: derived.first_seen_at, last_updated_at: derived.last_updated_at };
      if (JSON.stringify(eventBefore) !== JSON.stringify(eventAfter)) changes.push({ table: "events", id: event.id, before: eventBefore, after: eventAfter });
    }
    snapshot.push({ storyId, documents, links, decisions, before, events });
  }
  return { version: 1, scope: { documentIds: ids, maxStories, maxDocuments }, story_count: storyIds.length,
    document_count: documentCount, input_digest: createHash("sha256").update(JSON.stringify(snapshot)).digest("hex"), changes, skipped_events: skippedEvents };
}

export function applyDisclosureTimeRepair(store, plan) {
  return store.transaction(() => {
    const current = planDisclosureTimeRepair(store, plan.scope);
    if (JSON.stringify(current) !== JSON.stringify(plan)) throw new Error("Repair input changed; rerun dry-run");
    let changed = 0;
    for (const change of plan.changes) {
      if (change.table === "stories") changed += Number(store.db.prepare(
        "UPDATE stories SET first_seen_at=?,last_seen_at=? WHERE id=?").run(change.after.first_seen_at, change.after.last_seen_at, change.id).changes);
      else if (change.table === "events") changed += Number(store.db.prepare(
        "UPDATE events SET first_seen_at=?,last_updated_at=? WHERE id=?").run(change.after.first_seen_at, change.after.last_updated_at, change.id).changes);
      else throw new Error("Unsupported repair table");
    }
    if (changed !== plan.changes.length) throw new Error("Repair row count mismatch");
    return { changed_rows: changed };
  });
}

function main(args) {
  const options = { documentIds: [] };
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (key === "--apply") { options.apply = true; continue; }
    if (!["--db", "--report", "--document", "--max-stories", "--max-documents"].includes(key)
        || !args[i + 1] || args[i + 1].startsWith("--")) throw new Error(`Invalid argument: ${key}`);
    const value = args[++i];
    if (key === "--document") options.documentIds.push(value);
    else options[key.slice(2)] = value;
  }
  if (!options.db || !options.report) throw new Error("Required: --db PATH --report NEW_PATH --document ID [--document ID] [--max-stories 20 --max-documents 200] [--apply]");
  const dbPath = resolve(options.db), reportPath = resolve(options.report);
  if (!existsSync(dbPath) || existsSync(reportPath)) throw new Error("DB must exist; report must be a new path");
  // Check schema read-only before allowing the existing Store to open for apply.
  let store = openAtlasStore(dbPath, { readOnly: true });
  try {
    const version = store.db.prepare("SELECT MAX(version) n FROM schema_migrations").get().n;
    if (version !== SCHEMA_VERSION) throw new Error(`Schema mismatch: ${version} != ${SCHEMA_VERSION}`);
    const scope = { documentIds: options.documentIds,
      maxStories: Number(options["max-stories"] || 20), maxDocuments: Number(options["max-documents"] || 200) };
    const plan = planDisclosureTimeRepair(store, scope);
    writeFileSync(reportPath, JSON.stringify({ db_path: dbPath, mode: options.apply ? "apply" : "dry-run", plan }, null, 2) + "\n", { flag: "wx" });
    let result = null;
    if (options.apply) {
      store.close();
      store = openAtlasStore(dbPath);
      result = applyDisclosureTimeRepair(store, plan);
    }
    console.log(JSON.stringify({ mode: options.apply ? "apply" : "dry-run", stories: plan.story_count,
      documents: plan.document_count, planned_rows: plan.changes.length, skipped_events: plan.skipped_events, result, report: reportPath }));
  } finally { store.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main(process.argv.slice(2));
