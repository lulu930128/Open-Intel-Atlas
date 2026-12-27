import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { createVerificationDirectory } from "../scripts/lib/verification-output.mjs";
import { installProjection, projectionBudget } from "../src/documents/projection.js";
import { rebuildBatch, projectionStatus } from "../src/atlasReprocess.js";
import { TOPIC_VERSION } from "../src/atlasClassification.js";

// Emulate the documents table before the projection migration.
function oldDatabase(path = ":memory:") {
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE documents (
    id TEXT PRIMARY KEY, title TEXT, summary TEXT, body_excerpt TEXT, language TEXT DEFAULT 'en',
    source_id TEXT DEFAULT 'fixture', document_type TEXT, event_type_candidate TEXT,
    canonical_url TEXT, published_at TEXT, observed_at TEXT,
    first_seen_at TEXT DEFAULT '2026-01-03T00:00:00.000Z', last_seen_at TEXT,
    tags_json TEXT DEFAULT '[]', raw_metadata_json TEXT DEFAULT '{}',
    content_hash TEXT DEFAULT 'original', source_run_id TEXT, raw_fetch_id TEXT,
    classification_json TEXT DEFAULT '{"legacy":true}'
  )`);
  return db;
}

test("topic build resumes across reopen past 10k, catches new and edited documents and preserves timestamps", () => {
  const path = join(createVerificationDirectory("projection"), "resume.sqlite");
  let db = oldDatabase(path);
  try {
    db.exec(`WITH RECURSIVE n(i) AS (VALUES (1) UNION ALL SELECT i+1 FROM n WHERE i<10001)
      INSERT INTO documents(id,title) SELECT printf('doc-%05d',i),'unknown-'||i FROM n`);
    const initial = installProjection(db);
    assert.equal(initial.baseline, 10001);
    assert.equal(initial.activeVersion, null);
    const partial = rebuildBatch(db, 171);
    assert.equal(partial.processed, 171);
    assert.equal(partial.remaining, 9830);
    assert.equal(partial.ready, false);
    db.close();
    db = new DatabaseSync(path);
    assert.deepEqual(installProjection(db), partial);
    db.exec(`UPDATE documents SET title='Antigravity Gemini quota reset' WHERE id IN ('doc-00001','doc-10001');
      INSERT INTO documents(id,title) VALUES ('doc-00000','Claude Code usage limits')`);
    assert.equal(projectionStatus(db).remaining, 9833);
    for (let i = 0; i < 10; i++) rebuildBatch(db, 1000);
    const completed = projectionStatus(db);
    assert.equal(completed.ready, true);
    assert.equal(completed.activeVersion, TOPIC_VERSION);
    assert.equal(completed.processed, 10002);
    assert.equal(completed.remaining, 0);
    assert.deepEqual(rebuildBatch(db), completed);
    assert.deepEqual(installProjection(db), completed);
    assert.equal(db.prepare("SELECT count(*) n FROM topic_history").get().n, 2);
    assert.equal(db.prepare("SELECT count(*) n FROM topic_projection").get().n, 10002);
    assert.equal(db.prepare("SELECT count(*) n FROM topic_links WHERE topic_id='ai.coding'").get().n, 3);
    assert.equal(db.prepare(`SELECT count(*) n FROM documents WHERE published_at IS NOT NULL OR
      first_seen_at<>'2026-01-03T00:00:00.000Z' OR json_extract(classification_json,'$.legacy')<>1`).get().n, 0);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally { if (db.isOpen) db.close(); }
});

test("same URL retains every queued revision including body-only change and withdrawal, repeated poll is inert", () => {
  const db = oldDatabase();
  try {
    installProjection(db);
    db.exec(`INSERT INTO documents(id,title,canonical_url,raw_metadata_json,raw_fetch_id)
      VALUES('one','Claude Code usage limits','https://example.org/article','{"revision_hash":"A"}','fetch-a');
      UPDATE documents SET raw_metadata_json='{"revision_hash":"B"}',raw_fetch_id='fetch-b';
      UPDATE documents SET raw_metadata_json='{"revision_hash":"C","provider_status":"cancelled"}',raw_fetch_id='fetch-c';
      UPDATE documents SET last_seen_at='2026-04-01', raw_metadata_json='{"revision_hash":"C","provider_status":"cancelled","view":2}';`);
    assert.equal(projectionStatus(db).remaining, 3);
    assert.equal(rebuildBatch(db).remaining, 0);
    assert.deepEqual(db.prepare("SELECT * FROM topic_history ORDER BY revision").all().map(
      row => [row.title,row.url,row.revision_hash,row.raw_fetch_id]), [
      ["Claude Code usage limits","https://example.org/article","A","fetch-a"],
      ["Claude Code usage limits","https://example.org/article","B","fetch-b"]
    ]);
    assert.equal(db.prepare("SELECT revision_hash FROM topic_projection").get().revision_hash, "C");
    assert.ok(db.prepare("SELECT 1 FROM claim_links WHERE status='withdrawn'").get());
    db.exec("UPDATE documents SET title='unknown', raw_metadata_json='{}'");
    rebuildBatch(db);
    for (const table of ["claim_links","topic_links","object_links","topic_changes"]) {
      assert.equal(db.prepare("SELECT count(*) n FROM " + table).get().n, 0);
    }
  } finally { db.close(); }
});

test("failed projection rolls back rows, links and cursor before retry", () => {
  const db = oldDatabase();
  try {
    db.exec("INSERT INTO documents(id,title) VALUES('a','Claude Code'),('b','Codex')");
    installProjection(db);
    db.exec(`CREATE TRIGGER inject_fault AFTER INSERT ON topic_projection WHEN NEW.document_id='b'
      BEGIN SELECT RAISE(ABORT,'injected'); END`);
    assert.throws(() => rebuildBatch(db), /injected/);
    const failed = projectionStatus(db);
    assert.equal(failed.cursor, 0);
    assert.equal(failed.processed, 0);
    assert.equal(failed.remaining, 2);
    assert.equal(failed.errors, 1);
    assert.equal(failed.activeVersion, null);
    assert.equal(db.prepare("SELECT count(*) n FROM topic_links").get().n, 0);
    db.exec("DROP TRIGGER inject_fault");
    const result = rebuildBatch(db);
    assert.equal(result.processed, 2);
    assert.equal(result.lastError, null);
    assert.equal(result.ready, true);
    assert.equal(result.remaining, 0);
  } finally { db.close(); }
});

test("queued provider terms retain time zone, usage context and plan until an amended notice supersedes them", () => {
  const db = oldDatabase();
  try {
    installProjection(db);
    const metadata = {
      rights: { usage_context: "personal_noncommercial" }, product: "Claude", evidence_kind: "official",
      claims: [{ type: "promotion", status: "announced", field: "article", scope: ["Pro"],
        effectiveFrom: "2026-12-24", effectiveTo: "2026-12-25", originalTimeZone: "Asia/Taipei",
        manualActionRequired: true, conditions: ["single_use"] }]
    };
    db.prepare("INSERT INTO documents(id,title,raw_metadata_json) VALUES(?,?,?)")
      .run("offer", "Usage offer", JSON.stringify(metadata));
    db.exec("UPDATE documents SET language='zh',raw_metadata_json='{}'");
    rebuildBatch(db, 1);
    const row = db.prepare("SELECT * FROM topic_projection").get();
    assert.equal(row.usage_context, "personal_noncommercial");
    assert.equal(row.language, "en");
    assert.ok(JSON.parse(row.objects_json).some(o => o.id === "anthropic.claude.pro"));
    const claim = JSON.parse(row.claims_json)[0];
    assert.equal(claim.timeZone, "Asia/Taipei");
    assert.equal(claim.manualActionRequired, true);
    assert.deepEqual(claim.conditions, ["single_use"]);
    const indexed = db.prepare("SELECT * FROM claim_links").get();
    assert.equal(indexed.effective_from, "2026-12-23T16:00:00.000Z");
    assert.equal(indexed.effective_to, "2026-12-25T16:00:00.000Z");
    rebuildBatch(db);
    assert.deepEqual(db.prepare("SELECT * FROM topic_history").get(), row);
    const next = db.prepare("SELECT * FROM topic_projection").get();
    assert.equal(next.language, "zh");
    assert.equal(next.usage_context, null);
    assert.equal(db.prepare("SELECT count(*) n FROM claim_links").get().n, 0);
  } finally { db.close(); }
});

test("offline V1 A→B, V2, rollback V1 preserves evidence, pending edits and single enqueue", () => {
  const path = join(createVerificationDirectory("projection-rollback"), "copy.sqlite");
  let db = oldDatabase(path);
  const v2 = "2.0.0-fixture";
  const history = () => db.prepare(`SELECT version,revision,title,content_hash FROM topic_history ORDER BY revision`).all();
  const edit = hash => db.prepare("UPDATE documents SET title=?,content_hash=? WHERE id='one'").run("Article " + hash, hash);
  try {
    db.exec(`INSERT INTO documents(id,title,content_hash) VALUES ('one','Article A','A'),('two','unchanged','X')`);
    installProjection(db);
    rebuildBatch(db);
    edit("B");
    rebuildBatch(db);
    const first = history();
    assert.equal(first[0].content_hash, "A");
    const changed = installProjection(db,v2);
    assert.equal(changed.activeVersion, TOPIC_VERSION);
    assert.equal(changed.ready, false);
    assert.throws(() => rebuildBatch(db), /version/);
    const partial = rebuildBatch(db,1,v2);
    assert.equal(partial.activeVersion, TOPIC_VERSION);
    db.close();
    db = new DatabaseSync(path);
    assert.deepEqual(installProjection(db,v2), partial);
    assert.equal(rebuildBatch(db,1,v2).activeVersion, v2);
    assert.deepEqual(history(), first);
    edit("C");
    rebuildBatch(db,1,v2);
    const prior = history();
    assert.equal(prior[1].content_hash, "B");
    assert.equal(prior[1].version, v2);
    edit("D");
    edit("E");
    const back = installProjection(db);
    assert.equal(back.activeVersion, v2);
    assert.equal(back.remaining, 3);
    assert.deepEqual(installProjection(db), back);
    assert.equal(rebuildBatch(db,1).activeVersion, v2);
    const done = rebuildBatch(db);
    assert.equal(done.activeVersion, TOPIC_VERSION);
    assert.equal(done.remaining, 0);
    assert.equal(done.processed, 2);
    assert.deepEqual(history().filter(row=>prior.some(p=>p.revision===row.revision)), prior);
    assert.deepEqual(history().map(row=>row.content_hash), ["A","B","B","D"]);
    assert.equal(db.prepare("SELECT content_hash FROM topic_projection WHERE version=? AND document_id='one'").get(v2).content_hash, "C");
    assert.equal(db.prepare("SELECT content_hash FROM topic_projection WHERE version=? AND document_id='one'").get(TOPIC_VERSION).content_hash, "E");
    const size = history().length;
    installProjection(db,v2);
    rebuildBatch(db,10,v2);
    installProjection(db);
    rebuildBatch(db);
    assert.equal(history().length, size+1);
    assert.equal(history().find(row=>row.content_hash==="C").version, v2);
    assert.equal(db.prepare("SELECT count(*) n FROM topic_build WHERE active=1 AND target=1").get().n, 1);
    for(let i=0;i<2;i++) {
      db.exec(`INSERT INTO topic_history SELECT * FROM topic_projection WHERE version IN (SELECT version FROM topic_build WHERE active=0 AND target=0);
        DELETE FROM topic_projection WHERE version IN (SELECT version FROM topic_build WHERE active=0 AND target=0)`);
      installProjection(db,v2);
      rebuildBatch(db,10,v2);
      installProjection(db);
      rebuildBatch(db);
      assert.equal(db.prepare("SELECT count(*) n FROM topic_projection WHERE version=?").get(v2).n,2);
    }
    edit("F");
    assert.equal(projectionStatus(db).remaining, 1);
    assert.equal(rebuildBatch(db).processed, 2);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally { if (db.isOpen) db.close(); }
});

test("1.1.0 classifies metadata-only edits with their own inputs and no content churn",()=>{
  const path=join(createVerificationDirectory("projection-metadata"),"copy.sqlite");
  let db=oldDatabase(path);
  try {
    installProjection(db);
    db.exec("INSERT INTO documents(id,title,source_id,document_type) VALUES('wf','Location','gdacs-events','hazard_observation')");
    db.exec("UPDATE documents SET event_type_candidate='hazards.wildfire'");
    db.exec("UPDATE documents SET raw_metadata_json='{\"event_type\":\"WF\"}'");
    db.exec("UPDATE documents SET document_type='news'");
    db.exec("UPDATE documents SET document_type='security_advisory'");
    db.exec("UPDATE documents SET raw_metadata_json='{\"event_type\":\"WF\",\"irrelevant\":11}'");
    assert.equal(projectionStatus(db).remaining,5);
    rebuildBatch(db,2);
    db.close();db=new DatabaseSync(path);
    assert.equal(installProjection(db).remaining,3);
    rebuildBatch(db);
    const prior=db.prepare("SELECT topics_json FROM topic_history ORDER BY revision").all().map(r=>JSON.parse(r.topics_json).map(t=>t.id));
    // Two consecutive empty results coalesce without an invented revision.
    assert.deepEqual(prior,[[],["hazard.fire"],[]]);
    assert.equal(db.prepare("SELECT topic_id FROM topic_links").get().topic_id,"security.advisory");
    db.exec("UPDATE documents SET source_id='sec-current-filings',document_type='financial_release',raw_metadata_json='{\"filing\":{\"form\":\"D\"}}'");
    db.exec("UPDATE documents SET raw_metadata_json='{\"filing\":{\"form\":\"NPORT-P\"}}'");
    db.exec("UPDATE documents SET raw_metadata_json='{\"filing\":{\"form\":\"NPORT-P\"}}'");
    assert.equal(projectionStatus(db).remaining,2);
    rebuildBatch(db);
    assert.equal(db.prepare("SELECT topic_id FROM topic_links").get().topic_id,"markets.fund");
    assert.equal(db.prepare("SELECT count(*) n FROM topic_history WHERE topics_json LIKE '%company.offering%'").get().n,1);
    assert.equal(db.prepare("SELECT count(*) n FROM topic_history WHERE content_hash!='original'").get().n,0);
    assert.equal(projectionStatus(db).remaining,0);
  }finally{db.close()}
});

test("1.0.1 pending snapshot never borrows the new document type from 1.1.0",()=>{
  const db=oldDatabase();
  try {
    installProjection(db,"1.0.1");
    db.exec("INSERT INTO documents(id,title,document_type) VALUES('a','Older','news')");
    db.exec("UPDATE documents SET title='Test',document_type='security_advisory'");
    db.exec("UPDATE topic_changes SET prior=json_remove(prior,'$.documentType','$.eventTypeCandidate','$.hazardCode','$.filingForm','$.form','$.noticeType','$.clause') WHERE prior IS NOT NULL");
    installProjection(db);
    rebuildBatch(db);
    assert.equal(db.prepare("SELECT topics_json FROM topic_history").get().topics_json,"[]");
    assert.equal(db.prepare("SELECT topic_id FROM topic_links").get().topic_id,"security.advisory");
  }finally{db.close()}
});

test("bulk reader protection restores writer settings after activation",()=>{
  const db=oldDatabase();
  try {
    db.exec("INSERT INTO documents(id,title) VALUES('one','Company'),('two','Second')");
    const settings=()=>[db.prepare("PRAGMA cache_size").get().cache_size,db.prepare("PRAGMA wal_autocheckpoint").get().wal_autocheckpoint];
    const saved=settings();
    installProjection(db);
    const restore=projectionBudget(db);
    restore(rebuildBatch(db,1));
    assert.deepEqual(settings(),[-196608,8192]);
    restore(rebuildBatch(db,1));
    assert.deepEqual(settings(),saved);
    projectionBudget(db);
    assert.deepEqual(settings(),saved);
  }finally{db.close()}
});
