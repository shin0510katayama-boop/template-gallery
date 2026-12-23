// 報告書の決まり。What a 枠 still needs, and the text it turns into.
// Shared by the app (script tag) and tools/render-saved-inputs.mjs.
//
// How the choices start, and where a 転記済み 枠 is shown, are decided in RULES.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./sync-merge.js"));
  else root.Report = factory(root.SyncMerge);
})(typeof globalThis !== "undefined" ? globalThis : this, (SyncMerge) => {
  /** 使い勝手の決めごと。変えるときはここだけ。 */
  const RULES = {
    // 質問・印象・ポイント start on their first option (なし・可・なし). With false they start
    // unchosen and must be chosen before a 枠 counts as 記入済み; `entry.chosen` then records
    // which ones were. A written 枠 without that record counts as fully chosen.
    presetChoices: true,
    // A 転記済み 枠 stays on 今日の授業 until its day is over. With false it goes to 過去 at once.
    keepDoneToday: true,
  };

  const BRACKET_RE = /【([^【】]*)】/g;
  const FIELD_RE = /〔([^〔〕]*)〕/g;
  const name = (x) => (x.label || "").trim();
  const byLabel = (list, label) => list.find((x) => name(x) === label.trim());

  /** The option in force: the stored one, or the first when it is unset or gone. */
  const optionOf = (e, slot) => slot.options.find((o) => o.id === (e.selections || {})[slot.id]) || slot.options[0];
  const valueOf = (e, field) => (e.values || {})[field.id] ?? (field.default || "");

  function isChosen(t, e, slot) {
    if (RULES.presetChoices) return true;
    if (optionOf(e, slot) !== slot.options[0]) return true;
    return e.chosen ? !!e.chosen[slot.id] : !SyncMerge.isBlank(t, e);
  }

  /** The choice that decides whether a field is used at all: the one with the same name
   * (授業のポイント). Its field, and the heading, go when the chosen text is empty. */
  const switchOf = (t, field) => t.slots.find((s) => name(s) === name(field) && s.options.some((o) => !o.text.trim()));
  function isUsed(t, e, field) {
    const slot = switchOf(t, field);
    return !slot || (isChosen(t, e, slot) && !!optionOf(e, slot).text.trim());
  }

  /** What a field is called on screen. One that shares its name with its switch says so. */
  const titleOf = (t, field) => (switchOf(t, field) ? `${name(field).replace(/^授業の/, "")}の内容` : name(field));

  /** What to fill in, in the order of the screen: fields, then choices, then the fields a
   * choice switches on; each as the 本文 uses them. What it no longer uses is left out. */
  function parts(t) {
    const elsewhere = t.slots.flatMap((s) => s.options.map((o) => o.text)).join("\n");
    const place = (mark) => {
      const at = t.body.indexOf(mark);
      return at >= 0 ? at : elsewhere.includes(mark) ? t.body.length : -1;
    };
    return [
      ...t.slots.filter((s) => s.options.length).map((slot) => ({ slot, title: name(slot), step: 1, at: place(`【${name(slot)}】`) })),
      ...t.fields.map((field) => ({ field, title: titleOf(t, field), step: switchOf(t, field) ? 2 : 0, at: place(`〔${name(field)}〕`) })),
    ].filter((p) => p.at >= 0).sort((a, b) => a.step - b.step || a.at - b.at);
  }

  /** Names of what is still to be filled in, in order. */
  function missing(t, e) {
    return parts(t).filter((p) => (p.slot
      ? !isChosen(t, e, p.slot)
      : isUsed(t, e, p.field) && !valueOf(e, p.field).trim())).map((p) => p.title);
  }

  /** @returns {"未記入"|"入力中"|"記入済み"} */
  function status(t, e) {
    if (SyncMerge.isBlank(t, e) && !Object.values(e.chosen || {}).some(Boolean)) return "未記入";
    return missing(t, e).length ? "入力中" : "記入済み";
  }

  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  /** The finished text, from the 枠's own values and choices. */
  function text(t, e) {
    let body = t.body;
    for (const f of t.fields) {
      const slot = switchOf(t, f);
      if (!slot || optionOf(e, slot).text.trim()) continue;
      const label = escapeRe(name(f));
      body = body.replace(new RegExp(`\\n*【\\s*${label}\\s*】\\s*〔\\s*${label}\\s*〕`, "g"), "");
    }
    return body
      .replace(BRACKET_RE, (whole, label) => {
        const slot = byLabel(t.slots, label);
        return slot && slot.options.length ? optionOf(e, slot).text : whole;
      })
      .replace(/[ \t]+$/gm, "") // left over in the ひな形, not something anyone typed
      .replace(FIELD_RE, (whole, label) => {
        const field = byLabel(t.fields, label);
        if (!field) return whole;
        const slot = switchOf(t, field);
        return slot && !optionOf(e, slot).text.trim() ? "" : valueOf(e, field);
      })
      .trimEnd();
  }

  return { RULES, optionOf, valueOf, isChosen, isUsed, parts, missing, status, text };
});
