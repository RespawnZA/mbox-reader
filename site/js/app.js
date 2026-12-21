import { createEngine } from "./engine.js";
import { emlBlob, MboxError } from "./mbox-index.js";
import { DISPLAY_PARSE_BYTES, loadMessage, matchesText } from "./message.js";
import { attachmentList, cleanName, emlName, formatBytes, pdfName } from "./names.js";
import { createPdfBuilder, MAX_EMAILS_PER_PDF } from "./pdf.js";

const $ = (id) => document.getElementById(id);
const PAGE = 200;
const NO_LABEL = "\u0000none";
const nf = new Intl.NumberFormat("en");

const state = {
  file: null,
  entries: [],
  filtered: [],
  shown: PAGE,
  selected: new Set(),
  current: null,
  bodyTerm: "",
  bodyHits: new Set(),
  resultSent: false,
  busy: false,
  readToken: 0,
};
const engine = createEngine();

function telemetry(name) {
  try {
    if (window.it && typeof window.it[name] === "function") window.it[name]();
  } catch (e) {}
}

function setStatus(text, kind) {
  const el = $("status");
  el.textContent = text;
  el.className = "status" + (kind ? " " + kind : "");
}

function showProgress(on, value, max) {
  $("progress").hidden = !on;
  if (on && max) {
    $("bar").max = max;
    $("bar").value = value;
  }
}

function dayText(ts) {
  return ts === null || ts === undefined ? "no date" : new Date(ts).toISOString().slice(0, 10);
}

function resetViewer() {
  state.entries = [];
  state.filtered = [];
  state.selected = new Set();
  state.current = null;
  state.bodyTerm = "";
  state.bodyHits = new Set();
  state.resultSent = false;
  state.shown = PAGE;
  $("viewer").hidden = true;
  $("list").replaceChildren();
  $("reader").replaceChildren();
}

function errorText(e) {
  if (e instanceof MboxError || (e && typeof e.code === "string" && e.code !== "read")) return e.message;
  return "This file could not be read. The browser said: " + (e && e.message ? e.message : "unknown error") + ".";
}

async function openFile(file) {
  if (state.busy) {
    setStatus("Wait for the current job to finish, or press Cancel, before opening another file.", "bad");
    return;
  }
  state.busy = true;
  resetViewer();
  state.file = file;
  setStatus("Reading " + file.name + " (" + formatBytes(file.size) + ")...");
  showProgress(true, 0, file.size);
  $("cancel").hidden = false;
  const started = Date.now();
  try {
    const entries = await engine.index(file, (p) => {
      showProgress(true, p.done, p.total);
      setStatus("Reading " + formatBytes(p.done) + " of " + formatBytes(p.total) + ". " + nf.format(p.count) + " emails found so far.");
    });
    state.entries = entries;
    showProgress(false);
    const secs = Math.max(1, Math.round((Date.now() - started) / 1000));
    setStatus(nf.format(entries.length) + " emails found in " + formatBytes(file.size) + " (read in " + secs + " s). Nothing was uploaded.", "ok");
    buildLabelOptions();
    $("viewer").hidden = false;
    applyFilters(true);
    if (state.filtered.length) await showMessage(state.filtered[0]);
  } catch (e) {
    showProgress(false);
    if (e && e.code === "cancelled") {
      setStatus("Cancelled.");
    } else {
      setStatus(errorText(e), "bad");
      telemetry("error");
    }
  } finally {
    state.busy = false;
    $("cancel").hidden = true;
  }
}

