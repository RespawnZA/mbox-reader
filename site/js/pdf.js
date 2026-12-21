import { attachmentList } from "./names.js";

export const PAGE_W = 595.28;
export const PAGE_H = 841.89;
export const MARGIN = 52;
export const MAX_PAGES_PER_EMAIL = 40;
export const MAX_EMAILS_PER_PDF = 1000;
const BODY_SIZE = 10;
const BODY_LEAD = 13.5;
const HEAD_SIZE = 9.5;
const HEAD_LEAD = 13;
const TITLE_SIZE = 14;
const TITLE_LEAD = 18;
const MAX_BODY_CHARS = 300000;
const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/;

export function cleanForPdf(text, supported) {
  let out = "";
  for (const ch of text.normalize("NFC")) {
    const cp = ch.codePointAt(0);
    if (ch === "\n") out += "\n";
    else if (ch === "\t") out += "    ";
    else if (ch === "\r") continue;
    else if (cp < 32 || cp === 127 || (cp >= 0x80 && cp < 0xa0)) continue;
    else if (cp === 0x200b || cp === 0x200c || cp === 0x200d || cp === 0xfeff || (cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069) || cp === 0x200e || cp === 0x200f) continue;
    else if (cp === 0xa0) out += " ";
    else if (RTL.test(ch) || !supported.has(cp)) out += "?";
    else out += ch;
  }
  return out;
}

export function tidyBody(text) {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.replace(/[ \t]+$/, ""))
    .join("\n")
    .replace(/\n{4,}/g, "\n\n\n")
    .replace(/^\n+/, "")
    .replace(/\s+$/, "");
}

function makeMeasure(font, size) {
  const cache = new Map();
  return (s) => {
    let w = cache.get(s);
    if (w === undefined) {
      w = font.widthOfTextAtSize(s, size);
      if (cache.size > 20000) cache.clear();
      cache.set(s, w);
    }
    return w;
  };
}

export function wrapLine(line, maxWidth, measure) {
  if (line === "" || measure(line) <= maxWidth) return [line];
  let prefix = (/^(?:> ?)+/.exec(line) || [""])[0];
  if (measure(prefix) > maxWidth / 2) prefix = "";
  const lines = [];
  let current = "";
  const tokens = line.match(/\s*\S+\s*/g) || [line];
  for (const token of tokens) {
    const trimmed = token.replace(/\s+$/, "");
    if (measure(current + trimmed) <= maxWidth) {
      current += token;
      continue;
    }
    if (current.trim()) {
      lines.push(current.replace(/\s+$/, ""));
      current = token.startsWith(">") ? "" : prefix;
    }
    if (measure(current + trimmed) <= maxWidth) {
      current += token;
      continue;
    }
    let chunk = current;
    let width = measure(chunk);
    for (const ch of trimmed) {
      const w = measure(ch);
      if (width + w > maxWidth && chunk.trim()) {
        lines.push(chunk);
        chunk = prefix + ch;
        width = measure(chunk);
      } else {
        chunk += ch;
        width += w;
      }
    }
    current = chunk + token.slice(trimmed.length);
  }
  if (current.trim()) lines.push(current.replace(/\s+$/, ""));
  return lines;
}

