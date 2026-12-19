import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createVerificationDirectory } from "../scripts/lib/verification-output.mjs";
import { createSourceResult } from "../src/atlasContracts.js";
import { processSourceResult } from "../src/atlasPipeline.js";
import { SCHEMA_VERSION } from "../src/atlasSchema.js";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { openAtlasStore } from "../src/atlasStore.js";
import { loadConfig } from "../src/config.js";
import { createMacroCapabilities } from "../src/macro/capabilities.js";
import { MACRO_GROUP_METADATA, MACRO_INDICATORS } from "../src/macro/indicators.js";
import { buildReleaseId, shiftReference } from "../src/macro/period.js";

const clock = "2026-09-12T05:00:00.000Z";
const groups = ["cpi", "ppi", "pce", "employment", "gdp", "claims", "fomc"];
const flags = { MACRO_PDFTOTEXT_PATH: "fixture-only" };
for (const group of groups) {
  const meta = MACRO_GROUP_METADATA[group];
  for (const id of [meta.source_id, meta.calendar_source_id]) flags["SOURCE_" + id.replaceAll("-", "_").toUpperCase() + "_ENABLED"] = "true";
}
const json = path => JSON.parse(readFileSync(path, "utf8"));

// Only synthetic evidence in the isolated SQLite fixture, using the real ingestion path.
function seed(root) {
  const store = openAtlasStore(join(root, "input.sqlite"));
  try {
    const registry = buildSourceRegistry(loadConfig(flags));
    store.registerSources(registry.all, clock);
    for (const group of groups) {
      const meta = MACRO_GROUP_METADATA[group];
      const kind = meta.period_kind || "month";
      const key = {month:"2026-08", quarter:"2026-Q2", week:"2026-09-05", event:"2026-09-11"}[kind];
      const url = "https://" + meta.host + "/fixture";
      const release = {id:buildReleaseId("US",group,kind,key),release_group:group,period_kind:kind,reference_period:key,
        ...(kind === "event" && {period_start:key,period_end:"2026-09-12"}),
        source_published_at:clock,timestamp_semantics:"official_publication_time",release_url:url};
      const observations = MACRO_INDICATORS.filter(i => i.release_group === group).map(i => ({
        indicator_id:i.id,reference_period:shiftReference(kind,key,i.release_period_offset || 0,meta),
        actual:1,index_base:i.index_base,preliminary:false,source_column:"fixture",source_url:url,raw_fetch_index:0
      }));
      const decision = group === "fomc" ? {decision_type:"hold", target_lower:1,target_upper:1,
        effective_time_status:"unknown",announced_change_bps:0,source_url:url,raw_fetch_index:0,implementation_raw_fetch_index:null} : undefined;
      for (const [id,macroBatch] of [
        [meta.calendar_source_id,{kind:"calendar", releases:[{...release,scheduled_at:clock,calendar_source_url:url,raw_fetch_index:0}]}],
        [meta.source_id,{kind:"release",release,observations,decision}]
      ]) {
        const source = registry.get(id);
        const run = store.beginSourceRun(source,clock);
        const result = createSourceResult({ source, startedAt:clock,finishedAt:clock,macroBatch,
          fetches:[{url,status:200,rawPayload:"synthetic test fixture"}] });
        const saved = processSourceResult(store,run,result,clock);
        store.finishSourceRun(run,{...saved,finishedAt:clock});
      }
    }
    const capabilities = createMacroCapabilities({store,clock:()=>new Date(clock)},Error);
    writeFileSync(join(root,"projection.json"),JSON.stringify(capabilities.macroRelease({release_id:"US_CPI_2026-08"})));
    writeFileSync(join(root,"input-endpoint.json"),JSON.stringify({base_url:"http://127.0.0.1:1",fixture:true,pid:1}));
  } finally { store.close(); }
}

// Run the actual CLI. Network is limited to the child runtime published inside this test root.
function run(root, script, args, expectedStatus = 0, noOutput = false) {
  const entry = new URL("../scripts/verify-macro-" + script + ".mjs",import.meta.url).href;
  const fixtures = new URL("./fixtures/macro/",import.meta.url).href;
  const before = new Set(readdirSync(root));
  const { SystemDrive, ProgramData, SystemRoot } = process.env;
  const drive = SystemDrive?.match(/^[A-Za-z]:$/) ? SystemDrive : "C:";
  const result = spawnSync(process.execPath,["--input-type=module","-",...args],{
    cwd:root,encoding:"utf8",windowsHide:true,timeout:20000,
    env:{SystemDrive:drive,ProgramData:ProgramData?.replace(/%SystemDrive%/ig,drive) || drive+"\\ProgramData",SystemRoot,
      TEMP:root,TMP:root,TMPDIR:root,PROJECT_TEST_TEMP:root,ATLAS_DB_PATH:join(root,"input.sqlite"),
      ATLAS_ENDPOINT_STATE_PATH:join(root,"input-endpoint.json"),ATLAS_AUTO_COLLECT:"false",...flags},
    input:`
      import { mock } from "node:test";
      import { readFileSync, readdirSync, existsSync } from "node:fs";
      import { join } from "node:path";
      mock.timers.enable({apis:["Date"],now:Date.parse(${JSON.stringify(clock)})});
      const nativeFetch = globalThis.fetch;
      globalThis.fetch = async (url,opts) => {
        const target = new URL(url);
        if (target.origin === "http://127.0.0.1:1") {
          if (target.pathname === "/api/v1/runtime") return Response.json({pid:1,source_fingerprint:{digest:"fixture-old"}});
          const data = JSON.parse(readFileSync("projection.json","utf8"));
          return Response.json(target.pathname === "/mcp" ? {result:{structuredContent:data}} : data);
        }
        if (target.hostname === "127.0.0.1") for (const name of readdirSync(".")) {
          const file = join(name,"atlas-endpoint.json");
          if (!existsSync(file)) continue;
          const state = JSON.parse(readFileSync(file,"utf8"));
          if (state.pid === process.pid && state.base_url === target.origin) return nativeFetch(url,{...opts,redirect:"error"});
        }
        const file = target.pathname.split("/").at(-1).replace(/^(cpi|ppi)\\.htm$/,"$1-calendar.htm");
        if (target.hostname === "www.bls.gov" && /^(cpi|ppi)(-calendar|\\.(nr0|t01|t03))\\.htm$/.test(file))
          return new Response(readFileSync(new URL(file,${JSON.stringify(fixtures)})));
        return new Response("offline fixture",{status:403});
      };
      await import(${JSON.stringify(entry)});
    `
  });
  assert.ifError(result.error);
  assert.equal(result.status,expectedStatus,result.stderr + result.stdout.slice(0,1000));
  if (noOutput) {
    assert.match(result.stderr,/--live/);
    assert.deepEqual(new Set(readdirSync(root)),before);
    return;
  }
  // SQLite can create these sidecars even on a read-only connection to a WAL fixture.
  const created = readdirSync(root).filter(name => !before.has(name) && !["input.sqlite-wal","input.sqlite-shm"].includes(name));
  assert.equal(created.length,1,JSON.stringify(created));
  const directory = join(root,created[0]);
  assert.match(created[0],/^macro-/);
  assert.ok(!readdirSync(directory,{recursive:true}).some(name=>name.endsWith(".env")));
  if (expectedStatus && script === "generalization-copy") assert.match(result.stderr,/raw_archive_binding/);
  return directory;
}

