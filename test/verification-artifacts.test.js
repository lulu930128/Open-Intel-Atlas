import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, isAbsolute } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createVerificationDirectory } from "../scripts/lib/verification-output.mjs";
import { openAtlasStore } from "../src/atlasStore.js";

const json = path => JSON.parse(readFileSync(path, "utf8"));
function checkOutput(path, root) {
  const local = relative(root, path);
  assert.ok(local && !local.startsWith("..") && !isAbsolute(local), path);
}

// The CLI runs its real SQLite backup and argument parsing. Intercept only the
// runtime boundary, before any socket, provider or schedule can be opened.
const runtimeProbe = `
  import { writeFileSync } from "node:fs";
  import { createEndpointPublisher } from ${JSON.stringify(new URL("../src/atlasEndpoint.js", import.meta.url).href)};
  export function createAtlasRuntime({ config, endpointStatePath }) {
    writeFileSync(process.env.PROBE_PATH, JSON.stringify({
      db: config.dbPath, endpoint: endpointStatePath, configured: config.endpointStatePath,
      scheduler: config.collector.schedulerEnabled, host: config.host, port: config.port
    }));
    if (!process.env.PREVIEW) throw new Error("Stopped before runtime startup");
    const publisher = createEndpointPublisher({ rootDir: config.rootDir, statePath: endpointStatePath });
    return {
      async listen() {
        const address = { address: "127.0.0.1", port: 1234 };
        await publisher.publish(address);
        return address;
      },
      async close() {}
    };
  }
`;
const harness = `
  import { registerHooks } from "node:module";
  const entry = process.argv[1];
  globalThis.fetch = () => { throw new Error("Network forbidden"); };
  registerHooks({ resolve(specifier, context, next) {
    if (context.parentURL === entry && specifier === "../src/atlasServer.js") {
      return { shortCircuit: true, url: ${JSON.stringify("data:text/javascript," + encodeURIComponent(runtimeProbe))} };
    }
    return next(specifier, context);
  } });
  await import(entry);
`;

function run(script, args, { expectedFailure, preview = false } = {}) {
  const cwd = createVerificationDirectory("verification-cli");
  const output = createVerificationDirectory("verification-output");
  const { SystemRoot, SystemDrive, ProgramData } = process.env;
  const probe = join(output, "probe.json");
  const forbidden = join(cwd, "inherited-endpoint.json");
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", harness, new URL("../scripts/" + script, import.meta.url).href, ...args], {
    cwd, windowsHide: true, encoding: "utf8", timeout: 15000,
    env: {
      SystemRoot, SystemDrive: SystemDrive || "C:", ProgramData: ProgramData?.replace(/%SystemDrive%/i, SystemDrive || "C:") || "C:\\ProgramData",
      PROJECT_TEST_TEMP: output, TEMP: cwd, TMP: cwd, TMPDIR: cwd,
      PROBE_PATH: probe, PREVIEW: preview ? "1" : "",
      ATLAS_ENDPOINT_STATE_PATH: forbidden, ATLAS_DB_PATH: join(cwd, "unused.sqlite")
    }
  });
  assert.ifError(result.error);
  assert.equal(result.status, expectedFailure ? 1 : 0, result.stderr);
  assert.equal(existsSync(forbidden), false);
  if (expectedFailure) assert.match(result.stderr, expectedFailure);
  const runtime = existsSync(probe) ? json(probe) : null;
  if (runtime) checkOutput(runtime.db, output);
  return { result: expectedFailure ? null : JSON.parse(result.stdout), runtime, output };
}

function sourceFixture() {
  const path = join(createVerificationDirectory("verification-source"), "fixture.sqlite");
  openAtlasStore(path).close();
  return path;
}

