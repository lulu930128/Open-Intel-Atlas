export function publicSourceDefinition(source) {
  return {
    id: source.id,
    name: source.name,
    provider_type: source.providerType,
    source_class: source.sourceClass,
    authority_class: source.authorityClass,
    document_type: source.documentType,
    domains: source.domains,
    languages: source.languages,
    countries: source.countries,
    homepage: source.homepage,
    docs_url: source.docsUrl,
    attribution: source.attribution,
    policy_note: source.policyNote,
    cadence: source.cadence,
    cadence_ms: source.cadenceMs,
    catchup_mode: source.catchupMode || "latest_only",
    timeout_ms: source.timeoutMs,
    enabled: source.enabled,
    disabled_reason: source.disabledReason,
    media_policy: source.mediaPolicy,
    coverage: source.coverage || normalizeCoverage(source)
  };
}

export function normalizeCoverage(source) {
  const coverage = source.coverage || {};
  return {
    capabilities: Array.isArray(coverage.capabilities) && coverage.capabilities.length > 0
      ? [...new Set(coverage.capabilities.map(String))]
      : [`documents.${source.documentType || source.document_type || "unknown"}`],
    markets: Array.isArray(coverage.markets) ? [...new Set(coverage.markets.map(String))] : [],
    guarantee: ["complete_snapshot", "bounded_window", "best_effort"].includes(coverage.guarantee)
      ? coverage.guarantee
      : "best_effort",
    recoverability: coverage.recoverability || source.catchupMode || source.catchup_mode || "latest_only",
    notes: coverage.notes || null
  };
}
