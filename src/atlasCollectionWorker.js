import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { createWorkerHttpClient } from "./atlasHttp.js";
import { rebuildBatch, projectionBudget } from "./documents/projection.js";
import { writeWatch } from "./documents/timeline.js";
import { once } from "node:events";
import { createCollection } from "./atlasCollection.js";
import { openAtlasStore } from "./atlasStore.js";
import { buildSourceRegistry } from "./atlasSourceRegistry.js";
import { loadConfig } from "./config.js";

// Production has one lease owner and one ingestion connection in this worker.
// HTTP only reads WAL snapshots. A worker failure returns control to the tray.
export async function startCollectionWorker() {
  const worker = new Worker(new URL(import.meta.url), { workerData: { role: "atlas-collection" }, execArgv: [] });
  const pending = new Map();
  let nextId = 0, snapshot, stopping = false;
  worker.on("message", m => {
    if (m.snapshot) snapshot = m.snapshot;
    if (!pending.has(m.id)) return;
    const {resolve,reject} = pending.get(m.id);
    pending.delete(m.id);
    if (m.error) reject(new Error(m.error)); else resolve(m.result);
  });
  worker.on("exit", code => {
    for (const p of pending.values()) p.reject(new Error("Atlas collection worker exited"));
    pending.clear();
    if (!stopping) throw new Error("Atlas collection owner exited with code "+code);
  });
  await once(worker, "message");
  function request(method, args) {
    const id = ++nextId;
    return new Promise((resolve,reject) => {
      pending.set(id,{resolve,reject});
      worker.postMessage({id,method,args});
    });
  }
  return {
    collector: {reportMediaFailure: data => request("reportMediaFailure",data), writeWatch: data => request("writeWatch",data), status: () => ({...snapshot.collector,observed_at:snapshot.as_of}), runSource: id => request("runSource",id), runCycle: () => request("runCycle")},
    scheduler: {enabled: snapshot.scheduler.enabled, status: () => ({...snapshot.scheduler,observed_at:snapshot.as_of}),
      requestRun: ids => request("requestRun",ids),
      async stop() { stopping = true; const exit = once(worker,"exit"); await request("stop"); await exit; }}
  };
}

if (!isMainThread && workerData?.role === "atlas-collection") {
  const config = loadConfig(), registry = buildSourceRegistry(config);
  const store = openAtlasStore(config.dbPath);
  // Keep hot projection / evidence index pages in the writer across batches.
  store.db.exec("PRAGMA cache_size=-65536");
  const restoreBudget=projectionBudget(store.db);
  // Establish the writable archive binding before the HTTP/edition readers
  // open their connections. A transient failure leaves work due for tick().
  store.externalRaw?.status();
  const http = createWorkerHttpClient(config.http);
  const {scheduler,collector} = createCollection({config,registry,store,clock:() => new Date(),options:{http}});
  let stopping = false, archiveTimer;
  const projection = {batch_ms:0,max_batch_ms:0,deferred:0,wal_pending_pages:0};
  const publish = () => parentPort.postMessage({snapshot: {as_of:new Date().toISOString(),collector:collector.status(),
    scheduler:{...scheduler.status(),projection}}});
  const timer = setInterval(publish, Math.min(config.collector.pollMs,1000));
  const active = new Set();
  let rebuildTimer, checkIn = 0, deferredSince = 0;
  // Avoid accumulating hundreds of MB of uncheckpointed pages behind a
  // long-lived snapshot. PASSIVE never waits for a reader to release its lock.
  // Bound the pause even when a consumer keeps its transaction open.
  function backlogged() {
    if (checkIn-- > 0 || !store.db.prepare("SELECT 1 FROM topic_changes LIMIT 1 OFFSET 160").get()) return false;
    const {log,checkpointed} = store.db.prepare("PRAGMA wal_checkpoint(PASSIVE)").get();
    projection.wal_pending_pages = Math.max(0,log-checkpointed);
    if (projection.wal_pending_pages > 4096) {
      deferredSince ||= Date.now();
      if (Date.now()-deferredSince < 5000) {
        projection.deferred++;
        return true;
      }
    } else checkIn=7;
    deferredSince=0;
    return false;
  }
  function project() {
    if (stopping) return;
    let delay = 1000;
    try {
      if (backlogged()) delay = 250;
      else {
        const start=performance.now();
        const state = rebuildBatch(store.db,160);
        restoreBudget(state);
        if (state.remaining || state.readerRepairPending) {
          projection.batch_ms=Math.round(performance.now()-start);
          projection.max_batch_ms=Math.max(projection.max_batch_ms,projection.batch_ms);
          delay=15;
        }
      }
    } catch (error) {
      console.error("[atlas] topic batch interrupted",error.message);
      delay = 15000;
    }
    rebuildTimer = setTimeout(project,delay);
  }
  function archive() {
    if (stopping) return;
    try {
      if (store.transaction(() => store.rawArchive.drainSlice(10))) archiveTimer = setImmediate(archive);
    } catch (error) {
      console.error("[atlas] raw migration interrupted",error.message);
      if (/locked|busy/i.test(error.message)) archiveTimer = setTimeout(archive,config.collector.pollMs);
      else throw error;
    }
  }
  parentPort.on("message", async ({id,method,args}) => {
    try {
      let result;
      if (method === "stop") {
        stopping = true;
        clearInterval(timer);
        clearTimeout(rebuildTimer);
        clearImmediate(archiveTimer);
        clearTimeout(archiveTimer);
        await scheduler.stop();
        await Promise.allSettled(active);
        await http.close();
        store.close();
      } else if (stopping) throw new Error("Atlas collection owner is stopping");
      else if (method === "reportMediaFailure") result = store.reportMediaFailure(args);
      else if (method === "writeWatch") result = writeWatch(store.db,args);
      else if (method === "requestRun") result = scheduler.requestRun(args);
      else {
        if (!["runSource","runCycle"].includes(method)) throw new Error("Unknown collection operation");
        const run = collector[method](args);
        active.add(run);
        try { result = await run; } finally { active.delete(run); }
      }
      if (!stopping) publish();
      parentPort.postMessage({id,result});
      if (method === "stop") parentPort.close();
    } catch (error) { parentPort.postMessage({id,error:error.message}); }
  });
  publish();
  archiveTimer = setImmediate(archive);
  rebuildTimer = setTimeout(project,200);
}
