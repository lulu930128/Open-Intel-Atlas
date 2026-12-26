import { isCompanyDisclosure } from "../atlasPromotion.js";

// These adapters store alert effectiveness/onset in observed_at. It may be
// before or after issuance. Leave it intact for Event.occurred_at and use
// issuance (or the first capture) for news, even after the alert takes effect.
const scheduledAlerts = ["tw-ncdr-active-cap-alerts", "cwa-weather-warnings", "nws-alerts"];

// SQL and JS use the same policy for aggregation, clustering and Event recency.
export const DOCUMENT_NEWS_TIME_SQL = `CASE WHEN d.document_type = 'financial_release'
  AND (d.source_id IN ('twse-material-info', 'tpex-material-info')
    OR json_extract(d.raw_metadata_json, '$.disclosure_type') = 'company_material_information')
  THEN COALESCE(d.published_at, json_extract(d.raw_metadata_json, '$.statement_date'), d.first_seen_at, d.fetched_at)
  WHEN d.source_id IN (${scheduledAlerts.map(id => `'${id}'`).join(", ")})
  THEN COALESCE(d.published_at, d.first_seen_at, d.fetched_at)
  ELSE COALESCE(d.observed_at, d.published_at, d.fetched_at) END`;

export function documentNewsTime(document) {
  if (scheduledAlerts.includes(document.source_id)) {
    return document.published_at || document.first_seen_at || document.fetched_at;
  }
  return isCompanyDisclosure(document)
    ? document.published_at || document.raw_metadata?.statement_date || document.first_seen_at || document.fetched_at
    : document.observed_at || document.published_at || document.fetched_at;
}
