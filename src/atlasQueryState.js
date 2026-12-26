import { countriesForRegions } from "./atlasPromotion.js";
import { regionsForPresentation } from "./atlasBriefSelector.js";
import { DOMAIN_IDS } from "./atlasDomains.js";

// Both transports must make the same choice. Embedded in-memory stores are
// process-local, so only their existing company projection stays in process.
export function usesReadWorker(kind, input, store) {
  return Boolean(input.q) || ((["timeline","timelineDetail","companyNewsLatest","companyDisclosures"].includes(kind) || kind === "companyIntelligence" || kind.startsWith("companyTracking")) && Boolean(store?.dbPath) && store.dbPath !== ":memory:");
}

export function registryHealth(store) {
  return store.listSourceHealth?.() ?? store.listSources();
}

export function queryState(context, scope = {}, { includeDomains = true, allSources = registryHealth(context.store) } = {}) {
  const sources = scope.domain ? allSources.filter((source) => source.domains.includes(scope.domain)) : allSources;
  const enabled = sources.filter((source) => source.enabled);
  const counts = {
    healthy: enabled.filter((source) => source.health.status === "healthy").length,
    degraded: enabled.filter((source) => source.health.status === "degraded").length,
    failed: enabled.filter((source) => source.health.status === "failed").length,
    unknown: enabled.filter((source) => source.health.status === "unknown").length,
    disabled: sources.filter((source) => !source.enabled).length,
    current: enabled.filter((source) => source.health.freshness_status === "current").length,
    stale: enabled.filter((source) => source.health.freshness_status === "stale").length,
    missing: enabled.filter((source) => source.health.freshness_status === "missing").length
  };
  const successful = enabled.filter((source) => Boolean(source.health.last_success_at)).length;
  const coverageStatus =
    enabled.length === 0 || successful === 0
      ? "missing"
      : counts.failed + counts.stale + counts.unknown + counts.missing > 0
        ? "partial"
        : "full";
  const sourceSuccessTimes = enabled.map((source) => Date.parse(source.health.last_success_at || "")).filter(Number.isFinite);
  const warnings = [];
  for (const source of enabled) {
    if (["failed", "unknown"].includes(source.health.status)) {
      warnings.push({
        code: `SOURCE_${source.health.status.toUpperCase()}`,
        source_id: source.id,
        message: source.health.last_error || "No successful collection is available."
      });
    }
    if (source.health.freshness_status === "stale") {
      warnings.push({
        code: "SOURCE_STALE",
        source_id: source.id,
        message: `Last success is older than twice the ${source.cadence_ms} ms cadence.`
      });
    }
    if (source.health.last_gap_status === "unknown") {
      warnings.push({ code: "SOURCE_GAP_UNKNOWN", source_id: source.id, message: "Coverage could not be established." });
    }
    if (["recoverable_partial", "unrecoverable"].includes(source.health.last_gap_status)) {
      warnings.push({
        code: source.health.last_gap_status === "unrecoverable" ? "SOURCE_GAP_UNRECOVERABLE" : "SOURCE_CATCHUP_TRUNCATED",
        source_id: source.id,
        message:
          source.health.last_gap_status === "unrecoverable"
            ? "The provider only exposes latest data; part of the offline gap may be unavailable."
            : "Catch-up was bounded by the configured maximum window."
      });
    }
  }
  const domainCoverage = scope.domain || !includeDomains
    ? undefined
    : Object.fromEntries(
        [...DOMAIN_IDS].map((domain) => {
          const state = queryState(context, { domain }, { allSources });
          return [domain, { freshness: state.freshness, coverage: state.coverage }];
        })
      );
  return {
    freshness: {
      status: successful === 0 ? "missing" : counts.stale + counts.missing > 0 ? "stale" : "current",
      as_of: sourceSuccessTimes.length ? new Date(Math.max(...sourceSuccessTimes)).toISOString() : null,
      data_as_of: context.store.getDataAsOf(scope.domain || null)
    },
    coverage: {
      status: coverageStatus,
      ...(scope.query ? {
        scope: "source_registry_health",
        query_scope: scope.query,
        filter_coverage: {
          status: "unknown",
          reason: "source_health_does_not_measure_matching_event_completeness",
          region_countries: countriesForRegions(regionsForPresentation(scope.query.presentation)),
          country_semantics: "event_location_intersection",
          unknown_location: "not_inferred_from_source",
          east_asia_scope: ["TW", "JP"]
        }
      } : {}),
      expected_sources: enabled.length,
      successful_sources: successful,
      current_sources: counts.current,
      degraded_sources: counts.degraded,
      stale_sources: counts.stale,
      failed_sources: counts.failed,
      unknown_sources: counts.unknown,
      disabled_sources: counts.disabled
    },
    warnings,
    ...(domainCoverage ? { domains: domainCoverage } : {})
  };
}
