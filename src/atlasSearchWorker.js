import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

// One IPC request per process. Keep its control thread responsive even when
// sqlite3_step is blocked so a lost parent cannot strand a WAL reader.
if (isMainThread && process.send) {
  const stop = () => process.kill(process.pid, "SIGKILL");
  process.once("disconnect", stop);
  process.once("message", job => {
    const watchdog = setTimeout(stop, Math.max(1, job.expiresAt - Date.now() + 500));
    const worker = new Worker(new URL(import.meta.url), { workerData: job, execArgv: [] });
    worker.once("message", result => {
      const reply = result.error ? result : { body: Buffer.from(result.body) };
      process.send(reply, error => {
        if (error) return stop();
        clearTimeout(watchdog);
        process.off("disconnect", stop);
        process.disconnect();
      });
    });
  });
} else if (!isMainThread) {
  const { openAtlasStore } = await import("./atlasStore.js");
  const { createAtlasCapabilities } = await import("./atlasCapabilities.js");
  const { collectionPayload, publicApiError } = await import("./atlasApi.js");
  const { dbPath, kind, input, now } = workerData;
  const store = openAtlasStore(dbPath, { readOnly: true });
  let reply;
  try {
    // The result and its coverage must come from the same committed state.
    store.db.exec("BEGIN");
    const context = {
      store, clock: now ? () => new Date(now) : undefined,
      config: { contentUsageContext: workerData.personalContent === true ? "personal_noncommercial" : "unreviewed" }
    };
    context.capabilities = createAtlasCapabilities(context);
    reply = { body: JSON.stringify(collectionPayload(context, kind, input), null, 2) };
  } catch (error) {
    reply = { error: publicApiError(error) };
  } finally {
    store.close();
  }
  parentPort.postMessage(reply);
}
