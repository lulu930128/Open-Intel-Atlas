import { createMediaRecovery } from "./sources/news/mediaRecovery.js";
import { issuerHistory } from "./sources/finance/issuerHistory.js";
import { claimIssuerHistory,finishIssuerHistory,buildCatchupWindow, completionState, saveRecovery } from "./atlasRecovery.js";
import { trackingSlice } from "./entities/tracking.js";
import { performance } from "node:perf_hooks";
import { macroNextDue, pendingWatchReleases, wakeMacroSchedules } from "./macro/scheduler.js";
import { randomUUID } from "node:crypto";
import { createSourceResult } from "./atlasContracts.js";
import { boundedJson } from "./core/utils.js";
import { processSourceResultCooperatively, refreshPublisherLinks } from "./atlasPipeline.js";
import { buildPublisherMatcher, buildTargetIdentityContext, NEWS_SOURCE } from "./entities/companyNewsRelevance.js";

export { buildCatchupWindow };
const recoveryEvidence = Symbol("recoveryEvidence");

export function createCollector({ store, registry, http, config, logger = console, clock = () => new Date(), beforeCollect, afterPersist }) {
  const active = new Set();
  const reviewedPublishers = new Map();
  const lastResults = new Map();
  const nowIso = () => clock().toISOString();

  async function runSource(sourceId, options = {}) {
    const source = registry.get(sourceId);
    if (!source) {
      throw new Error(`Unknown source: ${sourceId}`);
    }
    if (active.has(sourceId)) {
      return { source_id: sourceId, status: "skipped", reason: "already_running" };
    }

    const current = nowIso();
    let replay;
    if (source.enabled && !options.schedulerOwner && options.publisherReplay === undefined &&
        (source.minimumPollMs || source.readerHistory || sourceId === "gdelt-doc")) {
      // Direct collection when scheduling is disabled still observes the
      // last durable lease and provider/local cooldowns.
      const state = store.getScheduleState(sourceId);
      const recovery = store.db.prepare("SELECT provider_retry_at,local_retry_at FROM source_recovery WHERE source_id=?").get(sourceId);
      const until = [state?.backoff_until,state?.lease_expires_at,recovery?.provider_retry_at,recovery?.local_retry_at]
        .filter(Boolean).sort().at(-1);
      if (until > current) return {source_id:sourceId,status:"skipped",reason:"source_cooldown",retry_after_at:until};
    }
    if (options.publisherReplay !== undefined) {
      // Internal offline bootstrap only. Neither API nor scheduler accepts a
      // payload. Retain captured_at separately from the local replay clock.
      if (!source.enabled || !source.replayPublisher || options.schedulerOwner || options.history ||
          config.contentUsageContext !== "personal_noncommercial" || config.collector.schedulerEnabled)
        throw new Error("Publisher replay unavailable");
      replay = source.replayPublisher({source,now:nowIso,matchTitle:buildPublisherMatcher(store,sourceId)},options.publisherReplay);
      const prior = store.db.prepare("SELECT 1 FROM documents WHERE id=?");
      const missing = replay.documents.filter(d => !prior.get(d.id));
      if (!missing.length && store.db.prepare("SELECT 1 FROM raw_fetch_records WHERE id=?").get(replay.fetches[0].id))
        return {source_id:sourceId,status:"skipped",reason:"already_present"};
      replay.counts.intentionally_skipped_count = replay.documents.length - missing.length;
      replay.counts.processed_item_count = replay.counts.document_count = missing.length;
      replay.documents = missing;
    } else if (source.enabled && source.minimumPollMs) {
      const due = store.publisherNextPollAt(sourceId,current);
      if (due) return {source_id:sourceId,status:"skipped",reason:"publisher_ttl",retry_after_at:due};
    }
    const startedAt = current;
    const runId = store.beginSourceRun(source, startedAt, replay ? {triggerKind:"publisher_replay",gapStatus:"bounded"} : options);
    if (!source.enabled) {
      const result = { source_id: sourceId, run_id: runId, status: "disabled", reason: source.disabledReason };
      if (!options.history && !replay) lastResults.set(sourceId, result);
      return result;
    }

    active.add(sourceId);
    const started = performance.now();
    let responded = false;
    let targetExecution = null;
    let targetRunsFinalized = false;
    try {
      const archive = store.externalRaw?.status();
      if (archive && !archive.available) throw new Error(archive.reason);
      if (typeof beforeCollect === "function") await beforeCollect({ source });
      // A pre-media 304 can never populate an item cover. Revalidate the feed
      // once at its scheduled poll, then resume normal conditional requests.
      let mediaRefresh=false;
      if (store.db && /^(?:reviewed-reader-feed|mit-rss-credit)-v/.test(source.mediaPolicy?.version)
          && !options.history && !replay) {
        const last=store.db.prepare(`SELECT CASE WHEN json_valid(payload_text)
          THEN json_extract(payload_text,'$.media_revision') END revision FROM raw_fetches
          WHERE id=(SELECT f.id FROM raw_fetch_records f JOIN source_runs r ON r.id=f.source_run_id
            WHERE f.source_id=? AND f.http_status=200 AND r.status IN ('success','partial')
            ORDER BY f.fetched_at DESC LIMIT 1)`).get(source.id);
        mediaRefresh=last?.revision!==source.mediaPolicy.version;
      }
      const sourceHttp = conditionalHttpForSource(store, http, source.id,
        () => { responded = true; }, options.catchup?.mode === "window" || options.retryPartial || mediaRefresh);
      const sourceContext = { source, http: sourceHttp, config, catchup: options.catchup || null, now: nowIso };
      const snapshot=sourceContext.catchup?.readerSnapshot;
      if (snapshot && source.readerSnapshot && options.schedulerOwner) {
        sourceContext.readerPayload=store.db.prepare(`SELECT payload_text FROM raw_fetches
          WHERE source_id=? AND source_run_id=? AND content_hash=? AND http_status=200 AND payload_truncated=0`)
          .get(source.id,snapshot.run,snapshot.digest)?.payload_text;
      }
      // The seven-day Developer feed validator predates snapshot ingestion.
      // Refresh it once, without deleting any validators or old receipts.
      if (source.id === "nvidia-developer" && store.db) {
        sourceContext.refreshSnapshot = !store.db.prepare(`SELECT 1 FROM documents
          WHERE source_id=? AND json_extract(raw_metadata_json,'$.publisher_snapshot')=1 LIMIT 1`).get(source.id);
      }
      if (source.id === "yahoo-tw-international" && store.db) {
        // Persist only allowlisted links and times, never the XML or teaser.
        // Revisit them even if the next RSS page has already rolled over.
        const prior = store.db.prepare(`SELECT id,payload_text FROM raw_fetches WHERE id=(
          SELECT f.id FROM raw_fetch_records f JOIN source_runs r ON r.id=f.source_run_id
          WHERE f.source_id=? AND f.http_status=200 AND r.status IN ('success','partial')
          ORDER BY f.fetched_at DESC LIMIT 1)`).get(source.id);
        if (prior?.payload_text) {
          const metadata = JSON.parse(prior.payload_text);
          if (metadata.representation === "publisher_feed_metadata" && Array.isArray(metadata.unresolved))
            sourceContext.pendingVideos = metadata.unresolved.map(row => ({...row,originalRawId:prior.id}));
        }
      }
      if (source.id === "bea-gdp-release" && store.db) {
        sourceContext.missingGdpReleases = store.db.prepare(`SELECT id,reference_period,release_stage,scheduled_at
          FROM macro_releases WHERE release_group='gdp' AND scheduled_at<=?
          AND source_published_at IS NULL ORDER BY scheduled_at`).all(startedAt);
      }
      if (source.matchPublisherTitle && !replay) sourceContext.matchTitle = buildPublisherMatcher(store, source.id);
      if (source.issuerListing) {
        const { exchange, symbol, companyId } = source.issuerListing;
        if (store.resolveStockNewsIdentity(exchange, symbol).stock?.company_id !== companyId) {
          throw new Error("Issuer feed requires an exact exchange master match");
        }
      }
      if (source.watchListedPeriods) {
        sourceContext.watchReleases = pendingWatchReleases(store, source.macroGroup, startedAt);
      }
      targetExecution = typeof source.runTarget === "function"
        ? await runTargetedSource({ store, runId, source, context: sourceContext, now: nowIso })
        : null;
      const sourceResult = options.history ? await issuerHistory(sourceContext,options.history,store.db)
        : replay || targetExecution?.result || await source.run(sourceContext);
      if (sourceResult.source_id !== source.id) {
        throw new Error(`Source result mismatch: expected ${source.id}, got ${sourceResult.source_id}`);
      }
      // A later live poll may already have corrected a headline. The
      // frozen receipt may fill holes, never replace a newer observation.
      if (snapshot && sourceResult.window_page?.offline) {
        const seen=store.db.prepare("SELECT fetched_at FROM documents WHERE id=?");
        const count=sourceResult.documents.length;
        sourceResult.documents=sourceResult.documents.filter(d=>!(seen.get(d.id)?.fetched_at>=d.fetched_at));
        const skipped=count-sourceResult.documents.length;
        sourceResult.counts.intentionally_skipped_count+=skipped;
        sourceResult.counts.processed_item_count-=skipped;
        sourceResult.counts.document_count-=skipped;
        if (skipped) sourceResult.warnings.push("publisher_snapshot_present:"+skipped);
      }
      const persisted = await processSourceResultCooperatively(store, runId, sourceResult, nowIso());
      const derivedWarnings = [];
      if (sourceContext.matchTitle && reviewedPublishers.get(source.id) !== (sourceContext.matchTitle.revision ?? null)) {
        try {
          await refreshPublisherLinks(store, source.id, sourceContext.matchTitle, nowIso());
          reviewedPublishers.set(source.id, sourceContext.matchTitle.revision ?? null);
        } catch (error) {
          derivedWarnings.push("publisher_relink_failed:" + String(error.message).slice(0, 240));
        }
      }
      if (typeof afterPersist === "function") {
        try {
          const derived = afterPersist({ source, sourceResult, persisted });
          if (derived?.status === "deferred") derivedWarnings.push(`company_news_targets_deferred:${derived.missing_or_incomplete_markets.join(",")}`);
          if (derived?.warnings) derivedWarnings.push(...derived.warnings);
        } catch (error) {
          const reason = source.id === "bls-employment-release" ? "archived_employment_recovery_failed" : "derived_target_registry_failed";
          derivedWarnings.push(`${reason}:${String(error?.message || error).slice(0, 240)}`);
        }
      }
      const finishedAt = nowIso();
      if (targetExecution) {
        finalizeTargetRuns(store, targetExecution.outcomes, config.collector, finishedAt);
        targetRunsFinalized = true;
      }
      const result = {
        source_id: sourceId,
        run_id: runId,
        status: persisted.status === "partial" ? "partial" : "success",
        finished_at: finishedAt,
        duration_ms: Math.round(performance.now() - started),
        item_count: persisted.itemCount,
        inserted_count: persisted.insertedCount,
        updated_count: persisted.updatedCount,
        event_count: persisted.eventCount,
        upstream_item_count: sourceResult.counts?.upstream_item_count ?? null,
        processed_item_count: persisted.processedItemCount,
        document_count: sourceResult.counts?.document_count ?? sourceResult.documents?.length ?? 0,
        entity_count: Array.isArray(sourceResult.master_items) ? persisted.entityCount : sourceResult.counts?.entity_count ?? sourceResult.entities?.length ?? 0,
        relation_count: Array.isArray(sourceResult.master_items) ? persisted.relationCount : sourceResult.counts?.relation_count ?? sourceResult.relations?.length ?? 0,
        intentionally_skipped_count: sourceResult.counts?.intentionally_skipped_count ?? 0,
        failed_count: persisted.failedItemCount,
        truncated: Boolean(persisted.completeness?.truncated),
        warnings: [...persisted.warnings, ...derivedWarnings],
        http_status: persisted.httpStatus,
        retry_after_at: sourceResult.retry_after_at || targetExecution?.outcomes?.map(o=>o.retryAfterAt).filter(Boolean).sort().at(-1) || null,
        target_rate_limited: Boolean(targetExecution?.outcomes?.length && (source.drainDueTargets
          ? targetExecution.outcomes.some(o => o.httpStatus === 429)
          : targetExecution.outcomes.every(o => o.httpStatus === 429))),
        not_modified:
          sourceResult.fetches.length > 0 && sourceResult.fetches.every((fetch) => Number(fetch.http_status) === 304)
      };
      if (options.schedulerOwner) result[recoveryEvidence] = {
        responded, completeness_status: persisted.completeness?.status, window_page: sourceResult.window_page,
        anchor_keys: (sourceResult.documents || []).map(doc => doc.external_id || doc.id).filter(Boolean)
      };
      store.finishSourceRun(runId, {
        finishedAt,
        status: result.status,
        httpStatus: result.http_status,
        itemCount: result.item_count,
        insertedCount: result.inserted_count,
        updatedCount: result.updated_count,
        durationMs: result.duration_ms,
        notModified: result.not_modified,
        upstreamItemCount: result.upstream_item_count,
        processedItemCount: result.processed_item_count,
        documentCount: result.document_count,
        entityCount: result.entity_count,
        relationCount: result.relation_count,
        intentionallySkippedCount: result.intentionally_skipped_count,
        failedCount: result.failed_count,
        truncated: result.truncated,
        warnings: result.warnings
      });
      if (!options.history && !replay) lastResults.set(sourceId, result);
      return result;
    } catch (error) {
      const finishedAt = nowIso();
      if (targetExecution && !targetRunsFinalized) {
        finalizeTargetRuns(store, targetExecution.outcomes, config.collector, finishedAt, error);
        targetRunsFinalized = true;
      }
      // A fully rejected publisher feed is still a failed poll. Archive its
      // validation receipt without promoting a partial success or a validator.
      const rejected = error?.rejectedFeed;
      const evidence = rejected?.source_id === sourceId && rejected.counts?.failed_count > 0 &&
        rejected.counts.failed_count === rejected.counts.upstream_item_count ? rejected : null;
      if (evidence) {
        try {
          store.saveRawFetches(runId,sourceId,evidence.fetches,evidence.finished_at);
        } catch {
          evidence.warnings.push("rejected_feed_archive_failed");
        }
      }
      const status = error?.status === 429 || (sourceId === "gdelt-doc" && error?.providerReason === "gdelt_rate_limit")
        ? "rate_limited" : "failed";
      const result = {
        source_id: sourceId,
        run_id: runId,
        status,
        finished_at: finishedAt,
        duration_ms: Math.round(performance.now() - started),
        error_type: error?.name || "Error",
        error_message: String(error?.message || error).slice(0, 2000),
        retry_after_at: error?.retryAfterAt || null,
        http_status: evidence?.fetches[0]?.http_status ?? error?.status ?? null,
        ...(evidence && { ...evidence.counts, warnings:evidence.warnings })
      };
      if (options.schedulerOwner) result[recoveryEvidence] = { responded };
      store.finishSourceRun(runId, {
        finishedAt,
        status,
        httpStatus: result.http_status,
        errorType: result.error_type,
        errorMessage: result.error_message,
        upstreamItemCount: result.upstream_item_count,
        processedItemCount: result.processed_item_count,
        failedCount: result.failed_count,
        warnings: result.warnings ?? (error?.retryAfterAt ? ["provider_retry_at:" + error.retryAfterAt] : []),
        durationMs: result.duration_ms
      });
      if (!options.history && !replay) lastResults.set(sourceId, result);
      logger.warn?.(`[atlas] source ${sourceId} ${status}: ${result.error_message}`);
      return result;
    } finally {
      active.delete(sourceId);
    }
  }

  async function runCycle(sourceIds = registry.enabled.map((source) => source.id)) {
    const ids = [...new Set(sourceIds)].filter(Boolean);
    const results = [];
    let cursor = 0;
    const workerCount = Math.min(config.collector.concurrency, ids.length);

    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (cursor < ids.length) {
          const index = cursor;
          cursor += 1;
          results[index] = await runSource(ids[index]);
        }
      })
    );

    return {
      started_sources: ids.length,
      success: results.filter((result) => result?.status === "success").length,
      partial: results.filter((result) => result?.status === "partial").length,
      failed: results.filter((result) => ["failed", "rate_limited"].includes(result?.status)).length,
      results
    };
  }

  return {
    mediaRecovery: () => createMediaRecovery(store,registry,http,config.collector),
    runSource,
    runCycle,
    status() {
      return {
        active_sources: [...active],
        last_results: Object.fromEntries(lastResults)
      };
    }
  };
}

