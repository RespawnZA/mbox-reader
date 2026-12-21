import fs from "node:fs";
import { once } from "node:events";
import { pathToFileURL } from "node:url";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const LABELS = ["Inbox", "Sent", "Important", "Category Updates", "Work/Project X", "Opened", "Archived"];
const PEOPLE = [
  ["Alice Example", "alice@example.com"],
  ["Bob Test", "bob@example.org"],
  ["Carla Sample", "carla@example.net"],
  ["Dev Null", "dev@example.test"],
];
const WORDS = "quarterly report invoice meeting schedule budget draft review update agenda notes holiday parcel delivery receipt booking reminder project".split(" ");

export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(r, list) {
  return list[Math.floor(r() * list.length)];
}

function sentence(r, n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(pick(r, WORDS));
  return out.join(" ");
}

function wrap76(b64) {
  return b64.replace(/(.{76})/g, "$1\n");
}

function randomBase64(r, bytes) {
  const buf = Buffer.alloc(bytes);
  let x = Math.floor(r() * 4294967296) >>> 0;
  for (let i = 0; i < bytes; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    buf[i] = x >>> 24;
  }
  return wrap76(buf.toString("base64"));
}

function qp(text) {
  return Buffer.from(text, "utf8")
    .toString("binary")
    .replace(/[^\x20-\x3c\x3e-\x7e\n]/g, (c) => "=" + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0"));
}

export function dateFor(n, total, start = Date.UTC(2019, 0, 5, 8, 30, 0)) {
  const step = Math.max(1, Math.floor((3 * 365 * 86400000) / Math.max(total, 1)));
  return start + n * step;
}

function rfcDate(ms, offsetMin) {
  const d = new Date(ms + offsetMin * 60000);
  const sign = offsetMin < 0 ? "-" : "+";
  const abs = Math.abs(offsetMin);
  const z = sign + String(Math.floor(abs / 60)).padStart(2, "0") + String(abs % 60).padStart(2, "0");
  const p = (v) => String(v).padStart(2, "0");
  return DAYS[d.getUTCDay()] + ", " + d.getUTCDate() + " " + MONTHS[d.getUTCMonth()] + " " + d.getUTCFullYear() + " " + p(d.getUTCHours()) + ":" + p(d.getUTCMinutes()) + ":" + p(d.getUTCSeconds()) + " " + z;
}

function separatorDate(ms) {
  const d = new Date(ms);
  const p = (v) => String(v).padStart(2, "0");
  return DAYS[d.getUTCDay()] + " " + MONTHS[d.getUTCMonth()] + " " + String(d.getUTCDate()).padStart(2, " ") + " " + p(d.getUTCHours()) + ":" + p(d.getUTCMinutes()) + ":" + p(d.getUTCSeconds()) + " +0000 " + d.getUTCFullYear();
}

export function makeMessage(n, total, r, options = {}) {
  const kind = options.kind !== undefined ? options.kind : n % 6;
  const eol = options.crlf ? "\r\n" : "\n";
  const ms = dateFor(n, total);
  const offsets = [0, 120, -300, 330, -480];
  const offset = offsets[n % offsets.length];
  const [fromName, fromAddr] = PEOPLE[n % PEOPLE.length];
  const [toName, toAddr] = PEOPLE[(n + 1) % PEOPLE.length];
  const labelCount = 1 + (n % 3);
  const labels = [];
  for (let k = 0; k < labelCount; k++) {
    const label = LABELS[(n + k * 2) % LABELS.length];
    if (!labels.includes(label)) labels.push(label);
  }
  let subject = "Msg " + n + " " + sentence(r, 3);
  let bodyHeaders;
  let body;
  const marker = "token" + n;
  const attachmentBytes = options.attachmentBytes || 3000;
  const attachmentName = "file-" + n + ".bin";
  const boundary = "BOUNDARY" + n;
  const meta = { n, subject, labels, ts: Math.floor(ms / 1000) * 1000, marker, kind, attachments: [] };

  if (kind === 0) {
    bodyHeaders = ["Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: 7bit"];
    body = "Hello " + toName + ",\n" + sentence(r, 12) + "\n\n" + marker + "\n\nRegards,\n" + fromName + "\n";
  } else if (kind === 1) {
    subject = "Café " + n + " " + sentence(r, 2);
    bodyHeaders = ["Content-Type: multipart/alternative; boundary=\"" + boundary + "\""];
    body =
      "--" + boundary + "\nContent-Type: text/plain; charset=UTF-8\nContent-Transfer-Encoding: quoted-printable\n\n" +
      qp("Crème brûlée at the café " + marker + "\nSecond line of the plain part.\n") +
      "\n--" + boundary + "\nContent-Type: text/html; charset=UTF-8\nContent-Transfer-Encoding: quoted-printable\n\n" +
      qp("<html><body><p>Crème brûlée at the café</p></body></html>\n") +
      "\n--" + boundary + "--\n";
  } else if (kind === 2) {
    bodyHeaders = ["Content-Type: multipart/mixed; boundary=\"" + boundary + "\""];
    meta.attachments.push({ name: attachmentName, size: attachmentBytes });
    body =
      "--" + boundary + "\nContent-Type: text/plain; charset=UTF-8\n\nAttached is the file. " + marker + "\n\n" +
      "--" + boundary + "\nContent-Type: application/octet-stream; name=\"" + attachmentName + "\"\nContent-Disposition: attachment; filename=\"" + attachmentName + "\"\nContent-Transfer-Encoding: base64\n\n" +
      randomBase64(r, attachmentBytes) + "\n--" + boundary + "--\n";
  } else if (kind === 3) {
    bodyHeaders = ["Content-Type: text/html; charset=UTF-8", "Content-Transfer-Encoding: 7bit"];
    body = "<html><body><h1>Offer</h1><p>Only html here " + marker + "</p><p>Second paragraph</p></body></html>\n";
  } else if (kind === 4) {
    const cyr = "Привет " + n + " отчёт";
    subject = cyr;
    meta.subject = cyr;
    bodyHeaders = ["Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64"];
    body = wrap76(Buffer.from("Здравствуйте, это письмо на русском языке. " + marker + "\n", "utf8").toString("base64")) + "\n";
  } else {
    bodyHeaders = ["Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: 7bit"];
    body = "Line one\n>From the quoted part " + marker + "\n>>From deeper\nFrom me at 10:30 on 2020\nEnd\n";
  }
  meta.subject = kind === 4 ? meta.subject : subject;
  const encodedSubject = kind === 4 ? "=?UTF-8?B?" + Buffer.from(subject, "utf8").toString("base64") + "?=" : subject;
  const headers = [
    "X-GM-THRID: " + (1700000000000000000 + n),
    "X-Gmail-Labels: " + labels.join(","),
    "Received: from mail.example.com by mx.example.org; " + rfcDate(ms, 0),
    "Message-ID: <msg" + n + "@example.com>",
    "Date: " + rfcDate(ms, offset),
    "From: " + (n % 2 ? '"' + fromName + '" ' : fromName + " ") + "<" + fromAddr + ">",
    "To: " + toName + " <" + toAddr + ">",
    "Subject: " + encodedSubject,
    "MIME-Version: 1.0",
    ...bodyHeaders,
  ];
  const text = "From " + (1700000000000000000 + n) + "@xxx " + separatorDate(ms) + "\n" + headers.join("\n") + "\n\n" + body + "\n";
  meta.from = fromName + " <" + fromAddr + ">";
  meta.dateText = rfcDate(ms, offset);
  const out = options.crlf ? text.replace(/\n/g, eol) : text;
  return { text: out, meta };
}

export async function writeMbox(path, options = {}) {
  const total = options.messages;
  const r = rng(options.seed || 1);
  const stream = fs.createWriteStream(path);
  const metas = [];
  let bytes = 0;
  for (let n = 0; n < total; n++) {
    const big = options.bigEvery && n % options.bigEvery === 1;
    const { text, meta } = makeMessage(n, total, r, {
      crlf: options.crlf,
      kind: big ? 2 : undefined,
      attachmentBytes: big ? options.bigBytes : options.attachmentBytes,
    });
    bytes += Buffer.byteLength(text);
    if (!stream.write(text)) await once(stream, "drain");
    if (options.keepMeta !== false) metas.push(meta);
  }
  stream.end();
  await once(stream, "finish");
  return { metas, bytes };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , out, messages, bigEvery, bigBytes] = process.argv;
  if (!out || !messages) {
    console.error("usage: node gen-fixtures.mjs <out.mbox> <messages> [bigEvery bigBytes]");
    process.exit(2);
  }
  const res = await writeMbox(out, {
    messages: Number(messages),
    bigEvery: bigEvery ? Number(bigEvery) : 0,
    bigBytes: bigBytes ? Number(bigBytes) : 0,
    keepMeta: false,
  });
  console.log(out, res.bytes, "bytes", messages, "messages");
}
