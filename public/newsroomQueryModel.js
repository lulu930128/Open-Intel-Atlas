import { normalizePresentation, presentationFromSearch, PRESENTATION_DEFINITIONS, normalizeNewsScope, newsScopeFromSearch, withNewsScope } from "./newsroomPresentationModel.js";
export { normalizePresentation, presentationFromSearch, PRESENTATION_DEFINITIONS, normalizeNewsScope, newsScopeFromSearch, withNewsScope };

export function withPresentation(path, presentation) {
  const url = new URL(path, "http://atlas.local");
  return withNewsScope(path, { ...newsScopeFromSearch(url.search), presentation });
}

export function buildEventsPath({ domain, presentation, country, region_match, domain_match, cursor, limit = 20 } = {}) {
  const params = new URLSearchParams({ limit: String(Math.max(1, Math.min(200, Number.parseInt(limit, 10) || 20))) });
  if (domain) params.set("domain", domain);
  if (cursor) params.set("cursor", cursor);
  return withNewsScope(`/api/v1/events?${params}`, { domain, presentation, country, region_match, domain_match });
}

export function buildStoriesPath(presentation, limit = 8) {
  const bounded = Math.max(1, Math.min(200, Number.parseInt(limit, 10) || 8));
  return withNewsScope(`/api/v1/stories?limit=${bounded}`, presentation);
}

export function buildDomainUrl(domain, presentation) {
  return withNewsScope(`/domain.html?domain=${encodeURIComponent(domain)}`, { ...normalizeNewsScope(presentation), domain });
}

export function preserveNavigation(presentation, root = document) {
  for (const link of root.querySelectorAll('a[href]')) {
    if (link.closest(".region-links")) continue;
    const href = link.getAttribute("href");
    if (href === "/" || href.startsWith("/?") || href.startsWith("/domain.html?")) {
      const domain = new URL(href, "http://atlas.local").searchParams.get("domain");
      link.setAttribute("href", withNewsScope(href, { ...normalizeNewsScope(presentation), domain }));
    }
  }
}

export function companyStockUrl(company) {
  const security = (company?.securities || []).find((item) => item.exchange && item.ticker);
  return security ? `/stocks.html?exchange=${encodeURIComponent(security.exchange)}&symbol=${encodeURIComponent(security.ticker)}` : null;
}

export function regionLinks(path, presentation) {
  const scope = normalizeNewsScope(presentation);
  return Object.entries(PRESENTATION_DEFINITIONS).map(([value, definition]) =>
    `<a href="${withNewsScope(path, { ...scope, presentation: value }).replaceAll("&", "&amp;")}"${value === scope.presentation ? ' aria-current="page"' : ""}>${definition.label}</a>`).join("");
}

export function assertRegionalResponse(path, envelope) {
  const url = new URL(path, "http://atlas.local");
  if (!["/api/v1/events", "/api/v1/stories", "/api/v1/brief"].includes(url.pathname)) return;
  const presentation = presentationFromSearch(url.search);
  if (presentation !== "global" && envelope?.query?.presentation !== presentation) {
    throw new Error("服務尚未提供此地區查詢契約，請先更新服務；未以全域內容代替。");
  }
  for (const key of ["country", "region_match", "domain_match", "domain"]) {
    const expected = url.searchParams.get(key);
    if (expected && envelope?.query?.[key] !== expected) throw new Error("服務尚未提供此國家／主次分類查詢契約，請先更新服務；未顯示其他範圍內容。");
  }
}

export function renderScopeControls(scope, domains = null) {
  const escape = value => String(value || "").replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
  const select = (key, label, options) => `<label>${label}<select name="${key}" aria-label="${label}">${options.map(([value, text]) => `<option value="${escape(value)}"${(scope[key] || "") === value ? " selected" : ""}>${escape(text)}</option>`).join("")}</select></label>`;
  const countries = [["", "不限國家"], ["TW", "台灣"], ["JP", "日本"], ["US", "美國"]];
  if (scope.country && !countries.some(([value]) => value === scope.country)) countries.push([scope.country, scope.country]);
  return select("country", "事件／主體國家", countries)
    + select("region_match", "地區關係", [["direct", "當地新聞"], ["related", "相關新聞"]])
    + select("domain_match", "領域關係", [["primary", "主要領域"], ["any", "所有領域（含次分類）"]])
    + (domains ? select("domain", "觀察領域", [["", "所有領域"], ...domains.filter(domain => domain.active !== false).map(domain => [domain.id, domain.label_zh_hant || domain.label_en || domain.id])]) : "");
}

export function eventScopeMarkup(event) {
  const escape = value => String(value || "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const geography = event.geography || {};
  const countries = values => Array.isArray(values) && values.length ? values.join("、") : "未提供";
  return `<p class="scope-note">主要領域：${escape(event.primary_domain || event.domain || "未提供")} · 事件所在地：${escape(countries(geography.event_locations?.map(item => item.label || item.country_code)))} · 主體所在地：${escape(countries(geography.subject_locations?.map(item => item.label || item.country_code)))} · 影響國家：${escape(countries(geography.affected_countries))} · 來源國家：${escape(countries(geography.source_countries))}</p>`;
}

export function coverageCount(value) {
  return Number.isInteger(value) && value >= 0 ? String(value) : "未提供";
}