async function runTargetedSource({ store, runId, source, context, now }) {
  const targets = store.listDueSourceTargets(source.id, now(), source.targetBatchSize || 10);
  if (targets.length === 0) {
    return {
      result: createSourceResult({
        source,
        startedAt: now(),
        finishedAt: now(),
        counts: { upstream_item_count: 0, processed_item_count: 0 },
        completeness: { status: "complete" },
        warnings: ["no_targets_due"]
      }),
      outcomes: []
    };
  }

  const results = [];
  const outcomes = [];
  for (const target of targets) {
    const targetStartedAt = now();
    const targetRunId = store.beginSourceTargetRun(runId, target, targetStartedAt);
    const started = performance.now();
    let requestCount = 0;
    const targetHttp = { ...context.http };
    for (const method of ["getText", "getJson"]) {
      if (typeof context.http[method] === "function") targetHttp[method] = (...args) => {
        requestCount += 1;
        return context.http[method](...args);
      };
    }
    try {
      if (["sec-issuer-submissions", "yahoo-us-stock-news"].includes(source.id)) {
        const { stock } = store.resolveStockNewsIdentity(target.identifier.authority, target.identifier.value);
        if (stock?.company_id !== target.entity_id || stock?.security_id !== target.security_id) {
          throw new Error("US stock target no longer resolves to its registered issuer");
        }
      }
      const identityContext = source.id === NEWS_SOURCE ? buildTargetIdentityContext(store, target) : undefined;
      const result = await source.runTarget({ ...context, http: targetHttp, target, identityContext });
      if (result.source_id !== source.id) throw new Error(`Source target result mismatch: expected ${source.id}, got ${result.source_id}`);
      results.push({ target, result });
      const matchedCount = (result.documents || []).filter(document => source.id !== NEWS_SOURCE ||
        document.raw_metadata?.target_relevance?.[`${target.identifier.authority}:${target.identifier.value}`]?.status === "matched");
      const hasMatch = matchedCount.length > 0;
      const matchWarnings = source.id === NEWS_SOURCE && result.documents?.length && !hasMatch
        ? [identityContext ? "NO_ENTITY_MATCH" : "IDENTITY_UNAVAILABLE"] : [];
      outcomes.push({
        runId: targetRunId,
        target,
        startedAt: targetStartedAt,
        status: result.status,
        finishedAt: result.finished_at || now(),
        durationMs: Math.round(performance.now() - started),
        httpStatus: result.fetches?.find((fetch) => fetch.http_status)?.http_status ?? null,
        itemCount: result.counts?.processed_item_count ?? result.documents?.length ?? 0,
        matchAt: hasMatch ? result.finished_at || now() : null,
        warnings: [...(result.warnings || []), ...matchWarnings, `request_count:${requestCount}`, `matched_item_count:${matchedCount.length}`]
      });
    } catch (error) {
      outcomes.push({
        runId: targetRunId,
        target,
        startedAt: targetStartedAt,
        status: error?.status === 429 ? "rate_limited" : "failed",
        finishedAt: now(),
        durationMs: Math.round(performance.now() - started),
        httpStatus: error?.status ?? null,
        itemCount: 0,
        retryAfterAt: error?.retryAfterAt || null,
        errorType: error?.name || "Error",
        errorMessage: String(error?.message || error),
        warnings: [`request_count:${requestCount}`, "matched_item_count:0"]
      });
    }
    if (outcomes.at(-1)?.retryAfterAt || (source.drainDueTargets && outcomes.at(-1)?.status === "rate_limited")) break;
  }
  return { result: combineTargetResults(source, results, outcomes, now()), outcomes };
}

