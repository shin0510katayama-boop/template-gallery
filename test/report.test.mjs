// 記入の決まり（report.js）と、選んだ印・自動の再試行。The wording is that of the ひな形 in use;
// the names and everything filled in are made up.
import test from "node:test";
import assert from "node:assert/strict";
import Report from "../report.js";
import FrameVault from "../frame-vault.js";
import SyncMerge from "../sync-merge.js";
import { world, entry, switched, NAMES } from "./harness.mjs";
import { SHELL } from "./report-shell.mjs";

const blank = (more = {}) => ({
  id: "e", name: "架空 モモ", savedAt: 1,
  values: Object.fromEntries(SHELL.fields.map((f) => [f.id, ""])),
  selections: Object.fromEntries(SHELL.slots.map((s) => [s.id, s.options[0].id])), ...more,
});
const texts = { book: "例題集", unit: "過去形", work: "書き換え練習", next: "単語を声に出して覚えてください。" };
const full = (selections, more = {}) => blank({ values: { ...blank().values, ...texts, ...more }, selections: { ...blank().selections, ...selections }, chosen: { q: true, mood: true, point: true } });

const HEAD = `◇疑問解決・予習・復習・問題演習

教材「例題集」
単元「過去形」

・授業内容、様子
例題集を使用して、過去形の書き換え練習を行いました。`;

test("完成文：なし・可・ポイントなし。余分なスペースも、使わない見出しも残らない", () => {
  assert.equal(Report.text(SHELL, full({})), `${HEAD}自分で考えて学習することができていました。集中して取り組むことができていました。

・今後の課題
単語を声に出して覚えてください。引き続き頑張りましょう。`);
});
test("完成文：あり・秀・ポイントあり", () => {
  assert.equal(Report.text(SHELL, full({ q: "q2", mood: "m2", point: "p2" }, { tip: "語尾に注意" })), `${HEAD}疑問点に関しては質問対応を行いました。集中して取り組むことができていました。

・今後の課題
単語を声に出して覚えてください。引き続き頑張っていきましょう。

授業のポイント
語尾に注意`);
});
test("完成文：ポイントを「なし」に戻すと、書いてあった本文は出ない（枠には残る）", () => {
  const e = full({ point: "p1" }, { tip: "語尾に注意" });
  assert.doesNotMatch(Report.text(SHELL, e), /ポイント|語尾/);
  assert.equal(e.values.tip, "語尾に注意");
});
test("完成文：打った文字はそのまま入る（記号やかっこも置き換えない）", () => {
  const e = full({}, { work: "$& 【質問】〔単元〕 " });
  assert.ok(Report.text(SHELL, e).includes("過去形の$& 【質問】〔単元〕 を行いました"));
});

/** 選択を「まだ選んでいない」から始める決めごとでも動くこと。 */
const unchosen = (fn) => async (...args) => {
  Report.RULES.presetChoices = false;
  try { await fn(...args); } finally { Report.RULES.presetChoices = true; }
};

test("記入の順番は、打つ欄・選ぶ所・ポイントの内容", () => {
  assert.deepEqual(Report.parts(SHELL).map((p) => p.title), ["教材", "単元", "内容", "今後の課題", "質問", "印象", "授業のポイント", "ポイントの内容"]);
});
test("未記入 → 入力中 → 記入済み。選択は なし・可・なし から始まる", () => {
  const e = blank();
  assert.equal(Report.status(SHELL, e), "未記入");
  assert.deepEqual(Report.missing(SHELL, e), ["教材", "単元", "内容", "今後の課題"]);
  assert.deepEqual(SHELL.slots.map((s) => Report.optionOf(e, s).label), ["なし", "可", "なし"]);
  e.values.book = "例題集";
  assert.equal(Report.status(SHELL, e), "入力中");
  Object.assign(e.values, texts);
  assert.equal(Report.status(SHELL, e), "記入済み");
  e.selections.point = "p2";
  assert.deepEqual(Report.missing(SHELL, e), ["ポイントの内容"]);
});
test("未記入 → 入力中 → 記入済み（選択なしから始める場合）", unchosen(() => {
  const e = blank();
  assert.equal(Report.status(SHELL, e), "未記入");
  assert.deepEqual(Report.missing(SHELL, e), ["教材", "単元", "内容", "今後の課題", "質問", "印象", "授業のポイント"]);
  Object.assign(e.values, texts);
  e.chosen = {};
  assert.equal(Report.status(SHELL, e), "入力中");
  assert.deepEqual(Report.missing(SHELL, e), ["質問", "印象", "授業のポイント"]);
  e.chosen = { q: true, mood: true, point: true };
  assert.equal(Report.status(SHELL, e), "記入済み");
  e.selections.point = "p2";
  assert.deepEqual(Report.missing(SHELL, e), ["ポイントの内容"]);
  e.values.tip = "語尾に注意";
  assert.equal(Report.status(SHELL, e), "記入済み");
  e.values.unit = " 　";
  assert.equal(Report.status(SHELL, e), "入力中");
}));
test("前の版やPCで書いた枠は、選んだ印がなくても選んだものとして扱う", unchosen(() => {
  const e = full({});
  delete e.chosen;
  assert.equal(Report.status(SHELL, e), "記入済み");
}));

