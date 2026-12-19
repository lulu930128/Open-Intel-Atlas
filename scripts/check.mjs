import { spawnSync } from "node:child_process";
import { projectRoot, sourceFiles } from "./lib/repository-files.mjs";

const files = sourceFiles(projectRoot).filter(file => /\.[cm]?js$/.test(file));

for (const file of files) {
  const result = spawnSync(process.execPath, ["--check", file], { cwd: projectRoot, stdio: "inherit", windowsHide: true });
  if (result.status !== 0) process.exit(result.status || 1);
}

console.log(`Syntax check passed (${files.length} files).`);
