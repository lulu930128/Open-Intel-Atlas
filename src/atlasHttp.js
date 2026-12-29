import { Worker } from "node:worker_threads";
import { setTimeout as delay } from "node:timers/promises";
import { redactUrl } from "./core/utils.js";

// Never echo arbitrary error.code, messages, response excerpts or URL paths.
const transportCodes = new Set([
  "ECONNRESET","ECONNREFUSED","ECONNABORTED","ETIMEDOUT","ENETUNREACH","EHOSTUNREACH",
  "ENOTFOUND","EAI_AGAIN","EPIPE","EADDRNOTAVAIL","EACCES","EPROTO","ABORT_ERR",
  "UND_ERR_CONNECT_TIMEOUT","UND_ERR_HEADERS_TIMEOUT","UND_ERR_BODY_TIMEOUT","UND_ERR_SOCKET",
  "UND_ERR_RES_CONTENT_LENGTH_MISMATCH","ERR_TLS_CERT_ALTNAME_INVALID","CERT_HAS_EXPIRED",
  "DEPTH_ZERO_SELF_SIGNED_CERT","SELF_SIGNED_CERT_IN_CHAIN","UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY","ERR_TLS_HANDSHAKE_TIMEOUT"
]);

export class SourceHttpError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "SourceHttpError";
    this.code = transportCodes.has(details.code) ? details.code : null;
    this.status = details.status ?? null;
    this.url = details.url ?? null;
    this.retryable = details.retryable ?? false;
    this.retryAfterAt = details.retryAfterAt || null;
    if (["gdelt_rate_limit","gdelt_short_window"].includes(details.providerReason))
      this.providerReason = details.providerReason;
  }
}

export function createHttpClient(config) {
  return {
    getBytes: (url, options = {}) => request(url, { ...options, parse: "bytes" }, config),
    getJson: (url, options = {}) => request(url, { ...options, parse: "json" }, config),
    getText: (url, options = {}) => request(url, { ...options, parse: "text" }, config)
  };
}

