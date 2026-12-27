import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, relative } from "node:path";
import { createVerificationDirectory } from "./lib/verification-output.mjs";
import { projectRoot, rootInputs, sourceFiles } from "./lib/repository-files.mjs";
import { verifySource } from "./lib/release-source.mjs";
import { sourceFingerprint } from "../src/atlasSourceFingerprint.js";

const snapshot = verifySource(projectRoot);
const npm = process.env.npm_execpath;
if (!npm) throw new Error("Run via npm run verify:rebuild");
const directory = createVerificationDirectory("rebuild");
const checkout = join(directory, "source");
const archive = join(directory, "source.tar");
mkdirSync(checkout);
console.log("Rebuilding", snapshot.commit, "in", checkout);

const command = { cwd: projectRoot, windowsHide: true, stdio: "inherit" };
execFileSync("git", ["archive", "--format=tar", "--output", archive, snapshot.commit], command);
execFileSync("tar", ["-xf", archive, "-C", checkout], command);
for (const path of [".git", ".env", "data", "logs", ".tmp", "temp", "node_modules"]) {
  assert.ok(!existsSync(join(checkout, path)), "Unexpected archive entry " + path);
}
const files = sourceFiles(projectRoot);
assert.deepEqual(sourceFiles(checkout), files);
for (const path of [...rootInputs, ...files]) {
  const normalized = root => readFileSync(join(root, path)).toString("latin1").replace(/\r\n/g, "\n");
  assert.ok(normalized(checkout) === normalized(projectRoot), "Archive differs from checkout: " + path);
}
const fingerprint = sourceFingerprint(checkout);
assert.deepEqual(fingerprint, sourceFingerprint(projectRoot));

// The export is inside the parent run lock. The nested project only accepts a
// temp root belonging to itself. No production environment or user npmrc.
const base = join(checkout, "temp");
mkdirSync(base);
const temp = join(base, "run-" + crypto.randomUUID().replaceAll("-", ""));
mkdirSync(temp);
writeFileSync(join(base, ".gitignore"), "*\n", { flag: "wx" });
const { SystemRoot, SystemDrive, ProgramData, ComSpec } = process.env;
const drive = SystemDrive || "C:";
const env = {
  SystemRoot, WINDIR: SystemRoot, SystemDrive: drive, ComSpec,
  ProgramData: ProgramData?.replace(/%SystemDrive%/i, drive) || drive + "\\ProgramData",
  PATH: [dirname(process.execPath), ...process.env.PATH.split(delimiter)
    .filter(entry => entry && !/(?:^|[\\/])node_modules(?:[\\/]|$)/i.test(entry))].join(delimiter),
  PROJECT_TEST_TEMP: temp, TEMP: temp, TMP: temp, TMPDIR: temp, HOME: temp, USERPROFILE: temp,
  npm_config_userconfig: join(temp, "user.npmrc"), npm_config_globalconfig: join(temp, "global.npmrc"),
  npm_config_cache: join(temp, "npm-cache"), npm_config_logs_dir: join(temp, "npm-logs"),
  npm_config_update_notifier: "false", npm_config_audit: "false", npm_config_fund: "false",
  PYTHONDONTWRITEBYTECODE: "1"
};
const run = (...args) => execFileSync(process.execPath, [npm, ...args], { ...command, cwd: checkout, env });
run("ci", "--ignore-scripts", "--prefer-offline", "--fetch-retries=1");

// A nested export must not silently borrow the original checkout's modules.
const json = file => JSON.parse(readFileSync(join(checkout, file), "utf8"));
const packages = json("package-lock.json").packages;
let installed = 0;
for (const [path, spec] of Object.entries(packages)) {
  if (!path || (spec.optional && !existsSync(join(checkout, path)))) continue;
  assert.ok(path.startsWith("node_modules/") && !path.split("/").includes(".."));
  assert.equal(relative(join(checkout, path), realpathSync(join(checkout, path))), "", "Linked package " + path);
  assert.equal(json(path + "/package.json").version, spec.version, "Version mismatch for " + path);
  installed++;
}
const entries = readdirSync(checkout).sort();
run("run", "verify");
assert.deepEqual(readdirSync(checkout).sort(), entries, "Tests added files outside temp");
assert.deepEqual(sourceFiles(checkout), files);
assert.deepEqual(sourceFingerprint(checkout), fingerprint);
assert.deepEqual(verifySource(projectRoot), snapshot, "Checkout changed during rebuild");
const result = { ...snapshot, installed, fingerprint: fingerprint.digest, tests: "passed", directory };
writeFileSync(join(directory, "rebuild.json"), JSON.stringify(result, null, 2) + "\n", { flag: "wx" });
console.log(JSON.stringify(result));
