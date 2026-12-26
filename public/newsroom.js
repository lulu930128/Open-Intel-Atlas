import { collapseFailedVisual, markVisualLoaded, renderVisual } from "./newsroomMedia.js";
import {
  PRESENTATION_DEFINITIONS,
  briefHighlights,
  buildBriefPath,
  coverageGapMessages,
  normalizePresentation,
  homeScopeFromSearch
} from "./newsroomPresentationModel.js";
import { verificationLabel } from "./verificationLabels.js";
import { newsTime, eventTimeMarkup, eventDateLabel } from "./newsroomTime.js";
import { buildEventsPath, buildStoriesPath, buildDomainUrl, withNewsScope, normalizeNewsScope, renderScopeControls, eventScopeMarkup, preserveNavigation, companyStockUrl, assertRegionalResponse } from "./newsroomQueryModel.js";

let homeRequest = 0;
let searchRequest = 0;
let homeController, searchController, feedController;
let detailRequest = 0;

const DOMAIN_LABELS = Object.freeze({
  politics: "政治",
  technology: "科技發展",
  finance: "金融",
  hazards: "氣象與災害"
});

const DOMAIN_CODES = Object.freeze({
  politics: "POL",
  technology: "TEC",
  finance: "FIN",
  hazards: "HAZ"
});

const STATUS_LABELS = Object.freeze({
  current: "目前最新",
  fresh: "目前最新",
  full: "完整",
  stale: "已逾更新門檻",
  partial: "部分來源可用",
  degraded: "品質下降",
  failed: "來源失敗",
  missing: "尚無資料",
  unknown: "狀態未知",
  disabled: "未啟用"
});

const SEVERITY_LABELS = Object.freeze({
  critical: "重大",
  high: "高",
  medium: "中",
  low: "低",
  unknown: "未分級"
});

const initialScope = homeScopeFromSearch(window.location.search);
const state = {
  presentation: initialScope.presentation,
  scope: initialScope,
  briefLoading: true,
  briefError: null,
  briefEnvelope: null,
  freshnessEnvelope: null,
  eventsEnvelope: null,
  storiesEnvelope: null,
  storiesError: null,
  domainRegistry: [],
  domains: {},
  errors: []
};

