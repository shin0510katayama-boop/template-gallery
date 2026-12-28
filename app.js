// 指導報告書のアプリ。One screen at a time: 一覧 → 記入 → 完成文, plus 過去 and 設定.
// The rules for the text and for 「記入済み」 are in report.js, 過去 and 転記済み in
// frame-vault.js, the list from Comiru in roster.js, and syncing with 設定 in sync.js.
// What the 候補 may send, and how, is in suggest.js.
const STORAGE_KEY = "templateCopier.templates.v1";
const BRACKET_RE = /【([^【】]*)】/g;
const FIELD_RE = /〔([^〔〕]*)〕/g;
const LEGACY_TOKEN_RE = /\{\{slot:[a-zA-Z0-9-]+\}\}/;

/** @typedef {{id:string,label:string,text:string}} Option */
/** @typedef {{id:string,label:string,options:Option[]}} Slot */
/** @typedef {{id:string,label:string,default:string}} Field */
/** One 枠. `chosen` is explained in report.js, `other` in sync-merge.js.
 * @typedef {{id:string,name:string,group?:string,date?:string,values:Object<string,string>,selections:Object<string,string>,chosen?:Object<string,boolean>,done?:{at:number,savedAt:number},lesson?:Object,other?:string,savedAt:number}} SavedInput */
/** @typedef {{id:string,title:string,category:string,body:string,slots:Slot[],fields:Field[],savedInputs:SavedInput[],createdAt:number,updatedAt:number}} Template */

/** @type {Template[]} */
let templates = loadTemplates();

/** Choices on the open 枠 (transient). Key: `${templateId}:${slotId}` -> optionId */
const selections = new Map();

/** What is typed on the open 枠 (transient). Key: `${templateId}:${fieldId}` -> text */
const fieldValues = new Map();

/** The 枠 being written in (transient). Key: templateId -> savedInputId */
const editingSavedInput = new Map();

const UNGROUPED = "";
/** 枠 whose 授業日 is over, whatever their 講; and 転記済み ones, as Report.RULES has it. */
const PAST_GROUP = "__past__";
const isOver = (s) => (Report.RULES.keepDoneToday && FrameVault.dateOf(s) ? FrameVault.isPast(s) : FrameVault.inPast(s));
const bucketOf = (s, t) => (isOver(s) || (t && Roster.isHidden(t, s)) ? PAST_GROUP : (s.group || "").trim());

/** 枠 bucketed by 講 in natural order (4講 < 5講 < 10講), then without one, then past. */
function groupedSavedInputs(list, t) {
  const buckets = new Map();
  for (const s of list) {
    const g = bucketOf(s, t);
    if (!buckets.has(g)) buckets.set(g, []);
    buckets.get(g).push(s);
  }
  return [...buckets.entries()].sort(([a], [b]) => {
    if (a === PAST_GROUP) return 1;
    if (b === PAST_GROUP) return -1;
    if (a === UNGROUPED) return 1;
    if (b === UNGROUPED) return -1;
    return a.localeCompare(b, "ja", { numeric: true });
  });
}

function savedGroupNames(t) {
  return [...new Set(t.savedInputs.map((s) => (s.group || "").trim()).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, "ja", { numeric: true }));
}

const screenEl = document.getElementById("screen");
const settingsEl = document.getElementById("settings");
const toast = document.getElementById("toast");

const dialog = document.getElementById("template-dialog");
const form = document.getElementById("template-form");
const dialogTitle = document.getElementById("dialog-title");
const fieldId = document.getElementById("template-id");
const fieldTitle = document.getElementById("field-title");
const fieldBody = document.getElementById("field-body");
const btnMakeSlot = document.getElementById("btn-make-slot");
const slotsEditor = document.getElementById("slots-editor");
const slotsSection = document.getElementById("slots-section");
const slotsCount = document.getElementById("slots-count");
const btnMakeField = document.getElementById("btn-make-field");
const fieldsEditor = document.getElementById("fields-editor");
const fieldsSection = document.getElementById("fields-section");
const fieldsCount = document.getElementById("fields-count");
const insertExistingRow = document.getElementById("insert-existing-row");
const existingFieldSelect = document.getElementById("existing-field-select");
const btnInsertExistingField = document.getElementById("btn-insert-existing-field");
const bodyPreview = document.getElementById("body-preview");

/** Maps a slot's id to the exact `【label】` text currently written into fieldBody, so a
 * label rename or slot removal can find-and-replace the right spot precisely. */
const slotBrackets = new Map();
/** Same idea as slotBrackets, but for `〔label〕` free-input field placeholders. */
const fieldBrackets = new Map();

function loadTemplates() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return parsed.map(migrateTemplate);
  } catch {
    return [];
  }
}

// Templates have gone through a few body formats over time:
//   1. a single `content` string
//   2. a `branches` array of full-body alternatives
//   3. `body` with `{{slot:ID}}` tokens + a `slots` array (previous version of this feature)
//   4. `body` with `【label】` placeholders + a `slots` array (current)
// Fold any older shape into the current one.
function migrateTemplate(t) {
  const fields = Array.isArray(t.fields) ? t.fields : [];
  // Older saves recorded only field values in a snapshot; add an empty branch-selections
  // map to any that predate that.
  const savedInputs = (Array.isArray(t.savedInputs) ? t.savedInputs : []).map((s) => ({
    ...s,
    selections: s.selections && typeof s.selections === "object" ? s.selections : {},
  }));

  if (typeof t.body === "string" && Array.isArray(t.slots)) {
    const withFields = { ...t, fields, savedInputs };
    return LEGACY_TOKEN_RE.test(t.body) ? convertLegacyTokens(t.body, t.slots, withFields) : withFields;
  }

  if (Array.isArray(t.branches)) {
    if (t.branches.length <= 1) {
      return { ...t, body: t.branches[0]?.content ?? "", slots: [], fields, savedInputs };
    }
    const label = "パターン";
    return {
      ...t,
      body: `【${label}】`,
      slots: [{
        id: uid(),
        label,
        options: t.branches.map((b) => ({ id: b.id || uid(), label: b.label || "", text: b.content })),
      }],
      fields,
      savedInputs,
    };
  }

  return { ...t, body: t.content ?? "", slots: [], fields, savedInputs };
}

function convertLegacyTokens(body, slots, t) {
  const used = new Set();
  let newBody = body;
  const newSlots = slots.map((s, i) => {
    const desired = (s.label || "").trim() || `分岐${i + 1}`;
    let label = desired;
    let n = 2;
    while (used.has(label)) { label = `${desired} (${n})`; n++; }
    used.add(label);
    newBody = newBody.split(`{{slot:${s.id}}}`).join(`【${label}】`);
    return { ...s, label };
  });
  return { ...t, body: newBody, slots: newSlots };
}

function saveTemplates() {
  // sync.js loads after this file, so it may not exist yet during startup.
  if (typeof TemplateSync !== "undefined") TemplateSync.stamp();
  localStorage.setItem(STORAGE_KEY, JSON.stringify(templates));
  if (typeof TemplateSync !== "undefined") TemplateSync.afterSave();
}

function uid() {
  return crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2);
}

let toastTimer = null;
function showToast(message) {
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 2200);
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}
function escapeAttr(str) { return escapeHtml(str); }

/** Grow a textarea to fit its content instead of showing a scrollbar.
 * Everything here is border-box, so the height has to include the borders too —
 * otherwise the content is a couple of pixels too tall for its own box and the
 * textarea silently becomes a scroll container that swallows page scrolls. */
function autoGrowTextarea(el) {
  el.style.height = "auto";
  const borders = el.offsetHeight - el.clientHeight;
  el.style.height = `${el.scrollHeight + borders}px`;
}


/** Order slots / fields the way they actually appear in the body text, so the
 * editor blocks read top-to-bottom in the same order as the
 * sentence they belong to. Anything whose placeholder is no longer in the body
 * (a stale entry, or a label that is still blank) sinks to the end, keeping its
 * previous relative position. */
function sortByBodyOrder(items, body, bracketOf) {
  const LAST = Number.MAX_SAFE_INTEGER;
  return items
    .map((item, i) => {
      const bracket = bracketOf(item, i);
      const pos = bracket ? body.indexOf(bracket) : -1;
      return { item, i, pos: pos === -1 ? LAST : pos };
    })
    .sort((a, b) => (a.pos - b.pos) || (a.i - b.i))
    .map((x) => x.item);
}

function selectedOptionId(templateId, slot) {
  const key = `${templateId}:${slot.id}`;
  const chosen = selections.get(key);
  return slot.options.some((o) => o.id === chosen) ? chosen : slot.options[0]?.id;
}