function combineTargetResults(source, results, outcomes, finishedAt) {
  const documents = [];
  const fetches = [];
  const warnings = [];
  let upstreamItemCount = 0;
  let upstreamUnknown = false;
  let processedItemCount = 0;
  let intentionallySkippedCount = 0;
  let failedItemCount = 0;

  for (const { target, result } of results) {
    const fetchOffset = fetches.length;
    fetches.push(...result.fetches.map((fetch) => ({
      url: fetch.request_url,
      status: fetch.http_status,
      contentType: fetch.content_type,
      etag: fetch.etag,
      lastModified: fetch.last_modified,
      rawPayload: fetch.payload_text || "",
      payloadTruncated: Boolean(fetch.payload_truncated)
    })));
    for (const document of result.documents) {
      const metadata = {
        ...(document.raw_metadata || {}),
        source_target_id: target.id,
        raw_fetch_index: fetchOffset + Math.max(0, Number(document.raw_metadata?.raw_fetch_index || 0))
      };
      documents.push({ ...document, raw_metadata: metadata, raw_metadata_json: boundedJson(metadata, 32_000) });
    }
    if (result.counts.upstream_item_count === null) upstreamUnknown = true;
    else upstreamItemCount += result.counts.upstream_item_count;
    processedItemCount += result.counts.processed_item_count;
    intentionallySkippedCount += result.counts.intentionally_skipped_count;
    failedItemCount += result.counts.failed_count;
    warnings.push(...result.warnings.map((warning) => `${target.id}:${warning}`));
  }
  const targetFailures = outcomes.filter((outcome) => !["success", "partial"].includes(outcome.status));
  warnings.push(...targetFailures.map((outcome) => `${outcome.target.id}:target_${outcome.status}`));
  const partial = targetFailures.length > 0 || results.some(({ result }) => result.status === "partial");
  return createSourceResult({
    source,
    fetches,
    documents,
    startedAt: outcomes[0]?.startedAt || results[0]?.result.started_at || finishedAt,
    finishedAt,
    status: partial ? "partial" : "success",
    counts: {
      upstream_item_count: upstreamUnknown ? null : upstreamItemCount,
      processed_item_count: processedItemCount,
      intentionally_skipped_count: intentionallySkippedCount,
      failed_count: failedItemCount
    },
    completeness: { status: partial ? "partial" : upstreamUnknown ? "unknown" : "complete" },
    warnings
  });
}

