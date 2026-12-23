// ---- 同期 ----
// localStorage stays the working copy (the app keeps working offline); the app's
// own /api/sync (Vercel + Redis) holds a shared copy so the same data can be read
// and edited from other devices and from the PC tools. Access needs the 合言葉
// (SYNC_SECRET). Merging is per 一時保存 against the copy both sides last agreed on
// (see sync-merge.js); deletions are remembered as tombstones so they do not come back.
//
// Once switched over, the shared copy is the encrypted one in /api/vault instead: this
// device holds the 鍵 (see frame-vault.js) and the server cannot read what it stores.
// /api/sync answering 423 is how a device learns of the switch.
//
// Loaded after sync-merge.js, frame-vault.js and app.js, so it shares that script's globals (templates,
// render, STORAGE_KEY, autoSavePendingId, showToast, migrateTemplate, activeSavedInput,
// applySavedInput).

const SYNC_KEY = "templateCopier.sync.v2";
const SYNC_BASE_KEY = "templateCopier.sync.base.v1"; // what this device and the server last agreed on
const SYNC_OLD_KEY = "templateCopier.sync.v1"; // GitHub sync (until ver1.13)
const SYNC_URL = "/api/sync";
const VAULT_URL = "/api/vault";
const VAULT_KEY_KEY = "templateCopier.vault.key.v1";
const RETRY_MS = 30e3; // after a failed sync

