// 同期の突き合わせ。The one place that decides what survives when two copies meet.
// Shared by the app (script tag), api/sync.js and tools/sync-cli.mjs.
//
// Copies are matched per 一時保存 (savedInput), never per template, and:
//   - an entry that is merely missing from one side is kept. Only a recorded
//     deletion (its id in `deleted`, next to the template ids) removes it.
//   - a deletion loses to text typed since, so input is never thrown away unseen.
//   - a blank entry never replaces a written one unless it was emptied on purpose.
//   - when both sides wrote in the same field, the later text stays and the other one is
//     put in an entry of its own, 「名前（別の端末の文）」 (see keepOther).
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.SyncMerge = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, () => {
  const TOMBSTONE_TTL = 90 * 24 * 60 * 60 * 1000;
  const own = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
  const byId = (list) => new Map((list || []).map((x) => [x.id, x]));
  const entriesOf = (t) => (t && Array.isArray(t.savedInputs) ? t.savedInputs : []);
  const mtime = (t) => t._mtime || 0;

  /** JSON with sorted keys, so key order never looks like a change. */
  function stable(v) {
    return JSON.stringify(v, (k, x) => (x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(Object.keys(x).sort().map((n) => [n, x[n]])) : x));
  }

  // Unset and "at its default" mean the same thing on screen, so they compare equal.
  function valueOf(t, e, id) {
    const v = (e.values || {})[id];
    if (v !== undefined) return v;
    const f = (t.fields || []).find((x) => x.id === id);
    return (f && f.default) || "";
  }
  function selectionOf(t, e, id) {
    const v = (e.selections || {})[id];
    const s = (t.slots || []).find((x) => x.id === id);
    if (!s) return v;
    return s.options.some((o) => o.id === v) ? v : s.options[0] && s.options[0].id;
  }

  /** What was entered (fields and branches), without name, group or date. */
  function contentKey(t, e) {
    const values = {};
    const selections = {};
    for (const id of new Set([...(t.fields || []).map((f) => f.id), ...Object.keys(e.values || {})])) {
      const v = valueOf(t, e, id);
      if (v !== "") values[id] = v;
    }
    for (const s of t.slots || []) selections[s.id] = selectionOf(t, e, s.id);
    return stable({ values, selections });
  }
  const sameContent = (t, a, b) => contentKey(t, a) === contentKey(t, b);
  const isBlank = (t, e) => contentKey(t, e) === contentKey(t, {});

  const metaKey = (e) => {
    const { values, selections, savedAt, ...meta } = e;
    if (!(meta.group || "").trim()) delete meta.group;
    return stable(meta);
  };
  const shellKey = (t) => {
    const { savedInputs, _mtime, imported, ...shell } = t;
    return stable(shell);
  };
  /** Same template, whatever the order of its entries and however unset values are written. */
  function sameTemplate(a, b) {
    if (shellKey(a) !== shellKey(b) || stable(a.imported) !== stable(b.imported) || entriesOf(a).length !== entriesOf(b).length) return false;
    const other = byId(entriesOf(b));
    return entriesOf(a).every((e) => {
      const o = other.get(e.id);
      return o && metaKey(e) === metaKey(o) && sameContent(a, e, o);
    });
  }

  /** No common ancestor: the later save wins (`b` on a tie), but blank never beats written. */
  function laterEntry(t, a, b) {
    const [win, lose] = (a.savedAt || 0) > (b.savedAt || 0) ? [a, b] : [b, a];
    return isBlank(t, win) && !isBlank(t, lose) ? lose : win;
  }

  /** Without an ancestor: the later text, plus what only the other one has filled in. The
   * name carries no date of its own, so the shared copy's stands. A 転記済み mark counts
   * from either side, but only one made for the very text that is kept. */
  function combine(t, remote, local) {
    const win = laterEntry(t, remote, local);
    const lose = win === remote ? local : remote;
    const values = { ...win.values };
    for (const id of Object.keys(lose.values || {})) if (valueOf(t, win, id) === "") values[id] = valueOf(t, lose, id);
    const out = { ...remote, values, selections: win.selections };
    const marked = [remote, local].find((e) => e.done && e.done.savedAt === e.savedAt
      && e.savedAt === win.savedAt && sameContent(t, e, out));
    return marked ? { ...out, done: marked.done } : out;
  }
  /** 転記済み is recorded against savedAt, so changed text must never keep the old one,
   * even when a device's clock was ahead. */
  function dated(t, out, local, remote) {
    const at = Math.max(local.savedAt || 0, remote.savedAt || 0);
    const stale = [local, remote].some((e) => (e.savedAt || 0) === at && !sameContent(t, e, out));
    return { ...out, savedAt: at + (stale ? 1 : 0) };
  }

  /** Both sides have the entry; `base` is what it was when they last agreed, if known. */
  function mergeEntry(t, base, local, remote) {
    if (sameContent(t, local, remote) && metaKey(local) === metaKey(remote)) return remote;
    if (!base) return dated(t, combine(t, remote, local), local, remote);
    const localIsLater = (local.savedAt || 0) >= (remote.savedAt || 0);
    const pick = (get, empty) => {
      const [b, l, r] = [stable(get(base)), stable(get(local)), stable(get(remote))];
      if (l === r || l === b) return remote;
      if (r === b) return local;
      if (empty !== undefined && get(local) === empty) return remote;
      if (empty !== undefined && get(remote) === empty) return local;
      return localIsLater ? local : remote;
    };
    const out = {};
    for (const k of new Set([...Object.keys(remote), ...Object.keys(local)])) {
      if (k === "values" || k === "selections" || k === "savedAt") continue;
      const from = pick((e) => e[k]);
      if (own(from, k)) out[k] = from[k];
    }
    const keys = (k) => new Set([...Object.keys(remote[k] || {}), ...Object.keys(local[k] || {})]);
    out.values = {};
    for (const id of keys("values")) out.values[id] = valueOf(t, pick((e) => valueOf(t, e, id), ""), id);
    out.selections = {};
    for (const id of keys("selections")) {
      const v = selectionOf(t, pick((e) => selectionOf(t, e, id)), id);
      if (v !== undefined) out.selections[id] = v;
    }
    return dated(t, out, local, remote);
  }

  // An `other` entry holds whole texts, one after the other, with this line in between: which
  // heading a line belongs to is only clear within the text it was written in.
  const DIVIDER = "\n――――――――\n";
  // Still one when something was typed on that very line.
  const textsOf = (s) => s.split(/\n―{8}\n?/);
  /** `a`, then the texts of `b` it does not have. Only the very same text counts as had, and
   * as often as it is there, so nothing is dropped for looking alike; and since each is
   * compared by itself, putting two versions of a long list together does not double it. */
  function joinTexts(a, b) {
    const had = textsOf(a);
    const news = textsOf(b).filter((text) => {
      const at = had.indexOf(text);
      if (at >= 0) had.splice(at, 1);
      return at < 0 && text.trim();
    });
    return [...(a.trim() ? [a] : []), ...news].join(DIVIDER);
  }

  /** Is `text` still there in `whole`, which was kept instead? Sharing some characters is not
   * enough (p.12 is not in p.120): it has to be there as lines of its own, or be what
   * `whole` goes on from, both having started from `prev`. */
  const livesOn = (text, whole, prev) => `\n${whole}\n`.includes(`\n${text}\n`)
    || (!!prev && !!prev.trim() && text.startsWith(prev) && whole.startsWith(text));

  /** Texts of `from` that are not in `kept` any more, though `prev` (what both sides last
   * agreed on, if known) did not have them. */
  function lostTexts(t, prev, from, kept) {
    const lost = {};
    for (const id of new Set([...(t.fields || []).map((f) => f.id), ...Object.keys(from.values || {})])) {
      const text = valueOf(t, from, id);
      const [was, now] = [prev && valueOf(t, prev, id), valueOf(t, kept, id)];
      if (!text.trim() || text === valueOf(t, {}, id) || text === was) continue;
      if (kept.other ? joinTexts(now, text) !== now : !livesOn(text, now, was)) lost[id] = text;
    }
    return lost;
  }

  /** Keep texts another device's writing displaced from `entry`: in one entry beside it,
   * marked `other`, which can be read, copied and deleted like any. Returns the new list.
   * `after` is when such an entry was last deleted, if it was. */
  function keepOther(t, list, entry, lost, selections, after = 0, now = Date.now()) {
    if (!Object.keys(lost).length) return list;
    const id = entry.other ? entry.id : `${entry.id}:other`;
    const old = list.find((e) => e.id === id);
    const values = {};
    for (const f of t.fields || []) values[f.id] = old ? valueOf(t, old, f.id) : "";
    let news = !old;
    for (const [k, text] of Object.entries(lost)) {
      const had = values[k] || "";
      values[k] = joinTexts(had, text);
      if (values[k] !== had) news = true;
    }
    if (!news) return list;
    // A choice can decide whether a field is shown at all, so one that was made is kept.
    const chosen = {};
    for (const s of t.slots || []) {
      const [mine, theirs] = [old && selectionOf(t, old, s.id), selectionOf(t, { selections }, s.id)];
      chosen[s.id] = mine && mine !== selectionOf(t, {}, s.id) ? mine : theirs;
    }
    const { group, date } = entry;
    const kept = {
      ...(old || { id, name: `${entry.name}（別の端末の文）`, ...(group ? { group } : {}), ...(date ? { date } : {}), other: entry.id }),
      values, selections: chosen, savedAt: Math.max(now, after + 1, ((old && old.savedAt) || 0) + 1),
    };
    return old ? list.map((e) => (e === old ? kept : e)) : list.flatMap((e) => (e.id === entry.id ? [e, kept] : [e]));
  }

  function normalize(d) {
    const deleted = d && d.deleted && typeof d.deleted === "object" && !Array.isArray(d.deleted) ? d.deleted : {};
    return { templates: (d && d.templates) || [], deleted };
  }

  /** Drop expired records, and records for anything that is present after all. */
  function cleanDeleted(deleted, templates, now) {
    const present = new Set(templates.flatMap((t) => entriesOf(t).map((e) => e.id)));
    return Object.fromEntries(Object.entries(deleted)
      .filter(([id, ts]) => now - ts < TOMBSTONE_TTL && !present.has(id)));
  }

  /**
   * Three-way merge used by the app and the PC tool.
   * `base` is the data both sides last agreed on, or null when unknown.
   */
  function merge(base, local, remote, now = Date.now()) {
    const baseData = normalize(base);
    local = normalize(local);
    remote = normalize(remote);
    const baseT = byId(baseData.templates);
    const localT = byId(local.templates);
    const remoteT = byId(remote.templates);
    const deleted = { ...remote.deleted };
    // Deletions made here since the last sync. Older ones the server has already
    // seen; if it dropped the record since, the entry was brought back on purpose.
    const fresh = {};
    for (const [id, ts] of Object.entries(local.deleted)) {
      if (baseData.deleted[id] === ts && !own(remote.deleted, id)) continue;
      if (!own(remote.deleted, id)) fresh[id] = ts;
      deleted[id] = Math.max(deleted[id] || 0, ts);
    }

    const mergeTemplate = (b, l, r) => {
      const [bk, lk, rk] = [b && shellKey(b), shellKey(l), shellKey(r)];
      // _mtime moves with every entry, so without an ancestor only an edit of the template
      // itself (updatedAt) counts.
      const localShell = lk !== rk && lk !== bk
        && (rk === bk || (b ? mtime(l) >= mtime(r) : (l.updatedAt || 0) > (r.updatedAt || 0)));
      const out = { ...(localShell ? l : r) };
      // When Comiru was last read: news of its own, never a reason to prefer a side's 本文.
      const read = [l, r].map((x) => x.imported).filter(Boolean).sort((x, y) => y.at - x.at)[0];
      if (read) out.imported = read;
      const be = byId(entriesOf(b));
      const le = byId(entriesOf(l));
      const re = byId(entriesOf(r));
      const typedSince = (e, prev) => !isBlank(out, e) && !!prev && !sameContent(out, e, prev);
      const clashes = [];
      out.savedInputs = [];
      for (const e of entriesOf(r)) {
        const mine = le.get(e.id);
        const prev = be.get(e.id);
        if (mine) {
          const kept = mergeEntry(out, prev, mine, e);
          out.savedInputs.push(kept);
          for (const side of [e, mine]) clashes.push([kept, lostTexts(out, prev, side, kept), side.selections]);
        } else if (!own(fresh, e.id) || typedSince(e, prev) || (!prev && (e.savedAt || 0) > fresh[e.id])) out.savedInputs.push(e);
      }
      for (const e of entriesOf(l)) {
        if (re.has(e.id)) continue;
        const prev = be.get(e.id);
        const goneAt = remote.deleted[e.id];
        const keep = goneAt === undefined || (prev
          ? typedSince(e, prev)
          : !isBlank(out, e) && (e.savedAt || 0) > goneAt);
        if (keep) out.savedInputs.push(e);
      }
      for (const [e, lost, selections] of clashes) out.savedInputs = keepOther(out, out.savedInputs, e, lost, selections, deleted[`${e.id}:other`], now);
      // Screens older than ver1.16 still go by _mtime, so a new mix has to look newest.
      if (sameTemplate(out, r)) out._mtime = mtime(r);
      else out._mtime = Math.max(mtime(l), mtime(r)) + (sameTemplate(out, l) ? 0 : 1);
      return out;
    };

    const alive = (t) => !(deleted[t.id] >= mtime(t));
    const templates = [];
    for (const t of remote.templates) {
      const mine = localT.get(t.id);
      const merged = mine ? mergeTemplate(baseT.get(t.id), mine, t) : t;
      if (alive(merged)) templates.push(merged);
    }
    for (const t of local.templates) if (!remoteT.has(t.id) && alive(t)) templates.push(t);
    return { templates, deleted: cleanDeleted(deleted, templates, now) };
  }

  /**
   * Server side, for writers older than ver1.16. They send whole templates and never
   * say which entries they deleted, so nothing they leave out is removed.
   * `trash` maps a deleted entry id to digest(contentKey) of what was deleted.
   * `same` is false when the result is not what the writer sent.
   */
  function mergeLegacy(stored, incoming, trash, digest, now = Date.now()) {
    stored = normalize(stored);
    incoming = normalize(incoming);
    const storedEntryIds = new Set(stored.templates.flatMap((t) => entriesOf(t).map((e) => e.id)));
    const deleted = { ...stored.deleted };
    for (const [id, ts] of Object.entries(incoming.deleted)) {
      // Old writers only pass entry records along; they never make one.
      if (!storedEntryIds.has(id)) deleted[id] = Math.max(deleted[id] || 0, ts);
    }
    // An old screen re-saves an entry just by opening it, so a later date alone does
    // not bring a deleted entry back: its text must differ from what was deleted.
    const comesBack = (t, e) => !own(stored.deleted, e.id) || (!isBlank(t, e)
      && (e.savedAt || 0) > stored.deleted[e.id]
      && own(trash, e.id) && trash[e.id] !== digest(contentKey(t, e)));

    const incomingT = byId(incoming.templates);
    const storedT = byId(stored.templates);
    const alive = (t) => !(deleted[t.id] >= mtime(t));
    const templates = [];
    let same = true;
    const add = (t, sent) => {
      if (!alive(t)) { if (sent) same = false; return; }
      if (!sent || !sameTemplate(t, sent)) {
        same = false;
        t = { ...t, _mtime: Math.max(mtime(t), sent ? mtime(sent) : 0) + 1 };
      }
      templates.push(t);
    };
    for (const old of stored.templates) {
      const sent = incomingT.get(old.id);
      if (!sent) { add(old, null); continue; }
      const out = { ...(mtime(old) > mtime(sent) ? old : sent) };
      out._mtime = Math.max(mtime(old), mtime(sent));
      const se = byId(entriesOf(sent));
      const oe = byId(entriesOf(old));
      out.savedInputs = entriesOf(old).map((e) => (se.has(e.id) ? laterEntry(out, e, se.get(e.id)) : e))
        .concat(entriesOf(sent).filter((e) => !oe.has(e.id) && comesBack(out, e)));
      add(out, sent);
    }
    for (const t of incoming.templates) {
      if (storedT.has(t.id)) continue;
      add({ ...t, savedInputs: entriesOf(t).filter((e) => comesBack(t, e)) }, t);
    }
    // A template the writer deleted is gone from both, which is what it asked for.
    return { data: { schema: 1, templates, deleted: cleanDeleted(deleted, templates, now) }, same };
  }

  /** Digests of the entries this write deletes, kept while their deletion record is. */
  function nextTrash(stored, next, trash, digest) {
    const out = {};
    for (const [id, v] of Object.entries(trash || {})) if (own(next.deleted, id)) out[id] = v;
    for (const t of normalize(stored).templates) {
      for (const e of entriesOf(t)) if (own(next.deleted, e.id)) out[e.id] = digest(contentKey(t, e));
    }
    return out;
  }

  return { TOMBSTONE_TTL, joinTexts, livesOn, keepOther, merge, mergeLegacy, nextTrash, sameContent, isBlank, sameTemplate, contentKey, stable, normalize };
});
