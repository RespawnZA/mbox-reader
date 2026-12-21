import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { writeMbox } from "./gen-fixtures.mjs";
import { emlBlob, indexMbox, MboxError, parseDate, parseSeparatorDate, readRawMessage, splitLabels, unescapeFromLines } from "../site/js/mbox-index.js";
import { loadMessage, matchesText, searchBodies } from "../site/js/message.js";
import { emlName, pdfName, cleanName, formatBytes } from "../site/js/names.js";
import { createPdfBuilder, wrapLine, cleanForPdf, MAX_EMAILS_PER_PDF } from "../site/js/pdf.js";
import { loadPdfLibs, loadFonts } from "./pdf-env.js";

let dir;
let small;
let smallMeta;
let crlf;
let crlfMeta;
let medium;
let mediumMeta;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "mbox-reader-test-"));
  small = path.join(dir, "small.mbox");
  smallMeta = (await writeMbox(small, { messages: 60, seed: 7 })).metas;
  crlf = path.join(dir, "crlf.mbox");
  crlfMeta = (await writeMbox(crlf, { messages: 12, seed: 3, crlf: true })).metas;
  medium = path.join(dir, "medium.mbox");
  mediumMeta = (await writeMbox(medium, { messages: 300, seed: 11, bigEvery: 7, bigBytes: 200000 })).metas;
});

