const FORBIDDEN = /[\\/:*?"<>|\u0000-\u001f\u007f]/g;

export function cleanName(text, max) {
  let s = (text || "").replace(FORBIDDEN, " ").replace(/\s+/g, " ").trim();
  s = s.replace(/^\.+/, "").replace(/[. ]+$/, "");
  if (s.length > max) s = s.slice(0, max).trim();
  return s;
}

export function dayString(ts) {
  if (ts === null || ts === undefined) return "undated";
  return new Date(ts).toISOString().slice(0, 10);
}

export function emlName(entry) {
  const subject = cleanName(entry.subject, 80) || "no subject";
  return dayString(entry.ts) + " " + subject + ".eml";
}

export function pdfName({ title, entries }) {
  const stamps = entries.map((e) => e.ts).filter((t) => t !== null && t !== undefined);
  let range = "undated";
  if (stamps.length) {
    const lo = dayString(Math.min(...stamps));
    const hi = dayString(Math.max(...stamps));
    range = lo === hi ? lo : lo + "_to_" + hi;
  }
  const base = cleanName(title, 40).replace(/\s+/g, "-") || "emails";
  return base + "_" + range + "_" + entries.length + (entries.length === 1 ? "-email" : "-emails") + ".pdf";
}

export function formatBytes(n) {
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(n < 10240 ? 1 : 0) + " KB";
  if (n < 1024 * 1024 * 1024) return (n / 1048576).toFixed(n < 10485760 ? 1 : 0) + " MB";
  return (n / 1073741824).toFixed(2) + " GB";
}

export function attachmentList(attachments, truncated) {
  const parts = attachments.map((a) => (truncated ? a.name : a.name + " (" + formatBytes(a.size) + ")"));
  return parts.join("; ") + (truncated ? " (the list may be incomplete)" : "");
}
