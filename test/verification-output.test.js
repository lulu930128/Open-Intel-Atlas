import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { assertVerificationDirectory, createVerificationDirectory, verificationRoot } from "../scripts/lib/verification-output.mjs";
import { backupVerificationDatabase, newVerificationDatabase } from "../scripts/lib/verification-backup.mjs";

function run(cwd, args, projectTemp) {
  const { SystemDrive, ProgramData, SystemRoot } = process.env;
  const drive = SystemDrive || "C:";
  const env = { SystemDrive: drive, SystemRoot,
    ProgramData: ProgramData?.replace(/%SystemDrive%/i, drive) || drive + "\\ProgramData",
    TEMP: cwd, TMP: cwd, TMPDIR: cwd };
  if (projectTemp !== undefined) env.PROJECT_TEST_TEMP = projectTemp;
  const result = spawnSync(process.execPath, args, { cwd, env, windowsHide: true, timeout: 10000, encoding: "utf8" });
  assert.ifError(result.error);
  return result;
}

test("verification roots are unique, project-local and reject traversal or redirected parents", () => {
  const first = createVerificationDirectory("example");
  const second = createVerificationDirectory("example");
  assert.notEqual(first, second);
  assert.equal(dirname(first), verificationRoot());
  for (const name of ["", ".", "../outside", "bad/name", "a\\b", "a:b", "one.two"]) {
    assert.throws(() => createVerificationDirectory(name), /Invalid verification/);
  }
  assert.throws(() => assertVerificationDirectory(resolve(import.meta.dirname, "..")), /must stay/);
  const link = join(first, "redirect");
  symlinkSync(second, link, process.platform === "win32" ? "junction" : "dir");
  try {
    assert.throws(() => newVerificationDatabase("example", join(link, "unsafe.sqlite")), /plain directory/);
    assert.deepEqual(readdirSync(second), []);
  } finally {
    unlinkSync(link);
  }
});

test("a checkout without the runner uses its own temp and rejects an invalid explicit root", () => {
  const workspace = createVerificationDirectory("portable");
  const script = join(workspace, "scripts", "lib", "verification-output.mjs");
  mkdirSync(dirname(script), { recursive: true });
  copyFileSync(new URL("../scripts/lib/verification-output.mjs", import.meta.url), script);
  const args = ["--input-type=module", "-e", 'import {createVerificationDirectory} from ' +
    JSON.stringify(pathToFileURL(script).href) + '; console.log(createVerificationDirectory("check"))'];
  const result = run(workspace, args);
  assert.equal(result.status, 0, result.stderr);
  const runRoot = dirname(result.stdout.trim());
  assert.equal(dirname(runRoot), join(workspace, "temp"));
  assert.match(runRoot.slice(-36), /^run-[a-f0-9]{32}$/);
  assert.equal(readFileSync(join(workspace, "temp", ".gitignore"), "utf8").trim(), "*");
  for (const wrong of ["relative", workspace, join(workspace, "temp"), join(workspace, "temp", "missing")]) {
    assert.notEqual(run(workspace, args, wrong).status, 0);
  }
  assert.deepEqual(readdirSync(workspace).sort(), ["scripts", "temp"]);
});

test("verification copies reject existing files, sidecars and external archive bindings", async () => {
  const dir = createVerificationDirectory("database");
  const source = new DatabaseSync(":memory:");
  try {
    source.exec("CREATE TABLE sample(a INTEGER); INSERT INTO sample VALUES(7)");
    const path = join(dir, "copy.sqlite");
    assert.ok(await backupVerificationDatabase(source, path) > 0);
    const check = new DatabaseSync(path, { readOnly: true });
    try { assert.equal(check.prepare("SELECT a FROM sample").get().a, 7); } finally { check.close(); }
    const bytes = readFileSync(path);
    await assert.rejects(backupVerificationDatabase(source, path), { code: "EEXIST" });
    assert.deepEqual(readFileSync(path), bytes);
    for (const suffix of ["-wal", "-shm", "-journal"]) {
      const next = join(dir, "other" + suffix + ".db");
      writeFileSync(next + suffix, "kept");
      await assert.rejects(backupVerificationDatabase(source, next), /sidecar/);
      assert.equal(existsSync(next), false);
    }
    source.exec("CREATE TABLE raw_archive_binding(singleton INTEGER PRIMARY KEY)");
    await assert.rejects(backupVerificationDatabase(source, join(dir, "bound.db")), /raw_archive_binding/);
    assert.equal(existsSync(join(dir, "bound.db")), false);
  } finally { source.close(); }
});

test("company collectors require fresh, in-scope paths and consumers require an explicit receipt", () => {
  const cwd = createVerificationDirectory("company-entry");
  const existing = newVerificationDatabase("company", join(cwd, "already.sqlite"));
  const root = resolve(import.meta.dirname, "../scripts");
  const runtimeProbe = `
    import { registerHooks } from "node:module";
    import { pathToFileURL } from "node:url";
    const stub = "export function createAtlasRuntime({config,endpointStatePath}) { " +
      "console.log(JSON.stringify([config.dbPath,config.collector.schedulerEnabled,config.endpointStatePath,endpointStatePath])); " +
      "throw Error('probe complete'); }";
    registerHooks({resolve(id, context, next) {
      if (id === "../src/atlasServer.js") return {shortCircuit:true, url:"data:text/javascript," + encodeURIComponent(stub)};
      return next(id,context);
    }});
    await import(pathToFileURL(process.argv[1]));
  `;
  for (const name of ["company", "company-news"]) {
    const collect = join(root, "collect-" + name + "-live-acceptance.mjs");
    const verify = join(root, "verify-" + name + "-acceptance.mjs");
    assert.equal(run(cwd, [verify], cwd).status, 2);
    const args = ["--input-type=module", "-e", runtimeProbe, collect];
    for (const invalid of [existing, join(dirname(cwd), "outside.db"), join(cwd, "wrong.txt")]) {
      assert.equal(run(cwd, [...args, invalid], cwd).status, 2);
    }
    const probe = run(cwd, args, cwd);
    assert.match(probe.stderr, /probe complete/);
    const [file, ...switches] = JSON.parse(probe.stdout);
    assert.equal(dirname(dirname(file)), cwd);
    assert.equal(existsSync(file), true);
    assert.deepEqual(switches, [false, null, null]);
  }
});