/** Snapshot the currently-typed field values and chosen branch options for a template. */
function captureCurrentState(t) {
  const values = {};
  t.fields.forEach((f) => {
    values[f.id] = fieldValues.has(`${t.id}:${f.id}`) ? fieldValues.get(`${t.id}:${f.id}`) : f.default;
  });
  const branchSelections = {};
  t.slots.forEach((s) => {
    branchSelections[s.id] = selectedOptionId(t.id, s);
  });
  return { values, selections: branchSelections };
}

/** The saved input this template is currently being edited against, or null. */
function activeSavedInput(t) {
  const savedId = editingSavedInput.get(t.id);
  if (!savedId) return null;
  const snap = t.savedInputs.find((s) => s.id === savedId);
  if (!snap) {
    editingSavedInput.delete(t.id);
    return null;
  }
  return snap;
}

/** Text from another device that is in the 枠 but not on screen yet: it came while a field
 * had the focus, and the field still shows the older one. Key as in fieldValues.
 * In an `other` 枠 `now` can include what was typed here since; `held` is then the part
 * that came from elsewhere.
 * @type {Map<string,{shown:string,now:string,held?:string}>} */
const unseen = new Map();

/** Call when `snap` has just been synced and the screen is left as it is, before applySavedInput. */
function noteUnseen(t, snap) {
  for (const f of t.fields) {
    const key = `${t.id}:${f.id}`;
    const now = snap.values[f.id] ?? (f.default || "");
    const before = unseen.get(key);
    if (before && before.held !== undefined && before.now === now && fieldValues.get(key) === now) continue;
    // Not touched since the last arrival: still showing what it did then.
    const shown = before && fieldValues.get(key) === before.now ? before.shown : fieldValues.get(key);
    if (shown !== undefined && shown !== now) unseen.set(key, { shown, now });
    else unseen.delete(key);
  }
}

/** Emptying a field removes the older text it shows, never the newer one nobody here has
 * seen. Writing on from the older text replaces the newer one, which is then kept apart; or,
 * in a 枠 that is itself what was kept apart, below what is typed. */
function keepUnseen(t, snap) {
  const lost = {};
  for (const f of t.fields) {
    const key = `${t.id}:${f.id}`;
    const text = unseen.get(key);
    const typed = fieldValues.get(key);
    if (!text || typed === text.now) continue;
    if (snap.other && typed !== text.shown) {
      const held = text.held ?? text.now;
      const now = SyncMerge.joinTexts(typed, held);
      unseen.set(key, { shown: typed, now, held });
      fieldValues.set(key, now);
      continue;
    }
    if (typed === "" || typed === text.shown) { fieldValues.set(key, text.now); continue; }
    if (text.now.trim() && !SyncMerge.livesOn(text.now, typed, text.shown)) lost[f.id] = text.now;
    unseen.delete(key);
  }
  const deletedAt = typeof TemplateSync !== "undefined" ? TemplateSync.state.deleted[`${snap.id}:other`] : 0;
  t.savedInputs = SyncMerge.keepOther(t, t.savedInputs, snap, lost, snap.selections, deletedAt);
}

/** Write what is on screen into the 枠 being edited. `picked` is the choice just tapped, if any. */
function persistActiveSavedInput(t, picked) {
  const snap = activeSavedInput(t);
  if (!snap) return null;
  keepUnseen(t, snap);
  const { values, selections: branchSelections } = captureCurrentState(t);
  const decided = !!picked && !Report.isChosen(t, snap, picked);
  // Opening or leaving an entry is not an edit: it must not count as newer.
  if (!decided && SyncMerge.sameContent(t, snap, { values, selections: branchSelections })) return snap;
  // From the first letter on, choices not made yet have to stay recognisable as such.
  if (!Report.RULES.presetChoices && !snap.chosen && SyncMerge.isBlank(t, snap)) snap.chosen = {};
  if (picked && snap.chosen) snap.chosen = { ...snap.chosen, [picked.id]: true };
  snap.values = values;
  snap.selections = branchSelections;
  // Always later than before, even if another device's clock was ahead.
  snap.savedAt = Math.max(Date.now(), (snap.savedAt || 0) + 1);
  saveTemplates();
  return snap;
}

/** Drop everything typed / chosen on screen, so it falls back to the template's defaults. */
function clearLiveInputs(t) {
  t.fields.forEach((f) => fieldValues.delete(`${t.id}:${f.id}`));
  t.slots.forEach((s) => selections.delete(`${t.id}:${s.id}`));
}

/** Load a saved input's values and branch choices onto the screen. */
function applySavedInput(t, snap) {
  t.fields.forEach((f) => {
    const v = snap.values[f.id];
    fieldValues.set(`${t.id}:${f.id}`, v !== undefined ? v : (f.default || ""));
  });
  t.slots.forEach((s) => {
    const optId = (snap.selections || {})[s.id];
    if (optId) selections.set(`${t.id}:${s.id}`, optId);
    else selections.delete(`${t.id}:${s.id}`);
  });
}

// ---- 画面 ----

// Typing should not hit localStorage on every keystroke, so it is written back on a short
// debounce (and flushed on blur/unload).
let autoSaveTimer = null;
let autoSavePendingId = null;

function cancelAutoSave() {
  if (autoSaveTimer) clearTimeout(autoSaveTimer);
  autoSaveTimer = null;
  autoSavePendingId = null;
}

function flushAutoSave() {
  if (!autoSavePendingId) return;
  const t = templates.find((x) => x.id === autoSavePendingId);
  cancelAutoSave();
  if (t) persistActiveSavedInput(t);
}

function scheduleAutoSave(t) {
  if (autoSaveTimer) clearTimeout(autoSaveTimer);
  autoSavePendingId = t.id;
  autoSaveTimer = setTimeout(flushAutoSave, 400);
}

/** Replace every 【label】 placeholder in a body with an option's text, picked per-slot by `pickOption`. */
function resolveWithSlots(bodyStr, slotsArr, pickOption) {
  return bodyStr.replace(BRACKET_RE, (match, label) => {
    const slot = slotsArr.find((s) => (s.label || "").trim() === label.trim());
    if (!slot || slot.options.length === 0) return match;
    const opt = pickOption(slot);
    return opt ? opt.text : match;
  });
}

/** Where we are. Kept in the browser's history, so the phone's own back gesture works
 * and a reload stays on the 枠 being written. */
let view = history.state?.screen || { name: "list" };

/** The ひな形 every 枠 here belongs to. Reading Comiru is stricter (Roster.target); the
 * screen must not go empty because a second one exists. */
function reportTemplate() {
  return Roster.target(templates)
    || [...templates].sort((a, b) => (b.title === "指導報告書") - (a.title === "指導報告書") || b.savedInputs.length - a.savedInputs.length)[0]
    || null;
}
const currentEntry = (t) => (t && t.savedInputs.find((s) => s.id === view.id)) || null;

function go(name, id) {
  leaveInput();
  const next = { name, ...(id ? { id } : {}), from: view.name, depth: (view.depth || 0) + 1 };
  history.replaceState({ screen: { ...view, y: window.scrollY } }, "");
  history.pushState({ screen: next }, "");
  show(next);
  window.scrollTo(0, 0);
}
/** Back to where this screen was opened from; to 一覧 when it was not opened from here. */
function goBack() {
  leaveInput();
  if (view.depth) { history.back(); return; }
  const next = { name: view.name === "text" ? "entry" : "list", ...(view.name === "text" ? { id: view.id } : {}) };
  history.replaceState({ screen: next }, "");
  show(next);
}
function show(next) {
  view = next;
  const t = reportTemplate();
  if (t) openEntry(t);
  render();
}
window.addEventListener("popstate", (e) => {
  leaveInput();
  const next = e.state?.screen || { name: "list" };
  show(next);
  window.scrollTo(0, next.y || 0);
});

/** Finish with whatever is being typed: written down, and out of the way of syncing. */
function leaveInput() {
  flushAutoSave();
  const el = document.activeElement;
  if (el && el !== document.body && !el.closest("dialog")) el.blur();
}

/** Make the 枠 on screen the one that typing goes into, and no other. */
function openEntry(t) {
  const snap = view.name === "entry" ? currentEntry(t) : null;
  if (editingSavedInput.get(t.id) === (snap ? snap.id : undefined)) return;
  editingSavedInput.delete(t.id);
  clearLiveInputs(t);
  closeIdeas();
  if (!snap) return;
  applySavedInput(t, snap);
  editingSavedInput.set(t.id, snap.id);
  if (ideaFields(t)) pcLink.prepare();
}

