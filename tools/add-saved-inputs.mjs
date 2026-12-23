// Add blank 一時保存 entries to a template, skipping names that already exist.
//   node tools/add-saved-inputs.mjs 指導報告書 --group 5講 "生徒A" "生徒B" --group 6講 "生徒C"
// `--group X` applies to the names after it (until the next --group); names before
// any --group get no group. Blank = every 〔入力欄〕 at its default and every 【分岐】 on
// its first option, the same state the app starts a new entry from.
// If a name already has an entry for today without a group, it is given the group instead of
// a duplicate; if its student was marked 担当から外れました, the mark is taken off. New
// entries get today's 授業日. One left from an earlier day does not count as existing, nor
// does a blank one without a day. A written one without a day does: it may be today's. Works on ./templates.json (run it inside the sync-cli work dir), then `sync-cli.mjs push`.
import fs from "node:fs";
import crypto from "node:crypto";
import FrameVault from "../frame-vault.js";
import SyncMerge from "../sync-merge.js";

const [title, ...args] = process.argv.slice(2);
const d = JSON.parse(fs.readFileSync("templates.json", "utf8"));
const t = d.templates.find((x) => x.title === title);
if (!t) { console.error(`template not found: ${title}`); process.exit(1); }

const added = [];
const grouped = [];
const back = [];
let undated = 0;
const today = FrameVault.today();
const number = (g) => /\d+/.exec(String(g || "").normalize("NFKC"))?.[0];
/** The student is on the list again. A blank 枠 also moves to the 講 given now. */
function bringBack(s, group) {
  const { gone, ...lesson } = s.lesson;
  if (group && SyncMerge.isBlank(t, s) && number(group) !== number(s.group)) {
    s.group = group;
    // The time belonged to the other 講.
    delete lesson.start;
    delete lesson.end;
    lesson.koma = Number(number(group)) || null;
  }
  s.lesson = lesson;
}
let group = "";
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--group") { group = (args[++i] || "").trim(); continue; }
  const name = args[i];
  const open = t.savedInputs.filter((s) => s.name === name && !FrameVault.isDone(s));
  const ofToday = open.filter((s) => FrameVault.dateOf(s) === today);
  const existing = ofToday.find((s) => !s.lesson?.gone) || ofToday[0]
    || open.find((s) => !FrameVault.dateOf(s) && !SyncMerge.isBlank(t, s));
  if (existing) {
    if (!FrameVault.dateOf(existing)) undated++;
    if (existing.lesson?.gone) { bringBack(existing, group); back.push(name); }
    if (group && !existing.group) { existing.group = group; grouped.push(`${name}→${group}`); }
    continue;
  }
  const values = Object.fromEntries(t.fields.map((f) => [f.id, f.default || ""]));
  const selections = Object.fromEntries(t.slots.map((s) => [s.id, s.options[0]?.id]));
  const entry = { id: crypto.randomUUID(), name, values, selections, savedAt: Date.now(), date: FrameVault.today() };
  if (group) entry.group = group;
  t.savedInputs.push(entry);
  added.push(group ? `${group} ${name}` : name);
}
fs.writeFileSync("templates.json", JSON.stringify(d, null, 2) + "\n");
console.log(`added: ${added.join(", ") || "-"}${grouped.length ? `\ngrouped: ${grouped.join(", ")}` : ""}${back.length ? `\nreturned: ${back.join(", ")}` : ""}`);
if (undated) console.log(`日付不明の書いてある枠があるので、足さなかった人：${undated}件（転記を確かめて片付けると足せます）`);
