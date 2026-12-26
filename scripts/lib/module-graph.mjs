import { isBuiltin } from "node:module";
import { posix } from "node:path";
import vm from "node:vm";

const provider = /^src\/(?:atlas(?:SourceRegistry|Adapters\w+|Http|Collection\w*|Collector)\.js|macro\/sources\/|sources\/(?!definition\.js$|finance\/usIssuerIdentity\.js$))/;
const transport = /^src\/atlas(?:Api|Mcp|Server)\.js$/;
const store = /^src\/(?:atlas(?:Schema|Store)|macro\/store)\.js$/;
const services = /^src\/atlas(?:Capabilities|SearchReader|SearchWorker)\.js$/;

// Rules apply transitively, so an intermediate utility cannot undo a boundary.
const boundaries = [
  [/^src\/contracts\//, name => !name.startsWith("src/contracts/")],
  [/^src\/(?:core\/|sources\/definition\.js|sources\/finance\/usIssuerIdentity\.js|macro\/statisticsDates\.js)/,
    name => store.test(name) || services.test(name) || transport.test(name) || provider.test(name)],
  [store, name => provider.test(name) || services.test(name) || transport.test(name)],
  [/^src\/(?:atlasNewsroom|newsroom\/(?!editionWorker)[^/]+|entities\/(?:coverage|companyIntelligence|equityReports|tracking(?:Schema|Rules|Read)?))\.js$/,
    name => provider.test(name) || store.test(name) || transport.test(name) || services.test(name)],
  [/^src\/atlasCapabilities\.js$/, name => provider.test(name) || store.test(name) || transport.test(name)],
  [/^src\/atlasSearchReader\.js$/, name => !/^src\/(?:contracts|core)\//.test(name)]
];

function imports(file, code) {
  if (!vm.SourceTextModule) throw new Error("Use npm run check:architecture to enable the Node module parser");
  // Parse ESM imports and re-exports without linking or evaluating the code.
  const parsed = new vm.SourceTextModule(code, { identifier: file });
  const names = new Set(parsed.moduleRequests?.map(item => item.specifier) ?? parsed.dependencySpecifiers);
  // Worker modules also use literal dynamic imports. Keep these visible even
  // though the ESM linker does not include them among static requests.
  for (const match of code.matchAll(/\bimport\s*\(\s*(?:(["'])([^"']+)\1\s*[,)])?/g)) {
    if (!match[2]) throw new Error("Use a literal dynamic import in " + file);
    names.add(match[2]);
  }
  return names;
}

function localFile(from, specifier, known) {
  const target = posix.join(posix.dirname(from), specifier);
  const scope = from.split("/")[0];
  if (!known.has(target)) throw new Error("Missing module or asset: " + from + " -> " + target);
  if (target.split("/")[0] !== scope && !(scope === "scripts" && target.startsWith("src/"))) {
    throw new Error("Invalid project dependency: " + from + " -> " + target);
  }
  return target;
}

export function checkGraph(graph) {
  const complete = new Set();
  const active = new Set();
  function visit(file) {
    if (complete.has(file)) return;
    if (active.has(file)) throw new Error("Import cycle: " + [...active, file].join(" -> "));
    active.add(file);
    for (const next of graph.get(file)) visit(next);
    active.delete(file);
    complete.add(file);
  }
  for (const file of graph.keys()) visit(file);
  for (const [scope, forbidden] of boundaries) {
    for (const file of graph.keys()) {
      if (!scope.test(file)) continue;
      const paths = new Map([[file, [file]]]);
      for (const [current, path] of paths) {
        for (const next of graph.get(current)) {
          if (paths.has(next)) continue;
          const chain = [...path, next];
          if (forbidden(next)) throw new Error("Module boundary: " + chain.join(" -> "));
          paths.set(next, chain);
        }
      }
    }
  }
}

export function moduleGraph(files, dependencies) {
  const graph = new Map();
  const workers = [];
  for (const [file, code] of files) {
    if (!/\.[cm]?js$/.test(file)) continue;
    const edges = new Set();
    for (const specifier of imports(file, code)) {
      if (specifier.startsWith(".")) {
        edges.add(localFile(file, specifier, files));
      } else {
        const pkg = specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/");
        if (file.startsWith("public/") || file.startsWith("src/contracts/") || (!isBuiltin(specifier) && !Object.hasOwn(dependencies, pkg))) {
          throw new Error("Undeclared dependency: " + file + " -> " + specifier);
        }
      }
    }
    // A child process must ship with the release, but does not load in its parent.
    for (const match of code.matchAll(/new\s+URL\(\s*(["'])(\.[^"']+\.m?js)\1\s*,\s*import\.meta\.url\s*\)/g)) {
      workers.push([file, localFile(file, match[2], files)]);
    }
    graph.set(file, edges);
  }
  checkGraph(graph);
  return { graph, workers };
}
