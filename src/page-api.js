// This function is injected into the game page (MAIN world) by the popup with
// chrome.scripting.executeScript({ func: twineManagerPageOp, args: [op, arg] }).
// It must be fully self-contained: no references to anything outside its body.
// Everything it returns has to survive JSON-style serialisation, so values are
// encoded into a small tagged tree (see encode below).
//
// SugarCube: variables are edited live through window.SugarCube.State.
// Harlowe: its engine is private, so we edit its save data instead (the
//   "Saved Session" in sessionStorage, which Harlowe resumes from on reload,
//   and the save slots in localStorage). Values there are Harlowe source code.
//
// eslint-disable-next-line no-unused-vars
async function twineManagerPageOp(op, arg) {
  const MAX_DEPTH = 12;
  const MAX_ITEMS = 2000;
  const SESSION_KEY = "Saved Session";

  // ---------- engine detection ----------
  function storyData() {
    const el = document.querySelector("tw-storydata");
    if (!el) return null;
    return {
      name: el.getAttribute("name") || document.title || "story",
      ifid: el.getAttribute("ifid") || "",
      format: el.getAttribute("format") || "",
      formatVersion: el.getAttribute("format-version") || "",
    };
  }

  function detect() {
    const sd = storyData();
    const SC = window.SugarCube;
    if (SC && SC.State && SC.State.variables) {
      let version = "";
      try {
        const v = SC.version;
        if (v && v.major != null) version = [v.major, v.minor, v.patch].join(".");
      } catch (e) { /* ignore */ }
      return {
        engine: "sugarcube",
        version,
        story: (SC.Story && (SC.Story.name || SC.Story.title)) || (sd && sd.name) || document.title,
        ifid: (SC.Story && SC.Story.ifId) || (sd && sd.ifid) || "",
        ready: true,
      };
    }
    if (sd && /^harlowe/i.test(sd.format)) {
      return { engine: "harlowe", version: sd.formatVersion, story: sd.name, ifid: sd.ifid, ready: true };
    }
    if (sd) {
      return { engine: "unsupported", version: sd.formatVersion, story: sd.name, ifid: sd.ifid, format: sd.format, ready: false,
        note: `This story uses ${sd.format || "an unknown format"}, which Twine Manager does not support yet.` };
    }
    if (window.SugarCube) {
      return { engine: "sugarcube", version: "", story: document.title, ifid: "", ready: false,
        note: "SugarCube is still starting up. Try Refresh in a moment." };
    }
    return null;
  }

  // ---------- value encoding (SugarCube) ----------
  function encode(v, depth, seen) {
    if (v === null) return { t: "null" };
    switch (typeof v) {
      case "undefined": return { t: "undefined" };
      case "boolean": return { t: "boolean", v };
      case "number": return Number.isFinite(v) ? { t: "number", v } : { t: "number", v: String(v) };
      case "string": return { t: "string", v };
      case "bigint": return { t: "other", desc: v.toString() + "n" };
      case "symbol": return { t: "other", desc: v.toString() };
      case "function": return { t: "function", desc: "function " + (v.name || "(anonymous)") };
    }
    if (seen.has(v)) return { t: "other", desc: "[circular reference]" };
    if (depth >= MAX_DEPTH) return { t: "other", desc: "[nested too deeply]" };
    if (v instanceof Date) return { t: "date", v: isNaN(v) ? "Invalid Date" : v.toISOString() };
    seen.add(v);
    try {
      if (Array.isArray(v)) {
        return { t: "array", items: v.slice(0, MAX_ITEMS).map((x) => encode(x, depth + 1, seen)), truncated: v.length > MAX_ITEMS };
      }
      if (v instanceof Map) {
        const entries = [];
        for (const [k, x] of v) {
          if (entries.length >= MAX_ITEMS) break;
          entries.push([encode(k, depth + 1, seen), encode(x, depth + 1, seen)]);
        }
        return { t: "map", entries, truncated: v.size > MAX_ITEMS };
      }
      if (v instanceof Set) {
        const items = [];
        for (const x of v) {
          if (items.length >= MAX_ITEMS) break;
          items.push(encode(x, depth + 1, seen));
        }
        return { t: "set", items, truncated: v.size > MAX_ITEMS };
      }
      const proto = Object.getPrototypeOf(v);
      let cls = "";
      if (proto && proto !== Object.prototype && proto.constructor && proto.constructor.name) cls = proto.constructor.name;
      const entries = [];
      for (const k of Object.keys(v)) {
        if (entries.length >= MAX_ITEMS) break;
        let x;
        try { x = v[k]; } catch (e) { x = undefined; }
        entries.push([k, encode(x, depth + 1, seen)]);
      }
      return { t: "object", cls, entries };
    } finally {
      seen.delete(v);
    }
  }

  // Turn an edit coming from the popup back into a JS value.
  // JSON text may use {"$map": [[k, v], ...]}, {"$set": [...]},
  // {"$date": "ISO string"} and {"$undefined": true}.
  function revive(x) {
    if (Array.isArray(x)) return x.map(revive);
    if (x && typeof x === "object") {
      const keys = Object.keys(x);
      if (keys.length === 1) {
        if (keys[0] === "$map" && Array.isArray(x.$map)) return new Map(x.$map.map(([k, v]) => [revive(k), revive(v)]));
        if (keys[0] === "$set" && Array.isArray(x.$set)) return new Set(x.$set.map(revive));
        if (keys[0] === "$date") return new Date(x.$date);
        if (keys[0] === "$undefined") return undefined;
      }
      const out = {};
      for (const k of keys) out[k] = revive(x[k]);
      return out;
    }
    return x;
  }

  function decodeEdit(node) {
    switch (node.t) {
      case "string": return String(node.v);
      case "number": {
        const n = Number(node.v);
        if (String(node.v).trim() === "" || (Number.isNaN(n) && String(node.v).trim() !== "NaN")) throw new Error(`"${node.v}" is not a number`);
        return n;
      }
      case "boolean": return !!node.v;
      case "null": return null;
      case "undefined": return undefined;
      case "date": return new Date(node.v);
      case "json": return revive(JSON.parse(node.text));
      default: throw new Error("Cannot create a value of type " + node.t);
    }
  }

  // ---------- path navigation (SugarCube) ----------
  function mapKey(map, keyNode) {
    for (const k of map.keys()) {
      if (k === null ? keyNode.t === "null" : (typeof k === keyNode.t && (k === keyNode.v || (keyNode.t === "number" && String(k) === String(keyNode.v))))) return k;
    }
    throw new Error("Map key not found");
  }
  function step(c, s) {
    if (c == null) throw new Error("Path not found");
    if ("k" in s) return c[s.k];
    if ("i" in s) return c[s.i];
    if ("m" in s) return c.get(mapKey(c, s.m));
    if ("s" in s) return [...c][s.s];
    throw new Error("Bad path");
  }
  function assignAt(c, s, value) {
    if ("k" in s) c[s.k] = value;
    else if ("i" in s) c[s.i] = value;
    else if ("m" in s) c.set(mapKey(c, s.m), value);
    else if ("s" in s) {
      const items = [...c];
      c.clear();
      items[s.s] = value;
      for (const x of items) c.add(x);
    } else throw new Error("Bad path");
  }
  function removeAt(c, s) {
    if ("k" in s) delete c[s.k];
    else if ("i" in s) c.splice(s.i, 1);
    else if ("m" in s) c.delete(mapKey(c, s.m));
    else if ("s" in s) c.delete([...c][s.s]);
    else throw new Error("Bad path");
  }
  function walk(root, path) {
    let c = root;
    for (let i = 0; i < path.length - 1; i++) c = step(c, path[i]);
    if (c == null || typeof c !== "object") throw new Error("Path not found");
    return c;
  }

  const info = detect();

  // ---------- SugarCube ----------
  function sugarcube() {
    const { State, Save, Engine } = window.SugarCube;
    const is237 = !!(Save && Save.base64);
    function root(scope) {
      const r = scope === "temp" ? State.temporary : State.variables;
      if (!r) throw new Error("Variables are not available yet");
      return r;
    }
    // State.variables belongs to a working copy of the current moment. Saves
    // are made from State.history, so an edit must also go into the history
    // moment, or a save made before the next passage would lose it.
    function historyVars() {
      try {
        const m = State.history && State.history[State.activeIndex];
        if (m && m.variables && m.variables !== State.variables) return m.variables;
      } catch (e) { /* ignore */ }
      return null;
    }
    function apply(scope, path, fn) {
      fn(walk(root(scope), path), path[path.length - 1], true);
      if (scope !== "temp") {
        const hv = historyVars();
        if (hv) {
          try { fn(walk(hv, path), path[path.length - 1], false); } catch (e) { /* path missing in history: live copy only */ }
        }
      }
    }
    return {
      read() {
        const seen = new Set();
        const enc = (o) => Object.entries(o).map(([k, v]) => [k, encode(v, 0, seen)]).sort((a, b) => a[0].localeCompare(b[0]));
        return { vars: enc(root("vars")), temp: enc(root("temp")) };
      },
      set(a) {
        apply(a.scope, a.path, (c, s) => assignAt(c, s, decodeEdit(a.value)));
        if (a.rerender) Engine.show();
      },
      remove(a) {
        apply(a.scope, a.path, (c, s) => removeAt(c, s));
        if (a.rerender) Engine.show();
      },
      rerender() { Engine.show(); },
      exportSave() {
        const text = is237 ? Save.base64.save() : Save.serialize();
        if (!text) throw new Error("SugarCube refused to create a save (saves may be disabled by this game)");
        return text;
      },
      async importSave(text) {
        text = String(text).trim();
        if (is237) {
          await Save.base64.load(text);
        } else {
          // Before 2.37, deserialize() returns the save's metadata, which is
          // usually null even on success, so check the data ourselves first.
          const LZ = window.LZString;
          if (LZ) {
            let parsed = null;
            try { parsed = JSON.parse(LZ.decompressFromBase64(text)); } catch (e) { /* invalid */ }
            if (!parsed || !parsed.state) throw new Error("That isn't a SugarCube save");
            const cfg = window.SugarCube.Config;
            if (cfg && cfg.saves && cfg.saves.id && parsed.id !== cfg.saves.id) throw new Error("That save is from a different game");
          }
          Save.deserialize(text);
        }
        Engine.show();
      },
      slots() {
        const out = [];
        const push = (id, label, s) => out.push({ id, label, title: s && (s.desc || s.title), date: s && s.date });
        if (is237) {
          try { for (const e of Save.browser.auto.entries()) push("auto:" + e.index, "Autosave " + (e.index + 1), e.info); } catch (e) { /* ignore */ }
          try { for (const e of Save.browser.slot.entries()) push("slot:" + e.index, "Slot " + (e.index + 1), e.info); } catch (e) { /* ignore */ }
        } else {
          try { const s = Save.autosave.get(); if (s) push("auto:0", "Autosave", s); } catch (e) { /* ignore */ }
          try {
            for (let i = 0; i < Save.slots.length; i++) { const s = Save.slots.get(i); if (s) push("slot:" + i, "Slot " + (i + 1), s); }
          } catch (e) { /* ignore */ }
        }
        return out;
      },
      async loadSlot(id) {
        const [kind, idx] = id.split(":");
        const i = Number(idx);
        if (is237) {
          await (kind === "auto" ? Save.browser.auto.load(i) : Save.browser.slot.load(i));
          Engine.show();
        } else if (kind === "auto") Save.autosave.load(); else Save.slots.load(i);
      },
      deleteSlot(id) {
        const [kind, idx] = id.split(":");
        const i = Number(idx);
        if (is237) { if (kind === "auto") Save.browser.auto.delete(i); else Save.browser.slot.delete(i); }
        else if (kind === "auto") Save.autosave.delete(); else Save.slots.delete(i);
      },
    };
  }

  // ---------- Harlowe ----------
  // Save data is a JSON array of turns, oldest first. A turn is a bare passage
  // name or {passage, variables, ...}. Each variable value is Harlowe source
  // code ("5", "\"sword\"", "(a:1,2)") or a reference object ({at, from, to,
  // hash} into passage text, or {via}). The newest turn that sets a variable
  // wins, so edits are written onto the newest turn.
  function harlowe() {
    const prefix = "(Saved Game " + info.ifid + ") ";
    const fnPrefix = "(Saved Game Filename " + info.ifid + ") ";

    function storageFor(source) {
      if (source === "session") return { get: () => sessionStorage.getItem(SESSION_KEY), put: (t) => sessionStorage.setItem(SESSION_KEY, t) };
      const name = source.replace(/^slot:/, "");
      return { get: () => localStorage.getItem(prefix + name), put: (t) => localStorage.setItem(prefix + name, t) };
    }
    function load(source) {
      const raw = storageFor(source).get();
      if (raw == null) throw new Error("That save no longer exists");
      let turns;
      try { turns = JSON.parse(raw); } catch (e) { throw new Error("This save data can't be read"); }
      if (!Array.isArray(turns) || !turns.length) throw new Error("This save data has no turns");
      return turns;
    }
    function unescapeQuoted(src) {
      const q = src[0];
      if ((q !== '"' && q !== "'") || src[src.length - 1] !== q || src.length < 2) return null;
      const body = src.slice(1, -1);
      let out = "";
      for (let i = 0; i < body.length; i++) {
        const ch = body[i];
        if (ch === "\\") { i++; if (i >= body.length) return null; out += body[i]; continue; }
        if (ch === q) return null; // not a single literal
        out += ch;
      }
      return out;
    }
    function toNode(src) {
      if (src === null) return { t: "harlowe-deleted" };
      if (typeof src === "object") return { t: "harlowe-ref", desc: "via" in src ? "changed relative to an earlier value" : "taken from passage text" };
      if (typeof src !== "string") return { t: "harlowe", v: String(src) };
      const s = src.trim();
      if (/^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s)) return { t: "number", v: Number(s), src };
      if (s === "true" || s === "false") return { t: "boolean", v: s === "true", src };
      const str = unescapeQuoted(s);
      if (str !== null) return { t: "string", v: str, src };
      return { t: "harlowe", v: src };
    }
    function toSource(node) {
      switch (node.t) {
        case "number": {
          const n = Number(node.v);
          if (!Number.isFinite(n) || String(node.v).trim() === "") throw new Error(`"${node.v}" is not a number`);
          return String(n);
        }
        case "boolean": return node.v ? "true" : "false";
        case "string": return '"' + String(node.v).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
        case "harlowe": {
          const s = String(node.v).trim();
          if (!s) throw new Error("Harlowe code can't be empty");
          return s;
        }
        default: throw new Error("Cannot write a value of type " + node.t);
      }
    }
    function sources() {
      const out = [];
      if (sessionStorage.getItem(SESSION_KEY) != null) out.push({ id: "session", label: "Current game (reload to apply)" });
      for (const s of slots()) out.push({ id: "slot:" + s.id, label: "Save slot: " + (s.title || s.label) });
      return out;
    }
    function slots() {
      const out = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(prefix)) {
          const name = k.slice(prefix.length);
          out.push({ id: name, label: name === "" ? "(unnamed slot)" : name, title: localStorage.getItem(fnPrefix + name) || "", date: null });
        }
      }
      return out.sort((a, b) => a.label.localeCompare(b.label));
    }
    return {
      read(a) {
        const srcs = sources();
        const source = a && srcs.some((s) => s.id === a.source) ? a.source : (srcs[0] && srcs[0].id);
        if (!source) return { vars: null, sources: srcs, source: null };
        const turns = load(source);
        const vars = new Map();
        for (let i = turns.length - 1; i >= 0; i--) {
          const t = turns[i];
          if (!t || typeof t !== "object" || !t.variables) continue;
          for (const [k, v] of Object.entries(t.variables)) {
            if (k.startsWith("TwineScript_") || vars.has(k)) continue;
            vars.set(k, toNode(v));
          }
        }
        const list = [...vars].filter(([, n]) => n.t !== "harlowe-deleted").sort((x, y) => x[0].localeCompare(y[0]));
        const last = turns[turns.length - 1];
        return { vars: list, sources: srcs, source, passage: typeof last === "string" ? last : last && last.passage, turns: turns.length };
      },
      set(a) {
        const turns = load(a.source);
        const i = turns.length - 1;
        if (typeof turns[i] === "string") turns[i] = { passage: turns[i], variables: {} };
        if (!turns[i].variables) turns[i].variables = {};
        turns[i].variables[a.path[0].k] = toSource(a.value);
        storageFor(a.source).put(JSON.stringify(turns));
      },
      remove() { throw new Error("Harlowe saves can't delete variables. Set it to 0 or \"\" instead."); },
      rerender() { location.reload(); },
      exportSave() {
        const out = {};
        for (const s of slots()) out[s.id] = { data: localStorage.getItem(prefix + s.id), filename: localStorage.getItem(fnPrefix + s.id) };
        return JSON.stringify({ format: "twine-manager/harlowe-saves", version: 1, story: info.story, ifid: info.ifid, session: sessionStorage.getItem(SESSION_KEY), slots: out }, null, 2);
      },
      importSave(text) {
        let parsed;
        try { parsed = JSON.parse(text); } catch (e) { throw new Error("That is not a Twine Manager Harlowe save file"); }
        if (!parsed || parsed.format !== "twine-manager/harlowe-saves" || !parsed.slots) throw new Error("That is not a Twine Manager Harlowe save file");
        if (parsed.ifid && info.ifid && parsed.ifid !== info.ifid) throw new Error(`Those saves are for a different story ("${parsed.story}")`);
        let n = 0;
        for (const [name, s] of Object.entries(parsed.slots)) {
          localStorage.setItem(prefix + name, s.data);
          if (s.filename != null) localStorage.setItem(fnPrefix + name, s.filename);
          n++;
        }
        return n;
      },
      slots,
      loadSlot() { throw new Error("Load Harlowe saves from inside the game."); },
      deleteSlot(id) {
        localStorage.removeItem(prefix + id);
        localStorage.removeItem(fnPrefix + id);
      },
    };
  }

  function safe(fn, fallback) {
    try { return fn(); } catch (e) { return fallback; }
  }

  try {
    if (op === "probe") return { ok: true, info };
    if (!info || !info.ready || (info.engine !== "sugarcube" && info.engine !== "harlowe")) {
      return { ok: false, error: (info && info.note) || "No supported Twine game found in this frame", info };
    }
    const A = info.engine === "sugarcube" ? sugarcube() : harlowe();
    switch (op) {
      case "read":
        return { ok: true, info, ...A.read(arg), slots: safe(() => A.slots(), []) };
      case "set": A.set(arg); return { ok: true };
      case "remove": A.remove(arg); return { ok: true };
      case "rerender":
        // Harlowe reloads the page, so answer first.
        if (info.engine === "harlowe") { setTimeout(() => A.rerender(), 50); return { ok: true }; }
        A.rerender();
        return { ok: true };
      case "exportSave": return { ok: true, text: A.exportSave(), info };
      case "importSave": return { ok: true, count: await A.importSave(arg.text) };
      case "loadSlot": await A.loadSlot(arg.id); return { ok: true };
      case "deleteSlot": A.deleteSlot(arg.id); return { ok: true };
      default: return { ok: false, error: "Unknown operation " + op };
    }
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e), info };
  }
}
