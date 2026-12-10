/* global twineManagerPageOp */
"use strict";

const api = globalThis.browser ?? globalThis.chrome;
const $ = (id) => document.getElementById(id);

const state = {
  tabId: null,
  frames: [],        // [{frameId, info}]
  frameId: 0,
  info: null,
  data: null,        // last "read" result
  open: new Set(),   // expanded node keys
  editingJson: null, // path key of the node being JSON-edited
  source: null,      // Harlowe: which save data is being edited
};
const isHarlowe = () => state.info && state.info.engine === "harlowe";

// ---------- talking to the page ----------

async function run(op, arg, frameIds) {
  const results = await api.scripting.executeScript({
    target: frameIds ? { tabId: state.tabId, frameIds } : { tabId: state.tabId, allFrames: true },
    world: "MAIN",
    func: twineManagerPageOp,
    args: [op, arg ?? null],
  });
  return results;
}

async function call(op, arg) {
  const [r] = await run(op, arg, [state.frameId]);
  const res = r && r.result;
  if (!res) throw new Error("The game page did not answer. Try Refresh.");
  if (!res.ok) throw new Error(res.error || "Something went wrong");
  return res;
}

// ---------- status ----------

let statusTimer = null;
function showStatus(text, kind = "ok", sticky = false) {
  const el = $("status");
  el.textContent = text;
  el.className = "status " + kind;
  el.hidden = false;
  clearTimeout(statusTimer);
  if (!sticky) statusTimer = setTimeout(() => { el.hidden = true; }, kind === "error" ? 7000 : 2500);
}

function explainAccessError(e) {
  const msg = String((e && e.message) || e);
  if (/file:|Cannot access contents of url "file/i.test(msg)) {
    return "This game is a local file. In Chrome, open chrome://extensions, click Details on Twine Manager, and turn on \"Allow access to file URLs\".";
  }
  if (/Cannot access|Missing host permission|cannot be scripted|chrome:\/\/|about:/i.test(msg)) {
    return "Twine Manager can't reach this page. If it's a game, check that the extension is allowed to run on this site.\n\n" + msg;
  }
  return msg;
}

// ---------- startup ----------

async function init() {
  const params = new URLSearchParams(location.search);
  if (params.get("tab")) {
    state.tabId = Number(params.get("tab"));
    document.body.classList.add("in-tab");
    $("open-tab").hidden = true;
  } else {
    const [tab] = await api.tabs.query({ active: true, currentWindow: true });
    state.tabId = tab && tab.id;
  }
  bindUi();
  await discover();
}

async function discover() {
  let results;
  try {
    results = await run("probe");
  } catch (e) {
    $("main").hidden = true;
    showStatus(explainAccessError(e), "error", true);
    return;
  }
  state.frames = results
    .filter((r) => r && r.result && r.result.info)
    .map((r) => ({ frameId: r.frameId, info: r.result.info }));
  const supported = state.frames.filter((f) => f.info.engine === "sugarcube" || f.info.engine === "harlowe");
  if (!supported.length) {
    $("main").hidden = true;
    const other = state.frames[0];
    showStatus(other ? other.info.note : "No Twine game found on this page.\n\nTwine Manager works with SugarCube 2 and Harlowe 3 games, including ones embedded in a frame (like on itch.io).", "error", true);
    return;
  }
  const sel = $("frame");
  sel.innerHTML = "";
  for (const f of supported) {
    const o = document.createElement("option");
    o.value = f.frameId;
    o.textContent = `${f.info.story} (${f.frameId === 0 ? "page" : "frame " + f.frameId})`;
    sel.append(o);
  }
  sel.hidden = supported.length < 2;
  if (!supported.some((f) => f.frameId === state.frameId)) state.frameId = supported[0].frameId;
  sel.value = String(state.frameId);
  $("status").hidden = true;
  $("main").hidden = false;
  await refresh();
}

async function refresh() {
  let res;
  try {
    res = await call("read", { source: state.source });
  } catch (e) {
    showStatus(explainAccessError(e), "error", true);
    return;
  }
  state.data = res;
  state.info = res.info;
  state.source = res.source ?? null;
  renderHeader();
  renderVars();
  renderSaves();
  if (res.info.note) showStatus(res.info.note, "error", true);
}

