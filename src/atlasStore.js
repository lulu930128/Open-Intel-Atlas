import { recoveryRows, seedLegacyDocWindows } from "./atlasRecovery.js";
import { randomUUID } from "node:crypto";
import { createRawArchive } from "./rawArchive.js";
import { bindExternalRaw } from "./externalRawArchive.js";
import { saveMacroBatch, listMacroReleases, releaseObservations, createMacroReader } from "./macro/store.js";
import { MACRO_GROUP_METADATA, MACRO_INDICATORS } from "./macro/indicators.js";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { boundedJson, parseJson, redactUrl, stableId, contentHash } from "./core/utils.js";
import { resolutionSignature, validAtPublication } from "./entities/resolve.js";
import { capture, preserveBaseline, recordLinks } from "./entities/evidence.js";
import { macroChangeRow, macroProducers } from "./macro/changeJournal.js";
import { initializeAtlasSchema } from "./atlasSchema.js";
import { publicSourceDefinition } from "./sources/definition.js";
import { applyEffectiveMediaPolicy, compareMedia, selectRepresentativeMedia } from "./documents/media.js";
import { evaluateDocumentPromotion, countriesForRegions, projectEventGeography, directImpactEvidenceForRegion } from "./atlasPromotion.js";
import { withDocumentClassification } from "./atlasClassification.js";
import { isRetractableNewsHint, NEWS_SOURCE } from "./entities/companyNewsRelevance.js";
import { documentNewsTime, DOCUMENT_NEWS_TIME_SQL } from "./documents/time.js";

const REGIONAL_RELEVANCE_CODES = new Set(["TW", "JP", "US", "EAST_ASIA"]);

// Both the lead and corroborating documents need their own publisher and use terms.
const NEWSROOM_DOCUMENT = `
  d.id AS document_id, d.title,
  COALESCE(json_extract(d.raw_metadata_json, '$.rights.verbatim_lead_text'), d.summary) AS summary,
  d.published_at, d.publisher_key,
  d.canonical_url AS representative_url, d.source_id, s.name AS representative_source,
  s.attribution AS source_attribution,
  json_extract(d.raw_metadata_json, '$.rights.requires_unmodified_display') AS unmodified,
  json_extract(d.raw_metadata_json, '$.rights.attribution_required') AS attribution_required,
  json_extract(d.raw_metadata_json, '$.rights.verbatim_lead') AS verbatim_lead,
  json_extract(d.raw_metadata_json, '$.rights.local_summary_allowed') AS local_summary_allowed,
  json_extract(d.raw_metadata_json, '$.rights.license_url') AS license_url,
  json_extract(d.raw_metadata_json, '$.rights.author') AS credit_author`;

export function openAtlasStore(dbPath, { readOnly = false, macroCatalog = null } = {}) {
  if (!readOnly) mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath, { readOnly });
  const external = bindExternalRaw(db, dbPath, readOnly);
  if (!readOnly) initializeAtlasSchema(db);
  const store = new AtlasStore(db, dbPath);
  store.externalRaw = external;
  if (!readOnly) store.rawArchive = createRawArchive(db, external);
  store.macroCatalog = macroCatalog || { groups: MACRO_GROUP_METADATA, indicators: MACRO_INDICATORS };
  return store;
}

class AtlasStore {
  constructor(db, dbPath) {
    db.function("atlas_direct_impact_evidence", { deterministic: true }, (region, score, reasons, evidence) =>
      JSON.stringify(directImpactEvidenceForRegion({ region_code: region, score,
        reason_codes: parseJson(reasons, null), evidence: parseJson(evidence, null) })));
    this.db = db;
    this.dbPath = dbPath;
    this.rawFetchTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='raw_fetch_records'").get()
      ? "raw_fetch_records" : "raw_fetches";
    this.transactionDepth = 0;
    this.macro = createMacroReader(db);
  }

  close() {
    this.db.close();
    this.externalRaw?.close();
  }

  saveMacroBatch(batch, lineage) {
    return this.transaction(() => saveMacroBatch(this, batch, lineage));
  }

  dailyDocuments(company, sources, since, now) {
    const filings = ["twse-material-info","sec-current-filings","sec-issuer-submissions"];
    const direct = sources.filter(id => !filings.includes(id));
    const marks = direct.map(() => "?").join(",");
    const selected = sources.map(() => "?").join(",");
    return this.db.prepare(`
      SELECT ${NEWSROOM_DOCUMENT}, d.first_seen_at, d.external_id,
        json_extract(d.raw_metadata_json,'$.document_type') AS federal_type
      FROM documents d JOIN sources s ON d.source_id=s.id
      WHERE d.id IN (
        SELECT id FROM documents WHERE source_id IN (${marks})
        UNION SELECT document_id FROM document_entity_mentions WHERE entity_id=? AND role='issuer'
      ) -- Unary + keeps SQLite on document IDs instead of scanning all SEC filings per issuer.
      AND +d.source_id IN (${selected}) AND d.first_seen_at BETWEEN ? AND ?
        AND (d.published_at IS NULL OR d.published_at<=?)
      ORDER BY COALESCE(d.published_at,d.first_seen_at) DESC,d.id
    `).all(...direct, company, ...sources, since, now, now);
  }

  priorReading(indicator, period, now) {
    return this.db.prepare(`SELECT actual,reference_period FROM macro_observations
      WHERE indicator_id=? AND reference_period<? AND fetched_at<=?
      ORDER BY period_end DESC, sequence DESC LIMIT 1`).get(indicator,period,now);
  }

  listMacroReleases(filters) { return listMacroReleases(this.db, filters); }

  getMacroRelease(id) { return this.db.prepare("SELECT * FROM macro_releases WHERE id=?").get(id) || null; }

  getMacroReleaseObservations(id, asOf) { return releaseObservations(this.db, id, asOf); }

  wakeMacroSchedule(sourceId, nextDueAt, now) {
    this.db.prepare("UPDATE source_schedule_state SET next_due_at=?,updated_at=? WHERE source_id=? AND lease_owner IS NULL AND consecutive_failures=0 AND next_due_at>?")
      .run(nextDueAt, now, sourceId, nextDueAt);
  }

  transaction(callback) {
    const nested = this.transactionDepth > 0;
    const savepoint = `atlas_nested_${this.transactionDepth}`;
    this.db.exec(nested ? `SAVEPOINT ${savepoint}` : "BEGIN IMMEDIATE");
    this.transactionDepth++;
    try {
      const value = callback();
      this.db.exec(nested ? `RELEASE ${savepoint}` : "COMMIT");
      return value;
    } catch (error) {
      this.db.exec(nested ? `ROLLBACK TO ${savepoint}` : "ROLLBACK");
      if (nested) this.db.exec(`RELEASE ${savepoint}`);
      throw error;
    } finally {
      this.transactionDepth--;
    }
  }

  registerSources(sources, now = new Date().toISOString()) {
    const statement = this.db.prepare(`
      INSERT INTO sources (
        id, name, provider_type, source_class, authority_class, document_type, catchup_mode,
        homepage, docs_url, attribution, policy_note, media_policy_json, enabled, disabled_reason,
        coverage_json, domains_json, languages_json, countries_json, cadence_ms, timeout_ms,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        provider_type = excluded.provider_type,
        source_class = excluded.source_class,
        authority_class = excluded.authority_class,
        document_type = excluded.document_type,
        catchup_mode = excluded.catchup_mode,
        homepage = excluded.homepage,
        docs_url = excluded.docs_url,
        attribution = excluded.attribution,
        policy_note = excluded.policy_note,
        media_policy_json = excluded.media_policy_json,
        coverage_json = excluded.coverage_json,
        enabled = excluded.enabled,
        disabled_reason = excluded.disabled_reason,
        domains_json = excluded.domains_json,
        languages_json = excluded.languages_json,
        countries_json = excluded.countries_json,
        cadence_ms = excluded.cadence_ms,
        timeout_ms = excluded.timeout_ms,
        updated_at = excluded.updated_at
    `);

    this.transaction(() => {
      for (const source of sources) {
        const value = publicSourceDefinition(source);
        statement.run(
          value.id,
          value.name,
          value.provider_type,
          value.source_class,
          value.authority_class,
          value.document_type,
          value.catchup_mode,
          value.homepage,
          value.docs_url,
          value.attribution,
          value.policy_note,
          JSON.stringify(value.media_policy || {}),
          value.enabled ? 1 : 0,
          value.disabled_reason,
          JSON.stringify(value.coverage || {}),
          JSON.stringify(value.domains || []),
          JSON.stringify(value.languages || []),
          JSON.stringify(value.countries || []),
          value.cadence_ms,
          value.timeout_ms,
          now,
          now
        );
      }
      // Existing roundup photos cannot be attributed to an individual story.
      this.db.exec(`UPDATE document_media SET display_policy='candidate',policy_reason='Headline roundup'
        WHERE display_policy='remote_embed' AND document_id IN
          (SELECT id FROM documents WHERE source_id IN ('yonhap-politics','yonhap-local','yonhap-society','yonhap-international')
            AND title LIKE '[연합뉴스 이 시각 헤드라인%')`);
      // A second edition can only corroborate while both policy contracts agree.
      this.db.exec(`UPDATE document_media SET display_policy='blocked',is_representative=0,
        policy_reason='Edition no longer authorized' WHERE document_id IN (
          SELECT a.document_id FROM media_original a JOIN raw_fetch_records f ON f.id=a.raw_fetch_id
          JOIN documents d ON d.id=a.document_id JOIN sources s ON s.id=f.source_id JOIN sources t ON t.id=d.source_id
          WHERE f.source_id<>d.source_id AND (s.enabled=0 OR t.enabled=0 OR s.attribution<>t.attribution
            OR s.media_policy_json<>t.media_policy_json))`);
    });
  }

  registerSourceTargets(sources, now = new Date().toISOString()) {
    const statement = this.db.prepare(`
      INSERT INTO source_targets (
        id, source_id, entity_id, security_id, identifier_namespace, identifier_authority,
        identifier_scope, identifier_value, request_key, enabled, priority_tier, cadence_ms,
        next_due_at, policy_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        entity_id = COALESCE(excluded.entity_id, source_targets.entity_id),
        security_id = COALESCE(excluded.security_id, source_targets.security_id),
        identifier_namespace = excluded.identifier_namespace,
        identifier_authority = excluded.identifier_authority,
        identifier_scope = excluded.identifier_scope,
        identifier_value = excluded.identifier_value,
        request_key = excluded.request_key,
        enabled = excluded.enabled,
        priority_tier = excluded.priority_tier,
        cadence_ms = excluded.cadence_ms,
        next_due_at = CASE
          WHEN excluded.enabled = 0 THEN NULL
          WHEN source_targets.enabled = 0 AND excluded.enabled = 1 THEN excluded.next_due_at
          WHEN excluded.source_id = 'sec-issuer-submissions'
            AND json_extract(excluded.policy_json, '$.sec_concepts') = 1
            AND COALESCE(json_extract(source_targets.policy_json, '$.sec_concepts'), 0) = 0 THEN excluded.next_due_at
          ELSE source_targets.next_due_at
        END,
        policy_json = excluded.policy_json,
        updated_at = excluded.updated_at
    `);
    this.transaction(() => {
      for (const source of sources) {
        if (!Array.isArray(source.targets)) continue;
        const declaredIds = [];
        for (const target of source.targets || []) {
          const identifier = target.identifier || {};
          const enabled = source.enabled && target.enabled !== false;
          declaredIds.push(target.id);
          const policy = { target_origin: "definition", ...(target.policy || {}) };
          statement.run(
            target.id,
            source.id,
            target.entityId || null,
            target.securityId || null,
            String(identifier.namespace || "ticker").toLowerCase(),
            String(identifier.authority || "").toUpperCase(),
            String(identifier.scope || identifier.authority || "").toUpperCase(),
            String(identifier.value || target.requestKey || "").trim(),
            String(target.requestKey || identifier.value || "").trim(),
            enabled ? 1 : 0,
            Number.isSafeInteger(target.priorityTier) ? target.priorityTier : 100,
            Math.max(60_000, Number(target.cadenceMs || source.cadenceMs || 0)),
            enabled ? now : null,
            boundedJson(policy, 8000),
            now,
            now
          );
        }
        const originClause = "COALESCE(json_extract(policy_json, '$.target_origin'), 'definition') = 'definition'";
        if (declaredIds.length > 0) {
          const placeholders = declaredIds.map(() => "?").join(", ");
          this.db.prepare(`UPDATE source_targets SET enabled = 0, next_due_at = NULL, updated_at = ? WHERE source_id = ? AND ${originClause} AND id NOT IN (${placeholders})`)
            .run(now, source.id, ...declaredIds);
        } else {
          this.db.prepare(`UPDATE source_targets SET enabled = 0, next_due_at = NULL, updated_at = ? WHERE source_id = ? AND ${originClause}`)
            .run(now, source.id);
        }
      }
    });
  }

  disableGeneratedSourceTargets(sourceId, now = new Date().toISOString()) {
    return Number(this.db.prepare(`
      UPDATE source_targets SET enabled = 0, next_due_at = NULL, updated_at = ?
      WHERE source_id = ? AND json_extract(policy_json, '$.target_origin') = 'canonical_master'
        AND (enabled <> 0 OR next_due_at IS NOT NULL)
    `).run(now, sourceId).changes || 0);
  }

  listCompanyNewsTargetCandidates(masterSources) {
    const snapshots = {};
    const incompleteMarkets = [];
    for (const [market, sourceId] of Object.entries(masterSources)) {
      const snapshot = this.db.prepare(`
        SELECT id, status, snapshot_complete, truncated, observed_at
        FROM entity_master_snapshots WHERE source_id = ? ORDER BY observed_at DESC, id DESC LIMIT 1
      `).get(sourceId);
      if (!snapshot || snapshot.status !== "complete" || !snapshot.snapshot_complete || snapshot.truncated) {
        incompleteMarkets.push(market);
      } else {
        snapshots[market] = snapshot;
      }
    }
    if (incompleteMarkets.length > 0) {
      return { complete: false, incomplete_markets: incompleteMarkets, snapshot_ids: {}, candidates: [] };
    }

    const candidates = [];
    for (const [market, snapshot] of Object.entries(snapshots)) {
      const rows = this.db.prepare(`
        SELECT company.id AS entity_id, security.id AS security_id,
          identifier.namespace, identifier.authority, identifier.scope,
          identifier.normalized_value AS value
        FROM entity_master_snapshot_members member
        JOIN entities security ON security.id = member.entity_id AND security.entity_type = 'security'
        JOIN entity_identifiers identifier ON identifier.entity_id = security.id
          AND identifier.namespace = 'ticker' AND identifier.status = 'active'
        JOIN entity_relations relation ON relation.to_entity_id = security.id
          AND relation.relation_type = 'listed_as' AND relation.status = 'active'
        JOIN entities company ON company.id = relation.from_entity_id AND company.entity_type = 'company'
        WHERE member.snapshot_id = ? AND upper(identifier.scope) = ?
        ORDER BY identifier.normalized_value, security.id
      `).all(snapshot.id, market);
      for (const row of rows) {
        candidates.push({
          id: `yahoo-tw-stock-news:${market}:${row.value}`,
          entity_id: row.entity_id,
          security_id: row.security_id,
          identifier: {
            namespace: row.namespace,
            authority: String(row.authority).toUpperCase(),
            scope: String(row.scope).toUpperCase(),
            value: row.value
          },
          request_key: row.value,
          market,
          snapshot_id: snapshot.id
        });
      }
    }
    return {
      complete: true,
      incomplete_markets: [],
      snapshot_ids: Object.fromEntries(Object.entries(snapshots).map(([market, snapshot]) => [market, snapshot.id])),
      candidates
    };
  }

  linkSourceTargetsToCandidates(sourceId, candidates, now = new Date().toISOString()) {
    const statement = this.db.prepare(`
      UPDATE source_targets SET entity_id = ?, security_id = ?, updated_at = ?
      WHERE id = ? AND source_id = ?
        AND COALESCE(json_extract(policy_json, '$.target_origin'), 'definition') = 'definition'
    `);
    let linked = 0;
    this.transaction(() => {
      for (const candidate of candidates) {
        linked += statement.run(candidate.entity_id, candidate.security_id, now, candidate.id, sourceId).changes;
      }
    });
    return linked;
  }

  reconcileGeneratedSourceTargets(source, candidates, options = {}) {
    const now = options.now || new Date().toISOString();
    const enabledIds = options.enabledIds || new Set();
    const candidateIds = new Set(candidates.map((candidate) => candidate.id));
    const statement = this.db.prepare(`
      INSERT INTO source_targets (
        id, source_id, entity_id, security_id, identifier_namespace, identifier_authority,
        identifier_scope, identifier_value, request_key, enabled, priority_tier, cadence_ms,
        next_due_at, policy_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        entity_id = excluded.entity_id, security_id = excluded.security_id,
        identifier_namespace = excluded.identifier_namespace,
        identifier_authority = excluded.identifier_authority,
        identifier_scope = excluded.identifier_scope,
        identifier_value = excluded.identifier_value,
        request_key = excluded.request_key,
        enabled = excluded.enabled,
        priority_tier = excluded.priority_tier,
        cadence_ms = excluded.cadence_ms,
        next_due_at = CASE
          WHEN excluded.enabled = 0 THEN NULL
          WHEN source_targets.enabled = 0 THEN excluded.next_due_at
          WHEN ? AND (source_targets.last_attempt_at IS NULL OR
              julianday(source_targets.last_attempt_at) + excluded.cadence_ms / 86400000.0 <= julianday(excluded.updated_at))
            AND (source_targets.backoff_until IS NULL OR source_targets.backoff_until <= excluded.updated_at)
            THEN min(coalesce(source_targets.next_due_at,excluded.next_due_at),excluded.next_due_at)
          ELSE source_targets.next_due_at
        END,
        policy_json = excluded.policy_json,
        updated_at = excluded.updated_at
    `);
    let enabled = 0;
    this.transaction(() => {
      for (const [index, candidate] of candidates.entries()) {
        const isEnabled = source.enabled && enabledIds.has(candidate.id);
        const priority = options.priorityIds?.indexOf(candidate.id) ?? -1;
        const cadence = Math.max(60_000, Number(options.cadenceMs || source.cadenceMs));
        if (isEnabled) enabled += 1;
        statement.run(
          candidate.id,
          source.id,
          candidate.entity_id,
          candidate.security_id,
          candidate.identifier.namespace,
          candidate.identifier.authority,
          candidate.identifier.scope,
          candidate.identifier.value,
          candidate.request_key,
          isEnabled ? 1 : 0,
          priority >= 0 ? 100 + priority : options.fullMaster ? 1000 : 1000 + index,
          cadence,
          isEnabled ? now : null,
          boundedJson({
            target_origin: "canonical_master",
            selection_reason: priority >= 0 ? "configured_priority" : options.fullMaster ? "complete_master" : "bounded_daily_rotation",
            usage_context: "personal_noncommercial",
            query_scope: `${candidate.identifier.authority}:${candidate.identifier.value}`,
            master_snapshot_id: candidate.snapshot_id,
            master_snapshot_ids: options.snapshotIds || {}
          }, 8000),
          now,
          now,
          options.fullMaster ? 1 : 0
        );
      }
      const existing = this.db.prepare(`
        SELECT id FROM source_targets
        WHERE source_id = ? AND json_extract(policy_json, '$.target_origin') = 'canonical_master'
      `).all(source.id);
      for (const row of existing) {
        if (candidateIds.has(row.id)) continue;
        this.db.prepare("UPDATE source_targets SET enabled = 0, next_due_at = NULL, updated_at = ? WHERE id = ?")
          .run(now, row.id);
      }
    });
    return { generated_count: candidates.length, enabled_dynamic_count: enabled };
  }

  listDueSourceTargets(sourceId, now = new Date().toISOString(), limit = 10) {
    return this.db.prepare(`
      SELECT * FROM source_targets
      WHERE source_id = ? AND enabled = 1 AND next_due_at IS NOT NULL AND next_due_at <= ?
        AND (backoff_until IS NULL OR backoff_until <= ?)
      ORDER BY priority_tier ASC, next_due_at ASC, id ASC
      LIMIT ?
    `).all(sourceId, now, now, Math.max(1, Math.min(100, Number(limit) || 10))).map(sourceTargetRow);
  }

  listSourceTargets(sourceId) {
    return this.db.prepare("SELECT * FROM source_targets WHERE source_id = ? ORDER BY priority_tier, id")
      .all(sourceId).map(sourceTargetRow);
  }

  beginSourceTargetRun(sourceRunId, target, now = new Date().toISOString()) {
    const id = `source-target-run:${randomUUID()}`;
    this.db.prepare(`
      INSERT INTO source_target_runs (id, source_target_id, source_run_id, started_at, status)
      VALUES (?, ?, ?, ?, 'running')
    `).run(id, target.id, sourceRunId, now);
    return id;
  }

  finishSourceTargetRun(runId, outcome) {
    const finishedAt = outcome.finishedAt || new Date().toISOString();
    this.transaction(() => {
      this.db.prepare(`
        UPDATE source_target_runs SET finished_at = ?, status = ?, http_status = ?, item_count = ?,
          error_type = ?, error_message = ?, duration_ms = ?, warnings_json = ? WHERE id = ?
      `).run(
        finishedAt,
        outcome.status,
        outcome.httpStatus ?? null,
        Math.max(0, Number(outcome.itemCount || 0)),
        outcome.errorType || null,
        outcome.errorMessage ? String(outcome.errorMessage).slice(0, 2000) : null,
        Number.isFinite(outcome.durationMs) ? Math.max(0, Math.round(outcome.durationMs)) : null,
        boundedJson(outcome.warnings || [], 8000),
        runId
      );
      this.db.prepare(`
        UPDATE source_targets SET next_due_at = ?, consecutive_failures = ?, backoff_until = ?,
          last_attempt_at = ?, last_success_at = COALESCE(?, last_success_at),
          last_match_at = COALESCE(?, last_match_at), last_outcome = ?, updated_at = ?
        WHERE id = (SELECT source_target_id FROM source_target_runs WHERE id = ?)
      `).run(
        outcome.nextDueAt,
        Math.max(0, Number(outcome.consecutiveFailures || 0)),
        outcome.backoffUntil || null,
        finishedAt,
        outcome.successAt || null,
        outcome.matchAt || null,
        outcome.status,
        finishedAt,
        runId
      );
    });
  }

  settleInterruptedTargetRuns() {
    // The parent receipt is authoritative. A historical interruption provides no
    // evidence of a completed target fetch and must leave its retry due.
    return this.db.prepare(`
      UPDATE source_target_runs AS child SET status = 'failed',
        finished_at = parent.finished_at, error_type = 'ProcessInterrupted', error_message = parent.error_message
      FROM source_runs AS parent
      WHERE child.source_run_id = parent.id AND child.status = 'running'
        AND parent.status = 'failed' AND parent.error_type = 'ProcessInterrupted'
        AND parent.finished_at IS NOT NULL
    `).run().changes;
  }

  // Replay is not a poll. Only the original feed observation starts its
  // TTL. Seek recent runs by source/time and fetch metadata by run ID,
  // without decoding payloads or scanning the archive.
  publisherNextPollAt(sourceId, now) {
    if (sourceId !== "ttv-latest") return null;
    const ttl = this.db.prepare("SELECT cadence_ms FROM sources WHERE id=?").get(sourceId)?.cadence_ms;
    if (!ttl) return null;
    const minute = 60000;
    const since = new Date(Date.parse(now) - ttl - minute).toISOString();
    const captured = this.db.prepare(`
      SELECT max(f.fetched_at) at FROM source_runs r CROSS JOIN raw_fetch_records f
      WHERE r.source_id=? AND r.started_at>=? AND r.trigger_kind='publisher_replay'
        AND f.source_run_id=r.id AND f.source_id=r.source_id
    `).get(sourceId,since).at;
    const last = this.db.prepare(`
      SELECT coalesce(finished_at,started_at) at FROM source_runs
      WHERE source_id=? AND trigger_kind NOT IN ('issuer_history','publisher_replay')
        AND status<>'disabled' ORDER BY started_at DESC LIMIT 1
    `).get(sourceId)?.at;
    const observed = [captured,last].filter(Boolean).sort().at(-1);
    if (!observed) return null;
    const due = new Date(Math.ceil((Date.parse(observed)+ttl)/minute)*minute).toISOString();
    return due > now ? due : null;
  }

