import { isCompanyDisclosure } from "../atlasPromotion.js";

// Corporate fact/transaction dates are occurrence evidence, not news updates.
// Other sources retain observed_at (e.g. CVE modification or hazard updates).
// SQL and JS use the same policy for aggregation, clustering and Event recency.
export const DOCUMENT_NEWS_TIME_SQL = `CASE WHEN d.document_type = 'financial_release'
  AND (d.source_id IN ('twse-material-info', 'tpex-material-info')
    OR json_extract(d.raw_metadata_json, '$.disclosure_type') = 'company_material_information')
  THEN COALESCE(d.published_at, json_extract(d.raw_metadata_json, '$.statement_date'), d.first_seen_at, d.fetched_at)
  ELSE COALESCE(d.observed_at, d.published_at, d.fetched_at) END`;

export function documentNewsTime(document) {
  return isCompanyDisclosure(document)
    ? document.published_at || document.raw_metadata?.statement_date || document.first_seen_at || document.fetched_at
    : document.observed_at || document.published_at || document.fetched_at;
}
