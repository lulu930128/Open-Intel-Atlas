import { fork } from "node:child_process";
import { ApiError } from "./contracts/consumer.js";

const unavailable = () => new ApiError(503, "search_unavailable", "Search reader is unavailable");
const timeout = () => new ApiError(504, "search_timeout", "Search exceeded its time limit");

function startReader(forkProcess) {
  const { SystemRoot, TEMP, TMP, TMPDIR, PROJECT_TEST_TEMP } = process.env;
  const SystemDrive = /^[A-Z]:$/i.test(process.env.SystemDrive) ? process.env.SystemDrive : "C:";
  const ProgramData = process.env.ProgramData?.replace(/%SystemDrive%/ig, SystemDrive) || SystemDrive + "\\ProgramData";
  return forkProcess(new URL("./atlasSearchWorker.js", import.meta.url), [], {
    execPath: process.execPath, execArgv: [], windowsHide: true, shell: false,
    env: { SystemDrive, ProgramData, SystemRoot, TEMP, TMP, TMPDIR, PROJECT_TEST_TEMP },
    stdio: ["ignore", "ignore", "ignore", "ipc"], serialization: "advanced"
  });
}

// Each slot has an independent process so a blocked native SQLite step can
// be cancelled without interrupting unrelated queries. Queue time counts.
export function createSearchReader({ dbPath, clock, allowPersonalContent, companyNewsMode,
  timeoutMs=24000, maxQueued=4, concurrency=1, forkProcess=fork }) {
  if (!Number.isInteger(concurrency) || concurrency<1 || concurrency>8) throw new RangeError("Invalid reader concurrency");
  const queue=[], pool=new Set();
  let closed=false, sequence=0;
  const metrics={forks:0,completed:0,busy:0,cancelled:0,timeouts:0,maxQueued:0,maxWaitMs:0};

  function finish(job,error,body) {
    if (job.done) return;
    job.done=true;
    clearTimeout(job.timer);
    job.signal?.removeEventListener("abort",job.abort);
    if(error) job.reject(error);
    else { metrics.completed++; job.resolve(body); }
  }

  function retire(slot) {
    if(slot.stopping) return;
    slot.stopping=true;
    const child=slot.child;
    if(child.exitCode!=null || child.signalCode!=null) slot.stopped();
    else if(!child.kill("SIGKILL") && child.connected) child.disconnect();
  }
  function cancel(job,error) {
    if(job.done) return;
    if(error?.code==="search_timeout") metrics.timeouts++;
    else metrics.cancelled++;
    finish(job,error);
    if(job.slot) retire(job.slot);
    else {
      const i=queue.indexOf(job);
      if(i!==-1) queue.splice(i,1);
    }
  }

  function createSlot() {
    const child=startReader(forkProcess);
    metrics.forks++;
    const exited=Promise.withResolvers();
    const slot={child,exited:exited.promise};
    pool.add(slot);
    slot.stopped=()=>{
      if(!pool.delete(slot)) return;
      if(slot.job) finish(slot.job,unavailable());
      exited.resolve();
      dispatch();
    };
    child.once("exit",slot.stopped);
    child.once("close",slot.stopped);
    child.on("error",()=>{
      if(slot.job) finish(slot.job,unavailable());
      retire(slot);
    });
    child.on("message",reply=>{
      const job=slot.job;
      if(slot.stopping || !job || reply?.id!==job.id) return;
      slot.job=null;
      if(performance.now()>=job.deadline) finish(job,timeout());
      else if(reply.error) {
        const {status,code,message}=reply.error;
        finish(job,new ApiError(status,code,message));
      } else if(Buffer.isBuffer(reply.body)) finish(job,null,reply.body);
      else finish(job,unavailable());
      dispatch();
    });
    return slot;
  }

  function dispatch() {
    while(!closed && queue.length) {
      let slot=[...pool].find(s=>!s.job&&!s.stopping);
      if(!slot && pool.size>=concurrency) return;
      const job=queue.shift();
      const remaining=job.deadline-performance.now();
      if(remaining<=0) {finish(job,timeout());continue;}
      try { slot??=createSlot(); }
      catch {finish(job,unavailable());continue;}
      metrics.maxWaitMs=Math.max(metrics.maxWaitMs,Math.round(timeoutMs-remaining));
      slot.job=job;
      job.slot=slot;
      try {
        slot.child.send({
          id:job.id,dbPath,kind:job.kind,input:job.input,now:clock?.().toISOString(),
          companyNewsMode:job.kind==="companyNewsLatest" ? companyNewsMode : undefined,
          personalContent:["companyNewsLatest","companyIntelligence","timeline","timelineDetail","topics"].includes(job.kind)
            && allowPersonalContent?.()===true,
          expiresAt:Date.now()+Math.ceil(remaining)
        },error=>{if(error)cancel(job,unavailable());});
      } catch {cancel(job,unavailable());}
    }
  }
  return {
    status:()=>({...metrics,workers:pool.size,active:[...pool].filter(slot=>slot.job).length,waiting:queue.length}),
    async read(kind,input,signal) {
      if(closed||!dbPath||dbPath===":memory:") throw unavailable();
      signal?.throwIfAborted();
      if(pool.size>=concurrency && queue.length>=maxQueued && ![...pool].some(s=>!s.job&&!s.stopping)) {
        metrics.busy++;
        throw new ApiError(503,"search_busy","Search queue is full");
      }
      return new Promise((resolve,reject)=>{
        const job={id:++sequence,kind,input,signal,resolve,reject,deadline:performance.now()+timeoutMs};
        job.abort=()=>cancel(job,signal.reason);
        signal?.addEventListener("abort",job.abort,{once:true});
        job.timer=setTimeout(()=>cancel(job,timeout()),timeoutMs);
        queue.push(job);
        dispatch();
        metrics.maxQueued=Math.max(metrics.maxQueued,queue.length);
      });
    },
    async close() {
      closed=true;
      for(const job of queue.splice(0)) finish(job,unavailable());
      await Promise.all([...pool].map(slot=>{
        if(slot.job) finish(slot.job,unavailable());
        retire(slot);
        return slot.exited;
      }));
    }
  };
}
