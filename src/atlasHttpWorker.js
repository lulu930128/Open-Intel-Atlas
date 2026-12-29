import { parentPort, workerData } from "node:worker_threads";
import { createHttpClient, SourceHttpError } from "./atlasHttp.js";

// Do not serialize exception stacks, response excerpts, request headers or
// URLs containing credentials. Only transfer the collector's error contract.
function publicFailure(error) {
  if (!(error instanceof SourceHttpError)) return {message:"HTTP worker failed"};
  const { status, retryable, retryAfterAt, code, providerReason } = error;
  let url = null;
  try {
    const parsed = new URL(error.url);
    if (["http:","https:"].includes(parsed.protocol)) url = parsed.origin + "/";
  } catch { /* A malformed URL may itself contain private data. */ }
  const target = url || "source";
  let message = status ? "HTTP " + status + " from " + target : "Request failed: " + target;
  if (code) message = "Request failed (" + code + "): " + target;
  if (error.message.startsWith("Request timed out:")) message = "Request timed out: " + target;
  if (error.message.startsWith("Invalid JSON from ")) message = "Invalid JSON from " + target;
  if (error.message.startsWith("Response from ")) message = "Response from " + target + " exceeds the byte limit";
  if (providerReason) message = providerReason + " from " + target;
  return { message, status, url, retryable, retryAfterAt, code, providerReason };
}

if (parentPort && workerData?.role === "atlas-http") {
  const client = createHttpClient(workerData.config);
  parentPort.on("message", async ({id, method, url, options}) => {
    try {
      if (!Object.hasOwn(client,method)) throw new Error("Unknown HTTP method");
      const result = await client[method](url,options);
      parentPort.postMessage({id,result});
    } catch (error) {
      parentPort.postMessage({id,error:publicFailure(error)});
    }
  });
}