// ---- 選んだ印 ----
test("最初の選択肢を自分で選んだことが、ほかの端末にも届く（選択なしから始める場合）", unchosen(async (t) => {
  const { w, ph } = await switched(t);
  const other = w.phone("now", { ...ph.store });
  ph.rules.presetChoices = other.rules.presetChoices = false;
  await ph.settle();
  await other.settle();
  const isChosen = (p) => Report.isChosen(p.sync.state && T, p.find(NAMES[1]), T.slots[0]);
  const T = { ...SHELL, slots: [{ id: "s1", label: "印象", options: [{ id: "a", label: "", text: "良" }, { id: "b", label: "", text: "可" }] }], fields: [{ id: "f1", label: "内容", default: "" }, { id: "f2", label: "課題", default: "" }] };
  assert.equal(isChosen(other), false);
  ph.open(NAMES[1]);
  ph.choose("s1", "a");
  await ph.settle();
  await other.settle();
  assert.equal(isChosen(other), true);
  assert.equal(other.find(NAMES[1]).values.f1, "");
  // 文だけ打っても、選んでいないものは選んでいないまま。
  ph.add(entry("z", "架空 五郎", "7"));
  ph.type("架空 五郎", "文だけ");
  assert.deepEqual({ ...ph.find("架空 五郎").chosen }, {});
}));
test("初期値のまま書いた枠に、選んだ印は付かない", async (t) => {
  const { ph } = await switched(t);
  ph.type(NAMES[1], "文だけ");
  assert.equal(ph.find(NAMES[1]).chosen, undefined);
});
test("選んだだけの枠は空のまま。30日の片付けや取り込みの扱いは変わらない", () => {
  assert.equal(SyncMerge.isBlank(SHELL, blank({ chosen: { q: true } })), true);
  const day = FrameVault.today();
  const old = blank({ date: FrameVault.addDays(day, -31), chosen: { q: true } });
  assert.equal(FrameVault.expire({ templates: [{ ...SHELL, savedInputs: [old] }], deleted: {} }, day).templates[0].savedInputs.length, 0);
});
test("前からある書きかけの枠を開いて閉じても、変更にならない", async (t) => {
  const w = await world(t, { saved: [entry("a", NAMES[0], "5", "書いた文")] });
  const ph = w.phone("now");
  await ph.settle();
  const before = JSON.stringify(ph.find(NAMES[0]));
  ph.open(NAMES[0]);
  ph.choose("s1", "a");
  ph.leave();
  assert.equal(JSON.stringify(ph.find(NAMES[0])), before);
  assert.equal(ph.state().dirty, false);
});

// ---- 自動の再試行 ----
const until = async (ok) => { for (let i = 0; i < 300 && !ok(); i++) await new Promise((r) => setTimeout(r, 10)); assert.ok(ok()); };
test("同期に失敗したら、何もしなくても再試行して届く", async (t) => {
  const w = await world(t, { saved: [entry("a", NAMES[0], "5")] });
  const ph = w.phone("now");
  await ph.settle();
  ph.flags.retries = true;
  ph.flags.online = false;
  ph.type(NAMES[0], "電波のない所で書いた文");
  await until(() => ph.state().lastError);
  assert.equal(ph.state().stuck, false);
  ph.flags.online = true;
  await until(() => w.frames()[NAMES[0]] === "電波のない所で書いた文" && !ph.state().lastError);
});
test("合言葉が違うときは、再試行せずに直してもらう", async (t) => {
  const w = await world(t, { saved: [] });
  const ph = w.phone("now", { "templateCopier.sync.v2": JSON.stringify({ secret: "ちがう".length + "x", version: null, deleted: {}, dirty: false }) });
  ph.flags.retries = true;
  await until(() => ph.state().lastError);
  assert.equal(ph.state().stuck, true);
  let tries = 0;
  const watch = () => { tries++; };
  ph.sync.onChange(watch);
  await new Promise((r) => setTimeout(r, 900));
  assert.equal(tries, 0);
});
