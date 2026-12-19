import { lstatSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

export const projectRoot = resolve(import.meta.dirname, "../..");
export const sourceRoots = ["src", "public", "scripts", "test"];
export const rootInputs = [
  "package.json", "package-lock.json", ".env.example", ".gitattributes", ".gitignore",
  "manosaba_icon_56x56_under10KB.png"
];

// Enumerate the checkout, including Git-ignored source files. Never follow
// directory links, read runtime state or use a Git index to discover new files.
export function sourceFiles(root, directories = sourceRoots) {
  const files = [];
  function walk(path) {
    const stat = lstatSync(join(root, path));
    if (stat.isSymbolicLink()) throw new Error("Linked source path: " + path);
    if (stat.isFile()) {
      files.push(path);
    } else if (stat.isDirectory()) {
      for (const entry of readdirSync(join(root, path))) walk(path + "/" + entry);
    } else {
      throw new Error("Unexpected source file type: " + path);
    }
  }
  for (const directory of directories) walk(directory);
  return files.sort();
}
