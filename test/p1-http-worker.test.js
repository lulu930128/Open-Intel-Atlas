import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { createWorkerHttpClient, SourceHttpError } from "../src/atlasHttp.js";

const config = { timeoutMs:2000, rawPayloadBytes:8, maxResponseBytes:1024, userAgent:"fixture" };
async function fixture(t, handle) {
  const server = createServer(handle);
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const client = createWorkerHttpClient(config);
  t.after(async () => {
    await client.close();
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
  });
  return { client, base:"http://127.0.0.1:"+server.address().port };
}

test("a prompt response survives a synchronous collector stall longer than the HTTP timeout", async t => {
  let count = 0;
  const {client,base} = await fixture(t,(req,res)=>{
    count++;
    res.end("ready");
    if (req.url === "/stall") Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,800);
  });
  await client.getText(base+"/warmup");
  const start = performance.now();
  const result = await client.getText(base+"/stall",{timeoutMs:300,retries:0});
  assert.ok(performance.now()-start >= 750);
  assert.equal(result.data,"ready");
  assert.equal(count,2);
});

test("parallel worker GET results retain bytes, validators, response limits and source-specific options",async t=>{
  const requests = new Map();
  const {client,base} = await fixture(t,(req,res)=>{
    requests.set(req.url,req.headers);
    if (req.url === "/cached") res.writeHead(304).end();
    else if (req.url === "/pdf") res.end(Buffer.from([255,0,1,254,2,3,4,5,6,7,8]));
    else if (req.url === "/huge") res.end("x".repeat(1025));
    else res.end(JSON.stringify({ok:true}));
  });
  const [json,pdf,cache] = await Promise.all([
    client.getJson(new URL("/json",base),{userAgent:"identity-test",ignored:()=>false}),
    client.getBytes(base+"/pdf",{accept:"application/pdf",archiveCompleteArtifact:true}),
    client.getText(base+"/cached",{headers:{"If-None-Match":"test-etag"}})
  ]);
  assert.deepEqual(json.data,{ok:true});
  assert.equal(json.payloadTruncated,true);
  assert.equal(requests.get("/json")["user-agent"],"identity-test");
  assert.equal(requests.get("/pdf").accept,"application/pdf");
  assert.ok(Buffer.isBuffer(pdf.data));
  assert.deepEqual(pdf.data,Buffer.from([255,0,1,254,2,3,4,5,6,7,8]));
  assert.equal(pdf.rawPayload,"base64:"+pdf.data.toString("base64"));
  assert.equal(pdf.payloadTruncated,false);
  assert.equal(cache.etag,"test-etag");
  assert.equal(cache.notModified,true);
  await assert.rejects(client.getBytes(base+"/huge"), /exceeds/);
});

test("429 Retry-After and invalid JSON are safe SourceHttpErrors with no extra attempts",async t=>{
  let count=0;
  const {client,base} = await fixture(t,(req,res)=>{
    count++;
    if (req.url.startsWith("/busy")) res.writeHead(429,{"Retry-After":"60"}).end();
    else res.end("PRIVATE_RESPONSE");
  });
  const start = Date.now();
  await assert.rejects(client.getJson(base+"/busy?token=PRIVATE_KEY",{headers:{Authorization:"PRIVATE_HEADER"}}),error=>{
    assert.ok(error instanceof SourceHttpError);
    assert.equal(error.status,429);
    assert.equal(error.retryable,false);
    assert.ok(Date.parse(error.retryAfterAt) >= start + 60000);
    assert.doesNotMatch(String(error)+JSON.stringify(error), /PRIVATE/);
    return true;
  });
  await assert.rejects(client.getJson(base+"/invalid"),error=>{
    assert.ok(error instanceof SourceHttpError);
    assert.match(error.message,/Invalid JSON/);
    assert.doesNotMatch(error.message,/PRIVATE/);
    return true;
  });
  assert.equal(count,2);
});

test("real deadline still expires, closing interrupts once and no further GETs are dispatched",async t=>{
  const started = Promise.withResolvers();
  let count=0;
  const {client,base} = await fixture(t,(req,res)=>{
    count++;
    if (req.url === "/interrupt") started.resolve();
  });
  await assert.rejects(client.getText(base+"/timeout",{retries:0,timeoutMs:300}), /Request timed out:/);
  const interrupted = assert.rejects(client.getText(base+"/interrupt"),error=>
    error instanceof SourceHttpError && !error.retryable && /interrupted/.test(error.message));
  await started.promise;
  await Promise.all([client.close(),client.close(),interrupted]);
  await assert.rejects(client.getJson(base+"/closed"),/unavailable/);
  assert.equal(count,2);
});
