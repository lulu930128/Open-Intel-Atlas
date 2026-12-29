import { historyAssessment, runIssue } from "./atlasRecovery.js";
import { readerEventGate, unpack } from "./documents/readerIndex.js";
import { applyEffectiveMediaPolicy, projectMedia, projectRecordMedia } from "./documents/media.js";
import { APP_NAME, APP_VERSION } from "./config.js";
import { DOMAIN_DEFINITIONS, DOMAIN_IDS } from "./atlasDomains.js";
import { ApiError, CapabilityError, CONSUMER_CONTRACT_VERSION } from "./contracts/consumer.js";
import { queryState, usesReadWorker } from "./atlasQueryState.js";

export { ApiError };
export { queryState } from "./atlasQueryState.js";

const SEVERITIES = new Set(["low", "medium", "high", "critical"]);
const LIFECYCLES = new Set(["emerging", "ongoing", "resolved", "superseded", "cancelled"]);
const VERIFICATION_STATES = new Set([
  "unverified",
  "single_source",
  "multi_source",
  "primary_source_confirmed",
  "official_confirmed",
  "disputed",
  "corrected",
  "retracted"
]);

export async function handleV1Api(request, response, requestUrl, context) {
  const { pathname } = requestUrl;
  if (!pathname.startsWith("/api/v1")) return false;

  const watch = /^\/api\/v1\/watches(?:\/([a-f0-9-]{36}))?$/.exec(pathname);
  const detail = /^\/api\/v1\/timeline\/([^/]+)$/.exec(pathname);
  const readerPost=request.method==="POST" && pathname==="/api/v1/timeline";
  const mediaFailure = pathname === "/api/v1/media/failure";
  if (mediaFailure || watch || readerPost || ["watchId","savedIds","excludeIds"].some(key=>requestUrl.searchParams.has(key))) {
    response.setHeader("Cache-Control","private, no-store");
    if (!isLoopbackRequest(request) || request.headers.origin || request.headers["x-atlas-personal"] !== "1"
        || !/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(request.headers.host || "")) {
      throw new ApiError(403,"personal_only","Private server access required");
    }
  }
  if (mediaFailure) {
    if (request.method !== "POST") throw new ApiError(405,"method_not_allowed","POST only");
    const chunks=[];
    let bytes=0, data;
    for await (const chunk of request) {
      if ((bytes+=chunk.length)>1024) throw new ApiError(413,"too_large","Invalid report");
      chunks.push(chunk);
    }
    try { data=JSON.parse(Buffer.concat(chunks).toString()); } catch {}
    if (requestUrl.search || !data || Object.keys(data).length!==3 ||
        ![data.documentId,data.mediaId,data.urlHash].every(x=>typeof x==="string") ||
        !/^doc:[a-z0-9_-]+:[a-f0-9]{24}$/.test(data.documentId) ||
        !data.mediaId.startsWith("media:"+data.documentId+":") ||
        !/^[a-f0-9]{64}$/.test(data.urlHash)) throw new ApiError(400,"invalid_report","Invalid media identity");
    return sendJson(response,await context.capabilities.reportMediaFailure(data));
  }
  if (readerPost) {
    if (requestUrl.searchParams.size) throw new ApiError(400,"duplicate_filter","Use JSON only");
    const chunks=[];
    let size=0;
    for await (const chunk of request) {
      if ((size+=chunk.length)>2097152) throw new ApiError(413,"too_large","Reader selection is too large");
      chunks.push(chunk);
    }
    let input;
    try { input=JSON.parse(Buffer.concat(chunks).toString()); }
    catch { throw new ApiError(400,"invalid_json","Expected JSON"); }
    if (input?.reader!==true) throw new ApiError(400,"invalid_filter","Reader required");
    return sendCollection(response,context,"timeline",input);
  }
  if (watch) {
    const method = request.method, id = watch[1];
    if (!id && method === "GET") return sendJson(response,context.capabilities.watches());
    if (id ? !["PUT","DELETE"].includes(method) : method !== "POST") throw new ApiError(405,"method_not_allowed","Invalid watch method");
    let body;
    if (method !== "DELETE") {
      const chunks = [];
      let size = 0;
      for await (const chunk of request) {
        if ((size += chunk.length) > 16384) throw new ApiError(413,"too_large","Watch is too large");
        chunks.push(chunk);
      }
      try { body = JSON.parse(Buffer.concat(chunks).toString()); }
      catch { throw new ApiError(400,"invalid_json","Expected JSON"); }
    }
    return sendJson(response,await context.capabilities.saveWatch({method,id,body}));
  }
  if (request.method === "GET" && (pathname === "/api/v1/topics" || pathname === "/api/v1/timeline" || detail)) {
    const input = Object.fromEntries(requestUrl.searchParams);
    if (Object.keys(input).length !== requestUrl.searchParams.size) throw new ApiError(400,"duplicate_filter","Repeated filter");
    if (detail) return sendCollection(response,context,"timelineDetail",{documentId:decodePathId(detail[1])});
    return sendCollection(response,context,pathname.slice(8),input);
  }

  if (request.method === "GET" && pathname.startsWith("/api/v1/macro/")) {
    const routes = { calendar: "macroCalendar", releases: "macroReleases", indicators: "macroIndicators", observations: "macroObservations" };
    const tail = pathname.slice("/api/v1/macro/".length);
    if (routes[tail]) return sendJson(response, context.capabilities[routes[tail]](Object.fromEntries(requestUrl.searchParams)));
    if (tail.startsWith("releases/")) return sendJson(response, context.capabilities.macroRelease({ release_id: decodePathId(tail.slice(9)) }));
  }

  if (request.method === "GET" && pathname === "/api/v1/health") {
    const stats = context.storageStats.read();
    return sendV1Json(response, {
      ok: true,
      name: APP_NAME,
      version: APP_VERSION,
      now: new Date().toISOString(),
      storage: publicStats(stats),
      event_loop_since_start: context.loopDelay(),
      ...(["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(request.socket?.remoteAddress) && context.readTimings
        ? { api_reads_since_start: context.readTimings.read(), search_readers:context.searchReader?.status?.() } : {}),
      collector: context.collector.status(),
      scheduler: context.scheduler.status()
    }, context);
  }

  if (request.method === "GET" && pathname === "/api/v1/profiles") {
    return sendJson(response, context.capabilities.profiles());
  }

  if (request.method === "GET" && pathname === "/api/v1/domains") {
    if (requestUrl.searchParams.has("profile")) {
      return sendJson(response, context.capabilities.domains({ profile: optional(requestUrl.searchParams.get("profile")) }));
    }
    return sendV1Json(response, { data: DOMAIN_DEFINITIONS }, context);
  }

  if (request.method === "GET" && pathname === "/api/v1/sources") {
    const domain = parseDomain(requestUrl.searchParams.get("domain"));
    if (requestUrl.searchParams.has("profile")) {
      return sendJson(response, context.capabilities.sourceStatus({
        domain,
        profile: optional(requestUrl.searchParams.get("profile"))
      }));
    }
    const sources = context.store.listSources();
    if (requestUrl.searchParams.get("quality")==="1") {
      sourceQuality(context.store.db,sources,context.config?.contentUsageContext||"unreviewed",new Date().toISOString());
    }
    return sendV1Json(response, {
      data: domain ? sources.filter((source) => source.domains.includes(domain)) : sources,
      collector: context.collector.status()
    }, context, 200, { domain }, queryState(context, {domain}, {includeDomains:false, allSources:sources}));
  }

  if (request.method === "GET" && pathname === "/api/v1/freshness") {
    const domain = parseDomain(requestUrl.searchParams.get("domain"));
    const state = queryState(context, { domain });
    return sendV1Json(response, { data: state }, context, 200, { domain }, state);
  }

  if (request.method === "GET" && pathname === "/api/v1/documents") {
    const filters = listFilters(requestUrl.searchParams, { document: true });
    const stream = enumValue(requestUrl.searchParams.get("stream"),
      new Set(["all", "finance", "technology", "politics", "life", "culture", "latest"]), "stream");
    if (stream) {
      filters.streamSources = context.registry.enabled.filter(source => source.documentType === "news"
        && (source.newsSection || ["publisher", "issuer_newsroom"].includes(source.sourceClass))
        && (stream === "all" || (source.newsSection || source.domains[0]) === stream)).map(source => source.id);
      filters.document_type = "news";
    }
    return sendCollection(response, context, "documents", filters);
  }

  const documentId = pathId(pathname, "/api/v1/documents/");
  if (request.method === "GET" && documentId !== null) {
    return sendResource(response, context.store.getDocument(documentId, true), "document", context);
  }

  if (request.method === "GET" && pathname === "/api/v1/stories") {
    const filters = eventFilters(requestUrl.searchParams);
    filters.status = optional(requestUrl.searchParams.get("status"));
    filters.presentation = optional(requestUrl.searchParams.get("presentation"));
    return sendCollection(response, context, "stories", filters);
  }

  const storyId = pathId(pathname, "/api/v1/stories/");
  if (request.method === "GET" && storyId !== null) {
    const profile = optional(requestUrl.searchParams.get("profile"));
    if (profile) return sendJson(response, context.capabilities.storyGet({ story_id: storyId, profile }));
    return sendResource(response, context.capabilities.storyWithRelations(storyId), "story", context);
  }

  if (request.method === "GET" && pathname === "/api/v1/events") {
    const filters = eventFilters(requestUrl.searchParams);
    filters.exchange = optional(requestUrl.searchParams.get("exchange"));
    filters.symbol = optional(requestUrl.searchParams.get("symbol"));
    if (requestUrl.searchParams.has("profile")) {
      return sendCollection(response, context, "latest", {
        ...filters,
        profile: optional(requestUrl.searchParams.get("profile"))
      });
    }
    return sendCollection(response, context, "events", filters);
  }

  if (request.method === "GET" && pathname === "/api/v1/company-disclosures") {
    return sendCollection(response, context, "companyDisclosures", {
      view: optional(requestUrl.searchParams.get("view")),
      exchange: optional(requestUrl.searchParams.get("exchange")), symbol: optional(requestUrl.searchParams.get("symbol")),
      markets: requestUrl.searchParams.getAll("market"), cursor: optional(requestUrl.searchParams.get("cursor")),
      limit: parseLimit(requestUrl.searchParams.get("limit"), 20), profile: optional(requestUrl.searchParams.get("profile"))
    });
  }

  const tracking=/^\/api\/v1\/company-tracking(?:\/(changes)|\/items\/(ct-[a-f0-9]{64}))?$/.exec(pathname);
  if (request.method==="GET" && tracking) {
    const kind=tracking[1]?"companyTrackingChanges":tracking[2]?"companyTrackingDetail":"companyTracking";
    const input={};
    for(const [key,value] of requestUrl.searchParams) {
      if(!["exchange","symbol","company_id","industry","as_of","cursor","limit","after_sequence","kind","state","profile"].includes(key)
          || Object.hasOwn(input,key) || !value) throw new ApiError(400,"invalid_scope","Invalid tracking input");
      input[key]=value;
    }
    if(tracking[2]) input.item_id=tracking[2];
    return sendCollection(response,context,kind,input);
  }

  if (request.method === "GET" && pathname === "/api/v1/company-intelligence") {
    return sendCollection(response, context, "companyIntelligence", {
      exchange: requestUrl.searchParams.get("exchange"), symbol: requestUrl.searchParams.get("symbol"),
      limit: parseLimit(requestUrl.searchParams.get("limit"), 10)
    });
  }

  if (request.method === "GET" && pathname === "/api/v1/company-news") {
    return sendCollection(response, context, "companyNewsLatest", {
      markets: requestUrl.searchParams.getAll("market"),
      cursor: optional(requestUrl.searchParams.get("cursor")),
      limit: parseLimit(requestUrl.searchParams.get("limit"), 20),
      profile: optional(requestUrl.searchParams.get("profile")) || "company_news_latest_v1"
    });
  }

  const eventId = pathId(pathname, "/api/v1/events/");
  if (request.method === "GET" && eventId !== null) {
    return sendResource(response, context.store.getEvent(eventId), "event", context);
  }

  if (request.method === "GET" && pathname === "/api/v1/companies") {
    return sendCollection(response, context, "companies", {
      market: optional(requestUrl.searchParams.get("market")),
      q: optional(requestUrl.searchParams.get("q")),
      cursor: optional(requestUrl.searchParams.get("cursor")),
      limit: parseLimit(requestUrl.searchParams.get("limit")),
      profile: "company_list_v1"
    });
  }

  const stockNewsMatch = pathname.match(/^\/api\/v1\/stocks\/([^/]+)\/([^/]+)\/news$/);
  if (request.method === "GET" && stockNewsMatch) {
    return sendJson(response, context.capabilities.companyNewsStock({
      exchange: decodePathId(stockNewsMatch[1]), symbol: decodePathId(stockNewsMatch[2]),
      limit: parseLimit(requestUrl.searchParams.get("limit"), 20),
      cursor: optional(requestUrl.searchParams.get("cursor")),
      profile: optional(requestUrl.searchParams.get("profile"))
    }));
  }

  const stockMatch = pathname.match(/^\/api\/v1\/stocks\/([^/]+)\/([^/]+)$/);
  if (request.method === "GET" && stockMatch) {
    return sendJson(response, context.capabilities.companySnapshot({
      exchange: decodePathId(stockMatch[1]),
      symbol: decodePathId(stockMatch[2]),
      limit: parseLimit(requestUrl.searchParams.get("limit"), 12)
    }));
  }

  const companyActionMatch = pathname.match(/^\/api\/v1\/companies\/([^/]+)\/(events|evidence|relations|snapshot)$/);
  if (request.method === "GET" && companyActionMatch) {
    const input = {
      entity_id: decodePathId(companyActionMatch[1]),
      limit: parseLimit(requestUrl.searchParams.get("limit"), 20),
      cursor: optional(requestUrl.searchParams.get("cursor")),
      story_cursor: optional(requestUrl.searchParams.get("story_cursor")),
      document_cursor: optional(requestUrl.searchParams.get("document_cursor"))
    };
    const action = companyActionMatch[2];
    const capability = {
      events: context.capabilities.companyEvents,
      evidence: context.capabilities.companyEvidence,
      relations: context.capabilities.companyRelations,
      snapshot: context.capabilities.companySnapshot
    }[action];
    return sendJson(response, capability(input));
  }

  const companyId = pathId(pathname, "/api/v1/companies/");
  if (request.method === "GET" && companyId !== null) {
    return sendJson(response, context.capabilities.companyProfile({ entity_id: companyId }));
  }

  if (request.method === "GET" && pathname === "/api/v1/entities") {
    return sendCollection(response, context, "entities", {
      q: optional(requestUrl.searchParams.get("q")),
      type: optional(requestUrl.searchParams.get("type")),
      limit: parseLimit(requestUrl.searchParams.get("limit"))
    });
  }

  const entityEventsMatch = pathname.match(/^\/api\/v1\/entities\/([^/]+)\/events$/);
  if (request.method === "GET" && entityEventsMatch) {
    const result = context.store.getEntityEvents(decodePathId(entityEventsMatch[1]), {
      limit: parseLimit(requestUrl.searchParams.get("limit"))
    });
    return sendResource(response, result, "entity", context);
  }

  const entityId = pathId(pathname, "/api/v1/entities/");
  if (request.method === "GET" && entityId !== null) {
    return sendResource(
      response,
      context.store.getEntity(entityId, { limit: parseLimit(requestUrl.searchParams.get("limit")) }),
      "entity",
      context
    );
  }

  if (request.method === "GET" && pathname === "/api/v1/search") {
    const query = optional(requestUrl.searchParams.get("q"));
    if (!query || query.length < 2) {
      throw new ApiError(400, "invalid_query", "q must contain at least 2 characters");
    }
    return sendCollection(response, context, requestUrl.searchParams.has("profile") ? "profileSearch" : "search", {
      q: query,
      limit: parseLimit(requestUrl.searchParams.get("limit"), 30),
      profile: optional(requestUrl.searchParams.get("profile"))
    });
  }

  if (request.method === "GET" && pathname === "/api/v1/newsroom") {
    if (requestUrl.searchParams.size) throw new ApiError(400, "invalid_query", "newsroom does not accept parameters");
    const edition = await context.editionReader?.read();
    return sendJson(response, edition ?? context.capabilities.newsroom());
  }

  if (request.method === "GET" && pathname === "/api/v1/brief") {
    const filters = eventFilters(requestUrl.searchParams);
    return sendCollection(response, context, "brief", {
      ...filters,
      limit: requestUrl.searchParams.has("limit") ? filters.limit : 12,
      presentation: optional(requestUrl.searchParams.get("presentation")) || "global",
      profile: optional(requestUrl.searchParams.get("profile")) || "brief_compact_v1"
    });
  }

  if (request.method === "GET" && pathname === "/api/v1/changes") {
    return sendJson(response, context.capabilities.changes({
      domain: parseDomain(requestUrl.searchParams.get("domain")),
      change_type: optional(requestUrl.searchParams.get("change_type")),
      exchange: optional(requestUrl.searchParams.get("exchange")),
      symbol: optional(requestUrl.searchParams.get("symbol")),
      order: optional(requestUrl.searchParams.get("order")),
      cursor: optional(requestUrl.searchParams.get("cursor")),
      limit: parseLimit(requestUrl.searchParams.get("limit")),
      profile: optional(requestUrl.searchParams.get("profile")) || "change_feed_v1"
    }));
  }

  if (request.method === "GET" && pathname === "/api/v1/collector") {
    return sendV1Json(response, {
      data: { collector: context.collector.status(), scheduler: context.scheduler.status() }
    }, context);
  }

  if (request.method === "POST" && pathname === "/api/v1/collect") {
    if (!isLoopbackRequest(request)) {
      throw new ApiError(403, "local_only", "Collector control is restricted to loopback clients");
    }
    const sourceId = optional(requestUrl.searchParams.get("source"));
    if (sourceId) {
      if (!context.registry.get(sourceId)) {
        throw new ApiError(404, "source_not_found", `Unknown source: ${sourceId}`);
      }
      if (context.scheduler.enabled) {
        return sendV1Json(response, { data: await context.scheduler.requestRun([sourceId]) }, context, 202);
      }
      const result = await context.collector.runSource(sourceId);
      return sendV1Json(
        response,
        { data: result },
        context,
        result.status === "failed" || result.status === "rate_limited" ? 502 : 200
      );
    }

    if (context.scheduler.enabled) {
      return sendV1Json(response, { data: await context.scheduler.requestRun() }, context, 202);
    }
    const result = await context.collector.runCycle();
    return sendV1Json(response, { data: result }, context, result.failed > 0 ? 207 : 200);
  }

  if (!["GET", "POST"].includes(request.method || "")) {
    throw new ApiError(405, "method_not_allowed", "Method not allowed");
  }
  throw new ApiError(404, "route_not_found", "API route not found");
}

export function handleApiError(response, error) {
  const { status, code, message } = publicApiError(error);
  if (code === "internal_error" && !(error instanceof ApiError)) console.error(error);
  sendJson(response, { contract_version: CONSUMER_CONTRACT_VERSION, error: { code, message } }, status);
}

export function publicApiError(error) {
  const rawCode = /^RAW_ARCHIVE_(?:UNAVAILABLE|IDENTITY_MISMATCH|MAIN_PATH_MISMATCH|PAYLOAD_MISSING|BYTE_MISMATCH)\b/.exec(error?.message)?.[0];
  if (rawCode) {
    return { status: 503, code: rawCode, message: "Archived raw payload is unavailable" };
  }
  if (error instanceof ApiError || error instanceof CapabilityError) {
    return { status: error.status, code: error.code, message: error.message };
  }
  return { status: 500, code: "internal_error", message: "Internal server error" };
}

export function sendJson(response, payload, statusCode = 200) {
  return sendJsonBody(response, JSON.stringify(payload, null, 2), statusCode);
}

function sendJsonBody(response, body, statusCode) {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(body);
  return true;
}

function listFilters(searchParams, options = {}) {
  const domain = parseDomain(searchParams.get("domain"));
  return {
    domain,
    source: options.document ? optional(searchParams.get("source")) : undefined,
    document_type: options.document ? optional(searchParams.get("document_type")) : undefined,
    q: optional(searchParams.get("q")),
    from: parseDate(searchParams.get("from"), "from"),
    to: parseDate(searchParams.get("to"), "to", true),
    cursor: optional(searchParams.get("cursor")),
    limit: parseLimit(searchParams.get("limit"))
  };
}

function eventFilters(searchParams) {
  const filters = listFilters(searchParams);
  filters.presentation = optional(searchParams.get("presentation"));
  filters.region_match = optional(searchParams.get("region_match"));
  filters.domain_match = optional(searchParams.get("domain_match"));
  filters.event_type = optional(searchParams.get("event_type"));
  filters.country = normalizeCountry(searchParams.get("country"));
  filters.entity = optional(searchParams.get("entity"));
  filters.severity = enumValue(searchParams.get("severity"), SEVERITIES, "severity");
  filters.lifecycle = enumValue(searchParams.get("lifecycle"), LIFECYCLES, "lifecycle");
  filters.verification = enumValue(searchParams.get("verification"), VERIFICATION_STATES, "verification");
  return filters;
}

function pathId(pathname, prefix) {
  if (!pathname.startsWith(prefix)) return null;
  const encoded = pathname.slice(prefix.length);
  if (!encoded || encoded.includes("/")) return null;
  return decodePathId(encoded);
}

function decodePathId(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new ApiError(400, "invalid_path", "Invalid path encoding");
  }
}

