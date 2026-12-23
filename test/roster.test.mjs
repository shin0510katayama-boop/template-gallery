// The 名簿 read from Comiru meeting the 枠 in the app. Fictional names, local servers only.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import Roster from "../roster.js";
import SyncMerge from "../sync-merge.js";
import Schedule from "../extension/schedule.js";
import { world, entry, report, switched, day } from "./harness.mjs";
import { CLASS, student, rowsOf } from "./comiru-page.mjs";

const TODAY = day();
const ROWS = rowsOf(CLASS);
const dated = (e, date = TODAY) => ({ ...e, date });
const plan = (saved, rows, deleted) => Roster.plan(report(saved), { date: TODAY, rows }, deleted);
const view = (entries) => entries.map((e) => [e.name, e.group, e.values.f1, !!e.lesson?.gone]);
const importInto = (ph, rows, more) => ph.sync.importRoster({ date: TODAY, live: true, rows, ...more });

test("新しい生徒には空の枠を足し、学年・科目・時間・番号を持たせる", () => {
  const { entries, counts, byKoma } = plan([], ROWS);
  assert.deepEqual(view(entries), [["架空 花子", "5講", "", false], ["架空 次郎", "5講", "", false], ["例示 三郎", "6講", "", false]]);
  assert.deepEqual(entries[1].lesson, { no: "90002", koma: 5, start: "18:20", end: "19:30", grade: "中学3年生", subjects: "英語" });
  assert.equal(entries[1].date, TODAY);
  assert.equal(counts.added, 3);
  assert.deepEqual(byKoma, [{ koma: 5, comiru: 2, app: 0 }, { koma: 6, comiru: 1, app: 0 }]);
  const again = plan(entries, ROWS);
  assert.deepEqual([again.entries, again.counts.same, again.counts.added], [entries, 3, 0]);
});
test("担当の入れ替わり：設計書の表のとおり", () => {
  const first = plan([], ROWS).entries;
  first[0].values.f1 = "入力済みの文";
  first[2].values.f1 = "移る人の文";
  // 花子（入力済み）と次郎（空）が外れ、三郎が6講から7講へ移り、新しい人が増えた
  const rows = rowsOf([{ ...CLASS[2], koma: 7 }, student(90004, "架空 四郎", 5)]);
  const { entries, counts } = plan(first, rows);
  assert.deepEqual(view(entries), [
    ["架空 花子", "5講", "入力済みの文", true], ["架空 次郎", "5講", "", true], ["例示 三郎", "7講", "移る人の文", false], ["架空 四郎", "5講", "", false],
  ]);
  assert.deepEqual([counts.goneWritten, counts.goneBlank, counts.moved, counts.added], [1, 1, 1, 1]);
  assert.deepEqual(entries.map((e) => Roster.isHidden(report([]), e)), [false, true, false, false]);
  const back = plan(entries, ROWS);
  assert.deepEqual(view(back.entries).slice(0, 3), [["架空 花子", "5講", "入力済みの文", false], ["架空 次郎", "5講", "", false], ["例示 三郎", "6講", "移る人の文", false]]);
  assert.equal(back.counts.returned, 2);
});
test("同じ生徒の2コマは別の枠のまま、講が変わったほうだけ動く", () => {
  const two = (a, b) => rowsOf([student(90001, "架空 花子", a), student(90001, "架空 花子", b)]);
  const first = plan([], two(5, 6)).entries;
  first[0].values.f1 = "5講の文";
  first[1].values.f1 = "6講の文";
  assert.deepEqual(view(plan(first, two(5, 7)).entries), [["架空 花子", "5講", "5講の文", false], ["架空 花子", "7講", "6講の文", false]]);
  assert.deepEqual(view(plan(first, two(6, 7)).entries), [["架空 花子", "7講", "5講の文", false], ["架空 花子", "6講", "6講の文", false]]);
});
test("手やPCで足した今日の枠は、はっきり同じ人のときだけ引き継ぐ", () => {
  const mine = [dated(entry("a", "架空花子", "5", "文A")), dated(entry("b", "例示", "6講", "文B")), dated(entry("c", "手で足した人", "5", "文C"))];
  const { entries, counts } = plan(mine, ROWS);
  assert.deepEqual(entries.map((e) => [e.id, e.name, e.values.f1, e.lesson?.no]).slice(0, 3), [["a", "架空花子", "文A", "90001"], ["b", "例示", "文B", "90003"], ["c", "手で足した人", "文C", undefined]]);
  assert.deepEqual(entries.map((e) => e.group), ["5講", "6講", "5", "5講"]);
  assert.deepEqual([counts.same, counts.added, counts.extra], [2, 1, 1]);
  // 同じ姓が2人いるときは、どちらの文か分からないので付けない
  const unsure = plan([dated(entry("x", "架空", "5", "だれかの文"))], ROWS);
  assert.deepEqual([unsure.entries[0].lesson, unsure.counts.added], [undefined, 3]);
  // 前日の枠や日付のない枠には触らない
  const old = [dated(entry("o", "架空 花子", "5", "昨日の文"), day(-1)), entry("n", "架空 次郎", "5", "日付なし")];
  assert.deepEqual(plan(old, ROWS).entries.slice(0, 2), old);
});
test("今日消した枠は、次の取り込みで戻さない", () => {
  const { entries } = plan([], ROWS);
  const next = plan(entries.slice(1), ROWS, { [entries[0].id]: Date.now() });
  assert.deepEqual([next.entries.length, next.counts.kept, next.counts.added], [2, 1, 0]);
});

