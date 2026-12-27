import { Worker } from "node:worker_threads";
import { setTimeout as delay } from "node:timers/promises";
import { redactUrl } from "./core/utils.js";

export class SourceHttpError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "SourceHttpError";
    this.status = details.status ?? null;
    this.url = details.url ?? null;
    this.retryable = details.retryable ?? false;
    this.retryAfterAt = details.retryAfterAt || null;
  }
}

export function createHttpClient(config) {
  return {
    getBytes: (url, options = {}) => request(url, { ...options, parse: "bytes" }, config),
    getJson: (url, options = {}) => request(url, { ...options, parse: "json" }, config),
    getText: (url, options = {}) => request(url, { ...options, parse: "text" }, config)
  };
}

async function request(url, options, config) {
  const requestUrl = String(url);
  const safeUrl = redactUrl(requestUrl);
  const timeoutMs = options.timeoutMs || config.timeoutMs;
  const retries = Number.isFinite(options.retries) ? options.retries : 1;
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
        redirect: query || options.userAgent || options.redirect === "error" ? "error" : "follow",
        headers: {
          ...(query ? {"Content-Type":"application/json"} : {}),
          Accept: options.accept || (options.parse === "json" ? "application/json" : "text/plain, application/xml, application/atom+xml, application/rss+xml, */*"),
          "User-Agent": options.userAgent || config.userAgent,
          ...(options.headers || {})
        },
        signal: controller.signal
      });

      if (response.status === 304) {
        return {
          url: safeUrl,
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

      if (!response.ok) {
        const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
        const header = response.headers.get("retry-after");
        const next = header && (/^\d+$/.test(header) ? Date.now()+Number(header)*1000 : Date.parse(header));
        const retryAfterAt = next && Number.isFinite(new Date(next).getTime()) ? new Date(next).toISOString() : null;
        throw new SourceHttpError(`HTTP ${response.status} from ${safeUrl}`, {
          status: response.status,
          url: safeUrl,
          retryAfterAt, retryable: retryable && response.status !== 429 && !retryAfterAt
        });
      }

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
        } catch (error) {
          throw new SourceHttpError(`Invalid JSON from ${safeUrl}: ${error.message}`, {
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
        url: safeUrl,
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
    return new SourceHttpError(`Request timed out: ${url}`, { url, retryable: true });
  }

  const errorCode = error?.cause?.code || error?.code || null;
  const message = errorCode ? `Request failed (${errorCode}): ${url}` : error?.message || `Request failed: ${url}`;
  return new SourceHttpError(message, {
    url,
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
        const requestOptions = {accept,userAgent,timeoutMs,retries,archiveCompleteArtifact,mopsQuery:options.mopsQuery,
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
