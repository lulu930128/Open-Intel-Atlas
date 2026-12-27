import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { createVerificationDirectory } from "../scripts/lib/verification-output.mjs";
import { classifyBatch, topicBundle } from "../scripts/lib/topic-bundle.mjs";
import { planTopics, readSnapshot, reference, validateReply } from "../scripts/lib/topic-snapshot.mjs";
import { installProjection, rebuildBatch } from "../src/documents/projection.js";

const before = "2026-12-26T15:00:00.000Z";
function fixture(t) {
  const db = new DatabaseSync(":memory:");
  t.after(()=>db.close());
  db.exec(`CREATE TABLE schema_migrations(version INTEGER);
    INSERT INTO schema_migrations VALUES(16);
    CREATE TABLE documents (
      id TEXT PRIMARY KEY,title TEXT,summary TEXT,body_excerpt TEXT,language TEXT DEFAULT 'en',
      source_id TEXT DEFAULT 'fixture',document_type TEXT,event_type_candidate TEXT,
      canonical_url TEXT,published_at TEXT,observed_at TEXT,first_seen_at TEXT DEFAULT '2026-01-03T00:00:00.000Z',
      last_seen_at TEXT,tags_json TEXT DEFAULT '[]',raw_metadata_json TEXT DEFAULT '{}',
      content_hash TEXT DEFAULT 'original',source_run_id TEXT,raw_fetch_id TEXT,
      classification_json TEXT DEFAULT '{}')`);
  installProjection(db);
  db.exec(`INSERT INTO documents(id,title,canonical_url,raw_metadata_json)
    VALUES ('a','Claude Code usage limits','https://example.org/','{"revision_hash":"A","claims":[]}');
    INSERT INTO documents(id,title) VALUES('b','不明の文章');
    UPDATE documents SET title='Gemini reset',raw_metadata_json='{"revision_hash":"B"}' WHERE id='a'`);
  return db;
}

test("ordered snapshots preserve prior revisions, use the formal classifier and leave the queue intact", t=>{
  const db=fixture(t);
  const changes=()=>db.prepare("SELECT total_changes() n").get().n;
  const initial=changes();
  const pending=readSnapshot(db,{pending:true});
  const plan=planTopics(pending,{batchSize:2});
  const expected=reference(pending);
  assert.equal(changes(),initial);
  assert.equal(db.isTransaction,false);
  assert.deepEqual(expected.map(r=>[r.seq,r.document_id,r.prior]),[[1,"a",true],[2,"b",false],[3,"a",false]]);
  assert.deepEqual(plan.items.map(x=>x.id),["seq-1","seq-3"]);
  assert.ok(!JSON.stringify(plan).includes("example.org"));
  assert.deepEqual(plan.items.flatMap(i=>classifyBatch(i.input).records),expected);
  // Only the synthetic fixture ever advances the actual queue.
  assert.equal(rebuildBatch(db).remaining,0);
  const history=readSnapshot(db,{before});
  assert.deepEqual(reference(history),expected.slice(1));
  assert.deepEqual(reference(history,{useStored:true}),expected.slice(1));
  assert.throws(()=>reference(pending,{useStored:true}),/MISSING_PROJECTION/);
  assert.equal(planTopics(history).idempotency_key,planTopics(readSnapshot(db,{before})).idempotency_key);
  assert.notEqual(planTopics(history,{target:"f17"}).idempotency_key,planTopics(history).idempotency_key);
  const edited=structuredClone(history);
  edited.records[0].doc.summary="edit";
  assert.notEqual(planTopics(edited).source_sha256,planTopics(history).source_sha256);
  db.exec("UPDATE topic_projection SET topics_json='[{}]' WHERE document_id='a'");
  assert.throws(()=>reference(readSnapshot(db,{before})),/STORED_PROJECTION_MISMATCH/);
});

test("ineligible or changed revisions fail safely and release the read transaction", t=>{
  const db=fixture(t);
  rebuildBatch(db);
  assert.throws(()=>readSnapshot(db,{pending:true}),/NO_ELIGIBLE/);
  db.exec(`UPDATE documents SET raw_metadata_json='{"rights":{"usage_context":"restricted"}}' WHERE id='a'`);
  assert.throws(()=>readSnapshot(db,{pending:true}),/RESTRICTED/);
  assert.deepEqual(readSnapshot(db,{before}).records.map(r=>r.document_id),["b"]);
  rebuildBatch(db);
  assert.deepEqual(readSnapshot(db,{before}).records.map(r=>r.document_id),["b"]);
  assert.throws(()=>readSnapshot(db,{before:"bad date"}),/INVALID_CUTOFF/);
  assert.throws(()=>readSnapshot(db,{before,limit:0}),/INVALID_COUNT/);
  assert.throws(()=>readSnapshot(db,{before,limit:2001}),
    {message:"INSUFFICIENT_ELIGIBLE_DOCUMENTS",requested:2001,available:1});
  db.exec("UPDATE topic_projection SET content_hash='drift'");
  assert.throws(()=>readSnapshot(db,{before}),/STALE_PROJECTION/);
  assert.equal(db.isTransaction,false);
});

