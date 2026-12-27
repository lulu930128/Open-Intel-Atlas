import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

let standaloneRun;
const projectTemp = resolve(import.meta.dirname, "../../temp");

function descendant(parent, path) {
  const suffix = relative(parent, path);
  if (isAbsolute(suffix) || suffix === ".." || suffix.startsWith(".." + sep)) {
    throw new Error("Verification output must stay under the project's temp directory");
  }
  return suffix;
}

function checkDirectory(path) {
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || relative(path, realpathSync.native(path)) !== "") {
    throw new Error("Verification output requires a plain directory");
  }
}

function checkDescendants(root, suffix) {
  let directory = root;
  for (const part of suffix.split(sep).filter(Boolean)) {
    directory = join(directory, part);
    checkDirectory(directory);
  }
  return directory;
}

// A checkout without the shared test runner still gets project-local scratch space.
// An explicit runner directory must already exist and is never silently replaced.
export function verificationRoot() {
  const base = process.env.PROJECT_TEST_TEMP ?? projectTemp;
  if (!isAbsolute(base)) throw new Error("PROJECT_TEST_TEMP must be an absolute directory");
  const suffix = descendant(projectTemp, base);
  if (!lstatSync(projectTemp, { throwIfNoEntry: false })) {
    if (process.env.PROJECT_TEST_TEMP !== undefined) throw new Error("Missing project temp directory");
    mkdirSync(projectTemp, { recursive: true });
  }
  checkDirectory(projectTemp);
  if (process.env.PROJECT_TEST_TEMP === undefined) {
    try {
      writeFileSync(join(projectTemp, ".gitignore"), "*\n", { flag: "wx" });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    if (!standaloneRun) {
      const run = join(projectTemp, "run-" + randomUUID().replaceAll("-", ""));
      mkdirSync(run);
      standaloneRun = run;
    }
    return checkDescendants(projectTemp, descendant(projectTemp, standaloneRun));
  }
  if (!suffix) throw new Error("PROJECT_TEST_TEMP must name a dedicated run");
  return checkDescendants(projectTemp, suffix);
}

export function createVerificationDirectory(label) {
  if (typeof label !== "string" || !/^[a-z0-9][a-z0-9_-]{0,64}$/i.test(label)) {
    throw new Error("Invalid verification directory label");
  }
  return mkdtempSync(join(verificationRoot(), label + "-"));
}

export function assertVerificationDirectory(directory) {
  if (!isAbsolute(directory)) throw new Error("Expected an absolute verification directory");
  const root = verificationRoot();
  const suffix = descendant(root, directory);
  if (!suffix && root === projectTemp) throw new Error("Use a dedicated verification directory");
  checkDescendants(root, suffix);
}