// A metadata lookup must not buffer the article or forward its body to raw storage.
async function readArticleHead(response, limit) {
  const contentType = response.headers.get("content-type") || "";
  if (response.status !== 200 || !/^text\/html(?:\s*;|$)/i.test(contentType) || !response.body) {
    response.body?.cancel().catch(() => {});
    throw new SourceHttpError("Expected an HTML article head", {status:response.status});
  }
  const reader = response.body.getReader();
  const buffer = Buffer.alloc(Math.min(65536, limit));
  let used = 0;
  try {
    while (used < buffer.length) {
      const { value, done } = await reader.read();
      if (done) break;
      const start = Math.max(0, used - 16);
      const take = Math.min(value.length, buffer.length - used);
      buffer.set(value.subarray(0, take), used);
      used += take;
      const end = buffer.toString("latin1", start, used).search(/<\/head\b|<body\b/i);
      if (end >= 0) { used = start + end; break; }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  return {status:200, contentType, data:buffer.toString("utf8",0,used), rawPayload:""};
}

async function request(url, options, config) {
  const requestUrl = String(url);
  const parsed = URL.parse(requestUrl);
  const safeUrl = ["http:","https:"].includes(parsed?.protocol) ? parsed.origin + "/" : "source";
  const timeoutMs = options.timeoutMs || config.timeoutMs;
  const articleHead = options.articleHead === true;
  const retries = articleHead ? 0 : Number.isFinite(options.retries) ? options.retries : 1;
  let lastError;
  const query = options.mopsQuery;
  if (query && !["https://mops.twse.com.tw/mops/api/t05st01","https://mops.twse.com.tw/mops/api/t05st01_detail"].includes(requestUrl))
    throw new SourceHttpError("Invalid MOPS query endpoint");

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(requestUrl, {
        method: query ? "POST" : "GET",
        ...(query ? {body:JSON.stringify(query)} : {}),
        redirect: articleHead ? "manual" : query || options.userAgent || options.redirect === "error" ? "error" : "follow",
        headers: {
          ...(query ? {"Content-Type":"application/json"} : {}),
          Accept: options.accept || (options.parse === "json" ? "application/json" : "text/plain, application/xml, application/atom+xml, application/rss+xml, */*"),
          "User-Agent": options.userAgent || config.userAgent,
          ...(options.headers || {})
        },
        signal: controller.signal
      });

      if (response.status === 304 && !articleHead) {
        return {
          url: redactUrl(requestUrl),
          status: 304,
          contentType: response.headers.get("content-type") || null,
          etag: response.headers.get("etag") || options.headers?.["If-None-Match"] || null,
          lastModified: response.headers.get("last-modified") || options.headers?.["If-Modified-Since"] || null,
          rawPayload: "",
          payloadTruncated: false,
          notModified: true,
          data: null
        };
      }

      const doc = parsed?.origin === "https://api.gdeltproject.org" && parsed.pathname === "/api/v2/doc/doc";
      function retryDeadline() {
        const header = response.headers.get("retry-after");
        const next = header && (/^\d+$/.test(header) ? Date.now()+Number(header)*1000 : Date.parse(header));
        return next && Number.isFinite(new Date(next).getTime()) ? new Date(next).toISOString() : null;
      }
      if (!response.ok) {
        const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
        const retryAfterAt = retryDeadline();
        if (doc || articleHead) response.body?.cancel().catch(()=>{});
        throw new SourceHttpError(`HTTP ${response.status} from ${safeUrl}`, {
          status: response.status,
          url: safeUrl,
          retryAfterAt, retryable: retryable && response.status !== 429 && !retryAfterAt
        });
      }

      if (articleHead) return await readArticleHead(response, config.maxResponseBytes);
      const contentLength = Number(response.headers.get("content-length"));
      if (Number.isFinite(contentLength) && contentLength > config.maxResponseBytes) {
        throw new SourceHttpError(`Response from ${safeUrl} exceeds ${config.maxResponseBytes} bytes`, {
          status: response.status,
          url: safeUrl,
          retryable: false
        });
      }

      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.byteLength > config.maxResponseBytes) {
        throw new SourceHttpError(`Response from ${safeUrl} exceeds ${config.maxResponseBytes} bytes`, {
          status: response.status,
          url: safeUrl,
          retryable: false
        });
      }

      const text = buffer.toString("utf8");
      let data = options.parse === "bytes" ? buffer : text;
      if (options.parse === "json") {
        try {
          data = JSON.parse(text.replace(/^\uFEFF/, ""));
        } catch {
          // DOC can return a plain-text refusal with HTTP 200. Keep the
          // transport status and never send the body across the worker.
          const providerReason = doc && response.status === 200 && (
            /^\s*Please limit requests to one every \d+ seconds\b/i.test(text) ? "gdelt_rate_limit" :
            /^\s*Timespan is too short\b/i.test(text) ? "gdelt_short_window" : null);
          if (providerReason) throw new SourceHttpError(providerReason + " from " + safeUrl, {
            status:response.status, url:safeUrl, providerReason, retryAfterAt:retryDeadline()
          });
          throw new SourceHttpError(`Invalid JSON from ${safeUrl}`, {
            status: response.status,
            url: safeUrl,
            retryable: false
          });
        }
      }

      const rawText = options.parse === "bytes" ? `base64:${buffer.toString("base64")}` : text;
      // Selected official release artifacts must be replayable, including a PDF's end-of-file table.
      // The configured transport byte limit above still applies to every response.
      const rawPayload = options.archiveCompleteArtifact ? rawText : rawText.slice(0, config.rawPayloadBytes);
      return {
        url: redactUrl(requestUrl),
        status: response.status,
        contentType: response.headers.get("content-type") || null,
        etag: response.headers.get("etag") || null,
        lastModified: response.headers.get("last-modified") || null,
        rawPayload,
        payloadTruncated: rawText.length > rawPayload.length,
        data
      };
    } catch (error) {
      lastError = normalizeError(error, safeUrl);
      if (attempt >= retries || !lastError.retryable) {
        throw lastError;
      }

      await delay(Math.min(2000, 250 * 2 ** attempt));
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError;
}

function normalizeError(error, url) {
  if (error instanceof SourceHttpError) {
    return error;
  }

  if (error?.name === "AbortError") {
    return new SourceHttpError(`Request timed out: ${url}`, { url, code:"ETIMEDOUT", retryable: true });
  }

  const code = [error?.cause?.code, error?.code].find(value => transportCodes.has(value));
  const message = code ? `Request failed (${code}): ${url}` : `Request failed: ${url}`;
  return new SourceHttpError(message, {
    url, code,
    retryable: true
  });
}

// One transport per collector, independent of the SQLite writer's event loop.
// The original client owns all request deadlines, response limits and retries.
export function createWorkerHttpClient({timeoutMs, userAgent, maxResponseBytes, rawPayloadBytes}) {
  const drive = /^[a-z]:$/i.test(process.env.SystemDrive) ? process.env.SystemDrive : "C:";
  const programData = /^[a-z]:\\/i.test(process.env.ProgramData) ? process.env.ProgramData : drive + "\\ProgramData";
  const worker = new Worker(new URL("./atlasHttpWorker.js",import.meta.url), {
    workerData:{role:"atlas-http",config:{timeoutMs,userAgent,maxResponseBytes,rawPayloadBytes}},
    execArgv:[], env:{ SystemDrive:drive, ProgramData:programData, SystemRoot:process.env.SystemRoot || drive+"\\Windows" }
  });
  const pending = new Map();
  let sequence = 0, stopped = false, closing;
  function interrupt() {
    stopped = true;
    for (const {reject} of pending.values()) reject(new SourceHttpError("HTTP worker interrupted"));
    pending.clear();
  }
  worker.on("error",interrupt);
  worker.on("exit",interrupt);
  worker.on("messageerror",interrupt);
  worker.on("message",({id,result,error})=>{
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    if (error) return entry.reject(new SourceHttpError(error.message,error));
    if (entry.method === "getBytes" && result.data != null) result.data = Buffer.from(result.data);
    entry.resolve(result);
  });
  function send(method,url,options={}) {
    return new Promise((resolve,reject)=>{
      if (stopped) return reject(new SourceHttpError("HTTP worker unavailable"));
      const id = ++sequence;
      try {
        // Only options consumed by request() cross the thread boundary.
        const {accept,userAgent,timeoutMs,retries,archiveCompleteArtifact,headers} = options;
        const requestOptions = {accept,userAgent,timeoutMs,retries,archiveCompleteArtifact,redirect:options.redirect,mopsQuery:options.mopsQuery,
          articleHead:options.articleHead === true,
          headers:headers && Object.fromEntries(Object.entries(headers).map(([k,v])=>[k,String(v)]))};
        pending.set(id,{method,resolve,reject});
        worker.postMessage({id,method,url:String(url),options:requestOptions});
      } catch {
        pending.delete(id);
        reject(new SourceHttpError("Invalid HTTP worker request"));
      }
    });
  }
  return {
    getBytes:(url,options)=>send("getBytes",url,options),
    getJson:(url,options)=>send("getJson",url,options),
    getText:(url,options)=>send("getText",url,options),
    close() {
      interrupt();
      return closing ??= worker.terminate().then(()=>undefined);
    }
  };
}
