import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { TOPIC_VERSION } from "../../src/atlasTopics.js";
import { classifyProjectionInput, projectionInputReader, projectionStatus } from "../../src/documents/projection.js";
import { topicBundle, topicFields } from "./topic-bundle.mjs";

export const kind="ola.topics.v1";
const sha256=bytes=>createHash("sha256").update(bytes).digest("hex");
const digest=obj=>sha256(JSON.stringify(obj));
const plain=obj=>JSON.parse(JSON.stringify(obj));
const required=(ok,code)=>{ if(!ok) throw Error(code); };

function historyRows(db, before, limit) {
  // Keep the bounded read on the serving order index. A queued current
  // revision would join today's document with yesterday's classification.
  return db.prepare(`SELECT p.revision AS seq,p.document_id,p.content_hash,p.revision_hash,
    p.topics_json,p.objects_json,p.claims_json,p.unknown_reason
    FROM topic_projection p
    WHERE p.version=? AND p.sort_at<=? AND p.usage_context IS NULL
      AND NOT EXISTS (SELECT 1 FROM topic_changes c WHERE c.document_id=p.document_id)
    ORDER BY p.sort_at DESC,p.document_id DESC LIMIT ?`).all(TOPIC_VERSION,before,limit);
}

function pendingRows(db,limit) {
  return db.prepare(`SELECT seq,document_id,prior FROM topic_changes
    WHERE version=? ORDER BY seq LIMIT ?`).all(TOPIC_VERSION,limit);
}

function stored(row) {
  return {topics:JSON.parse(row.topics_json),objects:JSON.parse(row.objects_json),
    claims:JSON.parse(row.claims_json),unknownReason:row.unknown_reason};
}

// Pin only the read. Neither the local reference calculation nor IPC holds
// an Atlas SQLite snapshot, writer transaction, scheduler or service lock.
export function readSnapshot(db,{before,pending=false,limit}) {
  const requested=limit===undefined ? 32 : limit;
  required(Number.isSafeInteger(requested) && requested>=1 && Number.isSafeInteger(requested+1),"INVALID_COUNT");
  required(pending ? !before : typeof before==="string" && Number.isFinite(Date.parse(before))
    && new Date(before).toISOString()===before,"INVALID_CUTOFF");
  db.exec("BEGIN");
  try {
    const state=projectionStatus(db);
    required(state.version===TOPIC_VERSION && (pending || state.activeVersion===TOPIC_VERSION),"RULE_VERSION_CHANGED");
    const rows=pending ? pendingRows(db,requested+1) : historyRows(db,before,requested+1);
    if(limit!==undefined && rows.length<requested) {
      throw Object.assign(Error("INSUFFICIENT_ELIGIBLE_DOCUMENTS"),{requested,available:rows.length});
    }
    required(rows.length>0,"NO_ELIGIBLE_DOCUMENTS");
    // Drop the lookahead in selection order, before sorting by revision.
    const has_more=rows.length>requested;
    if(has_more) rows.pop();
    if(!pending) rows.sort((a,b)=>a.seq-b.seq);
    const byId=projectionInputReader(db);
    const records=rows.map(row=>{
      const doc=row.prior!=null ? JSON.parse(row.prior) : byId(row.document_id);
      required(doc && doc.usageContext===null,"RESTRICTED_OR_MISSING");
      if (!pending) required(row.content_hash===doc.contentHash && row.revision_hash===doc.revisionHash,
        "STALE_PROJECTION");
      return {seq:row.seq, document_id:row.document_id, prior:row.prior!=null, doc,
        projected:pending?null:stored(row)};
    });
    const schema=db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get().version;
    return {schema,version:state.version,mode:pending?"pending":"history",before:before??null,
      cursor:state.cursor,watermark:state.watermark,requested,has_more,records};
  } finally { db.exec("ROLLBACK"); }
}

