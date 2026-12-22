// A fake Redis, the real /api/sync handler, real phone sync code and the real PC tools,
// all on 127.0.0.1. Names in the tests are fictional. Nothing here touches production.
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const run = promisify(execFile);
const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8").replace(/\r\n/g, "\n");
const SECRET = "test-only";

const FILES = {
  now: { api: "api/sync.js", sync: "sync.js", app: "app.js", cli: "tools/sync-cli.mjs" },
  old: {
    api: "test/legacy/api-sync-1.15.1.js", sync: "test/legacy/sync-1.15.1.js",
    app: "test/legacy/app-saved-inputs-1.15.1.js", cli: "test/legacy/sync-cli-1.15.1.mjs",
  },
};

export const TEMPLATE = "T";
export const entry = (id, name, group, text = "", savedAt = Date.now() - 7200e3) => ({
  id, name, group, values: { f1: text, f2: "" }, selections: { s1: "a" }, savedAt,
});
export const report = (savedInputs, _mtime = Date.now() - 3600e3) => ({
  id: TEMPLATE, title: "指導報告書", category: "", body: "〔内容〕【印象】〔課題〕",
  slots: [{ id: "s1", label: "印象", options: [{ id: "a", label: "", text: "良" }, { id: "b", label: "", text: "可" }] }],
  fields: [{ id: "f1", label: "内容", default: "" }, { id: "f2", label: "課題", default: "" }],
  savedInputs, createdAt: 1, updatedAt: 1, _mtime,
});
const clone = (x) => JSON.parse(JSON.stringify(x));

function listen(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer(handler);
    srv.listen(0, "127.0.0.1", () => resolve({ url: `http://127.0.0.1:${srv.address().port}`, close: () => { srv.closeAllConnections(); srv.close(); } }));
  });
}

