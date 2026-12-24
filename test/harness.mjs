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
import FrameVault from "../frame-vault.js";
import { fakeRedis } from "./fake-redis.mjs";

const run = promisify(execFile);
const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8").replace(/\r\n/g, "\n");
export const SECRET = "test-only";

// Tests move the clock forward for the server, the phones and the PC tools alike.
let shift = 0;
const realNow = Date.now;
Date.now = () => realNow() + shift;
const SHIFT_CLOCK = "data:text/javascript,const n=Date.now,s=Number(process.env.TEST_SHIFT);Date.now=()=>n()+s";

const FILES = {
  now: { api: "api/sync.js", sync: "sync.js", app: "app.js", cli: "tools/sync-cli.mjs" },
  old: {
    api: "test/legacy/api-sync-1.15.1.js", sync: "test/legacy/sync-1.15.1.js",
    app: "test/legacy/app-saved-inputs-1.15.1.js", cli: "test/legacy/sync-cli-1.15.1.mjs",
  },
};

const V116 = "test/legacy/1.16.0";
FILES["1.16"] = { api: `${V116}/api/sync.js`, sync: `${V116}/sync.js`, app: `${V116}/app-saved-inputs.js`, cli: `${V116}/tools/sync-cli.mjs`, libs: [`${V116}/sync-merge.js`] };
FILES.now.libs = ["sync-merge.js", "frame-vault.js", "roster.js", "report.js"];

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
  const store = fakeRedis();
  store.call("HSET", "template:sync", "v", "1", "d", JSON.stringify({ schema: 1, templates: [report(saved)], deleted }));
  const hash = () => store.db.get("template:sync") || {};
  const redis = await listen(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    try { res.end(JSON.stringify({ result: store.call(...JSON.parse(body)) })); } catch (e) { res.end(JSON.stringify({ error: String(e) })); }
  });
  process.env.SYNC_SECRET = SECRET;
  process.env.KV_REST_API_URL = redis.url;
  process.env.KV_REST_API_TOKEN = "x";
  let handler = require(path.join(ROOT, FILES[server].api));
  const vaultHandler = require(path.join(ROOT, "api/vault.js"));
  const w = { fault: null, seen: [], serverVersion: "now" };
  const api = await listen(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    req.body = body || undefined;
    const isVault = req.url.startsWith("/api/vault");
    if (isVault && w.serverVersion !== "now") { res.statusCode = 404; return res.end("The page could not be found"); }
    const op = `${isVault ? "vault" : "sync"}:${isVault && body ? JSON.parse(body).op : req.method}`;
    if (isVault) w.seen.push(req.url + JSON.stringify(req.headers) + body);
    const cut = w.fault && await w.fault(op); // may also just take its time
    if (cut === "before") return req.socket.destroy();
    if (cut === "after") { res.end = () => { req.socket.destroy(); }; }
    return (isVault ? vaultHandler : handler)(req, res);
  });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sync-test-"));
  t.after(() => { shift = 0; api.close(); redis.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

  const data = () => JSON.parse(hash().d);
  return Object.assign(w, {
    data,
    store,
    vaultUrl: `${api.url}/api/vault`,
    laterDays(n) { shift += n * 86400e3; },
    version: () => Number(hash().v),
    get redis() { return hash(); },
    useServer: (v) => { w.serverVersion = v; handler = require(path.join(ROOT, FILES[v].api)); },
    /** { name: text } of what the server holds. */
    frames: () => Object.fromEntries((data().templates[0]?.savedInputs || []).map((s) => [s.name, s.values.f1])),
    phone: (version, store) => phone(api.url, version, store),
    pc: (version) => pc(api.url, version, fs.mkdtempSync(path.join(tmp, "pc-"))),
  });
}

/** The app without its screen: real sync.js plus the real saved-entry functions of app.js. */
function phone(url, version, store = {}) {
  let templatesOnLoad = JSON.parse(store["templateCopier.templates.v1"] || "[]");
  store["templateCopier.sync.v2"] ??= JSON.stringify({ secret: SECRET, version: null, deleted: {}, dirty: false });
  const flags = { focused: false, online: true, retries: false, hidden: false };
  const heard = {}; // what the page listens for, so a test can close or hide the app
  const listen = (type, fn) => { (heard[type] ||= []).push(fn); };
  const c = vm.createContext({
    console, TextEncoder, TextDecoder, URLSearchParams, btoa, atob, now: () => Date.now(), clearTimeout, navigator: { onLine: true }, crypto,
    // The wait after a failed sync (30s) stays as it is unless a test asks for it, so that it
    // neither gets in the way nor keeps the tests from ending.
    setTimeout: (fn, ms) => (ms < 30e3 || flags.retries ? setTimeout(fn, ms / 50) : setTimeout(fn, ms).unref()),
    window: { addEventListener: listen },
    document: {
      querySelector: () => null, addEventListener: listen, get visibilityState() { return flags.hidden ? "hidden" : "visible"; },
      get activeElement() { return flags.focused ? { matches: () => true, closest: () => null } : null; },
    },
    localStorage: {
      getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; },
    },
    fetch: (u, o) => (flags.online ? fetch(url + u, o) : Promise.reject(new Error("offline"))),
  });
  const app = read(FILES[version].app);
  const from = app.indexOf("function selectedOptionId");
  const to = app.indexOf("// ---- 画面 ----");
  vm.runInContext("Date.now = now;", c);
  for (const f of FILES[version].libs || []) vm.runInContext(read(f), c);
  vm.runInContext(`
    const STORAGE_KEY = "templateCopier.templates.v1";
    let templates = ${JSON.stringify(templatesOnLoad)};
    let autoSavePendingId = null;
    const selections = new Map(), fieldValues = new Map(), editingSavedInput = new Map();
    let drawn = 0;
    function render() { drawn++; if (typeof unseen !== "undefined") unseen.clear(); }
    function migrateTemplate(t) { return t; }
    function saveTemplates() {
      TemplateSync.stamp(); localStorage.setItem(STORAGE_KEY, JSON.stringify(templates)); TemplateSync.afterSave();
    }
    ${app.slice(from, to === -1 ? undefined : to)}
    ${read(FILES[version].sync).split(/\/\/ ---- (?:同期ダイアログ|設定の画面) ----/)[0]}
    globalThis.api = {
      T: () => templates[0],
      drawn: () => drawn,
      sync: TemplateSync,
      rules: typeof Report === "undefined" ? {} : Report.RULES,
      find: (name) => templates[0].savedInputs.find((s) => s.name === name),
      open(name) { const t = templates[0]; persistActiveSavedInput(t); applySavedInput(t, this.find(name)); editingSavedInput.set(t.id, this.find(name).id); },
      leave() { persistActiveSavedInput(templates[0]); editingSavedInput.delete(templates[0].id); clearLiveInputs(templates[0]); },
      write(field, text) { fieldValues.set(templates[0].id + ":" + field, text); persistActiveSavedInput(templates[0]); },
      live: (field) => fieldValues.get(templates[0].id + ":" + field),
      remove(name) { templates[0].savedInputs = templates[0].savedInputs.filter((s) => s.name !== name); saveTemplates(); },
      rename(name, to) { this.find(name).name = to; saveTemplates(); },
      choose(slot, option) { const t = templates[0]; selections.set(t.id + ":" + slot, option); persistActiveSavedInput(t, t.slots.find((s) => s.id === slot)); },
      add(e) { templates[0].savedInputs.push(e); saveTemplates(); },
    };`, c);
  const a = c.api;
  return {
    store, flags, sync: a.sync, rules: a.rules,
    open: (n) => a.open(n), leave: () => a.leave(),
    type: (n, text, field = "f1") => { a.open(n); a.write(field, text); },
    write: (text, field = "f1") => a.write(field, text),
    /** What the 枠 on screen would show if drawn now. */
    live: (field = "f1") => a.live(field),
    /** Put in the background, or brought back. */
    hide(hidden = true) { flags.hidden = hidden; for (const fn of heard.visibilitychange || []) fn(); },
    drawn: () => a.drawn(),
    choose: (slot, option) => a.choose(slot, option), find: (n) => a.find(n),
    remove: (n) => a.remove(n), rename: (n, to) => a.rename(n, to), add: (e) => a.add(e),
    frames: () => Object.fromEntries((a.T()?.savedInputs || []).map((s) => [s.name, s.values.f1])),
    /** Sync until nothing is left to send. */
    async settle() {
      for (let i = 0; i < 200; i++) {
        if (!a.sync.syncing) {
          await a.sync.sync();
          if (!a.sync.syncing && a.sync.state.lastError) throw new Error(a.sync.state.lastError);
          if (!a.sync.syncing && !a.sync.state.dirty) return;
        }
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error("sync did not settle");
    },
    state: () => a.sync.state,
  };
}

function pc(url, version, dir) {
  const keyFile = path.join(dir, "key.txt");
  const env = { ...process.env, TEMPLATE_SYNC_SECRET: SECRET, TEMPLATE_SYNC_URL: `${url}/api/sync`, TEMPLATE_DATA_KEY_FILE: keyFile };
  const node = async (file, args) => (await run(process.execPath, ["--import", SHIFT_CLOCK, path.join(ROOT, file), ...args], { env: { ...env, TEST_SHIFT: String(shift) }, cwd: dir })).stdout;
  const file = path.join(dir, "templates.json");
  return {
    dir, keyFile,
    setKey: (code) => fs.writeFileSync(keyFile, code),
    cli: (...args) => node(FILES[version].cli, args),
    view: () => JSON.parse(fs.readFileSync(file, "utf8")),
    pull: () => node(FILES[version].cli, ["pull", "--dir", dir]),
    push: () => node(FILES[version].cli, ["push", "--dir", dir]),
    add: (...args) => node("tools/add-saved-inputs.mjs", ["指導報告書", ...args]),
    render: async (...args) => JSON.parse(await node("tools/render-saved-inputs.mjs", ["指導報告書", ...args])),
    /** What render says besides its output. */
    notice: async (...args) => (await run(process.execPath, ["--import", SHIFT_CLOCK, path.join(ROOT, "tools/render-saved-inputs.mjs"), "指導報告書", ...args], { env: { ...env, TEST_SHIFT: String(shift) }, cwd: dir })).stderr,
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

// ---- 暗号化した保存場所 ----
export const NAMES = ["架空 花子", "架空 次郎", "架空 三郎"];
export const frames = () => [entry("a", NAMES[0], "5", "一次関数の文章題"), entry("b", NAMES[1], "6"), entry("c", NAMES[2], "7", "英作文\n「引用」と改行")];
export const day = (n = 0) => FrameVault.addDays(FrameVault.today(), n);

/** A world already switched over: one phone and one PC, both holding the 鍵. */
export async function switched(t, saved = frames()) {
  const w = await world(t, { saved });
  const code = await FrameVault.newKey();
  const ph = w.phone("now");
  await ph.settle();
  await ph.sync.setKey(code);
  await ph.sync.encrypt();
  const pc = w.pc("now");
  pc.setKey(code);
  const client = await FrameVault.connect({ code, url: w.vaultUrl });
  const held = async () => (await client.read()).data.templates[0].savedInputs;
  const texts = async () => Object.fromEntries((await held()).map((s) => [s.name, s.values.f1]));
  const other = async (k = code) => { const p = w.phone("now"); await p.sync.setKey(k); await p.settle(); return p; };
  return { w, code, ph, pc, client, held, texts, other };
}
export const TEXTS = { [NAMES[0]]: "一次関数の文章題", [NAMES[1]]: "", [NAMES[2]]: "英作文\n「引用」と改行" };
