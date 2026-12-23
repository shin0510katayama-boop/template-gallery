// PCツールの毎日の使い方と、アプリを閉じるときの送信。Names are fictional.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import FrameVault from "../frame-vault.js";
import Roster from "../roster.js";
import { world, entry, switched, day, NAMES } from "./harness.mjs";

const [HANAKO, JIRO, SABURO] = NAMES;
const all = (w) => w.data().templates[0].savedInputs;
const at = (e, n = 0) => ({ ...e, date: day(n) });

// ---- 書き出し ----
test("書き出し：今日の枠だけを出し、前の日と日付不明の未転記は件数と日付で知らせる", async (t) => {
  const w = await world(t, { saved: [
    at(entry("y", HANAKO, "5", "昨日の文"), -1), at(entry("y2", JIRO, "5"), -1), entry("u", SABURO, "6", "いつかの文"),
    at(entry("n", HANAKO, "5", "今日の文")), at(FrameVault.markDone(entry("d", JIRO, "6", "写した文")), -1),
  ] });
  const pc = w.pc("now");
  await pc.pull();
  assert.deepEqual((await pc.render()).map(({ name, date, done, filled, text }) => [name, date, done, filled, text]), [[HANAKO, day(), false, true, "今日の文良"]]);
  const said = await pc.notice();
  assert.match(said, new RegExp(`${day(-1)} 1件、日付不明 1件`));
  assert.doesNotMatch(said, /架空|の文/);
  assert.deepEqual((await pc.render("--date", day(-1))).map((x) => [x.name, x.text]), [[HANAKO, "昨日の文良"], [JIRO, "良"]]);
  assert.deepEqual((await pc.render("--date", "不明")).map((x) => [x.name, x.date]), [[SABURO, null]]);
  assert.deepEqual(await pc.render("--group", "6"), []);
  await assert.rejects(pc.render("--date", "昨日"), /YYYY-MM-DD/);
});
test("書き出し：残っている未転記がなければ、何も知らせない。転記済みには印が付く", async (t) => {
  const w = await world(t, { saved: [] });
  const pc = w.pc("now");
  await pc.pull();
  pc.edit((x) => x.savedInputs.push(FrameVault.markDone(at(entry("d", HANAKO, "5", "写した文")))));
  assert.deepEqual((await pc.render()).map((x) => x.done), [true]);
  assert.equal(await pc.notice(), "");
});

// ---- 授業日 ----
test("暗号化の前でも、日付なしで足した枠には当日の日付が付く。元からある枠には付かない", async (t) => {
  const w = await world(t, { saved: [entry("o", HANAKO, "5", "前からの文")] });
  const pc = w.pc("now");
  await pc.pull();
  pc.edit((x) => { x.savedInputs[0].values.f2 = "直した"; x.savedInputs.push(entry("h", JIRO, "5")); });
  await pc.push();
  assert.deepEqual(all(w).map((s) => [s.name, s.date]), [[HANAKO, undefined], [JIRO, day()]]);
  await pc.pull();
  assert.match(await pc.push(), /no changes/);
});

// ---- 枠を足す ----
test("空の「日付不明」の枠があっても、今日の枠を足せる。書いてある枠は消さず、足さなかったと知らせる", async (t) => {
  const w = await world(t, { saved: [entry("o", HANAKO, "5"), entry("p", JIRO, "5", "先週の文")] });
  const pc = w.pc("now");
  await pc.pull();
  const said = await pc.add("--group", "5", HANAKO, JIRO);
  assert.match(said, /added: 5 架空 花子\n/);
  assert.match(said, /日付不明.*1件/);
  await pc.push();
  assert.deepEqual(all(w).map((s) => [s.name, s.date, s.values.f1]), [[HANAKO, undefined, ""], [JIRO, undefined, "先週の文"], [HANAKO, day(), ""]]);
  assert.match(await pc.add("--group", "5", HANAKO), /added: -/);
});
test("担当に戻った生徒の空の枠は、今日の一覧に戻る。講が変わっていればそちらへ", async (t) => {
  const gone = (id, name, text = "") => ({ ...at(entry(id, name, "5講", text)), lesson: { no: id, koma: 5, start: "18:20", end: "19:30", grade: "中２", subjects: "英語", gone: true } });
  const w = await world(t, { saved: [gone("1", HANAKO), gone("2", JIRO), gone("3", SABURO, "書いた文")] });
  const pc = w.pc("now");
  const T = () => w.data().templates[0];
  await pc.pull();
  assert.ok(Roster.isHidden(T(), all(w)[0]));
  assert.match(await pc.add("--group", "5講", HANAKO, "--group", "6講", JIRO, SABURO), /added: -\nreturned: 架空 花子, 架空 次郎, 架空 三郎/);
  await pc.push();
  assert.equal(all(w).length, 3);
  assert.ok(all(w).every((s) => !Roster.isGone(s) && !Roster.isHidden(T(), s)));
  assert.deepEqual(all(w).map((s) => [s.group, s.lesson.start, s.lesson.subjects, s.values.f1]), [["5講", "18:20", "英語", ""], ["6講", undefined, "英語", ""], ["5講", "18:20", "英語", "書いた文"]]);
});

