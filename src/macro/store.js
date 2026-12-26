import { stableId, contentHash } from "../core/utils.js";
import { MACRO_GROUP_METADATA } from "./indicators.js";
import { CLAIMS_SCHEDULE_URL } from "./sourceIndicators.js";
import { buildReleaseId, period, shiftReference, dateOnly } from "./period.js";
import { releasePeriod, buildRequirements } from "./coverage.js";
import { displaySemantics } from "./semantics.js";
import { statisticsDates } from "./statisticsDates.js";

// Preserve the original notice and upper-bound date independently of an
// exact release schedule. A later dated announcement can supersede this row.
export function initializeMacroDeadlines(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS macro_calendar_deadlines (
    sequence INTEGER PRIMARY KEY, release_id TEXT NOT NULL REFERENCES macro_releases(id),
    deadline_date TEXT NOT NULL, deadline_notice TEXT NOT NULL, period_notice TEXT NOT NULL,
    source_url TEXT NOT NULL, source_run_id TEXT NOT NULL REFERENCES source_runs(id),
    raw_fetch_id TEXT NOT NULL REFERENCES raw_fetch_records(id), observed_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_macro_deadlines_release ON macro_calendar_deadlines(release_id,sequence DESC)`);
}

// Repair only a proven legacy DC.Date mapping. Each original observation must
// carry the same posting date as the incoming bulletin at the same URL.
function reconcileStatisticsDate(db, existing, release, sourceId, persistedAt) {
  if (!["tw-dgbas-prices", "tw-dgbas-gdp"].includes(sourceId)
      || existing.release_url !== release.release_url
      || existing.timestamp_semantics !== "official_date_lower_bound_asia_taipei"
      || existing.timestamp_semantics !== release.timestamp_semantics) return false;
  // A LEFT JOIN against the archive view materializes every payload in SQLite.
  // Read only the original capture keys for this release, failing on any gap.
  const originals = db.prepare(
    "SELECT DISTINCT raw_fetch_id, source_run_id, source_published_at FROM macro_observations WHERE release_id=?"
  ).all(release.id);
  const capture = db.prepare(
    "SELECT payload_text, request_url, source_id FROM raw_fetches WHERE id=? AND source_run_id=?"
  );
  const midnight = date => new Date(date + "T00:00:00+08:00").toISOString();
  const verified = originals.length && originals.every(original => {
    const row = capture.get(original.raw_fetch_id, original.source_run_id);
    if (row?.source_id !== sourceId || row.request_url !== release.release_url
        || original.source_published_at !== existing.source_published_at || !row.payload_text) return false;
    const dates = statisticsDates(row.payload_text);
    return dates.hasPostingDate && dates.metadata && midnight(dates.metadata) === existing.source_published_at
      && midnight(dates.date) === release.source_published_at;
  });
  if (!verified) return false;
  db.prepare("UPDATE macro_observations SET source_published_at=?, " +
    "metadata_json=json_set(metadata_json, '$.legacy_dc_timestamp', source_published_at, '$.posting_date_reconciled_at', ?) " +
    "WHERE release_id=?").run(release.source_published_at, persistedAt, release.id);
  return true;
}

function validateRelease(release, metadata) {
  if(!metadata)throw new TypeError("Unknown macro release group");
  const p=releasePeriod(release,metadata);
  if(release.reference_period!==p.period_key || release.id!==buildReleaseId(metadata.country_code||"US",release.release_group,p.period_kind,p.period_key,release.release_stage,release.occurrence_key||null))throw new TypeError("Macro release identity mismatch");
  return p;
}
function timestamp(value) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) throw new TypeError("Macro timestamp must be UTC ISO-8601");
  return value;
}
function officialUrl(value, metadata) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.hostname !== metadata?.host || url.username || url.password) throw new TypeError("Invalid macro evidence URL");
  return value;
}

// Called only through AtlasStore, inside the ingestion transaction.
export function saveMacroBatch(store, batch, { sourceId, runId, rawFetchIds, fetchedAt, evidenceDocumentId = null, persistedAt = fetchedAt, archivedOriginal = false }) {
  timestamp(fetchedAt);
  timestamp(persistedAt);
  if(persistedAt<fetchedAt)throw new TypeError("Persistence precedes acquisition");
  const db = store.db;
  const catalog=store.macroCatalog || {groups:MACRO_GROUP_METADATA,indicators:[]};
  const metadataFor=r=>catalog.groups[r.release_group];
  function prepareRelease(r) {
    const metadata=metadataFor(r),p=validateRelease(r,metadata);
    const old=db.prepare("SELECT * FROM macro_releases WHERE id=?").get(r.id);
    if(old && (old.period_kind!==p.period_kind||old.period_key!==p.period_key||old.period_start!==p.period_start||old.period_end!==p.period_end))throw new TypeError("Release period changed");
    const requirements=old?.requirements_json||JSON.stringify(buildRequirements(r,catalog.indicators,metadata));
    db.prepare(`INSERT INTO macro_releases(id,release_group,reference_period,period_kind,period_key,period_start,period_end,week_convention,release_stage,occurrence_key,requirements_json)
      VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`).run(r.id,r.release_group,r.reference_period,p.period_kind,p.period_key,p.period_start,p.period_end,p.week_convention,r.release_stage||"not_applicable",r.occurrence_key||"",requirements);
    return p;
  }
  let insertedCount = 0;
  if (batch.kind === "calendar") {
    if (!Array.isArray(batch.releases) || batch.releases.length > 72) throw new TypeError("Invalid macro calendar batch");
    for (const release of batch.releases) {
      const metadata=metadataFor(release);
      if (sourceId !== metadata?.calendar_source_id) throw new TypeError("Macro calendar ownership mismatch");
      prepareRelease(release);
      if (release.scheduled_semantics === "official_deadline_asia_taipei") {
        const date = dateOnly(release.deadline_date);
        const calendarUrl = new URL(officialUrl(release.calendar_source_url,metadata));
        const raw = rawFetchIds[release.raw_fetch_index];
        const ref = release.period_notice?.match(/(\d{2,3})Q([1-4])\)$/);
        const day = release.deadline_notice?.match(/^(\d{1,2})日以前$/);
        if (sourceId !== "tw-dgbas-calendar" || release.release_group !== "tw_gdp" ||
            release.release_stage !== "not_applicable" || release.scheduled_at !== null ||
            calendarUrl.searchParams.get("MetaI_D") !== "158" || !ref || !day ||
            Number(day[1]) !== Number(date.slice(-2)) || (Number(ref[1])+1911)+"-Q"+ref[2] !== release.reference_period ||
            !db.prepare("SELECT 1 FROM raw_fetch_records WHERE id=? AND source_id=? AND source_run_id=?").get(raw||null,sourceId,runId))
          throw new TypeError("Invalid DGBAS deadline evidence");
        const prior = db.prepare("SELECT * FROM macro_calendar_deadlines WHERE release_id=? ORDER BY sequence DESC LIMIT 1").get(release.id);
        const meta = db.prepare("SELECT scheduled_semantics FROM macro_releases WHERE id=?").get(release.id);
        if (prior?.deadline_date !== date || prior.period_notice !== release.period_notice ||
            prior.source_url !== release.calendar_source_url || meta.scheduled_semantics !== release.scheduled_semantics) {
          db.prepare("INSERT INTO macro_calendar_deadlines(release_id,deadline_date,deadline_notice,period_notice,source_url,source_run_id,raw_fetch_id,observed_at) " +
            "VALUES(?,?,?,?,?,?,?,?)").run(release.id,date,release.deadline_notice,release.period_notice,release.calendar_source_url,runId,raw,fetchedAt);
          insertedCount++;
        }
        db.prepare("UPDATE macro_releases SET scheduled_at=NULL,scheduled_semantics=?,calendar_checked_at=? WHERE id=?")
          .run(release.scheduled_semantics,fetchedAt,release.id);
        continue;
      }
      timestamp(release.scheduled_at);
      if (release.release_group === "claims" && release.calendar_source_url === CLAIMS_SCHEDULE_URL) {
        const capture=db.prepare("SELECT request_url FROM raw_fetches WHERE id=? AND source_id=? AND source_run_id=?")
          .get(rawFetchIds[release.raw_fetch_index],sourceId,runId);
        if (capture?.request_url !== release.calendar_source_url) throw new TypeError("DOL schedule capture mismatch");
      } else {
        officialUrl(release.calendar_source_url, metadata);
      }
      const before = db.prepare("SELECT scheduled_at FROM macro_releases WHERE id=?").get(release.id);
      db.prepare("UPDATE macro_releases SET scheduled_at=?,calendar_checked_at=? WHERE id=?").run(release.scheduled_at,fetchedAt,release.id);
      if(![undefined,"official_calendar","regular_meeting_1400_eastern_policy","official_meeting_date_asia_taipei"].includes(release.scheduled_semantics))throw new TypeError("Unknown schedule semantics");
      db.prepare("UPDATE macro_releases SET scheduled_semantics=? WHERE id=?").run(release.scheduled_semantics||"official_calendar",release.id);
      if (before?.scheduled_at !== release.scheduled_at) {
        db.prepare(`INSERT INTO macro_calendar_versions(release_id,scheduled_at,observed_at,source_run_id,raw_fetch_id,source_url) VALUES(?,?,?,?,?,?)`)
          .run(release.id, release.scheduled_at, fetchedAt, runId, rawFetchIds[release.raw_fetch_index] || null, release.calendar_source_url);
        insertedCount++;
      }
    }
    return { insertedCount, updatedCount: 0 };
  }
  if (batch.kind !== "release" || !Array.isArray(batch.observations) || batch.observations.length > 100) throw new TypeError("Invalid macro release batch");
  const release = batch.release;
  if(release.release_group==="fomc"&&!batch.decision)throw new TypeError("FOMC release requires typed decision");
  const metadata=metadataFor(release);
  if (sourceId !== metadata?.source_id) throw new TypeError("Macro source ownership mismatch");
  const releaseP=prepareRelease(release);
  timestamp(release.source_published_at);
  if (release.source_published_at > fetchedAt) throw new TypeError("Macro release is still embargoed");
  officialUrl(release.release_url, metadata);
  if (!["official_embargo_time","official_publication_time"].includes(release.timestamp_semantics)
      && !(metadata.country_code==="TW" && release.timestamp_semantics==="official_date_lower_bound_asia_taipei")) throw new TypeError("Unknown release timestamp semantics");
  const existingRelease = db.prepare("SELECT * FROM macro_releases WHERE id=?").get(release.id);
  if (existingRelease?.source_published_at && release.source_published_at !== existingRelease.source_published_at
      && (archivedOriginal || !reconcileStatisticsDate(db, existingRelease, release, sourceId, persistedAt))) {
    throw new TypeError("Release timestamp changed; requires reconciliation: " + release.id);
  }
  if(release.effective_at)timestamp(release.effective_at);
  if(release.provider_published_at){timestamp(release.provider_published_at);if(release.provider_published_at>fetchedAt)throw new TypeError("Future provider publication");}
  for(const field of ["effective_at","provider_published_at"])if(existingRelease[field]&&release[field]&&existingRelease[field]!==release[field])throw new TypeError("Release timestamp changed; requires reconciliation");
  if (archivedOriginal && (!existingRelease?.first_observed_at || existingRelease.release_url !== release.release_url)) {
    throw new TypeError("Archived observation requires an existing matching official release");
  }
  if (!archivedOriginal) db.prepare(`UPDATE macro_releases SET source_published_at=?,first_observed_at=COALESCE(first_observed_at,?),release_url=?,timestamp_semantics=?,last_checked_at=?,
    effective_at=COALESCE(?,effective_at),provider_published_at=COALESCE(?,provider_published_at),persisted_at=COALESCE(persisted_at,?) WHERE id=?`)
    .run(release.source_published_at,fetchedAt,release.release_url,release.timestamp_semantics,fetchedAt,release.effective_at||null,release.provider_published_at||null,persistedAt,release.id);
  if (evidenceDocumentId) db.prepare("UPDATE macro_releases SET evidence_document_id=? WHERE id=?").run(evidenceDocumentId,release.id);
  if(release.effective_date){dateOnly(release.effective_date);if(existingRelease.effective_date&&existingRelease.effective_date!==release.effective_date)throw new TypeError("Effective date changed; requires reconciliation");db.prepare("UPDATE macro_releases SET effective_date=? WHERE id=?").run(release.effective_date,release.id);}
  const baseline = new Map();
  for (const item of batch.observations) {
    const indicator = catalog.indicators.find(i=>i.id===item.indicator_id);
    if (!indicator || indicator.source_id !== sourceId || indicator.release_group!==release.release_group
      || typeof item.actual !== "number" || !Number.isFinite(item.actual)
      || typeof item.preliminary !== "boolean" || typeof item.source_column !== "string" || item.source_column.length > 100) throw new TypeError("Invalid macro observation");
    const p=period(indicator.period_kind||releaseP.period_kind,item.reference_period,{...metadata,week_convention:releaseP.week_convention,...(releaseP.period_kind==="event"?releaseP:{}),...item});
    if(p.period_end>releaseP.period_end)throw new TypeError("Observation is after release reference period");
    displaySemantics(indicator);
    if (indicator.transformation === "index" && (typeof item.index_base !== "string" || !item.index_base || item.index_base.length > 100)) throw new TypeError("Missing macro index base");
    officialUrl(item.source_url, metadata);
    if (!Number.isInteger(item.raw_fetch_index) || !rawFetchIds[item.raw_fetch_index]) throw new TypeError("Missing macro raw lineage");
    const key = `${item.indicator_id}|${item.reference_period}`;
    if (baseline.has(key)) throw new TypeError("Duplicate macro observation in batch");
    // Only values actually known before this release may be called the previous vintage.
    baseline.set(key, db.prepare(`SELECT id FROM macro_observations WHERE indicator_id=? AND reference_period=? AND fetched_at<? ORDER BY source_published_at DESC, sequence DESC LIMIT 1`)
      .get(item.indicator_id, shiftReference(p.period_kind,item.reference_period,-1,p), release.source_published_at)?.id || null);
  }
  for (const item of batch.observations) {
    const prior = db.prepare("SELECT * FROM macro_observations WHERE indicator_id=? AND reference_period=? ORDER BY source_published_at DESC, sequence DESC LIMIT 1")
      .get(item.indicator_id, item.reference_period);
    if(prior?.metadata_json){
      const previousDefinition=JSON.parse(prior.metadata_json),definition=catalog.indicators.find(i=>i.id===item.indicator_id);
      if(["unit","transformation","seasonal_adjustment"].some(key=>previousDefinition[key]!==definition[key]))throw new TypeError("Indicator semantics changed; requires a distinct indicator identity");
    }
    // An older report cannot supersede a newer official vintage during backfill or stale CDN reads.
    if (!archivedOriginal && prior && prior.source_published_at > release.source_published_at) continue;
    if (archivedOriginal && db.prepare(`SELECT 1 FROM macro_observations WHERE release_id=? AND indicator_id=? AND reference_period=?`)
      .get(release.id,item.indicator_id,item.reference_period)) continue;
    let observationId = prior?.id;
    if (!prior || prior.release_id !== release.id || prior.actual !== item.actual || prior.index_base !== (item.index_base || null) || prior.preliminary !== Number(item.preliminary)) {
      const revision = prior ? db.prepare("SELECT MAX(revision_number)+1 AS next FROM macro_observations WHERE indicator_id=? AND reference_period=?")
        .get(item.indicator_id,item.reference_period).next : 0;
      observationId = stableId("macro", `${item.indicator_id}|${item.reference_period}|${revision}|${release.id}`);
      const previous = prior?.release_id === release.id ? prior.previous_observation_id : baseline.get(`${item.indicator_id}|${item.reference_period}`);
      db.prepare(`INSERT INTO macro_observations(id,indicator_id,reference_period,release_id,actual,index_base,preliminary,revision_number,
        source_published_at,fetched_at,previous_observation_id,source_run_id,raw_fetch_id,source_url,source_column) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(observationId,item.indicator_id,item.reference_period,release.id,item.actual,item.index_base || null,Number(item.preliminary),revision,
          release.source_published_at,fetchedAt,previous,runId,rawFetchIds[item.raw_fetch_index],item.source_url,item.source_column);
      const indicator=catalog.indicators.find(i=>i.id===item.indicator_id);
      const p=period(indicator.period_kind||releaseP.period_kind,item.reference_period,{...metadata,week_convention:releaseP.week_convention,...(releaseP.period_kind==="event"?releaseP:{}),...item});
      const reason=item.revision_reason||"unknown";
      if(!["unknown","routine_revision","benchmark_revision","annual_revision","correction"].includes(reason))throw new TypeError("Invalid revision reason");
      db.prepare(`UPDATE macro_observations SET period_kind=?,period_key=?,period_start=?,period_end=?,week_convention=?,estimate_stage=?,revision_reason=?,metadata_json=?,persisted_at=? WHERE id=?`)
        .run(p.period_kind,p.period_key,p.period_start,p.period_end,p.week_convention,release.release_stage||"not_applicable",reason,
          JSON.stringify({...indicator,...(archivedOriginal ? {acquisition_basis:"reparsed_archived_release"} : {}),display_semantics:displaySemantics({...indicator,index_base:item.index_base})}),persistedAt,observationId);
      insertedCount++;
    }
    db.prepare("INSERT OR IGNORE INTO macro_release_observations(release_id,observation_id) VALUES(?,?)").run(release.id,observationId);
  }
  if(batch.artifacts!==undefined) {
    if(!Array.isArray(batch.artifacts)||batch.artifacts.length>20)throw new TypeError("Invalid macro artifacts");
    for(const artifact of batch.artifacts) {
      if(!["statement","implementation_note","sep","dot_plot","press_conference","minutes"].includes(artifact.artifact_type))throw new TypeError("Invalid macro artifact type");
      officialUrl(artifact.source_url,metadata);
      if(artifact.published_at){timestamp(artifact.published_at);if(artifact.published_at>fetchedAt)throw new TypeError("Future artifact publication");}
      const rawId=rawFetchIds[artifact.raw_fetch_index];
      const raw=db.prepare("SELECT * FROM raw_fetches WHERE id=? AND source_run_id=? AND source_id=?").get(rawId||null,runId,sourceId);
      if(!raw?.content_hash||raw.request_url!==artifact.source_url)throw new TypeError("Missing artifact raw lineage");
      const id=stableId("macro_artifact",`${release.id}|${artifact.artifact_type}|${raw.content_hash}`);
      const details=artifact.metadata||{};
      if(typeof details!=="object"||Array.isArray(details)||JSON.stringify(details).length>8192)throw new TypeError("Invalid artifact metadata");
      const documentId=evidenceDocumentId&&db.prepare("SELECT id FROM documents WHERE id=? AND raw_fetch_id=?").get(evidenceDocumentId,rawId)?.id||null;
      insertedCount+=Number(db.prepare("INSERT OR IGNORE INTO macro_artifacts(id,release_id,artifact_type,published_at,fetched_at,source_url,content_hash,raw_fetch_id,document_id,metadata_json) VALUES(?,?,?,?,?,?,?,?,?,?)")
        .run(id,release.id,artifact.artifact_type,artifact.published_at||null,fetchedAt,artifact.source_url,raw.content_hash,rawId,documentId,JSON.stringify(details)).changes);
    }
  }
  if(batch.decision && release.release_group==="tw_cbc"){
    const d=batch.decision;
    for (const [id,rate] of [["TW_CBC_DISCOUNT_RATE",d.discount_rate],["TW_CBC_SECURED_RATE",d.secured_rate],["TW_CBC_SHORT_RATE",d.short_rate]])
      if (!batch.observations.some(o=>o.indicator_id===id && o.actual===rate && o.reference_period===release.reference_period)) throw new TypeError("CBC rate/observation mismatch");
    const raw=rawFetchIds[d.raw_fetch_index];
    if (!["hold","cut","hike","change"].includes(d.decision_type) || !db.prepare("SELECT 1 FROM raw_fetches WHERE id=? AND source_run_id=? AND source_id=? AND request_url=?").get(raw,runId,sourceId,d.source_url)) throw new TypeError("Invalid CBC decision lineage");
    const {raw_fetch_index:_,...fields}=d;
    const payload=JSON.stringify(fields);
    insertedCount+=Number(db.prepare("INSERT OR IGNORE INTO macro_policy_decisions(release_id,decision_json,content_hash,observed_at,raw_fetch_id) VALUES(?,?,?,?,?)").run(release.id,payload,contentHash(payload),fetchedAt,raw).changes);
  } else if(batch.decision){
    const d=batch.decision;
    if(release.release_group!=="fomc"||!["hold","hike","cut"].includes(d.decision_type)||!Number.isFinite(d.target_lower)||!Number.isFinite(d.target_upper)||d.target_lower<0||d.target_upper<d.target_lower||d.target_upper>30)throw new TypeError("Invalid FOMC decision");
    if(d.announced_change_bps!==null&&(!Number.isFinite(d.announced_change_bps)||(d.decision_type==="hold"?d.announced_change_bps!==0:d.decision_type==="hike"?d.announced_change_bps<=0:d.announced_change_bps>=0)))throw new TypeError("Invalid FOMC announced change");
    for(const [id,value] of [["US_FED_FUNDS_TARGET_LOWER",d.target_lower],["US_FED_FUNDS_TARGET_UPPER",d.target_upper]])if(!batch.observations.some(o=>o.indicator_id===id&&o.reference_period===release.reference_period&&o.actual===value))throw new TypeError("FOMC decision/observation mismatch");
    if(d.effective_date)dateOnly(d.effective_date);
    if((d.effective_date||null)!==(release.effective_date||null)||!["date_only","unknown"].includes(d.effective_time_status))throw new TypeError("FOMC effective date mismatch");
    const raw=rawFetchIds[d.raw_fetch_index],implementation=d.implementation_raw_fetch_index===null?null:rawFetchIds[d.implementation_raw_fetch_index];
    if(!raw||!db.prepare("SELECT 1 FROM raw_fetches WHERE id=? AND source_run_id=? AND source_id=? AND request_url=?").get(raw,runId,sourceId,d.source_url))throw new TypeError("Missing decision raw lineage");
    if(d.effective_date&&(!implementation||!db.prepare("SELECT 1 FROM raw_fetches WHERE id=? AND source_run_id=? AND source_id=?").get(implementation,runId,sourceId)))throw new TypeError("Missing implementation lineage");
    const payload=JSON.stringify({decision_type:d.decision_type,target_lower:d.target_lower,target_upper:d.target_upper,announced_change_bps:d.announced_change_bps,effective_date:d.effective_date||null,effective_time_status:d.effective_time_status,source_url:d.source_url});
    insertedCount+=Number(db.prepare("INSERT OR IGNORE INTO macro_policy_decisions(release_id,decision_json,content_hash,observed_at,raw_fetch_id,implementation_raw_fetch_id) VALUES(?,?,?,?,?,?)").run(release.id,payload,contentHash(payload),fetchedAt,raw,implementation||null).changes);
  }
  return { insertedCount, updatedCount: 0 };
}