// ---------- header ----------

function renderHeader() {
  const i = state.info;
  $("story").textContent = i.story || "Untitled story";
  $("engine").textContent = ` ${i.engine === "sugarcube" ? "SugarCube" : "Harlowe"} ${i.version || ""}`;
  document.title = `Twine Manager: ${i.story}`;
  const sc = i.engine === "sugarcube";
  $("rerender-wrap").hidden = !sc;
  $("rerender-now").textContent = sc ? "Re-render now" : "Reload game";
  $("rerender-now").title = sc ? "Show the current passage again with the new values" : "Reload the page so Harlowe picks up your edits to the current game";
  $("temp-wrap").hidden = !sc;
  $("harlowe-note").hidden = sc;
  $("add-value").placeholder = sc ? 'Value as JSON, e.g. 10, "text", true, [1,2]' : 'Harlowe code, e.g. 10, "text", true, (a: 1, 2)';
  const src = $("source");
  src.hidden = sc;
  if (!sc) {
    src.innerHTML = "";
    for (const s of state.data.sources || []) src.append(el("option", { value: s.id }, s.label));
    if (state.source) src.value = state.source;
  }
}

// ---------- variable tree ----------

const pathKey = (scope, path) => scope + ":" + JSON.stringify(path);

function typeLabel(n) {
  switch (n.t) {
    case "object": return n.cls || "object";
    case "array": return `array[${n.items.length}${n.truncated ? "+" : ""}]`;
    case "map": return `map(${n.entries.length}${n.truncated ? "+" : ""})`;
    case "set": return `set(${n.items.length}${n.truncated ? "+" : ""})`;
    case "harlowe": return "code";
    case "harlowe-ref": return "ref";
    default: return n.t;
  }
}

function isContainer(n) {
  return n.t === "object" || n.t === "array" || n.t === "map" || n.t === "set";
}

function preview(n, budget = 60) {
  switch (n.t) {
    case "string": return JSON.stringify(n.v);
    case "number": case "boolean": return String(n.v);
    case "null": case "undefined": return n.t;
    case "date": return n.v;
    case "array": case "set": {
      const parts = []; let len = 2;
      for (const x of n.items) { const p = preview(x, 20); len += p.length + 2; if (len > budget) { parts.push("…"); break; } parts.push(p); }
      return (n.t === "set" ? "{" : "[") + parts.join(", ") + (n.t === "set" ? "}" : "]");
    }
    case "object": case "map": {
      const parts = []; let len = 2;
      for (const [k, v] of n.entries) {
        const p = (n.t === "map" ? preview(k, 15) : k) + ": " + preview(v, 15);
        len += p.length + 2; if (len > budget) { parts.push("…"); break; } parts.push(p);
      }
      return "{" + parts.join(", ") + "}";
    }
    default: return n.desc || n.t;
  }
}

// Encoded node -> JSON text using the $map/$set/$date conventions.
function toJsonValue(n) {
  switch (n.t) {
    case "string": case "boolean": return n.v;
    case "number": return typeof n.v === "number" ? n.v : null;
    case "null": return null;
    case "undefined": return { $undefined: true };
    case "date": return { $date: n.v };
    case "array": return n.items.map(toJsonValue);
    case "set": return { $set: n.items.map(toJsonValue) };
    case "map": return { $map: n.entries.map(([k, v]) => [toJsonValue(k), toJsonValue(v)]) };
    case "object": { const o = {}; for (const [k, v] of n.entries) o[k] = toJsonValue(v); return o; }
    default: throw new Error("not representable");
  }
}

function jsonEditable(n) {
  if (n.truncated) return false;
  switch (n.t) {
    case "array": case "set": return n.items.every(jsonEditable);
    case "map": return n.entries.every(([k, v]) => jsonEditable(k) && jsonEditable(v));
    case "object": return n.entries.every(([, v]) => jsonEditable(v));
    case "opaque": case "function": case "other": return false;
    default: return true;
  }
}

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) e.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids) if (kid != null) e.append(kid);
  return e;
}