// ---- 手順書 ----
test("手順書にあるファイルだけを写しても、PCツールが動く", () => {
  const root = path.join(import.meta.dirname, "..");
  const doc = fs.readFileSync(path.join(root, "docs/baito-agent-handoff.md"), "utf8");
  const files = /1つ上のフォルダに (.+?) も置く/.exec(doc)[1].match(/[\w-]+\.js/g);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tools-only-"));
  try {
    fs.cpSync(path.join(root, "tools"), path.join(dir, "tools"), { recursive: true });
    for (const f of files) fs.copyFileSync(path.join(root, f), path.join(dir, f));
    fs.writeFileSync(path.join(dir, "templates.json"), JSON.stringify({ templates: [{ title: "指導報告書", body: "", fields: [], slots: [], savedInputs: [] }] }));
    const node = (...args) => execFileSync(process.execPath, args, { cwd: dir, encoding: "utf8", env: { ...process.env, TEMPLATE_SYNC_SECRET: "x", TEMPLATE_SYNC_URL: "http://127.0.0.1:9/api/sync" }, stdio: ["ignore", "pipe", "pipe"] });
    assert.match(node("tools/add-saved-inputs.mjs", "指導報告書", HANAKO), /added: 架空 花子/);
    assert.equal(JSON.parse(node("tools/render-saved-inputs.mjs", "指導報告書")).length, 1);
    assert.throws(() => node("tools/sync-cli.mjs", "push", "--dir", path.join(dir, "none")), /先に pull してください/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- 閉じるとき ----
const until = async (ok) => { for (let i = 0; i < 300 && !ok(); i++) await new Promise((r) => setTimeout(r, 10)); assert.ok(ok()); };
const quiet = (ms = 250) => new Promise((r) => setTimeout(r, ms));
for (const encrypted of [false, true]) {
  const mode = encrypted ? "暗号化" : "切り替え前";
  const start = async (t) => {
    if (encrypted) {
      const s = await switched(t);
      await s.ph.settle();
      return { ph: s.ph, pc: s.pc, texts: async () => Object.fromEntries((await s.held()).map((x) => [x.name, x.values])) };
    }
    const w = await world(t, { saved: [entry("a", HANAKO, "5", "前の文"), entry("b", JIRO, "6")] });
    const ph = w.phone("now");
    await ph.settle();
    return { ph, pc: w.pc("now"), texts: async () => Object.fromEntries(all(w).map((x) => [x.name, x.values])) };
  };
  test(`打ちかけのまま裏に回すと届き、画面は描き直さない（${mode}）`, async (t) => {
    const { ph, pc, texts } = await start(t);
    // Meanwhile the PC writes in another field of the same 枠, and in another 枠.
    await pc.pull();
    pc.edit((x) => { x.savedInputs[0].values.f2 = "PCの課題"; x.savedInputs[1].values.f1 = "PCの文"; });
    await pc.push();
    ph.flags.focused = true;
    ph.type(HANAKO, "打ちかけの文");
    await quiet();
    assert.notEqual((await texts())[HANAKO].f1, "打ちかけの文"); // still typing: waits
    const drawn = ph.drawn();
    ph.hide();
    await until(() => !ph.state().dirty && !ph.sync.syncing);
    assert.deepEqual([(await texts())[HANAKO], (await texts())[JIRO].f1], [{ f1: "打ちかけの文", f2: "PCの課題" }, "PCの文"]);
    assert.equal(ph.drawn(), drawn);
    // Back again, still in the field: what is typed next goes on from there.
    ph.hide(false);
    ph.write("打ちかけの文の続き");
    await quiet();
    assert.equal(ph.drawn(), drawn);
    ph.flags.focused = false;
    await until(() => !ph.state().dirty && !ph.sync.syncing && ph.drawn() > drawn);
    assert.deepEqual((await texts())[HANAKO], { f1: "打ちかけの文の続き", f2: "PCの課題" });
  });
  test(`裏に回すときに送れなくても、文は端末に残り、失敗とは出さず、次に届く（${mode}）`, async (t) => {
    const { ph, texts } = await start(t);
    ph.flags.focused = true;
    ph.type(HANAKO, "電波なしの文");
    ph.flags.online = false;
    ph.hide();
    await quiet();
    assert.equal(ph.state().dirty, true);
    assert.equal(ph.state().lastError, null);
    assert.match(ph.store["templateCopier.templates.v1"], /電波なしの文/);
    ph.flags.online = true;
    ph.hide(false);
    ph.flags.focused = false;
    await until(() => !ph.state().dirty);
    assert.equal((await texts())[HANAKO].f1, "電波なしの文");
  });
}
test("開いている枠がほかで消されていたら、裏に回しても画面の行き先を失わない", async (t) => {
  const w = await world(t, { saved: [entry("a", HANAKO, "5")] });
  const [ph, pc] = [w.phone("now"), w.pc("now")];
  await ph.settle();
  await pc.pull();
  pc.remove(HANAKO);
  await pc.push();
  ph.open(HANAKO);
  ph.add(entry("k", JIRO, "5")); // something to send
  ph.flags.focused = true;
  ph.hide();
  await quiet();
  ph.hide(false);
  ph.write("消された後に打った文");
  ph.flags.focused = false;
  await until(() => !ph.state().dirty);
  assert.equal(w.frames()[HANAKO], "消された後に打った文");
});