const elements = {
  lead: document.querySelector("#lead-story"),
  liveEvents: document.querySelector("#live-events"),
  latestStories: document.querySelector("#latest-stories"),
  domainOverview: document.querySelector("#domain-overview"),
  detailDialog: document.querySelector("#detail-dialog"),
  detailKicker: document.querySelector("#detail-kicker"),
  detailContent: document.querySelector("#detail-content"),
  searchDialog: document.querySelector("#search-dialog"),
  searchInput: document.querySelector("#newsroom-search-input"),
  searchForm: document.querySelector("#search-form"),
  searchResults: document.querySelector("#search-results"),
  statusDialog: document.querySelector("#status-dialog"),
  statusContent: document.querySelector("#status-content"),
  presentationFieldset: document.querySelector("#brief-lens-options"),
  presentationDescription: document.querySelector("#brief-lens-description"),
  presentationStatus: document.querySelector("#brief-lens-status")
};

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function safeUrl(value) {
  if (!value) return null;
  try {
    const url = new URL(value, window.location.origin);
    return ["http:", "https:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

function cleanText(value, fallback = "") {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return text || fallback;
}

function truncate(value, length = 180) {
  const text = cleanText(value);
  if (text.length <= length) return text;
  return `${text.slice(0, length).trimEnd()}…`;
}

function parseDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatDateTime(value) {
  const date = parseDate(value);
  if (!date) return "時間未提供";
  return new Intl.DateTimeFormat("zh-TW", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZoneName: "short"
  }).format(date);
}

function formatClock(value) {
  const date = parseDate(value);
  if (!date) return "—";
  return new Intl.DateTimeFormat("zh-TW", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).format(date);
}

function formatMonthDay(value) {
  const date = parseDate(value);
  if (!date) return "日期未提供";
  return new Intl.DateTimeFormat("zh-TW", {
    month: "2-digit",
    day: "2-digit"
  }).format(date);
}

function domainLabel(value) {
  return domainDefinition(value)?.label_zh_hant || DOMAIN_LABELS[value] || cleanText(value, "其他");
}

function domainDefinition(value) {
  return state.domainRegistry.find((domain) => domain.id === value) || null;
}

function domainIds() {
  const registered = state.domainRegistry.filter((domain) => domain.active !== false).map((domain) => domain.id).filter(Boolean);
  return registered.length ? registered : Object.keys(DOMAIN_LABELS);
}

function statusLabel(value) {
  return STATUS_LABELS[value] || cleanText(value, "狀態未知");
}

function severityLabel(value) {
  return SEVERITY_LABELS[value] || cleanText(value, "未分級");
}

async function api(path, signal, timeout = 15000) {
  const deadline = AbortSignal.timeout(timeout);
  const response = await fetch(path, {
    headers: { Accept: "application/json" }, signal: signal ? AbortSignal.any([signal, deadline]) : deadline
  });
  if (!response.ok) {
    throw new Error(`${response.status} ${response.statusText}`);
  }
  const envelope = await response.json();
  assertRegionalResponse(path, envelope);
  return envelope;
}

function recordError(scope, error) {
  state.errors.push({ scope, message: cleanText(error?.message, "未知錯誤") });
}

function envelopeFallback() {
  return state.freshnessEnvelope || state.briefEnvelope || state.eventsEnvelope || state.storiesEnvelope || {};
}

function setBusy(element, isBusy) {
  if (!element) return;
  element.setAttribute("aria-busy", String(isBusy));
}

function detailButton(type, id, label = "閱讀與查證") {
  if (!id) return "";
  return `<button class="primary-action" type="button" data-detail-type="${escapeHtml(type)}" data-detail-id="${escapeHtml(id)}">${escapeHtml(label)} <span aria-hidden="true">→</span></button>`;
}

function renderLead() {
  const highlights = briefHighlights(state.briefEnvelope);
  const events = state.eventsEnvelope?.data || [];
  const highlight = highlights[0];
  const event = events.find((item) => item.id === highlight?.id) || highlight;

  if (!event) {
    const definition = PRESENTATION_DEFINITIONS[state.presentation];
    const title = state.briefError
      ? `${definition.label}摘要目前無法讀取`
      : state.presentation === "global"
        ? "目前沒有可顯示的頭條"
        : `${definition.label}視角目前沒有合格事件`;
    const detail = state.briefError
      ? "頁面沒有沿用上一個視角的內容；可稍後重試或查看資料狀態。"
      : state.presentation === "global"
        ? "採集器可能尚未完成第一輪，或目前沒有事件進入摘要。"
        : "Atlas 沒有用其他地區內容補滿；摘要視角列會說明目前的 coverage gap。";
    elements.lead.innerHTML = `
      <div class="empty-state">
        <strong>${escapeHtml(title)}</strong>
        <span>${escapeHtml(detail)}</span>
      </div>`;
    setBusy(elements.lead, false);
    return;
  }

  const domain = event.primary_domain || event.domain || event.domains?.[0]?.domain;
  const sourceName = event.representative_publisher || event.representative_source || "來源詳情見證據頁";
  const evidenceCount = Number.isFinite(Number(event.evidence_count)) ? Number(event.evidence_count) : null;
  const sourceCount = Number.isFinite(Number(event.independent_source_count)) ? Number(event.independent_source_count) : null;
  const sourceUrl = safeUrl(event.representative_url);
  const title = cleanText(event.title, "未命名事件");

  elements.lead.classList.toggle("lead-story--long", title.length > 65);
  elements.lead.classList.toggle("lead-story--very-long", title.length > 110);
  elements.lead.removeAttribute("data-media-state");

  elements.lead.innerHTML = `
    <div class="lead-story__topline">
      <span class="domain-flag">${escapeHtml(domainLabel(domain))}</span>
      <span class="verification-label">${escapeHtml(verificationLabel(event.verification_status))}</span>
    </div>
    ${renderVisual(event.representative_media, { domain, title, variant: "lead", priority: true })}
    <h1>${escapeHtml(title)}</h1>
    <p class="lead-story__summary">${escapeHtml(cleanText(event.summary, "此事件目前只有標題與來源紀錄，尚無可用摘要。"))}</p>
    <div class="news-meta"><span>${escapeHtml(sourceName)}</span><span>${sourceCount === null ? "獨立來源數未提供" : `${sourceCount} 個獨立來源`}</span><span>${evidenceCount === null ? "證據詳見內文" : `${evidenceCount} 份證據`}</span></div>
    ${eventTimeMarkup(event)}
    ${eventScopeMarkup(event)}
    <div class="lead-actions">
      ${detailButton("event", event.id)}
      ${sourceUrl ? `<a class="secondary-action" href="${escapeHtml(sourceUrl)}" target="_blank" rel="noopener noreferrer">查看代表來源 ↗</a>` : ""}
    </div>`;
  setBusy(elements.lead, false);
}

function renderLiveEvents() {
  const highlights = briefHighlights(state.briefEnvelope);
  const events = state.eventsEnvelope?.data || [];
  const visible = highlights.slice(1, 6).map((highlight) => events.find((event) => event.id === highlight.id) || highlight);

  if (!visible.length) {
    const definition = PRESENTATION_DEFINITIONS[state.presentation];
    const title = state.briefError ? "摘要目前無法讀取" : `${definition.label}視角尚無後續事件`;
    const detail = state.presentation === "global"
      ? "本期可能只有一筆合格事件，或採集器尚未完成下一輪。"
      : "沒有合格內容時不會改用其他地區事件填補。";
    elements.liveEvents.innerHTML = `<li class="empty-state"><strong>${escapeHtml(title)}</strong><span>${escapeHtml(detail)}</span></li>`;
    setBusy(elements.liveEvents, false);
    return;
  }

  elements.liveEvents.innerHTML = visible
    .map((event) => {
      const updatedAt = event.last_updated_at || event.occurred_at;
      return `
        <li class="live-item">
          <time datetime="${escapeHtml(updatedAt || "")}" title="${event.last_updated_at ? "更新" : "事件"} ${escapeHtml(formatDateTime(updatedAt))}"><span>${escapeHtml(formatMonthDay(updatedAt))}</span><span>${escapeHtml(formatClock(updatedAt))}</span></time>
          <button type="button" data-detail-type="event" data-detail-id="${escapeHtml(event.id)}">
            <h3>${escapeHtml(cleanText(event.title, "未命名事件"))}</h3>
            <p>${escapeHtml(domainLabel(event.primary_domain))} · ${escapeHtml(verificationLabel(event.verification_status))}</p>
          </button>
        </li>`;
    })
    .join("");
  setBusy(elements.liveEvents, false);
}

function storyFallbackSummary(story) {
  const documents = Number(story.document_count || 0);
  const sources = Number(story.independent_source_count || 0);
  if (!documents && !sources) return "開啟報導查看來源與聚類內容。";
  return `目前聚合 ${documents} 份文件、${sources} 個獨立來源；開啟可查看原始證據。`;
}

function renderLatestStories() {
  document.querySelector("#latest-heading").textContent = state.presentation === "global" ? "最新新聞" : "地區相關報導";
  document.querySelector("#latest-scope-note").textContent = state.presentation === "global"
    ? "依報導更新時間排序。" : "僅列出與本地區事件關聯的報導，不代表所有地區新聞。";
  if (state.storiesError) {
    elements.latestStories.innerHTML = `<div class="error-state"><strong>報導目前無法讀取</strong><span>${escapeHtml(state.storiesError)}</span></div>`;
    setBusy(elements.latestStories, false);
    return;
  }
  const stories = (state.storiesEnvelope?.data || []).slice(0, 6);
  if (!stories.length) {
    elements.latestStories.innerHTML = `<div class="empty-state"><strong>尚無最新報導</strong><span>這不是「沒有新聞」；可能是採集器尚未完成或目前沒有可聚類文件。</span></div>`;
    setBusy(elements.latestStories, false);
    return;
  }

  elements.latestStories.innerHTML = stories
    .map((story, index) => {
      const visual = index < 3 ? renderVisual(story.representative_media, {
        title: story.canonical_title,
        variant: "stream"
      }) : "";
      return `
      <article class="story-row ${visual ? "story-row--visual" : ""}">
        <div class="story-row__folio">
          ${newsTime(story.last_seen_at, "追蹤更新")}
          ${story.published_at ? newsTime(story.published_at, "發布") : ""}
        </div>
        ${visual}
        <button type="button" data-detail-type="story" data-detail-id="${escapeHtml(story.id)}">
          <h3>${escapeHtml(cleanText(story.canonical_title, "未命名報導"))}</h3>
          <p class="story-row__summary">${escapeHtml(cleanText(story.summary, storyFallbackSummary(story)))}</p>
        </button>
        <p class="story-row__source">${escapeHtml(story.representative_publisher || story.representative_source || "來源詳見原始證據")}</p>
        <div class="story-row__evidence">
          <strong>${escapeHtml(story.status === "active" ? "持續追蹤" : story.status === "emerging" ? "新出現" : cleanText(story.status, "狀態未提供"))}</strong>
          <span>${escapeHtml(verificationLabel(story.verification_status))}</span>
          <span>${Number(story.document_count || 0)} 份文件 · ${Number(story.independent_source_count || 0)} 個獨立來源</span>
        </div>
      </article>`;
    })
    .join("");
  setBusy(elements.latestStories, false);
}

function renderDomains() {
  if (!elements.domainOverview) return;
  elements.domainOverview.innerHTML = domainIds().map((domain) => {
    const definition = domainDefinition(domain) || {};
    const result = state.domains[domain];
    const info = domainFreshnessObject(domain);
    const freshnessStatus = info?.freshness?.status || info?.status || "unknown";
    const coverageStatus = info?.coverage?.status;
    const combinedState = coverageStatus === "partial" ? "partial" : freshnessStatus;
    const status = coverageStatus === "partial"
      ? `${statusLabel(freshnessStatus)}／部分來源`
      : statusLabel(freshnessStatus);
    const events = (result?.envelope?.data || []).slice(0, 2);
    const body = result?.error
      ? `<div class="domain-entry__empty"><strong>暫時無法讀取</strong><span>${escapeHtml(result.error)}</span></div>`
      : events.length
        ? `<ol class="domain-entry__signals">${events.map((event) => {
            const time = event.last_updated_at || event.occurred_at;
            return `<li><time datetime="${escapeHtml(time || "")}" title="${escapeHtml(formatDateTime(time))}">${escapeHtml(formatMonthDay(time))}</time><span>${escapeHtml(cleanText(event.title, "未命名事件"))}</span></li>`;
          }).join("")}</ol>`
        : `<div class="domain-entry__empty"><strong>目前沒有事件進入本期</strong><span>這不代表此領域沒有新聞。</span></div>`;

    return `
      <article class="domain-entry" data-domain="${escapeHtml(domain)}">
        <div class="domain-entry__bearing" aria-hidden="true"><span>${escapeHtml(DOMAIN_CODES[domain] || domain.slice(0, 3).toUpperCase())}</span><i></i></div>
        <header>
          <div><p>${escapeHtml(cleanText(definition.label_en, domain))}</p><h3>${escapeHtml(domainLabel(domain))}</h3></div>
          <span class="status-word" data-state="${escapeHtml(combinedState)}">${escapeHtml(status)}</span>
        </header>
        <p class="domain-entry__description">${escapeHtml(cleanText(definition.description, "開啟版面查看最新事件、來源與資料限制。"))}</p>
        ${body}
        <a class="domain-entry__link" href="${escapeHtml(buildDomainUrl(domain, state.scope))}"><span>進入${escapeHtml(domainLabel(domain))}版</span><span aria-hidden="true">↗</span></a>
      </article>`;
  }).join("");
  setBusy(elements.domainOverview, false);
}

function domainFreshnessObject(domain) {
  const domains = state.freshnessEnvelope?.data?.domains || {};
  return domains[domain] || null;
}

function renderFreshness() {
  const envelope = envelopeFallback();
  const globalStatus = envelope.freshness?.status || "unknown";
  const coverage = envelope.coverage || {};
  const generatedAt = state.briefEnvelope?.data?.generated_at || envelope.generated_at;
  const coverageLabel = coverage.status === "partial" ? "覆蓋不完整" : statusLabel(coverage.status);

  document.querySelector("#edition-line").textContent = `本地情報版 · ${formatDateTime(generatedAt)}`;
  document.querySelector("#footer-updated").textContent = `資料產生時間 ${formatDateTime(generatedAt)}`;
  document.querySelector("#coverage-summary").textContent = coverage.expected_sources
    ? `${Number(coverage.successful_sources || 0)} / ${Number(coverage.expected_sources)} 個啟用來源成功；${coverageLabel}，整體資料${statusLabel(globalStatus)}。`
    : `資料${statusLabel(globalStatus)}；來源覆蓋數尚未提供。`;

  for (const mark of document.querySelectorAll("[data-state-mark]")) {
    mark.dataset.state = coverage.status === "partial" ? "partial" : globalStatus;
  }
  for (const label of document.querySelectorAll("[data-status-label]")) {
    label.textContent = `${coverage.status === "partial" ? "資料部分可用" : `資料${statusLabel(globalStatus)}`}${coverage.status === "partial" && globalStatus === "stale" ? " · 已逾更新門檻" : ""}`;
  }

  const rows = domainIds().map((domain) => {
    const info = domainFreshnessObject(domain);
    const freshnessStatus = info?.freshness?.status || info?.status || "unknown";
    const coverageStatus = info?.coverage?.status;
    const combinedState = coverageStatus === "partial" ? "partial" : freshnessStatus;
    const text = coverageStatus === "partial"
      ? `${statusLabel(freshnessStatus)}／部分來源`
      : statusLabel(freshnessStatus);
    return `<div class="freshness-row"><span>${escapeHtml(domainLabel(domain))}</span><span class="status-word" data-state="${escapeHtml(combinedState)}">${escapeHtml(text)}</span></div>`;
  });

  document.querySelector("#freshness-matrix").innerHTML = rows.join("");
}

function renderBriefMeta() {
  const brief = state.briefEnvelope?.data;
  document.querySelector("#event-count").textContent = Number.isFinite(Number(brief?.event_count)) ? Number(brief.event_count) : "—";
  document.querySelector("#source-count").textContent = brief?.source_health
    ? `${Number(brief.source_health.usable || 0)} / ${Number(brief.source_health.total || 0)} 個已登錄來源可用`
    : "來源可用數尚未提供";
}

function renderPresentationControls() {
  document.querySelector("#news-scope-controls").innerHTML = renderScopeControls(state.scope, state.domainRegistry);
  const definition = PRESENTATION_DEFINITIONS[state.presentation];
  const selection = state.briefEnvelope?.data?.selection;
  const gaps = coverageGapMessages(selection, state.presentation);
  const selected = Number(selection?.selected_count || 0);

  for (const input of elements.presentationFieldset?.querySelectorAll('input[name="presentation"]') || []) {
    input.checked = input.value === state.presentation;
  }
  if (elements.presentationFieldset) elements.presentationFieldset.disabled = false;
  elements.presentationDescription.textContent = `目前顯示：${definition.label} · ${state.scope.region_match === "direct" ? "當地" : "相關"}新聞 · ${state.scope.domain_match === "primary" ? "主要領域" : "含次分類"}${state.scope.country ? ` · ${state.scope.country}` : ""}。來源狀態為全域／領域統計。`;

  if (state.briefLoading) {
    elements.presentationStatus.dataset.state = "loading";
    elements.presentationStatus.textContent = `正在讀取${definition.label}視角…`;
    return;
  }
  if (state.briefError) {
    elements.presentationStatus.dataset.state = "error";
    elements.presentationStatus.textContent = `${definition.label}摘要讀取失敗；未沿用其他視角內容。`;
    return;
  }
  if (gaps.length) {
    elements.presentationStatus.dataset.state = "gap";
    elements.presentationStatus.textContent = gaps.join(" ");
    return;
  }
  elements.presentationStatus.dataset.state = "ready";
  elements.presentationStatus.textContent = `${definition.label} · ${selected} 則摘要事件`;
}

function renderStatusDialog() {
  const envelope = envelopeFallback();
  const freshness = envelope.freshness || {};
  const coverage = envelope.coverage || {};
  const warnings = envelope.warnings || [];
  const globalStatus = coverage.status === "partial" ? "partial" : freshness.status || "unknown";

  const domainRows = Object.keys(DOMAIN_LABELS)
    .map((domain) => {
      const info = domainFreshnessObject(domain);
      const freshState = info?.freshness?.status || info?.status || "unknown";
      const coverageState = info?.coverage?.status || "unknown";
      const dataAsOf = info?.freshness?.data_as_of || info?.data_as_of;
      return `
        <div class="status-domain-row">
          <strong>${escapeHtml(domainLabel(domain))}</strong>
          <span>新鮮度：${escapeHtml(statusLabel(freshState))} · 覆蓋：${escapeHtml(statusLabel(coverageState))}${dataAsOf ? ` · 資料時間 ${escapeHtml(formatDateTime(dataAsOf))}` : ""}</span>
        </div>`;
    })
    .join("");

  const warningRows = warnings.length
    ? warnings.map((warning) => `
        <div class="warning-row">
          <strong>${escapeHtml(cleanText(warning.source_id, warning.code || "來源警告"))}</strong>
          <code>${escapeHtml(truncate(warning.message, 300))}</code>
        </div>`).join("")
    : `<p class="muted">後端目前沒有回報來源警告。</p>`;

  const clientErrors = state.errors.length
    ? `<section class="status-section"><h3>本頁讀取問題</h3>${state.errors.map((item) => `<div class="warning-row"><strong>${escapeHtml(item.scope)}</strong><code>${escapeHtml(item.message)}</code></div>`).join("")}</section>`
    : "";
  const presentation = PRESENTATION_DEFINITIONS[state.presentation];
  const selection = state.briefEnvelope?.data?.selection;
  const selectionGaps = coverageGapMessages(selection, state.presentation);
  const selectionStatus = state.briefError
    ? "此視角讀取失敗；頁面沒有沿用其他視角內容。"
    : selectionGaps.length
      ? selectionGaps.join(" ")
      : `已選出 ${Number(selection?.selected_count || 0)} / ${Number(selection?.requested_count || 0)} 筆合格事件。`;

  elements.statusContent.innerHTML = `
    <div class="status-overview">
      <div><span>整體狀態</span><strong class="status-word" data-state="${escapeHtml(globalStatus)}">${escapeHtml(statusLabel(globalStatus))}</strong></div>
      <div><span>啟用來源成功</span><strong>${Number(coverage.successful_sources || 0)} / ${Number(coverage.expected_sources || 0)}</strong></div>
      <div><span>資料截至</span><strong>${escapeHtml(formatDateTime(freshness.data_as_of || freshness.as_of))}</strong></div>
    </div>
    <section class="status-section">
      <h3>領域狀態</h3>
      ${domainRows}
    </section>
    <section class="status-section">
      <h3>已知來源缺口</h3>
      ${warningRows}
    </section>
    <section class="status-section">
      <h3>摘要視角</h3>
      <div class="status-domain-row"><strong>${escapeHtml(presentation.label)}</strong><span>${escapeHtml(selectionStatus)}</span></div>
    </section>
    ${clientErrors}
    <section class="status-section">
      <h3>閱讀原則</h3>
      <div class="status-domain-row"><strong>Partial 不等於完整</strong><span>部分來源可用時，頁面仍會呈現已有資料，但不會宣稱已覆蓋全貌。</span></div>
      <div class="status-domain-row"><strong>Stale 不等於即時</strong><span>超過領域更新門檻的資料會保留供閱讀，同時標示已逾更新門檻。</span></div>
      <div class="status-domain-row"><strong>來源數不是分數</strong><span>來源與證據數只描述可查證範圍，不代表事件一定更重要。</span></div>
    </section>`;
}

function detailFact(label, value) {
  return `<div class="detail-fact"><span>${escapeHtml(label)}</span><strong>${escapeHtml(cleanText(value, "未提供"))}</strong></div>`;
}

function renderEvidenceRecord(document) {
  const url = safeUrl(document.canonical_url);
  const publisher = document.publisher || document.source_name || document.source_id;
  const authority = document.authority_class === "official" ? "官方來源" : cleanText(document.authority_class, "來源類型未提供");
  return `
    <li class="evidence-record">
      <div class="evidence-record__meta">
        <span>${escapeHtml(authority)}</span><span>${escapeHtml(cleanText(publisher, "來源未提供"))}</span>
        <span>${escapeHtml(formatDateTime(document.published_at || document.observed_at))}</span>
      </div>
      <h4>${escapeHtml(cleanText(document.title, "未命名來源文件"))}</h4>
      ${document.summary ? `<p>${escapeHtml(truncate(document.summary, 360))}</p>` : ""}
      ${url ? `<a class="source-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">開啟原始來源 ↗</a>` : ""}
    </li>`;
}

function renderEventDetail(data) {
  const domain = data.primary_domain || data.domains?.[0]?.domain;
  const evidence = data.evidence || [];
  const sourceUrl = safeUrl(data.representative_url);
  elements.detailKicker.textContent = "事件與原始證據";
  elements.detailContent.removeAttribute("data-media-state");
  elements.detailContent.innerHTML = `
    <div class="detail-domain">
      <span class="domain-flag">${escapeHtml(domainLabel(domain))}</span>
      <span class="verification-label">${escapeHtml(verificationLabel(data.verification_status))}</span>
    </div>
    ${renderVisual(data.representative_media, { domain, title: data.title, variant: "detail" })}
    <h2 id="detail-title">${escapeHtml(cleanText(data.title, "未命名事件"))}</h2>
    <p class="detail-summary">${escapeHtml(cleanText(data.summary, "此事件目前沒有可用摘要。"))}</p>
    ${eventScopeMarkup(data)}
    <section class="detail-section" aria-labelledby="event-facts-heading">
      <h3 id="event-facts-heading">事件資訊</h3>
      <div class="detail-facts">
        ${detailFact(eventDateLabel(data, "發生／資料時間"), formatDateTime(data.occurred_at))}
        ${detailFact("最後更新", formatDateTime(data.last_updated_at))}
        ${detailFact("驗證狀態", verificationLabel(data.verification_status))}
        ${detailFact("事件等級", severityLabel(data.event_severity))}
        ${detailFact("地理範圍", data.location?.label || data.geo_scope)}
        ${detailFact("來源範圍", `${Number(data.independent_source_count || 0)} 個獨立來源／${Number(data.evidence_count || evidence.length)} 份證據`)}
      </div>
      ${sourceUrl ? `<a class="source-link" href="${escapeHtml(sourceUrl)}" target="_blank" rel="noopener noreferrer">開啟代表來源 ↗</a>` : ""}
    </section>
    <section class="detail-section" aria-labelledby="event-evidence-heading">
      <h3 id="event-evidence-heading">原始證據</h3>
      ${evidence.length ? `<ul class="evidence-list">${evidence.map(renderEvidenceRecord).join("")}</ul>` : `<div class="empty-state"><strong>沒有可顯示的來源文件</strong><span>事件紀錄存在，但此 response 未附證據內容。</span></div>`}
    </section>`;
}

function renderStoryDetail(data) {
  const documents = data.documents || [];
  const representative = documents.find((document) => document.is_representative) || documents[0];
  const domain = representative?.domains?.[0]?.domain;
  const summary = data.summary || representative?.summary;
  elements.detailKicker.textContent = "報導與原始來源";
  elements.detailContent.removeAttribute("data-media-state");
  elements.detailContent.innerHTML = `
    <div class="detail-domain">
      <span class="domain-flag">${escapeHtml(domainLabel(domain))}</span>
      <span class="verification-label">聚類報導 · ${escapeHtml(data.status === "active" ? "持續追蹤" : data.status === "emerging" ? "新出現" : cleanText(data.status, "狀態未提供"))}</span>
    </div>
    ${renderVisual(data.representative_media || representative?.representative_media, { domain, title: data.canonical_title, variant: "detail" })}
    <h2 id="detail-title">${escapeHtml(cleanText(data.canonical_title, "未命名報導"))}</h2>
    <p class="detail-summary">${escapeHtml(cleanText(summary, storyFallbackSummary(data)))}</p>
    <section class="detail-section" aria-labelledby="story-facts-heading">
      <h3 id="story-facts-heading">報導資訊</h3>
      <div class="detail-facts">
        ${detailFact("首次出現", formatDateTime(data.first_seen_at))}
        ${detailFact("最後更新", formatDateTime(data.last_seen_at))}
        ${detailFact("來源文件", `${Number(data.document_count || documents.length)} 份`)}
        ${detailFact("獨立來源", `${Number(data.independent_source_count || 0)} 個`)}
        ${detailFact("聚類方法", data.cluster_method)}
        ${detailFact("聚類版本", data.cluster_version)}
      </div>
    </section>
    <section class="detail-section" aria-labelledby="story-evidence-heading">
      <h3 id="story-evidence-heading">此報導包含的來源</h3>
      ${documents.length ? `<ul class="evidence-list">${documents.map(renderEvidenceRecord).join("")}</ul>` : `<div class="empty-state"><strong>沒有可顯示的來源文件</strong><span>報導紀錄存在，但此 response 未附文件內容。</span></div>`}
    </section>`;
}

async function openDetail(type, id) {
  if (!id || !["event", "story"].includes(type)) return;
  const request = ++detailRequest;
  if (elements.searchDialog.open) elements.searchDialog.close();
  elements.detailKicker.textContent = "原始證據";
  elements.detailContent.innerHTML = `<h2 id="detail-title">正在載入詳情…</h2><div class="loading-block" style="min-height: 280px; margin-top: 25px"></div>`;
  if (!elements.detailDialog.open) elements.detailDialog.showModal();

  try {
    const endpoint = type === "event" ? "/api/v1/events/" : "/api/v1/stories/";
    const envelope = await api(`${endpoint}${encodeURIComponent(id)}`);
    if (request !== detailRequest) return;
    if (type === "event") renderEventDetail(envelope.data);
    else renderStoryDetail(envelope.data);
  } catch (error) {
    if (request !== detailRequest) return;
    elements.detailContent.innerHTML = `
      <div class="dialog-error">
        <h2 id="detail-title">目前無法讀取詳情</h2>
        <p>${escapeHtml(cleanText(error?.message, "未知錯誤"))}</p>
      </div>`;
  }
}

function renderSearchGroup(title, items, renderItem) {
  if (!items.length) return "";
  return `<section class="result-group"><h3>${escapeHtml(title)} · ${items.length}</h3>${items.map(renderItem).join("")}</section>`;
}

function renderSearchResults(data, query, companies = [], failures = []) {
  const events = data.events || [];
  const stories = data.stories || [];
  const documents = data.documents || [];
  const count = events.length + stories.length + documents.length + companies.length;
  const warning = failures.map((label) => `<p class="error-state">${escapeHtml(label)}。${count ? "其他結果仍可使用。" : "請稍後重試。"}</p>`).join("");
  if (!count) {
    elements.searchResults.innerHTML = warning || `<div class="empty-state"><strong>找不到「${escapeHtml(query)}」</strong><span>可嘗試較短的主題、組織或地區名稱。</span></div>`;
    return;
  }

  elements.searchResults.innerHTML = `
    <p>全域搜尋 · 找到 ${count} 筆結果，不受頁面地區篩選限制。</p>${warning}
    ${renderSearchGroup("公司", companies, (company) => {
      const href = companyStockUrl(company);
      const listings = (company.securities || []).map((security) => `${security.exchange} ${security.ticker}`).join(" · ");
      const content = `<h3>${escapeHtml(company.canonical_name)}</h3><p>${escapeHtml(listings || "尚無可開啟的市場代號")}</p>`;
      return `<article class="search-result"><span class="search-result__type">公司</span>${href ? `<a href="${escapeHtml(href)}">${content}<span>查看公司情報</span></a>` : `<div>${content}</div>`}</article>`;
    })}
    ${renderSearchGroup("事件", events, (event) => `
      <article class="search-result">
        <span class="search-result__type">${escapeHtml(domainLabel(event.primary_domain))}</span>
        <button type="button" data-detail-type="event" data-detail-id="${escapeHtml(event.id)}">
          <h3>${escapeHtml(cleanText(event.title, "未命名事件"))}</h3>
          <p>${escapeHtml(verificationLabel(event.verification_status))} · ${escapeHtml(formatDateTime(event.last_updated_at))}</p>
        </button>
      </article>`)}
    ${renderSearchGroup("報導", stories, (story) => `
      <article class="search-result">
        <span class="search-result__type">REPORT</span>
        <button type="button" data-detail-type="story" data-detail-id="${escapeHtml(story.id)}">
          <h3>${escapeHtml(cleanText(story.canonical_title, "未命名報導"))}</h3>
          <p>${Number(story.document_count || 0)} 份文件 · ${escapeHtml(formatDateTime(story.last_seen_at))}</p>
        </button>
      </article>`)}
    ${renderSearchGroup("來源文件", documents, (document) => {
      const url = safeUrl(document.canonical_url);
      const content = `<h3>${escapeHtml(cleanText(document.title, "未命名來源文件"))}</h3><p>${escapeHtml(cleanText(document.source_attribution || document.source_name || document.publisher, "來源未提供"))} · ${escapeHtml(formatDateTime(document.published_at))}</p>`;
      return `<article class="search-result"><span class="search-result__type">SOURCE</span>${url ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${content}</a>` : `<div>${content}</div>`}</article>`;
    })}`;
}

function cancelSearch() {
  searchRequest++;
  if (searchController) {
    searchController.abort();
    searchController = undefined;
    elements.searchResults.replaceChildren();
    setBusy(elements.searchResults, false);
  }
}

async function submitSearch(event) {
  event.preventDefault();
  cancelSearch();
  const request = searchRequest;
  const query = cleanText(elements.searchInput.value);
  if (query.length < 2) return;
  searchController = new AbortController();
  const { signal } = searchController;
  setBusy(elements.searchResults, true);
  elements.searchResults.innerHTML = `<div class="loading-block" style="min-height: 180px"></div>`;
  const results = await Promise.allSettled([
    api(`/api/v1/search?q=${encodeURIComponent(query)}&limit=20`, signal, 26000),
    api(`/api/v1/companies?q=${encodeURIComponent(query)}&limit=8`, signal, 26000)
  ]);
  if (request !== searchRequest) return;
  searchController = undefined;
  setBusy(elements.searchResults, false);
  renderSearchResults(results[0].status === "fulfilled" ? results[0].value.data : {}, query,
    results[1].status === "fulfilled" ? results[1].value.data : [],
    results.flatMap((result, index) => {
      if (result.status !== "rejected") return [];
      const type = index === 0 ? "情報搜尋" : "公司搜尋";
      const error = result.reason;
      const detail = error?.name === "TimeoutError" || /^504 /.test(error?.message) ? "逾時"
        : /^503 /.test(error?.message) ? "暫時無法受理" : "目前無法讀取";
      return [type + detail];
    }));
}

function openSearch() {
  if (elements.statusDialog.open) elements.statusDialog.close();
  if (!elements.searchDialog.open) elements.searchDialog.showModal();
  window.setTimeout(() => elements.searchInput.focus(), 0);
}

function openStatus() {
  renderStatusDialog();
  if (elements.searchDialog.open) elements.searchDialog.close();
  if (!elements.statusDialog.open) elements.statusDialog.showModal();
}

function wireInteractions() {
  document.addEventListener("click", (event) => {
    const detail = event.target.closest("[data-detail-type][data-detail-id]");
    if (detail) {
      openDetail(detail.dataset.detailType, detail.dataset.detailId);
      return;
    }

    if (event.target.closest("[data-open-search]")) {
      openSearch();
      return;
    }

    if (event.target.closest("[data-open-status]")) {
      openStatus();
      return;
    }

    const close = event.target.closest("[data-close-dialog]");
    if (close) close.closest("dialog")?.close();
  });

  for (const dialog of document.querySelectorAll("dialog")) {
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close();
    });
  }

  document.addEventListener("keydown", (event) => {
    const target = event.target;
    const isTyping = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target?.isContentEditable;
    if (event.key === "/" && !isTyping && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      openSearch();
    }
  });

  elements.searchForm.addEventListener("submit", submitSearch);
  elements.searchDialog.addEventListener("close", cancelSearch);
  elements.presentationFieldset?.addEventListener("change", (event) => {
    const input = event.target.closest('input[name="presentation"]');
    if (input) refreshBrief(input.value);
  });
  document.querySelector("#news-scope-controls").addEventListener("change", event => {
    if (["country", "region_match", "domain_match", "domain"].includes(event.target.name)) void refreshBrief({ ...state.scope, [event.target.name]: event.target.value });
  });
  window.addEventListener("popstate", () => void refreshBrief(homeScopeFromSearch(window.location.search), false));
}

function updatePresentationUrl(presentation, push = false) {
  const path = withNewsScope(`${window.location.pathname}${window.location.search}${window.location.hash}`, presentation);
  const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (path !== current) window.history[push ? "pushState" : "replaceState"]({}, "", path);
}

async function refreshBrief(value, push = true) {
  detailRequest += 1;
  if (elements.detailDialog.open) elements.detailDialog.close();
  const scope = normalizeNewsScope(typeof value === "string" ? { ...state.scope, presentation: value } : value);
  state.scope = scope;
  state.presentation = scope.presentation;
  state.briefEnvelope = null;
  state.briefError = null;
  state.briefLoading = true;
  updatePresentationUrl(scope, push);
  await loadHome();
}

let feedRequest = 0;
async function loadMarketFeed() {
  const current = ++feedRequest;
  feedController?.abort();
  const section = document.querySelector("#market-headlines");
  section.hidden = Boolean(state.scope.country || state.scope.domain) ||
    !["global","taiwan_focus","us_focus","taiwan_us_focus"].includes(state.presentation);
  if (section.hidden) return;
  feedController = new AbortController();
  const select = document.querySelector("#market-feed");
  const container = document.querySelector("#market-feed-items");
  container.textContent = "正在讀取來源…";
  try {
    const envelope = await api("/api/v1/documents?source="+encodeURIComponent(select.value)+"&limit=8", feedController.signal);
    if (current !== feedRequest) return;
    const items = envelope.data || [];
    container.innerHTML = items.map(doc => {
      const link = safeUrl(doc.canonical_url);
      const title = escapeHtml(doc.title);
      const source = escapeHtml(doc.publisher || doc.source_attribution || doc.source_id);
      return '<article><h3>'+(link ? '<a href="'+escapeHtml(link)+'" target="_blank" rel="noopener noreferrer">'+title+'</a>' : title)+
        '</h3><p>'+source+' · '+newsTime(doc.published_at,"發布")+'</p></article>';
    }).join("") || "此來源目前沒有可讀文件。";
  } catch (error) {
    if (current === feedRequest) container.textContent = "來源讀取失敗："+cleanText(error.message,"未知錯誤");
  }
}
document.querySelector("#market-feed").addEventListener("change",loadMarketFeed);

async function loadTracking(signal) {
  const node = document.getElementById("daily-desk");
  if (!node) return;
  try {
    const daily = (await api("/api/v1/newsroom", signal)).data.daily;
    if (signal.aborted) return;
    if (!daily) throw new Error("daily");
    const date = value => new Date(value).toLocaleString("zh-TW", {timeZone:"Asia/Taipei",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
    const report = item => `<p><b>${escapeHtml(item.stage)}</b>
      <a target="_blank" rel="noopener noreferrer" href="${escapeHtml(safeUrl(item.representative_url) || "#")}">${escapeHtml(item.title)}</a>
      <small>${escapeHtml(item.source_attribution || item.representative_source)} · ${item.published_at ? "" : "收錄 "}${date(item.published_at || item.seen)}</small></p>`;
    const group = (title, topics) => `<div><h3>${title}</h3>${topics.map(t => `<details>
      <summary><b>${escapeHtml(t.name)}</b> ${t.gaps.length || t.limited ? "查核受限" : t.reports.length ? date(t.reports[0].published_at || t.reports[0].seen) : "未取得"}</summary>
      ${t.reports.map(report).join("") || "近 31 天無符合條件的資料"}${escapeHtml(t.gaps.join("、"))}</details>`).join("")}</div>`;
    node.innerHTML = `<h2>每日情報 <small>台北 ${date(daily.at)} 核對 · 各列最近三筆</small></h2>
      <div class="daily-grid">${group("公司公告", daily.topics.filter(t => t.kind === "company"))}
      ${group("政策動態", daily.topics.filter(t => t.kind === "policy"))}
      <div><h3>晨報回看</h3>${daily.archive.map(a => `<details><summary>${date(a.at)} 出刊</summary>
      ${a.reports.map(report).join("") || "無符合條件的稿件"}${a.gaps.length ? "查核受限 " + escapeHtml(a.gaps.join("、")) : ""}</details>`).join("") || "每日 07:30 起出刊"}</div></div>`;
  } catch { if (signal.aborted) return; node.textContent = "每日情報暫時無法讀取，其他新聞仍可瀏覽。"; }
  node.hidden = false;
}

async function loadHome() {
  const feed = document.querySelector("#market-feed");
  if (state.presentation === "us_focus" && ["cna-finance","tpex-material-info","twse-material-info"].includes(feed.value)) feed.value="fed-board-press";
  if (state.presentation === "taiwan_focus") feed.value="cna-finance";
  void loadMarketFeed();
  const request = ++homeRequest;
  homeController?.abort();
  homeController = new AbortController();
  const { signal } = homeController;
  void loadTracking(signal);
  const scope = { ...state.scope };
  state.briefLoading = true;
  state.briefEnvelope = state.eventsEnvelope = state.storiesEnvelope = null;
  state.freshnessEnvelope = null;
  state.briefError = state.storiesError = null;
  state.domains = {};
  state.errors = [];
  updatePresentationUrl(scope);
  preserveNavigation(scope);
  renderPresentationControls();
  renderBriefMeta();
  for (const element of [elements.lead, elements.liveEvents, elements.latestStories, elements.domainOverview]) {
    element.innerHTML = element === elements.liveEvents ? '<li class="loading-row">載入中…</li>' : '<div class="loading-story">載入中…</div>';
    setBusy(element, true);
  }
  const requests = [
    ["本期摘要", buildBriefPath(scope), (value) => { state.briefEnvelope = value; }],
    ["最新事件", buildEventsPath({ ...scope, limit: 12 }), (value) => { state.eventsEnvelope = value; }],
    ["最新報導", buildStoriesPath(scope), (value) => { state.storiesEnvelope = value; }],
    ["資料狀態", "/api/v1/freshness", (value) => { state.freshnessEnvelope = value; }],
    ["領域註冊表", "/api/v1/domains", (value) => { state.domainRegistry = Array.isArray(value.data) ? value.data : []; }]
  ];

  // Reveal independent sections as they arrive. A slow source or domain
  // should not keep the entire front page in its initial loading state.
  const reads = requests.map(async ([label, path, assign]) => {
    try {
      const envelope = await api(path, signal);
      if (request !== homeRequest) return;
      assign(envelope);
    } catch (error) {
      if (request !== homeRequest) return;
      if (label === "本期摘要") state.briefError = cleanText(error?.message, "未知錯誤");
      if (label === "最新報導") state.storiesError = cleanText(error?.message, "未知錯誤");
      recordError(label, error);
    }
    if (label === "本期摘要") {
      state.briefLoading = false;
      renderBriefMeta();
      renderPresentationControls();
    }
    if (label === "本期摘要" || (label === "最新事件" && state.briefEnvelope && state.eventsEnvelope)) {
      renderLead();
      renderLiveEvents();
    }
    if (label === "最新報導") renderLatestStories();
    if (label === "資料狀態" || label === "本期摘要") renderFreshness();
    if (label === "領域註冊表") renderPresentationControls();
  });
  await Promise.all(reads);
  if (request !== homeRequest) return;
  renderFreshness();
  renderStatusDialog();
  const domains = domainIds();
  const domainResults = await Promise.allSettled(
    domains.map(domain => api(buildEventsPath({ ...scope, domain, limit: 2 }), signal))
  );
  if (request !== homeRequest) return;
  domains.forEach((domain, index) => {
    const result = domainResults[index];
    if (result.status === "fulfilled") state.domains[domain] = { envelope: result.value };
    else {
      state.domains[domain] = { error: cleanText(result.reason?.message, "未知錯誤") };
      recordError(`${domainLabel(domain)}版`, result.reason);
    }
  });

  renderDomains();
  renderStatusDialog();
}

wireInteractions();
const requestedPanel = new URLSearchParams(window.location.search).get("panel");
if (requestedPanel === "search") openSearch();
if (requestedPanel === "data") openStatus();
renderPresentationControls();
document.addEventListener("error", (event) => {
  collapseFailedVisual(event.target);
}, true);
document.addEventListener("load", (event) => {
  markVisualLoaded(event.target);
}, true);
loadHome().catch((error) => {
  recordError("首頁", error);
  elements.lead.innerHTML = `<div class="error-state"><strong>首頁資料目前無法讀取</strong><span>${escapeHtml(cleanText(error?.message, "未知錯誤"))}</span></div>`;
  setBusy(elements.lead, false);
  renderStatusDialog();
});
