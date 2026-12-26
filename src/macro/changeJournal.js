// The journal orders canonical changes across producers. Story state and macro
// vintages remain in their original tables. Existing story cursor positions
// are copied verbatim before historical macro evidence is published.
import { publicationPrecision } from "./semantics.js";

export const macroChangeTypes = [
  "macro_calendar_changed", "macro_release_observed", "macro_observation_added",
  "macro_observation_revised", "macro_policy_decision", "macro_artifact_added"
];

const producers = [
  { table: "macro_calendar_versions", key: "sequence", type: "'macro_calendar_changed'", at: "observed_at", release: "release_id" },
  { table: "macro_releases", key: "id", type: "'macro_release_observed'", at: "first_observed_at", release: "id", first: true },
  { table: "macro_observations", key: "id", type: "CASE WHEN r.revision_number > 0 THEN 'macro_observation_revised' ELSE 'macro_observation_added' END", at: "fetched_at", release: "release_id" },
  { table: "macro_policy_decisions", key: "sequence", type: "'macro_policy_decision'", at: "observed_at", release: "release_id" },
  { table: "macro_artifacts", key: "id", type: "'macro_artifact_added'", at: "fetched_at", release: "release_id" }
];

export const macroProducers = Object.freeze(producers.map(p => p.table));

function projection(p, prefix) {
  return ["'"+p.table+"'", prefix+"."+p.key, p.type.replace("r.",prefix+"."), "'finance'",
    prefix+"."+p.release, prefix+"."+p.at].join(",");
}

export function migrateChangeJournal(db, now) {
  if (db.prepare("SELECT 1 FROM schema_migrations WHERE version=13").get()) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    // Older writers continue appending through the triggers retained by offline rollback.
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='atlas_change_sequence'").get()) {
      for (const name of ["atlas_change_story", ...producers.map(p => "atlas_change_"+p.table)]) {
        if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=?").get(name)) {
          throw new Error("Incomplete retained change journal: "+name);
        }
      }
      db.prepare("INSERT INTO schema_migrations(version,applied_at) VALUES(13,?)").run(now);
      db.exec("COMMIT");
      return;
    }
    db.exec(`CREATE TABLE atlas_change_sequence (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT, producer TEXT NOT NULL, evidence_key TEXT NOT NULL,
      change_type TEXT NOT NULL, primary_domain TEXT NOT NULL, release_id TEXT REFERENCES macro_releases(id),
      observed_at TEXT NOT NULL, UNIQUE(producer,evidence_key));
      CREATE INDEX idx_change_domain ON atlas_change_sequence(primary_domain,sequence);
      CREATE INDEX idx_change_type ON atlas_change_sequence(change_type,sequence);
      INSERT INTO atlas_change_sequence(sequence,producer,evidence_key,change_type,primary_domain,observed_at)
        SELECT sequence,'story_updates',id,change_type,primary_domain,created_at FROM story_updates ORDER BY sequence;
      CREATE TRIGGER atlas_change_story AFTER INSERT ON story_updates BEGIN
        INSERT INTO atlas_change_sequence(producer,evidence_key,change_type,primary_domain,observed_at)
        VALUES('story_updates',NEW.id,NEW.change_type,NEW.primary_domain,NEW.created_at); END;`);
    const fields = "producer,evidence_key,change_type,primary_domain,release_id,observed_at";
    const historical = producers.map(p => "SELECT "+projection(p,"r")+" FROM "+p.table+" r WHERE r."+p.at+" IS NOT NULL");
    db.exec("INSERT INTO atlas_change_sequence("+fields+") "+historical.join(" UNION ALL ")+" ORDER BY 6,1,2");
    for (const p of producers) {
      const event = p.first ? "UPDATE OF first_observed_at" : "INSERT";
      const when = p.first ? "WHEN OLD.first_observed_at IS NULL AND NEW.first_observed_at IS NOT NULL" : "";
      db.exec(`CREATE TRIGGER atlas_change_${p.table} AFTER ${event} ON ${p.table} ${when} BEGIN
        INSERT INTO atlas_change_sequence(${fields}) VALUES(${projection(p,"NEW")}); END;`);
    }
    db.prepare("INSERT INTO schema_migrations(version,applied_at) VALUES(13,?)").run(now);
    db.exec("COMMIT");
  } catch (error) { db.exec("ROLLBACK"); throw error; }
}

export function macroChangeRow(db, row) {
  const producer = producers.find(p => p.table === row.producer);
  if (!producer) throw new Error("Invalid macro change producer");
  const evidence = db.prepare(`SELECT * FROM ${producer.table} WHERE ${producer.key}=?`).get(row.evidence_key);
  if (!evidence) throw new Error("Missing macro change evidence");
  const release = db.prepare("SELECT release_url,release_group,reference_period,timestamp_semantics,source_published_at FROM macro_releases WHERE id=?").get(row.release_id);
  const observation = row.producer === "macro_observations";
  const definition = observation ? JSON.parse(evidence.metadata_json || "{}") : {};
  return { id: row.producer+":"+row.evidence_key, sequence: row.sequence, change_type: row.change_type,
    primary_domain: "finance", release_id: row.release_id, country_code: row.release_id.slice(0,2),
    release_group: release.release_group, release_reference_period: release.reference_period,
    reference_period: evidence.reference_period || release.reference_period, occurred_at: row.observed_at,
    ...(observation ? {unit:definition.unit || null,source_published_at:evidence.source_published_at,
      timestamp_semantics:release.timestamp_semantics,...publicationPrecision({...release,source_published_at:evidence.source_published_at}),
      revision_reason:evidence.revision_reason,revision_semantics:"atlas_observed_version",
      acquisition_basis:definition.acquisition_basis || "source_release"} : {}),
    time_basis: "atlas_observed", source_url: evidence.source_url || release.release_url,
    raw_fetch_id: evidence.raw_fetch_id || null, observation_id: row.producer === "macro_observations" ? evidence.id : null,
    revision_number: evidence.revision_number ?? null, actual: evidence.actual ?? null, indicator_id: evidence.indicator_id || null,
    scheduled_at: row.producer === "macro_calendar_versions" && release.release_group !== "tw_cbc" ? evidence.scheduled_at : null,
    ...(row.producer === "macro_calendar_versions" && release.release_group === "tw_cbc" ? {scheduled_date:release.reference_period,schedule_precision:"date",schedule_timezone:"Asia/Taipei"} : {}),
    policy_decision: evidence.decision_json ? JSON.parse(evidence.decision_json) : null,
    artifact_id: row.producer === "macro_artifacts" ? evidence.id : null };
}
