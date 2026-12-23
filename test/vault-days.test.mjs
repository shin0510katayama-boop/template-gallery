import test from "node:test";
import assert from "node:assert/strict";
import FrameVault from "../frame-vault.js";
import { entry, report, NAMES, TEXTS, frames, day, switched } from "./harness.mjs";

// ---- 切り替えた後 ----
test("段階1の試しは、切り替えた後も同じ結果になる", async (t) => {
  const { w, ph, pc, texts, other } = await switched(t);
  const stale = await other();
  // The PC job runs while a phone writes, and another phone is still on old data.
  await pc.pull();
  ph.type(NAMES[1], "スマホで入力した文");
  await ph.settle();
  await pc.add("--group", "7", "架空 五郎");
  await pc.push();
  stale.flags.online = false;
  stale.type(NAMES[0], "書き足し");
  stale.flags.online = true;
  await stale.settle();
  await ph.settle();
  const want = { [NAMES[0]]: "書き足し", [NAMES[1]]: "スマホで入力した文", [NAMES[2]]: TEXTS[NAMES[2]], "架空 五郎": "" };
  assert.deepEqual(await texts(), want);
  assert.deepEqual(ph.frames(), want);
  ph.remove(NAMES[2]);
  await ph.settle();
  await stale.settle();
  assert.ok(!(NAMES[2] in await texts()));
  assert.ok(!(NAMES[2] in stale.frames()));
  const rev = w.store.dump();
  await ph.settle(); await stale.settle();
  assert.equal(w.store.dump(), rev);
});
test("古い画面と古いツールは書き込めず、更新して鍵を入れると未送信の文も入る", async (t) => {
  const { w, code, texts } = await switched(t);
  const before = w.redis.d;
  const old = w.phone("old", { "templateCopier.templates.v1": JSON.stringify([report(frames())]) });
  old.type(NAMES[1], "古い画面の文");
  await assert.rejects(old.settle(), /423|settle/);
  await assert.rejects(w.pc("old").pull(), /423/);
  assert.equal(w.redis.d, before);
  const updated = w.phone("now", old.store);
  await assert.rejects(updated.settle(), /鍵がありません/);
  await updated.sync.setKey(code);
  await updated.settle();
  assert.deepEqual(await texts(), { ...TEXTS, [NAMES[1]]: "古い画面の文" });
});

// ---- 過去の枠 ----
test("前日の枠：転記済みは過去へ移り30日後に消え、未転記は消えない", async (t) => {
  const { w, ph, pc, held, texts } = await switched(t, []);
  await pc.pull();
  await pc.add("--group", "5", ...NAMES);
  await pc.push();
  await ph.settle();
  ph.type(NAMES[0], "転記した文");
  ph.type(NAMES[1], "未転記の文");
  await ph.settle();
  assert.ok((await held()).every((s) => s.date === day() && !FrameVault.isPast(s)));

  // Next noon: the job removes what is in Comiru, and the same names are on again.
  w.laterDays(1);
  await pc.pull();
  pc.remove(NAMES[0], NAMES[2]);
  await pc.add("--group", "6", NAMES[0], NAMES[1]);
  await pc.push();
  const list = await held();
  const [kept, waiting, ...today] = list;
  assert.equal(list.length, 4);
  assert.ok(FrameVault.isPast(kept) && FrameVault.isDone(kept) && kept.values.f1 === "転記した文");
  assert.ok(FrameVault.isPast(waiting) && !FrameVault.isDone(waiting));
  assert.deepEqual(today.map((s) => [s.name, s.date]), [[NAMES[0], day()], [NAMES[1], day()]]);
  // The job no longer sees what it finished with, and still sees the rest.
  await pc.pull();
  assert.deepEqual((await pc.render()).map((x) => x.text), ["良", "良"]);
  assert.deepEqual((await pc.render("--date", day(-1))).map((x) => x.text.slice(0, 5)), ["未転記の文"]);
  assert.match(await pc.push(), /no changes/);

  w.laterDays(29); // 30 days after the lesson: still there
  await ph.settle();
  assert.equal((await held()).length, 4);
  w.laterDays(1);
  await ph.settle();
  assert.ok(!(await held()).some((s) => s.values.f1 === "転記した文"));
  w.laterDays(200);
  await ph.settle();
  assert.deepEqual(await texts(), { [NAMES[1]]: "未転記の文" });
});
test("転記済みにした後で書き足した枠は、未転記に戻り消えない", async (t) => {
  const { w, ph, pc, held } = await switched(t, [{ ...entry("a", NAMES[0], "5", "文"), date: day(-1) }]);
  await pc.pull();
  pc.remove(NAMES[0]);
  await pc.push();
  assert.ok(FrameVault.isDone((await held())[0]));
  await ph.settle();
  ph.type(NAMES[0], "書き足した文");
  await ph.settle();
  assert.ok(!FrameVault.isDone((await held())[0]));
  w.laterDays(100);
  await ph.settle();
  assert.deepEqual(ph.frames(), { [NAMES[0]]: "書き足した文" });
});
test("日付の分からない枠は、勝手に消えない", async (t) => {
  const { w, ph } = await switched(t);
  w.laterDays(400);
  await ph.settle();
  assert.deepEqual(ph.frames(), TEXTS);
});

// ---- 控えと復元 ----
test("控えは1日1件、30日分だけ残る", async (t) => {
  const { w, ph, client } = await switched(t);
  for (let i = 0; i < 34; i++) {
    ph.type(NAMES[1], `${i}日目`); await ph.settle();
    ph.type(NAMES[1], `${i}日目の終わり`); await ph.settle();
    w.laterDays(1);
  }
  ph.type(NAMES[1], "今日"); await ph.settle();
  const { days } = await client.read();
  assert.deepEqual([days.length, days[0], days.at(-1)], [30, day(-30), day(-1)]);
  const last = await client.read({ day: day(-1) });
  assert.equal(last.data.templates[0].savedInputs.find((s) => s.name === NAMES[1]).values.f1, "33日目の終わり");
  w.store.dump();
  assert.ok([...w.store.db.keys()].filter((k) => /:day:/.test(k)).length <= 31);
});
test("控えから、消えた枠と空になった枠を戻す。今の枠は消えない", async (t) => {
  const { w, ph, pc, texts, other } = await switched(t);
  const second = await other();
  w.laterDays(1);
  ph.remove(NAMES[0]);
  ph.type(NAMES[2], "");
  ph.type(NAMES[1], "今日の文");
  ph.add({ ...entry("n", "架空 六郎", "5"), date: day() });
  await ph.settle();
  const [yesterday] = await ph.sync.copies();
  const found = await ph.sync.compareWith(yesterday);
  assert.deepEqual([...found].map((x) => [x.entry.name, x.kind, x.suggested]), [[NAMES[0], "missing", true], [NAMES[2], "emptied", true]]);
  ph.sync.restore(found.filter((x) => x.kind === "missing"), yesterday);
  await ph.settle();
  assert.match(await pc.cli("restore", yesterday), /1件を戻しました/);
  await ph.settle(); await second.settle();
  const want = { ...TEXTS, [NAMES[1]]: "今日の文", "架空 六郎": "" };
  assert.deepEqual(await texts(), want);
  assert.deepEqual(second.frames(), want);
  // Doing it again does not make doubles.
  assert.match(await pc.cli("restore", yesterday), /^0件/);
});