function sendResource(response, value, resourceName, context) {
  if (!value) {
    throw new ApiError(404, `${resourceName}_not_found`, `${resourceName} not found`);
  }
  return sendV1Json(response, { data: projectRecordMedia(value) }, context);
}

// The same projections serve normal browsing and isolated text reads. Only
// parsed filters cross IPC, never a request, credentials, or a method name
// supplied by the client.
export function collectionPayload(context, kind, input) {
  const { store, capabilities } = context;
  switch (kind) {
    case "documents": return pagePayload(store.listDocuments(input), context, input.domain);
    case "stories": return pagePayload(capabilities.storiesPage(input), context, input.domain);
    case "profileStories": return capabilities.stories(input);
    case "events": return pagePayload(capabilities.eventsPage(input), context, input.domain);
    case "latest": return capabilities.latest(input);
    case "companies": return capabilities.companyList(input);
    case "topics":
    case "timeline":
    case "timelineDetail":
    case "companyNewsLatest":
    case "companyDisclosures":
    case "companyTracking":
    case "companyTrackingChanges":
    case "companyTrackingDetail": return capabilities[kind](input);
    case "companyIntelligence": return capabilities.companyIntelligence(input);
    case "entities": return pagePayload(store.listEntities(input), context);
    case "brief": return capabilities.brief(input);
    case "profileSearch": return capabilities.search(input);
    case "search": return v1Payload({ data: projectRecordMedia(store.search(input.q, input.limit)) }, context);
    default: throw new Error("Unknown collection read");
  }
}