export function listMacroReleases(db, { from, to, group, country = null, after = "", limit = 50 }) {
  // A date-only meeting overlaps its full local day. Its stored midnight is an ordering key.
  return db.prepare(`SELECT * FROM macro_releases WHERE (COALESCE(scheduled_at,source_published_at)>=? OR
    (scheduled_semantics='official_meeting_date_asia_taipei' AND strftime('%Y-%m-%dT%H:%M:%fZ',scheduled_at,'+1 day')>?))
    AND COALESCE(scheduled_at,source_published_at)<?
    AND (? IS NULL OR release_group=?) AND (? IS NULL OR substr(id,1,2)=?) AND COALESCE(scheduled_at,source_published_at)||'|'||id>?
    ORDER BY COALESCE(scheduled_at,source_published_at),id LIMIT ?`).all(from,from,to,group,group,country,country,after,limit);
}

export function releaseObservations(db, id, asOf = "9999-12-31T23:59:59.999Z") {
  return db.prepare(`SELECT o.*, f.payload_truncated AS raw_payload_truncated, f.content_hash AS raw_content_hash
    FROM macro_observations o JOIN raw_fetches f ON f.id=o.raw_fetch_id JOIN macro_release_observations r ON r.observation_id=o.id
    WHERE r.release_id=? AND o.fetched_at<=? AND NOT EXISTS(SELECT 1 FROM macro_observations n JOIN macro_release_observations m ON m.observation_id=n.id
      WHERE m.release_id=r.release_id AND n.indicator_id=o.indicator_id AND n.reference_period=o.reference_period AND n.sequence>o.sequence AND n.fetched_at<=?)
    ORDER BY o.indicator_id,o.reference_period`).all(id,asOf,asOf);
}

