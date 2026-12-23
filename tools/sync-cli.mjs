// Read and write the app's sync data from a PC (replaces the template-data repo).
//
//   node tools/sync-cli.mjs pull  [--dir D]   download to D/templates.json (+ D/.base.json)
//   node tools/sync-cli.mjs push  [--dir D]   upload the edits made to D/templates.json
//   node tools/sync-cli.mjs seed  FILE        first upload only: store FILE as-is (server must be empty)
//
// Encrypted storage (docs/encrypted-storage.md):
//   key import FILE | key check      register this PC's 鍵 (FILE is removed afterwards)
//   status                           where the data lives, how many entries, which daily copies
//   migrate                          copy into encrypted storage, verify, switch
//   restore YYYY-MM-DD               bring back entries a daily copy has and we lost
//   rollback                         write everything back to the old place and switch back
//   finish --yes                     erase the old readable data for good
//
// Typical use: pull -> edit templates.json (by hand or with add-saved-inputs.mjs) -> push.
// push stamps the templates you changed (_mtime = now) and records deletions, the
// same way the app does, then merges with whatever the phone wrote meanwhile
// (per 一時保存, see ../sync-merge.js), so nothing has to be done by hand. Removing an
// entry from templates.json deletes it, unless someone wrote in it since the pull.
//
// D defaults to %USERPROFILE%\.template-sync\work. The 合言葉 is read from
// TEMPLATE_SYNC_SECRET or %USERPROFILE%\.template-sync\secret.txt; the server from
// TEMPLATE_SYNC_URL (default: production). Keep D out of any git repo: it holds
// the 一時保存, which contain people's names.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import SyncMerge from "../sync-merge.js";
import FrameVault from "../frame-vault.js";

const HOME_DIR = path.join(os.homedir(), ".template-sync");
const URL_ = process.env.TEMPLATE_SYNC_URL || "https://template-gallery-tan.vercel.app/api/sync";

const [cmd, ...args] = process.argv.slice(2);
const di = args.indexOf("--dir");
const DIR = di >= 0 ? path.resolve(args[di + 1]) : path.join(HOME_DIR, "work");
const FILE = path.join(DIR, "templates.json");
const BASE = path.join(DIR, ".base.json");

function secret() {
  if (process.env.TEMPLATE_SYNC_SECRET) return process.env.TEMPLATE_SYNC_SECRET.trim();
  const f = path.join(HOME_DIR, "secret.txt");
  if (fs.existsSync(f)) return fs.readFileSync(f, "utf8").trim();
  fail(`合言葉がありません: ${f} に書くか TEMPLATE_SYNC_SECRET を設定してください`);
}

function fail(msg) { console.error(msg); process.exit(1); }

