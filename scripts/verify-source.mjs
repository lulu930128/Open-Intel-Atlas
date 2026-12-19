import { projectRoot } from "./lib/repository-files.mjs";
import { verifySource } from "./lib/release-source.mjs";

const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || args[0] !== "--staged")) {
  throw new Error("Usage: node scripts/verify-source.mjs [--staged]");
}
try {
  console.log(JSON.stringify(verifySource(projectRoot, args.includes("--staged"))));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