const WEEK = "日月火水木金土";
function dayLabel(day) {
  const [y, m, d] = day.split("-").map(Number);
  return `${m}月${d}日（${WEEK[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]}）`;
}
const komaLabel = (s) => (s.group || "").trim();
const timeLabel = (l) => (l && l.start && l.end ? `${l.start} – ${l.end}` : "");

/** Line icons, drawn on a 24px grid. */
const ICONS = {
  back: "m15 18-6-6 6-6", next: "m9 18 6-6-6-6", check: "M20 6 9 17l-5-5", go: "M5 12h14m-7-7 7 7-7 7",
  plus: "M5 12h14M12 5v14", up: "m18 15-6-6-6 6", down: "m6 9 6 6 6-6",
  history: "M3 4v6h6M3.5 9A9 9 0 1 1 4 16M12 7v5l3.5 2.5",
  copy: "M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2zM4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2",
};
const icon = (name) => `<svg class="icon is-${name}" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[name]}"/></svg>`;

/** ＊予習＊ is shown as 予習. */
const optionName = (o, i) => (o.label.trim() || `選択肢${i + 1}`).replace(/^[＊*]+|[＊*]+$/g, "");

// ---- 一覧と過去 ----
/** One 枠 as a row. `mark` is its state; `due` when something is left to do. */
function rowHtml(s, mark, due) {
  const subjects = s.lesson?.subjects || "";
  const sign = due ? `<i class="dot"></i>` : mark === "未記入" ? "" : icon("check");
  return `<button type="button" class="row" data-open="${escapeAttr(s.id)}">
    <span class="row-main"><span class="row-name">${escapeHtml(s.name)}</span>${subjects ? `<span class="row-about">${escapeHtml(subjects)}</span>` : ""}
      ${Roster.isGone(s) ? `<span class="row-gone">担当から外れました</span>` : ""}</span>
    <span class="mark${due ? " is-due" : ""}"><span class="sign">${sign}</span>${mark.replace("済み", "済")}</span>${icon("next")}
  </button>`;
}
function komaHtml(group, items, row) {
  const at = items.map((s) => s.lesson).find((l) => timeLabel(l));
  return `<section class="koma"${at ? ` data-from="${escapeAttr(at.start)}" data-to="${escapeAttr(at.end)}"` : ""}>
    <div class="koma-head"><h3>${escapeHtml(group)}</h3>${at ? `<p>${escapeHtml(timeLabel(at))}</p>` : ""}</div>
    <div class="koma-rows">${items.map(row).join("")}</div>
  </section>`;
}
/** A day's table: its heading, the column names and one block per 講. */
function dayHtml(label, about, groups, row) {
  return `<section class="day"><header class="day-head"><h2>${label}</h2>${about ? `<p>${about}</p>` : ""}</header>
    ${groups.length ? `<div class="columns" aria-hidden="true"><span>講・時間</span><span>生徒</span><span>報告書</span></div>` : ""}
    ${groups.map(([g, list]) => komaHtml(g, list, row)).join("")}</section>`;
}
/** The 講 going on now, on today's table only. */
function markNow() {
  const now = new Date(Date.now() + 9 * 3600e3).toISOString().slice(11, 16);
  for (const el of screenEl.querySelectorAll(".is-today .koma")) {
    const { from = "", to = "" } = el.dataset;
    el.classList.toggle("is-now", !!from && from.padStart(5, "0") <= now && now <= to.padStart(5, "0"));
  }
}
setInterval(() => { if (view.name === "list") markNow(); }, 20e3);

function listHtml(t) {
  const today = FrameVault.today();
  const byDay = new Map([[today, []]]);
  const past = [];
  for (const s of t ? t.savedInputs : []) {
    if (bucketOf(s, t) === PAST_GROUP) { past.push(s); continue; }
    const day = FrameVault.dateOf(s) || "";
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(s);
  }
  // Everyone on today's list counts, also those already transcribed; not a second text of someone.
  const all = (t ? t.savedInputs : []).filter((s) => FrameVault.dateOf(s) === today && !Roster.isGone(s) && !s.other);
  const written = all.filter((s) => FrameVault.isDone(s) || Report.status(t, s) === "記入済み").length;
  const left = past.filter((s) => !s.other && !FrameVault.isDone(s) && !SyncMerge.isBlank(t, s)).length;
  const row = (s) => { const mark = FrameVault.isDone(s) ? "転記済み" : Report.status(t, s); return rowHtml(s, mark, !/済み$/.test(mark)); };
  const none = !t ? "まだひな形がありません。設定で同期するか、書き出したファイルを読み込んでください。"
    : byDay.get(today).length ? "" : all.length ? "今日の枠はすべて転記済みです。" : "今日の枠はまだありません。";
  // Today first, then days to come, and last the ones from before 枠 had a day.
  const days = [...byDay].sort(([a], [b]) => (a === "") - (b === "") || a.localeCompare(b));
  return `
    <header class="top"><h1>今日の授業</h1><button type="button" data-go="past">${icon("history")}過去の分</button></header>
    ${days.map(([day, items]) => `<div${day === today ? ` class="is-today"` : ""}>${dayHtml(day ? dayLabel(day) : "日付不明", day === today && all.length ? `記入済　${written} / ${all.length}` : "", groupedSavedInputs(items, t), row)}
      ${day === today && none ? `<p class="empty">${none}</p>` : ""}</div>`).join("")}
    <nav class="links">
      ${left ? `<button type="button" class="link is-due" data-go="past"><i class="dot"></i>過去の分に未転記が${left}件</button>` : ""}
      ${t ? `<button type="button" class="link" data-act="add">枠を足す</button>` : ""}
      <button type="button" class="link" data-go="settings">設定</button>
    </nav>`;
}

/** Old 枠 are only cleared away in the encrypted storage. */
const expires = () => typeof TemplateSync !== "undefined" && !!TemplateSync.state.secret && TemplateSync.state.mode === "vault";

function pastHtml(t) {
  const past = (t ? t.savedInputs : []).filter((s) => bucketOf(s, t) === PAST_GROUP);
  const days = new Map();
  for (const s of past) {
    const day = FrameVault.dateOf(s) || "";
    if (!days.has(day)) days.set(day, []);
    days.get(day).push(s);
  }
  const row = (s) => {
    const due = !FrameVault.isDone(s) && !SyncMerge.isBlank(t, s);
    return rowHtml(s, FrameVault.isDone(s) ? "転記済み" : due ? "未転記" : "未記入", due);
  };
  const byKoma = (items) => {
    const groups = new Map();
    for (const s of items) groups.set(komaLabel(s), [...(groups.get(komaLabel(s)) || []), s]);
    return [...groups].sort(([a], [b]) => (a === "") - (b === "") || a.localeCompare(b, "ja", { numeric: true }));
  };
  return `
    ${headHtml("一覧", "過去の分")}
    ${past.length ? "" : `<p class="empty">まだありません。</p>`}
    ${[...days].sort(([a], [b]) => b.localeCompare(a)).map(([day, items]) => dayHtml(day ? dayLabel(day) : "日付不明", "", byKoma(items), row)).join("")}
    <p class="note">${expires() ? `転記済みの枠と空の枠は、授業日から${FrameVault.KEEP_DAYS}日で消えます。書いてあって転記していない枠は消えません。` : "ここにある枠は、自動では消えません。"}</p>`;
}

function headHtml(back, title, right = "") {
  return `<header class="head">
    <button type="button" data-act="back">${icon("back")}${back}</button>
    <h1>${title}</h1>
    <span>${escapeHtml(right)}</span>
  </header>`;
}
/** Whose report this is, under the header of 記入 and 完成文. */
function personHtml(s) {
  const notes = [FrameVault.isPast(s) ? dayLabel(FrameVault.dateOf(s)) : "", FrameVault.isDone(s) ? "転記済み" : "", Roster.isGone(s) ? "担当から外れました" : ""].filter(Boolean);
  return `<div class="person"><h2>${escapeHtml(s.name)}</h2><span>${escapeHtml(s.lesson?.subjects || "")}</span><time>${escapeHtml(timeLabel(s.lesson))}</time>
    ${notes.length ? `<p>${notes.join("　")}</p>` : ""}</div>`;
}
/** sync.js loads after this file, so there is nothing to say on the very first draw. */
const syncText = () => (typeof syncLabel === "function" ? syncLabel() : "");

// ---- 記入 ----
/** What an empty field says; a field not listed here says nothing. */
const HINTS = { 教材: "教材名", 単元: "単元名", 内容: "取り組んだこと", 今後の課題: "次に意識すること", ポイントの内容: "伝えたこと" };