function renderVars() {
  const d = state.data;
  const filter = $("filter").value.trim().toLowerCase();
  const draw = (target, entries, scope, prefix) => {
    target.innerHTML = "";
    if (!entries) {
      target.append(el("div", { class: "empty" }, isHarlowe()
        ? "No Harlowe save data yet. Play at least one passage (or make an in-game save), then press Refresh."
        : "Variables are not available."));
      return;
    }
    const shown = entries.filter(([k, v]) => !filter || k.toLowerCase().includes(filter) || (filter.length > 1 && preview(v, 400).toLowerCase().includes(filter)));
    if (!shown.length) {
      target.append(el("div", { class: "empty" }, entries.length ? "No variables match the filter." : "No variables yet."));
      return;
    }
    for (const [k, v] of shown) target.append(renderNode(scope, [{ k }], prefix + k, v, true));
  };
  draw($("vars"), d.vars, "vars", "$");
  if (d.temp) draw($("temp"), d.temp, "temp", "_");
}

function renderNode(scope, path, label, n, topLevel) {
  const key = pathKey(scope, path);
  const node = el("div", { class: "node" + (state.open.has(key) ? " open" : "") });
  const container = isContainer(n);
  const keyEl = el("span", { class: "key" + (container ? " toggle" : ""), title: label }, label);
  if (container) {
    keyEl.addEventListener("click", () => {
      if (state.open.has(key)) state.open.delete(key); else state.open.add(key);
      node.classList.toggle("open");
      if (node.classList.contains("open") && !node.querySelector(":scope > .children").childElementCount) fillChildren();
    });
  }
  const val = el("span", { class: "val" });
  if (container) {
    val.append(el("span", { class: "summary", title: preview(n, 400) }, preview(n)));
  } else {
    val.append(leafEditor(scope, path, n));
  }
  const acts = el("span", { class: "acts" });
  if (!isHarlowe() && jsonEditable(n)) {
    acts.append(el("button", { title: "Edit as JSON", onclick: () => toggleJson(scope, path, n, node) }, "{ }"));
  }
  if (!isHarlowe() && (topLevel || path.length > 1)) {
    acts.append(el("button", { class: "danger", title: topLevel ? "Delete this variable" : "Remove this entry", onclick: (ev) => confirmClick(ev.currentTarget, () => removeAt(scope, path)) }, "✕"));
  }
  node.append(el("div", { class: "line" }, keyEl, el("span", { class: "type" }, typeLabel(n)), val, acts));
  const children = el("div", { class: "children" });
  node.append(children);

  function fillChildren() {
    children.innerHTML = "";
    if (n.t === "object") for (const [k, v] of n.entries) children.append(renderNode(scope, [...path, { k }], k, v));
    if (n.t === "array") n.items.forEach((v, i) => children.append(renderNode(scope, [...path, { i }], String(i), v)));
    if (n.t === "set") n.items.forEach((v, i) => children.append(renderNode(scope, [...path, { s: i }], "•", v)));
    if (n.t === "map") for (const [k, v] of n.entries) {
      const keyOk = ["string", "number", "boolean", "null"].includes(k.t);
      children.append(renderNode(scope, keyOk ? [...path, { m: k }] : null, preview(k, 30), v));
    }
    if (n.truncated) children.append(el("div", { class: "empty" }, "(only the first 2000 entries are shown)"));
  }
  if (container && state.open.has(key)) fillChildren();
  if (state.editingJson === key) toggleJson(scope, path, n, node, true);
  return node;
}