async function sendCollection(response, context, kind, input) {
  if (!usesReadWorker(kind, input, context.store)) return sendJson(response, collectionPayload(context, kind, input));
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (response.destroyed) return true;
  response.once("close", cancel);
  try {
    const body = await context.searchReader.read(kind, input, controller.signal);
    if (!response.destroyed) sendJsonBody(response, body, 200);
  } catch (error) {
    if (!controller.signal.aborted) throw error;
  } finally {
    response.off("close", cancel);
  }
  return true;
}

function pagePayload(result, context, domain) {
  return v1Payload({
    ...(result.query ? { query: result.query } : {}),
    data: result.items.map(projectRecordMedia),
    pagination: { next_cursor: result.next_cursor, count: result.items.length }
  }, context, { domain, query: result.query });
}

function parseLimit(value, fallback = 50) {
  if (value === null || value === undefined || value === "") return fallback;
  if (!/^\d+$/.test(String(value))) {
    throw new ApiError(400, "invalid_limit", "limit must be an integer between 1 and 200");
  }
  return Math.max(1, Math.min(200, Number(value)));
}

function parseDate(value, field, endOfDay = false) {
  const text = optional(value);
  if (!text) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const dateOnly = new Date(`${text}${endOfDay ? "T23:59:59.999Z" : "T00:00:00.000Z"}`);
    if (Number.isFinite(dateOnly.getTime()) && dateOnly.toISOString().startsWith(text)) return dateOnly.toISOString();
  }
  const parsed = new Date(text);
  if (!Number.isFinite(parsed.getTime())) {
    throw new ApiError(400, `invalid_${field}`, `${field} must be an ISO-8601 timestamp or YYYY-MM-DD`);
  }
  return parsed.toISOString();
}