function entryHtml(t, s) {
  const rows = Report.parts(t).map((p) => {
    const title = escapeHtml(p.title);
    if (p.slot) {
      return `<div class="choice" role="radiogroup" aria-label="${title}"><span class="label">${title}</span>
        <div class="options">${p.slot.options.map((o, i) => `<button type="button" role="radio" class="option" data-slot="${escapeAttr(p.slot.id)}" data-option="${escapeAttr(o.id)}"><span>${escapeHtml(optionName(o, i))}</span></button>`).join("")}</div></div>`;
    }
    const f = p.field;
    const value = fieldValues.get(`${t.id}:${f.id}`) ?? Report.valueOf(s, f);
    // The placeholder is also what lets field.css tell an empty field from a filled one.
    const area = `<textarea class="fill" rows="1" data-field="${escapeAttr(f.id)}" placeholder="${escapeAttr(HINTS[p.title] || " ")}"`;
    if (ideaFields(t)?.next === f) {
      return `<div class="field has-ideas" data-for="${escapeAttr(f.id)}"><label class="label" for="idea-field">${title}</label>
      ${area} id="idea-field">${escapeHtml(value)}</textarea><div class="idea-side"></div><div class="ideas" role="status"></div></div>`;
    }
    return `<label class="field" data-for="${escapeAttr(f.id)}"><span class="label">${title}</span>
      ${area}>${escapeHtml(value)}</textarea></label>`;
  }).join("");
  return `
    ${headHtml(view.from === "past" ? "過去の分" : "一覧", "指導報告書", komaLabel(s))}
    ${personHtml(s)}
    <div class="sheet">${rows}</div>
    <footer class="foot">
      <button type="button" class="big" data-go="text" id="btn-text">完成文を見る${icon("go")}</button>
      <p class="under"><button type="button" class="link" data-act="edit">名前・講を直す</button><span><span id="entry-status"></span><span class="sync-label"></span></span></p>
    </footer>`;
}
/** Bring choices, 状態 and what they switch on up to date without touching the fields,
 * so neither the caret nor the phone's keyboard goes away. */
function refreshEntry(t) {
  const s = currentEntry(t);
  if (!s || view.name !== "entry") return;
  const live = { ...s, ...captureCurrentState(t) };
  if (!Report.RULES.presetChoices && !s.chosen && SyncMerge.isBlank(t, s)) live.chosen = {};
  for (const b of screenEl.querySelectorAll(".option")) {
    const slot = t.slots.find((x) => x.id === b.dataset.slot);
    b.setAttribute("aria-checked", String(Report.isChosen(t, live, slot) && Report.optionOf(live, slot).id === b.dataset.option));
  }
  for (const row of screenEl.querySelectorAll(".field")) {
    row.hidden = !Report.isUsed(t, live, t.fields.find((f) => f.id === row.dataset.for));
  }
  const status = Report.status(t, live);
  document.getElementById("entry-status").textContent = status;
  document.getElementById("btn-text").classList.toggle("is-unready", status !== "記入済み");
  screenEl.querySelector(".sync-label").textContent = syncText();
  refreshIdeas(t);
}

// ---- 今後の課題の候補 ----
// Only on a device connected to the PC (設定). Whatever happens here, the fields, saving and
// syncing go on as if it were not there: a sentence gets in only when its row is tapped.
const pcLink = Suggest.client({ storage: localStorage, fetch: (...a) => fetch(...a) });
/** What is open under the field. `phase`: "" | wait | list | missing | name | an error code.
 * `undo` is there from a tap on a row until the text is changed. */
let ideas = { phase: "" };
let ideaCall = null;

function ideaFields(t) {
  const by = (label) => t.fields.find((f) => f.label.trim() === label);
  const found = { material: by("教材"), unit: by("単元"), next: by("今後の課題") };
  return pcLink.linked && found.material && found.unit && found.next ? found : null;
}
const typed = (t, f) => fieldValues.get(`${t.id}:${f.id}`) ?? "";
const ideaSource = (t, f) => Suggest.payload(typed(t, f.material), typed(t, f.unit));

function closeIdeas() {
  if (ideaCall) ideaCall.abort();
  ideaCall = null;
  ideas = { phase: "" };
}

const IDEA_ERRORS = {
  unreachable: ["PCにつながりません。手で書けます。", "もう一度", "ask"],
  failed: ["候補を作れませんでした。手で書けます。", "もう一度", "ask"],
  too_fast: ["続けては作れません。1分ほど待ってください。", "もう一度", "ask"],
  day_limit: ["今日の分は使い切りました。手で書けます。"],
  no_examples: ["PCに手本のファイルがありません。手で書けます。"],
  wrong_key: ["PCとつなぎ直してください。手で書けます。", "設定", "settings"],
  too_long: [`教材か単元が長すぎます（${Suggest.MAX}字まで）。`, "教材を直す", "material"],
};
/** The line under the field: what it says, the button, what the button does. */
function ideaLine(source) {
  if (ideas.phase === "missing") {
    const none = [["material", "教材"], ["unit", "単元"]].filter(([k]) => !source[k]);
    return [`先に${none.map(([, x]) => x).join("と")}を入力してください。`, `${none[0][1]}を入力`, none[0][0]];
  }
  if (ideas.phase === "name") {
    const [hit] = ideas.hits;
    const where = hit.where === "material" ? "教材" : "単元";
    return hit.whole ? [`${where}に生徒の名前があるので、送りません。`, `${where}を直す`, hit.where]
      : [`${where}の「${hit.text}」は生徒の名前と同じです。名前なら${where}を直してください。`, "名前ではない", "allow"];
  }
  return IDEA_ERRORS[ideas.phase] || IDEA_ERRORS.failed;
}

/** Draw the button beside the field and what is under it, leaving the field itself alone. */
function refreshIdeas(t) {
  const box = screenEl.querySelector(".has-ideas");
  const f = ideaFields(t);
  if (!box || !f) return;
  const source = ideaSource(t, f);
  const now = typed(t, f.next);
  if (ideas.undo && ideas.undo.after !== now) ideas = { phase: "" };
  // Made for another 教材 or 単元: no longer of use.
  const stale = ideas.source && (ideas.source.material !== source.material || ideas.source.unit !== source.unit);
  if (stale && !(ideas.phase === "missing" && !(source.material && source.unit))) closeIdeas();
  const { phase, undo } = ideas;
  const side = undo ? `<button type="button" class="idea-undo" data-idea="undo">元に戻す</button>`
    : `<button type="button" class="idea-open" data-idea="toggle" aria-expanded="${!!phase}"><span>候補</span>${icon(phase ? "up" : "down")}</button>`;
  let under = "";
  if (phase === "wait") under = `<p class="idea-line"><i class="spin"></i><span class="is-quiet">Gemini が候補を作成中…</span></p>`;
  else if (phase === "list") {
    const more = now.trim() ? `<small>末尾に追加</small>` : icon("plus");
    under = `<div class="idea-list">${ideas.list.map((x, i) => `<button type="button" data-idea="pick" data-n="${i}"><span>${escapeHtml(x)}</span>${more}</button>`).join("")}</div>`;
  } else if (phase) {
    const [says, verb, does] = ideaLine(source);
    under = `<p class="idea-line"><span>${escapeHtml(says)}</span>${verb ? `<button type="button" data-idea="${does}">${escapeHtml(verb)}</button>` : ""}</p>`;
  }
  box.classList.toggle("is-open", !!phase);
  box.classList.toggle("is-used", !!undo);
  for (const [el, html] of [[box.querySelector(".idea-side"), side], [box.querySelector(".ideas"), under]]) {
    if (el.drawn !== html) { el.innerHTML = html; el.drawn = html; }
  }
}

async function askIdeas(t) {
  const f = ideaFields(t);
  closeIdeas();
  const source = ideaSource(t, f);
  if (!source.material || !source.unit) { ideas = { phase: "missing", source }; refreshIdeas(t); return; }
  const call = new AbortController();
  ideaCall = call;
  ideas = { phase: "wait", source };
  refreshIdeas(t);
  let next;
  try {
    const names = templates.flatMap((x) => x.savedInputs.map((s) => s.name));
    next = { phase: "list", list: await pcLink.ask({ ...source, names, signal: call.signal }) };
  } catch (e) {
    next = { phase: e.code || "failed", hits: e.hits };
  }
  // Closed, changed or on to another 枠 in the meantime.
  if (ideaCall !== call) return;
  ideaCall = null;
  ideas = { ...next, source };
  const shown = reportTemplate();
  if (shown && view.name === "entry") refreshIdeas(shown);
}

