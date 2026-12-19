import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const APP_NAME = "Open Intel Atlas";
export const APP_VERSION = "1.4.0";

const MEDIA_USAGE_CONTEXTS = new Set(["unreviewed", "personal_noncommercial"]);
const CONTENT_USAGE_CONTEXTS = new Set(["unreviewed", "personal_noncommercial"]);
const COMPANY_NEWS_TARGET_MODES = new Set(["canary", "master_bounded", "master_all"]);

const ROOT_DIR = fileURLToPath(new URL("..", import.meta.url));

export function loadConfig(env = process.env) {
  const schedulerEnabled = readBoolean(env.ATLAS_AUTO_COLLECT, true);
  const configuredDbPath = optional(env.ATLAS_DB_PATH);

  return {
    rootDir: ROOT_DIR,
    publicDir: join(ROOT_DIR, "public"),
    dataDir: join(ROOT_DIR, "data"),
    // Only the executable entry point publishes; embedded/test runtimes opt in.
    endpointStatePath: optional(env.ATLAS_ENDPOINT_STATE_PATH)
      ? resolve(ROOT_DIR, env.ATLAS_ENDPOINT_STATE_PATH.trim())
      : configuredDbPath && resolve(ROOT_DIR, configuredDbPath) !== join(ROOT_DIR, "data", "db", "atlas.sqlite")
        ? null : join(ROOT_DIR, "data", "runtime", "atlas-endpoint.json"),
    dbPath: configuredDbPath
      ? isAbsolute(configuredDbPath)
        ? configuredDbPath
        : resolve(ROOT_DIR, configuredDbPath)
      : join(ROOT_DIR, "data", "db", "atlas.sqlite"),
    host: String(env.HOST || "127.0.0.1").trim(),
    port: readInteger(env.PORT, 8790, { min: 1, max: 65535 }),
    http: {
      timeoutMs: readInteger(env.HTTP_TIMEOUT_MS, 12000, { min: 1000, max: 60000 }),
      maxResponseBytes: readInteger(env.HTTP_MAX_RESPONSE_BYTES, 5 * 1024 * 1024, {
        min: 64 * 1024,
        max: 32 * 1024 * 1024
      }),
      rawPayloadBytes: readInteger(env.RAW_PAYLOAD_MAX_BYTES, 256 * 1024, {
        min: 4096,
        max: 2 * 1024 * 1024
      }),
      userAgent: String(env.HTTP_USER_AGENT || "OpenIntelAtlas/1.0 local-research").trim()
    },
    mediaUsageContext: readMediaUsageContext(env.ATLAS_MEDIA_USAGE_CONTEXT),
    contentUsageContext: readContentUsageContext(env.ATLAS_CONTENT_USAGE_CONTEXT),
    newsroomModel: optional(env.ATLAS_NEWSROOM_MODEL),
    usStockTargets: readUSStockTargets(env.ATLAS_US_STOCK_TARGETS),
    usFactTargets: readUSStockTargets(env.ATLAS_US_FACT_TARGETS),
    companyNewsTargets: {
      mode: readEnum(env.ATLAS_COMPANY_NEWS_TARGET_MODE, COMPANY_NEWS_TARGET_MODES, "canary"),
      maxActive: readInteger(env.ATLAS_COMPANY_NEWS_MAX_ACTIVE_TARGETS, 50, { min: 5, max: 500 }),
      priorityTargets: readCompanyNewsPriorityTargets(env.ATLAS_COMPANY_NEWS_PRIORITY_TARGETS),
      dynamicCadenceMs: readInteger(env.ATLAS_COMPANY_NEWS_DYNAMIC_CADENCE_MS, 24 * 60 * 60 * 1000, {
        min: 30 * 60 * 1000,
        max: 7 * 24 * 60 * 60 * 1000
      })
    },
    collector: {
      schedulerEnabled,
      collectOnStart: schedulerEnabled && readBoolean(env.ATLAS_COLLECT_ON_START, true),
      concurrency: readInteger(env.COLLECTOR_CONCURRENCY, 3, { min: 1, max: 8 }),
      pollMs: readInteger(env.SCHEDULER_POLL_MS, 5000, { min: 1000, max: 60000 }),
      leaseMs: readInteger(env.SCHEDULER_LEASE_MS, 5 * 60 * 1000, { min: 30000, max: 30 * 60 * 1000 }),
      maxBackoffMs: readInteger(env.SCHEDULER_MAX_BACKOFF_MS, 24 * 60 * 60 * 1000, {
        min: 5 * 60 * 1000,
        max: 7 * 24 * 60 * 60 * 1000
      }),
      maxCatchupMs: readInteger(env.SCHEDULER_MAX_CATCHUP_MS, 24 * 60 * 60 * 1000, {
        min: 60 * 60 * 1000,
        max: 7 * 24 * 60 * 60 * 1000
      }),
      jitterRatio: readNumber(env.SCHEDULER_JITTER_RATIO, 0.05, { min: 0, max: 0.25 })
    },
    providers: {
      macroPdfToTextPath: optional(env.MACRO_PDFTOTEXT_PATH),
      nvdApiKey: optional(env.NVD_API_KEY),
      cwaApiKey: optional(env.CWA_API_KEY),
      congressApiKey: optional(env.CONGRESS_API_KEY),
      fredApiKey: optional(env.FRED_API_KEY),
      reliefWebAppName: optional(env.RELIEFWEB_APP_NAME),
      secUserAgent: validSecAgent(env.SEC_USER_AGENT),
      semanticScholarApiKey: optional(env.SEMANTIC_SCHOLAR_API_KEY)
    },
    sourceFlags: Object.fromEntries(
      Object.entries(env)
        .filter(([key]) => key.startsWith("SOURCE_") && key.endsWith("_ENABLED"))
        .map(([key, value]) => [key, readBoolean(value, true)])
    )
  };
}