function enumValue(value, allowed, field) {
  const text = optional(value);
  if (!text) return undefined;
  if (!allowed.has(text)) {
    throw new ApiError(400, `invalid_${field}`, `${field} must be one of: ${[...allowed].join(", ")}`);
  }
  return text;
}

function normalizeCountry(value) {
  const text = optional(value);
  if (!text) return undefined;
  if (!/^[a-z]{2}$/i.test(text)) {
    throw new ApiError(400, "invalid_country", "country must be an ISO 3166-1 alpha-2 code");
  }
  return text.toUpperCase();
}

function optional(value) {
  const text = String(value || "").trim();
  return text || undefined;
}

function publicStats(stats) {
  const { db_file: _dbFile, ...safeStats } = stats;
  return safeStats;
}

function sendV1Json(response, payload, context, statusCode = 200, scope = {}, state) {
  return sendJson(response, v1Payload(payload, context, scope, state), statusCode);
}

function v1Payload(payload, context, scope = {}, state = queryState(context, scope, { includeDomains: false })) {
  return {
    contract_version: CONSUMER_CONTRACT_VERSION,
    generated_at: new Date().toISOString(),
    ...payload,
    freshness: state.freshness,
    coverage: state.coverage,
    warnings: state.warnings
  };
}

function parseDomain(value) {
  const domain = optional(value);
  if (domain && !DOMAIN_IDS.has(domain)) {
    throw new ApiError(400, "invalid_domain", `domain must be one of: ${[...DOMAIN_IDS].join(", ")}`);
  }
  return domain;
}