test("取り込むと暗号化した保存場所に入り、スマホにも届く。入力は変わらない", async (t) => {
  const typed = [dated(entry("a", "架空 花子", "5", "スマホの文")), dated(entry("z", "手で足した人", "5", "手の文"))];
  const { w, ph, held, other } = await switched(t, typed);
  const desk = await other();
  ph.type("架空 花子", "取り込みの直前に打った文");
  await ph.settle();
  const done = await importInto(desk, ROWS);
  assert.equal(done.ok, true);
  assert.deepEqual([done.counts.same, done.counts.added, done.counts.extra], [1, 2, 1]);
  assert.doesNotMatch(JSON.stringify(done), /架空|例示|手で|9000/);
  await ph.settle();
  assert.deepEqual(ph.frames(), { "架空 花子": "取り込みの直前に打った文", "手で足した人": "手の文", "架空 次郎": "", "例示 三郎": "" });
  assert.equal((await held()).find((e) => e.name === "例示 三郎").lesson.no, "90003");
  assert.doesNotMatch(w.seen.join("") + JSON.stringify([...w.store.db].filter(([k]) => k.startsWith("template:vault"))), /架空|例示|90003|算数/);
  // 取り込みと同時にスマホで打っても、文も名簿も残る
  ph.type("架空 次郎", "同時に打った文");
  const moved = await importInto(desk, rowsOf([CLASS[0], { ...CLASS[1], koma: 7 }, CLASS[2]]));
  assert.equal(moved.counts.moved, 1);
  await ph.settle(); await desk.settle();
  const now = (await held()).find((e) => e.name === "架空 次郎");
  assert.deepEqual([now.group, now.values.f1], ["7講", "同時に打った文"]);
});
test("試しに読むだけなら、件数を返すだけで何も変えない", async (t) => {
  for (const encrypted of [true, false]) {
    let w, ph;
    const saved = [dated(entry("a", "架空 花子", "5", "文"))];
    if (encrypted) ({ w, ph } = await switched(t, saved));
    else { w = await world(t, { saved }); ph = w.phone("now"); }
    await ph.settle();
    const before = JSON.stringify([...w.store.db]);
    const done = await importInto(ph, ROWS, { live: false });
    assert.deepEqual([done.ok, done.counts.same, done.counts.added], [true, 1, 2]);
    assert.deepEqual({ ...done.byKoma[0] }, { koma: 5, comiru: 2, app: 1 });
    await importInto(ph, undefined, { live: false, fail: "試しの失敗" });
    assert.equal(JSON.stringify([...w.store.db]), before);
    assert.deepEqual(ph.frames(), { "架空 花子": "文" });
  }
});
test("読めなかったときは、理由だけがスマホにも届き、枠はそのまま", async (t) => {
  const { ph, held, other } = await switched(t, [dated(entry("a", "架空 花子", "5", "文"))]);
  const desk = await other();
  await importInto(desk, ROWS);
  const before = await held();
  assert.equal((await importInto(desk, undefined, { fail: "ログインが切れています" })).ok, true);
  assert.deepEqual(await held(), before);
  await ph.settle();
  const { imported } = JSON.parse(ph.store["templateCopier.templates.v1"])[0];
  assert.deepEqual([imported.ok, imported.reason, imported.okAt > 0], [false, "ログインが切れています", true]);
});
test("アプリ側の用意ができていなければ、何も変えずに理由を返す", async (t) => {
  const w = await world(t, { saved: [dated(entry("a", "架空 花子", "5", "文"))] });
  const ph = w.phone("now");
  await ph.settle();
  const before = JSON.stringify([...w.store.db]);
  assert.equal((await importInto(ph, ROWS)).code, "app_not_encrypted");
  assert.equal((await importInto(ph, ROWS, { live: false, date: day(-1) })).code, "date_mismatch");
  assert.equal((await importInto(ph, [{ ...ROWS[0], name: "" }], { live: false })).code, "unreadable_row");
  ph.flags.focused = true;
  assert.equal((await importInto(ph, ROWS)).code, "app_busy");
  ph.flags.focused = false;
  ph.flags.online = false;
  assert.equal((await importInto(ph, ROWS)).code, "app_sync");
  assert.equal(JSON.stringify([...w.store.db]), before);
});
test("取り込みの時刻は、同時に直したひな形の本文を巻き戻さない", () => {
  const base = report([]);
  const phone = { ...base, body: "直した本文", _mtime: 10 };
  const desk = { ...base, imported: { at: 5, ok: true, count: 1 }, _mtime: 20 };
  for (const [l, r] of [[phone, desk], [desk, phone]]) {
    const [out] = SyncMerge.merge({ templates: [{ ...base, _mtime: 1 }] }, { templates: [l] }, { templates: [r] }).templates;
    assert.deepEqual([out.body, out.imported.at], ["直した本文", 5]);
  }
});