function finalizeTargetRuns(store, outcomes, config, finishedAt, persistenceError = null) {
  for (const outcome of outcomes) {
    const failedByPersistence = Boolean(persistenceError) && ["success", "partial"].includes(outcome.status);
    const status = failedByPersistence ? "failed" : outcome.status;
    const success = ["success", "partial"].includes(status);
    const failures = success ? 0 : Number(outcome.target.consecutive_failures || 0) + 1;
    const retryTimeout = !success && ["sec-issuer-submissions","yahoo-us-stock-news"].includes(outcome.target.source_id)
      && outcome.errorMessage?.startsWith("Request timed out:") && !outcome.retryAfterAt;
    const base = retryTimeout ? 300000 : Math.max(60_000, Number(outcome.target.cadence_ms || 0));
    const delayMs = success ? base : Math.min(config.maxBackoffMs, base * 2 ** Math.min(10, Math.max(0, failures - 1)));
    const completedAt = outcome.finishedAt || finishedAt;
    const nextDueAt = new Date(Math.max(Date.parse(completedAt)+delayMs,Date.parse(outcome.retryAfterAt) || 0)).toISOString();
    store.finishSourceTargetRun(outcome.runId, {
      ...outcome,
      status,
      finishedAt: completedAt,
      nextDueAt,
      consecutiveFailures: failures,
      backoffUntil: success ? null : nextDueAt,
      successAt: success ? completedAt : null,
      matchAt: success ? outcome.matchAt : null,
      errorType: failedByPersistence ? persistenceError?.name || "PersistenceError" : outcome.errorType,
      errorMessage: failedByPersistence ? String(persistenceError?.message || persistenceError) : outcome.errorMessage
    });
  }
}

