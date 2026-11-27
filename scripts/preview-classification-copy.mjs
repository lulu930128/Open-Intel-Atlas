import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createAtlasRuntime } from "../src/atlasServer.js";
import { loadConfig } from "../src/config.js";

const dbPath = resolve(process.argv[2] || "");
const acceptance = JSON.parse(readFileSync(join(dirname(dbPath), "acceptance.json"), "utf8"));
if (acceptance.status !== "passed" || acceptance.mode !== "copy-only" || resolve(acceptance.copied_database) !== dbPath || resolve(acceptance.source_database) === dbPath) throw new Error("Preview requires a verified convergence copy");
const config = loadConfig({ ...process.env, ATLAS_DB_PATH: dbPath, ATLAS_AUTO_COLLECT: "false", ATLAS_COLLECT_ON_START: "false", HOST: "127.0.0.1", PORT: "1" });
config.port = 0;
const runtime = createAtlasRuntime({ config, endpointStatePath: join(dirname(dbPath), "preview-endpoint.json"),
  http: { getJson: async () => { throw new Error("Provider I/O forbidden in preview"); }, getText: async () => { throw new Error("Provider I/O forbidden in preview"); } } });
const address = await runtime.listen();
console.log(JSON.stringify({ url: `http://127.0.0.1:${address.port}/stocks.html`, database: dbPath, scheduler: false }));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, async () => { await runtime.close(); process.exit(0); });