test("macro live CLIs keep SQLite, endpoint and success/failure proofs in separate verification directories", () => {
  const root = createVerificationDirectory("macro-test-live");
  for (const script of ["sample","expanded-live"]) run(root,script,[],1,true);
  const sample = run(root,"sample",["--live"]);
  const report = json(join(sample,"macro-v1-live-proof.json"));
  assert.equal(report.ok,true);
  assert.equal(report.request_count,7);
  assert.equal(report.runs.length,3);
  assert.equal(report.replay_idempotent,true);
  assert.ok(existsSync(join(sample,"atlas.sqlite")));
  assert.equal(json(join(sample,"atlas-endpoint.json")).status,"running");
  const expanded = run(root,"expanded-live",["--live"],1);
  assert.ok(existsSync(join(expanded,"atlas.sqlite")));
  const failed = json(join(expanded,"proof.json"));
  assert.equal(failed.ok,false);
  assert.equal(failed.directory,expanded);
  assert.equal(failed.results.length,8);
});

test("macro closeout, migration and window evidence stay isolated and use the current catalogue", () => {
  const root = createVerificationDirectory("macro-test-copy");
  seed(root);
  const original = readFileSync(join(root,"input.sqlite"));
  const endpoint = readFileSync(join(root,"input-endpoint.json"));
  const copy = run(root,"closeout",["--copy"]);
  const proof = json(join(copy,"proof.json"));
  assert.equal(proof.ok,true);
  assert.equal(proof.schema,SCHEMA_VERSION);
  assert.equal(proof.indicators,MACRO_INDICATORS.length);
  assert.deepEqual(proof.scope.release_groups,groups);
  assert.equal(proof.projections.length,groups.length*4);
  assert.equal(proof.read_only.owning_connection_total_changes_unchanged,true);
  assert.ok(existsSync(join(copy,"atlas-endpoint.json")));
  const rejected = run(root,"closeout",["--formal"],1);
  assert.match(json(join(rejected,"proof.json")).error,/Runtime source differs/);
  assert.deepEqual(readdirSync(rejected),["proof.json"]);
  const migration = run(root,"generalization-copy",[]);
  const manifest = json(join(migration,"manifest.json"));
  assert.equal(manifest.directory,migration);
  assert.equal(manifest.copyPath,join(migration,"migration-copy.sqlite"));
  assert.ok(existsSync(manifest.copyPath));
  assert.ok(existsSync(join(migration,"atlas.sqlite")));
  assert.equal(manifest.runtime_before.fixture,true);
  assert.equal(json(join(migration,"macro-generalization-backup.json")).directory,migration);
  const window = run(root,"release-window",["US_CPI_2026-08"]);
  const evidence = json(join(window,readdirSync(window).find(name=>name.startsWith("US_CPI_2026-08-"))));
  assert.equal(evidence.parity,true);
  assert.equal(evidence.release_window_latency_verified,false);
  assert.deepEqual(readFileSync(join(root,"input.sqlite")),original);
  assert.deepEqual(readFileSync(join(root,"input-endpoint.json")),endpoint);
});

test("macro copy tools refuse external raw archives before creating or migrating a database", () => {
  const root = createVerificationDirectory("macro-test-bound");
  const input = new DatabaseSync(join(root,"input.sqlite"));
  input.exec("CREATE TABLE raw_archive_binding(singleton INTEGER PRIMARY KEY)");
  input.close();
  for (const script of ["closeout","generalization-copy"]) {
    const rejected = run(root,script,script === "closeout" ? ["--copy"] : [],1);
    assert.ok(!existsSync(join(rejected,"atlas.sqlite")));
    assert.ok(!existsSync(join(rejected,"migration-copy.sqlite")));
    if (script === "closeout") assert.match(json(join(rejected,"proof.json")).error,/raw_archive_binding/);
  }
});