async function api(method, body, headers) {
  const res = await fetch(URL_, {
    method,
    headers: { Authorization: `Bearer ${secret()}`, ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (res.status === 401) fail("合言葉が違います (401)");
  if (res.status === 503) fail("サーバー側の同期がまだ設定されていません (503)");
  if (!res.ok && res.status !== 409 && res.status !== 423) fail(`HTTP ${res.status} ${JSON.stringify(json)}`);
  return { status: res.status, ...json };
}

const empty = () => ({ schema: 1, templates: [], deleted: {} });
const strip = (t) => JSON.stringify(t, (k, v) => (k === "_mtime" ? undefined : v));
const write = (f, obj) => fs.writeFileSync(f, JSON.stringify(obj, null, 2) + "\n");
const normalize = (d) => ({ schema: 1, templates: d?.templates || [], deleted: d?.deleted || {} });

// ---- 保存場所 ----
// Before the switch the data is read from /api/sync; afterwards that answers 423 and it
// comes from the encrypted storage. Both look the same from here on.
const keyFile = () => process.env.TEMPLATE_DATA_KEY_FILE || path.join(HOME_DIR, "key.txt");
async function vault() {
  if (!fs.existsSync(keyFile())) fail(`鍵がありません。アプリの「PC用の鍵ファイル」で保存し、key import で取り込んでください（置き場所: ${keyFile()}）`);
  try {
    return await FrameVault.connect({ code: fs.readFileSync(keyFile(), "utf8"), url: URL_.replace(/\/sync$/, "/vault") });
  } catch { return fail("鍵ファイルの中身が正しくありません"); }
}
async function vaultCall(fn) {
  try { return await fn(); } catch (e) {
    if (e.status === 401) fail(e.code === "wrong_secret" ? "合言葉が違います" : "鍵が違うか、新しい鍵に変わっています");
    if (e.code === "not_active") return null;
    return fail({
      incomplete: "保存された内容の一部が欠けています。何も書き換えていません",
      cannot_decrypt: "保存された内容を開けませんでした。何も書き換えていません",
      changed: "途中でほかの端末が書き込みました。元のデータはそのままです。もう一度実行してください",
      verify_failed: "写した内容が一致しなかったので、切り替えませんでした。元のデータはそのままです",
    }[e.code] || `保存場所につながりません (${e.status || "通信"})`);
  }
}

async function readRemote() {
  const res = await api("GET");
  if (res.status !== 423) {
    const data = normalize(res.data || empty());
    return { version: res.version || 0, data, write: (next) => api("PUT", { baseVersion: res.version || 0, data: next, merge: 2 }) };
  }
  const client = await vault();
  const now = await vaultCall(() => client.read());
  if (!now) fail("保存場所の切り替え中です。もう一度実行してください");
  return {
    version: `${now.vid}:${now.rev}`, data: normalize(now.data), encrypted: true, today: now.today, client, now,
    write: async (next) => {
      const put = await vaultCall(() => client.write(now, next));
      return { status: put.status, version: `${now.vid}:${put.rev}` };
    },
  };
}

/** What templates.json shows: entries already transcribed to Comiru are left out. */
const view = (data) => ({ ...data, templates: data.templates.map((t) => ({ ...t, savedInputs: (t.savedInputs || []).filter((s) => !FrameVault.isDone(s)) })) });

/** Put back what view() left out, where it was. */
function unview(base, local) {
  for (const t of local.templates) {
    const all = base.templates.find((x) => x.id === t.id)?.savedInputs || [];
    if (!all.some(FrameVault.isDone)) continue;
    const mine = new Map((t.savedInputs || []).map((s) => [s.id, s]));
    const known = new Set(all.map((s) => s.id));
    t.savedInputs = [
      ...all.filter((s) => mine.has(s.id) || FrameVault.isDone(s)).map((s) => mine.get(s.id) || s),
      ...(t.savedInputs || []).filter((s) => !known.has(s.id)),
    ];
  }
}

/** 枠 added by hand since the pull get today's 授業日. Those that were there without one
 * keep it that way: which day they belong to is not known. */
function dateAdded(base, local) {
  const known = new Set(base.templates.flatMap((t) => (t.savedInputs || []).map((s) => s.id)));
  for (const t of local.templates) for (const s of t.savedInputs || []) if (!known.has(s.id) && !s.date) s.date = FrameVault.today();
}

/** Encrypted storage only: a written entry from an earlier day is removed from
 * templates.json once it is in Comiru, so it goes to 過去 as 転記済み, not away. */
function keepAsDone(base, local) {
  for (const t of local.templates) {
    const before = base.templates.find((x) => x.id === t.id)?.savedInputs || [];
    const known = new Set(before.map((s) => s.id));
    const mine = t.savedInputs || [];
    const byId = new Map(mine.map((s) => [s.id, s]));
    const done = (s) => !SyncMerge.isBlank(t, s) && (!FrameVault.dateOf(s) || FrameVault.isPast(s));
    t.savedInputs = [
      ...before.flatMap((s) => byId.get(s.id) || (done(s) ? FrameVault.markDone(s) : [])),
      ...mine.filter((s) => !known.has(s.id)),
    ];
  }
}

async function pull() {
  const remote = await readRemote();
  fs.mkdirSync(DIR, { recursive: true });
  write(FILE, view(remote.data));
  write(BASE, { version: remote.version, data: remote.data });
  console.log(`pulled version ${remote.version}: ${remote.data.templates.length} templates -> ${FILE}`);
}

/** Per-entry bookkeeping for the hand edits: ids, dates of rewritten text, deletions. */
function stampEntries(base, local, now) {
  const used = new Set();
  for (const t of local.templates) {
    const prev = new Map((base.templates.find((x) => x.id === t.id)?.savedInputs || []).map((s) => [s.id, s]));
    t.savedInputs = t.savedInputs || [];
    for (const s of t.savedInputs) {
      if (!s.id || used.has(s.id)) s.id = crypto.randomUUID();
      used.add(s.id);
      const old = prev.get(s.id);
      const rewritten = old && s.savedAt === old.savedAt && !SyncMerge.sameContent(t, old, s);
      if (rewritten || (!old && local.deleted[s.id])) s.savedAt = now;
    }
  }
  for (const t of base.templates) {
    if (!local.templates.some((x) => x.id === t.id)) continue;
    for (const s of t.savedInputs || []) if (!used.has(s.id)) local.deleted[s.id] = now;
  }
  for (const id of used) delete local.deleted[id];
}

async function push() {
  if (!fs.existsSync(FILE) || !fs.existsSync(BASE)) fail("先に pull してください");
  const base = JSON.parse(fs.readFileSync(BASE, "utf8"));
  const local = normalize(JSON.parse(fs.readFileSync(FILE, "utf8")));
  const had = new Set(base.data.templates.flatMap((t) => (t.savedInputs || []).map((s) => s.id)));
  const odd = local.templates.flatMap((t) => t.savedInputs || []).filter((s) => !had.has(s.id) && s.date !== undefined && !FrameVault.dateOf(s)).length;
  if (odd) fail(`足した枠のうち${odd}件の授業日 (date) が YYYY-MM-DD の形ではありません。何も書き込んでいません`);
  let remote = await readRemote();
  unview(base.data, local);
  dateAdded(base.data, local);
  if (remote.encrypted) keepAsDone(base.data, local);

  // Stamp what changed since the pull, and record what was removed.
  const now = Date.now();
  const old = new Map(base.data.templates.map((t) => [t.id, t]));
  const changed = [];
  for (const t of local.templates) {
    const prev = old.get(t.id);
    if (!prev || strip(prev) !== strip(t)) { t._mtime = now; changed.push(t.title); }
    delete local.deleted[t.id];
  }
  stampEntries(base.data, local, now);
  const ids = new Set(local.templates.map((t) => t.id));
  const removed = [];
  for (const t of base.data.templates) if (!ids.has(t.id)) { local.deleted[t.id] = now; removed.push(t.title); }
  if (!changed.length && !removed.length) { console.log("no changes"); return; }

  for (let attempt = 0; attempt < 5; attempt++) {
    // Someone wrote since the pull: merge with their copy.
    const data = remote.version === base.version ? local : { schema: 1, ...SyncMerge.merge(base.data, local, remote.data) };
    const put = await remote.write(data);
    if (put.status < 300) {
      write(FILE, view(data));
      write(BASE, { version: put.version, data });
      console.log(`pushed version ${put.version}\nchanged: ${changed.join(", ") || "-"}\nremoved: ${removed.join(", ") || "-"}`);
      return;
    }
    remote = await readRemote();
  }
  fail("書き込みが混み合っています。少し待ってからやり直してください");
}

// ---- 暗号化した保存場所の手入れ ----
// None of these print a name, any text or the key.
async function key() {
  const [sub, file] = args;
  if (sub === "import" && file && fs.existsSync(file)) {
    let code;
    try { ({ code } = await FrameVault.parseKey(fs.readFileSync(file, "utf8"))); } catch { fail("鍵ファイルの中身が正しくありません"); }
    fs.mkdirSync(path.dirname(keyFile()), { recursive: true });
    fs.writeFileSync(keyFile(), code + "\n", { mode: 0o600 });
    // Compared as the disk knows them: Windows takes KEY.TXT and key.txt for one file.
    const own = fs.realpathSync.native(file) === fs.realpathSync.native(keyFile());
    if (!own) fs.rmSync(file);
    console.log(own ? "この鍵はもう取り込んであります" : "鍵を取り込み、元のファイルを消しました");
  } else if (sub === "check") {
    await vault();
    console.log("このPCに正しい形の鍵があります");
  } else fail("usage: node tools/sync-cli.mjs key import FILE | key check");
}

async function status() {
  const r = await readRemote();
  console.log(`保存場所: ${r.encrypted ? "暗号化" : "これまでの場所"}\n枠: ${FrameVault.countFrames(FrameVault.withIds(r.data))}件${r.encrypted ? `\n控え: ${r.now.days.join(", ") || "まだありません"}` : ""}`);
}

const encrypted = async () => {
  const r = await readRemote();
  if (!r.encrypted) fail("まだ暗号化した保存場所に切り替わっていません");
  return r;
};

async function migrate() {
  const r = await readRemote();
  if (r.encrypted) fail("もう切り替わっています");
  const client = await vault();
  const done = await vaultCall(() => client.moveIn({ secret: secret(), source: r.data, from: { sync: r.version } }));
  console.log(`${done.frames}件を写し、読み戻して一致を確かめ、切り替えました。元のデータは残っています`);
}

async function restore() {
  const day = args[0];
  const r = await encrypted();
  if (!r.now.days.includes(day)) fail(`その日の控えはありません。ある日: ${r.now.days.join(", ") || "なし"}`);
  const copy = await vaultCall(() => r.client.read({ day }));
  const all = FrameVault.compare(r.data, copy.data);
  const picks = all.filter((x) => x.suggested);
  if (picks.length) {
    const put = await r.write(FrameVault.restore(r.data, picks, day));
    if (put.status >= 300) fail("途中でほかの端末が書き込みました。もう一度実行してください");
  }
  console.log(`${picks.length}件を戻しました。今と中身が違うだけの${all.filter((x) => x.kind === "differs").length}件はそのままです（アプリの「控えから戻す」で選べます）`);
}

/** Back to /api/sync, taking everything written since the switch along. */
async function rollback() {
  const r = await encrypted();
  const headers = { "X-Vault-Token": r.client.token };
  const old = await api("GET", undefined, headers);
  // Empty since the switch, unless an earlier rollback stopped half way (still marked as
  // ours: nothing new in it) or an older server was put back for a while. Apps and tools
  // drop the mark when they write, so without it there is something to take along.
  const theirs = old.data && !old.data.rollback;
  const data = { schema: 1, ...(theirs ? SyncMerge.merge(null, old.data, r.data) : r.data), rollback: true };
  const put = await api("PUT", { baseVersion: old.version || 0, data, merge: 2 }, headers);
  if (put.status !== 200) fail("書き戻せませんでした。保存場所は切り替わったままです。もう一度実行してください");
  const back = await api("GET", undefined, headers);
  if (SyncMerge.stable(back.data) !== SyncMerge.stable(data)) fail("書き戻した内容が一致しません。保存場所は切り替わったままです");
  const done = await vaultCall(() => r.client.close(r.now.vid, r.now.rev, back.version));
  if (!done || done.status !== 200) fail("途中でほかの端末が書き込みました。もう一度実行してください");
  console.log(`${FrameVault.countFrames(data)}件を書き戻し、これまでの保存場所に戻しました`);
}

async function finish() {
  const r = await encrypted();
  if (args[0] !== "--yes") fail("切り替え前の読めるデータと、その控え30件をサーバーから消します。元に戻せません。よければ finish --yes としてください");
  const done = await vaultCall(() => r.client.finish(r.now.vid));
  if (!done || done.status !== 200) fail("消せませんでした。もう一度実行してください");
  console.log("切り替え前のデータをサーバーから消しました");
}

async function seed() {
  const src = args[0];
  if (!src || !fs.existsSync(src)) fail("seed には元のファイルを指定してください");
  const data = normalize(JSON.parse(fs.readFileSync(src, "utf8")));
  const put = await api("PUT", { baseVersion: 0, data });
  if (put.status === 423) fail("もう暗号化した保存場所に切り替わっています");
  if (put.status === 409) fail(`サーバーにはもうデータがあります (version ${put.version})。seed は最初の1回だけです`);
  console.log(`seeded version ${put.version}: ${data.templates.length} templates`);
}

const commands = { pull, push, seed, key, status, migrate, restore, rollback, finish };
if (!commands[cmd]) fail("usage: node tools/sync-cli.mjs pull|push [--dir D] | seed FILE | key import FILE | status | migrate | restore DAY | rollback | finish --yes");
await commands[cmd]();
