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

// A JS timeout alone can't interrupt a native SQLite step. Own at most one
// disposable reader process, and wait for it to exit before starting another.
// Queue time counts towards the deadline, leaving room in the 29s gateway budget.
export function createSearchReader({ dbPath, clock, allowPersonalContent, timeoutMs = 24000, maxQueued = 4, forkProcess = fork }) {
  const queue = [];
  let active, closed = false;

  function finish(job, error, body) {
    if (job.done) return;
    job.done = true;
    clearTimeout(job.timer);
    job.signal?.removeEventListener("abort", job.abort);
    if (error) job.reject(error);
    else job.resolve(body);
  }

  function cancel(job, error) {
    if (job.done) return;
    finish(job, error);
    if (active === job) {
      if (job.child.exitCode != null || job.child.signalCode != null) job.stopped();
      else if (!job.child.kill("SIGKILL") && job.child.connected) job.child.disconnect();
    } else {
      const index = queue.indexOf(job);
      if (index !== -1) queue.splice(index, 1);
    }
  }

  function dispatch() {
    if (closed || active || !queue.length) return;
    const job = queue.shift();
    const remaining = job.deadline - performance.now();
    if (remaining <= 0) {
      finish(job, timeout());
      return dispatch();
    }
    try {
      job.child = startReader(forkProcess);
    } catch {
      finish(job, unavailable());
      return dispatch();
    }
    active = job;
    const child = job.child;
    let reply;
    const exited = Promise.withResolvers();
    job.exited = exited.promise;
    job.stopped = code => {
      if (active !== job) return;
      active = null;
      if (!job.done) {
        if (performance.now() >= job.deadline) finish(job, timeout());
        else if (code !== 0 || !reply) finish(job, unavailable());
        else if (reply.error) {
          const { status, code, message } = reply.error;
          finish(job, new ApiError(status, code, message));
        } else if (Buffer.isBuffer(reply.body)) finish(job, null, reply.body);
        else finish(job, unavailable());
      }
      exited.resolve();
      dispatch();
    };
    child.once("message", result => { reply = result; });
    child.on("error", () => cancel(job, unavailable()));
    // On Windows a disconnected IPC channel can produce exit without close.
    // A clean exit can precede the last buffered message. Let close drain it.
    child.once("exit", code => {
      if (code !== 0 || job.done || reply) job.stopped(code);
    });
    child.once("close", job.stopped);
    try {
      child.send({
        dbPath, kind: job.kind, input: job.input, now: clock?.().toISOString(),
        // Only the server may grant access. Never forward the provider config.
        personalContent: job.kind === "companyIntelligence" && allowPersonalContent?.() === true,
        expiresAt: Date.now() + Math.ceil(remaining)
      }, error => { if (error) cancel(job, unavailable()); });
    } catch {
      cancel(job, unavailable());
    }
  }

  return {
    async read(kind, input, signal) {
      if (closed || !dbPath || dbPath === ":memory:") throw unavailable();
      signal?.throwIfAborted();
      if (active && queue.length >= maxQueued) throw new ApiError(503, "search_busy", "Search queue is full");
      return new Promise((resolve, reject) => {
        const job = { kind, input, signal, resolve, reject, deadline: performance.now() + timeoutMs };
        job.abort = () => cancel(job, signal.reason);
        signal?.addEventListener("abort", job.abort, { once: true });
        job.timer = setTimeout(() => cancel(job, timeout()), timeoutMs);
        queue.push(job);
        dispatch();
      });
    },
    async close() {
      closed = true;
      for (const job of queue.splice(0)) finish(job, unavailable());
      if (active) {
        const current = active;
        cancel(current, unavailable());
        await current.exited;
      }
    }
  };
}
