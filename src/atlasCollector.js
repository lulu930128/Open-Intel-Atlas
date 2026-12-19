import { performance } from "node:perf_hooks";
import { macroNextDue, pendingWatchReleases, wakeMacroSchedules } from "./macro/scheduler.js";
import { randomUUID } from "node:crypto";
import { createSourceResult } from "./atlasContracts.js";
import { boundedJson } from "./core/utils.js";
import { processSourceResultCooperatively } from "./atlasPipeline.js";
import { buildPublisherMatcher, buildTargetIdentityContext, NEWS_SOURCE } from "./entities/companyNewsRelevance.js";

export function createCollector({ store, registry, http, config, logger = console, clock = () => new Date(), beforeCollect, afterPersist }) {
  const active = new Set();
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

    const startedAt = nowIso();
    const runId = store.beginSourceRun(source, startedAt, options);
    if (!source.enabled) {
      const result = { source_id: sourceId, run_id: runId, status: "disabled", reason: source.disabledReason };
      lastResults.set(sourceId, result);
      return result;
    }

    active.add(sourceId);
    const started = performance.now();
    let targetExecution = null;
    let targetRunsFinalized = false;
    try {
      const archive = store.externalRaw?.status();
      if (archive && !archive.available) throw new Error(archive.reason);
      if (typeof beforeCollect === "function") await beforeCollect({ source });
      const sourceHttp = conditionalHttpForSource(store, http, source.id);
      const sourceContext = { source, http: sourceHttp, config, catchup: options.catchup || null, now: nowIso };
      if (source.id === "cna-finance") sourceContext.matchTitle = buildPublisherMatcher(store);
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
      const sourceResult = targetExecution?.result || await source.run(sourceContext);
      if (sourceResult.source_id !== source.id) {
        throw new Error(`Source result mismatch: expected ${source.id}, got ${sourceResult.source_id}`);
      }
      const persisted = await processSourceResultCooperatively(store, runId, sourceResult, nowIso());
      const derivedWarnings = [];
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
        retry_after_at: targetExecution?.outcomes?.map(o=>o.retryAfterAt).filter(Boolean).sort().at(-1) || null,
        target_rate_limited: Boolean(targetExecution?.outcomes?.length && (source.drainDueTargets
          ? targetExecution.outcomes.some(o => o.httpStatus === 429)
          : targetExecution.outcomes.every(o => o.httpStatus === 429))),
        not_modified:
          sourceResult.fetches.length > 0 && sourceResult.fetches.every((fetch) => Number(fetch.http_status) === 304)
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
      lastResults.set(sourceId, result);
      return result;
    } catch (error) {
      const finishedAt = nowIso();
      if (targetExecution && !targetRunsFinalized) {
        finalizeTargetRuns(store, targetExecution.outcomes, config.collector, finishedAt, error);
        targetRunsFinalized = true;
      }
      const status = error?.status === 429 ? "rate_limited" : "failed";
      const result = {
        source_id: sourceId,
        run_id: runId,
        status,
        finished_at: finishedAt,
        duration_ms: Math.round(performance.now() - started),
        error_type: error?.name || "Error",
        error_message: String(error?.message || error).slice(0, 2000),
        retry_after_at: error?.retryAfterAt || null,
        http_status: error?.status ?? null
      };
      store.finishSourceRun(runId, {
        finishedAt,
        status,
        httpStatus: result.http_status,
        errorType: result.error_type,
        errorMessage: result.error_message,
        durationMs: result.duration_ms
      });
      lastResults.set(sourceId, result);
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

function conditionalHttpForSource(store, http, sourceId) {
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
      return http.getBytes(url, withConditionalHeaders(url, options));
    },
    getJson(url, options = {}) {
      return http.getJson(url, withConditionalHeaders(url, options));
    },
    getText(url, options = {}) {
      return http.getText(url, withConditionalHeaders(url, options));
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
  let lastTickAt = null;
  let lastDueTickAt = null;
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
        if (!timer) arm(config.collector.pollMs);
      }
    }, Math.max(0, delayMs));
    timer.unref();
  }

  function tick() {
    if (stopped) return;
    const tickAt = nowIso();
    lastTickAt = tickAt;
    store.recoverExpiredSchedules(tickAt, owner, [...activeRuns.keys()]);
    wakeMacroSchedules(store, registry, tickAt);
    const due = store.listDueSchedules(tickAt, registry.enabled.length)
      .filter(schedule => !activeRuns.has(schedule.source_id));
    // Retain next_due_at order within each class. Reconsider the whole due set
    // when any slot becomes free, including while other fetches are waiting.
    due.sort((a, b) => Number(Boolean(registry.get(b.source_id)?.macroGroup))
      - Number(Boolean(registry.get(a.source_id)?.macroGroup)));
    if (due.length > 0) lastDueTickAt = tickAt;
    for (const schedule of due) {
      if (activeRuns.size >= config.collector.concurrency) break;
      const id = schedule.source_id;
      const run = runScheduledSource(schedule, nowIso()).then(result => {
        lastTickResults = [...lastTickResults.filter(item => item.source_id !== id), result];
        arm(0);
      }).catch(error => logger.error?.(`[atlas] scheduler source ${id} failed`, error))
        .finally(() => activeRuns.delete(id));
      activeRuns.set(id, run);
    }
  }

  async function runScheduledSource(schedule, tickAt) {
    const source = registry.get(schedule.source_id);
    if (!source?.enabled) return { source_id: schedule.source_id, status: "disabled" };
    const leaseMs = Math.max(config.collector.leaseMs, Number(source.timeoutMs || 0) * 4);
    const leaseExpiresAt = new Date(Date.parse(tickAt) + leaseMs).toISOString();
    const claimed = store.claimSchedule(source.id, owner, tickAt, leaseExpiresAt);
    if (!claimed) return { source_id: source.id, status: "not_claimed" };

    const catchup = buildCatchupWindow(source, claimed, tickAt, config.collector.maxCatchupMs);
    let result;
    try {
      result = await collector.runSource(source.id, {
        triggerKind: catchup.gapStatus === "none" ? "scheduler" : "catchup",
        schedulerOwner: owner,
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
    if (result.retry_after_at && result.retry_after_at > outcome.nextDueAt) {
      outcome.nextDueAt = outcome.backoffUntil = result.retry_after_at;
    }
    store.completeSchedule(source.id, owner, outcome);
    return { ...result, next_due_at: outcome.nextDueAt, gap_status: catchup.gapStatus };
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
        last_due_tick_at: lastDueTickAt,
        last_tick_results: lastTickResults,
        schedules: store.listScheduleStates()
      };
    },
    requestRun(sourceIds = registry.enabled.map((source) => source.id)) {
      const ids = [...new Set(sourceIds)].filter((sourceId) => registry.get(sourceId)?.enabled);
      const queued = store.markSchedulesDue(ids, nowIso());
      if (queued > 0) arm(0);
      return { queued_sources: queued, source_ids: ids };
    },
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      await Promise.allSettled(activeRuns.values());
      store.releaseScheduleLeases(owner, nowIso());
    }
  };
}

