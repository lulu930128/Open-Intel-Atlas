import { issuerSourceForListing } from "../sources/finance/usIssuerNews.js";
import { US_NEWS } from "../sources/finance/usStockTargets.js";

const SLICE_DEFINITIONS = Object.freeze({
  company_master: { capability: "company.master", required: true },
  official_disclosure: { capability: "company.disclosures", required: true },
  general_news: { capability: "company.news", required: false }
});

export function buildCompanyCoverage(context, entityId) {
  const now = context.clock?.().getTime?.() ?? Date.now();
  const documentWindowDays = 30;
  const evidence = context.store.getEntityCoverageEvidence(entityId, {
    documentSince: new Date(now - documentWindowDays * 24 * 60 * 60 * 1000).toISOString()
  });
  const sources = context.store.listSources();
  const slices = {};
  const warnings = [];

  for (const [name, definition] of Object.entries(SLICE_DEFINITIONS)) {
    const relevant = sources.filter((source) => isRelevantSource(source, definition.capability, evidence.markets));
    const news = name === "general_news" && relevant.some(source => source.id === "yahoo-tw-stock-news")
      ? context.store.getCompanyNewsCoverage(evidence.markets, new Date(now).toISOString(), { company_id: entityId }) : null;
    const slice = news ? { ...news.coverage, target_count: news.coverage.enabled_targets,
      latest_success_at: news.freshness.last_fetch_success_at, latest_published_at: news.freshness.data_as_of,
      document_count: relevant.reduce((total, source) => total + Number(evidence.document_counts?.[source.id] || 0), 0),
      warnings: news.warnings } : name === "general_news" ? evaluateTargetSlice(name, definition, relevant, evidence, now, documentWindowDays)
        : evaluateSlice(name, definition, relevant, evidence, now, documentWindowDays);
    slices[name] = slice;
    warnings.push(...slice.warnings);
  }

  const statuses = Object.values(slices).map((slice) => slice.status);
  const status = statuses.every((value) => value === "current")
    ? "full"
    : statuses.every((value) => ["missing", "disabled", "unknown", "failed"].includes(value))
      ? "missing"
      : "partial";
  const matchTimes = Object.values(slices).map((slice) => Date.parse(slice.last_match_at || "")).filter(Number.isFinite);

  return {
    freshness: {
      status: statuses.some((value) => value === "current")
        ? "current"
        : statuses.some((value) => value === "stale")
          ? "stale"
          : statuses.some((value) => value === "missing")
            ? "missing"
            : "unknown",
      as_of: matchTimes.length ? new Date(Math.max(...matchTimes)).toISOString() : null,
      data_as_of: matchTimes.length ? new Date(Math.max(...matchTimes)).toISOString() : null
    },
    coverage: {
      status,
      entity_id: entityId,
      company_master: slices.company_master,
      official_disclosure: slices.official_disclosure,
      general_news: slices.general_news
    },
    warnings
  };
}

export function buildStockNewsCoverage(context, stock) {
  if (["NASDAQ","NYSE"].includes(stock.exchange)) {
    const sourceId = issuerSourceForListing(stock.exchange, stock.symbol);
    const sources = context.store.listSources();
    const source = sources.find(s => s.id === sourceId);
    const target = context.store.listSourceTargets(US_NEWS).find(t => t.enabled && t.security_id === stock.security_id && t.entity_id === stock.company_id);
    const lastSuccess = source?.health?.last_success_at || null;
    const latest = context.store.listCompanyNews({markets:[stock.exchange], ...stock, limit:1}).items[0];
    const lastPublication = latest?.published_at || null;
    const now = context.clock?.().getTime() ?? Date.now();
    if (target) {
      const failed = ["failed", "rate_limited"].includes(target.last_outcome);
      const recent = targetIsCurrent(target, now);
      const articleAge = now - Date.parse(lastPublication || "");
      const current = recent && articleAge >= 0 && articleAge <= target.cadence_ms * 2;
      const status = failed ? "failed" : target.last_outcome === "partial" ? "partial"
        : !target.last_success_at || !lastPublication ? "missing" : current ? "current" : "stale";
      return {
        freshness: { status, as_of: target.last_success_at, data_as_of: lastPublication,
          last_fetch_success_at: target.last_success_at, basis: "article_publication" },
        coverage: { ...stock, status, scope: "stock", source_ids: [US_NEWS, ...(source?.enabled ? [sourceId] : [])],
          markets: [stock.exchange], target_count: 1, recent_success_targets: Number(recent),
          current_targets: Number(status === "current"), failed_targets: Number(failed), last_match_at: target.last_match_at,
          guarantee: "best_effort", recoverability: "latest_only", absence_interpretation: "unknown_not_observed" },
        warnings: [{ code: "LIMITED_US_NEWS", message: "美股新聞僅涵蓋已接入的新聞室及標題可辨識公司的報導。" }]
      };
    }
    const status = !source ? "unknown" : !source.enabled ? "disabled" : !lastSuccess ? "missing"
      : ["failed","partial","rate_limited"].includes(source.health?.last_fetch_status) ? "partial"
      : isStale(source,now) ? "stale" : "current";
    return {freshness:{status,as_of:lastSuccess,data_as_of:lastPublication,last_fetch_success_at:lastSuccess,basis:"issuer_publication"},
      coverage:{...stock,status,scope:"stock",source_ids:sourceId?[sourceId]:[],markets:[stock.exchange],
        target_count:source?.enabled?1:0,guarantee:"best_effort",recoverability:"latest_only",
        absence_interpretation:"unknown_not_observed"},
      warnings:[{code:"ISSUER_NEWSROOM_ONLY",message:"美股新聞目前來自已接入的公司新聞室。"}]};
  }
  const state = context.store.getCompanyNewsCoverage([stock.exchange], (context.clock?.() || new Date()).toISOString(), stock);
  return {
    ...state,
    coverage: { ...state.coverage, scope: "stock", target_count: state.coverage.enabled_targets,
      exchange: stock.exchange, symbol: stock.symbol, company_id: stock.company_id, security_id: stock.security_id,
      absence_interpretation: "unknown_not_observed" }
  };
}

