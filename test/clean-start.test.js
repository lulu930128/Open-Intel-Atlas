import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { projectRoot } from "../scripts/lib/repository-files.mjs";
import { createVerificationDirectory } from "../scripts/lib/verification-output.mjs";
import { sourceFingerprint } from "../src/atlasSourceFingerprint.js";
import { APP_VERSION, loadConfig } from "../src/config.js";
import { SCHEMA_VERSION } from "../src/atlasSchema.js";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { CONSUMER_CONTRACT_VERSION } from "../src/contracts/consumer.js";

async function availablePort() {
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  socket.close();
  await once(socket, "close");
  return port;
}

test("executable starts without local state and serves the UI, newsroom, REST and MCP search", async () => {
  const root = createVerificationDirectory("startup");
  const endpoint = join(root, "endpoint.json");
  const port = await availablePort();
  const base = "http://127.0.0.1:" + port;
  const { SystemRoot, SystemDrive, ProgramData } = process.env;
  const drive = SystemDrive || "C:";
  const env = {
    SystemRoot, SystemDrive: drive, ProgramData: ProgramData?.replace(/%SystemDrive%/i, drive) || drive + "\\ProgramData",
    TEMP: root, TMP: root, TMPDIR: root, PROJECT_TEST_TEMP: root,
    HOST: "127.0.0.1", PORT: String(port), ATLAS_AUTO_COLLECT: "false", ATLAS_COLLECT_ON_START: "false",
    ATLAS_DB_PATH: join(root, "standalone.sqlite"), ATLAS_ENDPOINT_STATE_PATH: endpoint
  };
  // Windows cannot send a graceful SIGTERM with ChildProcess.kill(). Use the
  // end of the test input pipe to enter the executable's normal shutdown handler.
  const shutdown = "process.stdin.once('end', () => process.emit('SIGTERM')); process.stdin.resume()";
  const child = spawn(process.execPath, [
    "--import", "data:text/javascript," + encodeURIComponent(shutdown), "src/atlasServer.js"
  ], { cwd: projectRoot, windowsHide: true, env });
  const closed = once(child, "exit");
  let log = "";
  child.stdout.on("data", chunk => { log += chunk; });
  child.stderr.on("data", chunk => { log += chunk; });
  async function request(path, options = {}) {
    const response = await fetch(base + path, { ...options, redirect: "error", signal: AbortSignal.timeout(15000) });
    assert.equal(response.status, 200, path + " " + response.status);
    return response;
  }
  try {
    const deadline = Date.now() + 15000;
    while (!existsSync(endpoint) && child.exitCode === null && Date.now() < deadline) await delay(50);
    assert.ok(existsSync(endpoint), "Missing isolated endpoint. " + log);
    const announced = JSON.parse(readFileSync(endpoint, "utf8"));
    assert.equal(announced.pid, child.pid);
    assert.equal(announced.base_url, base);
    const runtime = await (await request("/api/v1/runtime")).json();
    assert.deepEqual(runtime, announced);
    assert.equal(runtime.version, APP_VERSION);
    assert.deepEqual(runtime.source_fingerprint, sourceFingerprint(projectRoot));
    const health = await (await request("/api/v1/health")).json();
    assert.equal(health.contract_version, CONSUMER_CONTRACT_VERSION);
    assert.equal(health.scheduler.enabled, false);
    assert.equal(health.storage.schema_version, SCHEMA_VERSION);
    assert.equal(health.storage.sources, buildSourceRegistry(loadConfig(env)).all.length);
    assert.equal(health.storage.source_runs, 0);
    for (const page of ["/", "/domain.html", "/stocks.html", "/macro.html", "/atlas.html"]) {
      assert.match(await (await request(page)).text(), /<html\b/i);
    }
    const edition = await (await request("/api/v1/newsroom")).json();
    assert.equal(edition.profile, "personal_newsroom_v1");
    assert.deepEqual(edition.data.highlights, []);
    const rest = await (await request("/api/v1/search?q=isolated")).json();
    assert.deepEqual(rest.data.events, []);
    const version = "2026-07-28";
    const mcp = await (await request("/mcp", {
      method: "POST",
      headers: {
        Accept: "application/json, text/event-stream", "Content-Type": "application/json",
        "MCP-Protocol-Version": version, "Mcp-Method": "tools/call", "Mcp-Name": "atlas.search"
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
        name: "atlas.search", arguments: { q: "isolated" }, _meta: {
          "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "clean-start", version: "1" }
        }
      } })
    })).json();
    assert.deepEqual(mcp.result?.structuredContent?.data, rest.data);
    assert.doesNotMatch(log, /edition reader failed/);
  } finally {
    child.stdin.end();
    const deadline = setTimeout(() => child.kill(), 10000);
    try {
      const [code] = await closed;
      assert.equal(code, 0, log);
    } finally { clearTimeout(deadline); }
  }

  assert.match(log, /received SIGTERM/);
  const check = spawnSync(process.execPath, [
    "scripts/verify-isolated-adoption.mjs", "--source-db", env.ATLAS_DB_PATH
  ], { cwd: projectRoot, env, encoding: "utf8", windowsHide: true, timeout: 30000 });
  assert.ifError(check.error);
  assert.equal(check.status, 0, check.stderr || check.stdout);
  const report = JSON.parse(check.stdout);
  assert.equal(report.status, "passed");
  assert.deepEqual(report.errors, []);
  assert.equal(report.isolated_runtime.registered_sources, buildSourceRegistry(loadConfig(env)).all.length);
});