function conditionalHttpForSource(store, http, sourceId, onResponse, requireBody) {
  async function request(method, url, options) {
    const requestOptions = requireBody ? options : withConditionalHeaders(url, options);
    const fetch = await http[method](url, requestOptions);
    if (options?.requireValidator && fetch.status === 304 &&
        !requestOptions.headers?.["If-None-Match"] && !requestOptions.headers?.["If-Modified-Since"])
      throw new Error("Unsolicited feed 304");
    if ((fetch.status >= 200 && fetch.status < 300) || fetch.status === 304) onResponse();
    return fetch;
  }
  const withConditionalHeaders = (url, options = {}) => {
    if (options.conditional === false) return options;
    const validator = store.getHttpValidator(sourceId, url, options.conditional === "successful_only");
    if (!validator) return options;
    return {
      ...options,
      headers: {
        ...(validator.etag ? { "If-None-Match": validator.etag } : {}),
        ...(validator.lastModified ? { "If-Modified-Since": validator.lastModified } : {}),
        ...(options.headers || {})
      }
    };
  };
  return {
    getBytes(url, options = {}) {
      return request("getBytes",url,options);
    },
    getJson(url, options = {}) {
      return request("getJson",url,options);
    },
    getText(url, options = {}) {
      return request("getText",url,options);
    }
  };
}