function isRelevantSource(source, capability, markets) {
  const capabilities = source.coverage?.capabilities || [];
  if (!capabilities.includes(capability)) return false;
  const sourceMarkets = (source.coverage?.markets || []).map(normalizeMarket);
  return sourceMarkets.length === 0 || markets.length === 0 || sourceMarkets.some((market) => markets.includes(market));
}

function evaluateSlice(name, definition, sources, evidence, now, documentWindowDays) {
  const enabled = sources.filter((source) => source.enabled);
  const latestSuccessTimes = enabled.map((source) => Date.parse(source.health?.last_success_at || "")).filter(Number.isFinite);
  const matches = name === "company_master" ? evidence.master_matches : evidence.document_matches;
  const matchingSources = enabled.filter((source) => matches[source.id]);
  const matchTimes = matchingSources.map((source) => Date.parse(matches[source.id] || "")).filter(Number.isFinite);
  const warnings = [];
  let status;

  if (sources.length === 0) {
    status = definition.required ? "missing" : "unknown";
    warnings.push(companyWarning(name, "NO_RELEVANT_SOURCE", `No source declares ${definition.capability} for this company market.`));
  } else if (enabled.length === 0) {
    status = "disabled";
    warnings.push(companyWarning(name, "RELEVANT_SOURCES_DISABLED", "All relevant sources are disabled."));
  } else if (matchingSources.length === 0) {
    const failed = enabled.filter((source) => source.health?.status === "failed");
    const degraded = enabled.filter((source) => source.health?.status === "degraded");
    const unknown = enabled.filter((source) => source.health?.status === "unknown");
    status = failed.length === enabled.length ? "failed" : degraded.length > 0 ? "partial" : unknown.length === enabled.length ? "unknown" : "missing";
    warnings.push(companyWarning(name, "NO_ENTITY_MATCH", "Relevant sources have no persisted match for this company."));
  } else {
    const failed = enabled.some((source) => source.health?.status === "failed");
    const partial = enabled.some((source) => source.health?.status === "degraded") || (failed && !enabled.every((source) => source.health?.status === "failed"));
    const stale = matchingSources.every((source) => isStale(source, now));
    status = enabled.every((source) => source.health?.status === "failed") ? "failed" : partial ? "partial" : stale ? "stale" : "current";
    if (failed) warnings.push(companyWarning(name, "MATCH_SOURCE_FAILED", "A source with prior company evidence is currently failed."));
    if (partial) warnings.push(companyWarning(name, "MATCH_SOURCE_PARTIAL", "A source with company evidence reported a partial result."));
    if (stale) warnings.push(companyWarning(name, "MATCH_STALE", "The most recent company match is beyond the source freshness window."));
  }

  return {
    status,
    latest_success_at: latestSuccessTimes.length ? new Date(Math.max(...latestSuccessTimes)).toISOString() : null,
    last_match_at: matchTimes.length ? new Date(Math.max(...matchTimes)).toISOString() : null,
    guarantee: uniquePolicy(sources, "guarantee"),
    recoverability: uniquePolicy(sources, "recoverability"),
    source_count: sources.length,
    document_count: sources.reduce((total, source) => total + Number(evidence.document_counts?.[source.id] || 0), 0),
    document_count_window_days: documentWindowDays,
    relevant_source_ids: sources.map((source) => source.id).sort(),
    warnings
  };
}