/** The same as typing it, except that the field is not focused: no keyboard comes up. */
function putNext(t, text) {
  const f = ideaFields(t).next;
  const el = document.getElementById("idea-field");
  el.value = text;
  fieldValues.set(`${t.id}:${f.id}`, text);
  cancelAutoSave();
  persistActiveSavedInput(t);
  autoGrowTextarea(el);
}

function onIdea(t, b) {
  const f = ideaFields(t);
  if (!f) return;
  const does = b.dataset.idea;
  if (does === "ask" || (does === "toggle" && !ideas.phase)) { askIdeas(t); return; }
  if (does === "settings") { go("settings"); return; }
  if (does === "material" || does === "unit") {
    screenEl.querySelector(`[data-field="${CSS.escape(f[does].id)}"]`).focus();
    return;
  }
  if (does === "toggle") closeIdeas();
  else if (does === "allow") { pcLink.allow(ideas.hits); askIdeas(t); return; } else if (does === "pick") {
    const before = typed(t, f.next);
    const after = Suggest.append(before, ideas.list[Number(b.dataset.n)]);
    ideas = { phase: "", undo: { before, after } };
    putNext(t, after);
  } else if (does === "undo") {
    const { before } = ideas.undo;
    ideas = { phase: "" };
    putNext(t, before);
  }
  refreshEntry(t);
}

// ---- 完成文 ----
function textHtml(t, s) {
  const text = Report.text(t, s);
  const missing = Report.missing(t, s);
  return `
    ${headHtml("修正", "完成文", komaLabel(s))}
    ${personHtml(s)}
    <p class="text-head"><span>報告書本文</span><span>${[...text.replace(/\n/g, "")].length} 字</span></p>
    ${missing.length ? `<p class="missing"><i class="dot"></i>まだの欄：${escapeHtml(missing.join("、"))}</p>` : ""}
    <div class="text">${escapeHtml(text)}</div>
    <footer class="foot is-fixed">
      <button type="button" class="big" data-act="copy">${icon("copy")}全文をコピー</button>
      <button type="button" class="big is-second" data-act="done">${FrameVault.isDone(s) ? "転記済みを外す" : "転記済みにする"}</button>
    </footer>`;
}

let shownDay = "";
function render() {
  const t = reportTemplate();
  const s = currentEntry(t);
  if ((view.name === "entry" || view.name === "text") && !s) {
    // Deleted here or on another device.
    if (t) { editingSavedInput.delete(t.id); clearLiveInputs(t); }
    view = { name: "list", depth: view.depth };
    history.replaceState({ screen: view }, "");
  }
  // After a reload, or when the 枠 has only just arrived.
  if (t) openEntry(t);
  unseen.clear();
  shownDay = FrameVault.today();
  document.body.dataset.screen = view.name;
  settingsEl.hidden = view.name !== "settings";
  screenEl.hidden = view.name === "settings";
  if (view.name === "settings") { refreshSettings(); return; }
  const y = window.scrollY;
  screenEl.innerHTML = view.name === "entry" ? entryHtml(t, s)
    : view.name === "text" ? textHtml(t, s)
      : view.name === "past" ? pastHtml(t) : listHtml(t);
  if (view.name === "entry") {
    refreshEntry(t);
    screenEl.querySelectorAll(".fill").forEach(autoGrowTextarea);
  }
  if (view.name === "list") markNow();
  if (window.scrollY !== y) window.scrollTo(0, y);
}

screenEl.addEventListener("click", async (e) => {
  const b = e.target.closest("button");
  const t = reportTemplate();
  if (!b) return;
  if (b.dataset.open) { go("entry", b.dataset.open); return; }
  if (b.dataset.go) { go(b.dataset.go, b.dataset.go === "text" ? view.id : undefined); return; }
  if (b.dataset.act === "back") { goBack(); return; }
  if (!t) return;
  if (b.dataset.act === "add") { openSavedInputDialog(null); return; }
  const s = currentEntry(t);
  if (!s) return;
  if (b.dataset.idea) { onIdea(t, b); return; }
  if (b.dataset.slot) {
    const slot = t.slots.find((x) => x.id === b.dataset.slot);
    selections.set(`${t.id}:${slot.id}`, b.dataset.option);
    cancelAutoSave();
    persistActiveSavedInput(t, slot);
    refreshEntry(t);
    screenEl.querySelectorAll(".field:not([hidden]) .fill").forEach(autoGrowTextarea);
  } else if (b.dataset.act === "edit") {
    leaveInput();
    openSavedInputDialog(s);
  } else if (b.dataset.act === "copy") {
    try {
      await navigator.clipboard.writeText(Report.text(t, s));
      showToast("コピーしました");
    } catch {
      showToast("コピーできませんでした");
    }
  } else if (b.dataset.act === "done") {
    const undo = FrameVault.isDone(s);
    if (undo) delete s.done;
    else Object.assign(s, FrameVault.markDone(s));
    saveTemplates();
    render();
    showToast(undo ? "転記済みを外しました" : "転記済みにしました");
  }
});

// Typing must not redraw the screen (that would drop the caret mid-word).
screenEl.addEventListener("input", (e) => {
  const el = e.target;
  const t = reportTemplate();
  if (!t || !el.dataset.field) return;
  autoGrowTextarea(el);
  keepInSight();
  fieldValues.set(`${t.id}:${el.dataset.field}`, el.value);
  scheduleAutoSave(t);
  refreshEntry(t);
});
/** 教材・単元・内容 sit inside a sentence, where a line break would only do harm. */
function isOneLine(el) {
  const t = reportTemplate();
  const at = t.body.indexOf(`〔${t.fields.find((f) => f.id === el.dataset.field).label.trim()}〕`);
  return at > 0 && t.body[at - 1] !== "\n";
}
// Enter goes on to the next field, except where text is written at length.
screenEl.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.isComposing || e.keyCode === 229 || !e.target.dataset.field || !isOneLine(e.target)) return;
  e.preventDefault();
  const fields = [...screenEl.querySelectorAll(".field:not([hidden]) .fill")];
  fields[fields.indexOf(e.target) + 1]?.focus();
});
/** Keep the field being written in above the phone's keyboard, also while it grows. The
 * page itself does not get shorter when the keyboard opens, so room is added below. */
function keepInSight() {
  const seen = window.visualViewport;
  const el = document.activeElement;
  const typing = !!el && !!el.dataset?.field && screenEl.contains(el);
  const hidden = seen && seen.scale < 1.05 ? window.innerHeight - seen.height : 0;
  document.body.style.paddingBottom = typing && hidden > 100 ? `${hidden}px` : "";
  if (!typing) return;
  const box = el.getBoundingClientRect();
  const top = seen ? seen.offsetTop : 0;
  const bottom = top + (seen ? seen.height : window.innerHeight) - 16;
  // Taller than the space left: follow the end while writing there, else leave it to the phone.
  if (box.bottom > bottom && (box.height < bottom - top - 16 || el.selectionEnd === el.value.length)) window.scrollBy(0, box.bottom - bottom);
  else if (box.top < top + 16 && box.height < bottom - top - 16) window.scrollBy(0, box.top - top - 16);
}
window.visualViewport?.addEventListener("resize", keepInSight);
screenEl.addEventListener("focusin", () => requestAnimationFrame(keepInSight));
screenEl.addEventListener("focusout", () => requestAnimationFrame(keepInSight));

// Do not leave a half-typed edit unwritten when focus leaves the field or the page goes away.
screenEl.addEventListener("focusout", () => flushAutoSave());
window.addEventListener("beforeunload", flushAutoSave);
window.addEventListener("pagehide", flushAutoSave);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") { flushAutoSave(); return; }
  // Left open overnight: yesterday's 枠 belong in 過去 now.
  if (shownDay !== FrameVault.today() && view.name === "list") render();
});

// ---- ひな形の文面を直す ----

function renderOptionRow(option, i) {
  const row = document.createElement("div");
  row.className = "slot-option-row";
  row.dataset.optionId = option.id;
  row.innerHTML = `
    <input type="text" class="fill option-label" placeholder="選択肢${i + 1}" value="${escapeAttr(option.label)}" />
    <input type="text" class="fill option-text" placeholder="テキスト" value="${escapeAttr(option.text)}" />
    <button type="button" class="btn-remove-option" title="この選択肢を削除">×</button>
  `;
  return row;
}