export function startCollectorScheduler({
  collector,
  registry,
  store,
  config,
  logger = console,
  clock = () => new Date(),
  random = Math.random
}) {
  const owner = `scheduler:${randomUUID()}`;
  let timer = null;
  let stopped = false;
  const activeRuns = new Map();
  const requested = new Set();
  let lastTickAt = null;
  let lastDueTickAt = null;
  let archiveWait = null;
  let lastTickResults = [];
  const nowIso = () => clock().toISOString();

  store.initializeScheduleState(registry.all, {
    now: nowIso(),
    collectOnStart: config.collector.schedulerEnabled && config.collector.collectOnStart
  });
  store.recoverExpiredSchedules(nowIso());

  if (!config.collector.schedulerEnabled) {
    return {
      enabled: false,
      owner: null,
      status: () => ({ enabled: false, schedules: store.listScheduleStates() }),
      requestRun: () => ({ queued_sources: 0, reason: "scheduler_disabled" }),
      async stop() {}
    };
  }

  function arm(delayMs) {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      try {
        tick();
      } catch (error) {
        logger.error?.("[atlas] scheduler tick failed", error);
      } finally {
        if (!timer) {
          let delay=config.collector.pollMs;
          if(store.db && !researchTimer) {
            const next=store.db.prepare(`SELECT min(next_at) at FROM ct_due
              WHERE owner IS NULL AND (SELECT enabled FROM ct_control)=1`).get()?.at;
            if(next) delay=Math.min(delay,Math.max(5,Date.parse(next)-clock().getTime()));
          }
          arm(delay);
        }
      }
    }, Math.max(0, delayMs));
    timer.unref();
  }

  // Same owner and shutdown fence as source scheduling. Archive slices are
  // synchronous and bounded. At most one independent metadata request runs.
  let media, mediaTimer, inFlight;
  function mediaStep() {
    mediaTimer=null;
    if (stopped || !store.db || !collector.mediaRecovery || archiveWait) return;
    try {
      media ||= collector.mediaRecovery();
      const now=nowIso();
      if (media.scan(now)) {
        mediaTimer=setTimeout(mediaStep,activeRuns.size ? 120 : 35);
        mediaTimer.unref();
      }
      if (!inFlight && activeRuns.size<config.collector.concurrency) {
        inFlight=media.refresh(now).then(worked=>{
          if (worked && !stopped && !mediaTimer) arm(0);
        }).catch(()=>logger.warn?.("[atlas] article metadata deferred"))
          .finally(()=>{inFlight=null;});
      }
    } catch {
      logger.warn?.("[atlas] media recovery deferred");
    }
  }

  let researchTimer;
  function researchStep() {
    researchTimer = null;
    if (stopped || !store.db) return;
    try {
      if (trackingSlice(store,owner,nowIso())) {
        researchTimer=setTimeout(researchStep,5);
        researchTimer.unref();
      }
    } catch (error) { logger.error?.("[atlas] tracking slice interrupted",error); }
  }
  function tick() {
    if (stopped) return;
    const tickAt = nowIso();
    lastTickAt = tickAt;
    // Do not claim leases or synthesize failures while the archive is
    // recovering its WAL. Keep the original due windows until it is ready.
    const archive = store.externalRaw?.status();
    if (archive && !archive.available) {
      archiveWait = { since: archiveWait?.since ?? tickAt, reason: archive.reason };
      return;
    }
    archiveWait = null;
    store.recoverExpiredSchedules(tickAt, owner, [...activeRuns.keys()]);
    wakeMacroSchedules(store, registry, tickAt);
    if (!researchTimer) researchStep();
    if (!mediaTimer && collector.mediaRecovery) { mediaTimer=setTimeout(mediaStep,100); mediaTimer.unref(); }
    const due = store.listDueSchedules(tickAt, registry.enabled.length)
      .filter(schedule => !activeRuns.has(schedule.source_id));
    // Honor explicit single-source requests within each class. Automatic
    // recovery remains ordered by the oldest due time. Reconsider the whole due set
    // when any slot becomes free, including while other fetches are waiting.
    due.sort((a, b) => Number(Boolean(registry.get(b.source_id)?.macroGroup))
      - Number(Boolean(registry.get(a.source_id)?.macroGroup))
      || Number(requested.has(b.source_id))-Number(requested.has(a.source_id)));
    if (due.length > 0) lastDueTickAt = tickAt;
    for (const schedule of due) {
      if (activeRuns.size + Number(!!inFlight) >= config.collector.concurrency) break;
      const id = schedule.source_id;
      requested.delete(id);
      const run = runScheduledSource(schedule, nowIso()).then(result => {
        lastTickResults = [...lastTickResults.filter(item => item.source_id !== id), result];
        arm(0);
      }).catch(error => logger.error?.(`[atlas] scheduler source ${id} failed`, error))
        .finally(() => activeRuns.delete(id));
      activeRuns.set(id, run);
    }
    if(store.db && activeRuns.size + Number(!!inFlight) < config.collector.concurrency &&
        ![...activeRuns.keys()].some(id=>id.endsWith("-material-info"))) {
      const job=claimIssuerHistory(store,tickAt,activeRuns);
      if(job) {
        const id=job.source_id;
        const task=collector.runSource(id,{triggerKind:"issuer_history",history:job,
          catchupFrom:job.start_at,catchupTo:job.end_at,catchupMode:"window"})
          .then(result=>finishIssuerHistory(store,job,result,nowIso()))
          .catch(error=>logger.warn?.("[atlas] issuer window pending: "+error.message))
          .finally(()=>{activeRuns.delete(id);arm(0);});
        activeRuns.set(id,task);
      }
    }
  }

  async function runScheduledSource(schedule, tickAt) {
    const source = registry.get(schedule.source_id);
    if (!source?.enabled) return { source_id: schedule.source_id, status: "disabled" };
    const leaseMs = Math.max(config.collector.leaseMs, Number(source.timeoutMs || 0) * 4);
    const leaseExpiresAt = new Date(Date.parse(tickAt) + leaseMs).toISOString();
    const claimed = store.claimSchedule(source.id, owner, tickAt, leaseExpiresAt);
    if (!claimed) return { source_id: source.id, status: "not_claimed" };

    const previous = store.db?.prepare("SELECT * FROM source_recovery WHERE source_id=?").get(source.id);
    const catchup = buildCatchupWindow(source, claimed, tickAt, config.collector.maxCatchupMs, previous);
    // A crash can leave the first durable receipt without a committed
    // scheduler cursor. Reuse only this source's interrupted lease receipt.
    if (source.readerSnapshot && catchup.readerBootstrap && claimed.last_outcome==="interrupted") {
      const raw=store.db.prepare(`SELECT source_run_id run,content_hash digest,payload_text FROM raw_fetches
        WHERE source_run_id=(SELECT id FROM source_runs WHERE source_id=? AND scheduler_owner IS NOT NULL
          ORDER BY started_at DESC LIMIT 1) AND source_id=? AND http_status=200 AND payload_truncated=0`).get(source.id,source.id);
      if (raw) {
        const total=JSON.parse(raw.payload_text)?.snapshot_items?.length;
        if (total) catchup.readerSnapshot={run:raw.run,digest:raw.digest,total};
      }
    }
    let result;
    try {
      result = await collector.runSource(source.id, {
        triggerKind: catchup.gapStatus === "none" ? "scheduler" : "catchup",
        schedulerOwner: owner,
        retryPartial: claimed.last_outcome === "partial",
        scheduledForAt: claimed.next_due_at,
        catchupMode: source.catchupMode,
        catchupFrom: catchup.from,
        catchupTo: catchup.to,
        gapStatus: catchup.gapStatus,
        catchup
      });
    } catch (error) {
      result = { source_id: source.id, status: "failed", error_message: String(error?.message || error) };
    }

    const finishedAt = result.finished_at || nowIso();
    const outcome = computeScheduleOutcome({
      result,
      schedule: claimed,
      source,
      catchup,
      finishedAt,
      config: config.collector,
      random
    });
    if (source.macroGroup && ["success", "partial"].includes(result.status)) {
      outcome.nextDueAt = macroNextDue(store, source.macroGroup, finishedAt, outcome.nextDueAt);
    }
    const drainTargets = source.drainDueTargets || (source.id === NEWS_SOURCE && config.companyNewsTargets?.mode === "master_all");
    if (drainTargets && ["success","partial"].includes(result.status) && !result.target_rate_limited && !result.retry_after_at) {
      const next = store.db.prepare(`SELECT MIN(MAX(next_due_at,COALESCE(backoff_until,next_due_at))) at
        FROM source_targets WHERE source_id=? AND enabled=1`).get(source.id).at;
      if (next && next < outcome.nextDueAt) outcome.nextDueAt = next;
    }
    if (["skipped","not_claimed"].includes(result.status)) {
      if (result.reason === "publisher_ttl") outcome.nextDueAt = result.retry_after_at;
      outcome.gapStatus = claimed.last_gap_status;
      outcome.catchupFrom = claimed.last_catchup_from;
      outcome.catchupTo = claimed.last_catchup_to;
      store.completeSchedule(source.id, owner, outcome);
      return { ...result, next_due_at: outcome.nextDueAt, gap_status: previous?.gap_status || outcome.gapStatus };
    }
    const state = completionState(previous, catchup, { ...result, local_retry_at: outcome.backoffUntil, ...result[recoveryEvidence] }, finishedAt);
    // One normal lease per slice, never an unbounded loop. Local reads
    // give way to other due sources. Linked requests wait at least one
    // poll and the observed cost of the preceding page, capped by live
    // refresh. Neither mode can bypass scheduler/provider backoff.
    const disposed=result.status==="partial" && result[recoveryEvidence]?.window_page?.rejected>0 &&
      result.failed_count===result[recoveryEvidence].window_page.rejected && !result.truncated;
    if (source.readerHistory && (result.status==="success" || disposed) && !result.retry_after_at && !outcome.backoffUntil) {
      if (catchup.readerSnapshot) outcome.successAt=null;
      const refresh=Date.parse(state.last_refresh_at);
      const live=Number.isFinite(refresh) ? refresh+source.cadenceMs : Date.parse(finishedAt);
      if (state.next_page) {
        const delay=source.readerSnapshot ? 0 : Math.max(config.collector.pollMs,result.duration_ms || 0);
        outcome.nextDueAt=new Date(Math.min(live,Date.parse(finishedAt)+delay)).toISOString();
      } else if (catchup.readerPage) outcome.nextDueAt=new Date(live).toISOString();
    }
    delete result[recoveryEvidence];
    // Legacy CHECK supports bounded and recoverable_partial, not unknown.
    outcome.gapStatus = state.gap_status === "unknown" ? "bounded" :
      state.gap_status === "recovering" ? "recoverable_partial" : "none";
    if (state.gap_status === "recovering" && !outcome.backoffUntil &&
        !state.refresh_due && (!catchup.refresh || source.id === "gdelt-doc") && ["partial","success"].includes(result.status)) {
      const delay = Math.max(15000,config.collector.pollMs);
      outcome.nextDueAt = new Date(Math.min(Date.parse(outcome.nextDueAt), Date.parse(finishedAt)+delay)).toISOString();
    }
    if (result.retry_after_at && result.retry_after_at > outcome.nextDueAt) {
      outcome.nextDueAt = outcome.backoffUntil = result.retry_after_at;
    }
    if (store.db) {
      store.transaction(() => {
        if (store.completeSchedule(source.id, owner, outcome)) saveRecovery(store.db, source.id, state);
      });
    } else store.completeSchedule(source.id, owner, outcome);
    return { ...result, next_due_at: outcome.nextDueAt, gap_status: state.gap_status };
  }

  arm(config.collector.collectOnStart ? 250 : config.collector.pollMs);

  return {
    enabled: true,
    owner,
    status() {
      return {
        enabled: true,
        owner,
        last_tick_at: lastTickAt,
        archive_wait: archiveWait,
        last_due_tick_at: lastDueTickAt,
        last_tick_results: lastTickResults,
        schedules: store.listScheduleStates()
      };
    },
    requestRun(sourceIds = registry.enabled.map((source) => source.id)) {
      const ids = [...new Set(sourceIds)].filter((sourceId) => registry.get(sourceId)?.enabled);
      const queued = store.markSchedulesDue(ids, nowIso());
      if (queued > 0 && ids.length===1 && !activeRuns.has(ids[0])) requested.add(ids[0]);
      if (queued > 0) arm(0);
      return { queued_sources: queued, source_ids: ids };
    },
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      clearTimeout(researchTimer);
      clearTimeout(mediaTimer);
      if (inFlight) await inFlight;
      await Promise.allSettled(activeRuns.values());
      store.releaseScheduleLeases(owner, nowIso());
    }
  };
}

