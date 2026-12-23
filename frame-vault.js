// 暗号化した保存場所の、端末側の部品。Shared by the app (script tag) and tools/*.mjs.
//
// Everything that knows the key lives here. The server (api/vault.js) only ever sees
// one opaque blob per 一時保存, under an id derived with the key. Only the platform's
// WebCrypto is used: HKDF-SHA-256 to derive keys, AES-256-GCM to encrypt, HMAC for ids.
//
// 鍵 (key code): 128 random bits made on the device, written as 6 groups of 5 letters
// (the last 4 letters are a checksum). It is never sent anywhere. What the server gets
// for access control is a separate value derived from it, which cannot be turned back.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./sync-merge.js"));
  else root.FrameVault = factory(root.SyncMerge);
})(typeof globalThis !== "undefined" ? globalThis : this, (SyncMerge) => {
  const subtle = globalThis.crypto.subtle;
  const utf8 = new TextEncoder();
  const KEEP_DAYS = 30;
  const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // no I, L, O, U
  const clone = (x) => JSON.parse(JSON.stringify(x));

  function fail(code, status) {
    return Object.assign(new Error(code), { code, status });
  }

  // ---- 鍵 ----
  function toLetters(bytes, length) {
    let bits = 0;
    let n = 0;
    let out = "";
    for (const b of bytes) {
      n = ((n << 8) | b) & 0xffff;
      bits += 8;
      while (bits >= 5) { bits -= 5; out += ALPHABET[(n >> bits) & 31]; }
    }
    if (bits) out += ALPHABET[(n << (5 - bits)) & 31];
    return out.slice(0, length);
  }
  function fromLetters(text) {
    const out = [];
    let bits = 0;
    let n = 0;
    for (const c of text) {
      n = ((n << 5) | ALPHABET.indexOf(c)) & 0xffff;
      bits += 5;
      if (bits >= 8) { bits -= 8; out.push((n >> bits) & 255); }
    }
    return new Uint8Array(out);
  }
  const checksum = async (bytes) => toLetters(new Uint8Array(await subtle.digest("SHA-256", bytes)), 4);
  const grouped = (letters) => letters.match(/.{5}/g).join("-");

  async function newKey() {
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
    return grouped(toLetters(bytes, 26) + await checksum(bytes));
  }
  /** Tidy a typed-in code; throws bad_code when it cannot be right. */
  async function parseKey(text) {
    const letters = String(text).toUpperCase().replace(/O/g, "0").replace(/[IL]/g, "1").replace(/[^0-9A-Z]/g, "");
    if (letters.length !== 30 || [...letters].some((c) => !ALPHABET.includes(c))) throw fail("bad_code");
    const bytes = fromLetters(letters.slice(0, 26));
    if (toLetters(bytes, 26) !== letters.slice(0, 26) || await checksum(bytes) !== letters.slice(26)) throw fail("bad_code");
    return { code: grouped(letters), bytes };
  }

  // ---- 枠の状態 ----
  /** YYYY-MM-DD in Japan, whatever the device is set to. */
  function today(now = Date.now()) {
    return new Date(now + 9 * 3600e3).toISOString().slice(0, 10);
  }
  const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400e3).toISOString().slice(0, 10);
  /** 授業日, or null when there is none or it is not a real YYYY-MM-DD. */
  function dateOf(e) {
    const d = e.date;
    if (typeof d !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
    const at = Date.parse(`${d}T00:00:00Z`);
    return !Number.isNaN(at) && new Date(at).toISOString().slice(0, 10) === d ? d : null;
  }
  const isPast = (e, day = today()) => { const d = dateOf(e); return d !== null && d < day; };
  // 転記済み. Writing in the entry afterwards moves savedAt, which takes the mark off.
  const isDone = (e) => !!e.done && e.done.savedAt === e.savedAt;
  /** Belongs under 過去: the lesson is over, or it is already in Comiru. */
  const inPast = (e) => isPast(e) || isDone(e);
  const markDone = (e, now = Date.now()) => ({ ...e, done: { at: now, savedAt: e.savedAt } });

  /** Drop what is 30 days past: transcribed or never written in. Anything else stays. */
  function expire(data, day, now = Date.now()) {
    const limit = addDays(day, -KEEP_DAYS);
    const deleted = { ...data.deleted };
    const templates = data.templates.map((t) => {
      const kept = t.savedInputs.filter((e) => {
        const from = dateOf(e) || (isDone(e) ? today(e.done.at) : null);
        const old = !!from && from < limit;
        if (!old || !(isDone(e) || SyncMerge.isBlank(t, e))) return true;
        deleted[e.id] = now;
        return false;
      });
      return kept.length === t.savedInputs.length ? t : { ...t, savedInputs: kept, _mtime: (t._mtime || 0) + 1 };
    });
    return { templates, deleted };
  }

  // ---- データ <-> 1件ずつの中身 ----
  /** Plain items by a readable name: one per template, one per entry, one for the rest. */
  function split(data) {
    const items = new Map();
    items.set("m", { k: "m", deleted: data.deleted || {}, order: data.templates.map((t) => t.id) });
    for (const t of data.templates) {
      const { savedInputs, ...shell } = t;
      items.set(`t:${t.id}`, { k: "t", shell, order: savedInputs.map((e) => e.id) });
      for (const e of savedInputs) items.set(`e:${t.id}:${e.id}`, { k: "e", t: t.id, e });
    }
    return new Map([...items].map(([name, v]) => [name, SyncMerge.stable(v)]));
  }
  function join(texts) {
    const parts = texts.map((x) => JSON.parse(x));
    const meta = parts.find((p) => p.k === "m") || { deleted: {}, order: [] };
    // Everything listed must be there: a gap means the store lost something.
    const shells = new Set(parts.filter((p) => p.k === "t").map((p) => p.shell.id));
    const held = new Set(parts.filter((p) => p.k === "e").map((p) => `${p.t}:${p.e.id}`));
    const whole = meta.k || !parts.length;
    if (!whole || !meta.order.every((id) => shells.has(id))
      || !parts.every((p) => p.k !== "t" || p.order.every((id) => held.has(`${p.shell.id}:${id}`)))) throw fail("incomplete");
    const inOrder = (order, list, id) => {
      const at = new Map(order.map((x, i) => [x, i]));
      const pos = (x) => (at.has(id(x)) ? at.get(id(x)) : Infinity);
      return list.sort((a, b) => (pos(a) === pos(b) ? 0 : pos(a) - pos(b)));
    };
    const templates = parts.filter((p) => p.k === "t").map((p) => ({
      ...p.shell,
      savedInputs: inOrder(p.order, parts.filter((q) => q.k === "e" && q.t === p.shell.id).map((q) => q.e), (e) => e.id),
    }));
    return { templates: inOrder(meta.order, templates, (t) => t.id), deleted: meta.deleted };
  }

  /** Entries need ids that are present and unique before they can be stored one by one. */
  function withIds(data) {
    const out = clone({ templates: data.templates || [], deleted: data.deleted || {} });
    const seen = new Set();
    for (const t of out.templates) {
      t.savedInputs = t.savedInputs || [];
      for (const e of t.savedInputs) {
        if (!e.id || seen.has(e.id)) e.id = globalThis.crypto.randomUUID();
        seen.add(e.id);
      }
    }
    return out;
  }
  const countFrames = (data) => data.templates.reduce((n, t) => n + t.savedInputs.length, 0);

  // ---- サーバーとのやり取り ----
  function b64(bytes) {
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

  /** @param {{code:string, url:string, fetch?:Function}} options */
  async function connect({ code, url, fetch: doFetch = (...a) => globalThis.fetch(...a) }) {
    const { bytes } = await parseKey(code);
    const master = await subtle.importKey("raw", bytes, "HKDF", false, ["deriveBits", "deriveKey"]);
    const hkdf = (info, salt = "") => ({ name: "HKDF", hash: "SHA-256", salt: utf8.encode(salt), info: utf8.encode(`template-vault/1/${info}`) });
    const token = b64(new Uint8Array(await subtle.deriveBits(hkdf("auth"), master, 256)));
    const keysOf = new Map();
    // Per vault, so nothing encrypted for one can be passed off in another.
    const keys = (vid) => {
      if (!keysOf.has(vid)) {
        keysOf.set(vid, Promise.all([
          subtle.deriveKey(hkdf("data", vid), master, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]),
          subtle.deriveKey(hkdf("id", vid), master, { name: "HMAC", hash: "SHA-256", length: 256 }, false, ["sign"]),
        ]));
      }
      return keysOf.get(vid);
    };
    const itemId = async (vid, name) => {
      const mac = new Uint8Array(await subtle.sign("HMAC", (await keys(vid))[1], utf8.encode(name)));
      return [...mac.subarray(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
    };
    const bound = (vid, id) => utf8.encode(`${vid}/${id}`);
    async function seal(vid, id, text) {
      const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
      const raw = utf8.encode(text);
      // Padded with spaces (harmless in JSON) so the size does not tell how much was written.
      const plain = new Uint8Array(Math.ceil((raw.length + 1) / 512) * 512).fill(32);
      plain.set(raw);
      const box = await subtle.encrypt({ name: "AES-GCM", iv, additionalData: bound(vid, id) }, (await keys(vid))[0], plain);
      return `${b64(iv)}.${b64(new Uint8Array(box))}`;
    }
    async function unseal(vid, id, blob) {
      try {
        const [iv, box] = blob.split(".").map(unb64);
        const plain = await subtle.decrypt({ name: "AES-GCM", iv, additionalData: bound(vid, id) }, (await keys(vid))[0], box);
        return new TextDecoder().decode(plain).trimEnd();
      } catch {
        throw fail("cannot_decrypt");
      }
    }

    async function call(method, query, body, headers = {}) {
      const res = await doFetch(url + query, {
        method, cache: "no-store",
        headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
        body: body ? JSON.stringify(body) : undefined,
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok && res.status !== 409) throw fail(json.error || `HTTP ${res.status}`, res.status);
      return { status: res.status, ...json };
    }

    /** The active vault, or a given one, or one of its daily copies. */
    async function read({ vid, day } = {}) {
      const q = new URLSearchParams({ ...(vid ? { vid } : {}), ...(day ? { day } : {}) }).toString();
      const res = await call("GET", q ? `?${q}` : "");
      const entries = await Promise.all(Object.entries(res.items).map(async ([id, blob]) => [id, await unseal(res.vid, id, blob)]));
      return { vid: res.vid, rev: res.rev, line: res.line, today: res.today, days: res.days, items: new Map(entries), data: join(entries.map(([, x]) => x)) };
    }

    /** Store `data` over what `prev` (from read) held; only changed items are sent. */
    async function write(prev, data) {
      const wanted = new Map(await Promise.all([...split(data)].map(async ([name, text]) => [await itemId(prev.vid, name), text])));
      const puts = {};
      await Promise.all([...wanted].map(async ([id, text]) => {
        if (prev.items.get(id) !== text) puts[id] = await seal(prev.vid, id, text);
      }));
      const dels = [...prev.items.keys()].filter((id) => !wanted.has(id));
      return call("POST", "", { op: "write", vid: prev.vid, rev: prev.rev, puts, dels });
    }

    /**
     * Fill a new vault from `source`, read it back, compare, and only then switch to it.
     * Until that last step nothing anyone uses has been touched.
     * `from`: { sync: version } | { vault: vid, rev, token } | { reset: true }
     */
    async function moveIn({ secret, source, from }) {
      const withSecret = { "X-Sync-Secret": encodeURIComponent(secret) };
      const data = withIds(source);
      const { vid } = await call("POST", "", { op: "create" }, withSecret);
      const put = await write({ vid, rev: 0, items: new Map() }, data);
      if (put.status !== 200) throw fail("changed", 409);
      const back = await read({ vid });
      if (countFrames(back.data) !== countFrames(data) || SyncMerge.stable(back.data) !== SyncMerge.stable(data)) throw fail("verify_failed");
      const done = await call("POST", "", { op: "activate", vid, rev: back.rev, from }, withSecret);
      if (done.status !== 200) throw fail("changed", 409);
      return { vid, frames: countFrames(data), data };
    }

    return {
      token, read, write, moveIn,
      close: (vid, rev, sync) => call("POST", "", { op: "close", vid, rev, sync }),
      finish: (vid) => call("POST", "", { op: "finish", vid }),
    };
  }

  // ---- 控えから戻す ----
  /** What a daily copy has that is gone, emptied or different now. */
  function compare(current, copy) {
    const out = [];
    for (const t of copy.templates) {
      const now = current.templates.find((x) => x.id === t.id);
      for (const e of t.savedInputs) {
        // Including what an earlier restore already brought back.
        const mine = now ? now.savedInputs.filter((x) => x.id === e.id || x.restored === e.id) : [];
        const blank = SyncMerge.isBlank(t, e);
        if (mine.some((x) => blank || SyncMerge.sameContent(t, x, e))) continue;
        const kind = !mine.length ? "missing" : mine.every((x) => SyncMerge.isBlank(now, x)) ? "emptied" : "differs";
        out.push({ template: t, entry: e, kind, suggested: !blank && kind !== "differs" });
      }
    }
    return out;
  }
  /** Bring entries back without taking away anything that is there now. */
  function restore(current, picks, day, now = Date.now()) {
    const out = clone(current);
    for (const { template, entry, kind } of picks) {
      let t = out.templates.find((x) => x.id === template.id);
      if (!t) {
        t = { ...clone(template), savedInputs: [], _mtime: now };
        delete out.deleted[t.id];
        out.templates.push(t);
      }
      const mine = kind === "emptied" && t.savedInputs.find((x) => x.id === entry.id || x.restored === entry.id);
      const { done, ...plain } = clone(entry);
      if (mine) Object.assign(mine, { values: plain.values, selections: plain.selections, chosen: plain.chosen, savedAt: now });
      // A new id: the old one is on record as deleted, or still in use.
      else t.savedInputs.push({ ...plain, id: globalThis.crypto.randomUUID(), restored: entry.id, savedAt: now, ...(kind === "differs" ? { name: `${plain.name}（控え ${day}）` } : {}) });
      t._mtime = now;
    }
    return out;
  }

  return {
    KEEP_DAYS, newKey, parseKey, connect, today, addDays, dateOf, isPast, isDone, inPast, markDone, expire,
    split, join, withIds, countFrames, compare, restore,
  };
});