function renderSlotBlock(slot) {
  const block = document.createElement("div");
  block.className = "slot-block";
  block.dataset.slotId = slot.id;

  const head = document.createElement("div");
  head.className = "slot-block-head";
  head.innerHTML = `
    <span class="block-order" title="本文に出てくる順番"></span>
    <input type="text" class="fill slot-label" placeholder="分岐名 (例: 相手)" value="${escapeAttr(slot.label)}" />
    <button type="button" class="btn-remove-slot" title="この分岐を解除して本文に戻す">解除</button>
  `;
  block.appendChild(head);

  const caption = document.createElement("div");
  caption.className = "slot-option-caption";
  caption.innerHTML = `<span>選択肢の名前</span><span>本文に入るテキスト</span>`;
  block.appendChild(caption);

  const optionsWrap = document.createElement("div");
  optionsWrap.className = "slot-options";
  slot.options.forEach((o, i) => optionsWrap.appendChild(renderOptionRow(o, i)));
  block.appendChild(optionsWrap);

  const addOptionBtn = document.createElement("button");
  addOptionBtn.type = "button";
  addOptionBtn.className = "btn btn-ghost btn-small btn-add-option";
  addOptionBtn.textContent = "+ 選択肢を追加";
  block.appendChild(addOptionBtn);

  refreshOptionRemoveButtons(block);
  return block;
}

function refreshOptionRemoveButtons(block) {
  const rows = block.querySelectorAll(".slot-option-row");
  rows.forEach((row) => {
    row.querySelector(".btn-remove-option").hidden = rows.length <= 1;
  });
}

function setSlotBlocks(slots) {
  slotsEditor.innerHTML = "";
  slots.forEach((s) => slotsEditor.appendChild(renderSlotBlock(s)));
}

function renderFieldBlock(field) {
  const block = document.createElement("div");
  block.className = "slot-block field-block";
  block.dataset.fieldId = field.id;
  block.innerHTML = `
    <div class="slot-block-head">
      <span class="block-order" title="本文に出てくる順番"></span>
      <input type="text" class="fill field-label" placeholder="入力欄名 (例: お客様名)" value="${escapeAttr(field.label)}" />
      <button type="button" class="btn-remove-field" title="この入力欄を解除して本文に戻す">解除</button>
    </div>
    <div class="slot-option-caption"><span>あらかじめ入れておく値 (省略可)</span></div>
    <textarea class="fill field-default" rows="1" placeholder="空のままでもOK">${escapeHtml(field.default)}</textarea>
  `;
  return block;
}

function setFieldBlocks(fields) {
  fieldsEditor.innerHTML = "";
  fields.forEach((f) => fieldsEditor.appendChild(renderFieldBlock(f)));
  fieldsEditor.querySelectorAll(".field-default").forEach(autoGrowTextarea);
}

/** The two editors are lists of independent blocks, so "sorted by body order"
 * means physically reordering the DOM nodes. Moving a node blurs whatever is
 * focused inside it, so the caret (and its selection) is put back afterwards —
 * otherwise renaming a branch while the list shifts would drop you out of the
 * input mid-word. Nothing moves at all when the order is already right, which
 * is the common case. */
function reorderEditorBlocks() {
  const active = document.activeElement;
  const isTextEntry = active && ("selectionStart" in active) && active.selectionStart !== null;
  const caret = isTextEntry ? { start: active.selectionStart, end: active.selectionEnd } : null;
  let moved = false;

  [
    { editor: slotsEditor, selector: ".slot-block", idKey: "slotId", brackets: slotBrackets },
    { editor: fieldsEditor, selector: ".field-block", idKey: "fieldId", brackets: fieldBrackets },
  ].forEach(({ editor, selector, idKey, brackets }) => {
    const current = [...editor.querySelectorAll(selector)];
    const ordered = sortByBodyOrder(current, fieldBody.value, (b) => brackets.get(b.dataset[idKey]));
    if (ordered.every((b, i) => b === current[i])) return;
    ordered.forEach((b) => editor.appendChild(b));
    moved = true;
  });

  if (!moved || !active || !active.isConnected || document.activeElement === active) return;
  active.focus({ preventScroll: true });
  if (caret && active.setSelectionRange) active.setSelectionRange(caret.start, caret.end);
}

/** Show each editor section only when it has something in it, and number the
 * blocks 1, 2, 3... in their (body) order so a block is easy to match up with
 * the spot it controls. */
function refreshEditorSections() {
  [
    { section: slotsSection, editor: slotsEditor, selector: ".slot-block", counter: slotsCount },
    { section: fieldsSection, editor: fieldsEditor, selector: ".field-block", counter: fieldsCount },
  ].forEach(({ section, editor, selector, counter }) => {
    const blocks = [...editor.querySelectorAll(selector)];
    section.hidden = blocks.length === 0;
    counter.textContent = blocks.length > 0 ? `${blocks.length}個` : "";
    blocks.forEach((b, i) => {
      const badge = b.querySelector(".block-order");
      if (badge) badge.textContent = String(i + 1);
    });
  });
}

function refreshPreview() {
  const slots = collectSlotsFromEditor();
  const fields = collectFieldsFromEditor();
  const withSlots = resolveWithSlots(fieldBody.value, slots, (slot) => slot.options[0]);
  const resolved = withSlots.replace(FIELD_RE, (match, label) => {
    const f = fields.find((x) => (x.label || "").trim() === label.trim());
    if (!f) return match;
    return f.default ? f.default : match;
  }).trim();
  bodyPreview.textContent = resolved || "（本文を入れると、ここに文が出ます）";
  reorderEditorBlocks();
  refreshEditorSections();
  refreshFieldSelect();
}

/** Keep the "既存の入力欄を挿入" dropdown in sync with whatever fields currently exist in the editor. */
function refreshFieldSelect() {
  const blocks = [...fieldsEditor.querySelectorAll(".field-block")];
  insertExistingRow.hidden = blocks.length === 0;
  if (blocks.length === 0) return;

  const prevValue = existingFieldSelect.value;
  existingFieldSelect.innerHTML = blocks.map((b) => {
    const fid = b.dataset.fieldId;
    const label = b.querySelector(".field-label").value.trim() || "(名前未設定の入力欄)";
    return `<option value="${escapeAttr(fid)}">${escapeHtml(label)}</option>`;
  }).join("");
  if ([...existingFieldSelect.options].some((o) => o.value === prevValue)) {
    existingFieldSelect.value = prevValue;
  }
}

/** Suggest the next unused "分岐N" label, checking against slots already in the editor. */
function nextDefaultLabel() {
  const used = new Set([...slotsEditor.querySelectorAll(".slot-label")].map((el) => el.value.trim()));
  let n = 1;
  while (used.has(`分岐${n}`)) n++;
  return `分岐${n}`;
}

/** Disambiguate a label against every OTHER slot currently in the editor, so 【label】
 * placeholders stay uniquely resolvable even if two branches end up named alike. */
function dedupeLabel(slotId, desired) {
  const others = [...slotsEditor.querySelectorAll(".slot-block")]
    .filter((b) => b.dataset.slotId !== slotId)
    .map((b) => b.querySelector(".slot-label").value.trim());
  let candidate = desired;
  let n = 2;
  while (others.includes(candidate)) {
    candidate = `${desired} (${n})`;
    n++;
  }
  return candidate;
}

function syncSlotLabelToBody(block) {
  const slotId = block.dataset.slotId;
  const rawLabel = block.querySelector(".slot-label").value.trim();
  if (!rawLabel) return; // leave the body's existing placeholder alone while the field is empty
  const finalLabel = dedupeLabel(slotId, rawLabel);
  const newBracket = `【${finalLabel}】`;
  const oldBracket = slotBrackets.get(slotId);
  if (oldBracket && oldBracket !== newBracket) {
    fieldBody.value = fieldBody.value.replace(oldBracket, newBracket);
  }
  slotBrackets.set(slotId, newBracket);
}

/** Suggest the next unused "入力欄N" label, checking against fields already in the editor. */
function nextDefaultFieldLabel() {
  const used = new Set([...fieldsEditor.querySelectorAll(".field-label")].map((el) => el.value.trim()));
  let n = 1;
  while (used.has(`入力欄${n}`)) n++;
  return `入力欄${n}`;
}

function dedupeFieldLabel(fieldId, desired) {
  const others = [...fieldsEditor.querySelectorAll(".field-block")]
    .filter((b) => b.dataset.fieldId !== fieldId)
    .map((b) => b.querySelector(".field-label").value.trim());
  let candidate = desired;
  let n = 2;
  while (others.includes(candidate)) {
    candidate = `${desired} (${n})`;
    n++;
  }
  return candidate;
}

