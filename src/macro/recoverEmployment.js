import { releaseCoverage } from "./coverage.js";
import { parseEmployment } from "./sources/employmentParser.js";

// Supplement only missing fields of already observed official releases. The
// original capture supplies lineage. Knowledge time starts when parsing succeeds.
export function recoverEmployment(store, now) {
  const releases = store.db.prepare(`
    SELECT * FROM macro_releases WHERE release_group='employment' AND first_observed_at IS NOT NULL
    ORDER BY source_published_at
  `).all();
  const results = [];
  for (const release of releases) {
    const coverage = releaseCoverage(release, store.getMacroReleaseObservations(release.id));
    if (coverage.status === "complete") continue;
    const missing = new Set([...coverage.missing_indicators, ...coverage.optional_missing]);
    const raw = store.db.prepare(`
      SELECT raw.id,raw.source_id,raw.source_run_id,raw.payload_text,raw.request_url FROM macro_observations o
      JOIN raw_fetches raw ON raw.id=o.raw_fetch_id AND raw.source_run_id=o.source_run_id
      WHERE o.release_id=? AND raw.source_id='bls-employment-release' AND raw.payload_truncated=0
      AND raw.http_status=200 AND raw.request_url='https://www.bls.gov/news.release/empsit.nr0.htm'
      ORDER BY o.fetched_at,o.sequence LIMIT 1
    `).get(release.id);
    if (!raw) { results.push({id:release.id,reason:"archived_employment_original_unavailable"}); continue; }
    const parsed = parseEmployment(raw.payload_text);
    if (parsed.release.id !== release.id || parsed.release.source_published_at !== release.source_published_at) {
      throw new Error("Archived employment release identity mismatch: "+release.id);
    }
    const observations = parsed.observations.filter(o => o.reference_period === release.reference_period && missing.has(o.indicator_id));
    if (!observations.length) { results.push({id:release.id,reason:"archived_employment_values_unavailable"}); continue; }
    const saved = store.saveMacroBatch({kind:"release", release:parsed.release, observations}, {
      sourceId:raw.source_id, runId:raw.source_run_id, rawFetchIds:[raw.id], fetchedAt:now, persistedAt:now, archivedOriginal:true
    });
    results.push({id:release.id, raw_fetch_id:raw.id, inserted:saved.insertedCount});
  }
  return results;
}
