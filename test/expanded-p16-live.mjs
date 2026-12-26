// Explicit, networked verification only. No runtime endpoint, scheduler or production DB.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createVerificationDirectory } from "../scripts/lib/verification-output.mjs";
import { loadConfig } from "../src/config.js";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { expandedSources } from "../src/sources/expanded/index.js";
import { createCollector } from "../src/atlasCollector.js";
import { createHttpClient } from "../src/atlasHttp.js";
import { openAtlasStore } from "../src/atlasStore.js";
import { timelineCapabilities } from "../src/documents/timeline.js";
import { rebuildBatch } from "../src/documents/projection.js";

if (process.argv[2] !== "--live") throw new Error("Use --live for public network probes");
const config = loadConfig({ ATLAS_CONTENT_USAGE_CONTEXT: "personal_noncommercial", ATLAS_AUTO_COLLECT: "false" });
const registry = buildSourceRegistry(config);
const requested = process.argv.slice(3);
const sources = expandedSources.map(s => registry.get(s.id)).filter(s => requested.length ? requested.includes(s.id) : s.enabled);
if (!sources.length || requested.some(id => !sources.some(s => s.id === id)) || sources.some(s => !s?.enabled)) throw new Error("Missing expanded source");
const output = join(createVerificationDirectory("expanded-p16"), "probe.json");
const store = openAtlasStore(":memory:");
const started = new Date().toISOString();
try {
  store.registerSources(sources, started);
  const collector = createCollector({ config, registry, store, http: createHttpClient(config.http) });
  const cycle = await collector.runCycle(sources.map(s => s.id));
  const db = store.db;
  let projection;
  do { projection = rebuildBatch(db, 250); } while (projection.remaining);
  const rows = db.prepare("SELECT source_id, count(*) AS docs FROM documents GROUP BY source_id").all();
  const counts = db.prepare("SELECT count(*) AS docs, count(DISTINCT canonical_url) AS urls, " +
    "sum(summary IS NOT NULL OR body_excerpt IS NOT NULL) AS text_count, " +
    "sum(json_extract(raw_metadata_json,'$.rights.local_summary_allowed') IS NOT 0) AS unrestricted, " +
    "sum(raw_fetch_id IS NULL) AS missing_raw FROM documents").get();
  const samples = db.prepare("SELECT id,source_id,canonical_url,published_at,first_seen_at,observed_at," +
    "json_extract(raw_metadata_json,'$.original_url') AS original_url, " +
    "json_extract(raw_metadata_json,'$.reported_announcement_at') AS reported_at, " +
    "json_extract(raw_metadata_json,'$.evidence_kind') AS evidence, claims_json,topics_json,objects_json FROM " +
    "(SELECT d.*,p.claims_json,p.topics_json,p.objects_json,row_number() OVER (PARTITION BY d.source_id ORDER BY d.published_at DESC, d.id) AS rn " +
    "FROM documents d JOIN topic_projection p ON p.document_id=d.id) WHERE rn=1 OR canonical_url LIKE '%holiday%' " +
    "OR canonical_url LIKE '%sovereign-ai-chip-design%' OR canonical_url LIKE '%bridging-mining%' " +
    "OR canonical_url LIKE '%AKR20261224141551053%' OR canonical_url LIKE '%/99723' OR original_url LIKE '%2136595292728484104' " +
    "OR original_url LIKE '%2136233307503525904'").all();
  const api = timelineCapabilities({ store, config }, () => new Date().toISOString());
  for (const sample of samples) {
    const { item } = api.timelineDetail({ documentId: sample.id });
    sample.detail = { kind: item.kind, status: item.status, verification: item.verification, active: item.active,
      claims: item.claims, evidence: item.evidence };
  }
  const fetches = db.prepare("SELECT source_id, http_status, count(*) AS responses FROM raw_fetches GROUP BY source_id,http_status").all();
  writeFileSync(output, JSON.stringify({ started, cycle, rows, counts, projection, samples, fetches }, null, 2), { flag: "wx" });
  console.log(output, counts, projection);
  for (const r of cycle.results) console.log(r.source_id, r.status, r.document_count, r.failed_count, r.warnings);
  if (cycle.failed || cycle.partial || !projection.ready || counts.docs !== projection.processed ||
      counts.text_count || counts.unrestricted || counts.missing_raw || cycle.results.some(r => !r.document_count)) process.exitCode = 1;
} finally {
  store.close();
}
