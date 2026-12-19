import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { projectRoot, sourceFiles } from "./lib/repository-files.mjs";
import { moduleGraph } from "./lib/module-graph.mjs";

const read = file => readFileSync(join(projectRoot, file), "utf8");
const paths = sourceFiles(projectRoot, ["src", "scripts", "public"]);
const files = new Map(paths.filter(file => /\.[cm]?js$/.test(file)).map(file => [file, read(file)]));
const { graph, workers } = moduleGraph(files, JSON.parse(read("package.json")).dependencies);

let assets = 0;
for (const file of paths.filter(path => /^public\/.*\.(html|css)$/.test(path))) {
  const references = file.endsWith(".html")
    ? /<(?:script|link|img)\b[^>]*?\b(?:src|href)=["']([^"']+)["']/gi
    : /url\(\s*["']?([^"')\s]+)["']?\s*\)/gi;
  for (const [, ref] of read(file).matchAll(references)) {
    if (/^(?:#|https?:|data:|\/\/)/i.test(ref)) continue;
    const base = ref.startsWith("/") ? "public" : posix.dirname(file);
    const asset = posix.join(base, ref.split(/[?#]/)[0]);
    if (!paths.includes(asset) || !asset.startsWith("public/")) throw new Error("Missing asset: " + file + " -> " + asset);
    assets++;
  }
}

const edges = [...graph.values()].reduce((sum, entries) => sum + entries.size, 0);
console.log("Architecture passed (%d modules, %d local imports, %d worker URLs, %d static assets).",
  graph.size, edges, workers.length, assets);