function syncFieldLabelToBody(block) {
  const fieldId = block.dataset.fieldId;
  const rawLabel = block.querySelector(".field-label").value.trim();
  if (!rawLabel) return;
  const finalLabel = dedupeFieldLabel(fieldId, rawLabel);
  const newBracket = `〔${finalLabel}〕`;
  const oldBracket = fieldBrackets.get(fieldId);
  if (oldBracket && oldBracket !== newBracket) {
    fieldBody.value = fieldBody.value.replace(oldBracket, newBracket);
  }
  fieldBrackets.set(fieldId, newBracket);
}

// On touch devices, tapping the "make it a branch" button often collapses the
// textarea's text selection before the click handler runs (focus moves off
// the textarea first). Remember the last non-empty selection so the button
// still has something to act on even if the live selection already collapsed.
let rememberedSelection = null;

function captureSelection() {
  const { selectionStart: start, selectionEnd: end } = fieldBody;
  if (start !== end) rememberedSelection = { start, end };
}

["select", "mouseup", "touchend", "keyup"].forEach((evt) => {
  fieldBody.addEventListener(evt, captureSelection);
});

btnMakeSlot.addEventListener("click", () => {
  let { selectionStart: start, selectionEnd: end } = fieldBody;
  if (start === end && rememberedSelection) {
    ({ start, end } = rememberedSelection);
  }
  if (start === end) {
    showToast("先に本文中の文字を選択してください");
    return;
  }
  rememberedSelection = null;
  const selectedText = fieldBody.value.slice(start, end);
  const slotId = uid();
  const label = nextDefaultLabel();
  const bracket = `【${label}】`;

  fieldBody.value = fieldBody.value.slice(0, start) + bracket + fieldBody.value.slice(end);
  fieldBody.focus();
  fieldBody.setSelectionRange(start + bracket.length, start + bracket.length);
  slotBrackets.set(slotId, bracket);

  const slot = {
    id: slotId,
    label,
    options: [
      { id: uid(), label: "選択肢1", text: selectedText },
      { id: uid(), label: "選択肢2", text: "" },
    ],
  };
  const block = renderSlotBlock(slot);
  slotsEditor.appendChild(block);
  // Slide it into its place in the body's order before the caret moves into it.
  reorderEditorBlocks();
  const labelInput = block.querySelector(".slot-label");
  labelInput.focus();
  labelInput.select();
  refreshPreview();
});

slotsEditor.addEventListener("click", (e) => {
  const removeOptionBtn = e.target.closest(".btn-remove-option");
  const addOptionBtn = e.target.closest(".btn-add-option");
  const removeSlotBtn = e.target.closest(".btn-remove-slot");

  if (removeOptionBtn) {
    const block = removeOptionBtn.closest(".slot-block");
    if (block.querySelectorAll(".slot-option-row").length <= 1) return;
    removeOptionBtn.closest(".slot-option-row").remove();
    refreshOptionRemoveButtons(block);
    refreshPreview();
  } else if (addOptionBtn) {
    const block = addOptionBtn.closest(".slot-block");
    const optionsWrap = block.querySelector(".slot-options");
    const newRow = renderOptionRow({ id: uid(), label: "", text: "" }, optionsWrap.children.length);
    optionsWrap.appendChild(newRow);
    refreshOptionRemoveButtons(block);
    newRow.querySelector(".option-text").focus();
  } else if (removeSlotBtn) {
    const block = removeSlotBtn.closest(".slot-block");
    const slotId = block.dataset.slotId;
    const firstOptionText = block.querySelector(".option-text").value;
    const bracket = slotBrackets.get(slotId) || `【${block.querySelector(".slot-label").value.trim() || "分岐"}】`;
    fieldBody.value = fieldBody.value.replace(bracket, firstOptionText);
    slotBrackets.delete(slotId);
    block.remove();
    refreshPreview();
  }
});

slotsEditor.addEventListener("input", (e) => {
  if (e.target.classList.contains("slot-label")) {
    syncSlotLabelToBody(e.target.closest(".slot-block"));
  }
  refreshPreview();
});

btnMakeField.addEventListener("click", () => {
  let { selectionStart: start, selectionEnd: end } = fieldBody;
  if (start === end && rememberedSelection) {
    ({ start, end } = rememberedSelection);
  }
  // Unlike a branch, an empty selection is fine here — it just inserts an empty field at the cursor.
  rememberedSelection = null;
  const defaultVal = start === end ? "" : fieldBody.value.slice(start, end);
  const fieldId = uid();
  const label = nextDefaultFieldLabel();
  const bracket = `〔${label}〕`;

  fieldBody.value = fieldBody.value.slice(0, start) + bracket + fieldBody.value.slice(end);
  fieldBody.focus();
  fieldBody.setSelectionRange(start + bracket.length, start + bracket.length);
  fieldBrackets.set(fieldId, bracket);

  const field = { id: fieldId, label, default: defaultVal };
  const block = renderFieldBlock(field);
  fieldsEditor.appendChild(block);
  autoGrowTextarea(block.querySelector(".field-default"));
  reorderEditorBlocks();
  const labelInput = block.querySelector(".field-label");
  labelInput.focus();
  labelInput.select();
  refreshPreview();
});

fieldsEditor.addEventListener("click", (e) => {
  const removeFieldBtn = e.target.closest(".btn-remove-field");
  if (!removeFieldBtn) return;
  const block = removeFieldBtn.closest(".field-block");
  const fieldId = block.dataset.fieldId;
  const defaultVal = block.querySelector(".field-default").value;
  const bracket = fieldBrackets.get(fieldId) || `〔${block.querySelector(".field-label").value.trim() || "入力欄"}〕`;
  fieldBody.value = fieldBody.value.replace(bracket, defaultVal);
  fieldBrackets.delete(fieldId);
  block.remove();
  refreshPreview();
});

fieldsEditor.addEventListener("input", (e) => {
  if (e.target.classList.contains("field-label")) {
    syncFieldLabelToBody(e.target.closest(".field-block"));
  } else if (e.target.classList.contains("field-default")) {
    autoGrowTextarea(e.target);
  }
  refreshPreview();
});

fieldBody.addEventListener("input", refreshPreview);

btnInsertExistingField.addEventListener("click", () => {
  const fid = existingFieldSelect.value;
  const bracket = fieldBrackets.get(fid);
  if (!fid || !bracket) return;

  let { selectionStart: start, selectionEnd: end } = fieldBody;
  if (start === end && rememberedSelection) {
    ({ start, end } = rememberedSelection);
  }
  rememberedSelection = null;
  fieldBody.value = fieldBody.value.slice(0, start) + bracket + fieldBody.value.slice(end);
  fieldBody.focus();
  fieldBody.setSelectionRange(start + bracket.length, start + bracket.length);
  refreshPreview();
});

function openDialogForNew() {
  dialogTitle.textContent = "ひな形を作る";
  fieldId.value = "";
  fieldTitle.value = "";
  fieldBody.value = "";
  rememberedSelection = null;
  slotBrackets.clear();
  fieldBrackets.clear();
  setSlotBlocks([]);
  setFieldBlocks([]);
  dialog.showModal();
  refreshPreview();
}

function openDialogForEdit(id) {
  const t = templates.find((x) => x.id === id);
  if (!t) return;
  dialogTitle.textContent = "ひな形の文面を直す";
  fieldId.value = t.id;
  fieldTitle.value = t.title;
  fieldBody.value = t.body;
  rememberedSelection = null;
  slotBrackets.clear();
  fieldBrackets.clear();
  const clonedSlots = t.slots.map((s) => ({ ...s, options: s.options.map((o) => ({ ...o })) }));
  clonedSlots.forEach((s) => slotBrackets.set(s.id, `【${s.label}】`));
  setSlotBlocks(clonedSlots);
  const clonedFields = t.fields.map((f) => ({ ...f }));
  clonedFields.forEach((f) => fieldBrackets.set(f.id, `〔${f.label}〕`));
  setFieldBlocks(clonedFields);
  dialog.showModal();
  refreshPreview();
}

function collectSlotsFromEditor() {
  const used = new Set();
  return [...slotsEditor.querySelectorAll(".slot-block")].map((block, i) => {
    const slotId = block.dataset.slotId;
    let label = block.querySelector(".slot-label").value.trim();
    if (!label) {
      const bracket = slotBrackets.get(slotId);
      label = bracket ? bracket.slice(1, -1) : `分岐${i + 1}`;
    }
    let candidate = label, n = 2;
    while (used.has(candidate)) { candidate = `${label} (${n})`; n++; }
    used.add(candidate);

    return {
      id: slotId,
      label: candidate,
      options: [...block.querySelectorAll(".slot-option-row")].map((row) => ({
        id: row.dataset.optionId,
        label: row.querySelector(".option-label").value.trim(),
        text: row.querySelector(".option-text").value,
      })),
    };
  }).filter((s) => s.options.length > 0);
}

