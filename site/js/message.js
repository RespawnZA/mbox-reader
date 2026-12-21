import PostalMime from "../vendor/postal-mime/postal-mime.js";
import { htmlToText } from "../vendor/postal-mime/text-format.js";
import { readRawMessage } from "./mbox-index.js";

export const DISPLAY_PARSE_BYTES = 16 * 1024 * 1024;
export const SEARCH_PARSE_BYTES = 256 * 1024;

function addressList(list) {
  if (!list) return "";
  const out = [];
  for (const a of list) {
    if (a.group) {
      out.push(addressList(a.group));
    } else if (a.name && a.address) {
      out.push(a.name + " <" + a.address + ">");
    } else {
      out.push(a.address || a.name || "");
    }
  }
  return out.filter(Boolean).join(", ");
}

function addressOne(a) {
  return a ? addressList([a]) : "";
}

export function bodyText(parsed) {
  if (parsed.text && parsed.text.trim()) return parsed.text;
  if (parsed.html) return htmlToText(parsed.html);
  return "";
}

export async function parseBytes(bytes, entry) {
  const parsed = await PostalMime.parse(bytes);
  const attachments = (parsed.attachments || []).map((a) => ({
    name: a.filename || "(unnamed)",
    type: a.mimeType || "",
    size: a.content ? a.content.byteLength : 0,
  }));
  return {
    from: addressOne(parsed.from) || (entry && entry.from) || "",
    to: addressList(parsed.to) || (entry && entry.to) || "",
    cc: addressList(parsed.cc),
    subject: parsed.subject || (entry && entry.subject) || "",
    dateText: (entry && entry.dateText) || parsed.date || "",
    labels: (entry && entry.labels) || [],
    text: bodyText(parsed),
    htmlOnly: !(parsed.text && parsed.text.trim()) && Boolean(parsed.html),
    attachments,
  };
}

export async function loadMessage(blob, entry, maxBytes) {
  const { bytes, truncated } = await readRawMessage(blob, entry, maxBytes === undefined ? DISPLAY_PARSE_BYTES : maxBytes);
  const message = await parseBytes(bytes, entry);
  message.truncated = truncated;
  return message;
}

export function matchesText(entry, needle) {
  const hay = (entry.from + "\n" + entry.to + "\n" + entry.subject + "\n" + entry.labels.join(",")).toLowerCase();
  return hay.includes(needle);
}

export async function searchBodies(blob, entries, needle, options = {}) {
  const onProgress = options.onProgress || (() => {});
  const isCancelled = options.isCancelled || (() => false);
  const lower = needle.toLowerCase();
  const hits = [];
  for (let k = 0; k < entries.length; k++) {
    if (isCancelled()) break;
    const entry = entries[k];
    try {
      const { bytes } = await readRawMessage(blob, entry, SEARCH_PARSE_BYTES);
      const message = await parseBytes(bytes, entry);
      if (message.text.toLowerCase().includes(lower)) hits.push(entry.i);
    } catch (e) {
      continue;
    }
    if (k % 25 === 0) onProgress(k + 1, entries.length, hits);
  }
  onProgress(entries.length, entries.length, hits);
  return hits;
}