export async function world(t, { server = "now", saved = [], deleted = {} } = {}) {
  const hash = {};
  const history = [];
  const redis = await listen(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    const [cmd, ...a] = JSON.parse(body);
    let result;
    if (cmd === "HMGET") result = a.slice(1).map((k) => hash[k] ?? null);
    else {
      const [base, data, , at, trash] = a.slice(4); // EVAL script 2 key history ...
      const cur = Number(hash.v) || 0;
      if (cur !== Number(base)) result = [0, cur];
      else {
        if (hash.d) history.unshift(hash.d);
        Object.assign(hash, { v: String(cur + 1), d: data, t: at }, trash === undefined ? {} : { x: trash });
        result = [1, cur + 1];
      }
    }
    res.end(JSON.stringify({ result }));
  });
  process.env.SYNC_SECRET = SECRET;
  process.env.KV_REST_API_URL = redis.url;
  process.env.KV_REST_API_TOKEN = "x";
  let handler = require(path.join(ROOT, FILES[server].api));
  const api = await listen((req, res) => handler(req, res));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sync-test-"));
  t.after(() => { api.close(); redis.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
  Object.assign(hash, { v: "1", d: JSON.stringify({ schema: 1, templates: [report(saved)], deleted }) });

  const data = () => JSON.parse(hash.d);
  const w = {
    data,
    version: () => Number(hash.v),
    redis: hash,
    useServer: (v) => { handler = require(path.join(ROOT, FILES[v].api)); },
    /** { name: text } of what the server holds. */
    frames: () => Object.fromEntries((data().templates[0]?.savedInputs || []).map((s) => [s.name, s.values.f1])),
    phone: (version, store) => phone(api.url, version, store),
    pc: (version) => pc(api.url, version, fs.mkdtempSync(path.join(tmp, "pc-"))),
  };
  return w;
}

/** The app without its screen: real sync.js plus the real saved-entry functions of app.js. */
function phone(url, version, store = {}) {
  let templatesOnLoad = JSON.parse(store["templateCopier.templates.v1"] || "[]");
  store["templateCopier.sync.v2"] ??= JSON.stringify({ secret: SECRET, version: null, deleted: {}, dirty: false });
  const flags = { focused: false, online: true };
  const c = vm.createContext({
    console, clearTimeout, navigator: { onLine: true }, crypto,
    setTimeout: (fn, ms) => setTimeout(fn, ms / 50),
    window: { addEventListener() {} },
    document: {
      querySelector: () => null, addEventListener() {}, visibilityState: "visible",
      get activeElement() { return flags.focused ? { matches: () => true, closest: () => null } : null; },
    },
    localStorage: {
      getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; },
    },
    fetch: (u, o) => (flags.online ? fetch(url + u, o) : Promise.reject(new Error("offline"))),
  });
  const app = read(FILES[version].app);
  const from = app.indexOf("function selectedOptionId");
  const to = app.indexOf("// ---- 一時保存の選択モード");
  if (version === "now") vm.runInContext(read("sync-merge.js"), c);
  vm.runInContext(`
    const STORAGE_KEY = "templateCopier.templates.v1";
    let templates = ${JSON.stringify(templatesOnLoad)};
    let autoSavePendingId = null;
    const selections = new Map(), fieldValues = new Map(), editingSavedInput = new Map();
    function render() {}
    function migrateTemplate(t) { return t; }
    function saveTemplates() {
      TemplateSync.stamp(); localStorage.setItem(STORAGE_KEY, JSON.stringify(templates)); TemplateSync.afterSave();
    }
    ${app.slice(from, to === -1 ? undefined : to)}
    ${read(FILES[version].sync).split("// ---- 同期ダイアログ ----")[0]}
    globalThis.api = {
      T: () => templates[0],
      sync: TemplateSync,
      find: (name) => templates[0].savedInputs.find((s) => s.name === name),
      open(name) { const t = templates[0]; persistActiveSavedInput(t); applySavedInput(t, this.find(name)); editingSavedInput.set(t.id, this.find(name).id); },
      leave() { persistActiveSavedInput(templates[0]); editingSavedInput.delete(templates[0].id); clearLiveInputs(templates[0]); },
      write(field, text) { fieldValues.set(templates[0].id + ":" + field, text); persistActiveSavedInput(templates[0]); },
      remove(name) { templates[0].savedInputs = templates[0].savedInputs.filter((s) => s.name !== name); saveTemplates(); },
      rename(name, to) { this.find(name).name = to; saveTemplates(); },
      add(e) { templates[0].savedInputs.push(e); saveTemplates(); },
    };`, c);
  const a = c.api;
  return {
    store, flags,
    open: (n) => a.open(n), leave: () => a.leave(),
    type: (n, text, field = "f1") => { a.open(n); a.write(field, text); },
    write: (text, field = "f1") => a.write(field, text),
    remove: (n) => a.remove(n), rename: (n, to) => a.rename(n, to), add: (e) => a.add(e),
    frames: () => Object.fromEntries((a.T()?.savedInputs || []).map((s) => [s.name, s.values.f1])),
    /** Sync until nothing is left to send. */
    async settle() {
      for (let i = 0; i < 200; i++) {
        if (!a.sync.syncing) {
          await a.sync.sync();
          if (!a.sync.syncing && !a.sync.state.dirty) { if (a.sync.state.lastError) throw new Error(a.sync.state.lastError); return; }
        }
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error("sync did not settle");
    },
    state: () => a.sync.state,
  };
}

function pc(url, version, dir) {
  const env = { ...process.env, TEMPLATE_SYNC_SECRET: SECRET, TEMPLATE_SYNC_URL: `${url}/api/sync` };
  const node = async (file, args) => (await run(process.execPath, [path.join(ROOT, file), ...args], { env, cwd: dir })).stdout;
  const file = path.join(dir, "templates.json");
  return {
    pull: () => node(FILES[version].cli, ["pull", "--dir", dir]),
    push: () => node(FILES[version].cli, ["push", "--dir", dir]),
    add: (...args) => node("tools/add-saved-inputs.mjs", ["指導報告書", ...args]),
    render: async () => JSON.parse(await node("tools/render-saved-inputs.mjs", ["指導報告書"])),
    edit(fn) { const d = JSON.parse(fs.readFileSync(file, "utf8")); fn(d.templates[0], d); fs.writeFileSync(file, JSON.stringify(d)); },
    remove(...names) { this.edit((t) => { t.savedInputs = t.savedInputs.filter((s) => !names.includes(s.name)); }); },
  };
}

/** A phone that last synced yesterday, before the PC deleted 昨日 and added today's names. */
export async function staleMorning(t, { server, phoneVersion, pcVersion, yesterday = "昨日の文" }) {
  const w = await world(t, { server, saved: [entry("y1", "昨日 太郎", "5", yesterday, Date.now() - 86400e3)] });
  const before = w.phone(phoneVersion);
  await before.settle();
  const p = w.pc(pcVersion);
  await p.pull();
  p.remove("昨日 太郎");
  await p.add("--group", "5", "架空 花子", "--group", "6", "架空 次郎");
  await p.push();
  // Reopened from what it had stored; nothing fetched yet.
  return { w, pc: p, phone: (online = false) => { const ph = w.phone(phoneVersion, clone(before.store)); ph.flags.online = online; return ph; } };
}

/** The phone writes between the PC's pull and push. */
export async function typeDuringPcJob(t, v) {
  const w = await world(t, { server: v.server, saved: [entry("h", "架空 花子", "5")] });
  const [ph, pc] = [w.phone(v.phoneVersion), w.pc(v.pcVersion)];
  await ph.settle();
  await pc.pull();
  ph.type("架空 花子", "スマホで入力した文");
  await ph.settle();
  await new Promise((r) => setTimeout(r, 20));
  await pc.add("--group", "6", "架空 次郎");
  await pc.push();
  await ph.settle();
  return { server: w.frames(), phone: ph.frames() };
}
