// Print the text each 一時保存 of a template would copy, as JSON.
//   node tools/render-saved-inputs.mjs 指導報告書 [--group 5講]
// Output: [{ name, group, filled, text }, ...]. `filled` is false while every 〔入力欄〕
// is still at its default (the blank entry add-saved-inputs.mjs makes), so callers can
// skip entries nobody has written yet.
// The text itself comes from report.js, which the app uses too.
import fs from "node:fs";
import Report from "../report.js";

const [title, ...args] = process.argv.slice(2);
const gi = args.indexOf("--group");
const onlyGroup = gi >= 0 ? (args[gi + 1] || "").trim() : null;

const d = JSON.parse(fs.readFileSync("templates.json", "utf8"));
const t = d.templates.find((x) => x.title === title);
if (!t) { console.error(`template not found: ${title}`); process.exit(1); }

const same = (a, b) => (a || "").trim() === (b || "").trim();

const out = t.savedInputs
  .filter((s) => onlyGroup === null || same(s.group, onlyGroup))
  .map((s) => ({
    name: s.name,
    group: s.group || "",
    filled: t.fields.some((f) => ((s.values || {})[f.id] ?? "") !== (f.default || "")),
    text: Report.text(t, s),
  }));
console.log(JSON.stringify(out, null, 2));
