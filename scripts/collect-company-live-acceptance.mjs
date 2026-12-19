import { newVerificationDatabase } from "./lib/verification-backup.mjs";
import { createAtlasRuntime } from "../src/atlasServer.js";
import { loadConfig } from "../src/config.js";

const SOURCE_IDS = Object.freeze([
  "twse-company-master",
  "tpex-company-master",
  "tpex-emerging-company-master",
  "twse-material-info",
  "tpex-material-info"
]);

let databasePath;
try {
  databasePath = newVerificationDatabase("company-live-acceptance", process.argv[2]);
} catch (error) {
  console.error("Cannot create acceptance database:", error.message);
  process.exit(2);
}

const config = loadConfig({
  ...process.env,
  ATLAS_AUTO_COLLECT: "false",
  ATLAS_COLLECT_ON_START: "false",
  ATLAS_DB_PATH: databasePath
});
config.endpointStatePath = null;
const runtime = createAtlasRuntime({ config, endpointStatePath: null });
const results = [];

try {
  for (const sourceId of SOURCE_IDS) {
    results.push(await runtime.collector.runSource(sourceId, { reason: "company_live_acceptance" }));
  }

  const failures = results.filter((result) => result.status !== "success");
  process.stdout.write(`${JSON.stringify({
    ok: failures.length === 0,
    database_path: databasePath,
    source_results: results,
    storage: runtime.store.getStats()
  }, null, 2)}\n`);
  if (failures.length > 0) process.exitCode = 1;
} finally {
  await runtime.close();
}