  initializeScheduleState(sources, options = {}) {
    this.settleInterruptedTargetRuns();
    const now = options.now || new Date().toISOString();
    const collectOnStart = options.collectOnStart !== false;
    const selectState = this.db.prepare("SELECT * FROM source_schedule_state WHERE source_id = ?");
    const selectLastRun = this.db.prepare(`
      SELECT
        MAX(finished_at) AS last_attempt_at,
        MAX(CASE WHEN status IN ('success', 'partial') THEN finished_at END) AS last_success_at
      FROM source_runs WHERE source_id = ? AND trigger_kind NOT IN ('issuer_history','publisher_replay')
    `);
    const insertState = this.db.prepare(`
      INSERT INTO source_schedule_state (
        source_id, next_due_at, lease_owner, lease_expires_at, consecutive_failures,
        backoff_until, last_attempt_at, last_success_at, last_outcome,
        last_gap_status, last_catchup_from, last_catchup_to, updated_at
      ) VALUES (?, ?, NULL, NULL, 0, NULL, ?, ?, NULL, 'none', NULL, NULL, ?)
    `);
    const disableState = this.db.prepare(`
      UPDATE source_schedule_state SET next_due_at = NULL, lease_owner = NULL,
        lease_expires_at = NULL, backoff_until = NULL, updated_at = ? WHERE source_id = ?
    `);
    const enableState = this.db.prepare(`
      UPDATE source_schedule_state SET next_due_at = ?, updated_at = ?
      WHERE source_id = ? AND next_due_at IS NULL
    `);
    const seedState = this.db.prepare(`
      UPDATE source_schedule_state SET next_due_at = ?,
        last_attempt_at = COALESCE(last_attempt_at, ?),
        last_success_at = COALESCE(last_success_at, ?), updated_at = ?
      WHERE source_id = ? AND last_outcome IS NULL
    `);

    this.transaction(() => {
      for (const source of sources) {
        const existing = selectState.get(source.id);
        const history = selectLastRun.get(source.id);
        if (!existing) {
          const nextDueAt = source.enabled
            ? initialNextDue(now, history.last_success_at, source.cadenceMs, collectOnStart)
            : null;
          insertState.run(source.id, nextDueAt, history.last_attempt_at || null, history.last_success_at || null, now);
        } else if (!source.enabled) {
          disableState.run(now, source.id);
        } else {
          const shouldCollectImmediately = collectOnStart && !history.last_attempt_at;
          const nextDueAt = initialNextDue(
            now,
            existing.last_success_at || history.last_success_at,
            source.cadenceMs,
            shouldCollectImmediately
          );
          if (!existing.last_outcome) {
            seedState.run(nextDueAt, history.last_attempt_at || null, history.last_success_at || null, now, source.id);
          } else {
            enableState.run(nextDueAt, now, source.id);
          }
        }
        if (source.enabled && source.minimumPollMs) {
          const due = this.publisherNextPollAt(source.id,now);
          if (due) this.db.prepare(`UPDATE source_schedule_state SET next_due_at=?
            WHERE source_id=? AND next_due_at<? AND lease_owner IS NULL`).run(due,source.id,due);
        }
        // Existing reader history jobs were deferred by a full live
        // cadence. Wake only legacy pending successes, never a retry/lease.
        if (source.enabled && source.readerHistory) this.db.prepare(`UPDATE source_schedule_state SET next_due_at=?
          WHERE source_id=? AND lease_owner IS NULL AND backoff_until IS NULL AND next_due_at>?
            AND last_outcome='success' AND EXISTS (SELECT 1 FROM source_recovery r
              WHERE r.source_id=source_schedule_state.source_id AND r.next_page>0 AND r.page_keys_json='{}'
                AND r.provider_retry_at IS NULL AND r.local_retry_at IS NULL)`).run(now,source.id,now);
        if (source.enabled && source.id === "gdelt-doc") seedLegacyDocWindows(this.db, source, now);
      }
    });
  }

  listDueSchedules(now = new Date().toISOString(), limit = 20) {
    return this.db
      .prepare(`
        SELECT ss.*, s.cadence_ms
        FROM source_schedule_state ss JOIN sources s ON s.id = ss.source_id
        WHERE s.enabled = 1 AND ss.next_due_at IS NOT NULL AND ss.next_due_at <= ?
          AND (ss.lease_expires_at IS NULL OR ss.lease_expires_at <= ?)
        ORDER BY ss.next_due_at, ss.source_id LIMIT ?
      `)
      .all(now, now, Math.max(1, Number(limit) || 20))
      .map(scheduleRow);
  }

  getScheduleState(sourceId) {
    const row = this.db
      .prepare(`
        SELECT ss.*, s.cadence_ms FROM source_schedule_state ss
        JOIN sources s ON s.id = ss.source_id WHERE ss.source_id = ?
      `)
      .get(sourceId);
    return row ? scheduleRow(row) : null;
  }

  listScheduleStates() {
    return this.db
      .prepare(`
        SELECT ss.*, s.cadence_ms FROM source_schedule_state ss
        JOIN sources s ON s.id = ss.source_id ORDER BY ss.next_due_at, ss.source_id
      `)
      .all()
      .map(scheduleRow);
  }

  claimSchedule(sourceId, owner, now, leaseExpiresAt) {
    if (this.publisherNextPollAt(sourceId,now)) return null;
    const result = this.db
      .prepare(`
        UPDATE source_schedule_state SET lease_owner = ?, lease_expires_at = ?, updated_at = ?
        WHERE source_id = ? AND next_due_at IS NOT NULL AND next_due_at <= ?
          AND (lease_expires_at IS NULL OR lease_expires_at <= ?)
      `)
      .run(owner, leaseExpiresAt, now, sourceId, now, now);
    return result.changes > 0 ? this.getScheduleState(sourceId) : null;
  }

  markSchedulesDue(sourceIds, now = new Date().toISOString()) {
    const ids = [...new Set(sourceIds)].filter(Boolean);
    if (ids.length === 0) return 0;
    const statement = this.db.prepare(`
      UPDATE source_schedule_state SET next_due_at = ?, backoff_until = NULL, updated_at = ?
      WHERE source_id = ? AND lease_owner IS NULL
        AND NOT EXISTS (SELECT 1 FROM source_recovery r WHERE r.source_id=source_schedule_state.source_id
          AND (r.provider_retry_at > ? OR (r.source_id IN ('gdelt-doc','openai-news','huggingface-blog') AND r.local_retry_at > ?)))
    `);
    let changes = 0;
    this.transaction(() => {
      for (const sourceId of ids) {
        if (!this.publisherNextPollAt(sourceId,now)) changes += statement.run(now, now, sourceId, now, now).changes;
      }
    });
    return changes;
  }

  completeSchedule(sourceId, owner, outcome) {
    const result = this.db
      .prepare(`
        UPDATE source_schedule_state SET
          next_due_at = ?, lease_owner = NULL, lease_expires_at = NULL,
          consecutive_failures = ?, backoff_until = ?, last_attempt_at = ?,
          last_success_at = COALESCE(?, last_success_at), last_outcome = ?,
          last_gap_status = ?, last_catchup_from = ?, last_catchup_to = ?, updated_at = ?
        WHERE source_id = ? AND lease_owner = ?
      `)
      .run(
        outcome.nextDueAt,
        outcome.consecutiveFailures,
        outcome.backoffUntil || null,
        outcome.attemptedAt,
        outcome.successAt || null,
        outcome.status,
        outcome.gapStatus || "none",
        outcome.catchupFrom || null,
        outcome.catchupTo || null,
        outcome.attemptedAt,
        sourceId,
        owner
      );
    return result.changes > 0;
  }

  recoverExpiredSchedules(now = new Date().toISOString(), liveOwner = null, activeSources = []) {
    const expired = this.db
      .prepare(`
        SELECT ss.source_id, ss.lease_owner, ss.consecutive_failures, s.cadence_ms
        FROM source_schedule_state ss JOIN sources s ON s.id = ss.source_id
        WHERE ss.lease_owner IS NOT NULL AND ss.lease_expires_at <= ?
      `)
      .all(now)
      .filter(entry => entry.lease_owner !== liveOwner || !activeSources.includes(entry.source_id));
    if (expired.length === 0) return [];

    this.transaction(() => {
      const failRun = this.db.prepare(`
        UPDATE source_runs SET finished_at = ?, status = 'failed', error_type = 'ProcessInterrupted',
          error_message = 'Scheduler lease expired before the source run completed.'
        WHERE source_id = ? AND scheduler_owner = ? AND status = 'running'
      `);
      const release = this.db.prepare(`
        UPDATE source_schedule_state SET lease_owner = NULL, lease_expires_at = NULL,
          consecutive_failures = ?, next_due_at = ?, backoff_until = ?,
          last_outcome = 'interrupted', updated_at = ? WHERE source_id = ? AND lease_owner = ?
      `);
      for (const entry of expired) {
        const failures = Number(entry.consecutive_failures || 0) + 1;
        const delayMs = Math.min(24 * 60 * 60 * 1000, Math.max(60_000, Number(entry.cadence_ms || 0)) * 2 ** Math.min(10, failures - 1));
        const nextDueAt = new Date(Date.parse(now) + delayMs).toISOString();
        failRun.run(now, entry.source_id, entry.lease_owner);
        release.run(failures, nextDueAt, nextDueAt, now, entry.source_id, entry.lease_owner);
      }
      this.settleInterruptedTargetRuns();
    });
    return expired.map((entry) => entry.source_id);
  }

  releaseScheduleLeases(owner, now = new Date().toISOString()) {
    return this.db
      .prepare(`
        UPDATE source_schedule_state SET lease_owner = NULL, lease_expires_at = NULL, updated_at = ?
        WHERE lease_owner = ?
      `)
      .run(now, owner).changes;
  }

  getHttpValidator(sourceId, requestUrl, successfulOnly = false) {
    const row = this.db
      .prepare(`
        SELECT rf.etag, rf.last_modified FROM raw_fetches rf
        CROSS JOIN source_runs sr ON sr.id = rf.source_run_id
        WHERE rf.source_id = ? AND rf.request_url = ? AND sr.trigger_kind NOT IN ('issuer_history','publisher_replay')
          AND ${successfulOnly ? "sr.status = 'success'" : "sr.status IN ('success', 'partial')"}
          AND (rf.etag IS NOT NULL OR rf.last_modified IS NOT NULL)
        ORDER BY rf.fetched_at DESC LIMIT 1
      `)
      .get(sourceId, redactUrl(requestUrl));
    return row ? { etag: row.etag || null, lastModified: row.last_modified || null } : null;
  }

  beginSourceRun(source, now = new Date().toISOString(), metadata = {}) {
    const id = `run:${randomUUID()}`;
    const status = source.enabled ? "running" : "disabled";
    this.db
      .prepare(`
        INSERT INTO source_runs (
          id, source_id, started_at, finished_at, status, error_type, error_message,
          trigger_kind, scheduler_owner, scheduled_for_at, catchup_mode,
          catchup_from, catchup_to, gap_status, not_modified
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
      `)
      .run(
        id,
        source.id,
        now,
        source.enabled ? null : now,
        status,
        source.enabled ? null : "ConfigurationDisabled",
        source.disabledReason,
        metadata.triggerKind || "manual",
        metadata.schedulerOwner || null,
        metadata.scheduledForAt || null,
        metadata.catchupMode || source.catchupMode || "latest_only",
        metadata.catchupFrom || null,
        metadata.catchupTo || null,
        metadata.gapStatus || "none"
      );
    return id;
  }

  finishSourceRun(runId, result) {
    const statement = this.db.prepare(`
      UPDATE source_runs
      SET finished_at = ?, status = ?, http_status = ?, item_count = ?, inserted_count = ?,
          updated_count = ?, error_type = ?, error_message = ?, duration_ms = ?
          , not_modified = ?, upstream_item_count = ?, processed_item_count = ?,
          document_count = ?, entity_count = ?, relation_count = ?,
          intentionally_skipped_count = ?, failed_count = ?, truncated = ?, warnings_json = ?
      WHERE id = ?
    `);
    statement.run(
      result.finishedAt,
      result.status,
      result.httpStatus ?? null,
      result.itemCount ?? 0,
      result.insertedCount ?? 0,
      result.updatedCount ?? 0,
      result.errorType ?? null,
      result.errorMessage ?? null,
      result.durationMs ?? null,
      result.notModified ? 1 : 0,
      result.upstreamItemCount ?? null,
      result.processedItemCount ?? null,
      result.documentCount ?? 0,
      result.entityCount ?? 0,
      result.relationCount ?? 0,
      result.intentionallySkippedCount ?? 0,
      result.failedCount ?? 0,
      result.truncated ? 1 : 0,
      boundedJson(result.warnings || [], 8000),
      runId
    );
  }

  saveRawFetches(runId, sourceId, fetches, fetchedAt = new Date().toISOString()) {
    const statement = this.db.prepare(`
      INSERT INTO raw_fetch_records (
        id, source_run_id, source_id, fetched_at, request_url, http_status,
        content_type, etag, last_modified, content_hash, payload_digest, payload_truncated
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING
    `);
    const ids = [];
    return this.transaction(() => {
      for (const fetch of fetches || []) {
        const existing = this.db.prepare("SELECT source_run_id FROM raw_fetch_records WHERE id=?").get(fetch.id);
        const id = existing && existing.source_run_id !== runId ? stableId("raw", `${fetch.id}|${runId}`) : fetch.id;
        if (existing && (id === fetch.id || this.db.prepare("SELECT 1 FROM raw_fetch_records WHERE id=?").get(id))) {
          ids.push(id);
          continue;
        }
        statement.run(
          id,
          runId,
          sourceId,
          fetchedAt,
          fetch.request_url,
          fetch.http_status,
          fetch.content_type,
          fetch.etag,
          fetch.last_modified,
          fetch.content_hash,
          this.rawArchive.intern(fetch.payload_text == null ? null : Buffer.from(fetch.payload_text, "utf8")),
          fetch.payload_truncated
        );
        ids.push(id);
      }
      return ids;
    });
  }

