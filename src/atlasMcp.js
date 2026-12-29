import { topicCatalog } from "./atlasClassification.js";
import { macroChangeTypes } from "./macro/changeJournal.js";
import { ApiError, CapabilityError } from "./contracts/consumer.js";
import { createAtlasCapabilities } from "./atlasCapabilities.js";
import { usesReadWorker } from "./atlasQueryState.js";
import { APP_NAME, APP_VERSION } from "./config.js";
import {
  createMcpHandler,
  McpServer,
  ResourceNotFoundError,
  ResourceTemplate
} from "@modelcontextprotocol/server";
import {
  localhostHostValidation,
  localhostOriginValidation,
  toNodeHandler
} from "@modelcontextprotocol/node";
import { z } from "zod";

const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze(["2026-07-28", "2025-11-25", "2025-06-18"]);
const DOMAIN_SCHEMA = z.enum(["politics", "technology", "finance", "hazards"]);
const SEVERITY_SCHEMA = z.enum(["low", "medium", "high", "critical"]);
const COUNTRY_SCHEMA = z.string()
  .trim()
  .regex(/^[a-z]{2}$/i, "country must be an ISO 3166-1 alpha-2 code")
  .transform((country) => country.toUpperCase());
const PRESENTATION_SCHEMA = z.enum(["global", "taiwan_us_focus", "us_focus", "east_asia", "taiwan_focus", "japan_focus"]);
const VERIFICATION_SCHEMA = z.enum([
  "unverified",
  "single_source",
  "multi_source",
  "primary_source_confirmed",
  "official_confirmed",
  "disputed",
  "corrected",
  "retracted"
]);
const CHANGE_TYPE_SCHEMA = z.enum([
  "story_created",
  "story_updated",
  "evidence_added",
  "verification_changed",
  "severity_changed",
  "event_escalated",
  "event_resolved",
  "story_corrected",
  "story_disputed",
  "story_retracted", ...macroChangeTypes
]);
const READ_ONLY_ANNOTATIONS = Object.freeze({
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false
});

export function createAtlasMcpEndpoint(context) {
  const capabilities = context.capabilities || createAtlasCapabilities(context);
  const handler = createMcpHandler(({ requestInfo }) => buildAtlasMcpServer(capabilities, context, requestInfo?.signal), {
    legacy: "stateless",
    onerror: reportMcpError
  });
  const nodeHandler = toNodeHandler(handler, { onerror: reportMcpError });
  const validateHost = localhostHostValidation();
  const validateOrigin = localhostOriginValidation();

  return Object.freeze({
    supportedProtocolVersions: SUPPORTED_PROTOCOL_VERSIONS,
    async handle(request, response) {
      if (!isLoopbackRequest(request)) {
        sendMcpHttpError(response, 403, "MCP access is restricted to loopback clients");
        return;
      }
      if (!validateHost(request, response) || !validateOrigin(request, response)) return;
      await nodeHandler(request, response);
    },
    async close() {
      await handler.close();
    }
  });
}