test("分類驗證和預覽分別使用自己的副本，保留已驗收資料與 endpoint 的邊界", () => {
  const source = sourceFixture();
  const { result: accepted, output } = run("verify-classification-convergence-copy.mjs", [source]);
  assert.equal(accepted.status, "passed");
  assert.equal(accepted.source_database, source);
  checkOutput(accepted.copied_database, output);
  const acceptance = join(dirname(accepted.copied_database), "acceptance.json");
  const original = readFileSync(accepted.copied_database);
  assert.deepEqual(json(acceptance), accepted);
  const { result, runtime } = run("preview-classification-copy.mjs", [accepted.copied_database], { preview: true });
  assert.equal(result.verified_database, accepted.copied_database);
  assert.notEqual(result.database, accepted.copied_database);
  assert.equal(runtime.db, result.database);
  assert.ok(existsSync(runtime.db));
  assert.equal(runtime.endpoint, join(dirname(runtime.db), "preview-endpoint.json"));
  assert.equal(runtime.configured, runtime.endpoint);
  assert.equal(result.endpoint_state_path, runtime.endpoint);
  assert.equal(json(runtime.endpoint).base_url + "/stocks.html", result.url);
  assert.equal(runtime.scheduler, false);
  assert.equal(existsSync(join(dirname(acceptance), "preview-endpoint.json")), false);
  assert.deepEqual(json(acceptance), accepted);
  assert.deepEqual(readFileSync(accepted.copied_database), original);
});

test("預覽遇到原件與副本身分相同的收據，在備份前停止", () => {
  const source = sourceFixture();
  writeFileSync(join(dirname(source), "acceptance.json"), JSON.stringify({
    status: "passed", mode: "copy-only", copied_database: source,
    source_database: process.platform === "win32" ? source.toUpperCase() : source
  }));
  const { output, runtime } = run("preview-classification-copy.mjs", [source], {
    preview: true, expectedFailure: /Preview requires a verified convergence copy/
  });
  assert.equal(runtime, null);
  assert.deepEqual(readdirSync(output), []);
});

test("隔離與區域採用不發佈正式 endpoint，失敗時清理自己的暫存 DB", () => {
  const source = sourceFixture();
  for (const script of ["verify-isolated-adoption.mjs", "verify-regional-live-copy-adoption.mjs"]) {
    const { runtime } = run(script, ["--source-db", source], { expectedFailure: /Stopped before runtime startup/ });
    assert.notEqual(runtime.db, source);
    assert.equal(runtime.scheduler, false);
    assert.equal(runtime.port, 0);
    assert.equal(runtime.host, "127.0.0.1");
    assert.equal(runtime.endpoint, null);
    assert.equal(runtime.configured, null);
    assert.equal(existsSync(runtime.db), false);
    assert.ok(existsSync(source));
  }
});

test("可寫驗證副本拒絕繼承分離式原始資料的 binding，且不啟動任何 runtime", () => {
  const { result } = run("verify-classification-convergence-copy.mjs", [sourceFixture()]);
  const source = result.copied_database;
  const db = new DatabaseSync(source);
  try { db.exec("CREATE TABLE raw_archive_binding (singleton INTEGER PRIMARY KEY)"); }
  finally { db.close(); }
  const before = readFileSync(source);
  for (const script of [
    "verify-classification-convergence-copy.mjs", "preview-classification-copy.mjs",
    "verify-isolated-adoption.mjs", "verify-regional-live-copy-adoption.mjs", "verify-schema-migration.mjs",
    "verify-regional-reprocess-copy.mjs", "audit-regional-reprocess.mjs"
  ]) {
    const args = script.includes("classification") ? [source] : ["--source-db", source];
    const { runtime } = run(script, args, { expectedFailure: /raw_archive_binding/ });
    assert.equal(runtime, null, script);
    assert.deepEqual(readFileSync(source), before);
  }
});

test("migration、reprocess 副本及稽核讀取指定來源且保持原件不變", () => {
  const source = sourceFixture();
  const before = readFileSync(source);
  for (const script of ["verify-schema-migration.mjs", "verify-regional-reprocess-copy.mjs", "audit-regional-reprocess.mjs"]) {
    const { result } = run(script, ["--source-db", source]);
    assert.equal(result.source_database, source);
    assert.ok(result.copied_pages > 0);
    assert.deepEqual(readFileSync(source), before);
  }
});