function isLoopbackRequest(request) {
  const address = request.socket?.remoteAddress || "";
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}


// Bound reads by source, not by the size of the archive. Expose counts and
// safe IDs only. A delivery sample cannot prove historical continuity.
export function sourceQuality(db,sources,usage,now) {
  const runs=db.prepare(`SELECT * FROM source_runs WHERE source_id=? AND finished_at IS NOT NULL
    AND trigger_kind NOT IN ('issuer_history','publisher_replay') ORDER BY started_at DESC LIMIT ?`);
  const gate=readerEventGate(now);
  const sample=db.prepare(`WITH recent AS MATERIALIZED (
    SELECT id FROM documents INDEXED BY idx_documents_source_time WHERE source_id=? ORDER BY observed_at DESC LIMIT 16
  ) SELECT m.*,p.document_id,p.source_id,p.categories,p.direct,p.related,p.sort_at,f.failed_at
    FROM recent d CROSS JOIN reader_rows p INDEXED BY reader_document ON p.document_id=d.id
    LEFT JOIN document_media m ON m.document_id=d.id AND m.source_id=p.source_id AND m.is_representative=1
    LEFT JOIN media_failure f ON f.media_id=m.id
    WHERE p.version=(SELECT version FROM topic_build WHERE active=1) AND p.eligible=1
      AND (p.usage_context IS NULL OR p.usage_context=?) AND p.sort_at<=? AND ${gate.sql}
      AND NOT EXISTS(SELECT 1 FROM topic_changes WHERE version=p.version AND document_id=d.id AND prior IS NULL)
    ORDER BY p.sort_at DESC,p.document_id DESC`);
  for (const source of sources) {
    if (!source.enabled) continue;
    const recent=runs.all(source.id,source.catchup_mode==="window" ? 12 : 3);
    const last=recent[0],h=source.health;
    const overdue=!h.running && Date.parse(h.expected_next_at)+Math.max(2*source.cadence_ms,120000)<Date.parse(now)
      && !(Date.parse(h.backoff_until)>Date.parse(now));
    const activity=overdue?"stalled":!last?"unknown":last.status!=="success"?last.status
      :last.not_modified?"unchanged":!last.item_count?"no_items":last.inserted_count || last.updated_count?"updated":"unchanged";
    const rows=sample.all(source.id,usage,now,...gate.values);
    const stats={size:rows.length,categorized:0,located:0,candidates:0,displayable:0,failed:0,
      latestAt:rows[0]?.sort_at??null,documentId:rows[0]?.document_id??null};
    for (const row of rows) {
      if (unpack(row.categories).length) stats.categorized++;
      if (unpack(row.direct).length || unpack(row.related).length) stats.located++;
      if (!row.url) continue;
      stats.candidates++;
      if (row.failed_at) stats.failed++;
      if (row.display_policy!=="remote_embed") continue;
      const media=projectMedia(applyEffectiveMediaPolicy(row,source.media_policy));
      if (media?.display_policy==="remote_embed" && media.attribution?.trim()) stats.displayable++;
    }
    source.quality={history:historyAssessment(source,now,recent),activity,sample:stats,
      runs:recent.slice(0,3).map(r=>({id:r.id,status:r.status,issue:runIssue(r),startedAt:r.started_at,
        durationMs:r.duration_ms,httpStatus:r.http_status,upstream:r.upstream_item_count,documents:r.document_count,
        inserted:r.inserted_count,updated:r.updated_count,failed:r.failed_count,excluded:r.intentionally_skipped_count,
        delayMs:r.scheduled_for_at?Math.max(0,Date.parse(r.started_at)-Date.parse(r.scheduled_for_at)):null}))};
  }
}
