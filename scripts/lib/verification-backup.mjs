import { execFileSync } from "node:child_process";
import { closeSync, lstatSync, openSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { assertVerificationDirectory, createVerificationDirectory } from "./verification-output.mjs";

function requireStandaloneDatabase(db) {
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='raw_archive_binding'").get()) {
    throw new Error("A verification copy cannot inherit raw_archive_binding. Use a standalone fixture.");
  }
}

function reserveEmptyFile(destination) {
  if (resolve(destination) !== destination) throw new Error("Expected a normalized verification path");
  assertVerificationDirectory(dirname(destination));
  if (!/^[a-z0-9][a-z0-9_.-]*\.(?:sqlite3?|db)$/i.test(basename(destination))) throw new Error("Invalid verification filename");
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    if (lstatSync(destination + suffix, { throwIfNoEntry: false })) throw new Error("Existing SQLite sidecar");
  }
  closeSync(openSync(destination, "wx", 0o600));
  return destination;
}

export function newVerificationDatabase(label, requestedPath) {
  const path = requestedPath ? resolve(requestedPath) : join(createVerificationDirectory(label), "atlas.sqlite");
  return reserveEmptyFile(path);
}

// Raw-bound fixtures must use the same manifest, digest and rebinding checks
// as an offline recovery, without ever inheriting a writable production path.
export function restoreVerificationPair(checkpoint, seed) {
  const root = createVerificationDirectory("recovery");
  const pair = join(root,"pair");
  const args = ["-B",resolve(import.meta.dirname,"../backup-p16.py"),resolve(checkpoint),"--restore-pair",pair];
  if (seed) args.push("--seed",resolve(seed));
  const receipt = JSON.parse(execFileSync("python",args,{encoding:"utf8"}));
  if (!receipt.verified || !receipt.pair) throw new Error("unverified recovery");
  return {main:join(pair,"original.db"),raw:join(pair,"raw.db"),receipt};
}

// Only for writable, disposable verification copies. Production backups have
// separate ownership and must preserve the binding to the external archive.
export async function backupVerificationDatabase(source, destination) {
  requireStandaloneDatabase(source);
  reserveEmptyFile(destination);
  const pages = await backup(source, destination);
  // A concurrent migration could have installed the binding while copying.
  const snapshot = new DatabaseSync(destination, { readOnly: true });
  try {
    requireStandaloneDatabase(snapshot);
  } finally {
    snapshot.close();
  }
  return pages;
}
