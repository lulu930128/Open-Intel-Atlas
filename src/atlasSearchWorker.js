import { Worker, isMainThread, parentPort } from "node:worker_threads";

// A watchdog stays responsive to disconnects even during a native SQLite step.
if (isMainThread && process.send) {
  const stop=()=>process.kill(process.pid,"SIGKILL");
  process.once("disconnect",stop);
  const worker=new Worker(new URL(import.meta.url),{execArgv:[]});
  worker.on("error",stop);
  worker.on("exit",stop);
  let watchdog;
  process.on("message",job=>{
    if(watchdog) return stop();
    watchdog=setTimeout(stop,Math.max(1,job.expiresAt-Date.now()+500));
    worker.postMessage(job);
  });
  worker.on("message",result=>{
    clearTimeout(watchdog);
    watchdog=null;
    const reply=result.error?result:{id:result.id,body:Buffer.from(result.body)};
    process.send(reply,error=>{
      if(error) return stop();
      // During in-place upgrade the previous server expects one reply and exit.
      if (result.id===undefined) {
        process.off("disconnect",stop);
        process.disconnect();
        process.exit(0);
      }
    });
  });
} else if (!isMainThread) {
  const {openAtlasStore}=await import("./atlasStore.js");
  const {createAtlasCapabilities}=await import("./atlasCapabilities.js");
  const {collectionPayload,publicApiError}=await import("./atlasApi.js");
  let store;
  parentPort.on("message",({id,dbPath,kind,input,now,companyNewsMode,personalContent})=>{
    if (!store) {
      store=openAtlasStore(dbPath,{readOnly:true});
      store.db.exec("PRAGMA cache_size=-32768");
    }
    let reply;
    try {
      store.db.exec("BEGIN");
      // Recreate all usage, clock and transport state for each snapshot.
      const context={store,clock:now?()=>new Date(now):undefined,
        config:{companyNewsTargets:{mode:companyNewsMode},contentUsageContext:personalContent?"personal_noncommercial":"unreviewed"}};
      context.capabilities=createAtlasCapabilities(context);
      reply={id,body:Buffer.from(JSON.stringify(collectionPayload(context,kind,input)))};
    } catch(error) {
      reply={id,error:publicApiError(error)};
    } finally {
      if(store.db.isTransaction) store.db.exec("ROLLBACK");
    }
    parentPort.postMessage(reply);
  });
}
