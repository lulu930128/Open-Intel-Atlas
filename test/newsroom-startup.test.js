import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { verificationRoot } from "../scripts/lib/verification-output.mjs";
import { join } from "node:path";
import { test } from "node:test";
import { startEditionReader } from "../src/newsroom/editionWorker.js";
import { createReadTimings } from "../src/atlasReadTimings.js";
import { EventEmitter } from "node:events";

test("本機慢讀統計只記路由類別與耗時，不保留識別碼或查詢字串", () => {
  let ms = 0;
  const timings = createReadTimings(() => ms);
  function finish(path, duration) {
    const response = new EventEmitter();
    response.statusCode = 200;
    timings.track(path, response);
    ms += duration;
    response.emit("finish");
  }
  finish("/api/v1/newsroom", 30);
  finish("/api/v1/companies/private-123/news", 1200);
  finish("/api/v1/private-name", 500);
  const stats = timings.read();
  assert.equal(stats.completed, 3);
  assert.equal(stats.slow_count, 2);
  assert.equal(stats.slowest.resource, "companies");
  assert.equal(stats.slowest.duration_ms, 1200);
  assert.equal(stats.last_slow.resource, "other");
  assert.ok(!JSON.stringify(stats).includes("private"));
});

test("精選執行緒建立失敗仍立即回退，重試失敗後能關閉", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const warnings = t.mock.method(console, "warn", () => {});
  // A non-cloneable option fails in the Worker constructor, before any worker code runs.
  const reader = startEditionReader({ dbPath: () => {} });
  try {
    for (let i = 1; i <= 2; i++) {
      assert.equal(warnings.mock.callCount(), i);
      assert.equal(await Promise.race([reader.read(), new Promise(resolve => setImmediate(resolve, "blocked"))]), null);
      if (i === 1) t.mock.timers.tick(30000);
    }
  } finally {
    await reader.close();
  }
  t.mock.timers.tick(60000);
  assert.equal(warnings.mock.callCount(), 2);
});

// Exercise the executable entry point in a child. Only its direct dependencies
// are replaced. No database, listener, tray, model or source is started.
test("正式入口半途失敗會釋放已取得的資源並以非零狀態退出", () => {
  const entry = new URL("../src/atlasServer.js", import.meta.url).href;
  const root = mkdtempSync(join(verificationRoot(), "atlas-startup-"));
  const { SystemDrive, ProgramData, SystemRoot, TEMP, TMP, TMPDIR, PROJECT_TEST_TEMP } = process.env;
  for (const stage of ["store", "runtime"]) {
    const child = spawnSync(process.execPath, ["--input-type=module"], {
      encoding: "utf8", windowsHide: true, timeout: 10000,
      env: {
        SystemDrive: SystemDrive || "C:", ProgramData: ProgramData?.replace(/%SystemDrive%/i, SystemDrive || "C:") || "C:\\ProgramData",
        SystemRoot, TEMP, TMP, TMPDIR, PROJECT_TEST_TEMP, ATLAS_AUTO_COLLECT: "false",
        ATLAS_DB_PATH: join(root, "isolated.sqlite"), ATLAS_ENDPOINT_STATE_PATH: join(root, "endpoint.json"),
      },
      input: `
        import { registerHooks } from "node:module";
        import { fileURLToPath } from "node:url";
        const entry = ${JSON.stringify(entry)};
        const fixtures = {
          "./atlasCollectionWorker.js": "export async function startCollectionWorker() { const handle = setInterval(() => {}, 60000); return { scheduler: { async stop() { clearInterval(handle); console.log('collector'); } } }; }",
          "./atlasStore.js": "export function openAtlasStore() { ${stage === "store" ? "throw Error('store-failed');" : "return { close() { console.log('store'); } };"} }",
          "./newsroom/editionWorker.js": "export function startEditionReader() { return { async close() { console.log('edition'); } }; }",
          "./atlasEndpoint.js": "export function createEndpointPublisher() { throw Error('runtime-failed'); }",
        };
        registerHooks({
          resolve(specifier, context, next) {
            if (context.parentURL === entry && Object.hasOwn(fixtures, specifier))
              return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(fixtures[specifier]) };
            return next(specifier, context);
          }
        });
        process.argv[1] = fileURLToPath(entry);
        await import(entry);
      `,
    });
    assert.ifError(child.error);
    assert.equal(child.status, 1, child.stderr);
    assert.match(child.stderr, new RegExp(stage + "-failed"));
    assert.deepEqual(child.stdout.trim().split(/\r?\n/), stage === "store" ? ["collector"] : ["edition", "store", "collector"]);
  }
});