export async function createPdfBuilder({ lib, fontkit, regularBytes, boldBytes, total, title }) {
  const { PDFDocument, rgb } = lib;
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const regular = await doc.embedFont(regularBytes, { subset: true });
  const bold = await doc.embedFont(boldBytes, { subset: true });
  const supported = new Set(regular.getCharacterSet());
  const bodyMeasure = makeMeasure(regular, BODY_SIZE);
  const headMeasure = makeMeasure(regular, HEAD_SIZE);
  const boldHeadMeasure = makeMeasure(bold, HEAD_SIZE);
  const titleMeasure = makeMeasure(bold, TITLE_SIZE);
  const contentW = PAGE_W - 2 * MARGIN;
  const black = rgb(0, 0, 0);
  const grey = rgb(0.4, 0.4, 0.4);
  const rule = rgb(0.75, 0.75, 0.75);
  doc.setTitle(title || "Emails");
  doc.setCreationDate(new Date());
  doc.setModificationDate(new Date());

  let count = 0;
  let page = null;
  let y = 0;
  let pageInEmail = 0;
  let pagesInEmail = 0;
  const pageMeta = [];

  function newPage() {
    page = doc.addPage([PAGE_W, PAGE_H]);
    y = PAGE_H - MARGIN;
    pageInEmail += 1;
    pagesInEmail += 1;
    pageMeta.push({ page, n: count, pageInEmail });
  }

  function ensure(height) {
    if (y - height < MARGIN) {
      if (pagesInEmail >= MAX_PAGES_PER_EMAIL) return false;
      newPage();
    }
    return true;
  }

  function drawWrapped(text, font, size, lead, measure, color, x, width) {
    for (const raw of text.split("\n")) {
      for (const line of wrapLine(raw, width, measure)) {
        if (!ensure(lead)) return false;
        if (line) page.drawText(line, { x, y: y - size, size, font, color });
        y -= lead;
      }
    }
    return true;
  }

  function headerRow(label, value) {
    if (!value) return;
    const labelW = 58;
    const lines = wrapLine(cleanForPdf(value, supported).replace(/\n/g, " "), contentW - labelW, headMeasure);
    lines.forEach((line, k) => {
      if (!ensure(HEAD_LEAD)) return;
      if (k === 0) page.drawText(label, { x: MARGIN, y: y - HEAD_SIZE, size: HEAD_SIZE, font: bold, color: grey });
      page.drawText(line, { x: MARGIN + labelW, y: y - HEAD_SIZE, size: HEAD_SIZE, font: regular, color: black });
      y -= HEAD_LEAD;
    });
  }

  return {
    add(message) {
      count += 1;
      pageInEmail = 0;
      pagesInEmail = 0;
      newPage();
      const subject = cleanForPdf(message.subject || "(no subject)", supported).replace(/\n/g, " ");
      drawWrapped(subject, bold, TITLE_SIZE, TITLE_LEAD, titleMeasure, black, MARGIN, contentW);
      y -= 4;
      headerRow("From", message.from);
      headerRow("To", message.to);
      headerRow("Cc", message.cc);
      headerRow("Date", message.dateText);
      if (message.labels && message.labels.length) headerRow("Labels", message.labels.join(", "));
      if (message.attachments && message.attachments.length) {
        headerRow("Files", attachmentList(message.attachments, message.truncated));
      }
      y -= 4;
      page.drawLine({ start: { x: MARGIN, y }, end: { x: PAGE_W - MARGIN, y }, thickness: 0.6, color: rule });
      y -= 12;
      const rawBody = message.text || "";
      const cut = rawBody.length > MAX_BODY_CHARS;
      const body = cleanForPdf(tidyBody(cut ? rawBody.slice(0, MAX_BODY_CHARS) : rawBody), supported);
      const complete = drawWrapped(body || "(no text in this email)", regular, BODY_SIZE, BODY_LEAD, bodyMeasure, black, MARGIN, contentW);
      let note = "";
      if (!complete || cut) note = "[The text continues. Save this email as EML to get all of it.]";
      else if (message.truncated) note = "[This email is very large. Only the first part was read.]";
      if (note) {
        y = Math.max(y, MARGIN + 6);
        page.drawText(note, { x: MARGIN, y: Math.max(y - BODY_SIZE, 30), size: BODY_SIZE, font: bold, color: grey });
      }
    },
    async finish() {
      for (const meta of pageMeta) {
        const label = "Email " + meta.n + " of " + total + ", page " + meta.pageInEmail;
        const w = regular.widthOfTextAtSize(label, 8);
        meta.page.drawText(label, { x: PAGE_W - MARGIN - w, y: 28, size: 8, font: regular, color: grey });
      }
      return doc.save();
    },
    pageCount() {
      return pageMeta.length;
    },
    supported,
  };
}