after(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const blobOf = (file) => fs.openAsBlob(file);

test("index finds every message with correct offsets and headers", async () => {
  const blob = await blobOf(small);
  const entries = await indexMbox(blob);
  assert.equal(entries.length, 60);
  assert.equal(entries[0].l, 0);
  for (let k = 0; k < entries.length; k++) {
    assert.equal(entries[k].i, k);
    assert.equal(entries[k].subject, smallMeta[k].subject);
    assert.deepEqual(entries[k].labels, smallMeta[k].labels);
    assert.equal(entries[k].ts, smallMeta[k].ts);
    assert.equal(entries[k].from, smallMeta[k].from);
    if (k + 1 < entries.length) assert.equal(entries[k].e, entries[k + 1].l);
  }
  assert.equal(entries[entries.length - 1].e, blob.size);
});

test("small slices give the same index as one big read", async () => {
  const blob = await blobOf(small);
  const whole = await indexMbox(blob);
  const sliced = await indexMbox(blob, { sliceBytes: 3001, overlap: 4096 });
  assert.deepEqual(sliced, whole);
});

test("a line starting with From that is not followed by a header is not a message", async () => {
  const entries = await indexMbox(await blobOf(small));
  const kind5 = smallMeta.find((m) => m.kind === 5);
  const blob = await blobOf(small);
  const { bytes } = await readRawMessage(blob, entries[kind5.n]);
  const text = Buffer.from(bytes).toString("utf8");
  assert.match(text, /\nFrom me at 10:30 on 2020\n/);
  assert.equal(entries.length, 60);
});

test("EML bytes drop the separator, unescape quoted From lines and trim the closing blank line", async () => {
  const blob = await blobOf(small);
  const entries = await indexMbox(blob);
  const kind5 = smallMeta.find((m) => m.kind === 5);
  const { bytes } = await readRawMessage(blob, entries[kind5.n]);
  const text = Buffer.from(bytes).toString("utf8");
  assert.ok(text.startsWith("X-GM-THRID:"));
  assert.match(text, /\nFrom the quoted part /);
  assert.match(text, /\n>From deeper\n/);
  assert.ok(text.endsWith("End\n"));
});

test("EML blob built in chunks equals the one-read bytes for every chunk size", async () => {
  const blob = await blobOf(medium);
  const entries = await indexMbox(blob);
  for (const k of [2, 5, 8, 14]) {
    const { bytes } = await readRawMessage(blob, entries[k]);
    for (const chunk of [7, 64, 1000, 65536, 8 * 1024 * 1024]) {
      const out = Buffer.from(await (await emlBlob(blob, entries[k], chunk)).arrayBuffer());
      assert.ok(Buffer.from(bytes).equals(out), "message " + k + " chunk " + chunk);
    }
  }
});

test("unescapeFromLines removes one level of quoting only on From lines", () => {
  const input = Buffer.from(">From a\n>>From b\n>Fromage\n> From c\nx\n>From last");
  assert.equal(Buffer.from(unescapeFromLines(input)).toString(), "From a\n>From b\n>Fromage\n> From c\nx\nFrom last");
});

test("CRLF files are indexed and read", async () => {
  const blob = await blobOf(crlf);
  const entries = await indexMbox(blob);
  assert.equal(entries.length, 12);
  assert.equal(entries[4].subject, crlfMeta[4].subject);
  const message = await loadMessage(blob, entries[0]);
  assert.match(message.text, /token0/);
});

test("messages parse: plain, quoted-printable, html-only, base64 Cyrillic, attachment", async () => {
  const blob = await blobOf(small);
  const entries = await indexMbox(blob);
  const byKind = (k) => smallMeta.find((m) => m.kind === k);
  const plain = await loadMessage(blob, entries[byKind(0).n]);
  assert.match(plain.text, /Regards/);
  assert.equal(plain.attachments.length, 0);
  const qp = await loadMessage(blob, entries[byKind(1).n]);
  assert.match(qp.text, /Crème brûlée at the café/);
  const html = await loadMessage(blob, entries[byKind(3).n]);
  assert.match(html.text, /Only html here/);
  assert.ok(html.htmlOnly);
  assert.ok(!/<p>/.test(html.text));
  const cyr = await loadMessage(blob, entries[byKind(4).n]);
  assert.match(cyr.text, /Здравствуйте/);
  assert.match(cyr.subject, /Привет/);
  const att = await loadMessage(blob, entries[byKind(2).n]);
  assert.deepEqual(att.attachments.map((a) => [a.name, a.size]), [[byKind(2).attachments[0].name, 3000]]);
});

test("date parsing", () => {
  assert.equal(parseDate("Mon, 14 Mar 2022 12:34:56 +0200"), Date.UTC(2022, 2, 14, 10, 34, 56));
  assert.equal(parseDate("14 Mar 2022 12:34 -0500 (EST)"), Date.UTC(2022, 2, 14, 17, 34, 0));
  assert.equal(parseDate("Tue, 3 Jan 99 01:02:03 GMT"), Date.UTC(1999, 0, 3, 1, 2, 3));
  assert.equal(parseDate("garbage"), null);
  assert.equal(parseSeparatorDate("From x@y Mon Mar 14 12:34:56 +0000 2022"), Date.UTC(2022, 2, 14, 12, 34, 56));
});

test("labels split on commas outside quotes and decode encoded words", () => {
  assert.deepEqual(splitLabels("Inbox,Important,Category Updates"), ["Inbox", "Important", "Category Updates"]);
  assert.deepEqual(splitLabels('Inbox,"Work, 2021",Sent'), ["Inbox", "Work, 2021", "Sent"]);
  assert.deepEqual(splitLabels(""), []);
});

test("not-an-mbox inputs give clear errors", async () => {
  const cases = [
    [Buffer.from([0x50, 0x4b, 3, 4, 0, 0, 0, 0]), "zip"],
    [Buffer.from([0x1f, 0x8b, 8, 0, 0, 0]), "gzip"],
    [Buffer.alloc(0), "empty"],
    [Buffer.from("Just some text.\nNothing here.\n"), "no-messages"],
    [Buffer.from("From: a@example.com\nTo: b@example.com\nSubject: one eml\n\nbody\n"), "no-messages"],
  ];
  for (const [bytes, code] of cases) {
    const file = path.join(dir, "bad-" + code + ".bin");
    fs.writeFileSync(file, bytes);
    await assert.rejects(indexMbox(await blobOf(file)), (e) => e instanceof MboxError && e.code === code);
  }
});

test("classic separator lines with remote from are accepted", async () => {
  const file = path.join(dir, "classic.mbox");
  const msg = (n) => "From alice Sat Jan  3 01:05:34 1996 remote from hosta\nFrom: Alice <alice@example.com>\nSubject: Old " + n + "\nDate: Sat, 3 Jan 1996 01:05:34 +0000\n\nBody " + n + "\n\n";
  fs.writeFileSync(file, msg(1) + msg(2));
  const entries = await indexMbox(await blobOf(file));
  assert.deepEqual(entries.map((e) => e.subject), ["Old 1", "Old 2"]);
});

test("a file with a few bytes of junk before the first From line still indexes", async () => {
  const file = path.join(dir, "junk.mbox");
  const body = fs.readFileSync(small);
  fs.writeFileSync(file, Buffer.concat([Buffer.from("\n\n"), body]));
  const entries = await indexMbox(await blobOf(file));
  assert.equal(entries.length, 60);
});

test("multi-slice file with large attachments indexes exactly and reads a big message", async () => {
  const blob = await blobOf(medium);
  const seen = [];
  const entries = await indexMbox(blob, { sliceBytes: 1024 * 1024, onProgress: (d, t, c) => seen.push([d, t, c]) });
  assert.ok(blob.size > 8 * 1024 * 1024, "fixture is " + blob.size);
  assert.equal(entries.length, 300);
  assert.ok(seen.length > 5);
  assert.equal(seen[seen.length - 1][0], blob.size);
  for (let k = 0; k < entries.length; k++) {
    assert.equal(entries[k].subject, mediumMeta[k].subject);
    assert.equal(entries[k].ts, mediumMeta[k].ts);
  }
  const big = mediumMeta.find((m) => m.kind === 2 && m.attachments[0].size === 200000);
  const message = await loadMessage(blob, entries[big.n]);
  assert.equal(message.attachments[0].size, 200000);
});

test("cancel stops the index", async () => {
  let calls = 0;
  await assert.rejects(
    indexMbox(await blobOf(medium), { sliceBytes: 1024 * 1024, isCancelled: () => ++calls > 2 }),
    (e) => e.code === "cancelled"
  );
});

test("search covers headers, and body text through the decoders", async () => {
  const blob = await blobOf(small);
  const entries = await indexMbox(blob);
  assert.ok(matchesText(entries[0], entries[0].subject.toLowerCase().split(" ")[2]));
  const withWork = entries.find((e) => e.labels.includes("Work/Project X"));
  assert.ok(matchesText(withWork, "work/project x"));
  assert.ok(!matchesText(entries[0], "zzzz-not-there"));
  const hits = await searchBodies(blob, entries, "token17");
  assert.deepEqual(hits, [17]);
  const cafe = await searchBodies(blob, entries, "crème brûlée");
  assert.deepEqual(cafe, entries.filter((e) => smallMeta[e.i].kind === 1).map((e) => e.i));
  const cyr = await searchBodies(blob, entries, "русском");
  assert.deepEqual(cyr, entries.filter((e) => smallMeta[e.i].kind === 4).map((e) => e.i));
});

test("file names", () => {
  assert.equal(emlName({ ts: Date.UTC(2021, 2, 1), subject: 'Re: a/b\\c: "quote"?' }), "2021-03-01 Re a b c quote.eml");
  assert.equal(emlName({ ts: null, subject: "" }), "undated no subject.eml");
  assert.ok(emlName({ ts: 0, subject: "x".repeat(300) }).length < 100);
  assert.equal(cleanName("..hidden. ", 40), "hidden");
  assert.equal(
    pdfName({ title: "Inbox", entries: [{ ts: Date.UTC(2021, 0, 2) }, { ts: Date.UTC(2022, 5, 9) }] }),
    "Inbox_2021-01-02_to_2022-06-09_2-emails.pdf"
  );
  assert.equal(pdfName({ title: "", entries: [{ ts: Date.UTC(2021, 0, 2) }] }), "emails_2021-01-02_1-email.pdf");
  assert.equal(formatBytes(1536), "1.5 KB");
  assert.equal(formatBytes(5 * 1024 * 1024 * 1024), "5.00 GB");
});

test("wrapping respects width and breaks long words", () => {
  const measure = (s) => s.length * 5;
  const lines = wrapLine("aaa bbb ccc ddd eee fff", 40, measure);
  assert.ok(lines.every((l) => measure(l) <= 40), JSON.stringify(lines));
  assert.equal(lines.join(" "), "aaa bbb ccc ddd eee fff");
  const long = wrapLine("x".repeat(100), 40, measure);
  assert.ok(long.every((l) => measure(l) <= 40));
  assert.equal(long.join(""), "x".repeat(100));
  const quoted = wrapLine("> " + "word ".repeat(30), 100, measure);
  assert.ok(quoted.every((l) => l.startsWith(">")));
  assert.deepEqual(wrapLine("", 40, measure), [""]);
});

test("PDF output has the pages, text and scripts we expect", async () => {
  const lib = loadPdfLibs();
  const fonts = loadFonts();
  const blob = await blobOf(small);
  const entries = await indexMbox(blob);
  const chosen = [0, 2, 3, 4, 5, 1].map((k) => entries[k]);
  const builder = await createPdfBuilder({ ...lib, ...fonts, total: chosen.length, title: "Test" });
  for (const entry of chosen) builder.add(await loadMessage(blob, entry));
  const bytes = await builder.finish();
  assert.ok(builder.pageCount() >= chosen.length);
  const reloaded = await lib.lib.PDFDocument.load(bytes);
  assert.equal(reloaded.getPageCount(), builder.pageCount());
  const file = path.join(dir, "out.pdf");
  fs.writeFileSync(file, bytes);
  const text = execFileSync("pdftotext", ["-layout", file, "-"], { encoding: "utf8" });
  assert.match(text, /Здравствуйте/);
  assert.match(text, /Привет 4 отчёт/);
  assert.match(text, /Crème brûlée/);
  assert.match(text, /Only html here/);
  assert.match(text, /file-2\.bin \(2\.9 KB\)/);
  assert.match(text, /Email 1 of 6, page 1/);
  assert.match(text, /Email 6 of 6, page 1/);
  assert.match(text, /From\s+Alice Example/);
  assert.ok(!/BOUNDARY/.test(text));
});

test("characters the font lacks print as a question mark", async () => {
  const lib = loadPdfLibs();
  const fonts = loadFonts();
  const builder = await createPdfBuilder({ ...lib, ...fonts, total: 1, title: "t" });
  const cleaned = cleanForPdf("ok 日本語 😀 שלום ü", builder.supported);
  assert.equal(cleaned, "ok ??? 😀 ???? ü");
});

test("a very long email stops at the page limit with a note", async () => {
  const lib = loadPdfLibs();
  const fonts = loadFonts();
  const builder = await createPdfBuilder({ ...lib, ...fonts, total: 1, title: "t" });
  const text = Array.from({ length: 6000 }, (_, i) => "line " + i + " of a very long email body").join("\n");
  builder.add({ subject: "Long", from: "a@example.com", to: "b@example.com", cc: "", dateText: "x", labels: [], attachments: [], text });
  assert.ok(builder.pageCount() <= 41);
  const file = path.join(dir, "long.pdf");
  fs.writeFileSync(file, await builder.finish());
  const out = execFileSync("pdftotext", [file, "-"], { encoding: "utf8" });
  assert.match(out, /Save this email as EML/);
});

test("a quote prefix wider than the page does not break wrapping", () => {
  const measure = (s) => s.length * 5;
  const lines = wrapLine(">".repeat(60) + " " + "word ".repeat(20), 100, measure);
  assert.ok(lines.every((l) => measure(l) <= 100), JSON.stringify(lines));
});

test("free limit constant", () => {
  assert.equal(MAX_EMAILS_PER_PDF, 1000);
});
