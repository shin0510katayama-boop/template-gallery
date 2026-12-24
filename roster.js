// 名簿の取り込み。Matches the lessons read from Comiru (extension/) against today's 枠.
//
// The rules, in one place so they can be tested without a screen:
//   - only 名簿 facts are written: which 講, when, who, which subjects. Text typed into a
//     枠 and its name are never touched, and no 枠 is ever removed.
//   - a 枠 made by hand or by the PC tool is taken over when it is clearly the same
//     lesson (same name, no other candidate). If in doubt a new blank one is added.
//   - `lesson.gone` marks a 枠 whose student is no longer on the list.
//   - a 枠 the user deleted today stays deleted: its id is derived from the lesson.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./sync-merge.js"), require("./frame-vault.js"));
  else root.Roster = factory(root.SyncMerge, root.FrameVault);
})(typeof globalThis !== "undefined" ? globalThis : this, (SyncMerge, FrameVault) => {
  const TITLE = "指導報告書";
  const squash = (s) => String(s || "").normalize("NFKC").replace(/\s+/g, "");
  const surname = (s) => String(s || "").normalize("NFKC").trim().split(/\s+/)[0];
  const komaOf = (e) => { const m = /\d+/.exec(String(e.group || "").normalize("NFKC")); return m ? Number(m[0]) : null; };
  const own = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);

  /** The template the 枠 belong to, or null when that is not clear. */
  function target(templates) {
    const named = templates.filter((t) => t.title === TITLE);
    if (named.length === 1) return named[0];
    return templates.length === 1 ? templates[0] : null;
  }

  const isGone = (e) => !!(e.lesson && e.lesson.gone);
  /** Off the list and never written in: folded away, but still there. */
  const isHidden = (t, e) => isGone(e) && SyncMerge.isBlank(t, e);

  /** Is this really a list of lessons? Nothing is applied otherwise. */
  function valid(rows) {
    const seen = new Set();
    return Array.isArray(rows) && rows.every((r) => {
      const key = r && `${r.no}/${r.koma}`;
      if (!r || seen.has(key)) return false;
      seen.add(key);
      return Number.isInteger(r.koma) && r.koma > 0 && [r.no, r.name, r.start, r.end, r.grade].every((x) => typeof x === "string" && x)
        && typeof r.subjects === "string";
    });
  }

  /**
   * What today's list changes in template `t`. Changes nothing itself.
   * @returns {{entries:Object[], counts:Object, byKoma:{koma:number,comiru:number,app:number}[]}}
   */
  function plan(t, { date, rows }, deleted = {}, now = Date.now()) {
    // A text kept apart (`other`, see sync-merge.js) is not a student of its own.
    const today = t.savedInputs.filter((e) => FrameVault.dateOf(e) === date && !e.other);
    const free = new Set(today);
    const pairs = new Map();
    const waiting = () => rows.filter((r) => !pairs.has(r));
    const pair = (r, e) => { pairs.set(r, e); free.delete(e); };

    for (const sameKoma of [true, false]) {
      for (const r of waiting()) {
        const e = [...free].find((x) => x.lesson && x.lesson.no === r.no && (!sameKoma || komaOf(x) === r.koma));
        if (e) pair(r, e);
      }
    }
    // By name only when there is exactly one of each, so text never ends up under someone else.
    const byName = (fits) => {
      const list = waiting();
      const open = [...free].filter((e) => !e.lesson);
      const found = list.map((r) => [r, open.filter((e) => fits(r, e))]);
      for (const [r, es] of found) {
        if (es.length === 1 && list.filter((x) => fits(x, es[0])).length === 1) pair(r, es[0]);
      }
    };
    const here = (r, e) => komaOf(e) === null || komaOf(e) === r.koma;
    byName((r, e) => squash(r.name) === squash(e.name) && here(r, e));
    byName((r, e) => squash(r.name) === squash(e.name));
    byName((r, e) => surname(r.name) === squash(e.name) && here(r, e));

    const counts = { comiru: rows.length, same: 0, added: 0, moved: 0, returned: 0, goneBlank: 0, goneWritten: 0, extra: 0, kept: 0 };
    const app = new Map();
    for (const e of today) if (!isGone(e)) app.set(komaOf(e), (app.get(komaOf(e)) || 0) + 1);
    const next = new Map();
    for (const [r, e] of pairs) {
      const moved = komaOf(e) !== null && komaOf(e) !== r.koma;
      if (isGone(e)) counts.returned++;
      else if (moved) counts.moved++;
      else counts.same++;
      next.set(e, { ...e, group: `${r.koma}講`, lesson: lessonOf(r) });
    }
    for (const e of free) {
      if (!e.lesson) { counts.extra++; continue; }
      if (isGone(e)) continue;
      counts[SyncMerge.isBlank(t, e) ? "goneBlank" : "goneWritten"]++;
      next.set(e, { ...e, lesson: { ...e.lesson, gone: true } });
    }
    const ids = new Set(t.savedInputs.map((e) => e.id));
    const added = [];
    for (const r of waiting()) {
      const id = `lesson:${date}:${r.no}:${r.koma}`;
      if (own(deleted, id)) { counts.kept++; continue; }
      let unused = id;
      for (let n = 2; ids.has(unused); n++) unused = `${id}:${n}`;
      ids.add(unused);
      added.push({
        id: unused, name: r.name, group: `${r.koma}講`, date, savedAt: now, lesson: lessonOf(r),
        values: Object.fromEntries((t.fields || []).map((f) => [f.id, f.default || ""])),
        selections: Object.fromEntries((t.slots || []).map((s) => [s.id, s.options[0] && s.options[0].id])),
      });
    }
    counts.added = added.length;
    const comiru = new Map();
    for (const r of rows) comiru.set(r.koma, (comiru.get(r.koma) || 0) + 1);
    const byKoma = [...new Set([...comiru.keys(), ...app.keys()])].sort((a, b) => (a || 99) - (b || 99))
      .map((koma) => ({ koma, comiru: comiru.get(koma) || 0, app: app.get(koma) || 0 }));
    return { entries: [...t.savedInputs.map((e) => next.get(e) || e), ...added], counts, byKoma };
  }
  const lessonOf = ({ no, koma, start, end, grade, subjects }) => ({ no, koma, start, end, grade, subjects });

  return { target, valid, plan, isGone, isHidden };
});
