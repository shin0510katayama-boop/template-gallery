// 2台で同じ欄を書いたとき、どちらの文も消えないこと。Names are fictional.
import test from "node:test";
import assert from "node:assert/strict";
import SyncMerge from "../sync-merge.js";
import FrameVault from "../frame-vault.js";
import Roster from "../roster.js";
import Report from "../report.js";
import { world, entry, report, switched, day, NAMES } from "./harness.mjs";

const [HANAKO, JIRO] = NAMES;
const at = (e, n = 0) => ({ ...e, date: day(n) });
const until = async (ok) => { for (let i = 0; i < 300 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 10)); assert.ok(await ok()); };
const quiet = (ms = 250) => new Promise((r) => setTimeout(r, ms));
/** Every text held for one field, wherever it is kept. */
const texts = (list, field = "f1") => list.map((s) => s.values[field]).filter(Boolean).join("\n");
const has = (list, ...wanted) => { for (const x of wanted) assert.ok(texts(list).includes(x), `「${x}」が消えた：${JSON.stringify(list.map((s) => [s.name, s.values]))}`); };

for (const encrypted of [false, true]) {
  const mode = encrypted ? "暗号化" : "切り替え前";
  const start = async (t, text = "前の文") => {
    const saved = [at(entry("a", HANAKO, "5", text)), at(entry("b", JIRO, "5"))];
    const s = encrypted ? await switched(t, saved) : null;
    const w = s ? s.w : await world(t, { saved });
    const a = s ? s.ph : w.phone("now");
    await a.settle();
    const b = s ? await s.other() : w.phone("now");
    await b.settle();
    const held = async () => (s ? s.held() : w.data().templates[0].savedInputs);
    /** Both devices up to date; what they and the server hold is the same. */
    const level = async () => {
      for (const p of [a, b, a]) await p.settle();
      const now = await held();
      for (const p of [a, b]) assert.deepEqual(p.frames(), Object.fromEntries(now.map((x) => [x.name, x.values.f1])));
      return now;
    };
    return { w, a, b, other: s && s.other, pc: s ? s.pc : w.pc("now"), held, level };
  };

  test(`同じ欄を2台で書いても、両方の文が残る（${mode}）`, async (t) => {
    const { a, b, level } = await start(t);
    a.flags.online = false;
    a.type(HANAKO, "スマホの文");
    await quiet(20);
    b.type(HANAKO, "PCの文");
    await b.settle();
    a.flags.online = true;
    const now = await level();
    has(now, "スマホの文", "PCの文");
    assert.equal(now[0].values.f1, "PCの文"); // the later one stays where it was
    assert.equal(now.length, 3);
    assert.deepEqual([now[1].name, now[1].group, now[1].date, now[1].values.f1], [`${HANAKO}（別の端末の文）`, "5", day(), "スマホの文"]);
  });
  test(`別々の欄を書いたら、両方がその枠に残り、枠は増えない（${mode}）`, async (t) => {
    const { a, b, level } = await start(t);
    a.type(HANAKO, "スマホの文", "f1");
    b.type(HANAKO, "PCの課題", "f2");
    const now = await level();
    assert.deepEqual([now.length, now[0].values], [2, { f1: "スマホの文", f2: "PCの課題" }]);
  });
  test(`片方がもう片方の続きなら、長いほうだけでよい（${mode}）`, async (t) => {
    const { a, b, level } = await start(t);
    a.type(HANAKO, "前の文と続き");
    b.type(HANAKO, "前の文と続きのさらに続き");
    const now = await level();
    assert.deepEqual([now.length, now[0].values.f1], [2, "前の文と続きのさらに続き"]);
  });
  test(`裏にいる間に届いた文を見ないまま書き足しても、両方の文が残る（${mode}）`, async (t) => {
    const { a, b, level } = await start(t);
    a.open(HANAKO);
    a.flags.focused = true;
    b.type(HANAKO, "PCで書き直した文");
    await b.settle();
    a.write("課題", "f2"); // something to send, so that hiding syncs
    a.hide();
    await until(() => a.find(HANAKO).values.f1 === "PCで書き直した文" && !a.sync.syncing);
    a.hide(false);
    // The field still shows 前の文, and that is what gets written on.
    a.write("前の文、スマホで続き");
    a.write("前の文、スマホで続きの続き");
    a.flags.focused = false;
    const now = await level();
    has(now, "前の文、スマホで続きの続き", "PCで書き直した文");
    assert.equal(now[0].values.f1, "前の文、スマホで続きの続き");
    assert.equal(now.length, 3);
  });
  test(`何度ぶつかっても、控えの枠は1つで、どの文も残る。控えは消せる（${mode}）`, async (t) => {
    const { a, b, level } = await start(t);
    for (const n of [1, 2]) {
      a.type(HANAKO, `スマホ${n}回目`);
      await quiet(20);
      b.type(HANAKO, `PC${n}回目`);
      await level();
    }
    let now = await level();
    has(now, "スマホ1回目", "スマホ2回目", "PC2回目");
    assert.equal(now.length, 3);
    a.remove(now[1].name);
    now = await level();
    assert.equal(now.length, 2);
    // Deleted, yet the next one is kept again.
    a.type(HANAKO, "スマホ3回目");
    await quiet(20);
    b.type(HANAKO, "PC3回目");
    has(await level(), "スマホ3回目", "PC3回目");
  });
  test(`送った返事が届かなくても、同時に書き込まれても、両方の文が残り、控えは増えない（${mode}）`, async (t) => {
    const { w, a, b, level } = await start(t);
    a.type(HANAKO, "スマホの文");
    await quiet(20);
    b.type(HANAKO, "PCの文");
    let cut = 1;
    w.fault = (op) => (/PUT|write/.test(op) && cut-- > 0 ? "after" : null);
    await Promise.all([a.settle().catch(() => {}), b.settle().catch(() => {})]);
    w.fault = null;
    const now = await level();
    has(now, "スマホの文", "PCの文");
    assert.equal(now.length, 3);
  });
  test(`PCの道具とスマホがぶつかっても両方が残り、書き出しには控えを混ぜない（${mode}）`, async (t) => {
    const { a, pc, held } = await start(t);
    await pc.pull();
    a.type(HANAKO, "スマホの文");
    await a.settle();
    await quiet(20);
    pc.edit((x) => { x.savedInputs[0].values.f1 = "道具の文"; });
    await pc.push();
    has(await held(), "スマホの文", "道具の文");
    assert.deepEqual((await pc.render()).map((x) => x.name), [HANAKO, JIRO]);
    const said = await pc.notice();
    assert.match(said, /別に残した枠：1件/);
    assert.doesNotMatch(said, /架空|の文」/);
    assert.match(await pc.add("--group", "5", HANAKO), /added: -/);
  });

  // ---- 控えの枠そのものを直す ----
  const OTHER = `${HANAKO}（別の端末の文）`;
  const clash = async (t) => {
    const s = await start(t);
    s.a.type(HANAKO, "スマホの文");
    await quiet(20);
    s.b.type(HANAKO, "PCの文");
    assert.equal((await s.level())[1].values.f1, "スマホの文");
    return s;
  };
  /** B rewrites the kept text while A is away with that field open; A comes back to the old one. */
  const rewritten = async (s, text) => {
    s.a.flags.focused = true;
    s.b.type(OTHER, text);
    await s.b.settle();
    s.a.write(`課題 ${text}`, "f2");
    s.a.hide();
    await until(() => s.a.find(OTHER).values.f1.includes(text) && !s.a.sync.syncing);
    s.a.hide(false);
  };
  test(`控えの枠で、裏にいる間に届いた文を見ないまま書き足しても、両方の文が残る（${mode}）`, async (t) => {
    const s = await clash(t);
    s.a.open(OTHER);
    await rewritten(s, "PCで直した控え");
    for (const x of ["スマホの文、続", "スマホの文、続き", "スマホの文、続きの続き"]) s.a.write(x);
    has([s.a.find(OTHER)], "スマホの文、続きの続き", "PCで直した控え");
    // Away and back once more, with yet another text arriving, before anything is drawn.
    await rewritten(s, "PCでまた直した控え");
    s.a.write("スマホの文、続きの続きの終わり");
    s.a.flags.focused = false;
    const now = await s.level();
    has(now, "スマホの文、続きの続きの終わり", "PCでまた直した控え");
    assert.equal(now.length, 3);
    // Drawn by now: what is emptied stays empty.
    s.a.type(OTHER, "");
    assert.equal((await s.level())[1].values.f1, "");
  });
  test(`控えの枠で、見えている古い文や自分が書いた文を消しても、届いた文は残る（${mode}）`, async (t) => {
    const s = await clash(t);
    s.a.open(OTHER);
    await rewritten(s, "PCで直した控え");
    s.a.write("");
    s.a.write("書きかけ");
    s.a.write("");
    s.a.flags.focused = false;
    assert.equal((await s.level())[1].values.f1, "PCで直した控え");
  });
  test(`控えの枠を3台で直し続けても、文は消えず、同じ文は増えない（${mode}）`, async (t) => {
    const s = await clash(t);
    const c = s.other ? await s.other() : s.w.phone("now");
    await c.settle();
    const all3 = [s.a, s.b, c];
    const wrote = [];
    let kept = "";
    for (let n = 1; n <= 5; n++) {
      for (const p of all3) p.flags.online = false;
      for (const [i, p] of all3.entries()) {
        const text = `<${n}回目${i}>`;
        wrote.push(text);
        p.type(OTHER, p.find(OTHER).values.f1 + text);
        await quiet(5);
      }
      for (const p of all3) p.flags.online = true;
      for (let i = 0; i < 2; i++) for (const p of all3) await p.settle();
      kept = (await s.held()).find((x) => x.other).values.f1;
      for (const x of wrote) assert.ok(kept.includes(x), `${x} が消えた`);
    }
    const lines = kept.split("\n");
    assert.equal(new Set(lines).size, lines.length); // no line twice
    assert.ok(lines.length <= 1 + wrote.length && kept.length < 1000, `${lines.length}行 ${kept.length}字`);
    assert.equal((await s.held()).length, 3);
  });
}

