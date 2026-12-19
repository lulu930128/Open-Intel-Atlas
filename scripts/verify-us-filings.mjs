import { openAtlasStore } from "../src/atlasStore.js";
import { loadConfig } from "../src/config.js";

// Compare each active target with its most recent successfully archived SEC
// response. Do not refetch, infer a missing accession, or certify a failed run.
const store = openAtlasStore(loadConfig().dbPath, { readOnly: true });
const db = store.db;
db.exec("BEGIN");
const targets = db.prepare("SELECT id, entity_id, last_outcome FROM source_targets WHERE enabled=1 AND source_id='sec-issuer-submissions'").all();
const lastRun = db.prepare("SELECT source_run_id, finished_at FROM source_target_runs WHERE source_target_id=? AND status='success' ORDER BY finished_at DESC LIMIT 1");
const capture = db.prepare("SELECT payload_text FROM raw_fetches WHERE source_run_id=? AND request_url=? AND source_id='sec-issuer-submissions' AND payload_truncated=0");
const actual = db.prepare(
  "SELECT DISTINCT d.id, d.canonical_url, json_extract(d.raw_metadata_json,'$.filing') filing, m.entity_id " +
  "FROM document_observations o JOIN documents d ON d.id=o.document_id " +
  "LEFT JOIN document_entity_mentions m ON m.document_id=d.id AND m.role='issuer' " +
  "WHERE o.source_target_id=? AND o.source_run_id=?"
);
const stats = { targets: targets.length, checked: 0, incomplete: 0, expected: 0, matched: 0, missing: 0, extra: 0, duplicate: 0, wrong_issuer: 0 };
for (const target of targets) {
  const run = lastRun.get(target.id);
  const cik = target.entity_id.slice(-10);
  const input = run && capture.get(run.source_run_id, "https://data.sec.gov/submissions/CIK" + cik + ".json");
  if (!input || target.last_outcome !== "success") {
    stats.incomplete++;
    continue;
  }
  const body = JSON.parse(input.payload_text);
  if (String(body.cik).padStart(10,"0") !== cik) throw Error("Archived SEC issuer mismatch");
  const recent = body.filings.recent;
  const cutoff = Date.parse(run.finished_at) - 90 * 86400000;
  const expected = new Set();
  for (const [i, form] of recent.form.entries()) {
    if (["8-K","10-Q","10-K","6-K","20-F","40-F"].includes(form.replace(/\/A$/, ""))
        && Date.parse(recent.acceptanceDateTime[i]) >= cutoff) expected.add(recent.accessionNumber[i]);
  }
  stats.checked++;
  stats.expected += expected.size;
  const found = new Set();
  for (const row of actual.all(target.id, run.source_run_id)) {
    const filing = JSON.parse(row.filing || "{}");
    if (filing.cik !== cik || row.entity_id !== target.entity_id
        || !row.canonical_url?.endsWith("/" + filing.accession + "-index.htm")) stats.wrong_issuer++;
    if (found.has(filing.accession)) stats.duplicate++;
    else if (expected.delete(filing.accession)) stats.matched++;
    else stats.extra++;
    found.add(filing.accession);
  }
  stats.missing += expected.size;
}
store.close();
console.log(JSON.stringify(stats));
if (!stats.checked || stats.incomplete || stats.missing || stats.extra || stats.duplicate || stats.wrong_issuer) process.exitCode = 1;