export function createMacroReader(db) {
  function deadlines({from,to,id}={}) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='macro_calendar_deadlines'").get()) return [];
    const day = (value,delta=0)=>new Date(Date.parse(value)+8*3600000+delta).toISOString().slice(0,10);
    return db.prepare("SELECT d.*, r.reference_period, r.release_group, r.release_stage, r.scheduled_at, r.scheduled_semantics " +
      "FROM macro_calendar_deadlines d JOIN macro_releases r ON r.id=d.release_id " +
      "WHERE r.scheduled_semantics='official_deadline_asia_taipei' " +
      "AND d.sequence=(SELECT max(sequence) FROM macro_calendar_deadlines WHERE release_id=d.release_id) " +
      "AND (? IS NULL OR d.release_id=?) AND d.deadline_date BETWEEN ? AND ? " +
      "ORDER BY d.deadline_date,d.release_id").all(id||null,id||null,from?day(from):"2000-01-01",to?day(to,-1):"2099-12-31")
      .map(d=>({...d,schedule_precision:"deadline",schedule_timezone:"Asia/Taipei"}));
  }
  return {
    deadlines,
    verifiedPriceCalendar: (releaseId, checkedAt) => {
      const row = db.prepare(
        "SELECT run.warnings_json FROM source_runs run JOIN macro_releases release ON release.id=? " +
        "WHERE run.source_id='tw-dgbas-calendar' AND run.started_at=? AND run.status='partial' " +
        "AND run.failed_count=0 AND run.truncated=0 AND release.release_group='tw_prices' " +
        "AND release.scheduled_at IS NOT NULL AND release.calendar_checked_at BETWEEN run.started_at AND run.finished_at"
      ).get(releaseId, checkedAt);
      if (!row) return false;
      const warnings = JSON.parse(row.warnings_json);
      return Array.isArray(warnings) && warnings.includes("official_calendar_verified:tw_prices")
        && warnings.every(w => w === "official_calendar_verified:tw_prices" || /^official_calendar_imprecise:(158|1331):/.test(w));
    },
    maxSequence: () => db.prepare("SELECT COALESCE(MAX(sequence),0) n FROM macro_observations").get().n,
    observation: (id) => id ? db.prepare("SELECT * FROM macro_observations WHERE id=?").get(id) || null : null,
    calendarVersions: (id) => db.prepare("SELECT * FROM macro_calendar_versions WHERE release_id=? ORDER BY sequence DESC LIMIT 100").all(id),
    evidenceDocument: (id) => db.prepare("SELECT evidence_document_id FROM macro_releases WHERE id=?").get(id)?.evidence_document_id || null,
    latestDue(group, now) {
      const latest = db.prepare(`SELECT * FROM macro_releases WHERE release_group=? AND COALESCE(scheduled_at,source_published_at)<=?
      AND (scheduled_semantics!='official_meeting_date_asia_taipei' OR first_observed_at IS NOT NULL
        OR strftime('%Y-%m-%dT%H:%M:%fZ',scheduled_at,'+1 day')<=?)
      ORDER BY COALESCE(scheduled_at,source_published_at) DESC,id DESC LIMIT 1`).get(group,now,now) || null;
      if (group !== "tw_gdp") return latest;
      // An upper bound is overdue only after the entire local day has elapsed.
      // No synthetic schedule instant is stored or passed to a watch.
      const day = new Date(Date.parse(now)+8*3600000).toISOString().slice(0,10);
      for (const d of deadlines().reverse()) {
        if (d.deadline_date >= day) continue;
        const row = db.prepare("SELECT * FROM macro_releases WHERE id=?").get(d.release_id);
        if (!row.first_observed_at && (!latest || row.reference_period >= latest.reference_period)) return row;
      }
      return latest;
    },
    observations({ indicator, period, group, country = null, asOf, history, snapshot, before, limit }) {
      return db.prepare(`SELECT o.*, f.payload_truncated AS raw_payload_truncated, f.content_hash AS raw_content_hash
        FROM macro_observations o JOIN raw_fetches f ON f.id=o.raw_fetch_id JOIN macro_indicators i ON i.id=o.indicator_id
        WHERE (? IS NULL OR o.indicator_id=?) AND (? IS NULL OR o.reference_period=?) AND (? IS NULL OR i.release_group=?)
        AND (? IS NULL OR json_extract(i.metadata_json,'$.country_code')=?) AND o.fetched_at<=? AND o.sequence<=? AND o.sequence<?
        AND (?=1 OR NOT EXISTS(SELECT 1 FROM macro_observations n WHERE n.indicator_id=o.indicator_id AND n.reference_period=o.reference_period
          AND (n.source_published_at>o.source_published_at OR (n.source_published_at=o.source_published_at AND n.sequence>o.sequence))
          AND n.sequence<=? AND n.fetched_at<=?)) ORDER BY o.sequence DESC LIMIT ?`)
        .all(indicator,indicator,period,period,group,group,country,country,asOf,snapshot,before,history?1:0,snapshot,asOf,limit);
    }
  };
}