// ---- 決まり ----
const merge = (base, l, r, more = {}) => SyncMerge.merge(base && { templates: [report([base])] }, { templates: [report([l])], ...more }, { templates: [report([r])] }).templates[0].savedInputs;
const e = (text, savedAt, more = {}) => ({ ...at(entry("a", HANAKO, "5", text, savedAt)), ...more });
test("前回の内容が分からない端末でも、食い違う文は両方残る", () => {
  has(merge(null, e("こちら", 1), e("あちら", 2)), "こちら", "あちら");
  assert.equal(merge(null, e("", 3), e("あちら", 2)).length, 1);
});
test("片方だけが書き直したり消したりしたときは、控えを作らない", () => {
  assert.equal(merge(e("元", 1), e("書き直し", 2), e("元", 1)).length, 1);
  assert.deepEqual(merge(e("元", 1), e("", 2), e("元", 1)).map((x) => x.values.f1), [""]);
});
test("控えの枠どうしがぶつかったら、控えの中に両方を並べる", () => {
  const other = { other: "z" };
  const out = merge(e("元", 1, other), e("こちら", 2, other), e("あちら", 3, other));
  assert.equal(out.length, 1);
  has(out, "こちら", "あちら");
});
test("名簿の取り込みは控えの枠を生徒と数えず、触らない", () => {
  const list = merge(e("元", 1), e("こちら", 2), e("あちら", 3));
  const rows = [{ no: "n1", koma: 5, start: "18:20", end: "19:30", name: HANAKO, grade: "中２", subjects: "英語" }];
  const p = Roster.plan(report(list), { date: day(), rows });
  assert.deepEqual([p.counts.same, p.counts.added, p.counts.extra, p.byKoma], [1, 0, 0, [{ koma: 5, comiru: 1, app: 1 }]]);
  assert.deepEqual(p.entries[1], list[1]);
});
test("「あり」で出る欄の文も、控えの枠で見える", () => {
  const T = (x) => ({ ...report([x]), body: "〔内容〕【課題】〔課題〕", slots: [{ id: "s1", label: "課題", options: [{ id: "a", label: "なし", text: "" }, { id: "b", label: "あり", text: "課題" }] }] });
  const x = (text, savedAt) => ({ ...e("", savedAt), values: { f1: "", f2: text }, selections: { s1: text ? "b" : "a" } });
  const [t] = SyncMerge.merge({ templates: [T(x("", 1))] }, { templates: [T(x("こちら", 2))] }, { templates: [T(x("あちら", 3))] }).templates;
  assert.equal(t.savedInputs[1].values.f2, "こちら");
  assert.ok(Report.isUsed(t, t.savedInputs[1], t.fields[1]));
  assert.equal(FrameVault.isDone(t.savedInputs[1]), false);
});
