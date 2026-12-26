import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { dailyReader } from "./daily.js";
import { loadConfig } from "../config.js";
import { openAtlasStore } from "../atlasStore.js";
import { createAtlasCapabilities } from "../atlasCapabilities.js";
import { createLocalSummaries } from "./localSummaries.js";

const PERIOD = 30000;
const ROLE = "newsroom-reader";

// In production, one read-only worker prepares both the home brief and the OLA
// edition. Never put synchronous story matching, or the model, on the HTTP loop.
// The parent holds only an unmodified, time-bounded envelope from that worker.
export function startEditionReader({ dbPath, contentUsageContext, newsroomModel }) {
  let worker, nextStart, stopping = false, latest, ready, notify;
  const warn = () => console.warn("[atlas] edition reader failed, using direct read");
  function offline() {
    worker = undefined;
    latest = null;
    notify();
    if (!stopping) nextStart = setTimeout(start, PERIOD);
  }
  function start() {
    if (stopping) return;
    latest = null;
    ready = new Promise(resolve => { notify = resolve; });
    try {
      worker = new Worker(new URL(import.meta.url), {
        workerData: { role: ROLE, dbPath, contentUsageContext, newsroomModel }, execArgv: []
      });
    } catch {
      // A synchronous constructor failure emits neither "error" nor "exit".
      warn();
      offline();
      return;
    }
    worker.on("message", edition => {
      latest = edition;
      notify();
    });
    worker.on("error", warn);
    worker.once("exit", offline);
  }
  start();
  return {
    async read() {
      if (!latest && worker && !stopping) {
        let timer;
        await Promise.race([ready, new Promise(resolve => { timer = setTimeout(resolve, 1500); })]);
        clearTimeout(timer);
      }
      const age = Date.now() - Date.parse(latest?.generated_at);
      return age >= 0 && age < PERIOD * 2 ? latest : null;
    },
    async close() {
      stopping = true;
      clearTimeout(nextStart);
      notify();
      const active = worker;
      if (!active || active.threadId === -1) return;
      const timer = setTimeout(() => void active.terminate(), 2000);
      await new Promise(resolve => {
        active.once("exit", resolve);
        active.postMessage("stop");
      });
      clearTimeout(timer);
    }
  };
}

if (!isMainThread && workerData?.role === ROLE) {
  const config = { ...loadConfig(), dbPath: workerData.dbPath, contentUsageContext: workerData.contentUsageContext };
  const store = openAtlasStore(config.dbPath, { readOnly: true });
  const controller = new AbortController();
  const summaries = config.contentUsageContext === "personal_noncommercial"
    ? createLocalSummaries({ model: workerData.newsroomModel, signal: controller.signal }) : null;
  const capabilities = createAtlasCapabilities({ store, config, summaries });
  const daily = dailyReader(store);
  let timer;
  function publish() {
    try {
      summaries?.beginEdition();
      const edition = capabilities.newsroom();
      try { edition.data.daily = daily(edition); }
      catch (error) { console.warn("[atlas] daily unavailable", error.code || error.name); }
      parentPort.postMessage(edition);
      if (summaries) void summaries.drain();
    } catch {
      // Don't extend an old snapshot's generated_at during a transient read failure.
      console.warn("[atlas] edition refresh unavailable");
      parentPort.postMessage(null);
    }
    timer = setTimeout(publish, PERIOD);
  }
  parentPort.once("message", () => {
    clearTimeout(timer);
    controller.abort();
    store.close();
    parentPort.close();
  });
  publish();
}