function leafEditor(scope, path, n) {
  if (!path) return el("span", { class: "summary" }, preview(n));
  if (n.t === "boolean") {
    const cb = el("input", { type: "checkbox" });
    cb.checked = n.v;
    cb.addEventListener("change", () => setAt(scope, path, { t: "boolean", v: cb.checked }));
    return el("label", { class: "check" }, cb, String(n.v));
  }
  if (n.t === "harlowe-ref") {
    const input = el("input", { type: "text", spellcheck: "false", placeholder: `(${n.desc}) type Harlowe code to replace` });
    input.addEventListener("keydown", (e) => { if (e.key === "Enter" && input.value.trim()) setAt(scope, path, { t: "harlowe", v: input.value }); });
    return input;
  }
  if (n.t === "string" || n.t === "number" || n.t === "date" || n.t === "harlowe") {
    const input = el("input", { type: "text", spellcheck: "false", title: n.t === "harlowe" ? "Harlowe code" : "" });
    const original = String(n.v);
    input.value = original;
    const commit = () => {
      if (input.value === original) return;
      if (n.t === "number" && input.value.trim() === "") { input.classList.add("bad"); return; }
      if (n.t === "number" && Number.isNaN(Number(input.value)) && input.value.trim() !== "NaN") { input.classList.add("bad"); return; }
      setAt(scope, path, { t: n.t, v: input.value });
    };
    input.addEventListener("input", () => { input.classList.toggle("dirty", input.value !== original); input.classList.remove("bad"); });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") commit();
      if (e.key === "Escape") { input.value = original; input.classList.remove("dirty", "bad"); }
    });
    input.addEventListener("blur", commit);
    return input;
  }
  return el("span", { class: "summary", title: n.desc || "" }, preview(n));
}

function toggleJson(scope, path, n, node, forceOpen) {
  const key = pathKey(scope, path);
  const existing = node.querySelector(":scope > .json-edit");
  if (existing && !forceOpen) { existing.remove(); state.editingJson = null; return; }
  if (existing) return;
  state.editingJson = key;
  let text;
  try { text = JSON.stringify(toJsonValue(n), null, 2); } catch (e) { showStatus("This value can't be edited as JSON", "error"); return; }
  const ta = el("textarea", { rows: Math.min(14, text.split("\n").length + 1), spellcheck: "false" });
  ta.value = text;
  const box = el("div", { class: "json-edit" }, ta,
    el("div", { class: "row" },
      el("button", { onclick: () => { state.editingJson = null; setAt(scope, path, { t: "json", text: ta.value }); } }, "Save"),
      el("button", { onclick: () => { state.editingJson = null; box.remove(); } }, "Cancel"),
      el("span", { class: "muted" }, n.cls ? `Saving replaces this ${n.cls} with a plain object.` : 'Use {"$map": [[k, v]]}, {"$set": []}, {"$date": "…"} for maps, sets and dates.')));
  node.querySelector(":scope > .line").after(box);
  ta.focus();
}

function confirmClick(btn, fn) {
  if (btn.dataset.armed) { fn(); return; }
  btn.dataset.armed = "1";
  const old = btn.textContent;
  btn.textContent = "Sure?";
  setTimeout(() => { delete btn.dataset.armed; btn.textContent = old; }, 2500);
}

async function setAt(scope, path, value) {
  try {
    if (value.t === "json") JSON.parse(value.text); // fail fast in the popup
    await call("set", { scope, path, value, source: state.source, rerender: $("rerender").checked });
    showStatus("Saved");
  } catch (e) {
    showStatus(e.message, "error");
  }
  await refresh();
}

async function removeAt(scope, path) {
  try {
    await call("remove", { scope, path, rerender: $("rerender").checked });
    showStatus("Removed");
  } catch (e) {
    showStatus(e.message, "error");
  }
  await refresh();
}

// ---------- saves ----------

function renderSaves() {
  const i = state.info;
  const sc = i.engine === "sugarcube";
  $("export-help").textContent = sc
    ? "Saves the game as it is right now, including your edits. The file works with the game's own \"Load from disk\" too."
    : "Downloads every save slot this story has stored in the browser, plus the current game.";
  $("export").textContent = sc ? "Download save file" : "Download all save slots";
  $("import-help").textContent = sc
    ? "Loads a SugarCube save (.save file or pasted text) into the game right away."
    : "Restores save slots from a Twine Manager Harlowe file. Load them from inside the game afterwards.";
  const box = $("slots");
  box.innerHTML = "";
  const slots = state.data.slots || [];
  if (!slots.length) {
    box.append(el("div", { class: "empty" }, "No saves stored in the browser for this story."));
    return;
  }
  for (const s of slots) {
    const when = s.date ? new Date(s.date).toLocaleString() : "";
    const sub = [s.title, when].filter(Boolean).join(" · ");
    box.append(el("div", { class: "slot" },
      el("div", { class: "info" }, el("div", {}, s.label), sub ? el("div", { class: "muted" }, sub) : null),
      sc ? el("button", { onclick: () => slotOp("loadSlot", s.id, "Loaded") }, "Load") : null,
      el("button", { class: "danger", onclick: (ev) => confirmClick(ev.currentTarget, () => slotOp("deleteSlot", s.id, "Deleted")) }, "Delete")));
  }
}

