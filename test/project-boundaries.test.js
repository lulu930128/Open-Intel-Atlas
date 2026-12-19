import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { checkGraph } from "../scripts/lib/module-graph.mjs";
import { compareSource, gitManifest, requiredEntries } from "../scripts/lib/release-source.mjs";
import { projectRoot, sourceFiles } from "../scripts/lib/repository-files.mjs";
import { createVerificationDirectory } from "../scripts/lib/verification-output.mjs";

test("release guard covers external entry points, deleted files, dirty bytes and ignored code", () => {
  const files = new Map(requiredEntries.map(path => [path, "a"]));
  const disk = new Map(files);
  const entry = "scripts/atlas-scheduled.pyw";
  files.delete(entry);
  disk.delete(entry);
  disk.delete("src/atlasSearchWorker.js");
  disk.set("src/atlasSearchReader.js", "b");
  disk.set("src/forgotten.js", "c");
  assert.deepEqual(compareSource(files, disk), [
    "Missing release entry: scripts/atlas-scheduled.pyw", "Content differs: src/atlasSearchReader.js",
    "Missing on disk: src/atlasSearchWorker.js", "Outside Git snapshot: src/forgotten.js"
  ]);
  const fixture = createVerificationDirectory("release-guard");
  mkdirSync(join(fixture, "src"));
  writeFileSync(join(fixture, ".gitignore"), "src/forgotten.js\n");
  writeFileSync(join(fixture, "src", "forgotten.js"), "export {};");
  assert.deepEqual(sourceFiles(fixture, ["src"]), ["src/forgotten.js"]);
});

test("Git manifest handles spaces and rejects private material, links and unresolved entries", () => {
  const head = gitManifest("100644 blob aa\tsrc/my module.js\0");
  const staged = gitManifest("100644 aa 0\tsrc/my module.js\0");
  assert.deepEqual([...head], [["src/my module.js", "aa"]]);
  assert.deepEqual(head, staged);
  assert.doesNotThrow(() => gitManifest("100644 blob bb\t.env.example\0"));
  for (const name of [".env", ".env.local", "test/.env.production", "data/db/private", "temp/x", ".tmp/old",
    "archive.sqlite-wal", "server.log", "node_modules/pkg/index.js"]) {
    assert.throws(() => gitManifest("100644 blob cc\t" + name + "\0"), /Private or generated/);
  }
  for (const entry of ["120000 blob aa", "100644 bb 2"]) {
    assert.throws(() => gitManifest(entry + "\tsrc/path.js\0"), /unresolved/);
  }
});

test("module graph rejects cycles and indirect imports across storage and transport boundaries", () => {
  const graph = new Map([
    ["src/atlasStore.js", ["src/shared.js"]], ["src/shared.js", ["src/sources/definition.js"]],
    ["src/sources/definition.js", []], ["src/atlasSourceRegistry.js", []]
  ]);
  assert.doesNotThrow(() => checkGraph(graph));
  graph.set("src/shared.js", ["src/atlasSourceRegistry.js"]);
  assert.throws(() => checkGraph(graph), /atlasStore.js -> src\/shared.js -> src\/atlasSourceRegistry.js/);
  graph.set("src/shared.js", ["src/atlasStore.js"]);
  assert.throws(() => checkGraph(graph), /Import cycle/);
  for (const entry of ["src/contracts/consumer.js", "src/newsroom/storyGroups.js", "src/atlasSearchReader.js"]) {
    assert.throws(() => checkGraph(new Map([[entry, ["src/atlasApi.js"]], ["src/atlasApi.js", []]])), /boundary/);
  }
});

test("architecture checks parse re-exports, dynamic readers and child entry points without running them", () => {
  const main = new URL("../scripts/lib/module-graph.mjs", import.meta.url).href;
  const script = `
    import assert from "node:assert/strict";
    import { moduleGraph } from ${JSON.stringify(main)};
    const files = new Map([
      ["src/one.js", "export { item } from './two.js'; await import('./two.js'); new URL('./child.js', import.meta.url)"],
      ["src/two.js", "throw Error('do not run'); export const item = 1"],
      ["src/child.js", ""]
    ]);
    const result = moduleGraph(files, {});
    assert.deepEqual(result.workers, [["src/one.js", "src/child.js"]]);
    assert.deepEqual([...result.graph.get("src/one.js")], ["src/two.js"]);
    files.delete("src/child.js");
    assert.throws(() => moduleGraph(files, {}), /child.js/);
    files.set("src/one.js", "await import('./removed.js')");
    assert.throws(() => moduleGraph(files, {}), /removed.js/);
    files.set("src/one.js", "await import(variable)");
    assert.throws(() => moduleGraph(files, {}), /literal/);
    files.set("src/one.js", "import 'unlisted'");
    assert.throws(() => moduleGraph(files, {}), /Undeclared/);
    files.set("src/one.js", "export * from '../public/ui.js'");
    files.set("public/ui.js", "");
    assert.throws(() => moduleGraph(files, {}), /Invalid project/);
  `;
  const result = spawnSync(process.execPath, ["--experimental-vm-modules", "--input-type=module", "-e", script],
    { encoding: "utf8", windowsHide: true, timeout: 10000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});

test("verification entry points keep generated files out of runtime, backups and legacy scratch", () => {
  const entries = sourceFiles(projectRoot, ["scripts"]).filter(path => /^scripts\/(?:verify-|collect-|audit-|preview-).*\.mjs$/.test(path));
  entries.push(...["layout", "interactions"].map(name => "docs/agent-runs/atlas-v2-newsroom/verify-" + name + ".mjs"));
  for (const path of entries) {
    const source = readFileSync(join(projectRoot, path), "utf8");
    assert.doesNotMatch(source, /(?:\.tmp[\\/]|data[\\/]runtime[\\/]|data[\\/]db[\\/]backups|\btmpdir\s*\()/, path);
    assert.doesNotMatch(source, /copyFile(?:Sync)?\([^\n]*\.env/, path);
  }
});