function buildLabelOptions() {
  const counts = new Map();
  let none = 0;
  for (const e of state.entries) {
    if (!e.labels.length) none++;
    for (const l of e.labels) counts.set(l, (counts.get(l) || 0) + 1);
  }
  const select = $("label");
  select.replaceChildren();
  const add = (value, text) => {
    const o = document.createElement("option");
    o.value = value;
    o.textContent = text;
    select.appendChild(o);
  };
  add("", "All emails (" + nf.format(state.entries.length) + ")");
  for (const [label, n] of Array.from(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
    add(label, label + " (" + nf.format(n) + ")");
  }
  if (none && counts.size) add(NO_LABEL, "No label (" + nf.format(none) + ")");
  $("label-wrap").hidden = counts.size === 0;
}

function dateBound(id, end) {
  const v = $(id).value;
  if (!v) return null;
  const ms = Date.parse(v + "T00:00:00Z");
  if (Number.isNaN(ms)) return null;
  return end ? ms + 86400000 : ms;
}

function passesNonText(e, label, from, to) {
  if (label) {
    if (label === NO_LABEL ? e.labels.length : !e.labels.includes(label)) return false;
  }
  if (from !== null || to !== null) {
    if (e.ts === null) return false;
    if (from !== null && e.ts < from) return false;
    if (to !== null && e.ts >= to) return false;
  }
  return true;
}

function sortKey(e) {
  return e.ts === null ? Number.MAX_SAFE_INTEGER : e.ts;
}

function applyFilters(resetPage) {
  const needle = $("q").value.trim().toLowerCase();
  const label = $("label").value;
  const from = dateBound("from", false);
  const to = dateBound("to", true);
  const bodyActive = needle && needle === state.bodyTerm.toLowerCase();
  const out = [];
  for (const e of state.entries) {
    if (!passesNonText(e, label, from, to)) continue;
    if (needle && !matchesText(e, needle) && !(bodyActive && state.bodyHits.has(e.i))) continue;
    out.push(e.i);
  }
  const newest = $("order").value === "newest";
  const dated = out.filter((i) => state.entries[i].ts !== null).sort((a, b) => state.entries[a].ts - state.entries[b].ts || a - b);
  const undated = out.filter((i) => state.entries[i].ts === null);
  if (newest) dated.reverse();
  out.length = 0;
  out.push(...dated, ...undated);
  state.filtered = out;
  if (resetPage) state.shown = PAGE;
  renderList();
}

function renderList() {
  const list = $("list");
  list.replaceChildren();
  const frag = document.createDocumentFragment();
  const upto = Math.min(state.shown, state.filtered.length);
  for (let k = 0; k < upto; k++) {
    const e = state.entries[state.filtered[k]];
    const li = document.createElement("li");
    li.dataset.i = String(e.i);
    li.className = "row" + (state.current === e.i ? " current" : "");
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.className = "pick";
    cb.checked = state.selected.has(e.i);
    cb.setAttribute("aria-label", "Select this email for the PDF");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "open";
    const d = document.createElement("span");
    d.className = "d";
    d.textContent = dayText(e.ts);
    const f = document.createElement("span");
    f.className = "f";
    f.textContent = e.from || "(no sender)";
    const s = document.createElement("span");
    s.className = "s";
    s.textContent = e.subject || "(no subject)";
    btn.append(d, f, s);
    li.append(cb, btn);
    frag.appendChild(li);
  }
  list.appendChild(frag);
  $("count").textContent = "Showing " + nf.format(upto) + " of " + nf.format(state.filtered.length) + " emails" + (state.filtered.length === state.entries.length ? "" : " (filtered from " + nf.format(state.entries.length) + ")");
  $("more").hidden = upto >= state.filtered.length;
  $("empty").hidden = state.filtered.length > 0;
  updateSelection();
}

function updateSelection() {
  const n = state.selected.size;
  const btn = $("pdf");
  btn.textContent = n ? "Save " + nf.format(n) + " selected as one PDF" : "Save selected as one PDF";
  $("clear").disabled = n === 0;
  const note = $("limit-note");
  note.textContent = n > MAX_EMAILS_PER_PDF ? "A PDF holds up to " + nf.format(MAX_EMAILS_PER_PDF) + " emails. Select fewer, for example one label or one date range at a time." : "";
  btn.disabled = n === 0 || n > MAX_EMAILS_PER_PDF || state.busy;
}

function row(label, value) {
  if (!value) return null;
  const wrap = document.createDocumentFragment();
  const dt = document.createElement("dt");
  dt.textContent = label;
  const dd = document.createElement("dd");
  dd.textContent = value;
  wrap.append(dt, dd);
  return wrap;
}

async function showMessage(index) {
  const entry = state.entries[index];
  const token = ++state.readToken;
  state.current = index;
  for (const li of $("list").children) li.classList.toggle("current", li.dataset.i === String(index));
  const reader = $("reader");
  reader.replaceChildren();
  const loading = document.createElement("p");
  loading.textContent = "Opening email...";
  reader.appendChild(loading);
  let message;
  try {
    message = await loadMessage(state.file, entry);
  } catch (e) {
    if (token !== state.readToken) return;
    reader.replaceChildren();
    const p = document.createElement("p");
    p.className = "status bad";
    p.textContent = "This email could not be shown: " + (e && e.message ? e.message : "unknown error") + ". You can still save it as EML.";
    const eml = document.createElement("button");
    eml.type = "button";
    eml.textContent = "Save this email as EML";
    eml.addEventListener("click", () => saveEml(entry));
    reader.append(p, eml);
    return;
  }
  if (token !== state.readToken) return;
  reader.replaceChildren();
  const h = document.createElement("h2");
  h.textContent = message.subject || "(no subject)";
  const dl = document.createElement("dl");
  dl.className = "meta";
  for (const r of [row("From", message.from), row("To", message.to), row("Cc", message.cc), row("Date", message.dateText), row("Labels", message.labels.join(", "))]) {
    if (r) dl.appendChild(r);
  }
  reader.append(h, dl);
  if (message.attachments.length) {
    const p = document.createElement("p");
    p.className = "attach";
    p.textContent = "Attachments: " + attachmentList(message.attachments, message.truncated) + ". Save the email as EML to keep them.";
    reader.appendChild(p);
  }
  const body = document.createElement("pre");
  body.className = "body";
  body.textContent = message.text.trim() ? message.text : "(no text in this email)";
  reader.appendChild(body);
  if (message.htmlOnly) {
    const p = document.createElement("p");
    p.className = "note";
    p.textContent = "This email is HTML only. It is shown as plain text, and no pictures are loaded from the internet.";
    reader.appendChild(p);
  }
  if (message.truncated) {
    const p = document.createElement("p");
    p.className = "note";
    p.textContent = "This email is very large. Only the first " + formatBytes(DISPLAY_PARSE_BYTES) + " is shown here. Save it as EML to get all of it.";
    reader.appendChild(p);
  }
  const actions = document.createElement("p");
  const eml = document.createElement("button");
  eml.type = "button";
  eml.textContent = "Save this email as EML";
  eml.addEventListener("click", () => saveEml(entry));
  actions.appendChild(eml);
  reader.appendChild(actions);
  if (!state.resultSent) {
    state.resultSent = true;
    $("paid").hidden = false;
    telemetry("result");
  }
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function saveEml(entry) {
  try {
    download(await emlBlob(state.file, entry), emlName(entry));
    setStatus("Saved " + emlName(entry) + ".", "ok");
  } catch (e) {
    setStatus("Could not save this email: " + (e && e.message ? e.message : "unknown error"), "bad");
  }
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error("could not load " + src));
    document.head.appendChild(s);
  });
}

