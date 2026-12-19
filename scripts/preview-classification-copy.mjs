import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { backupVerificationDatabase } from "./lib/verification-backup.mjs";
import { createVerificationDirectory } from "./lib/verification-output.mjs";
import { createAtlasRuntime } from "../src/atlasServer.js";
import { loadConfig } from "../src/config.js";

if (!process.argv[2]) throw new Error("Preview requires a verified convergence copy");
const verifiedPath = resolve(process.argv[2]);
const acceptance = JSON.parse(readFileSync(join(dirname(verifiedPath), "acceptance.json"), "utf8"));
if (acceptance?.status !== "passed" || acceptance.mode !== "copy-only" ||
    typeof acceptance.copied_database !== "string" || !acceptance.copied_database.trim() ||
    typeof acceptance.source_database !== "string" || !acceptance.source_database.trim() ||
    relative(acceptance.copied_database, verifiedPath) !== "" || relative(acceptance.source_database, verifiedPath) === "") {
  throw new Error("Preview requires a verified convergence copy");
}

// Runtime startup migrates and registers sources. Keep both those writes and
// discovery state separate from an existing, possibly retained acceptance copy.
const directory = createVerificationDirectory("classification-preview");
const dbPath = join(directory, "atlas.sqlite");
const endpointStatePath = join(directory, "preview-endpoint.json");
const source = new DatabaseSync(verifiedPath, { readOnly: true });
try {
  source.exec("PRAGMA query_only = ON");
  await backupVerificationDatabase(source, dbPath);
} finally {
  source.close();
}
const config = loadConfig({
  ...process.env, ATLAS_DB_PATH: dbPath, ATLAS_ENDPOINT_STATE_PATH: endpointStatePath,
  ATLAS_AUTO_COLLECT: "false", ATLAS_COLLECT_ON_START: "false", HOST: "127.0.0.1", PORT: "1"
});
config.port = 0;
const noProvider = async () => { throw new Error("Provider I/O forbidden in preview"); };
const runtime = createAtlasRuntime({ config, endpointStatePath,
  http: { getBytes: noProvider, getJson: noProvider, getText: noProvider } });
try {
  const address = await runtime.listen();
  console.log(JSON.stringify({ url: `http://127.0.0.1:${address.port}/stocks.html`, database: dbPath,
    verified_database: verifiedPath, endpoint_state_path: endpointStatePath, scheduler: false }));
} catch (error) {
  await runtime.close();
  throw error;
}
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, async () => { await runtime.close(); process.exit(0); });