const TemplateSync = (() => {
  /** `mode` is where the shared copy lives: "sync" (/api/sync) or "vault" (encrypted).
   * @type {{secret:string,mode:string,version:number|string|null,deleted:Object<string,number>,dirty:boolean,lastSyncedAt:number|null,lastError:string|null,stuck:boolean,lost?:boolean}} */
  let state = loadState();
  /** id -> JSON of the template as last written, to spot which ones changed. */
  let snapshot = new Map();
  /** template id -> ids of its 一時保存 as last written, to spot which ones were deleted. */
  let entryIds = new Map();
  /** `line` says which run of data it belongs to (see api/vault.js), `at` the version of
   * the readable storage it came from, if it did, `sent` the digest of a write whose reply
   * has not arrived.
   * @type {{templates:Object[],deleted:Object<string,number>,line?:string,at?:number,sent?:string}|null} */
  let base = null;
  let syncing = false;
  let again = false;
  let saveSeq = 0;
  let pushTimer = null;
  let retryTimer = null;
  let failTimer = null;
  /** Newer data arrived while a field had the focus, and the screen has yet to show it. */
  let undrawn = false;
  const listeners = new Set();

  function loadState() {
    const base = { secret: "", mode: "sync", version: null, deleted: {}, dirty: false, lastSyncedAt: null, lastError: null, stuck: false };
    try {
      const saved = localStorage.getItem(SYNC_KEY);
      if (saved) return { ...base, ...JSON.parse(saved) };
      // Coming from the GitHub sync: keep its deletion records, drop the token.
      const old = JSON.parse(localStorage.getItem(SYNC_OLD_KEY) || "{}");
      return { ...base, deleted: old.deleted || {}, dirty: !!old.token || !!old.dirty };
    } catch {
      return base;
    }
  }

  function saveState() {
    localStorage.setItem(SYNC_KEY, JSON.stringify(state));
    localStorage.removeItem(SYNC_OLD_KEY);
    listeners.forEach((fn) => fn());
  }

  function contentKey(t) {
    return JSON.stringify(t, (k, v) => (k === "_mtime" ? undefined : v));
  }

  function takeSnapshot() {
    snapshot = new Map(templates.map((t) => [t.id, contentKey(t)]));
    entryIds = new Map(templates.map((t) => [t.id, t.savedInputs.map((s) => s.id)]));
  }

  function loadBase() {
    try {
      const saved = JSON.parse(localStorage.getItem(SYNC_BASE_KEY) || "null");
      if (saved && Array.isArray(saved.templates)) {
        // ver1.16 kept the version only in the state, which forgets it at the switch.
        if (!saved.line && saved.at === undefined) setBase(saved, undefined, state.version);
        return base || saved;
      }
    } catch { /* unreadable: carry on without one */ }
    // First run after updating: with nothing unsent, what is here is what was synced.
    if (state.version !== null && !state.dirty) setBase({ templates, deleted: state.deleted }, undefined, state.version);
    return base;
  }

  function copy(data) {
    return JSON.parse(JSON.stringify({ templates: data.templates, deleted: data.deleted }));
  }

  function setBase(data, line, at) {
    base = data && { ...copy(data), line, ...(typeof at === "number" ? { at } : {}) };
    if (base) localStorage.setItem(SYNC_BASE_KEY, JSON.stringify(base));
    else localStorage.removeItem(SYNC_BASE_KEY);
  }

  async function digest(data) {
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(SyncMerge.stable(copy(data))));
    return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  /** Called from saveTemplates() before it writes: stamp what changed, remember what went. */
  function stamp() {
    const now = Date.now();
    const seen = new Set();
    for (const t of templates) {
      seen.add(t.id);
      const key = contentKey(t);
      if (snapshot.get(t.id) !== key || typeof t._mtime !== "number") t._mtime = now;
      snapshot.set(t.id, key);
      const ids = t.savedInputs.map((s) => s.id);
      for (const id of entryIds.get(t.id) || []) if (!ids.includes(id)) state.deleted[id] = now;
      entryIds.set(t.id, ids);
    }
    for (const id of [...snapshot.keys()]) {
      if (!seen.has(id)) {
        state.deleted[id] = now;
        snapshot.delete(id);
        entryIds.delete(id);
      }
    }
  }

  /** Called from saveTemplates() after it writes. */
  function afterSave() {
    saveSeq++;
    state.dirty = true;
    saveState();
    if (!state.secret) return;
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = setTimeout(() => { pushTimer = null; sync(); }, 1500);
  }

  /** The app is being closed or put in the background. */
  let leaving = false;
  const away = () => leaving || document.visibilityState === "hidden";

  // Replacing `templates` under an open dialog, a pending auto-save or a focused
  // input would throw away what is being typed, so wait for a quiet moment.
  const busy = () => unsettled() || typing();
  function unsettled() {
    return !!document.querySelector("dialog[open]") || (typeof autoSavePendingId !== "undefined" && !!autoSavePendingId);
  }
  // Someone who closes the app with the keyboard still up is not going to leave the field
  // first. What is on screen is then left alone (see `undrawn`), so it is safe to sync.
  const mustWait = () => unsettled() || (typing() && !away());
  function typing() {
    const el = document.activeElement;
    if (!el || !el.matches("input, textarea, select")) return false;
    // Focus can linger on an input inside a dialog that has already closed.
    const box = el.closest("dialog");
    return !box || box.open;
  }

  function retryLater() {
    if (retryTimer) return;
    retryTimer = setTimeout(() => { retryTimer = null; sync(); }, 3000);
  }

  /** After a failure, try again by itself; until then 「今すぐ再試行」 does it at once. */
  function retryAfterFailure() {
    clearTimeout(failTimer);
    failTimer = setTimeout(() => { failTimer = null; sync(); }, RETRY_MS);
  }

  /** Trying again cannot help with these: the 合言葉 or the 鍵 has to be seen to first. */
  function needsHand(e) {
    return e.status === 401 || ["need_key", "bad_code", "incomplete", "cannot_decrypt", "old_server"].includes(e.code);
  }

  /** Like fetch, but a request sent while leaving may outlive the page. Browsers allow
   * that for small ones only. */
  function request(url, options) {
    const small = !options.body || new TextEncoder().encode(options.body).length < 60000;
    return fetch(url, away() && small ? { ...options, keepalive: true } : options);
  }

  async function api(method, body) {
    const res = await request(SYNC_URL, {
      method,
      cache: "no-store",
      headers: {
        Authorization: `Bearer ${state.secret}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok && res.status !== 409) {
      const err = new Error(`HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return { status: res.status, ...json };
  }

  // ---- 暗号化した保存場所 ----
  let vault = null;

  const keyCode = () => localStorage.getItem(VAULT_KEY_KEY) || "";
  async function openVault() {
    const code = keyCode();
    if (!code) throw Object.assign(new Error("need_key"), { code: "need_key" });
    if (!vault || vault.code !== code) {
      vault = { code, client: await FrameVault.connect({ code, url: VAULT_URL, fetch: request }) };
    }
    return vault.client;
  }

  function setMode(mode) {
    if (state.mode === mode) return;
    state.mode = mode;
    state.version = null;
    saveState();
  }

  /** The shared copy, from wherever it lives now. */
  async function pull() {
    for (let hop = 0; hop < 3; hop++) {
      try {
        if (state.mode !== "vault") return await api("GET");
        const res = await (await openVault()).read();
        return { ...res, version: `${res.vid}:${res.rev}`, vault: res };
      } catch (e) {
        if (state.mode !== "vault" && e.status === 423) setMode("vault");
        // Only our own server saying so counts. Any other 404 is a server without /api/vault.
        else if (state.mode === "vault" && e.code === "not_active") setMode("sync");
        else if (state.mode === "vault" && e.status === 404) throw Object.assign(new Error("old_server"), { code: "old_server" });
        else throw e;
      }
    }
    throw new Error("切り替え中です");
  }

  async function push(res, data) {
    if (!res.vault) return api("PUT", { baseVersion: res.version || 0, data: toPayload(data), merge: 2 });
    const put = await (await openVault()).write(res.vault, data);
    return { status: put.status, version: `${res.vid}:${put.rev}` };
  }

  /** What we last agreed on, unless the shared copy has been started over since: then it
   * would make this device's newer text look unchanged and let older text replace it.
   * One from the readable storage (ver1.16 saved no line) still holds after the switch if
   * it is no newer than what was moved; a newer one was written behind the switch's back. */
  function baseFor(res) {
    const line = res.line || "sync";
    if (!base || base.line === line) return base;
    if (base.line && base.line !== "sync") return null;
    const moved = /^sync(?::(\d+))?$/.exec(line);
    return moved && (!res.vault || base.at <= Number(moved[1])) ? base : null;
  }

  /** The 鍵 here no longer opens anything, or the storage is damaged. */
  function isLost(e) {
    return state.mode === "vault" && (e.status === 401 || ["need_key", "incomplete", "cannot_decrypt"].includes(e.code));
  }

  /** Input here has yet to reach the shared copy, so this is no time to move it. */
  function unsent() {
    return state.dirty || (typeof autoSavePendingId !== "undefined" && !!autoSavePendingId);
  }

  /** Bring everything here up to date, or say why that is not possible. */
  async function settle() {
    for (let i = 0; i < 20; i++) {
      if (!syncing) {
        await sync();
        if (state.lastError) throw new Error(state.lastError);
        if (!syncing && !state.dirty) return;
      }
      await new Promise((r) => setTimeout(r, 300));
    }
    throw new Error("同期が終わりません。少し待ってからやり直してください");
  }

  async function setKey(code) {
    const key = await FrameVault.parseKey(code);
    localStorage.setItem(VAULT_KEY_KEY, key.code);
    vault = null;
    state.version = null;
    state.lastError = null;
    saveState();
    return key.code;
  }

  /** Copy the readable data into encrypted storage and switch every device over. */
  async function encrypt() {
    await settle();
    if (state.mode === "vault") return null;
    const client = await openVault();
    const old = await api("GET");
    const done = await client.moveIn({ secret: state.secret, source: normalize(old.data || {}), from: { sync: old.version || 0 } });
    setMode("vault");
    await sync();
    return done.frames;
  }

  /** Start over under a new 鍵; the old one stops working. `onReset` is told when only this
   * device's own copy could be used, which may lack what others did since. */
  async function replaceKey(code, onReset) {
    let source = { templates, deleted: state.deleted };
    let from = { reset: true };
    try {
      await settle();
      const client = await openVault();
      const now = await client.read();
      source = now.data;
      from = { vault: now.vid, rev: now.rev, token: client.token };
    } catch (e) {
      // Only a 鍵 that no longer opens anything, or damaged storage, leaves this device's
      // copy as the source; any other trouble (offline, say) must not end in throwing
      // newer data away.
      if (!await pull().then(() => false, isLost)) throw e;
      // A device that never had the data must not replace it with nothing.
      if (templates.length === 0) throw Object.assign(new Error("no_data"), { code: "no_data" });
    }
    const client = await FrameVault.connect({ code, url: VAULT_URL, fetch: (...a) => fetch(...a) });
    const done = await client.moveIn({ secret: state.secret, source, from });
    await setKey(code);
    await sync();
    if (from.reset && onReset) onReset();
    return done.frames;
  }

  // ---- 名簿の取り込み ----
  /**
   * Called by the Chrome extension (extension/background.js) in this page. It hands over
   * what it read from Comiru; the 鍵 and everything written stay here, and only counts go
   * back. With `live` off nothing is changed. `fail` is why Comiru could not be read.
   * @param {{date:string, rows?:Object[], live:boolean, fail?:string}} read
   */
  async function importRoster({ date, rows, live, fail }) {
    if (!state.secret) return { ok: false, code: "app_no_secret" };
    if (busy()) return { ok: false, code: "app_busy" };
    const from = Date.now();
    // Compared with, and added to, the latest state rather than whatever was left here.
    try { await settle(); } catch (e) { return { ok: false, code: "app_sync", detail: e.message }; }
    if (busy() || !(state.lastSyncedAt >= from)) return { ok: false, code: "app_busy" };
    if (live && state.mode !== "vault") return { ok: false, code: "app_not_encrypted" };
    const t = Roster.target(templates);
    if (!t) return { ok: false, code: "app_no_template" };
    if (date !== FrameVault.today()) return { ok: false, code: "date_mismatch" };
    const before = t.imported || {};
    if (fail) {
      if (live) t.imported = { at: Date.now(), ok: false, reason: String(fail), okAt: before.okAt || null };
    } else if (!Roster.valid(rows)) {
      return { ok: false, code: "unreadable_row" };
    }
    const found = fail ? {} : Roster.plan(t, { date, rows }, state.deleted);
    if (live) {
      if (!fail) {
        t.savedInputs = found.entries;
        t.imported = { at: Date.now(), ok: true, count: rows.length, okAt: Date.now() };
      }
      saveTemplates();
      render();
      try { await settle(); } catch (e) { return { ok: false, code: "app_sync", detail: e.message }; }
    }
    return { ok: true, counts: found.counts, byKoma: found.byKoma };
  }

  async function copies() {
    return (await (await openVault()).read()).days.slice().reverse();
  }
  async function compareWith(day) {
    const copy = await (await openVault()).read({ day });
    return FrameVault.compare({ templates, deleted: state.deleted }, normalize(copy.data));
  }
  function restore(picks, day) {
    templates = FrameVault.restore({ templates, deleted: state.deleted }, picks, day).templates;
    for (const t of templates) delete state.deleted[t.id];
    saveTemplates();
    render();
  }

  function normalize(data) {
    const list = Array.isArray(data) ? data : Array.isArray(data?.templates) ? data.templates : [];
    return {
      templates: list.map((t) => {
        const m = migrateTemplate(t);
        if (typeof m._mtime !== "number") m._mtime = m.updatedAt || m.createdAt || 0;
        return m;
      }),
      deleted: data && typeof data.deleted === "object" && !Array.isArray(data.deleted) ? data.deleted : {},
    };
  }

  function toPayload(data) {
    return { schema: 1, templates: data.templates, deleted: data.deleted };
  }

  function describeError(e) {
    if (e.code === "need_key") return "この端末に鍵がありません。設定の「鍵」に入れてください";
    if (e.code === "old_server") return "サーバーが古い版になっています。この端末の内容はそのまま残しています";
    if (e.code === "incomplete") return "保存された内容の一部が欠けています。この端末の内容はそのまま残しています。「鍵を作り直す」で、この端末の枠から作り直せます";
    if (e.code === "cannot_decrypt") return "保存された内容を開けませんでした。何も書き換えていません。「鍵を作り直す」で、この端末の枠から作り直せます";
    if (state.mode === "vault" && e.status === 401) return "鍵が違うか、新しい鍵に変わっています。いまの鍵を入れてください";
    if (e.status === 401) return "合言葉が違います";
    if (e.status === 503) return "同期の保存先がまだ準備されていません";
    if (!navigator.onLine) return "オフラインです";
    return `同期に失敗しました（${e.message}）`;
  }

  async function sync() {
    if (!state.secret) return;
    if (syncing) { again = true; return; }
    if (mustWait()) { retryLater(); return; }
    if (undrawn && !typing()) { undrawn = false; render(); }
    const left = away();
    syncing = true;
    clearTimeout(failTimer);
    failTimer = null;
    listeners.forEach((fn) => fn());
    let lost = false;
    let stuck = false;
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const seqAtStart = saveSeq;
        const res = await pull();
        const remoteVersion = res.version || 0;
        const overdue = !!res.vault && FrameVault.countFrames(FrameVault.expire(res.vault.data, res.today)) !== FrameVault.countFrames(res.vault.data);
        if (remoteVersion === state.version && !state.dirty && !overdue) {
          state.lastSyncedAt = Date.now();
          state.lastError = null;
          break;
        }

        const remote = res.data ? normalize(res.data) : { templates: [], deleted: {} };
        // The last write did arrive, only its reply was lost: compare against that write,
        // or text put back to what it was before it would look unchanged.
        if (base && base.sent && res.data && base.sent === await digest(remote)) setBase(remote, res.line, remoteVersion);
        if (saveSeq !== seqAtStart || mustWait()) { again = true; break; }
        let merged = SyncMerge.merge(baseFor(res), { templates, deleted: state.deleted }, remote);
        // The server cannot tell which entries are 30 days past, so the devices do it.
        if (res.vault) merged = FrameVault.expire(merged, res.today);
        merged = copy(merged);
        const changed = !res.data || SyncMerge.stable(copy(remote)) !== SyncMerge.stable(merged);

        if (JSON.stringify(merged.templates) !== JSON.stringify(templates)) {
          // Deleted elsewhere while open here: what is typed next would have nowhere to go.
          if (typing() && templates.some((t) => activeSavedInput(t) && !merged.templates.some((m) => m.id === t.id && m.savedInputs.some((s) => s.id === activeSavedInput(t).id)))) break;
          templates = merged.templates;
          takeSnapshot();
          localStorage.setItem(STORAGE_KEY, JSON.stringify(templates));
          // The card being edited holds its own copy of the entry; left stale, its next
          // auto-save would undo what just arrived.
          for (const t of templates) {
            const snap = activeSavedInput(t);
            if (!snap) continue;
            if (typing()) noteUnseen(t, snap);
            applySavedInput(t, snap);
          }
          // Drawing would take the field away in the middle of a word (or a 変換).
          if (typing()) undrawn = true;
          else render();
        } else if (undrawn) {
          for (const t of templates) if (activeSavedInput(t)) noteUnseen(t, activeSavedInput(t));
        }
        state.deleted = { ...merged.deleted };
        // Everything the server had is now in here too. Written after the templates, so
        // a crash in between leaves an older base, never one ahead of the data.
        if (res.data) setBase(remote, res.line, remoteVersion);
        if (changed) state.dirty = true;

        let newVersion = remoteVersion;
        if (changed) {
          const sent = copy(merged);
          if (base) {
            base.sent = await digest(sent);
            localStorage.setItem(SYNC_BASE_KEY, JSON.stringify(base));
          }
          const put = await push(res, sent);
          // Someone else wrote in between: start over from their version.
          if (put.status === 409) continue;
          newVersion = put.version;
          setBase(sent, res.line, newVersion);
        }
        state.version = newVersion;
        if (saveSeq === seqAtStart) state.dirty = false;
        else again = true;
        state.lastSyncedAt = Date.now();
        state.lastError = null;
        break;
      }
    } catch (e) {
      // Cut off by the phone putting the app to sleep: not a failure to report. The text is
      // still here, marked as unsent, and goes out when the app is opened again.
      if (left && typing() && !e.status && !e.code) {
        [lost, stuck] = [!!state.lost, !!state.stuck];
        retryAfterFailure();
        return;
      }
      state.lastError = describeError(e);
      lost = isLost(e);
      stuck = needsHand(e);
      if (!stuck) retryAfterFailure();
    } finally {
      syncing = false;
      state.lost = lost;
      state.stuck = stuck;
      saveState();
      if (again) { again = false; setTimeout(sync, 500); }
    }
  }

  function configure(secret) {
    if (secret !== state.secret) { state.version = null; state.dirty = true; state.mode = "sync"; setBase(null); }
    state.secret = secret;
    state.lastError = null;
    saveState();
    return sync();
  }

  function disconnect() {
    clearTimeout(failTimer);
    state.secret = "";
    state.version = null;
    state.lastError = null;
    saveState();
  }

  // Older data has no _mtime yet; fall back to its own timestamps so an edit made
  // elsewhere is not outranked by a template that merely got stamped on upgrade.
  for (const t of templates) {
    if (typeof t._mtime !== "number") t._mtime = t.updatedAt || t.createdAt || 0;
  }
  takeSnapshot();
  base = loadBase();

  // app.js has written the last letters down by then: its listeners were added first.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" || state.dirty) sync();
  });
  window.addEventListener("pagehide", () => { leaving = true; if (state.dirty) sync(); });
  window.addEventListener("pageshow", () => { leaving = false; });
  window.addEventListener("online", () => sync());
  if (state.secret) sync();

  return {
    stamp,
    afterSave,
    sync,
    configure,
    disconnect,
    keyCode,
    setKey,
    encrypt,
    replaceKey,
    importRoster,
    copies,
    compareWith,
    restore,
    get state() { return state; },
    get canEncrypt() { return !unsent(); },
    // With the 鍵 lost nothing can be sent; making a new one is the way out.
    get canReplaceKey() { return !!state.lost || !unsent(); },
    get syncing() { return syncing; },
    get busy() { return busy(); },
    get unsent() { return unsent(); },
    onChange(fn) { listeners.add(fn); },
  };
})();