async function fetchBytes(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error("could not load " + url);
  return new Uint8Array(await res.arrayBuffer());
}

async function savePdf() {
  if (state.busy || !state.selected.size) return;
  const chosen = Array.from(state.selected)
    .map((i) => state.entries[i])
    .sort((a, b) => sortKey(a) - sortKey(b) || a.i - b.i);
  if (chosen.length > MAX_EMAILS_PER_PDF) return;
  state.busy = true;
  updateSelection();
  showProgress(true, 0, chosen.length);
  try {
    setStatus("Preparing the PDF...");
    if (!window.PDFLib) await loadScript("/vendor/pdf-lib.min.js");
    if (!window.fontkit) await loadScript("/vendor/fontkit.umd.min.js");
    const [regularBytes, boldBytes] = await Promise.all([fetchBytes("/fonts/DejaVuSans.ttf"), fetchBytes("/fonts/DejaVuSans-Bold.ttf")]);
    const labelValue = $("label").value;
    const base = state.file.name.replace(/\.[^.]*$/, "");
    const title = labelValue && labelValue !== NO_LABEL ? labelValue : cleanName(base, 40) || "emails";
    const builder = await createPdfBuilder({ lib: window.PDFLib, fontkit: window.fontkit, regularBytes, boldBytes, total: chosen.length, title });
    for (let k = 0; k < chosen.length; k++) {
      setStatus("Adding email " + nf.format(k + 1) + " of " + nf.format(chosen.length) + " to the PDF...");
      showProgress(true, k, chosen.length);
      try {
        builder.add(await loadMessage(state.file, chosen[k]));
      } catch (e) {
        builder.add({ subject: chosen[k].subject, from: chosen[k].from, to: chosen[k].to, cc: "", dateText: chosen[k].dateText, labels: chosen[k].labels, attachments: [], text: "[This email could not be read.]" });
      }
      if (k % 5 === 0) await new Promise((r) => setTimeout(r));
    }
    setStatus("Finishing the PDF...");
    const bytes = await builder.finish();
    const name = pdfName({ title, entries: chosen });
    download(new Blob([bytes], { type: "application/pdf" }), name);
    setStatus("Saved " + name + " (" + nf.format(builder.pageCount()) + " pages, " + formatBytes(bytes.length) + "). Nothing was uploaded.", "ok");
  } catch (e) {
    setStatus("The PDF could not be made: " + (e && e.message ? e.message : "unknown error"), "bad");
  } finally {
    showProgress(false);
    state.busy = false;
    updateSelection();
  }
}