function evaluateTargetSlice(name, definition, sources, evidence, now, documentWindowDays) {
  const enabled = sources.filter((source) => source.enabled);
  const targets = enabled.flatMap((source) => evidence.target_states?.[source.id] || []);
  const enabledTargets = targets.filter((target) => target.enabled);
  const warnings = [];
  let status;

  if (sources.length === 0) {
    status = definition.required ? "missing" : "unknown";
    warnings.push(companyWarning(name, "NO_RELEVANT_SOURCE", `No source declares ${definition.capability} for this company market.`));
  } else if (enabled.length === 0) {
    status = "disabled";
    warnings.push(companyWarning(name, "RELEVANT_SOURCES_DISABLED", "All relevant sources are disabled."));
  } else if (enabledTargets.length === 0) {
    status = "missing";
    warnings.push(companyWarning(name, "NO_REGISTERED_TARGET", "No enabled source target is registered for this company."));
  } else {
    const currentTargets = enabledTargets.filter((target) => targetIsCurrent(target, now));
    const failedTargets = enabledTargets.filter((target) => ["failed", "rate_limited"].includes(target.last_outcome));
    if (currentTargets.length === enabledTargets.length && failedTargets.length === 0) status = "current";
    else if (currentTargets.length > 0) status = "partial";
    else if (failedTargets.length === enabledTargets.length && enabledTargets.every((target) => !target.last_success_at)) status = "failed";
    else if (enabledTargets.some((target) => target.last_success_at)) status = "stale";
    else status = "missing";

    if (failedTargets.length > 0) warnings.push(companyWarning(name, "TARGET_FAILED", "At least one company-specific source target failed after isolation."));
    if (status === "stale") warnings.push(companyWarning(name, "TARGET_STALE", "The company-specific target has not succeeded within its freshness window."));
    if (!enabledTargets.some((target) => target.last_match_at)) {
      warnings.push(companyWarning(name, "NO_ENTITY_MATCH", "Target coverage is available but no matching document has been observed."));
    }
    if (enabledTargets.some(target => target.source_id === US_NEWS) && status === "current") {
      const latest = Math.max(...enabled.map(source => Date.parse(evidence.document_matches?.[source.id])).filter(Number.isFinite));
      if (!Number.isFinite(latest)) status = "missing";
      else if (latest > now || enabledTargets.every(t => now - latest > 2 * t.cadence_ms)) status = "stale";
      else if (enabledTargets.some(t => t.last_outcome === "partial")) status = "partial";
    }
  }

  const successTimes = enabledTargets.map((target) => Date.parse(target.last_success_at || "")).filter(Number.isFinite);
  const matchTimes = enabledTargets.map((target) => Date.parse(target.last_match_at || "")).filter(Number.isFinite);
  return {
    status,
    latest_success_at: successTimes.length ? new Date(Math.max(...successTimes)).toISOString() : null,
    last_match_at: matchTimes.length ? new Date(Math.max(...matchTimes)).toISOString() : null,
    guarantee: uniquePolicy(sources, "guarantee"),
    recoverability: uniquePolicy(sources, "recoverability"),
    source_count: sources.length,
    target_count: enabledTargets.length,
    document_count: sources.reduce((total, source) => total + Number(evidence.document_counts?.[source.id] || 0), 0),
    document_count_window_days: documentWindowDays,
    relevant_source_ids: sources.map((source) => source.id).sort(),
    warnings
  };
}

function targetIsCurrent(target, now) {
  const lastSuccess = Date.parse(target.last_success_at || "");
  if (!Number.isFinite(lastSuccess)) return false;
  return Math.max(0, now - lastSuccess) <= Math.max(60_000, Number(target.cadence_ms || 0)) * 2;
}

function isStale(source, now) {
  const lastSuccess = Date.parse(source.health?.last_success_at || "");
  if (!Number.isFinite(lastSuccess)) return true;
  return Math.max(0, now - lastSuccess) > Math.max(60_000, Number(source.cadence_ms || 0)) * 2;
}

function uniquePolicy(sources, field) {
  const values = [...new Set(sources.map((source) => source.coverage?.[field]).filter(Boolean))];
  return values.length === 0 ? null : values.length === 1 ? values[0] : values;
}

function companyWarning(slice, code, message) {
  return { code: `COMPANY_${code}`, slice, message };
}

function normalizeMarket(value) {
  return String(value || "").trim().toUpperCase();
}