function collectFieldsFromEditor() {
  const used = new Set();
  return [...fieldsEditor.querySelectorAll(".field-block")].map((block, i) => {
    const fid = block.dataset.fieldId;
    let label = block.querySelector(".field-label").value.trim();
    if (!label) {
      const bracket = fieldBrackets.get(fid);
      label = bracket ? bracket.slice(1, -1) : `入力欄${i + 1}`;
    }
    let candidate = label, n = 2;
    while (used.has(candidate)) { candidate = `${label} (${n})`; n++; }
    used.add(candidate);

    return {
      id: fid,
      label: candidate,
      default: block.querySelector(".field-default").value,
    };
  });
}

form.addEventListener("submit", () => {
  const now = Date.now();
  const id = fieldId.value;
  const title = fieldTitle.value.trim();
  const body = fieldBody.value;
  const slots = collectSlotsFromEditor();
  const fields = collectFieldsFromEditor();

  if (!title || !body.trim()) return;

  if (id) {
    const t = templates.find((x) => x.id === id);
    if (t) {
      t.title = title;
      t.body = body;
      t.slots = slots;
      t.fields = fields;
      t.updatedAt = now;
    }
  } else {
    templates.push({ id: uid(), title, category: "", body, slots, fields, savedInputs: [], createdAt: now, updatedAt: now });
  }

  saveTemplates();
  render();
});

document.getElementById("btn-cancel").addEventListener("click", () => dialog.close());

// ---- 枠を足す・名前と講を直す ----
const savedInputDialog = document.getElementById("saved-input-dialog");
const savedInputNameField = document.getElementById("saved-input-name");
const savedInputGroupField = document.getElementById("saved-input-group");
/** Id of the 枠 the dialog is for; null when it makes a new one. */
let savedInputDialogId = null;

function openSavedInputDialog(s) {
  const t = reportTemplate();
  savedInputDialogId = s ? s.id : null;
  document.getElementById("saved-input-dialog-title").textContent = s ? "名前・講を直す" : "枠を足す";
  document.getElementById("btn-saved-input-submit").textContent = s ? "直す" : "足す";
  document.getElementById("btn-saved-input-delete").hidden = !s;
  savedInputNameField.value = s ? s.name : "";
  savedInputGroupField.value = s ? s.group || "" : "";
  document.getElementById("saved-input-group-list").innerHTML = savedGroupNames(t).map((g) => `<option value="${escapeAttr(g)}"></option>`).join("");
  savedInputDialog.showModal();
}
document.getElementById("saved-input-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const t = reportTemplate();
  const name = savedInputNameField.value.trim();
  if (!name) { showToast("名前を入れてください"); return; }
  const group = savedInputGroupField.value.trim();
  let s = savedInputDialogId && t.savedInputs.find((x) => x.id === savedInputDialogId);
  if (!s) {
    s = {
      id: uid(), name, date: FrameVault.today(), savedAt: Date.now(),
      values: Object.fromEntries(t.fields.map((f) => [f.id, f.default || ""])),
      selections: Object.fromEntries(t.slots.map((x) => [x.id, x.options[0]?.id])),
    };
    t.savedInputs.push(s);
  }
  s.name = name;
  if (group) s.group = group;
  else delete s.group;
  saveTemplates();
  savedInputDialog.close();
  render();
});
document.getElementById("btn-saved-input-cancel").addEventListener("click", () => savedInputDialog.close());
document.getElementById("btn-saved-input-delete").addEventListener("click", () => {
  const t = reportTemplate();
  const s = t.savedInputs.find((x) => x.id === savedInputDialogId);
  if (!s || !confirm(`「${s.name}」の枠を削除しますか?\n書いた内容も消えます。`)) return;
  cancelAutoSave();
  editingSavedInput.delete(t.id);
  clearLiveInputs(t);
  t.savedInputs = t.savedInputs.filter((x) => x !== s);
  saveTemplates();
  savedInputDialog.close();
  render();
  showToast(`「${s.name}」を削除しました`);
});

// ---- 設定のうち、ひな形とファイル ----
function refreshSettings() {
  refreshLink();
  const t = reportTemplate();
  const others = templates.length - (t ? 1 : 0);
  document.getElementById("btn-template").textContent = t ? "文面を直す" : "ひな形を作る";
  document.getElementById("template-others").hidden = !others;
  document.getElementById("template-others").textContent = `ほかに${others}件のひな形があります。この画面では使いませんが、消さずに残しています。`;
}
/** 候補: which PC, and whether this device is connected to it. */
function refreshLink() {
  document.getElementById("idea-status").textContent = pcLink.linked ? "PCとつながっています" : "この端末では使っていません";
  document.getElementById("btn-idea-off").hidden = !pcLink.linked;
  document.getElementById("idea-form").hidden = pcLink.linked;
}
const LINK_ERRORS = {
  bad_address: "つなぎ先は「名前.ts.net:番号」の形で入れてください", bad_number: "番号は数字6文字です", wrong_number: "番号が違います",
  no_number: "番号の期限が切れています。PCで作り直してください", unreachable: "PCにつながりません。Tailscaleがオンか確かめてください",
};
document.getElementById("idea-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  leaveInput();
  const number = document.getElementById("idea-number");
  try {
    await pcLink.connect(document.getElementById("idea-url").value, number.value);
    showToast("PCとつなぎました");
  } catch (err) { showToast(LINK_ERRORS[err.code] || "つなげませんでした"); }
  number.value = "";
  refreshLink();
});
document.getElementById("btn-idea-off").addEventListener("click", () => {
  if (!confirm("この端末で候補を使うのをやめますか?\n書いた内容は消えません。")) return;
  closeIdeas();
  pcLink.disconnect();
  refreshLink();
});
settingsEl.addEventListener("click", (e) => { if (e.target.closest("[data-act=back]")) goBack(); });
document.getElementById("btn-template").addEventListener("click", () => {
  const t = reportTemplate();
  if (t) openDialogForEdit(t.id);
  else openDialogForNew();
});

document.getElementById("btn-export").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify(templates, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `templates-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
});

/** Add what a written-out file has and this device does not. Nothing here is replaced or
 * removed, and a second 指導報告書 is never made: the 枠 go into the one in use.
 * @returns {number} how many 枠 were added, or -1 when the file is of another ひな形 */
function importTemplates(list) {
  if (!Array.isArray(list)) throw new Error("invalid format");
  const gone = typeof TemplateSync !== "undefined" ? TemplateSync.state.deleted : {};
  const used = new Set(templates.flatMap((t) => [t.id, ...t.savedInputs.map((s) => s.id)]));
  let added = 0;
  let refused = false;
  for (const item of list) {
    if (!item || typeof item.title !== "string" || !item.id) continue;
    const from = migrateTemplate(item);
    if (!from.body.trim()) continue;
    let t = templates.find((x) => x.id === from.id);
    if (!t && templates.some((x) => x.title === from.title)) { refused = true; continue; }
    if (!t) {
      t = { ...from, category: from.category || "", savedInputs: [], createdAt: from.createdAt || Date.now(), updatedAt: from.updatedAt || Date.now() };
      // The id of a deleted one is on record as deleted, and would go away again.
      if (gone[t.id]) t.id = uid();
      templates.push(t);
    }
    for (const s of from.savedInputs) {
      if (!s || typeof s.name !== "string" || used.has(s.id)) continue;
      const id = !s.id || gone[s.id] ? uid() : s.id;
      used.add(id);
      t.savedInputs.push({ ...s, id, values: s.values && typeof s.values === "object" ? s.values : {}, savedAt: s.savedAt || Date.now() });
      added++;
    }
  }
  return refused && !added ? -1 : added;
}
document.getElementById("btn-import").addEventListener("click", () => document.getElementById("import-file").click());
document.getElementById("import-file").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const added = importTemplates(JSON.parse(await file.text()));
    if (added < 0) { showToast("別のひな形のファイルなので、読み込みませんでした"); return; }
    saveTemplates();
    render();
    showToast(added ? `${added}件の枠を足しました` : "足りない枠はありませんでした");
  } catch {
    showToast("読み込みに失敗しました");
  } finally {
    e.target.value = "";
  }
});

render();

const builtAt = window.APP_BUILT_AT ? new Date(window.APP_BUILT_AT) : null;
document.getElementById("app-version").textContent = `ver${window.APP_VERSION || "0.0.0"}${builtAt
  ? `（${builtAt.getMonth() + 1}/${builtAt.getDate()} ${String(builtAt.getHours()).padStart(2, "0")}:${String(builtAt.getMinutes()).padStart(2, "0")}）` : ""}`;