async function searchText() {
  const term = $("q").value.trim();
  if (!term || state.busy) return;
  const label = $("label").value;
  const from = dateBound("from", false);
  const to = dateBound("to", true);
  const needle = term.toLowerCase();
  const candidates = [];
  for (const e of state.entries) {
    if (passesNonText(e, label, from, to) && !matchesText(e, needle)) candidates.push(e.i);
  }
  state.busy = true;
  state.bodyTerm = term;
  state.bodyHits = new Set();
  $("cancel").hidden = false;
  showProgress(true, 0, Math.max(candidates.length, 1));
  try {
    const result = await engine.search(term, candidates, (p) => {
      for (const i of p.hits) state.bodyHits.add(i);
      showProgress(true, p.done, p.total);
      setStatus("Searching the text of emails: " + nf.format(p.done) + " of " + nf.format(p.total) + ". " + nf.format(state.bodyHits.size) + " more found.");
    });
    for (const i of result.hits) state.bodyHits.add(i);
    setStatus((result.cancelled ? "Stopped. " : "") + "Text search done: " + nf.format(state.bodyHits.size) + " more emails contain " + term + ".", "ok");
  } catch (e) {
    setStatus("The text search failed: " + (e && e.message ? e.message : "unknown error"), "bad");
  } finally {
    showProgress(false);
    $("cancel").hidden = true;
    state.busy = false;
    applyFilters(true);
  }
}

function init() {
  const drop = $("drop");
  const input = $("file");
  const stop = (e) => e.preventDefault();
  window.addEventListener("dragover", stop);
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    drop.classList.remove("over");
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) openFile(f);
  });
  drop.addEventListener("dragenter", () => drop.classList.add("over"));
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  input.addEventListener("change", () => {
    if (input.files && input.files[0]) openFile(input.files[0]);
    input.value = "";
  });
  $("cancel").addEventListener("click", () => engine.cancel());
  let timer = null;
  $("q").addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => applyFilters(true), 150);
  });
  $("q").addEventListener("keydown", (e) => {
    if (e.key === "Enter") applyFilters(true);
  });
  for (const id of ["label", "from", "to", "order"]) $(id).addEventListener("change", () => applyFilters(true));
  $("text-search").addEventListener("click", searchText);
  $("more").addEventListener("click", () => {
    state.shown += PAGE;
    renderList();
  });
  $("list").addEventListener("click", (e) => {
    const li = e.target.closest("li");
    if (!li) return;
    const i = Number(li.dataset.i);
    if (e.target.classList.contains("pick")) {
      if (e.target.checked) state.selected.add(i);
      else state.selected.delete(i);
      updateSelection();
    } else if (e.target.closest("button.open")) {
      showMessage(i);
    }
  });
  $("select-all").addEventListener("click", () => {
    state.selected = new Set(state.filtered.slice(0, MAX_EMAILS_PER_PDF));
    renderList();
    if (state.filtered.length > MAX_EMAILS_PER_PDF) {
      $("limit-note").textContent = "Selected the first " + nf.format(MAX_EMAILS_PER_PDF) + " of " + nf.format(state.filtered.length) + ", the most one PDF holds. Narrow by label or date and save again for the rest.";
    }
  });
  $("clear").addEventListener("click", () => {
    state.selected = new Set();
    renderList();
  });
  $("pdf").addEventListener("click", savePdf);
  $("paid-button").addEventListener("click", () => {
    telemetry("paidClick");
    setTimeout(() => {
      location.href = "/not-on-sale";
    }, 150);
  });
}

init();
