import test from "node:test";
import assert from "node:assert/strict";
import { world, staleMorning, typeDuringPcJob, entry } from "./harness.mjs";

const OLD = { server: "old", phoneVersion: "old", pcVersion: "old" };
const NOW = { server: "now", phoneVersion: "now", pcVersion: "now" };
const TODAY = { "架空 花子": "", "架空 次郎": "" };

// ---- 設計書3章の3つの試し。直す前のコードで失敗することも同じ手順で確かめる ----
async function openOnly(t, v) {
  const { w, phone } = await staleMorning(t, v);
  const ph = phone(true);
  await ph.settle();
  return { server: w.frames(), phone: ph.frames() };
}
async function touchBeforeSync(t, v) {
  const { w, phone } = await staleMorning(t, v);
  const ph = phone();
  ph.type("昨日 太郎", "昨日の文に追記");
  ph.flags.online = true;
  await ph.settle();
  return { server: w.frames(), phone: ph.frames() };
}
test("試し1 開いただけ", async (t) => {
  const r = await openOnly(t, NOW);
  assert.deepEqual(r.server, TODAY);
  assert.deepEqual(r.phone, TODAY);
});
test("試し2 同期前に前日の枠に触れた：当日の枠も書いた文も残る", async (t) => {
  const r = await touchBeforeSync(t, NOW);
  assert.deepEqual(r.server, { ...TODAY, "昨日 太郎": "昨日の文に追記" });
  assert.deepEqual(r.phone, r.server);
});
test("試し3 PCの取得から反映までの間にスマホで入力した", async (t) => {
  const r = await typeDuringPcJob(t, NOW);
  assert.deepEqual(r.server, { "架空 花子": "スマホで入力した文", "架空 次郎": "" });
  assert.deepEqual(r.phone, r.server);
});
test("直す前のコードでは試し2で当日の枠が全部消える", async (t) => {
  assert.deepEqual((await touchBeforeSync(t, OLD)).server, { "昨日 太郎": "昨日の文に追記" });
});
test("直す前のコードでは試し3でスマホの入力が消える", async (t) => {
  assert.equal((await typeDuringPcJob(t, OLD)).server["架空 花子"], "");
});

// ---- 消した枠 ----
test("枠を開いて閉じただけでは変更にならず、消した前日の枠は復活しない", async (t) => {
  const { w, phone } = await staleMorning(t, NOW);
  const ph = phone();
  ph.open("昨日 太郎");
  ph.leave();
  ph.flags.online = true;
  await ph.settle();
  assert.deepEqual(w.frames(), TODAY);
});
test("スマホで消した枠は、PCの反映と競合しても消えたまま", async (t) => {
  const w = await world(t, { saved: [entry("a", "架空 花子", "5", "文"), entry("b", "架空 次郎", "6")] });
  const [ph, pc, other] = [w.phone("now"), w.pc("now"), w.phone("now")];
  await Promise.all([ph.settle(), other.settle()]);
  await pc.pull();
  ph.remove("架空 花子");
  await ph.settle();
  await pc.add("--group", "7", "架空 三郎");
  await pc.push();
  await other.settle();
  assert.deepEqual(w.frames(), { "架空 次郎": "", "架空 三郎": "" });
  assert.deepEqual(other.frames(), w.frames());
});
test("PCが消すのと同時にスマホで書いた枠は、書いた文を残し、その後も消えない", async (t) => {
  const w = await world(t, { saved: [entry("a", "架空 花子", "5")] });
  const [ph, pc, other] = [w.phone("now"), w.pc("now"), w.phone("now")];
  await Promise.all([ph.settle(), other.settle()]);
  await pc.pull();
  pc.remove("架空 花子");
  await pc.push();
  await other.settle();
  assert.deepEqual(other.frames(), {});
  ph.type("架空 花子", "書いた文");
  await ph.settle();
  await other.settle();
  other.add(entry("z", "架空 四郎", "7"));
  await other.settle();
  await ph.settle();
  assert.deepEqual(w.frames(), { "架空 花子": "書いた文", "架空 四郎": "" });
  // And it can still be deleted for good afterwards.
  ph.remove("架空 花子");
  await ph.settle();
  await other.settle();
  assert.deepEqual(other.frames(), { "架空 四郎": "" });
  assert.deepEqual(w.frames(), { "架空 四郎": "" });
});

// ---- 定期作業 ----
test("定期作業：前日分を消して当日分を足し、文章を書き出せる", async (t) => {
  const { w, pc, phone } = await staleMorning(t, NOW);
  assert.deepEqual(w.frames(), TODAY);
  const ph = phone(true);
  await ph.settle();
  ph.type("架空 花子", "一次関数");
  await ph.settle();
  await pc.pull();
  assert.deepEqual((await pc.render()).map(({ name, group, filled, text }) => ({ name, group, filled, text })), [
    { name: "架空 花子", group: "5", filled: true, text: "一次関数良" },
    { name: "架空 次郎", group: "6", filled: false, text: "良" },
  ]);
  assert.match(await pc.push(), /no changes/);
});
test("templates.json の形は、授業日が付くほかは変わらない", async (t) => {
  const { w } = await staleMorning(t, NOW);
  const d = w.data();
  assert.deepEqual(Object.keys(d).sort(), ["deleted", "schema", "templates"]);
  assert.deepEqual(Object.keys(d.templates[0].savedInputs[0]).sort(), ["date", "group", "id", "name", "savedAt", "selections", "values"]);
  assert.equal(typeof d.deleted.y1, "number");
  assert.ok(!w.redis.x.includes("昨日"));
});

// ---- 両側の変更 ----
test("同じ枠の別々の欄を両側で変えたら両方残る", async (t) => {
  const w = await world(t, { saved: [entry("a", "架空 花子", "5")] });
  const [ph, pc] = [w.phone("now"), w.pc("now")];
  await ph.settle();
  await pc.pull();
  ph.type("架空 花子", "内容");
  await ph.settle();
  pc.edit((x) => { x.savedInputs[0].values.f2 = "課題"; x.savedInputs[0].group = "6"; });
  await pc.push();
  await ph.settle();
  const [s] = w.data().templates[0].savedInputs;
  assert.deepEqual([s.values, s.group], [{ f1: "内容", f2: "課題" }, "6"]);
  // The phone still has the entry open: typing on must not undo the PC's part.
  ph.write("内容の続き");
  await ph.settle();
  assert.deepEqual(w.data().templates[0].savedInputs[0].values, { f1: "内容の続き", f2: "課題" });
});
test("スマホで空に戻した枠は空のまま", async (t) => {
  const w = await world(t, { saved: [entry("a", "架空 花子", "5", "文")] });
  const ph = w.phone("now");
  await ph.settle();
  ph.type("架空 花子", "");
  await ph.settle();
  assert.deepEqual(w.frames(), { "架空 花子": "" });
});
test("同期が落ち着いたら、もう書き込まない", async (t) => {
  const { w, phone } = await staleMorning(t, NOW);
  const [a, b] = [phone(true), phone(true)];
  await a.settle(); await b.settle();
  const v = w.version();
  await a.settle(); await b.settle(); await a.settle();
  assert.equal(w.version(), v);
});