export function buildCatchupWindow(source, schedule, now, maxCatchupMs) {
  const nowMs = Date.parse(now);
  const lastSuccessMs = Date.parse(schedule.last_success_at || "");
  const cadenceMs = Math.max(60_000, Number(source.cadenceMs || schedule.cadence_ms || 0));
  const overdue = Number.isFinite(lastSuccessMs) && nowMs - lastSuccessMs > cadenceMs * 2;
  const lowerBoundMs = nowMs - maxCatchupMs;
  const mode = source.catchupMode || "latest_only";

  if (mode === "window") {
    const requestedFromMs = Number.isFinite(lastSuccessMs) ? lastSuccessMs : lowerBoundMs;
    const fromMs = Math.max(requestedFromMs, lowerBoundMs);
    return {
      mode,
      from: new Date(fromMs).toISOString(),
      to: now,
      gapStatus: requestedFromMs < lowerBoundMs ? "recoverable_partial" : overdue ? "bounded" : "none",
      missedIntervals: Number.isFinite(lastSuccessMs) ? Math.max(0, Math.floor((nowMs - lastSuccessMs) / cadenceMs) - 1) : 0
    };
  }

  const gapStatus = overdue ? (mode === "provider_history" ? "bounded" : "unrecoverable") : "none";
  return {
    mode,
    from: Number.isFinite(lastSuccessMs) && gapStatus !== "none" ? new Date(Math.max(lastSuccessMs, lowerBoundMs)).toISOString() : null,
    to: gapStatus !== "none" ? now : null,
    gapStatus,
    missedIntervals: Number.isFinite(lastSuccessMs) ? Math.max(0, Math.floor((nowMs - lastSuccessMs) / cadenceMs) - 1) : 0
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
    const base = Math.max(60_000, Number(source.cadenceMs || schedule.cadence_ms));
    const exponential = Math.min(config.maxBackoffMs, base * 2 ** Math.min(10, Math.max(0, failures - 1)));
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
