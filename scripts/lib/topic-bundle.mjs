import { readFileSync } from "node:fs";
import { TOPIC_VERSION } from "../../src/atlasTopics.js";
import { classifyProjectionInput } from "../../src/documents/projection.js";

// Send only the fields consumed by this version's classifyProjectionInput.
// The local comparator sees the original full SQL projection, to catch drift.
export const topicFields = [
  "title", "summary", "excerpt", "sourceId", "publishedAt", "tagsJson", "eventTypeCandidate",
  "documentType", "hazardCode", "filingForm", "form", "noticeType", "clause", "providerStatus",
  "withdrawn", "claimsJson", "product"
];

export function classifyBatch(batch) {
  const exact = (obj, keys) => obj && typeof obj === "object" && !Array.isArray(obj)
    && Object.keys(obj).length === keys.length && keys.every(k=>Object.hasOwn(obj,k));
  if (!exact(batch,["version","records"]) || batch.version !== TOPIC_VERSION ||
      !Array.isArray(batch.records) || batch.records.length < 1 || batch.records.length > 2000) {
    throw Error("INVALID_TOPIC_BATCH");
  }
  let last=0;
  const records=batch.records.map(row=>{
    if (!exact(row,["seq","document_id","prior","doc"]) ||
        !Number.isSafeInteger(row.seq) || row.seq <= last || typeof row.document_id !== "string" ||
        !row.document_id || typeof row.prior !== "boolean" || !exact(row.doc,topicFields) ||
        Object.values(row.doc).some(v=>v!==null && typeof v==="object")) {
      throw Error("INVALID_TOPIC_RECORD");
    }
    const {seq, document_id, prior, doc}=row;
    last=seq;
    return {seq, document_id, prior, ...classifyProjectionInput(doc)};
  });
  return {version:TOPIC_VERSION,records};
}

async function main() {
  try {
    const chunks=[];
    for await (const buffer of process.stdin) chunks.push(buffer);
    const batch=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks)));
    process.stdout.write(JSON.stringify(classifyBatch(batch))+"\n");
  } catch {
    process.stderr.write("INVALID_TOPIC_BATCH\n");
    process.exitCode=1;
  }
}

export function topicBundle() {
  const rules=readFileSync(new URL("../../src/atlasTopics.js",import.meta.url),"utf8");
  // Refuse to silently introduce a dependency when the upstream rules change.
  if (/\b(?:import|require)\s*(?:\(|\{|["'])|\bfrom\s*["']/.test(rules)) {
    throw Error("TOPIC_BUNDLE_IMPORT");
  }
  return [
    rules, classifyProjectionInput.toString(), "const topicFields="+JSON.stringify(topicFields)+";",
    classifyBatch.toString(), main.toString(), "await main();", ""
  ].join("\n").replaceAll("\r\n","\n");
}