test("読む時刻：12時と最初の授業の30分前。済んでいれば読まない", () => {
  const at = (hhmm, d = "2026-12-21") => Date.parse(`${d}T${hhmm}:00+09:00`);
  const ok = (hhmm, first = "18:20") => ({ date: "2026-12-21", at: at(hhmm), first });
  assert.equal(Schedule.due(at("10:00"), null), true);
  assert.equal(Schedule.next(at("10:00"), ok("10:00")), at("12:00"));
  assert.equal(Schedule.due(at("12:00"), ok("10:00")), true);
  assert.equal(Schedule.due(at("15:00"), ok("12:00")), false);
  assert.equal(Schedule.next(at("12:01"), ok("12:01")), at("17:50"));
  assert.equal(Schedule.due(at("17:50"), ok("12:01")), true);
  assert.equal(Schedule.due(at("20:00"), ok("17:51")), false);
  assert.equal(Schedule.next(at("20:00"), ok("17:51")), at("12:00", "2026-12-22"));
  assert.equal(Schedule.next(at("12:01"), null), at("12:45"));
  assert.equal(Schedule.next(at("12:01"), ok("12:01", null)), at("12:00", "2026-12-22"));
  assert.equal(Schedule.due(at("00:10", "2026-12-22"), ok("17:51")), true);
});
test("拡張機能の権限は一覧のページと自分のアプリだけ。通信もログも持たない", () => {
  const dir = new URL("../extension/", import.meta.url);
  const m = JSON.parse(fs.readFileSync(new URL("manifest.json", dir), "utf8"));
  assert.deepEqual(m.permissions, ["alarms", "storage", "scripting"]);
  assert.deepEqual(m.host_permissions, ["https://template-gallery-tan.vercel.app/*"]);
  const top = "https://comiru.jp/sakurasaku-izumoekiminami/top";
  assert.deepEqual(m.content_scripts.flatMap((c) => c.matches), [top, `${top}?*`]);
  assert.match(m.content_security_policy.extension_pages, /default-src 'none'.*connect-src 'none'/);
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".js"));
  for (const f of files) {
    const js = fs.readFileSync(new URL(f, dir), "utf8").replace(/^\s*\/\/.*$/gm, "");
    assert.doesNotMatch(js, /console\.|fetch\(|XMLHttpRequest|WebSocket|sendBeacon|innerHTML\s*=/, f);
    if (/reader|structure/.test(f)) assert.doesNotMatch(js, /\.click\(|\.submit\(|dispatchEvent|\.value\s*=[^=]/, f);
  }
  const codes = new Set(files.flatMap((f) => [...fs.readFileSync(new URL(f, dir), "utf8").matchAll(/(?:fail|stop)\("(\w+)"/g)].map((x) => x[1])));
  for (const c of [...fs.readFileSync(new URL("../sync.js", import.meta.url), "utf8").matchAll(/ok: false, code: "(\w+)"/g)]) codes.add(c[1]);
  const reasons = fs.readFileSync(new URL("reasons.js", dir), "utf8");
  for (const c of codes) assert.ok(reasons.includes(`  ${c}: `), c);
});