export function planTopics(snapshot,{batchSize=8,target="auto"}={}) {
  required(Number.isInteger(batchSize) && batchSize>=1 && batchSize<=2000,"INVALID_BATCH_SIZE");
  required(["auto","local","f17"].includes(target),"INVALID_TARGET");
  required(snapshot.version===TOPIC_VERSION && snapshot.records.length>0,"INVALID_SNAPSHOT");
  const revisions=[];
  const items=[];
  let last=0;
  for(const {seq,document_id,prior,doc} of snapshot.records) {
    required(Number.isSafeInteger(seq) && seq>last,"INVALID_SEQUENCE");
    last=seq;
    const fields=Object.fromEntries(topicFields.map(k=>[k,doc[k]??null]));
    // SQLite json_object may embed historical claim lists as JSON, while
    // current json_extract returns their encoded text. asList handles both.
    for(const name of ["claimsJson","tagsJson"]) {
      if(Array.isArray(fields[name])) fields[name]=JSON.stringify(fields[name]);
    }
    const record={seq,document_id,prior,doc:fields};
    revisions.push({seq,document_id,prior,contentHash:doc.contentHash,revisionHash:doc.revisionHash,
      inputHash:digest(record)});
    if(!items.length || items.at(-1).input.records.length===batchSize) {
      items.push({id:"seq-"+seq,input:{version:TOPIC_VERSION,records:[]}});
    }
    items.at(-1).input.records.push(record);
  }
  // Unrelated changes may advance the writer cursor during computation.
  // Anchor the key to this ordered set of selected revisions only.
  const {schema,version,mode,before}=snapshot;
  const source_sha256=digest({schema,version,mode,before,revisions});
  const handler_sha256=sha256(topicBundle());
  const idempotency_key="ola.topics."+digest({kind,source_sha256,handler_sha256,target,batchSize});
  return {kind,items,source_sha256,handler_sha256,idempotency_key,target,timeout:300};
}

export function reference(snapshot,{useStored=false}={}) {
  return snapshot.records.map(({seq,document_id,prior,doc,projected})=>{
    if(useStored) {
      required(projected && snapshot.mode==="history","MISSING_PROJECTION");
      return {seq,document_id,prior,...projected};
    }
    const classification=plain(classifyProjectionInput(doc));
    if(projected) required(isDeepStrictEqual(classification,projected),"STORED_PROJECTION_MISMATCH");
    return {seq,document_id,prior,...classification};
  });
}

export function validateReply(plan,expected,reply) {
  required(reply?.status==="completed" && reply.kind===kind && reply.job_id && reply.receipt?.kind===kind &&
    reply.idempotency_key===plan.idempotency_key && reply.receipt?.job_id===reply.job_id &&
    reply.receipt?.receipt_id && reply.items?.length===plan.items.length,"INVALID_JOB");
  const receipts=new Set(), tasks=new Set(), attempts=new Set();
  const shards=[];
  let checked=0;
  for(const [ordinal,item] of reply.items.entries()) {
    const input=plan.items[ordinal];
    required(item.ordinal===ordinal && item.id===input.id &&
      ["f17","local"].includes(item.node_id) && (plan.target==="auto" || item.node_id===plan.target) &&
      !tasks.has(item.task_id) && item.task_id && item.receipt?.task_id===item.task_id &&
      item.receipt.node_id===item.node_id && item.receipt.receipt_id &&
      item.receipt.attempt_id && !attempts.has(item.receipt.attempt_id) && item.receipt.version &&
      !receipts.has(item.receipt.receipt_id) && item.result?.handler_sha256===plan.handler_sha256,
      "INVALID_SHARD");
    tasks.add(item.task_id);
    attempts.add(item.receipt.attempt_id);
    receipts.add(item.receipt.receipt_id);
    const count=input.input.records.length;
    required(item.output?.version===TOPIC_VERSION && item.output.records?.length===count,"INVALID_COVERAGE");
    for(const record of item.output.records) {
      required(isDeepStrictEqual(record,expected[checked]),"TOPIC_MISMATCH");
      checked++;
    }
    const {engine,elapsed_ms,peak_bytes,sha256,bytes}=item.result;
    shards.push({ordinal,count,task:item.task_id,node:item.node_id,receipt:item.receipt.receipt_id,
      attempt:item.receipt.attempt_id,version:item.receipt.version,engine,elapsed_ms,peak_bytes,sha256,bytes});
  }
  required(checked===expected.length,"INVALID_COVERAGE");
  return {job_id:reply.job_id,receipt_id:reply.receipt.receipt_id,shards,checked};
}
