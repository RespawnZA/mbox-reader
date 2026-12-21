import { indexMbox, MboxError } from "./mbox-index.js";
import { searchBodies } from "./message.js";

let file = null;
let entries = [];
let cancelled = false;

function fail(id, e) {
  self.postMessage({ id, type: "error", code: e instanceof MboxError ? e.code : "read", message: e && e.message ? e.message : String(e) });
}

self.onmessage = async (event) => {
  const msg = event.data;
  if (msg.type === "cancel") {
    cancelled = true;
    return;
  }
  cancelled = false;
  if (msg.type === "index") {
    file = msg.file;
    try {
      entries = await indexMbox(file, {
        isCancelled: () => cancelled,
        onProgress: (done, total, count) => self.postMessage({ id: msg.id, type: "progress", done, total, count }),
      });
      for (let k = 0; k < entries.length; k += 5000) {
        self.postMessage({ id: msg.id, type: "batch", entries: entries.slice(k, k + 5000) });
      }
      self.postMessage({ id: msg.id, type: "done" });
    } catch (e) {
      fail(msg.id, e);
    }
  } else if (msg.type === "search") {
    try {
      const candidates = msg.candidates.map((i) => entries[i]);
      let sent = 0;
      await searchBodies(file, candidates, msg.term, {
        isCancelled: () => cancelled,
        onProgress: (done, total, all) => {
          self.postMessage({ id: msg.id, type: "progress", done, total, hits: all.slice(sent) });
          sent = all.length;
        },
      });
      self.postMessage({ id: msg.id, type: "done", cancelled });
    } catch (e) {
      fail(msg.id, e);
    }
  }
};
