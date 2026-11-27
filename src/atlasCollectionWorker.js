import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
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
    collector: {status: () => ({...snapshot.collector,observed_at:snapshot.as_of}), runSource: id => request("runSource",id), runCycle: () => request("runCycle")},
    scheduler: {enabled: snapshot.scheduler.enabled, status: () => ({...snapshot.scheduler,observed_at:snapshot.as_of}),
      requestRun: ids => request("requestRun",ids),
      async stop() { stopping = true; const exit = once(worker,"exit"); await request("stop"); await exit; }}
  };
}

if (!isMainThread && workerData?.role === "atlas-collection") {
  const config = loadConfig(), registry = buildSourceRegistry(config);
  const store = openAtlasStore(config.dbPath);
  const {scheduler,collector} = createCollection({config,registry,store,clock:() => new Date()});
  let stopping = false, archiveTimer;
  const publish = () => parentPort.postMessage({snapshot: {as_of:new Date().toISOString(),collector:collector.status(),scheduler:scheduler.status()}});
  const timer = setInterval(publish, Math.min(config.collector.pollMs,1000));
  const active = new Set();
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
        clearImmediate(archiveTimer);
        clearTimeout(archiveTimer);
        await scheduler.stop();
        await Promise.allSettled(active);
        store.close();
      } else if (stopping) throw new Error("Atlas collection owner is stopping");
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
}