function validSecAgent(value) {
  const agent = optional(value);
  if (!agent || !/^[\x20-\x7e]+$/.test(agent) || !/\S+@\S+\.\w+/.test(agent)
      || /@example\.(com|org|net)\b/i.test(agent)) return null;
  return agent;
}

function readUSStockTargets(value) {
  const targets = [...new Set(String(value || "").split(",").map(item => item.trim().toUpperCase()).filter(Boolean))];
  if (targets.length > 1000 || targets.some(item => !/^(NASDAQ|NYSE):[A-Z][A-Z0-9.-]{0,11}$/.test(item))) {
    throw new TypeError("ATLAS_US_STOCK_TARGETS requires at most 1000 NASDAQ/NYSE:ticker targets");
  }
  return targets;
}

function readCompanyNewsPriorityTargets(value) {
  const targets = [...new Set(String(value || "").split(",").map(item => item.trim().toUpperCase()).filter(Boolean))];
  if (targets.length > 500 || targets.some(item => !/^(TWSE|TPEX):[A-Z0-9]{4,12}$/.test(item))) {
    throw new TypeError("ATLAS_COMPANY_NEWS_PRIORITY_TARGETS requires at most 500 comma-separated TWSE/TPEX:ticker targets");
  }
  return targets;
}

function readMediaUsageContext(value) {
  const context = String(value || "unreviewed").trim().toLowerCase();
  return MEDIA_USAGE_CONTEXTS.has(context) ? context : "unreviewed";
}

function readContentUsageContext(value) {
  const context = String(value || "unreviewed").trim().toLowerCase();
  return CONTENT_USAGE_CONTEXTS.has(context) ? context : "unreviewed";
}

function optional(value) {
  const text = String(value || "").trim();
  return text || null;
}

function readBoolean(value, fallback) {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }

  return /^(1|true|yes|on)$/i.test(String(value).trim());
}

function readInteger(value, fallback, bounds) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  const number = Number.isFinite(parsed) ? parsed : fallback;
  return Math.max(bounds.min, Math.min(bounds.max, number));
}

function readNumber(value, fallback, bounds) {
  const parsed = Number(value);
  const number = Number.isFinite(parsed) ? parsed : fallback;
  return Math.max(bounds.min, Math.min(bounds.max, number));
}

function readEnum(value, allowed, fallback) {
  const normalized = String(value || fallback).trim().toLowerCase();
  return allowed.has(normalized) ? normalized : fallback;
}