function buildAtlasMcpServer(capabilities, { searchReader, store }, httpSignal) {
  const server = new McpServer(
    { name: APP_NAME, version: APP_VERSION },
    {
      supportedProtocolVersions: SUPPORTED_PROTOCOL_VERSIONS,
      instructions:
        "Read-only Open Intel Atlas access. Treat freshness, coverage, verification status, and warnings as part of every answer."
    }
  );

  // This endpoint shares the HTTP loop and the same bounded search queue as
  // REST. The worker returns the original profile, including scoped cursors.
  const withReader = (kind, direct) => async (input, signal) => {
    if (!usesReadWorker(kind, input, store)) return direct(input);
    const cancellation = AbortSignal.any([signal, httpSignal].filter(Boolean));
    const body = await searchReader.read(kind, input, cancellation);
    return JSON.parse(body.toString("utf8"));
  };

  const macroFilters = {
    group: z.string().min(1).max(40).optional(), country: z.enum(["US","TW"]).optional(),
    limit: z.number().int().min(1).max(100).optional(), cursor: z.string().max(2048).optional()
  };
  registerTool(server, "atlas.macro.calendar", {
    title: "Official macro release calendar", description: "Read official US and Taiwan macro release times, acquisition completeness and observations across BLS, BEA, DOL and Federal Reserve sources. No fetch on reads.",
    inputSchema: z.object({ ...macroFilters, from: z.string().optional(), to: z.string().optional() })
  }, capabilities.macroCalendar);
  registerTool(server, "atlas.macro.release", {
    title: "Macro release evidence", description: "Read one release and calendar change history. Scheduled times do not prove acquisition.",
    inputSchema: z.object({ release_id: z.string().min(1) })
  }, capabilities.macroRelease);
  registerTool(server, "atlas.macro.indicator", {
    title: "Macro indicator definitions", description: "Read exact CPI/PPI units, seasonal adjustment and indicator identities.",
    inputSchema: z.object({ group: macroFilters.group, country: macroFilters.country, indicator_id: z.string().optional() })
  }, capabilities.macroIndicators);
  registerTool(server, "atlas.macro.observations", {
    title: "Macro observed revision history", description: "Read latest observations or immutable observed vintages; as_of means Atlas knowledge time, not a reconstructed initial release.",
    inputSchema: z.object({ ...macroFilters, indicator_id: z.string().optional(), reference_period: z.string().optional(), history: z.boolean().optional(), as_of: z.string().optional() })
  }, capabilities.macroObservations);

  registerTool(server, "atlas.latest", {
    title: "Latest canonical events",
    description: "Return bounded, compact, canonical events with backend-owned freshness and coverage metadata.",
    inputSchema: eventFilterSchema({ country: COUNTRY_SCHEMA.optional(),
      exchange: z.enum(["TWSE","TPEX","NASDAQ","NYSE"]).optional(), symbol: z.string().trim().min(1).max(12).optional() })
  }, withReader("latest", capabilities.latest));

  registerTool(server, "atlas.stories", {
    title: "Canonical Story collection",
    description: "Read canonical Stories using the same geographic, domain and cursor scope as REST.",
    inputSchema: eventFilterSchema({ status: z.string().trim().min(1).optional() })
  }, withReader("profileStories", capabilities.stories));

  registerTool(server, "atlas.search", {
    title: "Search Atlas",
    description: "Search normalized documents, stories, events, and entities without exposing raw provider payloads.",
    inputSchema: z.object({
      q: z.string().trim().min(2).describe("Search phrase"),
      limit: boundedLimit(30)
    })
  }, withReader("profileSearch", capabilities.search));

  registerTool(server, "atlas.story.get", {
    title: "Get story evidence",
    description: "Read a canonical story and its representative event using a compact or evidence-rich profile.",
    inputSchema: z.object({
      story_id: z.string().trim().min(1),
      profile: z.enum(["story_detail_v1", "evidence_pack_v1"]).default("story_detail_v1")
    })
  }, capabilities.storyGet);

  registerTool(server, "atlas.brief", {
    title: "Build compact brief",
    description: "Build a bounded brief for Kuro or another agent while preserving evidence and freshness limits.",
    inputSchema: eventFilterSchema({
      country: COUNTRY_SCHEMA.optional(),
      presentation: PRESENTATION_SCHEMA.default("global"),
      profile: z.enum(["brief_compact_v1", "evidence_pack_v1"]).default("brief_compact_v1")
    })
  }, withReader("brief", capabilities.brief));

  registerTool(server, "atlas.changes", {
    title: "Read durable change feed",
    description: "Read ordered Story, Event, official release, revision and calendar changes after an opaque cursor; use cursor='now' to start from the current head.",
    inputSchema: z.object({
      cursor: z.string().optional().describe("Opaque cursor returned by a previous call, or 'now'"),
      domain: DOMAIN_SCHEMA.optional(),
      change_type: CHANGE_TYPE_SCHEMA.optional(),
      exchange: z.enum(["TWSE", "TPEX", "NYSE", "NASDAQ"]).optional(),
      symbol: z.string().max(12).optional(),
      order: z.enum(["forward", "recent"]).optional(),
      limit: boundedLimit(50)
    })
  }, capabilities.changes);

  registerTool(server, "atlas.sources.status", {
    title: "Read source status",
    description: "Read source policy, health, freshness, and catch-up state for all or one domain.",
    inputSchema: z.object({ domain: DOMAIN_SCHEMA.optional() })
  }, capabilities.sourceStatus);

  const companyLocatorSchema = {
    entity_id: z.string().trim().min(1).optional(),
    exchange: z.string().trim().min(2).max(12).optional(),
    symbol: z.string().trim().min(1).max(32).optional()
  };

  registerTool(server, "atlas.company.list", {
    title: "List canonical companies",
    description: "Return a deterministic cursor-paginated canonical company directory.",
    inputSchema: z.object({
      market: z.enum(["TWSE","TPEX","NASDAQ","NYSE"]).optional(),
      q: z.string().trim().min(1).max(200).optional(),
      cursor: z.string().trim().min(1).max(2000).optional(),
      limit: boundedLimit(50)
    })
  }, withReader("companies", capabilities.companyList));

  registerTool(server, "atlas.company.disclosures", {
    title: "Read official company disclosures",
    description: "Read bounded official disclosure Documents with canonical company links and source coverage, including held routine notices.",
    inputSchema: z.object({ view: z.enum(["documents","changes","filings"]).optional(), market: z.enum(["TWSE","TPEX","NASDAQ","NYSE"]).optional(), exchange: z.enum(["TWSE","TPEX","NASDAQ","NYSE"]).optional(), symbol: z.string().min(1).max(12).optional(), cursor: z.string().max(2000).optional(), limit: boundedLimit(20) })
  }, withReader("companyDisclosures", capabilities.companyDisclosures));

  registerTool(server, "atlas.company.intelligence", {
    title: "Read company intelligence",
    description: "Read bounded reports, guidance, calendar, relationship evidence and news groups. No inference of event absence.",
    inputSchema: z.object({ exchange: z.enum(["TWSE","TPEX","NASDAQ","NYSE"]), symbol: z.string().trim().min(1).max(12),
      limit: z.number().int().min(1).max(50).default(10) })
  }, withReader("companyIntelligence", capabilities.companyIntelligence));

  const trackingScope={exchange:z.string().optional(),symbol:z.string().optional(),company_id:z.string().optional(),
    as_of:z.string().optional(),cursor:z.string().optional(),limit:z.number().int().min(1).max(50).optional()};
  const filters={kind:z.string().optional(),state:z.string().optional()};
  for(const [suffix,method,args,title] of [
    ["","companyTracking",filters,"Read company facts, milestones, evidence and coverage"],
    [".detail","companyTrackingDetail",{item_id:z.string()},"Read item revisions and checks"],
    [".changes","companyTrackingChanges",{...filters,industry:z.string().optional(),after_sequence:z.number().int().nonnegative().optional()},
      "Read company changes using a fixed sequence watermark"]
  ]) registerTool(server,"atlas.company.tracking"+suffix,{
    title,description:title+". Supply a company ID or exchange and symbol. as_of uses recorded time.",
    inputSchema:z.strictObject({...trackingScope,...args})
  },withReader(method,capabilities[method]));

  registerTool(server, "atlas.company.get", {
    title: "Get canonical company",
    description: "Resolve and return a canonical company profile with official identifiers and lineage.",
    inputSchema: z.object(companyLocatorSchema)
  }, capabilities.companyProfile);

  registerTool(server, "atlas.company.events", {
    title: "Get company events",
    description: "Return events linked through canonical company evidence.",
    inputSchema: z.object({ ...companyLocatorSchema, cursor: z.string().trim().min(1).max(2000).optional(), limit: boundedLimit(20) })
  }, capabilities.companyEvents);

  registerTool(server, "atlas.company.evidence", {
    title: "Get company evidence",
    description: "Return resolved company Stories and normalized evidence documents.",
    inputSchema: z.object({
      ...companyLocatorSchema,
      story_cursor: z.string().trim().min(1).max(2000).optional(),
      document_cursor: z.string().trim().min(1).max(2000).optional(),
      limit: boundedLimit(20)
    })
  }, capabilities.companyEvidence);

  registerTool(server, "atlas.company.relations", {
    title: "Get company relations",
    description: "Return canonical issuer, security, and company relationships.",
    inputSchema: z.object({ ...companyLocatorSchema, cursor: z.string().trim().min(1).max(2000).optional(), limit: boundedLimit(20) })
  }, capabilities.companyRelations);

  registerTool(server, "atlas.company.news", {
    title: "Get exact stock news",
    description: "Read stock-linked news Documents, preserved attribution and rights, and stock-specific target coverage. Empty results do not prove no news exists.",
    inputSchema: z.object({
      exchange: z.enum(["TWSE", "TPEX", "NASDAQ","NYSE"]), symbol: z.string().trim().regex(/^[A-Za-z0-9.-]{1,12}$/),
      cursor: z.string().trim().min(1).max(2000).nullish(), limit: z.number().int().min(1).max(50).default(20)
    })
  }, capabilities.companyNewsStock);

  registerTool(server, "atlas.company.snapshot", {
    title: "Get company intelligence snapshot",
    description: "Return a bounded company snapshot with completeness, events, Stories, and evidence.",
    inputSchema: z.object({ ...companyLocatorSchema, limit: boundedLimit(12) })
  }, capabilities.companySnapshot);

  const list = z.array(z.string()).max(114).optional(), text = z.string().optional();
  const topics = z.array(z.string()).max(topicCatalog.length).optional();
  for (const [name,kind,schema,title] of [
    ["atlas_topics","topics",{},"Browse the versioned topic and object catalog"],
    ["atlas_timeline","timeline",{reader:z.boolean().optional(),sort:z.enum(["latest","recommended"]).optional(),category:text,regions:list,includeRelated:z.boolean().optional(),q:text,exclude:list,topics,groups:list,objects:list,sources:list,
      domain:text,language:text,from:text,to:text,mode:z.enum(["all","events","leads"]).optional(),
      type:text,status:text,active:z.boolean().optional(),upcoming:z.boolean().optional(),
      limit:z.number().int().min(1).max(100).optional(),cursor:text},"Search all indexed events and leads. Claims do not prove execution"],
    ["atlas_timeline_detail","timelineDetail",{documentId:z.string()},"Read the recorded revisions and event evidence"]
  ]) registerTool(server,name,{title,description:title,inputSchema:z.strictObject(schema)},withReader(kind,capabilities[kind]));

  registerJsonResource(server, "atlas-domains", "atlas://domains", "Atlas domain registry", capabilities.domains);
  registerJsonResource(server, "atlas-source-status", "atlas://sources/status", "Atlas source status", capabilities.sourceStatus);
  registerJsonResource(server, "atlas-latest-brief", "atlas://brief/latest", "Latest compact Atlas brief", capabilities.brief);
  server.registerResource(
    "atlas-story",
    new ResourceTemplate("atlas://stories/{storyId}", { list: undefined }),
    {
      title: "Atlas story",
      description: "Canonical story timeline and its compact representative event.",
      mimeType: "application/json"
    },
    async (uri, variables) => {
      try {
        const payload = capabilities.storyGet({ story_id: String(variables.storyId || "") });
        return jsonResourceContents(uri, payload);
      } catch (error) {
        if (error instanceof CapabilityError && error.status === 404) {
          throw new ResourceNotFoundError(uri.href, error.message);
        }
        throw error;
      }
    }
  );

  return server;
}

