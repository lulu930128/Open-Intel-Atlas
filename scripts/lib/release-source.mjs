import { execFileSync } from "node:child_process";
import { lstatSync, realpathSync } from "node:fs";
import { join, relative } from "node:path";
import { rootInputs, sourceFiles, sourceRoots } from "./repository-files.mjs";

// Files reached from outside the module graph (scheduled tasks, worker forks,
// web entry points and published commands) must survive even a clean deletion.
export const requiredEntries = [
  ...rootInputs,
  "scripts/compute-topics.mjs","scripts/lib/topic-bundle.mjs","scripts/lib/topic-snapshot.mjs",
  "scripts/measure-topics.mjs","scripts/lib/topic-hub.mjs",
  "scripts/stage-capacity.py","scripts/switch-capacity.ps1",
  "scripts/compact-atlas.py","scripts/audit-capacity.py","scripts/capacity-inventory.py",
  "scripts/profile-capacity.mjs","scripts/verify-capacity-backup.py","scripts/verify-legacy-capacity.py","scripts/capacity-progress.py",
  "scripts/verify-capacity.mjs","src/entities/researchStorage.sql",
  "scripts/repair-gdacs-p37.mjs", "src/atlasStore.js", "src/atlasPromotion.js",
  "src/entities/issuerPeriods.js", "src/sources/finance/issuerHistory.js",
  "scripts/collect-p16-recovery.py", "scripts/backup-p16.py", "scripts/switch-p16.ps1", "scripts/p16-checkpoint.py", "scripts/p16-archive-reader.py",
  "scripts/p16-history.py", "scripts/verify-p16-live.mjs", "scripts/verify-p16-recovery.mjs", "scripts/verify-watch-restart.mjs",
  "scripts/verify-p16-rollback.mjs", "scripts/audit-p16-yahoo.py", "scripts/audit-p16-recovery.mjs", "scripts/audit-yahoo-index-r3.mjs",
  "scripts/atlas-scheduled.pyw", "scripts/atlas-tray-recovery.ps1", "scripts/atlas-tray.ps1",
  "scripts/install-atlas-logon-task.ps1", "scripts/start-atlas-tray.vbs", "scripts/run-atlas.ps1",
  "src/documents/readerIndex.js", "src/documents/readerGeo.js", "src/documents/readerCategories.js",
  "src/atlasMcp.js", "src/atlasSourceRegistry.js", "src/sources/finance/usIssuerNews.js",
  "test/reader-media-release.test.js", "test/reader-general.test.js", "test/reader-feed-media.test.js",
  "test/ai-reader-sources.test.js", "test/ai-reader-sources-live.mjs",
  "test/ai-reader-replay.mjs", "test/ai-ranking.test.js", "test/reader-ai.test.js",
  "src/documents/readerRanking.js", "src/documents/readerStories.js", "src/atlasNewsroom.js",
  "src/documents/media.js","src/documents/mediaMetadata.js","src/sources/news/feedMedia.js",
  "src/sources/news/officialMedia.js","src/sources/news/academicMedia.js","src/sources/news/mediaRecovery.js","scripts/audit-media.mjs",
  "src/documents/projection.js", "src/documents/timeline.js", "src/atlasTopics.js",
  "src/atlasHttpWorker.js", "src/atlasRecovery.js", "src/sources/expanded/index.js",
  "src/atlasServer.js", "src/atlasSearchReader.js", "src/atlasSearchWorker.js",
  "src/atlasCollectionWorker.js", "src/newsroom/editionWorker.js", "src/newsroom/daily.js",
  "src/entities/tracking.js", "src/entities/trackingSchema.js", "src/entities/trackingRules.js", "src/entities/trackingRead.js",
  "public/index.html", "public/domain.html", "public/stocks.html", "public/macro.html",
  "public/atlas.html", "public/atlas/world-countries-lite.geojson",
  "public/wire.html", "public/wire.css", "public/wire.js"
];

const protectedPath = /(?:^|\/)(?:node_modules|data|logs|\.tmp|temp|__pycache__)(?:\/|$)|(?:^|\/)\.env(?:\.|$)|\.(?:db|sqlite3?|pyc|log)(?:-(?:wal|shm|journal))?$/i;
const governed = path => rootInputs.includes(path) || sourceRoots.includes(path.split("/")[0]);

function git(root, args, input) {
  return execFileSync("git", args, { cwd: root, input, windowsHide: true, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
}

export function gitManifest(output) {
  const manifest = new Map();
  for (const record of output.split("\0").filter(Boolean)) {
    const match = /^(100644|100755) (?:blob ([a-f0-9]+)|([a-f0-9]+) 0)\t([^\r\n\t]+)$/.exec(record);
    if (!match) throw new Error("Release contains a link, unresolved entry or unsupported Git path");
    const [, , head, staged, file] = match;
    if (file !== ".env.example" && protectedPath.test(file)) throw new Error("Private or generated path in Git: " + file);
    if (governed(file)) manifest.set(file, staged || head);
  }
  return manifest;
}

export function compareSource(expected, actual, required = requiredEntries) {
  const errors = [];
  for (const file of required) if (!expected.has(file)) errors.push("Missing release entry: " + file);
  for (const [file, object] of expected) {
    if (!actual.has(file)) errors.push("Missing on disk: " + file);
    else if (actual.get(file) !== object) errors.push("Content differs: " + file);
  }
  for (const file of actual.keys()) {
    if (!expected.has(file)) errors.push("Outside Git snapshot: " + file);
  }
  return errors;
}

// Read Git's actual clean-filtered object IDs in one process. No writes to the
// index or object store, and no reliance on status, mtime or assume-unchanged.
function diskManifest(root, expected) {
  const paths = sourceFiles(root);
  for (const file of rootInputs) {
    const stat = lstatSync(join(root, file), { throwIfNoEntry: false });
    if (stat && !stat.isFile()) throw new Error("Unexpected release input: " + file);
    if (stat) paths.push(file);
  }
  const disk = new Map(paths.map(path => [path, null]));
  // Unknown files are reported by name only. Never pass their contents to Git.
  const known = paths.filter(file => expected.has(file));
  if (known.length) {
    const hashes = git(root, ["hash-object", "--stdin-paths"], known.join("\n") + "\n").trim().split(/\r?\n/);
    if (hashes.length !== known.length) throw new Error("Incomplete Git object readback");
    known.forEach((path, i) => disk.set(path, hashes[i]));
  }
  return disk;
}

export function verifySource(root, staged = false) {
  const gitRoot = git(root, ["rev-parse", "--show-toplevel"]).trim();
  if (relative(realpathSync(root), realpathSync(gitRoot))) throw new Error("Run source verification in the owning checkout");
  const oid = () => git(root, ["rev-parse", "--verify", "HEAD"]).trim();
  const commit = oid();
  const snapshot = () => gitManifest(git(root, staged
    ? ["ls-files", "--stage", "-z"]
    : ["ls-tree", "-r", "--full-tree", "-z", commit]));
  const expected = snapshot();
  const disk = diskManifest(root, expected);
  const errors = compareSource(expected, disk);
  if (staged) errors.push(...compareSource(expected, snapshot()));
  if (oid() !== commit) errors.push("HEAD changed during source verification");
  if (errors.length) throw new Error(errors.join("\n"));
  return { snapshot: staged ? "index" : "HEAD", commit, checked_files: disk.size };
}
