import { indexMbox } from "./mbox-index.js";
import { searchBodies } from "./message.js";

export function createEngine() {
  let worker = null;
  let nextId = 1;
  const waiting = new Map();
  let local = { file: null, entries: [], cancelled: false };

  function startWorker() {
    if (worker || typeof Worker === "undefined") return worker;
    try {
      worker = new Worker(new URL("./index-worker.js", import.meta.url), { type: "module" });
    } catch (e) {
      worker = null;
      return null;
    }
    worker.onmessage = (event) => {
      const job = waiting.get(event.data.id);
      if (job) job.handle(event.data);
    };
    worker.onerror = () => {
      const jobs = Array.from(waiting.values());
      waiting.clear();
      worker = null;
      for (const job of jobs) job.fallback();
    };
    return worker;
  }

  function runWorker(message, handlers, fallback) {
    return new Promise((resolve, reject) => {
      const id = nextId++;
      const collected = [];
      waiting.set(id, {
        handle(data) {
          if (data.type === "progress") handlers.onProgress(data);
          else if (data.type === "batch") collected.push(...data.entries);
          else if (data.type === "done") {
            waiting.delete(id);
            resolve({ entries: collected, cancelled: Boolean(data.cancelled) });
          } else if (data.type === "error") {
            waiting.delete(id);
            const err = new Error(data.message);
            err.code = data.code;
            reject(err);
          }
        },
        fallback() {
          fallback().then(resolve, reject);
        },
      });
      worker.postMessage({ ...message, id });
    });
  }

  return {
    async index(file, onProgress) {
      local = { file, entries: [], cancelled: false };
      const localRun = async () => {
        local.cancelled = false;
        const entries = await indexMbox(file, {
          isCancelled: () => local.cancelled,
          onProgress: (done, total, count) => onProgress({ done, total, count }),
        });
        local.entries = entries;
        return { entries, cancelled: false };
      };
      if (startWorker()) {
        const res = await runWorker({ type: "index", file }, { onProgress }, localRun);
        local.entries = res.entries;
        return res.entries;
      }
      return (await localRun()).entries;
    },
    async search(term, candidates, onProgress) {
      const hits = [];
      const localRun = async () => {
        local.cancelled = false;
        const list = candidates.map((i) => local.entries[i]);
        const found = await searchBodies(local.file, list, term, {
          isCancelled: () => local.cancelled,
          onProgress: (done, total, all) => onProgress({ done, total, hits: all.slice(hits.length) }),
        });
        return { entries: found, cancelled: local.cancelled };
      };
      if (worker) {
        const res = await runWorker(
          { type: "search", term, candidates },
          { onProgress: (d) => { hits.push(...d.hits); onProgress(d); } },
          async () => {
            hits.length = 0;
            const again = await localRun();
            hits.push(...again.entries);
            return again;
          }
        );
        return { hits, cancelled: res.cancelled };
      }
      const res = await localRun();
      return { hits: res.entries, cancelled: res.cancelled };
    },
    cancel() {
      local.cancelled = true;
      if (worker) worker.postMessage({ type: "cancel" });
    },
  };
}