  ingestEntityMaster({ entities = [], relations = [], sourceId, sourceRunId, rawFetchIds = [], completeness = {}, warnings = [] }, now) {
    const timestamp = now || new Date().toISOString();
    return this.transaction(() => {
      const entityIds = [];
      const identifierIds = [];
      for (const entity of entities) {
        const existing = this.db.prepare("SELECT * FROM entities WHERE id = ?").get(entity.id);
        const metadata = { ...parseJson(existing?.metadata_json, {}), ...(entity.metadata || {}) };
        this.db.prepare(`
          INSERT INTO entities (id, entity_type, canonical_name, country_code, metadata_json, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            entity_type = CASE WHEN ? THEN excluded.entity_type ELSE entities.entity_type END,
            canonical_name = CASE WHEN ? THEN excluded.canonical_name ELSE entities.canonical_name END,
            country_code = COALESCE(excluded.country_code, entities.country_code),
            metadata_json = excluded.metadata_json,
            updated_at = excluded.updated_at
        `).run(
          entity.id,
          entity.entity_type,
          entity.canonical_name,
          entity.country_code || null,
          boundedJson(metadata),
          existing?.created_at || timestamp,
          timestamp,
          entity.allow_canonical_update ? 1 : 0,
          entity.allow_canonical_update ? 1 : 0
        );
        entityIds.push(entity.id);

        const aliasStatement = this.db.prepare(`
          INSERT INTO entity_aliases (
            entity_id, alias, language, normalized_alias, alias_type, source_id, source_run_id,
            raw_fetch_id, method, confidence, valid_from, valid_to, status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(entity_id, alias) DO UPDATE SET
            language = COALESCE(excluded.language, entity_aliases.language),
            normalized_alias = excluded.normalized_alias, alias_type = excluded.alias_type,
            source_id = excluded.source_id, source_run_id = excluded.source_run_id,
            raw_fetch_id = excluded.raw_fetch_id, method = excluded.method,
            confidence = excluded.confidence, valid_from = excluded.valid_from,
            valid_to = excluded.valid_to, status = excluded.status, updated_at = excluded.updated_at
        `);
        for (const alias of entity.aliases || []) {
          aliasStatement.run(
            entity.id, alias.alias, alias.language || null, alias.normalized_alias, alias.alias_type || "name",
            sourceId || null, sourceRunId || null, rawFetchIds[alias.raw_fetch_index ?? entity.raw_fetch_index ?? 0] || null,
            alias.method || "official_master", alias.confidence ?? 1, alias.valid_from || null, alias.valid_to || null,
            alias.status || "active", timestamp, timestamp
          );
        }

        const identifierStatement = this.db.prepare(`
          INSERT INTO entity_identifiers (
            id, entity_id, namespace, authority, scope, normalized_value, display_value,
            status, valid_from, valid_to, source_id, source_run_id, raw_fetch_id,
            confidence, method, metadata_json, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            entity_id = excluded.entity_id, display_value = excluded.display_value, status = excluded.status,
            valid_from = excluded.valid_from, valid_to = excluded.valid_to, source_id = excluded.source_id,
            source_run_id = excluded.source_run_id, raw_fetch_id = excluded.raw_fetch_id,
            confidence = excluded.confidence, method = excluded.method,
            metadata_json = excluded.metadata_json, updated_at = excluded.updated_at
        `);
        for (const identifier of entity.identifiers || []) {
          identifierStatement.run(
            identifier.id, entity.id, identifier.namespace, identifier.authority, identifier.scope || "",
            identifier.normalized_value, identifier.display_value, identifier.status || "active",
            identifier.valid_from || null, identifier.valid_to || null, sourceId || null, sourceRunId || null,
            rawFetchIds[identifier.raw_fetch_index ?? entity.raw_fetch_index ?? 0] || null,
            identifier.confidence ?? 1, identifier.method || "official_identifier",
            boundedJson(identifier.metadata || {}), timestamp, timestamp
          );
          identifierIds.push(identifier.id);
        }
      }

      const relationStatement = this.db.prepare(`
        INSERT INTO entity_relations (
          id, from_entity_id, to_entity_id, relation_type, source_id, source_run_id, raw_fetch_id,
          confidence, method, valid_from, valid_to, status, metadata_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET confidence = excluded.confidence, method = excluded.method,
          valid_from = excluded.valid_from, valid_to = excluded.valid_to, status = excluded.status,
          metadata_json = excluded.metadata_json, source_run_id = excluded.source_run_id,
          raw_fetch_id = excluded.raw_fetch_id, updated_at = excluded.updated_at
      `);
      for (const relation of relations) {
        relationStatement.run(
          relation.id, relation.from_entity_id, relation.to_entity_id, relation.relation_type,
          sourceId || null, sourceRunId || null, rawFetchIds[relation.raw_fetch_index ?? 0] || null,
          relation.confidence ?? 1, relation.method || "official_relation", relation.valid_from || null,
          relation.valid_to || null, relation.status || "active", boundedJson(relation.metadata || {}), timestamp, timestamp
        );
      }

      let snapshotId = null;
      if (sourceId && sourceRunId && (completeness.snapshot_complete || completeness.status)) {
        snapshotId = stableId("entity-snapshot", `${sourceId}|${sourceRunId}`);
        this.db.prepare(`
          INSERT INTO entity_master_snapshots (
            id, source_id, source_run_id, status, snapshot_complete, truncated,
            upstream_item_count, member_count, content_hash, warnings_json, observed_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          snapshotId, sourceId, sourceRunId, completeness.status || "unknown",
          completeness.snapshot_complete ? 1 : 0, completeness.truncated ? 1 : 0,
          completeness.upstream_item_count ?? null, new Set(entityIds).size,
          stableId("snapshot-content", [...new Set(entityIds)].sort().join("|")), boundedJson(warnings, 8000), timestamp, timestamp
        );
        const memberStatement = this.db.prepare(`
          INSERT INTO entity_master_snapshot_members (snapshot_id, entity_id, identifier_id, observed_status, metadata_json)
          VALUES (?, ?, ?, 'active', '{}')
        `);
        const snapshotMembers = new Map();
        for (const entity of entities) {
          const current = snapshotMembers.get(entity.id);
          snapshotMembers.set(entity.id, current || entity.identifiers?.[0]?.id || null);
        }
        for (const [entityId, identifierId] of snapshotMembers) memberStatement.run(snapshotId, entityId, identifierId);
      }
      return { entityIds, identifierIds, relationCount: relations.length, snapshotId };
    });
  }

  ingestEntityMasterItem({ entities = [], relations = [], sourceId, sourceRunId, rawFetchIds = [] }, now) {
    return this.ingestEntityMaster({
      entities,
      relations,
      sourceId,
      sourceRunId,
      rawFetchIds,
      completeness: {},
      warnings: []
    }, now);
  }

  finalizeEntityMasterSnapshot({ sourceId, sourceRunId, members = [], completeness = {}, warnings = [] }, now) {
    if (!sourceId || !sourceRunId) throw new TypeError("Entity master snapshot requires sourceId and sourceRunId");
    const timestamp = now || new Date().toISOString();
    const uniqueMembers = new Map();
    for (const member of members) {
      if (!member?.entityId) continue;
      const current = uniqueMembers.get(member.entityId);
      uniqueMembers.set(member.entityId, current || member.identifierId || null);
    }
    return this.transaction(() => {
      const snapshotId = stableId("entity-snapshot", `${sourceId}|${sourceRunId}`);
      this.db.prepare(`
        INSERT INTO entity_master_snapshots (
          id, source_id, source_run_id, status, snapshot_complete, truncated,
          upstream_item_count, member_count, content_hash, warnings_json, observed_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        snapshotId,
        sourceId,
        sourceRunId,
        completeness.status || "unknown",
        completeness.snapshot_complete ? 1 : 0,
        completeness.truncated ? 1 : 0,
        completeness.upstream_item_count ?? null,
        uniqueMembers.size,
        stableId("snapshot-content", [...uniqueMembers.keys()].sort().join("|")),
        boundedJson(warnings, 8000),
        timestamp,
        timestamp
      );
      const statement = this.db.prepare(`
        INSERT INTO entity_master_snapshot_members (snapshot_id, entity_id, identifier_id, observed_status, metadata_json)
        VALUES (?, ?, ?, 'active', '{}')
      `);
      for (const [entityId, identifierId] of uniqueMembers) statement.run(snapshotId, entityId, identifierId);
      return snapshotId;
    });
  }

  beginEntityResolutionRun(documentId, now = new Date().toISOString(), version = "1.0.0") {
    const id = `resolution:${randomUUID()}`;
    this.db.prepare(`
      INSERT INTO entity_resolution_runs (id, method, version, input_scope, started_at)
      VALUES (?, 'structured-identifier-then-exact-name', ?, ?, ?)
    `).run(id, version, `document:${documentId}`, now);
    return id;
  }

  finishEntityResolutionRun(runId, result, now = new Date().toISOString()) {
    this.db.prepare(`
      UPDATE entity_resolution_runs SET finished_at = ?, resolved_count = ?, unresolved_count = ?,
        ambiguous_count = ?, error_count = ?, warnings_json = ? WHERE id = ?
    `).run(now, result.resolvedCount || 0, result.unresolvedCount || 0, result.ambiguousCount || 0, result.errorCount || 0, boundedJson(result.warnings || [], 8000), runId);
  }

  findEntityByIdentifier({ namespace, authority, scope = "", normalizedValue }, publishedAt) {
    const row = this.db.prepare(`
      SELECT en.*, ei.id AS identifier_id, ei.valid_from, ei.valid_to FROM entity_identifiers ei
      JOIN entities en ON en.id = ei.entity_id
      WHERE ei.namespace = ? AND ei.authority = ? AND ei.scope = ?
        AND ei.normalized_value = ? AND ei.status = 'active'
      LIMIT 2
    `).all(namespace, authority, scope, normalizedValue);
    return row.length === 1 && validAtPublication(row[0], publishedAt) ? entityRow(row[0]) : null;
  }

  findEntitiesByExactName(normalizedName, publishedAt, aliasesOnly = false) {
    // Apply time bounds before limiting candidates. A historical homonym must
    // neither mask a valid alias nor be promoted by taking the first match.
    const rows = this.db.prepare(`
      SELECT en.*, NULL valid_from, NULL valid_to FROM entities en
      WHERE ? AND lower(trim(en.canonical_name)) = ?
      UNION ALL
      SELECT en.*, ea.valid_from, ea.valid_to FROM entity_aliases ea JOIN entities en ON en.id = ea.entity_id
      WHERE ea.normalized_alias = ? AND ea.status = 'active'
      ORDER BY id
    `).all(aliasesOnly ? 0 : 1, normalizedName, normalizedName);
    const matches = rows.filter(row => validAtPublication(row, publishedAt));
    const candidates = [...new Map(matches.map(row => [row.id, entityRow(row)])).values()];
    return aliasesOnly ? candidates : candidates.slice(0, 3);
  }

  replaceDocumentEntityMentions(documentId, mentions, unresolved, lineage, resolutionRunId, now = new Date().toISOString()) {
    this.transaction(() => {
      preserveBaseline(this.db,documentId);
      this.db.prepare("DELETE FROM document_entity_mentions WHERE document_id = ?").run(documentId);
      this.db.prepare("DELETE FROM unresolved_entity_mentions WHERE document_id = ? AND resolved_at IS NULL").run(documentId);
      const mentionStatement = this.db.prepare(`
        INSERT INTO document_entity_mentions (
          document_id, entity_id, role, method, confidence, matched_text, resolution_run_id,
          source_id, source_run_id, raw_fetch_id, metadata_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const mention of mentions) mentionStatement.run(
        documentId, mention.entity_id, mention.role, mention.method, mention.confidence,
        mention.matched_text || null, resolutionRunId, lineage.sourceId || null, lineage.sourceRunId || null,
        lineage.rawFetchId || null, boundedJson(mention.metadata || {}), now, now
      );
      const unresolvedStatement = this.db.prepare(`
        INSERT INTO unresolved_entity_mentions (
          id, document_id, mention_text, normalized_text, reason, candidate_json, resolution_run_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const item of unresolved) unresolvedStatement.run(
        stableId("unresolved", `${documentId}|${item.normalized_text}|${resolutionRunId}`), documentId,
        item.mention_text, item.normalized_text, item.reason, boundedJson(item.candidates || []), resolutionRunId, now
      );
      recordLinks(this.db,documentId,lineage,resolutionRunId);
    });
  }

  refreshStoryEntityLinks(storyId, now = new Date().toISOString()) {
    const rows = this.db.prepare(`
      SELECT dem.entity_id, dem.role, MAX(dem.confidence) AS confidence,
        json_group_array(DISTINCT dem.document_id) AS evidence_ids
      FROM story_documents sd JOIN document_entity_mentions dem ON dem.document_id = sd.document_id
      WHERE sd.story_id = ? GROUP BY dem.entity_id, dem.role
    `).all(storyId);
    this.transaction(() => {
      this.db.prepare("DELETE FROM story_entity_links WHERE story_id = ?").run(storyId);
      const statement = this.db.prepare(`
        INSERT INTO story_entity_links (
          story_id, entity_id, relationship_type, relationship_confidence, relevance_score,
          entity_event_materiality, reason_codes_json, resolution_method, resolution_version,
          evidence_ids_json, first_detected_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'document-mention-fusion', '1.0.0', ?, ?, ?)
      `);
      for (const row of rows) {
        const direct = ["issuer", "subject", "regulator"].includes(row.role);
        statement.run(
          storyId, row.entity_id, row.role, Number(row.confidence), direct ? Number(row.confidence) : Number(row.confidence) * 0.7,
          direct ? "direct" : "contextual", boundedJson([`DOCUMENT_ROLE_${String(row.role).toUpperCase()}`]),
          row.evidence_ids || "[]", now, now
        );
      }
    });
    return rows.length;
  }

  getStoryEntities(storyId) {
    return this.db.prepare(`
      SELECT en.*, sel.relationship_type AS role, sel.relationship_confidence AS confidence,
        sel.relevance_score, sel.entity_event_materiality, sel.reason_codes_json
      FROM story_entity_links sel JOIN entities en ON en.id = sel.entity_id
      WHERE sel.story_id = ? ORDER BY sel.relevance_score DESC, en.canonical_name
    `).all(storyId).map((row) => ({
      ...entityRow(row),
      relevance_score: Number(row.relevance_score),
      materiality: row.entity_event_materiality,
      reason_codes: parseJson(row.reason_codes_json, [])
    }));
  }

  upsertDocument(document, runId, rawFetchId, now = new Date().toISOString()) {
    return this.transaction(() => {
      const saved = this._upsertDocument(document, runId, rawFetchId, now);
      if (!saved.observationOnly) saved.resolutionUnchanged = capture(this.db,saved.document.id,
        document.raw_metadata?.macro_release_id ? "macro" : "pending",
        {sourceId: document.source_id,sourceRunId: runId ?? null,rawFetchId: rawFetchId ?? null},
        resolutionSignature(saved.document));
      return saved;
    });
  }

  recentPublisherDocuments(sourceId, since, through, cursor) {
    const after = cursor?.observed_at ? [cursor.observed_at, cursor.document_id] : [];
    return this.db.prepare(`SELECT id, observed_at FROM documents INDEXED BY idx_documents_source_time
      WHERE source_id=? AND document_type='news' AND observed_at>=? AND observed_at<=?
      ${after.length ? "AND (observed_at,id)<(?,?)" : ""}
      ORDER BY observed_at DESC,id DESC LIMIT 32`).all(sourceId, since, through, ...after);
  }

  updatePublisherHints(id, matchTitle) {
    const row = this.db.prepare("SELECT title, source_id, source_run_id, raw_fetch_id, raw_metadata_json FROM documents WHERE id=?").get(id);
    if (!row) return null;
    const hints = matchTitle(row.title);
    const original = parseJson(row.raw_metadata_json, {});
    if (!hints.length && !original.entity_hints?.length) return null;
    const metadata = mergeDocumentMetadata(original, { entity_hints: hints }, row.source_id);
    const encoded = JSON.stringify(metadata);
    if (encoded === row.raw_metadata_json || encoded.length > 32000) return null;
    this.db.prepare("UPDATE documents SET raw_metadata_json=? WHERE id=?").run(encoded, id);
    return { document: this.getDocument(id, true),
      lineage: { sourceId: row.source_id, sourceRunId: row.source_run_id, rawFetchId: row.raw_fetch_id },
      stories: this.db.prepare("SELECT story_id FROM story_documents WHERE document_id=?").all(id) };
  }

  _upsertDocument(document, runId, rawFetchId, now = new Date().toISOString()) {
    document = withDocumentClassification(document);
    const byId = this.db.prepare("SELECT id, source_id, title, raw_metadata_json FROM documents WHERE id = ?").get(document.id);
    const byDedupe = byId
      ? null
      : this.db.prepare("SELECT id, source_id, title, raw_metadata_json FROM documents WHERE source_id = ? AND dedupe_key = ? ORDER BY first_seen_at LIMIT 1").get(document.source_id, document.dedupe_key);
    const byCanonical = byId || byDedupe || !document.canonical_url
      ? null
      : this.db.prepare("SELECT id, source_id, title, raw_metadata_json FROM documents WHERE canonical_url = ? ORDER BY first_seen_at, id LIMIT 1").get(document.canonical_url);
    const existing = byId || byDedupe || byCanonical;
    const id = existing?.id || document.id;
    const inserted = !existing;
    if (existing) preserveBaseline(this.db,id);
    if (byCanonical && byCanonical.source_id !== document.source_id) {
      // Keep a single article. A ticker feed may discover the same Yahoo URL
      // after a section feed (or vice versa). Only transfer matching evidence.
      const original = parseJson(byCanonical.raw_metadata_json, {});
      const incoming = document.raw_metadata;
      if (original.discovery_provider === "Yahoo Taiwan Stock" && incoming.discovery_provider === original.discovery_provider
          && byCanonical.title === document.title) {
        const { entity_hints, entity_hint_retractions, target_relevance, discovery_targets } = incoming;
        const merged = mergeDocumentMetadata(original, { entity_hints, entity_hint_retractions, target_relevance, discovery_targets }, document.source_id);
        const encoded = JSON.stringify(merged);
        if (encoded.length <= 32000 && encoded !== byCanonical.raw_metadata_json) {
          this.db.prepare("UPDATE documents SET raw_metadata_json=?,last_seen_at=? WHERE id=?").run(encoded, now, id);
          return { inserted: false, linksOnly: true, document: this.getDocument(id, true) };
        }
      }
      // The fast feed can arrive before the issuer master. Keep the original
      // Document and add the submission details and resolved issuer on replay.
      if (byCanonical.source_id === "sec-current-filings" && document.source_id === "sec-issuer-submissions") {
        const original = parseJson(byCanonical.raw_metadata_json, {});
        const filing = document.raw_metadata.filing;
        if (original.event_key !== "sec-filing:" + filing.accession || (original.filing && original.filing.cik !== filing.cik)) {
          throw new Error("SEC filing identity conflict");
        }
        const merged = mergeDocumentMetadata(original, { filing, entity_hints: document.raw_metadata.entity_hints }, document.source_id);
        this.db.prepare("UPDATE documents SET raw_metadata_json=?,last_seen_at=? WHERE id=?")
          .run(boundedJson(merged, 32000), now, byCanonical.id);
        return { inserted: false, document: this.getDocument(byCanonical.id, true) };
      }
      return { inserted: false, observationOnly: true, document: this.getDocument(byCanonical.id, true) };
    }
    const prior = parseJson(existing?.raw_metadata_json, {});
    if (prior.discovery_provider === "Yahoo Taiwan Stock" && existing.title !== document.title) {
      // Independently observed ticker scopes own their own retractions.
      prior.entity_hints = (prior.entity_hints || []).filter(hint =>
        !["publisher-title-v1", "publisher-title-v2"].includes(hint.provenance?.validator));
    }
    const metadata = mergeDocumentMetadata(prior, document.raw_metadata || {}, document.source_id);
    const location = metadata.location || null;
    const promotionDecision = evaluateDocumentPromotion(document, now);
    const statement = this.db.prepare(`
      INSERT INTO documents (
        id, source_id, source_run_id, raw_fetch_id, external_id, document_type,
        canonical_url, title, summary, body_excerpt, language, published_at,
        observed_at, fetched_at, author, publisher, publisher_key, title_hash,
        content_hash, dedupe_key, title_tokens_json, event_key, event_type_candidate,
        raw_severity, event_eligible, location_json, tags_json, raw_metadata_json,
        first_seen_at, last_seen_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        source_run_id = excluded.source_run_id,
        raw_fetch_id = excluded.raw_fetch_id,
        external_id = excluded.external_id,
        document_type = excluded.document_type,
        canonical_url = excluded.canonical_url,
        title = excluded.title,
        summary = excluded.summary,
        body_excerpt = excluded.body_excerpt,
        language = excluded.language,
        published_at = excluded.published_at,
        observed_at = excluded.observed_at,
        fetched_at = excluded.fetched_at,
        author = excluded.author,
        publisher = excluded.publisher,
        publisher_key = excluded.publisher_key,
        title_hash = excluded.title_hash,
        content_hash = excluded.content_hash,
        dedupe_key = excluded.dedupe_key,
        title_tokens_json = excluded.title_tokens_json,
        event_key = excluded.event_key,
        event_type_candidate = excluded.event_type_candidate,
        raw_severity = excluded.raw_severity,
        event_eligible = excluded.event_eligible,
        location_json = excluded.location_json,
        tags_json = excluded.tags_json,
        raw_metadata_json = excluded.raw_metadata_json,
        last_seen_at = excluded.last_seen_at
    `);
    statement.run(
      id,
      document.source_id,
      runId,
      rawFetchId || null,
      document.external_id,
      document.document_type,
      document.canonical_url,
      document.title,
      document.summary,
      document.body_excerpt,
      document.language,
      document.published_at,
      document.observed_at,
      document.fetched_at,
      document.author,
      document.publisher,
      document.publisher_key,
      document.title_hash,
      document.content_hash,
      document.dedupe_key,
      JSON.stringify(document.title_tokens || []),
      metadata.event_key,
      metadata.event_type_candidate,
      metadata.raw_severity === null || metadata.raw_severity === undefined ? null : String(metadata.raw_severity),
      promotionDecision.eligible ? 1 : 0,
      location ? boundedJson(location, 8000) : null,
      JSON.stringify(metadata.tags || []),
      boundedJson(metadata, 32_000),
      now,
      now
    );

    this.db.prepare("DELETE FROM document_domains WHERE document_id = ?").run(id);
    const domainStatement = this.db.prepare("INSERT INTO document_domains (document_id, domain, confidence) VALUES (?, ?, ?)");
    for (const domain of document.domains) {
      domainStatement.run(id, domain.domain, domain.confidence);
    }

    // Only a fresh, reviewed feed item can withdraw its previous image.
    // An incomplete observation, a 304 or an archive replay cannot do so.
    if (rawFetchId && document.raw_metadata?.media_review && existing) {
      this.db.prepare("DELETE FROM media_original WHERE document_id=?").run(id);
      const removed=this.db.prepare(`UPDATE document_media SET display_policy='blocked',
        policy_reason='Withdrawn from reviewed item',is_representative=0
        WHERE document_id=? AND source_id=? AND origin='feed' AND display_policy='remote_embed'
          AND normalized_url NOT IN (SELECT value FROM json_each(?))`)
        .run(id,document.source_id,JSON.stringify(document.media.map(m=>m.normalized_url)));
      if (removed.changes && !document.media.length)
        this.db.prepare("INSERT OR REPLACE INTO media_recovery VALUES(?,'withdrawn',0,NULL,?)").run(id,now);
    }
    this.upsertDocumentMedia(id, document.source_id, document.media, now);

    this._saveDocumentPromotionDecision(id, promotionDecision);

    this.db.prepare("UPDATE documents SET classification_json = ? WHERE id = ?").run(JSON.stringify(document.classification), id);
    return {
      inserted,
      document: { ...document, id, raw_metadata: metadata, raw_metadata_json: boundedJson(metadata, 32_000), promotion_decision: promotionDecision }
    };
  }

  saveDocumentObservation(documentId, observation, now = new Date().toISOString()) {
    const sourceTargetId = observation.sourceTargetId || null;
    const discoveredUrl = observation.discoveredUrl || null;
    const id = stableId("document-observation", [
      documentId,
      observation.sourceId,
      sourceTargetId || "-",
      discoveredUrl || "-"
    ].join("|"));
    this.db.prepare(`
      INSERT INTO document_observations (
        id, document_id, source_id, source_run_id, raw_fetch_id, source_target_id,
        discovered_url, observed_at, metadata_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        source_run_id = excluded.source_run_id,
        raw_fetch_id = excluded.raw_fetch_id,
        observed_at = excluded.observed_at,
        metadata_json = excluded.metadata_json,
        updated_at = excluded.updated_at
    `).run(
      id,
      documentId,
      observation.sourceId,
      observation.sourceRunId || null,
      observation.rawFetchId || null,
      sourceTargetId,
      discoveredUrl,
      observation.observedAt || now,
      boundedJson(observation.metadata || {}, 8000),
      now,
      now
    );
    if (observation.sourceId?.startsWith("yonhap-") && observation.rawFetchId) {
      this.editionChanged=true;
      // Withdraw a superseded secondary original immediately. Never let it
      // overrule a reviewed primary, restore a failed URL or borrow a new one.
      const prior=this.db.prepare(`SELECT 1 FROM media_original a JOIN raw_fetch_records f ON f.id=a.raw_fetch_id
        JOIN documents d ON d.id=a.document_id WHERE a.document_id=? AND f.source_id=? AND d.source_id<>f.source_id
        AND a.raw_fetch_id<>? AND f.fetched_at<=?`).get(documentId,observation.sourceId,observation.rawFetchId,observation.observedAt||now);
      if (prior) {
        this.db.prepare(`UPDATE document_media SET display_policy='blocked',is_representative=0,
          policy_reason='Edition superseded' WHERE document_id=? AND origin='feed'`).run(documentId);
        this.db.prepare("UPDATE media_recovery SET reason='edition_recheck',checked_at=? WHERE document_id=? AND reason IN ('edition_candidate','edition_embed')").run(now,documentId);
      }
    }
    return id;
  }

  saveDocumentPromotionDecision(documentId, promotionDecision) {
    return this.transaction(() => this._saveDocumentPromotionDecision(documentId, promotionDecision));
  }

  _saveDocumentPromotionDecision(documentId, promotionDecision) {
    const document = this.db.prepare("SELECT id FROM documents WHERE id = ?").get(documentId);
    if (!document) throw new Error(`Document not found while saving promotion decision: ${documentId}`);
    this.db.prepare("UPDATE documents SET event_eligible = ? WHERE id = ?").run(promotionDecision.eligible ? 1 : 0, documentId);
    this.db.prepare(`
      INSERT INTO document_promotion_decisions (
        document_id, status, eligible, reason_codes_json, method, version, evaluated_at, details_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(document_id) DO UPDATE SET
        status = excluded.status,
        eligible = excluded.eligible,
        reason_codes_json = excluded.reason_codes_json,
        method = excluded.method,
        version = excluded.version,
        evaluated_at = excluded.evaluated_at,
        details_json = excluded.details_json
    `).run(
      documentId,
      promotionDecision.status,
      promotionDecision.eligible ? 1 : 0,
      JSON.stringify(promotionDecision.reason_codes),
      promotionDecision.method,
      promotionDecision.version,
      promotionDecision.evaluated_at,
      boundedJson(promotionDecision.details, 8000)
    );
    return { document_id: documentId, promotion_decision: promotionDecision };
  }

  reportMediaFailure({documentId,mediaId,urlHash}, now = new Date().toISOString()) {
    return this.transaction(() => {
      const row = this.db.prepare(`SELECT m.*,s.media_policy_json FROM document_media m
        JOIN documents d ON d.id=m.document_id AND d.source_id=m.source_id
        JOIN sources s ON s.id=d.source_id AND s.enabled=1
        WHERE m.id=? AND m.document_id=? AND m.is_representative=1`).get(mediaId,documentId);
      if (!row || contentHash(row.url)!==urlHash ||
          applyEffectiveMediaPolicy(row,parseJson(row.media_policy_json,{}))?.display_policy!=="remote_embed")
        return {accepted:false};
      const old=this.db.prepare("SELECT failures FROM media_failure WHERE media_id=? AND url_hash=?").get(mediaId,urlHash);
      const failures=(old?.failures||0)+1;
      const cadence=this.db.prepare("SELECT cadence_ms FROM sources WHERE id=?").get(row.source_id).cadence_ms;
      const retry=failures>=3 ? null : new Date(Date.parse(now)+Math.max(60000,cadence)*2**(failures-1)).toISOString();
      this.db.prepare("INSERT OR REPLACE INTO media_failure VALUES(?,?,?,?,?)").run(mediaId,urlHash,failures,now,retry);
      this.db.prepare("UPDATE document_media SET display_policy='blocked',is_representative=0 WHERE id=?").run(mediaId);
      const other=this.db.prepare(`SELECT * FROM document_media WHERE document_id=? AND source_id=?
        AND display_policy='remote_embed' AND id<>? ORDER BY last_seen_at DESC,id`).all(documentId,row.source_id,mediaId)
        .find(m=>applyEffectiveMediaPolicy(m,parseJson(row.media_policy_json,{}))?.display_policy==="remote_embed");
      if (other) this.db.prepare("UPDATE document_media SET is_representative=1 WHERE id=?").run(other.id);
      this.db.prepare("INSERT OR REPLACE INTO media_recovery VALUES(?,?,0,?,?)")
        .run(documentId,other?"alternate":retry?"failed_url":"failed_terminal",other?null:retry,now);
      return {accepted:true};
    });
  }

  retryReportedMedia(documentId, now) {
    // Re-open a bounded browser trial only for the unchanged, previously
    // authorized evidence. An offline browser cannot revoke a publisher grant.
    return this.transaction(()=>{
      const row=this.db.prepare(`SELECT m.*,s.media_policy_json,f.url_hash FROM media_failure f
        JOIN document_media m ON m.id=f.media_id JOIN documents d ON d.id=m.document_id AND d.source_id=m.source_id
        JOIN sources s ON s.id=d.source_id AND s.enabled=1
        WHERE m.document_id=? AND m.display_policy='blocked' AND f.retry_at<=?
          AND NOT EXISTS(SELECT 1 FROM document_media WHERE document_id=m.document_id AND is_representative=1)
        ORDER BY f.failed_at DESC LIMIT 1`).get(documentId,now);
      if (!row || contentHash(row.url)!==row.url_hash) return false;
      const policy=parseJson(row.media_policy_json,{});
      if (row.policy_version!==policy.version ||
        applyEffectiveMediaPolicy({...row,display_policy:"remote_embed"},policy)?.display_policy!=="remote_embed") return false;
      this.db.prepare("UPDATE document_media SET display_policy='remote_embed',is_representative=1 WHERE id=?").run(row.id);
      return true;
    });
  }

  upsertDocumentMedia(documentId, sourceId, media, now = new Date().toISOString(), {archive=false}={}) {
    if (!Array.isArray(media) || media.length === 0) return;
    const failures=this.db.prepare(`SELECT f.* FROM document_media m JOIN media_failure f ON f.media_id=m.id
      WHERE m.document_id=?`).all(documentId);
    if (failures.length) {
      media=media.filter(item=>!failures.some(f=>f.url_hash===contentHash(item.url)
        && (archive || !f.retry_at || f.retry_at>now)));
      if (!media.length) return;
      if (!media.some(m=>m.is_representative)) {
        const best=media.find(m=>m.display_policy==="remote_embed");
        if (best) media=media.map(m=>({...m,is_representative:m===best}));
      }
    }
    const proposed=media.find(m=>m.is_representative);
    const current=this.db.prepare(`SELECT m.*,s.media_policy_json FROM document_media m
      JOIN sources s ON s.id=m.source_id WHERE m.document_id=? AND m.source_id=? AND m.is_representative=1`).get(documentId,sourceId);
    if (current) {
      const active=applyEffectiveMediaPolicy(current,parseJson(current.media_policy_json,{}));
      if (active && (!proposed || compareMedia(active,proposed)<0 &&
          (active.role!==proposed.role || active.display_policy!==proposed.display_policy ||
           active.width*active.height>proposed.width*proposed.height))) {
        media=media.filter(m=>m.normalized_url!==active.normalized_url).map(m=>({...m,is_representative:false}));
      }
    }
    const visible=media.some(m=>m.is_representative && m.display_policy==="remote_embed");
    // Missing, rejected or weaker evidence must not erase a valid representative.
    if (visible || !current || (current.display_policy!=="remote_embed" && media.some(m=>m.is_representative))) {
      this.db.prepare("UPDATE document_media SET is_representative = 0 WHERE document_id = ?").run(documentId);
    } else {
      media=media.filter(m=>!this.db.prepare("SELECT 1 FROM document_media WHERE document_id=? AND normalized_url=? AND display_policy='remote_embed'").get(documentId,m.normalized_url))
        .map(m=>({...m,is_representative:false}));
    }
    if (visible && !archive) {
      this.db.prepare("UPDATE media_recovery SET reason='fresh_metadata',due_at=NULL,checked_at=? WHERE document_id=?").run(now,documentId);
      this.db.prepare("DELETE FROM media_original WHERE document_id=?").run(documentId);
    }
    const statement = this.db.prepare(`
      INSERT INTO document_media (
        id, document_id, source_id, kind, role, url, normalized_url, thumbnail_url,
        origin, mime_type, width, height, alt_text, attribution, rights_class,
        display_policy, policy_version, policy_reason, is_representative,
        first_seen_at, last_seen_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(document_id, normalized_url) DO UPDATE SET
        role = excluded.role,
        url = excluded.url,
        thumbnail_url = excluded.thumbnail_url,
        origin = excluded.origin,
        mime_type = excluded.mime_type,
        width = excluded.width,
        height = excluded.height,
        alt_text = excluded.alt_text,
        attribution = excluded.attribution,
        rights_class = excluded.rights_class,
        display_policy = excluded.display_policy,
        policy_version = excluded.policy_version,
        policy_reason = excluded.policy_reason,
        is_representative = excluded.is_representative,
        last_seen_at = excluded.last_seen_at
    `);
    for (const item of media) {
      statement.run(
        stableId(`media:${documentId}`, item.normalized_url),
        documentId,
        sourceId,
        item.kind,
        item.role,
        item.url,
        item.normalized_url,
        item.thumbnail_url,
        item.origin,
        item.mime_type,
        item.width,
        item.height,
        item.alt_text,
        item.attribution,
        item.rights_class,
        item.display_policy,
        item.policy_version,
        item.policy_reason,
        item.is_representative ? 1 : 0,
        item.first_seen_at || now,
        now
      );
    }
  }

  getDocument(documentId, includeMetadata = true) {
    const row = this.db
      .prepare(`
        SELECT d.*, s.name AS source_name, s.attribution AS source_attribution, s.policy_note AS source_policy_note,
          s.authority_class, s.source_class, s.countries_json AS source_countries_json, s.media_policy_json,
          (SELECT json_group_array(json_object('domain', dd.domain, 'confidence', dd.confidence))
           FROM document_domains dd WHERE dd.document_id = d.id) AS domains_json,
          (SELECT json_object(
            'id', dm.id, 'kind', dm.kind, 'role', dm.role, 'url', dm.url,
            'thumbnail_url', dm.thumbnail_url, 'origin', dm.origin, 'mime_type', dm.mime_type,
            'width', dm.width, 'height', dm.height, 'alt_text', dm.alt_text,
            'attribution', dm.attribution, 'rights_class', dm.rights_class,
            'display_policy', dm.display_policy, 'policy_version', dm.policy_version,
            'policy_reason', dm.policy_reason
          ) FROM document_media dm
          WHERE dm.document_id = d.id AND dm.source_id=d.source_id AND dm.is_representative = 1 LIMIT 1) AS representative_media_json,
          (SELECT json_object(
            'status', pd.status, 'eligible', pd.eligible, 'reason_codes', json(pd.reason_codes_json),
            'method', pd.method, 'version', pd.version, 'evaluated_at', pd.evaluated_at,
            'details', json(pd.details_json)
          ) FROM document_promotion_decisions pd WHERE pd.document_id = d.id) AS promotion_decision_json
        FROM documents d JOIN sources s ON s.id = d.source_id WHERE d.id = ?
      `)
      .get(documentId);
    return row ? this.documentRow(row, includeMetadata) : null;
  }

  findStoryForEventKey(eventKey) {
    if (!eventKey) return null;
    return (
      this.db
        .prepare(`
          SELECT s.*, d.title AS representative_title, d.title_tokens_json
          FROM stories s
          JOIN story_documents sd ON sd.story_id = s.id
          JOIN documents source_document ON source_document.id = sd.document_id
          LEFT JOIN documents d ON d.id = s.representative_document_id
          WHERE source_document.event_key = ? AND s.status NOT IN ('merged', 'closed')
          ORDER BY s.updated_at DESC LIMIT 1
        `)
        .get(eventKey) || null
    );
  }

  findStoryForDedupeKey(dedupeKey) {
    if (!dedupeKey) return null;
    return (
      this.db
        .prepare(`
          SELECT s.*, d.title AS representative_title, d.title_tokens_json
          FROM stories s
          JOIN story_documents sd ON sd.story_id = s.id
          JOIN documents source_document ON source_document.id = sd.document_id
          LEFT JOIN documents d ON d.id = s.representative_document_id
          WHERE source_document.dedupe_key = ? AND s.status NOT IN ('merged', 'closed')
          ORDER BY s.updated_at DESC LIMIT 1
        `)
        .get(dedupeKey) || null
    );
  }

  listStoryCandidates(domain, since, limit = 100) {
    return this.db
      .prepare(`
        SELECT DISTINCT s.*, d.title AS representative_title, d.title_tokens_json
        FROM stories s
        JOIN documents d ON d.id = s.representative_document_id
        JOIN document_domains dd ON dd.document_id = d.id
        WHERE s.status IN ('emerging', 'active') AND s.last_seen_at >= ? AND dd.domain = ?
        ORDER BY s.last_seen_at DESC
        LIMIT ?
      `)
      .all(since, domain, limit);
  }

  createStory(document, method, version, now = new Date().toISOString()) {
    const identity = document.raw_metadata?.event_key || document.dedupe_key || document.id;
    let id = stableId("story", identity);
    const collision = this.db.prepare("SELECT representative_document_id FROM stories WHERE id = ?").get(id);
    if (collision && collision.representative_document_id !== document.id) {
      id = stableId("story", `${identity}:${document.id}`);
    }
    this.db
      .prepare(`
        INSERT OR IGNORE INTO stories (
          id, canonical_title, status, first_seen_at, last_seen_at, document_count,
          independent_source_count, cluster_method, cluster_version,
          representative_document_id, created_at, updated_at
        ) VALUES (?, ?, 'emerging', ?, ?, 0, 0, ?, ?, ?, ?, ?)
      `)
      .run(id, document.title, documentNewsTime(document) || now, documentNewsTime(document) || now,
        method, version, document.id, now, now);
    return id;
  }

  linkDocumentToStory(storyId, documentId, similarityScore, representative = false, now = new Date().toISOString()) {
    this.db
      .prepare(`
        INSERT INTO story_documents (story_id, document_id, similarity_score, is_representative, added_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(story_id, document_id) DO UPDATE SET
          similarity_score = MAX(story_documents.similarity_score, excluded.similarity_score)
      `)
      .run(storyId, documentId, similarityScore, representative ? 1 : 0, now);
    this.refreshStoryStats(storyId, now);
  }

  refreshStoryStats(storyId, now = new Date().toISOString()) {
    const stats = this.db
      .prepare(`
        SELECT COUNT(*) AS document_count,
               COUNT(DISTINCT d.publisher_key) AS independent_source_count,
               MIN(${DOCUMENT_NEWS_TIME_SQL}) AS first_seen_at,
               MAX(${DOCUMENT_NEWS_TIME_SQL}) AS last_seen_at
        FROM story_documents sd JOIN documents d ON d.id = sd.document_id
        WHERE sd.story_id = ?
      `)
      .get(storyId);
    this.db
      .prepare(`
        UPDATE stories SET document_count = ?, independent_source_count = ?, first_seen_at = ?, last_seen_at = ?,
          status = CASE WHEN ? > 1 THEN 'active' ELSE 'emerging' END, updated_at = ? WHERE id = ?
      `)
      .run(
        Number(stats.document_count || 0),
        Number(stats.independent_source_count || 0),
        stats.first_seen_at || now,
        stats.last_seen_at || now,
        Number(stats.document_count || 0),
        now,
        storyId
      );
  }

  getStoryDocuments(storyId) {
    const rows = this.db
      .prepare(`
        SELECT d.*, s.name AS source_name, s.attribution AS source_attribution, s.policy_note AS source_policy_note,
          s.authority_class, s.source_class, s.countries_json AS source_countries_json, s.media_policy_json,
               sd.similarity_score, sd.is_representative,
               (SELECT json_group_array(json_object('domain', dd.domain, 'confidence', dd.confidence))
                FROM document_domains dd WHERE dd.document_id = d.id) AS domains_json,
               (SELECT json_object(
                 'id', dm.id, 'kind', dm.kind, 'role', dm.role, 'url', dm.url,
                 'thumbnail_url', dm.thumbnail_url, 'origin', dm.origin, 'mime_type', dm.mime_type,
                 'width', dm.width, 'height', dm.height, 'alt_text', dm.alt_text,
                 'attribution', dm.attribution, 'rights_class', dm.rights_class,
                 'display_policy', dm.display_policy, 'policy_version', dm.policy_version,
                 'policy_reason', dm.policy_reason
                ) FROM document_media dm
                 WHERE dm.document_id = d.id AND dm.source_id=d.source_id AND dm.is_representative = 1 LIMIT 1) AS representative_media_json,
                (SELECT json_object(
                  'status', pd.status, 'eligible', pd.eligible, 'reason_codes', json(pd.reason_codes_json),
                  'method', pd.method, 'version', pd.version, 'evaluated_at', pd.evaluated_at,
                  'details', json(pd.details_json)
                ) FROM document_promotion_decisions pd WHERE pd.document_id = d.id) AS promotion_decision_json
        FROM story_documents sd
        JOIN documents d ON d.id = sd.document_id
        JOIN sources s ON s.id = d.source_id
        WHERE sd.story_id = ?
        ORDER BY sd.is_representative DESC, COALESCE(d.published_at, d.observed_at, d.fetched_at) DESC
      `)
      .all(storyId);
    return rows.map((row) => ({ ...this.documentRow(row, true), similarity_score: row.similarity_score, is_representative: Boolean(row.is_representative) }));
  }

  holdEventForStory(storyId, now = new Date().toISOString()) {
    return this.transaction(() => {
      const rows = this.db.prepare("SELECT e.id FROM events e JOIN event_stories es ON es.event_id = e.id WHERE es.story_id = ? AND es.relationship = 'primary' AND e.publication_status <> 'held'").all(storyId);
      for (const row of rows) {
        const previous = this.getStoredEventState(row.id);
        this.db.prepare("UPDATE events SET publication_status = 'held', publication_reason = 'promotion:no_eligible_trigger:v1', updated_at = ? WHERE id = ?").run(now, row.id);
        this.recordStoryUpdate(storyId, previous, this.getStoredEventState(row.id), now);
      }
      return rows.length;
    });
  }

  saveEvent(event) {
    const storyId = event.stories?.find((story) => story.relationship === "primary")?.story_id || event.stories?.[0]?.story_id;
    if (!storyId) throw new Error(`Event ${event.id} is missing its owning Story`);
    this.transaction(() => {
      const previousState = this.getStoredEventState(event.id);
      this.db
        .prepare(`
          INSERT INTO events (
            id, event_type, title, summary, primary_domain, lifecycle, verification_status,
            event_severity, confidence, occurred_at, first_seen_at, last_updated_at,
            geo_scope, story_count, evidence_count, independent_source_count,
            has_primary_source, has_official_source, representative_document_id,
            derivation_method, derivation_version, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            event_type = excluded.event_type,
            title = excluded.title,
            summary = excluded.summary,
            primary_domain = excluded.primary_domain,
            lifecycle = excluded.lifecycle,
            verification_status = excluded.verification_status,
            event_severity = excluded.event_severity,
            confidence = excluded.confidence,
            occurred_at = excluded.occurred_at,
            first_seen_at = excluded.first_seen_at,
            last_updated_at = excluded.last_updated_at,
            geo_scope = excluded.geo_scope,
            story_count = excluded.story_count,
            evidence_count = excluded.evidence_count,
            independent_source_count = excluded.independent_source_count,
            has_primary_source = excluded.has_primary_source,
            has_official_source = excluded.has_official_source,
            representative_document_id = excluded.representative_document_id,
            derivation_method = excluded.derivation_method,
            derivation_version = excluded.derivation_version,
            updated_at = excluded.updated_at
        `)
        .run(
          event.id,
          event.event_type,
          event.title,
          event.summary,
          event.primary_domain,
          event.lifecycle,
          event.verification_status,
          event.event_severity,
          event.confidence,
          event.occurred_at,
          event.first_seen_at,
          event.last_updated_at,
          event.geo_scope,
          event.story_count,
          event.evidence_count,
          event.independent_source_count,
          event.has_primary_source ? 1 : 0,
          event.has_official_source ? 1 : 0,
          event.representative_document_id,
          event.derivation_method,
          event.derivation_version,
          event.created_at,
          event.updated_at
        );

      this.db.prepare("UPDATE events SET publication_status = 'published', publication_reason = NULL WHERE id = ?").run(event.id);
      this.db.prepare("DELETE FROM event_domains WHERE event_id = ?").run(event.id);
      this.db.prepare("DELETE FROM event_stories WHERE event_id = ?").run(event.id);
      this.db.prepare("DELETE FROM event_evidence WHERE event_id = ?").run(event.id);
      this.db.prepare("DELETE FROM event_entities WHERE event_id = ?").run(event.id);
      this.db.prepare("DELETE FROM event_locations WHERE event_id = ?").run(event.id);

      const domainStatement = this.db.prepare("INSERT INTO event_domains (event_id, domain, confidence) VALUES (?, ?, ?)");
      for (const domain of event.domains) domainStatement.run(event.id, domain.domain, domain.confidence);

      const storyStatement = this.db.prepare("INSERT INTO event_stories (event_id, story_id, relationship, confidence) VALUES (?, ?, ?, ?)");
      for (const story of event.stories) storyStatement.run(event.id, story.story_id, story.relationship, story.confidence);

      const evidenceStatement = this.db.prepare(
        "INSERT INTO event_evidence (event_id, document_id, evidence_role, supports, confidence) VALUES (?, ?, ?, ?, ?)"
      );
      for (const evidence of event.evidence) {
        evidenceStatement.run(event.id, evidence.document_id, evidence.evidence_role, evidence.supports ? 1 : 0, evidence.confidence);
      }

      const entityStatement = this.db.prepare(`
        INSERT INTO entities (id, entity_type, canonical_name, country_code, metadata_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET canonical_name = excluded.canonical_name, country_code = excluded.country_code,
          metadata_json = excluded.metadata_json, updated_at = excluded.updated_at
      `);
      const aliasStatement = this.db.prepare("INSERT OR IGNORE INTO entity_aliases (entity_id, alias, language) VALUES (?, ?, ?)");
      const eventEntityStatement = this.db.prepare(
        "INSERT INTO event_entities (event_id, entity_id, role, confidence) VALUES (?, ?, ?, ?)"
      );
      for (const entity of event.entities || []) {
        entityStatement.run(
          entity.id,
          entity.entity_type,
          entity.canonical_name,
          entity.country_code,
          boundedJson(entity.metadata || {}),
          event.updated_at,
          event.updated_at
        );
        for (const alias of entity.aliases || []) aliasStatement.run(entity.id, alias, entity.language || null);
        eventEntityStatement.run(event.id, entity.id, entity.role, entity.confidence);
      }

      const locationStatement = this.db.prepare(`
        INSERT INTO event_locations (
          id, event_id, label, country_code, admin1, city, geometry_type, latitude,
          longitude, geometry_json, precision, confidence, is_primary
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const location of event.locations || []) {
        locationStatement.run(
          location.id,
          event.id,
          location.label,
          location.country_code,
          location.admin1 || null,
          location.city || null,
          location.geometry_type,
          location.latitude,
          location.longitude,
          location.geometry_json ? boundedJson(location.geometry_json, 16000) : null,
          location.precision,
          location.confidence,
          location.is_primary ? 1 : 0
        );
      }

      this._replaceEventRegionalRelevance(event.id, event.regional_relevance || []);

      this.recordStoryUpdate(storyId, previousState, consumerEventState(event), event.updated_at);
    });
  }

  replaceEventRegionalRelevance(eventId, relevance, now = new Date().toISOString()) {
    return this.transaction(() => {
      const previousState = this.getStoredEventState(eventId);
      if (!previousState) throw new Error(`Event not found while saving regional relevance: ${eventId}`);
      const owner = this.db.prepare(`
        SELECT story_id FROM event_stories
        WHERE event_id = ? ORDER BY CASE relationship WHEN 'primary' THEN 0 ELSE 1 END, story_id LIMIT 1
      `).get(eventId);
      if (!owner?.story_id) throw new Error(`Event ${eventId} is missing its owning Story`);
      this._replaceEventRegionalRelevance(eventId, relevance);
      const currentState = this.getStoredEventState(eventId);
      const storyUpdate = this.recordStoryUpdate(owner.story_id, previousState, currentState, now);
      return { event_id: eventId, relevance_count: relevance.length, story_update: storyUpdate };
    });
  }

  _replaceEventRegionalRelevance(eventId, relevance) {
    this.db.prepare("DELETE FROM event_regional_relevance WHERE event_id = ?").run(eventId);
    const statement = this.db.prepare(`
      INSERT INTO event_regional_relevance (
        event_id, region_code, score, reason_codes_json, evidence_json, method, version, evaluated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const entry of relevance || []) {
      statement.run(
        eventId,
        entry.region_code,
        entry.score,
        JSON.stringify(entry.reason_codes || []),
        // SQL direct-impact matching requires an array of supporting IDs.
        // A large event is still evidence, never a truncation envelope.
        JSON.stringify(entry.evidence || []),
        entry.method,
        entry.version,
        entry.evaluated_at
      );
    }
  }

  getStoredEventState(eventId) {
    const row = this.db.prepare("SELECT * FROM events WHERE id = ?").get(eventId);
    if (!row) return null;
    return consumerEventState({
      ...row,
      domains: this.db.prepare("SELECT domain, confidence FROM event_domains WHERE event_id = ? ORDER BY confidence DESC, domain").all(eventId),
      stories: this.db.prepare("SELECT story_id, relationship, confidence FROM event_stories WHERE event_id = ? ORDER BY relationship, story_id").all(eventId),
      evidence: this.db.prepare("SELECT document_id, evidence_role, supports, confidence FROM event_evidence WHERE event_id = ? ORDER BY document_id").all(eventId),
      entities: this.db.prepare("SELECT entity_id AS id, role, confidence FROM event_entities WHERE event_id = ? ORDER BY entity_id, role").all(eventId),
      locations: this.db.prepare("SELECT * FROM event_locations WHERE event_id = ? ORDER BY is_primary DESC, id").all(eventId),
      regional_relevance: this.db.prepare("SELECT region_code, score, reason_codes_json, evidence_json, method, version, evaluated_at FROM event_regional_relevance WHERE event_id = ? ORDER BY region_code").all(eventId).map((entry) => ({
        region_code: entry.region_code,
        score: Number(entry.score),
        reason_codes: parseJson(entry.reason_codes_json, []),
        evidence: parseJson(entry.evidence_json, []),
        method: entry.method,
        version: entry.version,
        evaluated_at: entry.evaluated_at
      }))
    });
  }

  recordStoryUpdate(storyId, previousState, currentState, now = new Date().toISOString()) {
    const reasonCodes = changeReasonCodes(previousState, currentState);
    if (reasonCodes.length === 0) return null;

    const story = this.db.prepare("SELECT version FROM stories WHERE id = ?").get(storyId);
    if (!story) throw new Error(`Story not found while recording update: ${storyId}`);
    const storyVersion = Number(story.version || 0) + 1;
    const changeType = selectChangeType(previousState, currentState, reasonCodes);
    const id = stableId("change", `${storyId}:${storyVersion}:${changeType}`);
    this.db.prepare("UPDATE stories SET version = ?, updated_at = ? WHERE id = ?").run(storyVersion, now, storyId);
    this.db
      .prepare(`
        INSERT INTO story_updates (
          id, story_id, event_id, story_version, change_type, primary_domain,
          event_severity, verification_status, previous_state_json, current_state_json,
          reason_codes_json, evidence_ids_json, occurred_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        id,
        storyId,
        currentState.id,
        storyVersion,
        changeType,
        currentState.primary_domain,
        currentState.event_severity,
        currentState.verification_status,
        previousState ? boundedJson(previousState, 32000) : null,
        boundedJson(currentState, 32000),
        JSON.stringify(reasonCodes),
        JSON.stringify(currentState.evidence_ids),
        now,
        now
      );
    return id;
  }

  // API envelopes need the latest run and the most recent usable collection.
  // Leave target counts, policies and diagnostics to the full /sources view.
  listSourceHealth() {
    const rows = this.db.prepare(`
      SELECT s.id, s.domains_json, s.enabled, s.cadence_ms, ss.last_gap_status,
        r.status AS last_status, r.started_at AS last_checked_at, r.error_message AS last_error,
        ${completedRunHealth},
        (SELECT sr.finished_at FROM source_runs sr WHERE sr.source_id = s.id AND sr.trigger_kind NOT IN ('issuer_history','publisher_replay') AND sr.status IN ('success', 'partial')
         ORDER BY sr.started_at DESC LIMIT 1) AS last_success_at
      FROM sources s LEFT JOIN source_schedule_state ss ON ss.source_id = s.id
      LEFT JOIN source_runs r ON r.rowid = (
        SELECT sr.rowid FROM source_runs sr WHERE sr.source_id = s.id AND sr.trigger_kind NOT IN ('issuer_history','publisher_replay') ORDER BY sr.started_at DESC LIMIT 1
      )
      ORDER BY s.enabled DESC, s.name
    `).all();
    const recovery = recoveryRows(this.db);
    const observedAt = Date.now();
    return rows.map(row => ({
      id: row.id, domains: parseJson(row.domains_json, []),
      enabled: Boolean(row.enabled), cadence_ms: Number(row.cadence_ms), health: sourceHealth(row, recovery.get(row.id), observedAt)
    }));
  }

  listSources() {
    const rows = this.db.prepare(`
      SELECT s.*, ${completedRunHealth},
        (SELECT sr.status FROM source_runs sr WHERE sr.source_id = s.id AND sr.trigger_kind NOT IN ('issuer_history','publisher_replay') ORDER BY sr.started_at DESC LIMIT 1) AS last_status,
        (SELECT sr.started_at FROM source_runs sr WHERE sr.source_id = s.id AND sr.trigger_kind NOT IN ('issuer_history','publisher_replay') ORDER BY sr.started_at DESC LIMIT 1) AS last_checked_at,
        (SELECT sr.finished_at FROM source_runs sr WHERE sr.source_id = s.id AND sr.trigger_kind NOT IN ('issuer_history','publisher_replay') AND sr.status IN ('success', 'partial') ORDER BY sr.started_at DESC LIMIT 1) AS last_success_at,
        (SELECT sr.finished_at FROM source_runs sr WHERE sr.source_id = s.id AND sr.trigger_kind NOT IN ('issuer_history','publisher_replay') AND sr.status IN ('failed', 'rate_limited') ORDER BY sr.started_at DESC LIMIT 1) AS last_failure_at,
        (SELECT sr.error_message FROM source_runs sr WHERE sr.source_id = s.id AND sr.trigger_kind NOT IN ('issuer_history','publisher_replay') ORDER BY sr.started_at DESC LIMIT 1) AS last_error,
        (SELECT sr.item_count FROM source_runs sr WHERE sr.source_id = s.id AND sr.trigger_kind NOT IN ('issuer_history','publisher_replay') ORDER BY sr.started_at DESC LIMIT 1) AS last_item_count,
        (SELECT sr.duration_ms FROM source_runs sr WHERE sr.source_id = s.id AND sr.trigger_kind NOT IN ('issuer_history','publisher_replay') ORDER BY sr.started_at DESC LIMIT 1) AS latency_ms,
        (SELECT sr.not_modified FROM source_runs sr WHERE sr.source_id = s.id AND sr.trigger_kind NOT IN ('issuer_history','publisher_replay') ORDER BY sr.started_at DESC LIMIT 1) AS last_not_modified,
        (SELECT COUNT(*) FROM source_targets target WHERE target.source_id = s.id) AS target_count,
        (SELECT COUNT(*) FROM source_targets target WHERE target.source_id = s.id AND target.enabled = 1) AS enabled_target_count,
        (SELECT COUNT(*) FROM source_targets target WHERE target.source_id = s.id AND target.last_outcome IN ('failed', 'rate_limited')) AS failed_target_count,
        (SELECT MAX(target.last_success_at) FROM source_targets target WHERE target.source_id = s.id) AS latest_target_success_at,
        ss.next_due_at, ss.lease_owner, ss.lease_expires_at, ss.consecutive_failures,
        ss.backoff_until, ss.last_outcome AS schedule_last_outcome,
        ss.last_gap_status, ss.last_catchup_from, ss.last_catchup_to
      FROM sources s LEFT JOIN source_schedule_state ss ON ss.source_id = s.id
      ORDER BY s.enabled DESC, s.name
    `).all();
    const recovery = recoveryRows(this.db);
    const observedAt = Date.now();
    return rows.map(row => sourceRow(row, recovery.get(row.id) || null, observedAt));
  }

  listDocuments(filters = {}) {
    return this.paginatedDocuments(filters, false);
  }

  listStories(filters = {}) {
    const limit = clampLimit(filters.limit);
    const cursor = decodeCursor(filters.cursor);
    const clauses = ["1 = 1"];
    const values = [];
    const regions = Array.isArray(filters.relevance_regions) ? filters.relevance_regions : [];
    let matchingEvents;
    const eventScoped = (filters.domain && filters.domain_match === "primary") || (regions.length && filters.region_match === "direct")
      || ["country", "entity", "event_type", "severity", "lifecycle", "verification"].some(key => filters[key]);
    if (eventScoped) {
      const eventClauses = ["es.story_id = s.id", "e.publication_status = 'published'"];
      appendEventFilters(eventClauses, values, filters, regions);
      matchingEvents = { where: eventClauses.join(" AND "), values: [...values] };
      clauses.push(`EXISTS (SELECT 1 FROM event_stories es JOIN events e ON e.id = es.event_id
        WHERE ${eventClauses.join(" AND ")})`);
    } else if (regions.length) {
      // Keep the correlated story lookup first. Starting with all matching
      // regions repeats a regional scan for every story examined by SQLite.
      clauses.push(`EXISTS (SELECT 1 FROM event_stories es
        CROSS JOIN event_regional_relevance rr ON rr.event_id = es.event_id
        WHERE es.story_id = s.id AND rr.score > 0
          AND rr.region_code IN (${regions.map(() => "?").join(", ")})
          ${filters.domain ? "AND EXISTS (SELECT 1 FROM event_domains ed WHERE ed.event_id = es.event_id AND ed.domain = ?)" : ""})`);
      values.push(...regions);
      if (filters.domain) values.push(filters.domain);
    }
    // Preserve legacy Document/Story classification when no Event scope is requested.
    if (filters.domain && !eventScoped) {
      clauses.push("EXISTS (SELECT 1 FROM story_documents sd2 JOIN document_domains dd ON dd.document_id = sd2.document_id WHERE sd2.story_id = s.id AND dd.domain = ?)");
      values.push(filters.domain);
    }
    if (filters.status) {
      clauses.push("s.status = ?");
      values.push(filters.status);
    }
    if (filters.from) {
      clauses.push("s.last_seen_at >= ?");
      values.push(filters.from);
    }
    if (filters.to) {
      clauses.push("s.last_seen_at <= ?");
      values.push(filters.to);
    }
    if (filters.q) {
      clauses.push("s.canonical_title LIKE ?");
      values.push(`%${filters.q}%`);
    }
    if (cursor) {
      clauses.push("(s.last_seen_at < ? OR (s.last_seen_at = ? AND s.id < ?))");
      values.push(cursor.time, cursor.time, cursor.id);
    }
    const rows = this.db
      .prepare(`
        SELECT s.*, d.summary AS representative_summary,
          (SELECT json_group_array(json_object('domain', dd3.domain, 'confidence', dd3.confidence))
           FROM story_documents sd3 JOIN document_domains dd3 ON dd3.document_id = sd3.document_id
           WHERE sd3.story_id = s.id) AS domains_json
        FROM stories s ${textScan(filters,this.db,"idx_stories_search")} LEFT JOIN documents d ON d.id = s.representative_document_id
        WHERE ${clauses.join(" AND ")}
        ORDER BY s.last_seen_at DESC, s.id DESC LIMIT ?
      `)
      .all(...values, limit + 1);
    const mediaByStory = this.representativeMediaForStories(rows.slice(0, limit).map((row) => row.id));
    const eventContext = new Map();
    return page(rows, limit, (row) => {
      const story = storyRow(row, mediaByStory.get(row.id) || null);
      if (matchingEvents) {
        const matches = this.db.prepare(`SELECT e.id,e.primary_domain,
          (SELECT json_group_array(json_object('region_code',rr.region_code,'score',rr.score,
            'reason_codes',json(rr.reason_codes_json),'evidence',json(rr.evidence_json),
            'method',rr.method,'version',rr.version,'evaluated_at',rr.evaluated_at))
            FROM event_regional_relevance rr WHERE rr.event_id=e.id) AS regional_relevance_json
          FROM stories s JOIN event_stories es ON es.story_id=s.id
          JOIN events e ON e.id=es.event_id WHERE s.id=? AND ${matchingEvents.where}
          ORDER BY e.last_updated_at DESC,e.id DESC LIMIT 21`).all(row.id, ...matchingEvents.values);
        story.event_matches = { truncated: matches.length > 20, items: matches.slice(0,20).map(event => {
          if (!eventContext.has(event.id)) eventContext.set(event.id, { id: event.id, primary_domain: event.primary_domain,
            ...this.eventRegionalContext(event.id, parseJson(event.regional_relevance_json, [])) });
          return eventContext.get(event.id);
        }) };
      }
      return story;
    }, "last_seen_at");
  }

  getStory(storyId) {
    const row = this.db.prepare(`
      SELECT s.*, d.summary AS representative_summary,
        (SELECT json_group_array(json_object('domain', dd3.domain, 'confidence', dd3.confidence))
         FROM story_documents sd3 JOIN document_domains dd3 ON dd3.document_id = sd3.document_id
         WHERE sd3.story_id = s.id) AS domains_json
      FROM stories s LEFT JOIN documents d ON d.id = s.representative_document_id
      WHERE s.id = ?
    `).get(storyId);
    if (!row) return null;
    const media = this.representativeMediaForStories([storyId]).get(storyId) || null;
    return { ...storyRow(row, media), documents: this.getStoryDocuments(storyId) };
  }

  getStoryEvent(storyId) {
    const row = this.db
      .prepare(`
        SELECT event_id FROM event_stories
        WHERE story_id = ?
        ORDER BY CASE relationship WHEN 'primary' THEN 0 ELSE 1 END, event_id
        LIMIT 1
      `)
      .get(storyId);
    return row ? this.getEvent(row.event_id) : null;
  }

  listStoryUpdates(filters = {}) {
    const limit = clampLimit(filters.limit);
    const afterSequence = Math.max(0, Number(filters.after_sequence) || 0);
    // Keep the sequence range scan. The producer/key index would require a full sort.
    const readable = ["story_updates", ...macroProducers];
    const clauses = ["sequence > ?", "+producer IN (" + readable.map(() => "?").join(",") + ")"];
    const values = [afterSequence,...readable];
    const recent = filters.before_sequence != null;
    if (recent) {
      clauses.push("sequence < ?");
      values.push(filters.before_sequence);
    }
    if (filters.company_id) {
      // Traverse the cursor's sequence range in order. Only story keys refer to
      // story_updates; other producers can have the same evidence_key.
      clauses.push(`EXISTS (
        SELECT 1 FROM story_updates u INDEXED BY idx_story_entity_snapshot
        WHERE u.id = CASE atlas_change_sequence.producer
          WHEN 'story_updates' THEN atlas_change_sequence.evidence_key END AND (
          EXISTS (SELECT 1 FROM json_each(json_extract(u.previous_state_json, '$.entity_ids')) WHERE value IN (?, ?))
          OR EXISTS (SELECT 1 FROM json_each(json_extract(u.current_state_json, '$.entity_ids')) WHERE value IN (?, ?))
        )
      )`);
      values.push(filters.company_id, filters.security_id ?? null, filters.company_id, filters.security_id ?? null);
    }
    if (filters.domain) {
      clauses.push("primary_domain = ?");
      values.push(filters.domain);
    }
    if (filters.change_type) {
      clauses.push("change_type = ?");
      values.push(filters.change_type);
    }
    const bounds = this.db.prepare("SELECT (SELECT MIN(sequence) FROM atlas_change_sequence) AS min_sequence, (SELECT MAX(sequence) FROM atlas_change_sequence) AS head_sequence").get();
    const headSequence = Number(bounds.head_sequence || 0);
    const rows = this.db
      .prepare(`
        SELECT * FROM atlas_change_sequence
        WHERE ${clauses.join(" AND ")}
        ORDER BY sequence ${recent ? "DESC" : "ASC"}
        LIMIT ?
      `)
      .all(...values, limit + 1);
    const hasMore = rows.length > limit;
    const selected = rows.slice(0, limit);
    const nextSequence = hasMore ? Number(selected.at(-1)?.sequence || afterSequence) : headSequence;
    return {
      items: selected.map(row => row.producer === "story_updates"
        ? { ...storyUpdateRow(this.db.prepare("SELECT * FROM story_updates WHERE id=?").get(row.evidence_key)), sequence: row.sequence }
        : decodeMacro(this.db, row)),
      after_sequence: afterSequence,
      next_sequence: nextSequence,
      min_sequence: Number(bounds.min_sequence || 0),
      head_sequence: headSequence,
      has_more: hasMore
    };
  }

  listEventsByRegionalRelevance(filters = {}) {
    const regions = [...new Set((filters.regions || [])
      .map((region) => String(region || "").trim().toUpperCase())
      .filter((region) => REGIONAL_RELEVANCE_CODES.has(region)))];
    if (regions.length === 0) return { items: [], next_cursor: null };
    return this.listEvents({ ...filters, cursor: undefined, relevance_regions: regions });
  }

  // Keep this read bounded per domain, before hydrating timelines, maps or evidence packs.
  newsroomCandidates(domain, from, now) {
    return this.db.prepare(`
      SELECT e.id, e.primary_domain, e.verification_status, e.event_severity, e.lifecycle,
             e.occurred_at, e.last_updated_at, e.independent_source_count, e.evidence_count,
             ${NEWSROOM_DOCUMENT}, el.country_code
      FROM events e
      JOIN documents d ON d.id = e.representative_document_id
      JOIN sources s ON s.id = d.source_id AND s.enabled = 1
      JOIN event_evidence ee ON ee.event_id = e.id AND ee.document_id = d.id AND ee.supports = 1
      LEFT JOIN event_locations el ON el.event_id = e.id AND el.is_primary = 1
      WHERE e.primary_domain = ? AND e.publication_status = 'published'
        AND e.last_updated_at BETWEEN ? AND ?
        AND (e.occurred_at IS NULL OR e.occurred_at <= ?)
        AND (d.published_at IS NULL OR d.published_at <= ?)
        AND d.source_id NOT IN ('sec-current-filings', 'sec-issuer-submissions', 'osv-dev', 'cisa-kev')
      ORDER BY e.last_updated_at DESC, e.id DESC
    `).all(domain, from, now, now, now);
  }

  // Canonical events already group some sources. Hydrate only the supporting links
  // of selected events, never the entire evidence graph or hidden source content.
  newsroomEvidence(ids, now) {
    if (!ids.length) return [];
    return this.db.prepare(`
      SELECT * FROM (
        SELECT ee.event_id AS id, ${NEWSROOM_DOCUMENT},
          row_number() OVER (PARTITION BY ee.event_id ORDER BY d.published_at DESC, d.id) AS rn
        FROM event_evidence ee
        JOIN events e ON e.id = ee.event_id AND e.publication_status = 'published'
        JOIN documents d ON d.id = ee.document_id AND d.id <> e.representative_document_id
        JOIN sources s ON s.id = d.source_id AND s.enabled = 1
        WHERE ee.event_id IN (SELECT value FROM json_each(?)) AND ee.supports = 1
          AND ee.evidence_role NOT IN ('correction', 'contradiction')
          AND (d.published_at IS NULL OR d.published_at <= ?)
          AND d.source_id NOT IN ('sec-current-filings', 'sec-issuer-submissions', 'osv-dev', 'cisa-kev')
      ) WHERE rn <= 8 ORDER BY id, rn
    `).all(JSON.stringify(ids.slice(0, 75)), now);
  }

  listEvents(filters = {}) {
    const limit = clampLimit(filters.limit);
    const cursor = decodeCursor(filters.cursor);
    const clauses = ["e.publication_status = 'published'"];
    const values = [];
    const relevanceRegions = Array.isArray(filters.relevance_regions) ? filters.relevance_regions : [];
    appendEventFilters(clauses, values, filters, relevanceRegions);
    if (filters.brief_before) {
      clauses.push("e.last_updated_at <= ?", "(e.occurred_at IS NULL OR e.occurred_at <= ?)",
        "(d.published_at IS NULL OR d.published_at <= ?)");
      values.push(filters.brief_before, filters.brief_before, filters.brief_before);
    }
    if (filters.from) {
      clauses.push("e.last_updated_at >= ?");
      values.push(filters.from);
    }
    if (filters.to) {
      clauses.push("e.last_updated_at <= ?");
      values.push(filters.to);
    }
    if (filters.q) {
      clauses.push("(e.title LIKE ? OR e.summary LIKE ?)");
      values.push(`%${filters.q}%`, `%${filters.q}%`);
    }
    if (cursor) {
      clauses.push("(e.last_updated_at < ? OR (e.last_updated_at = ? AND e.id < ?))");
      values.push(cursor.time, cursor.time, cursor.id);
    }
    const relevanceRanked = relevanceRegions.length > 0 && filters.order !== "latest" && filters.region_match !== "direct";
    const regionalOrder = relevanceRanked
      ? `(SELECT MAX(rr_order.score) FROM event_regional_relevance rr_order
          WHERE rr_order.event_id = e.id
            AND rr_order.region_code IN (${relevanceRegions.map(() => "?").join(", ")})) DESC,
         e.last_updated_at DESC, e.id DESC`
      : "e.last_updated_at DESC, e.id DESC";
    const rows = this.db
      .prepare(`
        SELECT e.*, d.publisher AS representative_publisher, d.canonical_url AS representative_url,
               s.name AS representative_source, el.label AS location_label, el.country_code,
               el.latitude, el.longitude, el.geometry_type, el.precision,
               (SELECT json_group_array(json_object('domain', ed2.domain, 'confidence', ed2.confidence))
                FROM event_domains ed2 WHERE ed2.event_id = e.id) AS domains_json,
                (SELECT json_group_array(ee2.document_id)
                 FROM event_evidence ee2 WHERE ee2.event_id = e.id) AS evidence_ids_json,
                (SELECT json_group_array(json_object(
                  'region_code', rr.region_code, 'score', rr.score,
                  'reason_codes', json(rr.reason_codes_json), 'evidence', json(rr.evidence_json),
                  'method', rr.method, 'version', rr.version, 'evaluated_at', rr.evaluated_at
                )) FROM event_regional_relevance rr WHERE rr.event_id = e.id) AS regional_relevance_json
        FROM events e ${textScan(filters)}
        LEFT JOIN documents d ON d.id = e.representative_document_id
        LEFT JOIN sources s ON s.id = d.source_id
         LEFT JOIN event_locations el ON el.event_id = e.id AND el.is_primary = 1
         WHERE ${clauses.join(" AND ")}
         ORDER BY ${regionalOrder} LIMIT ?
       `)
      .all(...values, ...(relevanceRanked ? relevanceRegions : []), limit + 1);
    const mediaByEvent = this.representativeMediaForEvents(rows.slice(0, limit).map((row) => row.id));
    return page(rows, limit, (row) => this.eventRow(row, mediaByEvent.get(row.id) || null), "last_updated_at");
  }

  getEvent(eventId) {
    const row = this.db
      .prepare(`
        SELECT e.*, d.publisher AS representative_publisher, d.canonical_url AS representative_url,
               s.name AS representative_source, el.label AS location_label, el.country_code,
               el.latitude, el.longitude, el.geometry_type, el.precision,
               (SELECT json_group_array(json_object('domain', ed2.domain, 'confidence', ed2.confidence))
                FROM event_domains ed2 WHERE ed2.event_id = e.id) AS domains_json,
                (SELECT json_group_array(ee2.document_id)
                 FROM event_evidence ee2 WHERE ee2.event_id = e.id) AS evidence_ids_json,
                (SELECT json_group_array(json_object(
                  'region_code', rr.region_code, 'score', rr.score,
                  'reason_codes', json(rr.reason_codes_json), 'evidence', json(rr.evidence_json),
                  'method', rr.method, 'version', rr.version, 'evaluated_at', rr.evaluated_at
                )) FROM event_regional_relevance rr WHERE rr.event_id = e.id) AS regional_relevance_json
        FROM events e
        LEFT JOIN documents d ON d.id = e.representative_document_id
        LEFT JOIN sources s ON s.id = d.source_id
        LEFT JOIN event_locations el ON el.event_id = e.id AND el.is_primary = 1
        WHERE e.id = ?
    `)
      .get(eventId);
    if (!row) return null;
    const eventMedia = this.representativeMediaForEvents([eventId]).get(eventId) || null;
    const event = this.eventRow(row, eventMedia);
    const storyRows = this.db
      .prepare(`
        SELECT s.*, es.relationship, es.confidence AS relationship_confidence,
          d.summary AS representative_summary
        FROM event_stories es JOIN stories s ON s.id = es.story_id
        LEFT JOIN documents d ON d.id = s.representative_document_id
        WHERE es.event_id = ?
      `)
      .all(eventId);
    const mediaByStory = this.representativeMediaForStories(storyRows.map((story) => story.id));
    const stories = storyRows.map((story) => ({
      ...storyRow(story, mediaByStory.get(story.id) || null),
      relationship: story.relationship,
      relationship_confidence: Number(story.relationship_confidence)
    }));
    const evidence = this.db
      .prepare(`
        SELECT d.*, s.name AS source_name, s.attribution AS source_attribution, s.policy_note AS source_policy_note,
          s.authority_class, s.source_class, s.countries_json AS source_countries_json, s.media_policy_json,
               ee.evidence_role, ee.supports, ee.confidence AS evidence_confidence
               ,(SELECT json_group_array(json_object('domain', dd.domain, 'confidence', dd.confidence))
                 FROM document_domains dd WHERE dd.document_id = d.id) AS domains_json
               ,(SELECT json_object(
                 'id', dm.id, 'kind', dm.kind, 'role', dm.role, 'url', dm.url,
                 'thumbnail_url', dm.thumbnail_url, 'origin', dm.origin, 'mime_type', dm.mime_type,
                 'width', dm.width, 'height', dm.height, 'alt_text', dm.alt_text,
                 'attribution', dm.attribution, 'rights_class', dm.rights_class,
                 'display_policy', dm.display_policy, 'policy_version', dm.policy_version,
                 'policy_reason', dm.policy_reason
                ) FROM document_media dm
                 WHERE dm.document_id = d.id AND dm.source_id=d.source_id AND dm.is_representative = 1 LIMIT 1) AS representative_media_json,
                (SELECT json_object(
                  'status', pd.status, 'eligible', pd.eligible, 'reason_codes', json(pd.reason_codes_json),
                  'method', pd.method, 'version', pd.version, 'evaluated_at', pd.evaluated_at,
                  'details', json(pd.details_json)
                ) FROM document_promotion_decisions pd WHERE pd.document_id = d.id) AS promotion_decision_json
        FROM event_evidence ee JOIN documents d ON d.id = ee.document_id JOIN sources s ON s.id = d.source_id
        WHERE ee.event_id = ? ORDER BY ee.confidence DESC, d.published_at DESC
      `)
      .all(eventId)
      .map((document) => ({
        ...this.documentRow(document, false),
        evidence_role: document.evidence_role,
        supports: Boolean(document.supports),
        evidence_confidence: Number(document.evidence_confidence)
      }));
    const entities = this.db
      .prepare("SELECT en.*, ee.role, ee.confidence FROM event_entities ee JOIN entities en ON en.id = ee.entity_id WHERE ee.event_id = ?")
      .all(eventId)
      .map(entityRow);
    const locations = this.db.prepare("SELECT * FROM event_locations WHERE event_id = ? ORDER BY is_primary DESC").all(eventId).map(locationRow);
    return { ...event, stories, evidence, entities, locations };
  }

  listEntities(filters = {}) {
    const limit = clampLimit(filters.limit);
    const clauses = ["1 = 1"];
    const values = [];
    if (filters.market) {
      clauses.push("EXISTS (SELECT 1 FROM entity_relations rel JOIN entity_identifiers ticker ON ticker.entity_id = rel.to_entity_id WHERE rel.from_entity_id = entities.id AND rel.relation_type = 'listed_as' AND rel.status = 'active' AND ticker.namespace = 'ticker' AND ticker.status = 'active' AND upper(ticker.scope) = ?)");
      values.push(filters.market);
    }
    if (filters.type) {
      clauses.push("entity_type = ?");
      values.push(filters.type);
    }
    if (filters.q) {
      clauses.push(`(canonical_name LIKE ? OR entities.id IN (SELECT ea.entity_id FROM entity_aliases ea WHERE ea.alias LIKE ?)
        OR entities.id IN (SELECT er.from_entity_id FROM entity_relations er JOIN entity_identifiers ei ON ei.entity_id = er.to_entity_id
          WHERE er.relation_type = 'listed_as' AND er.status = 'active'
            AND ei.namespace = 'ticker' AND ei.status = 'active' AND ei.normalized_value = ?))`);
      values.push(`%${filters.q}%`, `%${filters.q}%`, String(filters.q).trim().toUpperCase());
    }
    if (filters.after_name && filters.after_id) {
      clauses.push("(canonical_name COLLATE NOCASE > ? OR (canonical_name COLLATE NOCASE = ? AND id > ?))");
      values.push(filters.after_name, filters.after_name, filters.after_id);
    }
    const rows = this.db.prepare(`
      SELECT * FROM entities WHERE ${clauses.join(" AND ")}
      ORDER BY canonical_name COLLATE NOCASE, id LIMIT ?
    `).all(...values, limit + 1);
    const selected = rows.slice(0, limit);
    const last = rows.length > limit ? selected.at(-1) : null;
    return {
      items: selected.map((row) => ({ ...entityRow(row), ...(filters.include_listings ? { securities: this.companyListings(row.id) } : {}) })),
      next_cursor: null,
      next_position: last ? { name: last.canonical_name, id: last.id } : null
    };
  }

  getEntity(entityId, filters = {}) {
    const entity = this.db.prepare("SELECT * FROM entities WHERE id = ?").get(entityId);
    if (!entity) return null;
    const aliases = this.db
      .prepare(`SELECT alias, language, alias_type, method, confidence, status, source_id,
        source_run_id, raw_fetch_id, valid_from, valid_to FROM entity_aliases
        WHERE entity_id = ? ORDER BY alias`)
      .all(entityId);
    const identifiers = this.db.prepare(`
      SELECT id, namespace, authority, scope, normalized_value, display_value, status,
        valid_from, valid_to, source_id, source_run_id, raw_fetch_id, confidence, method, metadata_json
      FROM entity_identifiers WHERE entity_id = ? ORDER BY status, namespace, authority, display_value
    `).all(entityId).map(identifierRow);
    const related = this.getEntityEvents(entityId, filters);
    return { ...entityRow(entity), aliases: aliases.map(aliasRow), identifiers, events: related.events };
  }

  companyListings(entityId) {
    return this.db.prepare(`
      SELECT DISTINCT security.id, upper(identifier.scope) AS exchange, identifier.normalized_value AS ticker
      FROM entity_relations relation
      JOIN entities security ON security.id = relation.to_entity_id AND security.entity_type = 'security'
      JOIN entity_identifiers identifier ON identifier.entity_id = security.id
      WHERE relation.from_entity_id = ? AND relation.relation_type = 'listed_as' AND relation.status = 'active'
        AND identifier.namespace = 'ticker' AND identifier.status = 'active'
      ORDER BY exchange, ticker, security.id LIMIT 20
    `).all(entityId);
  }

  findCompanyByTicker(exchange, symbol) {
    if (["NASDAQ", "NYSE"].includes(exchange)) {
      const { stock } = this.resolveStockNewsIdentity(exchange, symbol);
      return stock ? this.getEntity(stock.company_id) : null;
    }
    const row = this.db.prepare(`
      SELECT COALESCE(company.id, security.id) AS id,
        COALESCE(company.entity_type, security.entity_type) AS entity_type,
        COALESCE(company.canonical_name, security.canonical_name) AS canonical_name,
        COALESCE(company.country_code, security.country_code) AS country_code,
        COALESCE(company.metadata_json, security.metadata_json) AS metadata_json
      FROM entity_identifiers ei JOIN entities security ON security.id = ei.entity_id
      LEFT JOIN entity_relations er ON er.to_entity_id = security.id AND er.relation_type = 'listed_as' AND er.status = 'active'
      LEFT JOIN entities company ON company.id = er.from_entity_id AND company.entity_type = 'company'
      WHERE security.entity_type = 'security' AND ei.namespace = 'ticker'
        AND ei.authority = ? AND ei.scope = ? AND ei.normalized_value = ? AND ei.status = 'active'
      LIMIT 1
    `).get(String(exchange).toUpperCase(), String(exchange).toUpperCase(), String(symbol).toUpperCase());
    return row ? entityRow(row) : null;
  }

  resolveStockNewsIdentity(exchange, symbol) {
    const rows = this.db.prepare(`
      SELECT DISTINCT security.id AS security_id, company.id AS company_id,
        company.canonical_name AS company_name
      FROM entity_identifiers ticker
      JOIN entities security ON security.id = ticker.entity_id AND security.entity_type = 'security'
      JOIN entity_relations relation ON relation.to_entity_id = security.id
        AND relation.relation_type = 'listed_as' AND relation.status = 'active'
      JOIN entities company ON company.id = relation.from_entity_id AND company.entity_type = 'company'
      WHERE ticker.namespace = 'ticker' AND ticker.status = 'active'
        AND ticker.authority = ? AND ticker.scope = ? AND ticker.normalized_value = ?
      LIMIT 2
    `).all(exchange, exchange, symbol);
    if (!rows.length && ["NASDAQ", "NYSE"].includes(exchange) && /^[A-Z]+\.[A-Z]$/.test(symbol)) {
      const match = this.resolveStockNewsIdentity(exchange, symbol.replace(".", "-"));
      if (match.stock) match.stock.symbol = symbol;
      return match;
    }
    return { ambiguous: rows.length > 1, stock: rows.length === 1 ? { exchange, symbol, ...rows[0] } : null };
  }

  findCompanyForSecurity(securityId, publishedAt, companyId) {
    const row = this.db.prepare(`
      SELECT company.*, er.valid_from, er.valid_to FROM entity_relations er JOIN entities company ON company.id = er.from_entity_id
      WHERE er.to_entity_id = ? AND er.relation_type = 'listed_as' AND er.status = 'active'
        AND company.entity_type = 'company'
    `).all(securityId).filter(owner => (!companyId || owner.id === companyId) && validAtPublication(owner, publishedAt));
    return row.length === 1 ? entityRow(row[0]) : null;
  }

  getEntityDocuments(entityId, filters = {}) {
    if (!this.db.prepare("SELECT 1 FROM entities WHERE id = ?").get(entityId)) return null;
    const limit = clampLimit(filters.limit);
    const clauses = ["dem.entity_id = ?"];
    const values = [entityId];
    if (filters.before_time && filters.before_id) {
      clauses.push("(COALESCE(d.published_at, d.observed_at, d.fetched_at) < ? OR (COALESCE(d.published_at, d.observed_at, d.fetched_at) = ? AND d.id < ?))");
      values.push(filters.before_time, filters.before_time, filters.before_id);
    }
    const rows = this.db.prepare(`
      SELECT dem.document_id, dem.role, dem.method, dem.confidence, dem.matched_text,
        COALESCE(d.published_at, d.observed_at, d.fetched_at) AS sort_time
      FROM document_entity_mentions dem JOIN documents d ON d.id = dem.document_id
      WHERE ${clauses.join(" AND ")} ORDER BY sort_time DESC, d.id DESC LIMIT ?
    `).all(...values, limit + 1);
    const selected = rows.slice(0, limit);
    const last = rows.length > limit ? selected.at(-1) : null;
    return {
      entity_id: entityId,
      documents: selected.map((row) => ({
        ...this.getDocument(row.document_id, false),
        entity_context: { role: row.role, method: row.method, confidence: Number(row.confidence), matched_text: row.matched_text }
      })),
      next_position: last ? { time: last.sort_time, id: last.document_id } : null
    };
  }

  listCompanyNews(filters = {}) {
    return this.listCompanyDocuments(filters, "news", "company.news");
  }

  listCompanyDisclosures(filters = {}) {
    return this.listCompanyDocuments(filters, "financial_release", "company.disclosures");
  }

  companyNewsStories(ids) {
    return this.db.prepare(`SELECT sd.document_id, s.id, s.status FROM story_documents sd
      JOIN stories s ON s.id=sd.story_id WHERE sd.document_id IN (SELECT value FROM json_each(?))
      ORDER BY sd.document_id, s.last_seen_at DESC, s.id`).all(JSON.stringify(ids));
  }

  issuerEvidence(sourceId, url, issuerId) {
    const row = this.db.prepare(`SELECT d.id FROM documents d JOIN sources s ON s.id=d.source_id
      JOIN document_entity_mentions m ON m.document_id=d.id AND m.entity_id=? AND m.role='issuer'
      WHERE d.source_id=? AND s.enabled=1 AND d.canonical_url=? LIMIT 1`).get(issuerId, sourceId, url);
    return row && this.getDocument(row.id, false);
  }

  listCompanyDocuments(filters, documentType, capability) {
    const markets = [...new Set((filters.markets || []).map(normalizeMarket).filter(Boolean))];
    const selectedMarkets = markets.length > 0 ? markets : ["TWSE", "TPEX"];
    const limit = clampLimit(filters.limit);
    const clauses = [
      "d.document_type = ?",
      "EXISTS (SELECT 1 FROM json_each(s.coverage_json, '$.capabilities') capability WHERE capability.value = ?)"
    ];
    const values = [documentType, capability];
    const marketPlaceholders = selectedMarkets.map(() => "?").join(", ");
    const exactMarket = `EXISTS (SELECT 1 FROM json_each(s.coverage_json, '$.markets') market WHERE upper(market.value) IN (${marketPlaceholders}))`;
    const listedMarket = `EXISTS (
      SELECT 1
      FROM document_entity_mentions mention
      JOIN entities mentioned ON mentioned.id = mention.entity_id
      JOIN entity_relations relation ON relation.relation_type = 'listed_as' AND relation.status = 'active'
        AND ((mentioned.entity_type = 'company' AND relation.from_entity_id = mentioned.id)
          OR (mentioned.entity_type = 'security' AND relation.to_entity_id = mentioned.id))
      CROSS JOIN entity_identifiers ticker INDEXED BY idx_entity_identifiers_entity ON ticker.entity_id = relation.to_entity_id
        AND ticker.namespace = 'ticker' AND ticker.status = 'active'
      WHERE mention.document_id = d.id AND upper(ticker.scope) IN (${marketPlaceholders})
    )`;
    if (documentType === "financial_release") {
      clauses.push(`((s.id NOT IN ('sec-current-filings','sec-issuer-submissions') AND ${exactMarket})
        OR (s.id IN ('sec-current-filings','sec-issuer-submissions') AND ${listedMarket}))`);
      values.push(...selectedMarkets);
    } else clauses.push(listedMarket);
    values.push(...selectedMarkets);
    // Start a stock page at the small set of matching document IDs. A scan in
    // global publication order is expensive for rare issuers and empty pages.
    const exact = filters.security_id && filters.company_id;
    if (exact) values.unshift(filters.security_id, filters.company_id);
    const time = filters.view === "changes" ? "d.first_seen_at" : "COALESCE(d.published_at, d.observed_at, d.fetched_at)";
    if (filters.view === "filings") {
      clauses.push("d.source_id IN ('sec-current-filings','sec-issuer-submissions') AND json_extract(d.raw_metadata_json, '$.filing.accession') IS NOT NULL");
    }
    if (filters.before_time && filters.before_id) {
      clauses.push(`(${time} < ? OR (${time} = ? AND d.id < ?))`);
      values.push(filters.before_time, filters.before_time, filters.before_id);
    }
    const rows = this.db.prepare(`
      SELECT d.*, s.name AS source_name, s.attribution AS source_attribution,
        s.policy_note AS source_policy_note, s.authority_class, s.source_class,
        s.countries_json AS source_countries_json, s.media_policy_json,
        ${time} AS sort_time,
        (SELECT json_group_array(json_object('domain', dd.domain, 'confidence', dd.confidence))
         FROM document_domains dd WHERE dd.document_id = d.id) AS domains_json,
        (SELECT json_object(
          'status', pd.status, 'eligible', pd.eligible, 'reason_codes', json(pd.reason_codes_json),
          'method', pd.method, 'version', pd.version, 'evaluated_at', pd.evaluated_at,
          'details', json(pd.details_json)
        ) FROM document_promotion_decisions pd WHERE pd.document_id = d.id) AS promotion_decision_json
      FROM ${exact ? `(SELECT DISTINCT document_id FROM document_entity_mentions
        WHERE entity_id IN (?, ?)) matched CROSS JOIN documents d ON d.id=matched.document_id` : "documents d"}
      JOIN sources s ON s.id = d.source_id
      WHERE ${clauses.join(" AND ")}
      ORDER BY sort_time DESC, d.id DESC LIMIT ?
    `).all(...values, limit + 1);
    const selected = rows.slice(0, limit);
    const last = rows.length > limit ? selected.at(-1) : null;
    return {
      items: selected.map((row) => ({
        ...this.documentRow(row, false),
        sort_time: row.sort_time,
        companies: this.getDocumentCompanyContexts(row.id, selectedMarkets, filters)
      })),
      next_position: last ? { time: last.sort_time, id: last.id } : null
    };
  }

  getUsNewsTargetCounts(markets, now) {
    const targets = this.db.prepare(`
      SELECT t.id, t.last_success_at, t.last_outcome, t.cadence_ms, MAX(d.published_at) published_at
      FROM source_targets t LEFT JOIN document_entity_mentions m ON m.entity_id=t.entity_id
      LEFT JOIN documents d ON d.id=m.document_id AND d.document_type='news'
        AND d.source_id IN ('yahoo-us-stock-news','apple-newsroom','nvidia-newsroom')
      WHERE t.source_id='yahoo-us-stock-news' AND t.enabled=1
        AND t.identifier_scope IN (SELECT value FROM json_each(?))
      GROUP BY t.id
    `).all(JSON.stringify(markets));
    const recent = (target, time) => {
      const age = Date.parse(now) - Date.parse(time || "");
      return age >= 0 && age <= 2 * target.cadence_ms;
    };
    const counts = { enabled_targets: targets.length, recent_success_targets: 0, matched_targets: 0,
      current_targets: 0, stale_targets: 0, no_data_targets: 0, partial_targets: 0, failed_targets: 0 };
    for (const t of targets) {
      const success = recent(t, t.last_success_at);
      if (success) counts.recent_success_targets++;
      if (t.published_at) counts.matched_targets++;
      if (["failed","rate_limited"].includes(t.last_outcome)) counts.failed_targets++;
      else if (t.last_outcome === "partial") counts.partial_targets++;
      else if (!t.last_success_at || !t.published_at) counts.no_data_targets++;
      else if (success && recent(t, t.published_at)) counts.current_targets++;
      else counts.stale_targets++;
    }
    return counts;
  }

  getCompanyNewsCoverage(markets = ["TWSE", "TPEX"], now = new Date().toISOString(), stock = {}) {
    const selectedMarkets = [...new Set(markets.map(normalizeMarket).filter(Boolean))];
    const source = this.db.prepare("SELECT enabled, disabled_reason, coverage_json FROM sources WHERE id = 'yahoo-tw-stock-news'").get();
    const identityRows = this.db.prepare(`SELECT ticker.scope, ticker.normalized_value symbol,
        MIN(relation.from_entity_id) company_id, MIN(ticker.entity_id) security_id,
        COUNT(DISTINCT relation.from_entity_id) company_count, COUNT(DISTINCT ticker.entity_id) security_count
      FROM entity_identifiers ticker JOIN entities security ON security.id = ticker.entity_id AND security.entity_type = 'security'
      JOIN entity_relations relation ON relation.to_entity_id = security.id AND relation.relation_type = 'listed_as' AND relation.status = 'active'
      WHERE ticker.namespace = 'ticker' AND ticker.status = 'active' AND upper(ticker.scope) IN ('TWSE', 'TPEX')
      GROUP BY upper(ticker.scope), ticker.normalized_value`).all();
    const identities = new Map(identityRows.filter(row => row.company_count === 1 && row.security_count === 1)
      .map(row => [`${normalizeMarket(row.scope)}:${row.symbol}`, row]));
    const targets = source ? this.listSourceTargets("yahoo-tw-stock-news").map(target => {
      const identity = identities.get(`${normalizeMarket(target.identifier.scope)}:${target.identifier.value}`);
      return { ...target, entity_id: identity?.company_id || null, security_id: identity?.security_id || null };
    }).filter((target) => selectedMarkets.includes(normalizeMarket(target.identifier.scope))
      && (!stock.company_id || target.entity_id === stock.company_id)
      && (!stock.security_id || target.security_id === stock.security_id)) : [];
    const enabledTargets = targets.filter((target) => target.enabled);
    const recentSuccessTargets = enabledTargets.filter((target) => {
      const success = Date.parse(target.last_success_at || "");
      return Number.isFinite(success) && Math.max(0, Date.parse(now) - success) <= Math.max(60_000, target.cadence_ms) * 2;
    });
    const scopedTargetIds = stock.company_id || stock.security_id ? targets.map(target => target.id) : null;
    const scopedEntities = scopedTargetIds && [...new Set(targets.flatMap(target => [target.entity_id, target.security_id]).filter(Boolean))];
    // The market aggregate needs only four small columns. Keep the stock path
    // selective by starting from mentions, never scan full news payloads.
    const articleRows = this.db.prepare(`SELECT mention.entity_id, COUNT(DISTINCT d.id) article_count, MAX(d.published_at) published_at,
        MAX(CASE WHEN d.published_at IS NOT NULL THEN MAX(0, (julianday(d.fetched_at) - julianday(d.published_at)) * 86400000) END) publication_to_fetch_delay_ms
      FROM document_entity_mentions mention ${scopedEntities ? "CROSS JOIN documents d" : "JOIN documents d INDEXED BY idx_news_coverage"}
        ON d.id = mention.document_id
      WHERE (mention.method = 'content_identity_match' OR (mention.role = 'issuer' AND d.source_id IN ('mediatek-newsroom','globalwafers-newsroom')))
        ${scopedEntities ? `AND mention.entity_id IN (${scopedEntities.map(() => "?").join(",") || "NULL"})` : ""}
        AND d.source_id IN (SELECT src.id FROM sources src
          WHERE EXISTS (SELECT 1 FROM json_each(src.coverage_json,'$.capabilities') WHERE value='company.news')
          AND EXISTS (SELECT 1 FROM json_each(src.coverage_json,'$.markets') WHERE value IN ('TWSE','TPEX')))
        AND d.document_type = 'news'
      GROUP BY mention.entity_id`).all(...(scopedEntities || []));
    const articles = new Map(articleRows.map(row => [row.entity_id, row]));
    const latestRuns = new Map(this.db.prepare(`
        SELECT run.source_target_id, run.status, run.http_status, run.item_count, run.warnings_json
        FROM source_targets target JOIN source_target_runs run ON run.rowid = (
          SELECT latest.rowid FROM source_target_runs latest WHERE latest.source_target_id = target.id
          ORDER BY latest.started_at DESC, latest.rowid DESC LIMIT 1)
        WHERE target.source_id = 'yahoo-tw-stock-news'
          ${scopedTargetIds ? `AND run.source_target_id IN (${scopedTargetIds.map(() => "?").join(",") || "NULL"})` : ""}
      `).all(...(scopedTargetIds || []))
      .map(row => [row.source_target_id, row]));
    const states = targets.map(target => {
      const matches = [articles.get(target.entity_id), articles.get(target.security_id)].filter(Boolean);
      const article = { published_at: latestIso(matches.map(row => row.published_at)),
        article_count: Math.max(0, ...matches.map(row => row.article_count)),
        publication_to_fetch_delay_ms: matches.reduce((max, row) => row.publication_to_fetch_delay_ms == null ? max : Math.max(max ?? 0, row.publication_to_fetch_delay_ms), null) };
      const published = Date.parse(article.published_at || "");
      const recent = recentSuccessTargets.includes(target);
      const failed = ["failed", "rate_limited"].includes(target.last_outcome);
      const run = latestRuns.get(target.id);
      const runWarnings = parseJson(run?.warnings_json, []);
      const feedStatus = !run ? "unobserved" : failed ? "failed" : run.http_status === 304 ? "not_modified"
        : runWarnings.includes("IDENTITY_UNAVAILABLE") ? "identity_unavailable"
          : runWarnings.includes("NO_ENTITY_MATCH") ? "unrelated" : run.item_count === 0 ? "empty"
            : runWarnings.some(warning => /^matched_item_count:[1-9]/.test(warning)) ? "matched" : "unknown";
      const current = target.enabled && recent && !failed && Number.isFinite(published)
        && published <= Date.parse(now) && Date.parse(now) - published <= Math.max(60_000, target.cadence_ms) * 2;
      return { id: target.id, query_scope: `${target.identifier.authority}:${target.identifier.value}`,
        enabled: target.enabled, recent_success: recent, current,
        no_data: recent && article.article_count === 0 && ["empty", "unrelated"].includes(feedStatus),
        last_feed_status: feedStatus, failed, matched: article.article_count > 0,
        status: !target.enabled ? "disabled" : failed ? "failed" : current ? "current" : article.published_at ? "stale" : "missing",
        last_success_at: target.last_success_at, last_match_at: target.last_match_at,
        latest_published_at: article.published_at, next_due_at: target.next_due_at,
        overdue_ms: target.enabled && target.next_due_at ? Math.max(0, Date.parse(now) - Date.parse(target.next_due_at)) : 0,
        publication_to_fetch_delay_ms: article.publication_to_fetch_delay_ms == null ? null : Math.round(article.publication_to_fetch_delay_ms),
        selection_reason: target.policy.selection_reason };
    });
    const currentTargets = states.filter(target => target.current);
    const failedTargets = enabledTargets.filter((target) => ["failed", "rate_limited"].includes(target.last_outcome));
    const successTimes = enabledTargets.map((target) => Date.parse(target.last_success_at || "")).filter(Number.isFinite);
    const placeholders = selectedMarkets.map(() => "?").join(", ");
    const eligible = stock.company_id ? Number(this.db.prepare(`SELECT COUNT(DISTINCT relation.to_entity_id) count FROM entity_relations relation
        JOIN entity_identifiers ticker ON ticker.entity_id = relation.to_entity_id AND ticker.namespace = 'ticker' AND ticker.status = 'active'
        WHERE relation.from_entity_id = ? AND relation.relation_type = 'listed_as' AND relation.status = 'active'
          AND upper(ticker.scope) IN (${placeholders}) ${stock.security_id ? "AND relation.to_entity_id = ?" : ""}`)
        .get(stock.company_id, ...selectedMarkets, ...(stock.security_id ? [stock.security_id] : [])).count) : selectedMarkets.length > 0
      ? Number(this.db.prepare(`SELECT COUNT(DISTINCT ticker.entity_id) count
          FROM entity_identifiers ticker
          JOIN entities security ON security.id = ticker.entity_id AND security.entity_type = 'security'
          JOIN entity_relations relation ON relation.to_entity_id = security.id
            AND relation.relation_type = 'listed_as' AND relation.status = 'active'
          WHERE ticker.namespace = 'ticker' AND ticker.status = 'active'
            AND upper(ticker.scope) IN (${placeholders})`).get(...selectedMarkets).count || 0)
      : 0;
    let status;
    if (!source) status = "missing";
    else if (!source.enabled) status = "disabled";
    else if (enabledTargets.length === 0) status = "missing";
    else if (currentTargets.length === enabledTargets.length && failedTargets.length === 0) status = "current";
    else if (currentTargets.length > 0) status = "partial";
    else if (failedTargets.length === enabledTargets.length && successTimes.length === 0) status = "failed";
    else if (states.some(target => target.enabled && target.latest_published_at)) status = "stale";
    else status = "missing";
    const warnings = [];
    if (enabledTargets.length === 0) warnings.push({ code: "COMPANY_NO_REGISTERED_TARGET", message: "No enabled target in the requested canonical company scope." });
    if (states.some(target => target.enabled && !target.latest_published_at)) warnings.push({ code: "COMPANY_NO_ENTITY_MATCH", message: "No dated content-identity article observed for one or more enabled targets; this does not prove absence of company news." });
    if (enabledTargets.length < eligible) {
      warnings.push({
        code: "COMPANY_NEWS_TARGET_COVERAGE_LIMITED",
        message: `Company News currently enables ${enabledTargets.length} of ${eligible} canonical securities in this market scope.`
      });
    }
    if (failedTargets.length > 0) {
      warnings.push({ code: "COMPANY_NEWS_TARGET_FAILURE", message: `${failedTargets.length} enabled Company News target(s) are failed or rate limited.` });
    }
    const runMetrics = this.db.prepare(`SELECT COUNT(*) target_attempt_count,
        SUM(CASE WHEN run.started_at >= ? THEN 1 ELSE 0 END) target_attempts_24h,
        AVG(run.duration_ms) average_target_duration_ms,
        SUM(CASE WHEN warning.value LIKE 'request_count:%' THEN CAST(substr(warning.value, 15) AS INTEGER) ELSE 0 END) request_count
      FROM source_target_runs run INDEXED BY idx_target_metrics JOIN source_targets target ON target.id = run.source_target_id
      LEFT JOIN json_each(run.warnings_json) warning ON warning.value LIKE 'request_count:%'
      WHERE target.source_id = 'yahoo-tw-stock-news' AND target.id IN (${targets.length ? targets.map(() => "?").join(",") : "NULL"})`)
      .get(new Date(Date.parse(now) - 86400000).toISOString(), ...targets.map(target => target.id));
    const articleTimes = states.filter(target => target.enabled).map(target => target.latest_published_at);
    return {
      freshness: {
        status,
        as_of: successTimes.length ? new Date(Math.max(...successTimes)).toISOString() : null,
        data_as_of: latestIso(articleTimes),
        basis: "content_identity_article_publication",
        last_fetch_success_at: successTimes.length ? new Date(Math.max(...successTimes)).toISOString() : null
      },
      coverage: {
        status,
        guarantee: parseJson(source?.coverage_json, {}).guarantee || "best_effort",
        markets: selectedMarkets,
        scope: enabledTargets.length < eligible ? "limited_targets" : "all_eligible_targets",
        eligible_targets: eligible,
        registered_targets: targets.length,
        enabled_targets: enabledTargets.length,
        current_targets: currentTargets.length,
        recent_success_targets: recentSuccessTargets.length,
        no_data_targets: states.filter(target => target.enabled && target.no_data).length,
        matched_targets: states.filter(target => target.enabled && target.matched).length,
        target_coverage_ratio: eligible ? enabledTargets.length / eligible : null,
        current_target_coverage_ratio: eligible ? currentTargets.length / eligible : null,
        target_coverage: [...states].sort((a, b) => Number(b.enabled) - Number(a.enabled)).slice(0, 100),
        target_coverage_total: states.length,
        target_coverage_truncated: states.length > 100,
        target_attempt_count: Number(runMetrics.target_attempt_count || 0),
        target_attempts_24h: Number(runMetrics.target_attempts_24h || 0),
        request_count: Number(runMetrics.request_count || 0),
        request_count_basis: "instrumented_http_calls; historical_uninstrumented_attempts_excluded",
        average_target_duration_ms: runMetrics.average_target_duration_ms == null ? null : Math.round(runMetrics.average_target_duration_ms),
        max_overdue_ms: Math.max(0, ...states.map(target => target.overdue_ms)),
        max_publication_to_fetch_delay_ms: states.reduce((max, target) => target.publication_to_fetch_delay_ms == null ? max : Math.max(max ?? 0, target.publication_to_fetch_delay_ms), null),
        failed_targets: failedTargets.length,
        last_match_at: latestIso(enabledTargets.map((target) => target.last_match_at))
      },
      warnings
    };
  }

  getDocumentCompanyContexts(documentId, markets = ["TWSE", "TPEX"], filters = {}) {
    const selectedMarkets = [...new Set(markets.map(normalizeMarket).filter(Boolean))];
    if (selectedMarkets.length === 0) return [];
    const placeholders = selectedMarkets.map(() => "?").join(", ");
    const rows = this.db.prepare(`
      SELECT company.id AS company_id, company.canonical_name AS company_name,
        company.country_code, security.id AS security_id,
        ticker.authority, ticker.scope, ticker.normalized_value AS ticker,
        mention.role, mention.method, mention.confidence
      FROM document_entity_mentions mention
      JOIN entities mentioned ON mentioned.id = mention.entity_id
      JOIN entity_relations relation ON relation.relation_type = 'listed_as' AND relation.status = 'active'
        AND ((mentioned.entity_type = 'company' AND relation.from_entity_id = mentioned.id)
          OR (mentioned.entity_type = 'security' AND relation.to_entity_id = mentioned.id))
      CROSS JOIN entities company ON company.id = relation.from_entity_id AND company.entity_type = 'company'
      CROSS JOIN entities security ON security.id = relation.to_entity_id AND security.entity_type = 'security'
      CROSS JOIN entity_identifiers ticker INDEXED BY idx_entity_identifiers_entity ON ticker.entity_id = security.id
        AND ticker.namespace = 'ticker' AND ticker.status = 'active'
      WHERE mention.document_id = ? AND upper(ticker.scope) IN (${placeholders})
      ORDER BY company.canonical_name, company.id, ticker.scope, ticker.normalized_value
    `).all(documentId, ...selectedMarkets);
    const companies = new Map();
    for (const row of rows) {
      let company = companies.get(row.company_id);
      if (!company) {
        company = {
          id: row.company_id,
          canonical_name: row.company_name,
          country_code: row.country_code || null,
          entity_context: { role: row.role, method: row.method, confidence: Number(row.confidence) },
          securities: []
        };
        companies.set(row.company_id, company);
      } else if (Number(row.confidence) > company.entity_context.confidence) {
        company.entity_context = { role: row.role, method: row.method, confidence: Number(row.confidence) };
      }
      if (!company.securities.some((security) => security.id === row.security_id)) {
        const ticker = filters.security_id === row.security_id && filters.symbol ? filters.symbol : row.ticker;
        company.securities.push({
          id: row.security_id,
          exchange: normalizeMarket(row.scope),
          ticker,
          identifier: { namespace: "ticker", authority: normalizeMarket(row.authority), scope: normalizeMarket(row.scope), value: ticker }
        });
      }
    }
    return [...companies.values()];
  }

  getEntityStories(entityId, filters = {}) {
    if (!this.db.prepare("SELECT 1 FROM entities WHERE id = ?").get(entityId)) return null;
    const limit = clampLimit(filters.limit);
    const clauses = ["sel.entity_id = ?"];
    const values = [entityId];
    if (filters.before_time && filters.before_id) {
      clauses.push("(st.last_seen_at < ? OR (st.last_seen_at = ? AND st.id < ?))");
      values.push(filters.before_time, filters.before_time, filters.before_id);
    }
    const rows = this.db.prepare(`
      SELECT sel.story_id, sel.relationship_type, sel.relationship_confidence,
        sel.relevance_score, sel.entity_event_materiality, sel.reason_codes_json, st.last_seen_at AS sort_time
      FROM story_entity_links sel JOIN stories st ON st.id = sel.story_id
      WHERE ${clauses.join(" AND ")} ORDER BY st.last_seen_at DESC, st.id DESC LIMIT ?
    `).all(...values, limit + 1);
    const selected = rows.slice(0, limit);
    const last = rows.length > limit ? selected.at(-1) : null;
    return {
      entity_id: entityId,
      stories: selected.map((row) => ({
        ...this.getStory(row.story_id),
        entity_context: {
          relationship_type: row.relationship_type,
          confidence: Number(row.relationship_confidence),
          relevance_score: Number(row.relevance_score),
          materiality: row.entity_event_materiality,
          reason_codes: parseJson(row.reason_codes_json, [])
        }
      })),
      next_position: last ? { time: last.sort_time, id: last.story_id } : null
    };
  }

  getEntityRelations(entityId, filters = {}) {
    if (!this.db.prepare("SELECT 1 FROM entities WHERE id = ?").get(entityId)) return null;
    const limit = clampLimit(filters.limit);
    const clauses = ["(er.from_entity_id = ? OR er.to_entity_id = ?)"];
    const values = [entityId, entityId];
    if (filters.after_type && filters.after_id) {
      clauses.push("(er.relation_type > ? OR (er.relation_type = ? AND er.id > ?))");
      values.push(filters.after_type, filters.after_type, filters.after_id);
    }
    const rows = this.db.prepare(`
      SELECT er.*, from_en.canonical_name AS from_name, from_en.entity_type AS from_type,
        to_en.canonical_name AS to_name, to_en.entity_type AS to_type
      FROM entity_relations er
      JOIN entities from_en ON from_en.id = er.from_entity_id
      JOIN entities to_en ON to_en.id = er.to_entity_id
      WHERE ${clauses.join(" AND ")}
      ORDER BY er.relation_type, er.id LIMIT ?
    `).all(...values, limit + 1);
    const selected = rows.slice(0, limit);
    const last = rows.length > limit ? selected.at(-1) : null;
    return {
      entity_id: entityId,
      relations: selected.map(relationRow),
      next_position: last ? { type: last.relation_type, id: last.id } : null
    };
  }

  getEntityCoverageEvidence(entityId, options = {}) {
    const documentSince = options.documentSince || "0000-01-01T00:00:00.000Z";
    const masterRows = this.db.prepare(`
      SELECT ems.source_id, MAX(ems.observed_at) AS matched_at
      FROM entity_master_snapshot_members member
      JOIN entity_master_snapshots ems ON ems.id = member.snapshot_id
      WHERE member.entity_id = ?
      GROUP BY ems.source_id
    `).all(entityId);
    const documentRows = this.db.prepare(`
      SELECT d.source_id, MAX(COALESCE(d.published_at, d.observed_at, d.fetched_at)) AS matched_at
      FROM document_entity_mentions mention
      JOIN documents d ON d.id = mention.document_id
      WHERE mention.entity_id = ?
      GROUP BY d.source_id
    `).all(entityId);
    const observationRows = this.db.prepare(`
      SELECT observation.source_id,
        MAX(COALESCE(d.published_at, d.observed_at, observation.observed_at)) AS matched_at,
        COUNT(DISTINCT d.id) AS document_count
      FROM document_entity_mentions mention
      JOIN documents d ON d.id = mention.document_id
      JOIN document_observations observation ON observation.document_id = d.id
      WHERE mention.entity_id = ?
        AND COALESCE(d.published_at, d.observed_at, observation.observed_at) >= ?
      GROUP BY observation.source_id
    `).all(entityId, documentSince);
    const marketRows = this.db.prepare(`
      SELECT DISTINCT identifier.scope AS market
      FROM entity_relations relation
      JOIN entity_identifiers identifier ON identifier.entity_id = relation.to_entity_id
      WHERE relation.from_entity_id = ? AND relation.relation_type = 'listed_as'
        AND relation.status = 'active' AND identifier.namespace = 'ticker' AND identifier.status = 'active'
    `).all(entityId);
    const targetRows = this.db.prepare(`
      SELECT target.*
      FROM source_targets target
      JOIN entity_identifiers identifier
        ON identifier.namespace = target.identifier_namespace
       AND upper(identifier.authority) = upper(target.identifier_authority)
       AND upper(identifier.scope) = upper(target.identifier_scope)
       AND identifier.normalized_value = target.identifier_value
       AND identifier.status = 'active'
      JOIN entity_relations relation
        ON relation.to_entity_id = identifier.entity_id
       AND relation.from_entity_id = ?
       AND relation.relation_type = 'listed_as'
       AND relation.status = 'active'
      ORDER BY target.source_id, target.priority_tier, target.id
    `).all(entityId).map(sourceTargetRow);
    const targetStates = {};
    for (const target of targetRows) {
      (targetStates[target.source_id] ||= []).push(target);
    }
    const observationMatches = Object.fromEntries(observationRows.map((row) => [row.source_id, row.matched_at]));
    const legacyMatches = Object.fromEntries(documentRows.map((row) => [row.source_id, row.matched_at]));
    return {
      markets: marketRows.map((row) => String(row.market || "").toUpperCase()).filter(Boolean),
      master_matches: Object.fromEntries(masterRows.map((row) => [row.source_id, row.matched_at])),
      document_matches: { ...legacyMatches, ...observationMatches },
      document_counts: Object.fromEntries(observationRows.map((row) => [row.source_id, Number(row.document_count || 0)])),
      target_states: targetStates
    };
  }

  getEntitySnapshot(entityId, filters = {}) {
    const entity = this.getEntity(entityId, filters);
    if (!entity) return null;
    const documents = this.getEntityDocuments(entityId, filters)?.documents || [];
    const stories = this.getEntityStories(entityId, filters)?.stories || [];
    const relations = this.getEntityRelations(entityId, { limit: filters.limit })?.relations || [];
    const lastMaster = this.db.prepare(`
      SELECT ems.* FROM entity_master_snapshot_members member
      JOIN entity_master_snapshots ems ON ems.id = member.snapshot_id
      WHERE member.entity_id = ? ORDER BY ems.observed_at DESC LIMIT 1
    `).get(entityId);
    return {
      entity,
      summary: {
        event_count: entity.events.length,
        story_count: stories.length,
        document_count: documents.length,
        relation_count: relations.length
      },
      latest_events: entity.events,
      latest_stories: stories,
      latest_documents: documents,
      relations,
      master_snapshot: lastMaster ? snapshotRow(lastMaster) : null
    };
  }

  getEntityEvents(entityId, filters = {}) {
    const entity = this.db.prepare("SELECT * FROM entities WHERE id = ?").get(entityId);
    if (!entity) return null;
    const limit = clampLimit(filters.limit);
    const clauses = ["ee.entity_id = ?", "e.publication_status = 'published'"];
    const values = [entityId];
    if (filters.before_time && filters.before_id) {
      clauses.push("(e.last_updated_at < ? OR (e.last_updated_at = ? AND e.id < ?))");
      values.push(filters.before_time, filters.before_time, filters.before_id);
    }
    const rows = this.db
      .prepare(`
        SELECT e.*,
          (SELECT json_group_array(json_object(
            'region_code', rr.region_code, 'score', rr.score,
            'reason_codes', json(rr.reason_codes_json), 'evidence', json(rr.evidence_json),
            'method', rr.method, 'version', rr.version, 'evaluated_at', rr.evaluated_at
          )) FROM event_regional_relevance rr WHERE rr.event_id = e.id) AS regional_relevance_json
        FROM event_entities ee JOIN events e ON e.id = ee.event_id
        WHERE ${clauses.join(" AND ")} ORDER BY e.last_updated_at DESC, e.id DESC LIMIT ?
      `)
      .all(...values, limit + 1);
    const selected = rows.slice(0, limit);
    const last = rows.length > limit ? selected.at(-1) : null;
    const mediaByEvent = this.representativeMediaForEvents(selected.map((row) => row.id));
    return {
      entity: entityRow(entity),
      events: selected.map((row) => this.eventRow(row, mediaByEvent.get(row.id) || null)),
      next_position: last ? { time: last.last_updated_at, id: last.id } : null
    };
  }

  search(query, limit = 30) {
    const boundedLimit = clampLimit(limit);
    const each = Math.max(1, Math.ceil(boundedLimit / 3));
    return {
      query,
      documents: this.listDocuments({ q: query, limit: each }).items,
      stories: this.listStories({ q: query, limit: each }).items,
      events: this.listEvents({ q: query, limit: each }).items,
      entities: this.listEntities({ q: query, limit: each }).items
    };
  }

  getStats() {
    const pages=this.db.prepare("PRAGMA page_count").get().page_count;
    const pageSize=this.db.prepare("PRAGMA page_size").get().page_size;
    const free=this.db.prepare("PRAGMA freelist_count").get().freelist_count;
    const layout=this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='research_storage'").get()?2:1;
    const counts = { capacity:{page_bytes:pageSize,allocated_bytes:pages*pageSize,reusable_bytes:free*pageSize,
      research_layout:layout,latest_check:this.db.prepare("SELECT max(seq) n FROM ct_check").get().n,
      latest_association:this.db.prepare("SELECT max(seq) n FROM ct_association").get().n},
      raw_archive: this.externalRaw?.status() || { mode: "local", available: true } };
    for (const table of ["sources", "source_runs", "source_schedule_state", "source_targets", "source_target_runs", "raw_fetches", "documents", "document_observations", "document_promotion_decisions", "document_media", "stories", "story_updates", "events", "event_regional_relevance", "entities"]) {
      counts[table] = Number(this.db.prepare(`SELECT COUNT(*) AS count FROM ${table === "raw_fetches" ? this.rawFetchTable : table}`).get().count || 0);
    }
    const lastRun = this.db.prepare("SELECT MAX(finished_at) AS value FROM source_runs WHERE trigger_kind<>'publisher_replay'").get().value || null;
    const latestDocument = this.db.prepare("SELECT MAX(last_seen_at) AS value FROM documents").get().value || null;
    return { db_file: this.dbPath, schema_version: this.db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get().version, ...counts, last_source_run_at: lastRun, latest_document_at: latestDocument };
  }

  getDataAsOf(domain = null) {
    if (!domain) {
      return this.db.prepare("SELECT MAX(last_seen_at) AS value FROM documents").get().value || null;
    }
    return (
      this.db
        .prepare(`
          SELECT d.last_seen_at AS value FROM documents d
          WHERE EXISTS (SELECT 1 FROM document_domains dd WHERE dd.document_id=d.id AND dd.domain=?)
          ORDER BY d.last_seen_at DESC LIMIT 1
        `)
        .get(domain)?.value || null
    );
  }

  paginatedDocuments(filters = {}, includeMetadata = false) {
    const limit = clampLimit(filters.limit);
    const cursor = decodeCursor(filters.cursor);
    const clauses = ["1 = 1"];
    const values = [];
    if (filters.source) {
      clauses.push("d.source_id = ?");
      values.push(filters.source);
    }
    if (filters.streamSources) {
      const ids = filters.streamSources.map(() => "?").join(",") || "NULL";
      clauses.push(`(d.source_id IN (${ids}) OR EXISTS (SELECT 1 FROM document_observations obs
        WHERE obs.document_id=d.id AND obs.source_id IN (${ids})))`);
      values.push(...filters.streamSources, ...filters.streamSources);
    }
    if (filters.domain) {
      clauses.push("EXISTS (SELECT 1 FROM document_domains dd WHERE dd.document_id = d.id AND dd.domain = ?)");
      values.push(filters.domain);
    }
    if (filters.document_type) {
      clauses.push("d.document_type = ?");
      values.push(filters.document_type);
    }
    if (filters.q) {
      clauses.push("(d.title LIKE ? OR d.summary LIKE ?)");
      values.push(`%${filters.q}%`, `%${filters.q}%`);
    }
    if (filters.from) {
      clauses.push("DOC_CLOCK >= ?");
      values.push(filters.from);
    }
    if (filters.to) {
      clauses.push("DOC_CLOCK <= ?");
      values.push(filters.to);
    }
    if (cursor) {
      clauses.push("(DOC_CLOCK < ? OR (DOC_CLOCK = ? AND d.id < ?))");
      values.push(cursor.time, cursor.time, cursor.id);
    }
    const selection = documentSelection(this.db, filters, clauses.join(" AND "), [...values, limit + 1]);
    const rows = this.db
      .prepare(`
      ${selection.prefix}
      SELECT d.*, ${selection.time} AS page_time, s.name AS source_name, s.attribution AS source_attribution, s.policy_note AS source_policy_note,
        s.authority_class, s.source_class, s.countries_json AS source_countries_json, s.media_policy_json,
          (SELECT json_group_array(json_object('domain', dd.domain, 'confidence', dd.confidence))
           FROM document_domains dd WHERE dd.document_id = d.id) AS domains_json,
          (SELECT json_object(
            'id', dm.id, 'kind', dm.kind, 'role', dm.role, 'url', dm.url,
            'thumbnail_url', dm.thumbnail_url, 'origin', dm.origin, 'mime_type', dm.mime_type,
            'width', dm.width, 'height', dm.height, 'alt_text', dm.alt_text,
            'attribution', dm.attribution, 'rights_class', dm.rights_class,
            'display_policy', dm.display_policy, 'policy_version', dm.policy_version,
            'policy_reason', dm.policy_reason
          ) FROM document_media dm
           WHERE dm.document_id = d.id AND dm.source_id=d.source_id AND dm.is_representative = 1 LIMIT 1) AS representative_media_json,
          (SELECT json_object(
            'status', pd.status, 'eligible', pd.eligible, 'reason_codes', json(pd.reason_codes_json),
            'method', pd.method, 'version', pd.version, 'evaluated_at', pd.evaluated_at,
            'details', json(pd.details_json)
          ) FROM document_promotion_decisions pd WHERE pd.document_id = d.id) AS promotion_decision_json
        FROM ${selection.from} JOIN sources s ON s.id = d.source_id
        WHERE ${selection.where}
        ORDER BY page_time DESC, d.id DESC LIMIT ?
      `)
      .all(...selection.params);
    const result = page(rows, limit, row => this.documentRow(row, includeMetadata), "page_time");
    if (filters.streamSources && result.items.length) {
      const linked = new Set(this.db.prepare("SELECT DISTINCT document_id FROM document_entity_mentions WHERE document_id IN (SELECT value FROM json_each(?))")
        .all(JSON.stringify(result.items.map(item => item.id))).map(row => row.document_id));
      for (const item of result.items) {
        item.companies = linked.has(item.id) ? this.getDocumentCompanyContexts(item.id, ["TWSE", "TPEX", "NASDAQ", "NYSE"]) : [];
      }
    }
    return result;
  }

  representativeMediaForStories(storyIds) {
    const ids = [...new Set((storyIds || []).filter(Boolean))];
    if (ids.length === 0) return new Map();
    const placeholders = ids.map(() => "?").join(", ");
    const rows = this.db.prepare(`
      SELECT sd.story_id AS scope_id, story.representative_document_id AS preferred_document_id,
             sd.similarity_score AS evidence_confidence, dm.*, source.media_policy_json AS source_policy_json
      FROM story_documents sd
      JOIN stories story ON story.id = sd.story_id
      JOIN document_media dm ON dm.document_id = sd.document_id AND dm.is_representative = 1
      JOIN documents owner ON owner.id=dm.document_id AND owner.source_id=dm.source_id
      JOIN sources source ON source.id = dm.source_id AND source.enabled=1
      WHERE sd.story_id IN (${placeholders})
    `).all(...ids);
    return selectScopedRepresentativeMedia(rows);
  }

  representativeMediaForEvents(eventIds) {
    const ids = [...new Set((eventIds || []).filter(Boolean))];
    if (ids.length === 0) return new Map();
    const placeholders = ids.map(() => "?").join(", ");
    const rows = this.db.prepare(`
      SELECT ee.event_id AS scope_id, event.representative_document_id AS preferred_document_id,
             ee.confidence AS evidence_confidence, dm.*, source.media_policy_json AS source_policy_json
      FROM event_evidence ee
      JOIN events event ON event.id = ee.event_id
      JOIN document_media dm ON dm.document_id = ee.document_id AND dm.is_representative = 1
      JOIN documents owner ON owner.id=dm.document_id AND owner.source_id=dm.source_id
      JOIN sources source ON source.id = dm.source_id AND source.enabled=1
      WHERE ee.event_id IN (${placeholders})
    `).all(...ids);
    return selectScopedRepresentativeMedia(rows);
  }

  documentRow(row, includeMetadata) {
    const sourcePolicy = parseJson(row.media_policy_json, {});
    const persistedRepresentative = parseJson(row.representative_media_json);
    const representativeMedia = persistedRepresentative
      ? applyEffectiveMediaPolicy({
          ...persistedRepresentative,
          document_id: persistedRepresentative.document_id || row.id,
          source_id: persistedRepresentative.source_id || row.source_id
        }, sourcePolicy)
      : null;
    const rawMetadata = parseJson(row.raw_metadata_json, {});
    const document = {
      id: row.id,
      source_id: row.source_id,
      source_name: row.source_name,
      source_attribution: row.source_attribution || row.source_name,
      source_policy_note: row.source_policy_note || null,
      discovery_provider: rawMetadata.discovery_provider || row.source_name || null,
      source_class: row.source_class,
      authority_class: row.authority_class,
      source_countries: parseJson(row.source_countries_json, []),
      external_id: row.external_id,
      document_type: row.document_type,
      canonical_url: row.canonical_url,
      title: row.title,
      summary: row.summary,
      body_excerpt: row.body_excerpt,
      language: row.language,
      published_at: row.published_at,
      observed_at: row.observed_at,
      fetched_at: row.fetched_at,
      author: row.author,
      publisher: row.publisher,
      publisher_key: row.publisher_key,
      domains: row.domains_json
        ? parseJson(row.domains_json, []).map((entry) => ({ domain: entry.domain, confidence: Number(entry.confidence) }))
        : this.db.prepare("SELECT domain, confidence FROM document_domains WHERE document_id = ? ORDER BY confidence DESC").all(row.id).map((entry) => ({ domain: entry.domain, confidence: Number(entry.confidence) })),
      event_key: row.event_key,
      event_type_candidate: row.event_type_candidate,
      raw_severity: row.raw_severity,
      event_eligible: Boolean(row.event_eligible),
      promotion_decision: normalizePromotionDecision(parseJson(row.promotion_decision_json)),
      location: parseJson(row.location_json),
      tags: parseJson(row.tags_json, []),
      first_seen_at: row.first_seen_at,
      last_seen_at: row.last_seen_at,
      representative_media: mediaRow(representativeMedia),
      rights: publicDocumentRights(rawMetadata.rights),
      ...(rawMetadata.filing && { filing: rawMetadata.filing }),
      classification: parseJson(row.classification_json, null)
    };
    if (includeMetadata) {
      document.raw_metadata = rawMetadata;
      document.media = this.db
        .prepare("SELECT * FROM document_media WHERE document_id = ? ORDER BY is_representative DESC, id")
        .all(row.id)
        .map((media) => mediaRow(applyEffectiveMediaPolicy(media, sourcePolicy))).filter(Boolean);
    }
    return document;
  }

  eventRegionalContext(eventId, relevance) {
    const locations = this.db.prepare("SELECT * FROM event_locations WHERE event_id = ? ORDER BY is_primary DESC, id").all(eventId).map(locationRow);
    const supportingSources = this.db.prepare(`SELECT d.id, d.source_id, s.authority_class,
      s.countries_json, json_extract(d.raw_metadata_json, '$.source_scope') AS source_scope
      FROM event_evidence ee JOIN documents d ON d.id=ee.document_id JOIN sources s ON s.id=d.source_id
      WHERE ee.event_id=? AND ee.supports=1`).all(eventId)
      .map(document => ({ ...document, source_countries: parseJson(document.countries_json, []) }));
    const geography = projectEventGeography(locations, relevance, supportingSources);
    return { geography, regional_relevance: relevance.map(entry => ({
      match: countriesForRegions([entry.region_code]).some(country => geography.direct_countries.includes(country)) ? "direct" : "related",
      region_code: entry.region_code, score: Number(entry.score),
      reason_codes: Array.isArray(entry.reason_codes) ? entry.reason_codes : [],
      evidence: Array.isArray(entry.evidence) ? entry.evidence : [],
      method: entry.method, version: entry.version, evaluated_at: entry.evaluated_at
    })) };
  }

  eventRow(row, representativeMedia) {
    const regional = this.eventRegionalContext(row.id, parseJson(row.regional_relevance_json, []));
    return {
      ...regional,
      publication_status: row.publication_status || "published",
      publication_reason: row.publication_reason || null,
      id: row.id,
      event_type: row.event_type,
      title: row.title,
      summary: row.summary,
      primary_domain: row.primary_domain,
      domains: row.domains_json
        ? parseJson(row.domains_json, []).map((entry) => ({ domain: entry.domain, confidence: Number(entry.confidence) }))
        : this.db.prepare("SELECT domain, confidence FROM event_domains WHERE event_id = ? ORDER BY confidence DESC").all(row.id).map((entry) => ({ domain: entry.domain, confidence: Number(entry.confidence) })),
      lifecycle: row.lifecycle,
      verification_status: row.verification_status,
      event_severity: row.event_severity,
      confidence: Number(row.confidence),
      occurred_at: row.occurred_at,
      first_seen_at: row.first_seen_at,
      last_updated_at: row.last_updated_at,
      geo_scope: row.geo_scope,
      story_count: Number(row.story_count || 0),
      evidence_count: Number(row.evidence_count || 0),
      independent_source_count: Number(row.independent_source_count || 0),
      has_primary_source: Boolean(row.has_primary_source),
      has_official_source: Boolean(row.has_official_source),
      representative_document_id: row.representative_document_id,
      derivation: { method: row.derivation_method, version: row.derivation_version },
      representative_source: row.representative_source || null,
      representative_publisher: row.representative_publisher || null,
      representative_url: row.representative_url || null,
      representative_media: mediaRow(representativeMedia === undefined ? parseJson(row.representative_media_json) : representativeMedia),
      evidence_ids: parseJson(row.evidence_ids_json, []),
      location: row.location_label
        ? {
            label: row.location_label,
            country_code: row.country_code,
            latitude: row.latitude === null || row.latitude === undefined ? null : Number(row.latitude),
            longitude: row.longitude === null || row.longitude === undefined ? null : Number(row.longitude),
            geometry_type: row.geometry_type,
            precision: row.precision,
            role: row.precision === "issuer" ? "subject_location" : "event_location"
          }
        : null
    };
  }
}

const completedRunHealth = `(SELECT f.status FROM source_runs f WHERE f.source_id=s.id
  AND f.status<>'running' AND f.finished_at IS NOT NULL AND f.trigger_kind NOT IN ('issuer_history','publisher_replay')
  ORDER BY f.started_at DESC LIMIT 1) AS completed_status,
  (SELECT f.error_message FROM source_runs f WHERE f.source_id=s.id AND f.status<>'running'
    AND f.finished_at IS NOT NULL AND f.trigger_kind NOT IN ('issuer_history','publisher_replay') ORDER BY f.started_at DESC LIMIT 1) AS completed_error`;

function sourceHealth(row, recovery, observedAt = Date.now()) {
  const effective = row.last_status==="running" ? row.completed_status : row.last_status;
  const lastSuccess = Date.parse(row.last_success_at || "");
  const ageMs = Number.isFinite(lastSuccess) ? Math.max(0, observedAt - lastSuccess) : null;
  const freshnessStatus = !Number.isFinite(lastSuccess)
    ? "missing"
    : ageMs > Math.max(60_000, Number(row.cadence_ms || 0)) * 2
      ? "stale"
      : "current";
  const status = !row.enabled
    ? "disabled"
    : effective === "success"
      ? "healthy"
      : effective === "partial"
        ? "degraded"
        : ["failed", "rate_limited"].includes(effective)
          ? "failed"
          : "unknown";
  return {
    status,
    freshness_status: freshnessStatus,
    age_ms: ageMs,
    last_fetch_status: row.last_status || null,
    last_checked_at: row.last_checked_at || null,
    last_success_at: row.last_success_at || null,
    last_error: (row.last_status==="running" ? row.completed_error : row.last_error) || null,
    last_gap_status: recovery?.gap_status === "unknown" || recovery?.first_gap_at || recovery?.unresolved_windows
      ? "unknown" : recovery?.gap_status === "recovering" ? "recoverable_partial" : row.last_gap_status || "none"
  };
}

function sourceRow(row, recovery, observedAt) {
  return {
    recovery,
    id: row.id,
    name: row.name,
    provider_type: row.provider_type,
    source_class: row.source_class,
    authority_class: row.authority_class,
    document_type: row.document_type,
    catchup_mode: row.catchup_mode || "latest_only",
    homepage: row.homepage,
    docs_url: row.docs_url,
    attribution: row.attribution,
    policy_note: row.policy_note,
    media_policy: parseJson(row.media_policy_json, {}),
    coverage: parseJson(row.coverage_json, {}),
    enabled: Boolean(row.enabled),
    disabled_reason: row.disabled_reason,
    domains: parseJson(row.domains_json, []),
    languages: parseJson(row.languages_json, []),
    countries: parseJson(row.countries_json, []),
    cadence_ms: Number(row.cadence_ms),
    timeout_ms: Number(row.timeout_ms),
    health: {
      ...sourceHealth(row, recovery, observedAt),
      expected_next_at: row.next_due_at || null,
      last_failure_at: row.last_failure_at || null,
      last_item_count: Number(row.last_item_count || 0),
      latency_ms: row.latency_ms === null || row.latency_ms === undefined ? null : Number(row.latency_ms),
      not_modified: Boolean(row.last_not_modified),
      targets: {
        registered: Number(row.target_count || 0),
        enabled: Number(row.enabled_target_count || 0),
        failed: Number(row.failed_target_count || 0),
        latest_success_at: row.latest_target_success_at || null
      },
      running: Boolean(row.lease_owner && Date.parse(row.lease_expires_at || "") > Date.now()),
      consecutive_failures: Number(row.consecutive_failures || 0),
      backoff_until: row.backoff_until || null,
      last_catchup_from: row.last_catchup_from || null,
      last_catchup_to: row.last_catchup_to || null
    }
  };
}

function normalizePromotionDecision(value) {
  if (!value) return null;
  return {
    status: value.status,
    eligible: Boolean(value.eligible),
    reason_codes: Array.isArray(value.reason_codes) ? value.reason_codes : [],
    method: value.method,
    version: value.version,
    evaluated_at: value.evaluated_at,
    details: value.details && typeof value.details === "object" ? value.details : {}
  };
}

function sourceTargetRow(row) {
  return {
    id: row.id,
    source_id: row.source_id,
    entity_id: row.entity_id || null,
    security_id: row.security_id || null,
    identifier: {
      namespace: row.identifier_namespace,
      authority: row.identifier_authority,
      scope: row.identifier_scope,
      value: row.identifier_value
    },
    request_key: row.request_key,
    enabled: Boolean(row.enabled),
    priority_tier: Number(row.priority_tier || 100),
    cadence_ms: Number(row.cadence_ms || 0),
    next_due_at: row.next_due_at || null,
    consecutive_failures: Number(row.consecutive_failures || 0),
    backoff_until: row.backoff_until || null,
    last_attempt_at: row.last_attempt_at || null,
    last_success_at: row.last_success_at || null,
    last_match_at: row.last_match_at || null,
    last_outcome: row.last_outcome || null,
    policy: parseJson(row.policy_json, {})
  };
}

export function mergeDocumentMetadata(previous, current, sourceId) {
  const merged = { ...(previous || {}), ...(current || {}) };
  // An amended notice replaces its assertions. Historical evidence lives in topic_history.
  if (current?.revision_hash && previous?.revision_hash !== current.revision_hash) {
    for (const key of ["claims", "withdrawn", "provider_status", "original_url", "original_verified", "reported_announcement_at", "weekly_refresh_unchanged"]) {
      if (!Object.hasOwn(current,key)) delete merged[key];
    }
  }
  if (sourceId === "sec-issuer-submissions" && previous?.filing?.report
      && current?.filing?.accession === previous.filing.accession && current.filing.cik === previous.filing.cik
      && current.filing.report_date === previous.filing.report_date && !current.filing.report) {
    merged.filing = { ...current.filing, report: previous.filing.report };
  }
  const retractions = sourceId === NEWS_SOURCE && Array.isArray(current?.entity_hint_retractions) ? current.entity_hint_retractions : [];
  if (previous?.target_relevance || current?.target_relevance) {
    merged.target_relevance = { ...(previous?.target_relevance || {}), ...(current?.target_relevance || {}) };
  }
  for (const field of ["entity_hints", "discovery_targets", "tags"]) {
    if (field === "tags" && current?.revision_hash && current.revision_hash !== previous?.revision_hash) {
      merged.tags = Array.isArray(current.tags) ? current.tags : [];
      continue;
    }
    const old = Array.isArray(previous?.[field]) ? previous[field] : [];
    const retained = field === "entity_hints" ? old.filter(hint => {
      if (Array.isArray(current.entity_hints) && hint.provenance?.source_id === sourceId
          && ["publisher-title-v1", "publisher-title-v2"].includes(hint.provenance.validator)) return false;
      return !retractions.some(retraction => isRetractableNewsHint(hint, retraction));
    }) : old;
    const values = [...retained, ...(Array.isArray(current?.[field]) ? current[field] : [])];
    if (values.length > 0 || (field === "entity_hints" && retractions.length)) {
      merged[field] = values.filter((value, index) => values.findIndex(candidate => boundedJson(candidate, 2000) === boundedJson(value, 2000)) === index);
    }
  }
  delete merged.entity_hint_retractions;
  return merged;
}

function scheduleRow(row) {
  return {
    source_id: row.source_id,
    cadence_ms: Number(row.cadence_ms || 0),
    next_due_at: row.next_due_at || null,
    lease_owner: row.lease_owner || null,
    lease_expires_at: row.lease_expires_at || null,
    consecutive_failures: Number(row.consecutive_failures || 0),
    backoff_until: row.backoff_until || null,
    last_attempt_at: row.last_attempt_at || null,
    last_success_at: row.last_success_at || null,
    last_outcome: row.last_outcome || null,
    last_gap_status: row.last_gap_status || "none",
    last_catchup_from: row.last_catchup_from || null,
    last_catchup_to: row.last_catchup_to || null,
    updated_at: row.updated_at
  };
}

function initialNextDue(now, lastSuccessAt, cadenceMs, collectOnStart) {
  const nowMs = Date.parse(now);
  if (collectOnStart) return now;
  const lastSuccessMs = Date.parse(lastSuccessAt || "");
  const cadence = Math.max(60_000, Number(cadenceMs || 0));
  if (Number.isFinite(lastSuccessMs)) return new Date(lastSuccessMs + cadence).toISOString();
  return new Date(nowMs + cadence).toISOString();
}

function storyRow(row, representativeMedia) {
  return {
    id: row.id,
    canonical_title: row.canonical_title,
    summary: row.representative_summary || null,
    status: row.status,
    version: Number(row.version || 0),
    first_seen_at: row.first_seen_at,
    last_seen_at: row.last_seen_at,
    document_count: Number(row.document_count || 0),
    independent_source_count: Number(row.independent_source_count || 0),
    domains: uniqueDomains(parseJson(row.domains_json, [])),
    cluster_method: row.cluster_method,
    cluster_version: row.cluster_version,
    representative_document_id: row.representative_document_id,
    merged_into_story_id: row.merged_into_story_id || null,
    representative_media: mediaRow(representativeMedia === undefined ? parseJson(row.representative_media_json) : representativeMedia)
  };
}

function mediaRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    document_id: row.document_id || null,
    source_id: row.source_id || null,
    kind: row.kind,
    role: row.role,
    url: row.url,
    thumbnail_url: row.thumbnail_url || null,
    origin: row.origin,
    mime_type: row.mime_type || null,
    width: row.width === null || row.width === undefined ? null : Number(row.width),
    height: row.height === null || row.height === undefined ? null : Number(row.height),
    alt_text: row.alt_text || null,
    attribution: row.attribution || null,
    rights_class: row.rights_class,
    display_policy: row.display_policy,
    policy_version: row.policy_version,
    policy_reason: row.policy_reason,
    is_representative: row.is_representative === undefined ? true : Boolean(row.is_representative)
  };
}

function selectScopedRepresentativeMedia(rows) {
  const grouped = new Map();
  for (const row of rows) {
    const candidates = grouped.get(row.scope_id) || [];
    candidates.push({
      ...row,
      current_source_policy: parseJson(row.source_policy_json, {})
    });
    grouped.set(row.scope_id, candidates);
  }

  const selected = new Map();
  for (const [scopeId, candidates] of grouped) {
    selected.set(scopeId, selectRepresentativeMedia(candidates, {
      preferredDocumentId: candidates[0]?.preferred_document_id || null
    }));
  }
  return selected;
}

function uniqueDomains(values) {
  const result = new Map();
  for (const value of Array.isArray(values) ? values : []) {
    if (!value?.domain) continue;
    const confidence = Number(value.confidence || 0);
    result.set(value.domain, Math.max(result.get(value.domain) || 0, confidence));
  }
  return [...result.entries()]
    .map(([domain, confidence]) => ({ domain, confidence }))
    .sort((left, right) => right.confidence - left.confidence);
}

function storyUpdateRow(row) {
  return {
    id: row.id,
    sequence: Number(row.sequence),
    story_id: row.story_id,
    event_id: row.event_id,
    story_version: Number(row.story_version),
    change_type: row.change_type,
    primary_domain: row.primary_domain,
    verification_status: row.verification_status,
    importance: {
      level: row.event_severity,
      reason_codes: parseJson(row.reason_codes_json, [])
    },
    previous_state: parseJson(row.previous_state_json),
    current_state: parseJson(row.current_state_json, {}),
    evidence_ids: parseJson(row.evidence_ids_json, []),
    occurred_at: row.occurred_at,
    created_at: row.created_at
  };
}

function consumerEventState(event) {
  const primaryLocation = (event.locations || []).find((location) => Boolean(location.is_primary)) || event.locations?.[0] || null;
  return {
    publication_status: event.publication_status || "published",
    publication_reason: event.publication_reason || null,
    id: event.id,
    event_type: event.event_type,
    title: event.title,
    summary: event.summary || null,
    primary_domain: event.primary_domain,
    domains: (event.domains || [])
      .map((entry) => ({ domain: entry.domain, confidence: Number(entry.confidence) }))
      .sort((left, right) => left.domain.localeCompare(right.domain)),
    lifecycle: event.lifecycle,
    verification_status: event.verification_status,
    event_severity: event.event_severity,
    occurred_at: event.occurred_at || null,
    first_seen_at: event.first_seen_at,
    last_updated_at: event.last_updated_at,
    evidence_count: Number(event.evidence_count || event.evidence?.length || 0),
    independent_source_count: Number(event.independent_source_count || 0),
    has_primary_source: Boolean(event.has_primary_source),
    has_official_source: Boolean(event.has_official_source),
    evidence_ids: (event.evidence || []).map((entry) => entry.document_id).filter(Boolean).sort(),
    entity_ids: (event.entities || []).map((entry) => entry.id).filter(Boolean).sort(),
    regional_relevance: (event.regional_relevance || [])
      .map((entry) => ({
        region_code: entry.region_code,
        score: Number(entry.score),
        reason_codes: [...(entry.reason_codes || [])].sort(),
        method: entry.method,
        version: entry.version
      }))
      .sort((left, right) => left.region_code.localeCompare(right.region_code)),
    location: primaryLocation
      ? {
          id: primaryLocation.id,
          label: primaryLocation.label || null,
          country_code: primaryLocation.country_code || null,
          latitude: primaryLocation.latitude === null || primaryLocation.latitude === undefined ? null : Number(primaryLocation.latitude),
          longitude: primaryLocation.longitude === null || primaryLocation.longitude === undefined ? null : Number(primaryLocation.longitude),
          precision: primaryLocation.precision || null
        }
      : null
  };
}

function changeReasonCodes(previous, current) {
  if (previous && previous.publication_status !== current.publication_status) return ["PUBLICATION_POLICY_CHANGED"];
  if (!previous) return ["STORY_CREATED"];
  const reasons = [];
  if (previous.verification_status !== current.verification_status) reasons.push("VERIFICATION_CHANGED");
  if (previous.event_severity !== current.event_severity) reasons.push("SEVERITY_CHANGED");
  if (previous.lifecycle !== current.lifecycle) reasons.push("LIFECYCLE_CHANGED");
  if (previous.event_type !== current.event_type) reasons.push("EVENT_TYPE_CHANGED");
  if (previous.title !== current.title) reasons.push("TITLE_CHANGED");
  if (previous.summary !== current.summary) reasons.push("SUMMARY_CHANGED");
  if (previous.occurred_at !== current.occurred_at) reasons.push("OCCURRED_AT_CHANGED");
  if (JSON.stringify(previous.domains) !== JSON.stringify(current.domains)) reasons.push("DOMAINS_CHANGED");
  if (JSON.stringify(previous.evidence_ids) !== JSON.stringify(current.evidence_ids)) reasons.push("EVIDENCE_CHANGED");
  if (JSON.stringify(previous.entity_ids) !== JSON.stringify(current.entity_ids)) reasons.push("ENTITIES_CHANGED");
  if (JSON.stringify(previous.location) !== JSON.stringify(current.location)) reasons.push("LOCATION_CHANGED");
  if (JSON.stringify(previous.regional_relevance) !== JSON.stringify(current.regional_relevance)) reasons.push("REGIONAL_RELEVANCE_CHANGED");
  if (previous.independent_source_count !== current.independent_source_count) reasons.push("SOURCE_INDEPENDENCE_CHANGED");
  if (previous.has_primary_source !== current.has_primary_source) reasons.push("PRIMARY_SOURCE_STATUS_CHANGED");
  if (previous.has_official_source !== current.has_official_source) reasons.push("OFFICIAL_SOURCE_STATUS_CHANGED");
  return reasons;
}

function selectChangeType(previous, current, reasonCodes) {
  if (!previous) return "story_created";
  if (previous.verification_status !== current.verification_status) {
    if (current.verification_status === "retracted") return "story_retracted";
    if (current.verification_status === "corrected") return "story_corrected";
    if (current.verification_status === "disputed") return "story_disputed";
  }
  if (previous.lifecycle !== current.lifecycle && current.lifecycle === "resolved") return "event_resolved";
  if (previous.event_severity !== current.event_severity && severityRank(current.event_severity) > severityRank(previous.event_severity)) {
    return "event_escalated";
  }
  if (reasonCodes.includes("VERIFICATION_CHANGED")) return "verification_changed";
  if (reasonCodes.includes("SEVERITY_CHANGED")) return "severity_changed";
  if (reasonCodes.includes("EVIDENCE_CHANGED") && current.evidence_ids.length > previous.evidence_ids.length) return "evidence_added";
  return "story_updated";
}

function severityRank(value) {
  return { low: 1, medium: 2, high: 3, critical: 4 }[value] || 0;
}

function entityRow(row) {
  return {
    id: row.id,
    entity_type: row.entity_type,
    canonical_name: row.canonical_name,
    country_code: row.country_code,
    metadata: parseJson(row.metadata_json, {}),
    role: row.role || undefined,
    confidence: row.confidence === undefined ? undefined : Number(row.confidence)
  };
}

function aliasRow(row) {
  return {
    alias: row.alias,
    language: row.language || null,
    alias_type: row.alias_type,
    method: row.method,
    confidence: Number(row.confidence),
    status: row.status,
    source_id: row.source_id || null,
    source_run_id: row.source_run_id || null,
    raw_fetch_id: row.raw_fetch_id || null,
    valid_from: row.valid_from || null,
    valid_to: row.valid_to || null
  };
}

function identifierRow(row) {
  return {
    id: row.id,
    namespace: row.namespace,
    authority: row.authority,
    scope: row.scope,
    value: row.display_value,
    normalized_value: row.normalized_value,
    status: row.status,
    valid_from: row.valid_from || null,
    valid_to: row.valid_to || null,
    source_id: row.source_id || null,
    source_run_id: row.source_run_id || null,
    raw_fetch_id: row.raw_fetch_id || null,
    confidence: Number(row.confidence),
    method: row.method,
    metadata: parseJson(row.metadata_json, {})
  };
}

function relationRow(row) {
  return {
    id: row.id,
    relation_type: row.relation_type,
    from: { id: row.from_entity_id, canonical_name: row.from_name, entity_type: row.from_type },
    to: { id: row.to_entity_id, canonical_name: row.to_name, entity_type: row.to_type },
    status: row.status,
    confidence: Number(row.confidence),
    method: row.method,
    valid_from: row.valid_from || null,
    valid_to: row.valid_to || null,
    source_id: row.source_id || null,
    source_run_id: row.source_run_id || null,
    raw_fetch_id: row.raw_fetch_id || null,
    metadata: parseJson(row.metadata_json, {})
  };
}

function snapshotRow(row) {
  return {
    id: row.id,
    source_id: row.source_id,
    source_run_id: row.source_run_id,
    status: row.status,
    snapshot_complete: Boolean(row.snapshot_complete),
    truncated: Boolean(row.truncated),
    upstream_item_count: row.upstream_item_count === null ? null : Number(row.upstream_item_count),
    member_count: Number(row.member_count),
    observed_at: row.observed_at,
    warnings: parseJson(row.warnings_json, [])
  };
}

function locationRow(row) {
  return {
    id: row.id,
    label: row.label,
    country_code: row.country_code,
    admin1: row.admin1,
    city: row.city,
    geometry_type: row.geometry_type,
    latitude: row.latitude === null ? null : Number(row.latitude),
    longitude: row.longitude === null ? null : Number(row.longitude),
    geometry: parseJson(row.geometry_json),
    precision: row.precision,
    role: row.precision === "issuer" ? "subject_location" : "event_location",
    confidence: Number(row.confidence),
    is_primary: Boolean(row.is_primary)
  };
}

const documentClock = "COALESCE(d.published_at, d.observed_at, d.fetched_at)";
const announcement = "json_extract(d.raw_metadata_json,'$.reported_announcement_at')";
const reportedClock = `COALESCE(d.published_at,
  CASE WHEN json_valid(d.raw_metadata_json) THEN
    CASE WHEN COALESCE(json_extract(d.raw_metadata_json,'$.time_precision'),'second')
         NOT IN ('minute','second','millisecond') THEN NULL
         WHEN ${announcement} GLOB '????-??-??T??:??*Z'
           OR ${announcement} GLOB '????-??-??T??:??*[+-]??:??'
      THEN strftime('%Y-%m-%dT%H:%M:%fZ', ${announcement}) END
  END, d.observed_at, d.fetched_at)`;

// Ordinary results remain ordered by the covering text index. Only the
// sparse publisher announcements need a different clock. Rank both sets
// after applying identical filters and the keyset boundary, then merge.
function documentSelection(db, filters, where, params) {
  const predicate = clock => where.replaceAll("DOC_CLOCK", clock);
  const scan = textScan(filters, db, "idx_docs_search");
  if (!filters.q || !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_doc_reported'").get()) {
    const time = filters.q ? reportedClock : documentClock;
    return { prefix: "", from: "documents d " + scan, where: predicate(time), time, params };
  }
  const prefix = `WITH reported AS MATERIALIZED (
      SELECT rowid AS rid FROM documents INDEXED BY idx_doc_reported
      WHERE published_at IS NULL AND json_extract(raw_metadata_json,'$.reported_announcement_at') IS NOT NULL
    ), ordinary AS MATERIALIZED (
      SELECT d.rowid AS rid, ${documentClock} AS sort_time FROM documents d ${scan}
      WHERE ${predicate(documentClock)} AND d.rowid NOT IN (SELECT rid FROM reported)
      ORDER BY sort_time DESC, d.id DESC LIMIT ?
    ), matching AS (
      SELECT rid, sort_time FROM ordinary
      UNION ALL
      SELECT d.rowid, ${reportedClock} FROM reported r CROSS JOIN documents d ON d.rowid=r.rid
      WHERE ${predicate(reportedClock)}
    )`;
  return { prefix, from: "matching m CROSS JOIN documents d ON d.rowid=m.rid", time:"m.sort_time",
    where: "1=1", params:[...params, ...params] };
}

function page(rows, limit, mapper, timeSelector) {
  const hasMore = rows.length > limit;
  const selected = rows.slice(0, limit);
  const items = selected.map(mapper);
  const last = selected.at(-1);
  const time = last ? (typeof timeSelector === "function" ? timeSelector(last) : last[timeSelector]) : null;
  return {
    items,
    next_cursor: hasMore && last ? encodeCursor({ time, id: last.id }) : null
  };
}

function encodeCursor(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function decodeCursor(value) {
  if (!value) return null;
  try {
    const parsed = JSON.parse(Buffer.from(String(value), "base64url").toString("utf8"));
    return parsed?.time && parsed?.id ? parsed : null;
  } catch {
    return null;
  }
}

function clampLimit(value) {
  const number = Number(value || 50);
  return Math.max(1, Math.min(200, Number.isFinite(number) ? Math.floor(number) : 50));
}

function normalizeMarket(value) {
  const market = String(value || "").trim().toUpperCase();
  return ["TWSE", "TPEX", "NASDAQ", "NYSE"].includes(market) ? market : null;
}

function publicDocumentRights(value) {
  if (!value || typeof value !== "object") return null;
  return {
    usage_context: value.usage_context || null,
    full_text_stored: Boolean(value.full_text_stored),
    attribution_required: Boolean(value.attribution_required),
    advertising_allowed: value.advertising_allowed === true,
    source_link_required: Boolean(value.source_link_required),
    requires_unmodified_display: Boolean(value.requires_unmodified_display)
  };
}

function latestIso(values) {
  const times = values.map((value) => Date.parse(value || "")).filter(Number.isFinite);
  return times.length ? new Date(Math.max(...times)).toISOString() : null;
}

// Shared Event predicate: Stories must satisfy all Event constraints on the same
// linked Event. Every predicate is applied in SQL before pagination/candidate LIMIT.
// A leading wildcard cannot seek a B-tree. For an unrestricted substring
// search, walking the latest-time index costs a random table read per row
// on a miss. Let SQLite scan sequentially and keep its bounded top-N sort.
// Leave scoped requests free to choose selective source/time/type indexes.
function textScan(filters, db, index) {
  const global = filters.q && !filters.source && !filters.streamSources && !filters.domain &&
    !filters.document_type && !filters.event_type && !filters.from && !filters.to &&
    !filters.status && !filters.verification && !filters.brief_before;
  if (!global) return "";
  // Match directly against ordered text keys. Only fetch wide rows for
  // matches. Older read-only databases can still scan in physical order.
  if (index && db.prepare("SELECT 1 FROM sqlite_schema WHERE type='index' AND name=?").get(index))
    return "INDEXED BY " + index;
  return "NOT INDEXED";
}

function appendEventFilters(clauses, values, filters, regions) {
  if (filters.domain) {
    clauses.push(filters.domain_match === "primary" ? "e.primary_domain = ?"
      : "EXISTS (SELECT 1 FROM event_domains ed WHERE ed.event_id=e.id AND ed.domain=?)");
    values.push(filters.domain);
  }
  for (const [field, column] of [["event_type","event_type"],["severity","event_severity"],
    ["verification","verification_status"],["lifecycle","lifecycle"]]) {
    if (filters[field]) { clauses.push(`e.${column} = ?`); values.push(filters[field]); }
  }
  for (const [field,column] of [["exclude_lifecycles","lifecycle"],["exclude_verifications","verification_status"]]) {
    const excluded = [...new Set((Array.isArray(filters[field]) ? filters[field] : []).filter(Boolean))];
    if (excluded.length) { clauses.push(`e.${column} NOT IN (${excluded.map(()=>"?").join(",")})`); values.push(...excluded); }
  }
  if (filters.country) {
    clauses.push("EXISTS (SELECT 1 FROM event_locations el2 WHERE el2.event_id=e.id AND el2.country_code=?)");
    values.push(filters.country.toUpperCase());
  }
  if (filters.stock) {
    clauses.push("e.id IN (SELECT linked.event_id FROM event_entities linked WHERE linked.entity_id IN (?, ?))");
    values.push(filters.stock.company_id, filters.stock.security_id);
  }
  if (filters.entity) {
    clauses.push("EXISTS (SELECT 1 FROM event_entities ee JOIN entities en ON en.id=ee.entity_id WHERE ee.event_id=e.id AND (en.id=? OR en.canonical_name LIKE ?))");
    values.push(filters.entity, `%${filters.entity}%`);
  }
  if (!regions.length) return; // global is not a demand for a known location.
  if (filters.region_match !== "direct") {
    clauses.push(`EXISTS (SELECT 1 FROM event_regional_relevance rr WHERE rr.event_id=e.id
      AND rr.region_code IN (${regions.map(()=>"?").join(",")}) AND rr.score>0)`);
    values.push(...regions);
    return;
  }
  const countries = countriesForRegions(regions), placeholders = countries.map(()=>"?").join(",");
  clauses.push(`(EXISTS (SELECT 1 FROM event_locations direct_location WHERE direct_location.event_id=e.id
      AND direct_location.country_code IN (${placeholders}))
    OR EXISTS (SELECT 1 FROM event_regional_relevance rr,
      json_each(atlas_direct_impact_evidence(rr.region_code,rr.score,rr.reason_codes_json,rr.evidence_json)) evidence
      JOIN event_evidence support ON support.event_id=rr.event_id
        AND support.document_id=json_extract(evidence.value,'$.document_id') AND support.supports=1
      JOIN documents document ON document.id=support.document_id
        AND document.source_id=json_extract(evidence.value,'$.source_id')
      WHERE rr.event_id=e.id AND rr.region_code IN (${placeholders})))`);
  values.push(...countries,...countries);
}

function decodeMacro(db,row) {
  if (!macroProducers.includes(row.producer)) throw new Error("Unsupported change producer");
  return macroChangeRow(db,row);
}
