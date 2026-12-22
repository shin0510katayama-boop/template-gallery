// ---- 同期 ----
// localStorage stays the working copy (the app keeps working offline); the app's
// own /api/sync (Vercel + Redis) holds a shared copy so the same data can be read
// and edited from other devices and from the PC tools. Access needs the 合言葉
// (SYNC_SECRET). Merging is per 一時保存 against the copy both sides last agreed on
// (see sync-merge.js); deletions are remembered as tombstones so they do not come back.
//
// Loaded after sync-merge.js and app.js, so it shares that script's globals (templates,
// render, STORAGE_KEY, autoSavePendingId, showToast, migrateTemplate, activeSavedInput,
// applySavedInput).

const SYNC_KEY = "templateCopier.sync.v2";
const SYNC_BASE_KEY = "templateCopier.sync.base.v1"; // what this device and the server last agreed on
const SYNC_OLD_KEY = "templateCopier.sync.v1"; // GitHub sync (until ver1.13)
const SYNC_URL = "/api/sync";

const TemplateSync = (() => {
  /** @type {{secret:string,version:number|null,deleted:Object<string,number>,dirty:boolean,lastSyncedAt:number|null,lastError:string|null}} */
  let state = loadState();
  /** id -> JSON of the template as last written, to spot which ones changed. */
  let snapshot = new Map();
  /** template id -> ids of its 一時保存 as last written, to spot which ones were deleted. */
  let entryIds = new Map();
  /** @type {{templates:Object[],deleted:Object<string,number>}|null} */
  let base = null;
  let syncing = false;
  let again = false;
  let saveSeq = 0;
  let pushTimer = null;
  let retryTimer = null;
  const listeners = new Set();

  function loadState() {
    const base = { secret: "", version: null, deleted: {}, dirty: false, lastSyncedAt: null, lastError: null };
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
      if (saved && Array.isArray(saved.templates)) return saved;
    } catch { /* unreadable: carry on without one */ }
    // First run after updating: with nothing unsent, what is here is what was synced.
    return state.version !== null && !state.dirty ? copy({ templates, deleted: state.deleted }) : null;
  }

  function copy(data) {
    return JSON.parse(JSON.stringify({ templates: data.templates, deleted: data.deleted }));
  }

  function setBase(data) {
    base = data && copy(data);
    if (base) localStorage.setItem(SYNC_BASE_KEY, JSON.stringify(base));
    else localStorage.removeItem(SYNC_BASE_KEY);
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

  // Replacing `templates` under an open dialog, a pending auto-save or a focused
  // input would throw away what is being typed, so wait for a quiet moment.
  function busy() {
    if (document.querySelector("dialog[open]")) return true;
    if (typeof autoSavePendingId !== "undefined" && autoSavePendingId) return true;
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

  async function api(method, body) {
    const res = await fetch(SYNC_URL, {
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
    if (e.status === 401) return "合言葉が違います";
    if (e.status === 503) return "同期の保存先がまだ準備されていません";
    if (!navigator.onLine) return "オフラインです";
    return `同期に失敗しました（${e.message}）`;
  }

  async function sync() {
    if (!state.secret) return;
    if (syncing) { again = true; return; }
    if (busy()) { retryLater(); return; }
    syncing = true;
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const seqAtStart = saveSeq;
        const res = await api("GET");
        const remoteVersion = res.version || 0;
        if (remoteVersion === state.version && !state.dirty) break;

        const remote = res.data ? normalize(res.data) : { templates: [], deleted: {} };
        if (saveSeq !== seqAtStart || busy()) { again = true; break; }
        const merged = copy(SyncMerge.merge(base, { templates, deleted: state.deleted }, remote));
        const changed = !res.data || SyncMerge.stable(copy(remote)) !== SyncMerge.stable(merged);

        if (JSON.stringify(merged.templates) !== JSON.stringify(templates)) {
          templates = merged.templates;
          takeSnapshot();
          localStorage.setItem(STORAGE_KEY, JSON.stringify(templates));
          // The card being edited holds its own copy of the entry; left stale, its next
          // auto-save would undo what just arrived.
          for (const t of templates) {
            const snap = activeSavedInput(t);
            if (snap) applySavedInput(t, snap);
          }
          render();
        }
        state.deleted = { ...merged.deleted };
        // Everything the server had is now in here too. Written after the templates, so
        // a crash in between leaves an older base, never one ahead of the data.
        if (res.data) setBase(remote);
        if (changed) state.dirty = true;

        let newVersion = remoteVersion;
        if (changed) {
          const sent = copy(merged);
          const put = await api("PUT", { baseVersion: remoteVersion, data: toPayload(sent), merge: 2 });
          // Someone else wrote in between: start over from their version.
          if (put.status === 409) continue;
          newVersion = put.version;
          setBase(sent);
        }
        state.version = newVersion;
        if (saveSeq === seqAtStart) state.dirty = false;
        else again = true;
        state.lastSyncedAt = Date.now();
        state.lastError = null;
        break;
      }
    } catch (e) {
      state.lastError = describeError(e);
    } finally {
      syncing = false;
      saveState();
      if (again) { again = false; setTimeout(sync, 500); }
    }
  }

  function configure(secret) {
    if (secret !== state.secret) { state.version = null; state.dirty = true; setBase(null); }
    state.secret = secret;
    state.lastError = null;
    saveState();
    return sync();
  }

  function disconnect() {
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

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") sync();
  });
  window.addEventListener("online", () => sync());
  if (state.secret) sync();

  return {
    stamp,
    afterSave,
    sync,
    configure,
    disconnect,
    get state() { return state; },
    get syncing() { return syncing; },
    onChange(fn) { listeners.add(fn); },
  };
})();

// ---- 同期ダイアログ ----
(() => {
  const btn = document.getElementById("btn-sync");
  const dialog = document.getElementById("sync-dialog");
  const form = document.getElementById("sync-form");
  const secretField = document.getElementById("sync-secret");
  const status = document.getElementById("sync-status");
  const btnDisconnect = document.getElementById("btn-sync-disconnect");

  function statusText() {
    const s = TemplateSync.state;
    if (!s.secret) return "未設定（この端末の中だけに保存されています）";
    if (TemplateSync.syncing) return "同期中…";
    if (s.lastError) return s.lastError;
    if (s.lastSyncedAt) {
      const d = new Date(s.lastSyncedAt);
      return `同期済み（${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}）`;
    }
    return "未同期";
  }

  function refresh() {
    const s = TemplateSync.state;
    btn.dataset.state = !s.secret ? "off" : s.lastError ? "error" : "on";
    status.textContent = statusText();
    btnDisconnect.hidden = !s.secret;
  }

  btn.addEventListener("click", () => {
    secretField.value = TemplateSync.state.secret;
    refresh();
    dialog.showModal();
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const secret = secretField.value.trim();
    if (!secret) { showToast("合言葉を入力してください"); return; }
    dialog.close();
    await TemplateSync.configure(secret);
    const err = TemplateSync.state.lastError;
    showToast(err || "同期しました");
  });

  document.getElementById("btn-sync-cancel").addEventListener("click", () => dialog.close());
  btnDisconnect.addEventListener("click", () => {
    if (!confirm("この端末の同期を解除しますか?\nこの端末のデータは消えません。")) return;
    TemplateSync.disconnect();
    dialog.close();
    showToast("同期を解除しました");
  });

  TemplateSync.onChange(refresh);
  refresh();
})();
