import { addressParser, decodeWords } from "../vendor/postal-mime/postal-mime.js";

export const SLICE_BYTES = 8 * 1024 * 1024;
export const OVERLAP_BYTES = 128 * 1024;
export const HEAD_BYTES = 64 * 1024;

const SEPARATOR = /^From +\S+ +.*\d{1,2}:\d{2}.*\d{4}(?: +remote from \S+)?\s*$/;
const HEADER_LINE = /^[\x21-\x39\x3b-\x7e]+[ \t]*:/;
const NEWLINE = 10;
const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const ZONES = { ut: 0, utc: 0, gmt: 0, z: 0, est: -300, edt: -240, cst: -360, cdt: -300, mst: -420, mdt: -360, pst: -480, pdt: -420 };
const DATE_RE = /(\d{1,2})\s+([A-Za-z]{3})[A-Za-z]*\.?\s+(\d{2,4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([+-]\d{4}|[A-Za-z]{1,5})?/;
const SEPARATOR_DATE_RE = /([A-Za-z]{3})\s+(\d{1,2})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([+-]\d{4}|[A-Z]{2,5})?\s+(\d{4})/;

const latin1 = new TextDecoder("latin1");
const utf8 = new TextDecoder("utf-8");

export class MboxError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function zoneMinutes(zone) {
  if (!zone) return 0;
  if (/^[+-]\d{4}$/.test(zone)) {
    const sign = zone[0] === "-" ? -1 : 1;
    return sign * (parseInt(zone.slice(1, 3), 10) * 60 + parseInt(zone.slice(3, 5), 10));
  }
  const known = ZONES[zone.toLowerCase()];
  return known === undefined ? 0 : known;
}

export function parseDate(value) {
  if (!value) return null;
  const m = DATE_RE.exec(value);
  if (!m) return null;
  const month = MONTHS[m[2].toLowerCase()];
  if (month === undefined) return null;
  let year = parseInt(m[3], 10);
  if (m[3].length === 2) year += year < 50 ? 2000 : 1900;
  else if (m[3].length === 3) year += 1900;
  const ms = Date.UTC(year, month, parseInt(m[1], 10), parseInt(m[4], 10), parseInt(m[5], 10), m[6] ? parseInt(m[6], 10) : 0);
  if (Number.isNaN(ms)) return null;
  return ms - zoneMinutes(m[7]) * 60000;
}

export function parseSeparatorDate(line) {
  const m = SEPARATOR_DATE_RE.exec(line);
  if (!m) return null;
  const month = MONTHS[m[1].toLowerCase()];
  if (month === undefined) return null;
  const ms = Date.UTC(parseInt(m[7], 10), month, parseInt(m[2], 10), parseInt(m[3], 10), parseInt(m[4], 10), m[5] ? parseInt(m[5], 10) : 0);
  if (Number.isNaN(ms)) return null;
  return ms - zoneMinutes(m[6]) * 60000;
}

export function splitHeaderBlock(bytes) {
  let end = bytes.length;
  let i = 0;
  if (bytes.length && bytes[0] === NEWLINE) {
    end = 0;
  } else if (bytes.length > 1 && bytes[0] === 13 && bytes[1] === NEWLINE) {
    end = 0;
  } else {
    for (;;) {
      const nl = bytes.indexOf(NEWLINE, i);
      if (nl === -1) break;
      const a = bytes[nl + 1];
      if (a === NEWLINE || (a === 13 && bytes[nl + 2] === NEWLINE)) {
        end = nl + 1;
        break;
      }
      i = nl + 1;
    }
  }
  return end;
}

export function parseHeaderFields(text) {
  const unfolded = text.replace(/\r?\n[ \t]+/g, " ");
  const fields = {};
  for (const line of unfolded.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon < 1) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    if (!(key in fields)) fields[key] = line.slice(colon + 1).trim();
  }
  return fields;
}

function formatAddresses(value) {
  if (!value) return "";
  let list;
  try {
    list = addressParser(value, { flatten: true });
  } catch (e) {
    return decodeWords(value);
  }
  return list
    .map((a) => {
      if (a.name && a.address) return a.name + " <" + a.address + ">";
      return a.address || a.name || "";
    })
    .filter(Boolean)
    .join(", ");
}

export function splitLabels(value) {
  if (!value) return [];
  const decoded = decodeWords(value);
  const labels = [];
  let current = "";
  let quoted = false;
  for (const ch of decoded) {
    if (ch === '"') {
      quoted = !quoted;
    } else if (ch === "," && !quoted) {
      if (current.trim()) labels.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) labels.push(current.trim());
  return labels;
}

function clip(text, n) {
  return text.length > n ? text.slice(0, n) : text;
}

export function summarizeHeaders(fields, separatorLine) {
  const dateText = fields["date"] ? fields["date"].replace(/\s+/g, " ") : "";
  let ts = parseDate(dateText);
  if (ts === null) ts = parseSeparatorDate(separatorLine);
  return {
    from: clip(formatAddresses(fields["from"]), 200),
    to: clip(formatAddresses(fields["to"]), 300),
    subject: clip(decodeWords(fields["subject"] || "").replace(/\s+/g, " ").trim(), 300),
    dateText: clip(dateText, 80),
    ts,
    labels: splitLabels(fields["x-gmail-labels"]),
  };
}

function lineEnd(buf, from) {
  const limit = Math.min(buf.length, from + 1024);
  const nl = buf.indexOf(NEWLINE, from);
  return nl === -1 || nl >= limit ? -1 : nl;
}

function isFromLine(buf, i) {
  return buf[i] === 0x46 && buf[i + 1] === 0x72 && buf[i + 2] === 0x6f && buf[i + 3] === 0x6d && buf[i + 4] === 0x20;
}

export function findSeparators(buf, base, from, to) {
  const found = [];
  let i;
  if (from === 0) {
    i = 0;
  } else {
    const nl = buf.indexOf(NEWLINE, from - base - 1);
    if (nl === -1) return found;
    i = nl + 1;
  }
  while (base + i < to && i < buf.length) {
    if (isFromLine(buf, i)) {
      const end = lineEnd(buf, i);
      if (end !== -1) {
        const line = latin1.decode(buf.subarray(i, end)).replace(/\r$/, "");
        if (SEPARATOR.test(line)) {
          const nextStart = end + 1;
          const nextNl = buf.indexOf(NEWLINE, nextStart);
          const nextStop = Math.min(nextNl === -1 ? buf.length : nextNl, nextStart + 1024);
          const next = latin1.decode(buf.subarray(nextStart, nextStop)).replace(/\r$/, "");
          if (nextStart < buf.length && HEADER_LINE.test(next)) {
            found.push({ lineStart: base + i, bodyStart: base + nextStart, line });
          }
        }
      }
    }
    const nl = buf.indexOf(NEWLINE, i);
    if (nl === -1) break;
    i = nl + 1;
  }
  return found;
}

async function readSlice(blob, start, end) {
  return new Uint8Array(await blob.slice(start, end).arrayBuffer());
}

export function sniffFormat(head) {
  if (head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && (head[2] === 3 || head[2] === 5)) {
    return new MboxError("zip", "This is a zip file. Unzip it first and drop the .mbox file that is inside.");
  }
  if (head.length >= 2 && head[0] === 0x1f && head[1] === 0x8b) {
    return new MboxError("gzip", "This is a compressed (gzip) file. Unpack it first and drop the .mbox file that is inside.");
  }
  return null;
}

export async function indexMbox(blob, options = {}) {
  const onProgress = options.onProgress || (() => {});
  const isCancelled = options.isCancelled || (() => false);
  const sliceBytes = options.sliceBytes || SLICE_BYTES;
  const overlap = options.overlap || OVERLAP_BYTES;
  const size = blob.size;
  if (size === 0) throw new MboxError("empty", "This file is empty.");

  const head = await readSlice(blob, 0, 16);
  const bad = sniffFormat(head);
  if (bad) throw bad;

  const entries = [];
  const pending = [];
  let windowStart = 0;
  while (windowStart < size) {
    if (isCancelled()) throw new MboxError("cancelled", "Cancelled.");
    const windowEnd = Math.min(windowStart + sliceBytes, size);
    const base = Math.max(windowStart - 1, 0);
    const readEnd = Math.min(windowEnd + overlap, size);
    const buf = await readSlice(blob, base, readEnd);
    const found = findSeparators(buf, base, windowStart, windowEnd);
    for (const sep of found) {
      const headStart = sep.bodyStart - base;
      const headBytes = buf.subarray(headStart, Math.min(buf.length, headStart + HEAD_BYTES));
      const blockEnd = splitHeaderBlock(headBytes);
      const fields = parseHeaderFields(utf8.decode(headBytes.subarray(0, blockEnd)));
      const summary = summarizeHeaders(fields, sep.line);
      pending.push({ s: sep.bodyStart, l: sep.lineStart, ...summary });
    }
    windowStart = windowEnd;
    onProgress(windowEnd, size, entries.length + pending.length);
    if (pending.length > 2000) {
      entries.push(...pending.splice(0));
    }
  }
  entries.push(...pending.splice(0));

  if (entries.length === 0) {
    throw new MboxError("no-messages", "No emails were found. This does not look like an MBOX file.");
  }
  for (let k = 0; k < entries.length; k++) {
    entries[k].i = k;
    entries[k].e = k + 1 < entries.length ? entries[k + 1].l : size;
  }
  return entries;
}

export function unescapeFromLines(bytes) {
  const out = new Uint8Array(bytes.length);
  let w = 0;
  let r = 0;
  while (r < bytes.length) {
    const atLineStart = r === 0 || bytes[r - 1] === NEWLINE;
    if (atLineStart && bytes[r] === 0x3e) {
      let k = r;
      while (bytes[k] === 0x3e) k++;
      if (bytes[k] === 0x46 && bytes[k + 1] === 0x72 && bytes[k + 2] === 0x6f && bytes[k + 3] === 0x6d && bytes[k + 4] === 0x20) {
        r++;
      }
    }
    const nl = bytes.indexOf(NEWLINE, r);
    const stop = nl === -1 ? bytes.length : nl + 1;
    out.set(bytes.subarray(r, stop), w);
    w += stop - r;
    r = stop;
  }
  return out.subarray(0, w);
}

export function trimTrailingBlank(bytes) {
  let n = bytes.length;
  if (n >= 2 && bytes[n - 1] === NEWLINE && bytes[n - 2] === NEWLINE) return bytes.subarray(0, n - 1);
  if (n >= 4 && bytes[n - 1] === NEWLINE && bytes[n - 2] === 13 && bytes[n - 3] === NEWLINE && bytes[n - 4] === 13) {
    return bytes.subarray(0, n - 2);
  }
  return bytes;
}

export async function readRawMessage(blob, entry, maxBytes) {
  const end = maxBytes ? Math.min(entry.e, entry.s + maxBytes) : entry.e;
  const raw = await readSlice(blob, entry.s, end);
  const body = unescapeFromLines(raw);
  const truncated = end < entry.e;
  return { bytes: truncated ? body : trimTrailingBlank(body), truncated };
}

export async function emlBlob(blob, entry, chunkBytes = 8 * 1024 * 1024) {
  const parts = [];
  let pos = entry.s;
  let carry = new Uint8Array(0);
  while (pos < entry.e) {
    const end = Math.min(pos + chunkBytes, entry.e);
    const read = await readSlice(blob, pos, end);
    let buf = read;
    if (carry.length) {
      buf = new Uint8Array(carry.length + read.length);
      buf.set(carry, 0);
      buf.set(read, carry.length);
    }
    pos = end;
    let cut = buf.length;
    if (pos < entry.e) {
      const nl = buf.lastIndexOf(NEWLINE);
      cut = nl === -1 ? 0 : nl + 1;
    }
    carry = buf.subarray(cut);
    if (cut) parts.push(unescapeFromLines(buf.subarray(0, cut)));
  }
  let last = parts.length ? parts.pop() : new Uint8Array(0);
  if (parts.length && last.length < 4) {
    const prev = parts.pop();
    const joined = new Uint8Array(prev.length + last.length);
    joined.set(prev, 0);
    joined.set(last, prev.length);
    last = joined;
  }
  parts.push(trimTrailingBlank(last));
  return new Blob(parts, { type: "message/rfc822" });
}
