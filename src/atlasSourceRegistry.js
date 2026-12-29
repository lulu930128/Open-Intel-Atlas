import { financeSources } from "./atlasAdaptersFinance.js";
import { taiwanIssuerNews, usIssuerNews } from "./sources/finance/usIssuerNews.js";
import { stockSources } from "./sources/finance/usStockTargets.js";
import { marketFeeds } from "./sources/finance/marketFeeds.js";
import { newsroomFeeds, aiReaderFeeds } from "./sources/news/publisherFeeds.js";
import { pressIndexes } from "./sources/news/pressIndexes.js";
import { nasdaqHalts } from "./sources/finance/nasdaqHalts.js";
import { macroSources } from "./macro/sources/usBls.js";
import { beaSources } from "./macro/sources/usBea.js";
import { expandedMacroSources } from "./macro/sources/expandedSources.js";
import { taiwanCalendars } from "./macro/sources/taiwanCalendars.js";
import { taiwanMacroSources } from "./macro/sources/taiwan.js";
import { hazardSources } from "./atlasAdaptersHazards.js";
import { politicsSources } from "./atlasAdaptersPolitics.js";
import { technologySources } from "./atlasAdaptersTechnology.js";
import { isDomain } from "./atlasDomains.js";
import { normalizeSourceMediaPolicy } from "./documents/media.js";
import { taiwanCompanySources } from "./sources/finance/taiwanCompanies.js";
import { taiwanCompanyNewsSources } from "./sources/finance/taiwanCompanyNews.js";
import { normalizeCoverage } from "./sources/definition.js";

import { expandedSources } from "./sources/expanded/index.js";

export { publicSourceDefinition } from "./sources/definition.js";

const DEFINITIONS = [...expandedSources, ...politicsSources, ...technologySources, ...financeSources, nasdaqHalts, ...marketFeeds, ...usIssuerNews, ...taiwanCompanySources, ...taiwanCompanyNewsSources, ...hazardSources, ...macroSources, ...beaSources, ...expandedMacroSources, ...taiwanMacroSources, ...taiwanCalendars, ...newsroomFeeds, ...aiReaderFeeds, ...pressIndexes];
const CATCHUP_MODES = new Set(["latest_only", "window", "provider_history"]);

export function buildSourceRegistry(config) {
  const ids = new Set();
  const sources = [...DEFINITIONS, ...taiwanIssuerNews, ...stockSources(config)].map((definition) => {
    if (ids.has(definition.id)) {
      throw new Error(`Duplicate source id: ${definition.id}`);
    }
    const generalNews = definition.documentType === "news" && ["life", "culture", "latest"].includes(definition.newsSection);
    if (!Array.isArray(definition.domains) || (!generalNews && definition.domains.length === 0) || definition.domains.some((domain) => !isDomain(domain))) {
      throw new Error(`Invalid domains for source: ${definition.id}`);
    }
    const catchupMode = definition.catchupMode || "latest_only";
    if (!CATCHUP_MODES.has(catchupMode)) {
      throw new Error(`Invalid catch-up mode for source: ${definition.id}`);
    }
    ids.add(definition.id);

    const flagName = `SOURCE_${definition.id.replace(/[^a-z0-9]/gi, "_").toUpperCase()}_ENABLED`;
    const override = config.sourceFlags[flagName];
    const requestedEnabled = override === undefined ? definition.defaultEnabled !== false : override;
    const missingConfig = (definition.requiredConfig || []).filter((key) => !config.providers[key]);
    const allowedUsageContexts = Array.isArray(definition.allowedContentUsageContexts) ? definition.allowedContentUsageContexts : [];
    const usageContextBlocked = allowedUsageContexts.length > 0 && !allowedUsageContexts.includes(config.contentUsageContext);
    const enabled = requestedEnabled && missingConfig.length === 0 && !usageContextBlocked;
    const disabledReason = enabled
      ? null
      : missingConfig.length > 0
        ? `Missing configuration: ${missingConfig.join(", ")}`
        : usageContextBlocked
          ? `Content usage context ${config.contentUsageContext || "unreviewed"} is not allowed; expected one of: ${allowedUsageContexts.join(", ")}`
        : `Disabled by ${flagName}`;

    return {
      ...definition,
      coverage: normalizeCoverage(definition),
      mediaPolicy: normalizeSourceMediaPolicy(
        typeof definition.mediaPolicy === "function"
          ? definition.mediaPolicy(config)
          : definition.mediaPolicy
      ),
      catchupMode,
      enabled,
      disabledReason,
      flagName,
      cadence: formatCadence(definition.cadenceMs)
    };
  });

  return {
    all: sources,
    enabled: sources.filter((source) => source.enabled),
    get(sourceId) {
      return sources.find((source) => source.id === sourceId) || null;
    }
  };
}

function formatCadence(milliseconds) {
  const minutes = Math.round(milliseconds / 60000);
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = minutes / 60;
  return Number.isInteger(hours) ? `${hours}h` : `${hours.toFixed(1)}h`;
}
