// Print the text each 一時保存 of a template would copy, as JSON.
//   node tools/render-saved-inputs.mjs 指導報告書 [--group 5講] [--date YYYY-MM-DD | --date 不明]
// Only today's 枠 are printed. An older day, or the ones without a 授業日 (不明), must be
// asked for, so that yesterday's text is never taken for today's. Written ones left out
// that way and not yet 転記済み are counted by day on stderr.
// Output: [{ name, group, date, done, filled, text }, ...]. `date` is null when unknown. `filled` is false while every 〔入力欄〕
// is still at its default (the blank entry add-saved-inputs.mjs makes), so callers can
// skip entries nobody has written yet.
// Texts kept apart because two devices wrote in the same field (`other`, see sync-merge.js)
// are never printed, only counted on stderr.
// The text itself comes from report.js, which the app uses too.
import fs from "node:fs";
import Report from "../report.js";
import FrameVault from "../frame-vault.js";
import SyncMerge from "../sync-merge.js";

const [title, ...args] = process.argv.slice(2);
const gi = args.indexOf("--group");
const onlyGroup = gi >= 0 ? (args[gi + 1] || "").trim() : null;
const UNKNOWN = "不明";
const di = args.indexOf("--date");
const wanted = di >= 0 ? (args[di + 1] || "").trim() : FrameVault.today();
if (wanted !== UNKNOWN && !FrameVault.dateOf({ date: wanted })) { console.error("--date は YYYY-MM-DD か 不明 で指定してください"); process.exit(1); }
const dayOf = (s) => FrameVault.dateOf(s) || UNKNOWN;

const d = JSON.parse(fs.readFileSync("templates.json", "utf8"));
const t = d.templates.find((x) => x.title === title);
if (!t) { console.error(`template not found: ${title}`); process.exit(1); }

const same = (a, b) => (a || "").trim() === (b || "").trim();

const out = t.savedInputs
  .filter((s) => dayOf(s) === wanted && !s.other)
  .filter((s) => onlyGroup === null || same(s.group, onlyGroup))
  .map((s) => ({
    name: s.name,
    group: s.group || "",
    date: FrameVault.dateOf(s),
    done: FrameVault.isDone(s),
    filled: t.fields.some((f) => ((s.values || {})[f.id] ?? "") !== (f.default || "")),
    text: Report.text(t, s),
  }));
console.log(JSON.stringify(out, null, 2));

const left = new Map();
for (const s of t.savedInputs) {
  if (s.other || dayOf(s) === wanted || FrameVault.isDone(s) || SyncMerge.isBlank(t, s)) continue;
  left.set(dayOf(s), (left.get(dayOf(s)) || 0) + 1);
}
if (left.size) {
  const days = [...left].sort(([a], [b]) => a.localeCompare(b)).map(([day, n]) => `${day === UNKNOWN ? "日付不明" : day} ${n}件`);
  console.error(`ここに出していない未転記の枠：${days.join("、")}（見るときは --date に日付か「不明」）`);
}
const apart = t.savedInputs.filter((s) => s.other && !FrameVault.isDone(s) && !SyncMerge.isBlank(t, s)).length;
if (apart) console.error(`2台で同じ欄を書いたため、別に残した枠：${apart}件（アプリの「（別の端末の文）」の枠で確かめて、要らなければ消す）`);