export function computeScheduleOutcome({ result, schedule, source, catchup, finishedAt, config, random = Math.random }) {
  const success = ["success", "partial"].includes(result.status);
  const skipped = ["skipped", "not_claimed"].includes(result.status);
  const previousFailures = Number(schedule.consecutive_failures || 0);
  let failures = success ? 0 : skipped ? previousFailures : previousFailures + 1;
  let delayMs;
  let backoffUntil = null;

  if (success) {
    delayMs = withPositiveJitter(Math.max(60_000, Number(source.cadenceMs || schedule.cadence_ms)), config.jitterRatio, random);
  } else if (skipped) {
    delayMs = Math.max(1000, Number(config.pollMs || 5000));
  } else {
    const base = source.readerHistory && catchup?.readerPage
      ? Math.max(60_000,config.pollMs || 0,result.duration_ms || 0)
      : Math.max(60_000, Number(source.cadenceMs || schedule.cadence_ms));
    // A day-long local delay starves DOC's half-hour traversal. Provider
    // Retry-After is separately recorded and is always a lower bound.
    const cap = source.id === "gdelt-doc" ? (result.status === "rate_limited" ? 3600000 : 1800000) : Infinity;
    const exponential = Math.min(config.maxBackoffMs, cap, base * 2 ** Math.min(10, Math.max(0, failures - 1)));
    delayMs = withPositiveJitter(exponential, config.jitterRatio, random);
    backoffUntil = new Date(Date.parse(finishedAt) + delayMs).toISOString();
  }

  return {
    nextDueAt: new Date(Date.parse(finishedAt) + delayMs).toISOString(),
    consecutiveFailures: failures,
    backoffUntil,
    attemptedAt: finishedAt,
    successAt: success ? finishedAt : null,
    status: result.status,
    gapStatus: catchup.gapStatus,
    catchupFrom: catchup.from,
    catchupTo: catchup.to
  };
}

function withPositiveJitter(milliseconds, ratio, random) {
  const boundedRatio = Math.max(0, Math.min(0.25, Number(ratio || 0)));
  return Math.round(milliseconds * (1 + random() * boundedRatio));
}