// ---- 設定の画面 ----
/** The one word at the top of the 記入 screen. */
function syncLabel() {
  const s = TemplateSync.state;
  if (!s.secret) return "この端末だけ";
  if (TemplateSync.syncing) return "同期中";
  if (s.lastError) return "同期失敗";
  if (TemplateSync.unsent) return "未送信";
  return s.lastSyncedAt ? "同期済み" : "未同期";
}

(() => {
  const secretField = document.getElementById("sync-secret");
  const $ = (id) => document.getElementById(id);

  const clock = (at) => { const d = new Date(at); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
  function statusText() {
    const s = TemplateSync.state;
    if (!s.secret) return "まだ同期していません（この端末の中だけに保存されています）";
    if (TemplateSync.syncing) return "同期中…";
    if (s.lastError) return s.stuck ? s.lastError : `${s.lastError}。30秒後に自動で再試行します`;
    if (TemplateSync.unsent) return "未送信の入力があります";
    return s.lastSyncedAt ? `同期済み（${clock(s.lastSyncedAt)}）` : "未同期";
  }

  /** When the 名簿 was last read from Comiru, and why not if that failed. */
  function rosterText(r) {
    if (r.ok) return `${clock(r.at)} に取り込み（${r.count}件）`;
    return `取り込み失敗（${clock(r.at)}）。${r.reason}${r.okAt ? `。最後の成功は ${clock(r.okAt)}` : ""}`;
  }

  /** What is going wrong, at the foot of the screen; nothing when all is well. */
  function strip(roster) {
    const s = TemplateSync.state;
    if (s.secret && s.lastError) {
      const [title, more] = s.lastError.replace(/（[^（]*）$/, "").split("。");
      return s.stuck ? [title, more || "設定で直すまで、この端末の中に残しています", "設定", "settings"]
        : [title, TemplateSync.syncing ? "再試行しています…" : "30秒後に自動で再試行します", "今すぐ再試行", "retry"];
    }
    if (roster && !roster.ok && FrameVault.today(roster.at) === FrameVault.today()) return ["名簿を取り込めませんでした", roster.reason, "設定", "settings"];
    return null;
  }

  function refresh() {
    const s = TemplateSync.state;
    const roster = Roster.target(templates)?.imported;
    $("sync-status").textContent = statusText();
    $("roster-section").hidden = !roster;
    $("roster-status").textContent = roster ? rosterText(roster) : "";
    $("btn-sync-disconnect").hidden = !s.secret;
    $("btn-sync-now").hidden = !s.secret;
    const label = document.querySelector("#screen .sync-label");
    if (label && ["entry", "text"].includes(document.body.dataset.screen)) label.textContent = syncLabel();
    const says = strip(roster);
    $("sync-strip").hidden = !says;
    if (says) {
      $("strip-title").textContent = says[0];
      $("strip-about").textContent = says[1];
      $("btn-strip").textContent = says[2];
      $("btn-strip").dataset.does = says[3];
    }
    refreshKey();
  }

  /** Syncing waits while a field has the focus, and a tap on a button may leave it there. */
  function syncNow() {
    leaveInput();
    return TemplateSync.sync();
  }
  $("btn-strip").addEventListener("click", () => { if ($("btn-strip").dataset.does === "settings") go("settings"); else syncNow(); });
  $("btn-sync-now").addEventListener("click", async () => {
    await syncNow();
    if (!TemplateSync.syncing) showToast(TemplateSync.state.lastError || "同期しました");
  });

  secretField.value = TemplateSync.state.secret;
  $("sync-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const secret = secretField.value.trim();
    if (!secret) { showToast("合言葉を入力してください"); return; }
    leaveInput();
    await TemplateSync.configure(secret);
    showToast(TemplateSync.state.lastError || "同期しました");
  });
  $("btn-sync-disconnect").addEventListener("click", () => {
    if (!confirm("この端末の同期を解除しますか?\nこの端末のデータは消えません。")) return;
    TemplateSync.disconnect();
    secretField.value = "";
    showToast("同期を解除しました");
  });

  // ---- 鍵と控え ----
  // Kept to what is needed to register a 鍵 and bring entries back.
  const keyDialog = $("key-dialog");
  const restoreDialog = $("restore-dialog");
  let afterKeyNoted = null;

  function refreshKey() {
    const has = !!TemplateSync.keyCode();
    const encrypted = TemplateSync.state.mode === "vault";
    $("key-section").hidden = !TemplateSync.state.secret;
    $("key-status").textContent = encrypted
      ? (has ? "暗号化して保存しています" : "ほかの端末で暗号化されています。鍵を入れてください")
      : (has ? "この端末に鍵があります（まだ切り替えていません）" : "まだ暗号化していません");
    $("btn-key-new").hidden = has || encrypted;
    $("btn-key-show").hidden = !has;
    $("btn-key-file").hidden = !has;
    $("btn-encrypt").hidden = !has || encrypted;
    $("btn-restore").hidden = !has || !encrypted;
    $("btn-key-replace").hidden = !encrypted;
    $("btn-encrypt").disabled = !TemplateSync.canEncrypt;
    $("btn-key-replace").disabled = !TemplateSync.canReplaceKey;
    if (has && !(encrypted ? TemplateSync.canReplaceKey : TemplateSync.canEncrypt)) {
      $("key-status").textContent += `。未送信の入力があるので、${encrypted ? "鍵の作り直し" : "切り替え"}はまだできません。同期が終わると押せるようになります`;
    }
  }

  const MESSAGES = {
    bad_code: "鍵の文字が違うようです。もう一度確かめてください",
    changed: "途中でほかの端末が書き込みました。もう一度押してください（データはそのままです）",
    verify_failed: "写した内容が一致しなかったので、切り替えませんでした（元のデータはそのままです）",
    wrong_secret: "合言葉が違います",
    no_data: "この端末には枠がないので、作り直せません。枠が見えている端末で行ってください",
  };
  /** Run something slow, with no field left holding syncing up. */
  async function work(label, fn) {
    leaveInput();
    showToast(label);
    try { showToast(await fn()); } catch (e) { showToast(MESSAGES[e.code] || `できませんでした（${e.message}）`); }
    refresh();
  }

  /** Show a 鍵; with `next`, go on only once its last letters have been typed back. */
  function showKey(code, next) {
    afterKeyNoted = next || null;
    $("key-code").textContent = code;
    $("key-check-row").hidden = !next;
    $("key-check").value = "";
    $("btn-key-ok").textContent = next ? "控えました" : "閉じる";
    keyDialog.showModal();
  }
  $("key-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const code = $("key-code").textContent;
    if (afterKeyNoted && $("key-check").value.trim().toUpperCase() !== code.slice(-5)) {
      showToast("最後の5文字が違います");
      return;
    }
    const next = afterKeyNoted;
    keyDialog.close();
    if (next) next(code);
  });
  $("btn-key-cancel").addEventListener("click", () => keyDialog.close());
  keyDialog.addEventListener("close", () => { $("key-code").textContent = ""; afterKeyNoted = null; });
  $("btn-key-copy").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText($("key-code").textContent); showToast("コピーしました"); } catch { showToast("コピーに失敗しました"); }
  });

  $("btn-key-new").addEventListener("click", async () => {
    showKey(await FrameVault.newKey(), async (code) => { await TemplateSync.setKey(code); refresh(); showToast("この端末に鍵を入れました"); });
  });
  $("btn-key-show").addEventListener("click", () => showKey(TemplateSync.keyCode()));
  $("btn-key-file").addEventListener("click", () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([TemplateSync.keyCode() + "\n"], { type: "text/plain" }));
    a.download = "template-key.txt";
    a.click();
    URL.revokeObjectURL(a.href);
  });
  $("btn-key-set").addEventListener("click", () => {
    const code = $("key-input").value;
    if (!code.trim()) { showToast("鍵を入れてください"); return; }
    if (TemplateSync.keyCode() && !confirm("この端末の鍵を入れ替えますか?")) return;
    work("確かめています…", async () => {
      await TemplateSync.setKey(code);
      $("key-input").value = "";
      await TemplateSync.sync();
      return TemplateSync.state.lastError || "この端末に鍵を入れました";
    });
  });
  $("btn-encrypt").addEventListener("click", () => {
    if (!confirm("暗号化した保存場所に切り替えますか?\n\n・鍵を紙などに控えましたか\n・PCにも鍵を入れましたか\n・ほかの端末でもアプリを開き、「同期済み」になりましたか\n\n元のデータはまだ消しません。")) return;
    work("写して確かめています…", async () => `${await TemplateSync.encrypt()}件を確かめて切り替えました`);
  });
  $("btn-key-replace").addEventListener("click", async () => {
    if (!confirm("新しい鍵を作りますか?\n\nいまの鍵は使えなくなり、ほかの端末にも新しい鍵を入れ直します。これまでの日ごとの控えは引き継がれません。\n\nこの端末でいまの鍵が使えないときは、この端末に見えている枠だけで作り直します。鍵が使える端末があれば、そちらで行ってください。")) return;
    showKey(await FrameVault.newKey(), (code) => work("新しい鍵で写しています…", async () => {
      const n = await TemplateSync.replaceKey(code, () => alert("この端末に見えていた枠だけで作り直しました。\n\n次の転記の前に、転記済みの印を確かめてください。ほかの端末やPCで付けた印が外れていると、同じ枠をもう一度転記することになります。"));
      return `${n}件を新しい鍵に移しました`;
    }));
  });

  let found = [];
  async function showDay() {
    const day = $("restore-day").value;
    const list = $("restore-list");
    found = [];
    list.textContent = "読み込み中…";
    try {
      const items = await TemplateSync.compareWith(day);
      if (day !== $("restore-day").value) return;
      found = items;
    } catch (e) { list.textContent = `読み込めませんでした（${e.message}）`; return; }
    const why = { missing: "今はない", emptied: "今は空", differs: "今と違う（別の枠として戻す）" };
    list.innerHTML = found.map((x, i) => `
      <label class="restore-item"><input type="checkbox" value="${i}"${x.suggested ? " checked" : ""} />
      <span>${escapeHtml([x.entry.group, x.entry.name].filter(Boolean).join(" "))}<small>${why[x.kind]}</small></span></label>`).join("") || "今と違う枠はありません";
  }
  $("btn-restore").addEventListener("click", async () => {
    let days;
    try { days = await TemplateSync.copies(); } catch (e) { showToast(`読み込めませんでした（${e.message}）`); return; }
    if (days.length === 0) { showToast("控えはまだありません（翌日からたまります）"); return; }
    $("restore-day").innerHTML = days.map((d) => `<option>${escapeHtml(d)}</option>`).join("");
    restoreDialog.showModal();
    showDay();
  });
  $("restore-day").addEventListener("change", showDay);
  $("btn-restore-cancel").addEventListener("click", () => restoreDialog.close());
  $("restore-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const picks = [...document.querySelectorAll("#restore-list input:checked")].map((x) => found[Number(x.value)]);
    if (picks.length === 0) { showToast("戻す枠を選んでください"); return; }
    restoreDialog.close();
    TemplateSync.restore(picks, $("restore-day").value);
    showToast(`${picks.length}件を戻しました`);
  });

  TemplateSync.onChange(refresh);
  refresh();
})();