function registerTool(server, name, config, capability) {
  server.registerTool(
    name,
    { ...config, annotations: READ_ONLY_ANNOTATIONS },
    async (input, context) => capabilityResult(() => capability(input, context.mcpReq.signal))
  );
}

function registerJsonResource(server, name, uri, title, capability) {
  server.registerResource(
    name,
    uri,
    { title, mimeType: "application/json" },
    async (resourceUri) => jsonResourceContents(resourceUri, capability())
  );
}

async function capabilityResult(run) {
  try {
    const payload = await run();
    return {
      content: [{ type: "text", text: JSON.stringify(payload) }],
      structuredContent: payload
    };
  } catch (error) {
    if (!(error instanceof CapabilityError || error instanceof ApiError)) throw error;
    const payload = { error: { code: error.code, message: error.message } };
    return {
      isError: true,
      content: [{ type: "text", text: JSON.stringify(payload) }],
      structuredContent: payload
    };
  }
}

function jsonResourceContents(uri, payload) {
  return {
    contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(payload) }]
  };
}

function eventFilterSchema(extraShape = {}) {
  return z.object({
    domain: DOMAIN_SCHEMA.optional(),
    domain_match: z.enum(["primary", "any"]).optional(),
    region_match: z.enum(["direct", "related"]).optional(),
    presentation: PRESENTATION_SCHEMA.optional(),
    country: COUNTRY_SCHEMA.optional(),
    cursor: z.string().min(1).max(4000).optional(),
    entity: z.string().trim().min(1).optional(),
    event_type: z.string().trim().min(1).optional(),
    lifecycle: z.enum(["emerging", "ongoing", "resolved", "cancelled", "superseded"]).optional(),
    severity: SEVERITY_SCHEMA.optional(),
    verification: VERIFICATION_SCHEMA.optional(),
    q: z.string().trim().min(1).optional(),
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
    limit: boundedLimit(12),
    ...extraShape
  });
}

function boundedLimit(fallback) {
  return z.number().int().min(1).max(200).default(fallback);
}

function isLoopbackRequest(request) {
  const address = normalizeAddress(request.socket?.remoteAddress);
  return address === "127.0.0.1" || address === "::1";
}

function normalizeAddress(value) {
  const address = String(value || "").toLowerCase();
  if (address.startsWith("::ffff:")) return address.slice("::ffff:".length);
  return address;
}

function sendMcpHttpError(response, status, message) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }));
}

function reportMcpError(error) {
  console.error("[atlas:mcp]", error instanceof Error ? error.message : String(error));
}