async function slotOp(op, id, done) {
  try {
    await call(op, { id });
    showStatus(done);
  } catch (e) {
    showStatus(e.message, "error");
  }
  await refresh();
}

function fileName() {
  const i = state.info;
  const safeName = (i.story || "story").replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-") || "story";
  const d = new Date();
  const pad = (x) => String(x).padStart(2, "0");
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
  return i.engine === "sugarcube" ? `${safeName}-${stamp}.save` : `${safeName}-${stamp}.harlowe-saves.json`;
}

async function doExport(toClipboard) {
  try {
    const res = await call("exportSave");
    if (toClipboard) {
      await navigator.clipboard.writeText(res.text);
      showStatus("Copied to clipboard");
      return;
    }
    const blob = new Blob([res.text], { type: isHarlowe() ? "application/json" : "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = el("a", { href: url, download: fileName() });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    showStatus("Save downloaded");
  } catch (e) {
    showStatus(e.message, "error");
  }
}

async function doImport(text) {
  if (!text || !text.trim()) { showStatus("Nothing to import", "error"); return; }
  try {
    const res = await call("importSave", { text });
    showStatus(state.info.engine === "harlowe" ? `Restored ${res.count} save slot(s)` : "Save loaded into the game");
    $("import-text").value = "";
  } catch (e) {
    showStatus(e.message, "error");
  }
  await refresh();
}

// ---------- wiring ----------

function bindUi() {
  for (const b of document.querySelectorAll(".tabs button")) {
    b.addEventListener("click", () => {
      for (const o of document.querySelectorAll(".tabs button")) o.classList.toggle("active", o === b);
      $("tab-vars").hidden = b.dataset.tab !== "vars";
      $("tab-saves").hidden = b.dataset.tab !== "saves";
    });
  }
  $("refresh").addEventListener("click", () => discover());
  $("source").addEventListener("change", (e) => { state.source = e.target.value; refresh(); });
  $("frame").addEventListener("change", (e) => { state.frameId = Number(e.target.value); state.open.clear(); refresh(); });
  $("open-tab").addEventListener("click", async () => {
    await api.tabs.create({ url: api.runtime.getURL(`popup.html?tab=${state.tabId}`) });
    window.close();
  });
  $("filter").addEventListener("input", renderVars);
  $("rerender-now").addEventListener("click", async () => {
    try { await call("rerender"); showStatus(isHarlowe() ? "Reloading the game…" : "Passage re-rendered"); } catch (e) { showStatus(e.message, "error"); }
    if (isHarlowe()) { setTimeout(() => discover(), 1500); return; }
    await refresh();
  });
  $("add-var").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("add-name").value.trim().replace(/^[$_]/, "");
    if (!/^[A-Za-z_$][\w$]*$/.test(name)) { showStatus("Variable names use letters, digits and _ only", "error"); return; }
    if (isHarlowe()) {
      await setAt("vars", [{ k: name }], { t: "harlowe", v: $("add-value").value });
    } else {
      try { JSON.parse($("add-value").value); } catch (err) { showStatus("The value isn't valid JSON. Text needs \"quotes\".", "error"); return; }
      await setAt("vars", [{ k: name }], { t: "json", text: $("add-value").value });
    }
    $("add-name").value = ""; $("add-value").value = "";
  });
  $("export").addEventListener("click", () => doExport(false));
  $("export-copy").addEventListener("click", () => doExport(true));
  $("import").addEventListener("click", () => doImport($("import-text").value));
  $("import-file").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    await doImport(await f.text());
    e.target.value = "";
  });
}

init().catch((e) => showStatus(explainAccessError(e), "error", true));
