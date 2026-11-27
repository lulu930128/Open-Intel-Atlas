import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { openAtlasStore } from "./atlasStore.js";

// The canonical store owns the definition of each count. The HTTP loop only
// reads the last complete snapshot while a read-only WAL reader refreshes it.
export function createStorageStats(store, refreshMs) {
  let snapshot, worker, lastAttempt = 0, closed = false;
  const capture = () => ({ ...store.getStats(), as_of: new Date().toISOString() });
  return {
    initialize() { snapshot = capture(); },
    read() {
      if (!snapshot || store.dbPath === ":memory:") snapshot = capture();
      if (!closed && !worker && store.dbPath !== ":memory:" &&
          Date.now() - Math.max(lastAttempt, Date.parse(snapshot.as_of)) >= refreshMs) {
        lastAttempt = Date.now();
        worker = new Worker(new URL(import.meta.url), { workerData: { dbPath: store.dbPath }, execArgv: [] });
        worker.once("message", value => { snapshot = value; });
        worker.once("error", error => console.error("[atlas] storage statistics refresh failed", error.message));
        worker.once("exit", () => { worker = null; });
      }
      return snapshot;
    },
    async close() { closed = true; if (worker) await worker.terminate(); }
  };
}

if (!isMainThread && workerData?.dbPath && parentPort) {
  const store = openAtlasStore(workerData.dbPath, { readOnly: true });
  try {
    store.db.exec("BEGIN");
    parentPort.postMessage({ ...store.getStats(), as_of: new Date().toISOString() });
  } finally { store.close(); }
}