test("lookahead precedes revision ordering and only shards are limited to 2000 records", t=>{
  const db=fixture(t);
  db.exec(`WITH RECURSIVE n(i) AS (VALUES (1) UNION ALL SELECT i+1 FROM n WHERE i<1999)
      INSERT INTO documents(id,title) SELECT printf('c-%05d',i),'unknown' FROM n`);
  assert.equal(readSnapshot(db,{pending:true,limit:2001}).has_more,true);
  assert.equal(rebuildBatch(db,2000).remaining,2);
  assert.equal(rebuildBatch(db).remaining,0);
  const preview=readSnapshot(db,{before});
  assert.equal(preview.records.length,32);
  assert.equal(preview.has_more,true);
  const window=readSnapshot(db,{before,limit:2000});
  // "a" sorts last by ID even though its revision (3) precedes c-*.
  assert.equal(window.has_more,true);
  assert.equal(window.records[0].document_id,"b");
  assert.equal(window.records.at(-1).document_id,"c-01999");
  assert.ok(!window.records.some(r=>r.document_id==="a"));
  const full=readSnapshot(db,{before,limit:2001});
  assert.equal(full.requested,2001);
  assert.equal(full.has_more,false);
  const plan=planTopics(full,{batchSize:2000});
  assert.deepEqual(plan.items.map(i=>i.input.records.length),[2000,1]);
  assert.deepEqual(plan.items.flatMap(i=>classifyBatch(i.input).records),reference(full,{useStored:true}));
  assert.throws(()=>planTopics(full,{batchSize:2001}),/INVALID_BATCH_SIZE/);
  const child=spawnSync(process.execPath,["scripts/compute-topics.mjs","--hub","--before",before,
    "--expect-key","do-not-submit"],{encoding:"utf8"});
  assert.equal(child.status,1);
  assert.equal(JSON.parse(child.stderr).error,"EXPLICIT_COUNT_REQUIRED");
});

test("standalone UTF-8 bundle is repeatable and rejects version drift and unexpected fields", t=>{
  const snapshot=readSnapshot(fixture(t),{pending:true});
  const payload=planTopics(snapshot).items[0].input;
  const bundle=topicBundle();
  const emitted=spawnSync(process.execPath,["scripts/compute-topics.mjs","--bundle"],{encoding:"utf8"});
  assert.equal(emitted.status,0);
  assert.equal(bundle,emitted.stdout);
  assert.ok(!bundle.includes("\r"));
  const dir=createVerificationDirectory("compute-topics");
  const file=join(dir,"ola.mjs");
  writeFileSync(file,bundle);
  const run=input=>spawnSync(process.execPath,[file],{cwd:dir,input:JSON.stringify(input),encoding:"utf8"});
  const actual=run(payload);
  assert.equal(actual.status,0);
  assert.deepEqual(JSON.parse(actual.stdout),{version:snapshot.version,records:reference(snapshot)});
  assert.throws(()=>classifyBatch({...payload,records:[...payload.records].reverse()}),/INVALID_TOPIC_RECORD/);
  const bad=structuredClone(payload);
  bad.records[0].doc.url="hidden";
  for (const input of [bad,{...payload,version:"unknown"}]) {
    const child=run(input);
    assert.equal(child.status,1);
    assert.equal(child.stdout,"");
    assert.equal(child.stderr.trim(),"INVALID_TOPIC_BATCH");
  }
});

test("ordered comparison requires every shard, record and distinct receipt, task and attempt", t=>{
  const snapshot=readSnapshot(fixture(t),{pending:true});
  const plan=planTopics(snapshot,{batchSize:2});
  const expected=reference(snapshot);
  const job_id="fixture",kind=plan.kind;
  const reply={kind,job_id,status:"completed",idempotency_key:plan.idempotency_key,
    receipt:{job_id,kind,receipt_id:"job-1"},items:plan.items.map(({id,input},ordinal)=>{
      const node_id=ordinal?"f17":"local",task_id="task-"+ordinal;
      return {ordinal,id,node_id,task_id,receipt:{node_id,task_id,attempt_id:"try-"+ordinal,
        receipt_id:"receipt-"+ordinal,version:"test"},result:{handler_sha256:plan.handler_sha256},
        output:classifyBatch(input)};
    })};
  assert.equal(validateReply(plan,expected,reply).checked,3);
  for(const tamper of [
    r=>r.items.pop(),r=>r.items.reverse(),
    r=>r.items[1].receipt.receipt_id=r.items[0].receipt.receipt_id,
    r=>r.items[1].receipt.attempt_id=r.items[0].receipt.attempt_id,
    r=>r.items[1].task_id=r.items[1].receipt.task_id=r.items[0].task_id,
    r=>r.items[0].result.handler_sha256="wrong",
    r=>r.items[0].output.records.pop(),
    r=>r.items[0].output.records.reverse(),
    r=>r.items[0].output.records[0].prior=false,
    r=>r.items[0].output.records[0].claims.push({unexpected:true})
  ]) {
    const altered=structuredClone(reply);
    tamper(altered);
    assert.throws(()=>validateReply(plan,expected,altered),/INVALID_|TOPIC_MISMATCH/);
  }
});
