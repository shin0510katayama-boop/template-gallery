import test from "node:test";
import assert from "node:assert/strict";
import { world, staleMorning, typeDuringPcJob, entry } from "./harness.mjs";

const NOW = { server: "now", phoneVersion: "now", pcVersion: "now" };
const TODAY = { "架空 花子": "", "架空 次郎": "" };

// ---- 古い版との混在 ----
for (const touch of [false, true]) {
  test(`古い画面＋新しいサーバー：${touch ? "前日の枠に書いても" : "開いて閉じただけなら"}当日の枠は消えない`, async (t) => {
    const { w, phone } = await staleMorning(t, { ...NOW, phoneVersion: "old" });
    const ph = phone();
    if (touch) ph.type("昨日 太郎", "昨日の文に追記");
    else { ph.open("昨日 太郎"); ph.leave(); }
    ph.flags.online = true;
    await ph.settle();
    assert.deepEqual(w.frames(), touch ? { ...TODAY, "昨日 太郎": "昨日の文に追記" } : TODAY);
    assert.deepEqual(ph.frames(), w.frames());
  });
}
test("古いツール＋新しいサーバー：枠は減らず、スマホの入力も消えない", async (t) => {
  const v = { ...NOW, pcVersion: "old" };
  assert.deepEqual((await typeDuringPcJob(t, v)).server, { "架空 花子": "スマホで入力した文", "架空 次郎": "" });
  const { w } = await staleMorning(t, v);
  assert.deepEqual(w.frames(), { "昨日 太郎": "昨日の文", ...TODAY });
});
test("古い画面が消した記録を持ち回っても、書き直して戻った枠は消えない", async (t) => {
  const w = await world(t, { saved: [entry("a", "架空 花子", "5")] });
  const [ph, old, pc] = [w.phone("now"), w.phone("old"), w.pc("now")];
  await ph.settle();
  await pc.pull(); pc.remove("架空 花子"); await pc.push();
  await old.settle();
  ph.type("架空 花子", "書いた文");
  await ph.settle();
  old.add(entry("z", "架空 四郎", "7"));
  await old.settle();
  await ph.settle();
  assert.deepEqual(w.frames(), { "架空 花子": "書いた文", "架空 四郎": "" });
});
test("新しいツール＋古いサーバー（ツールを先に入れた間）：今までどおり動く", async (t) => {
  const { w, pc, phone } = await staleMorning(t, { server: "old", phoneVersion: "old", pcVersion: "now" });
  assert.deepEqual(w.frames(), TODAY);
  w.useServer("now");
  const ph = phone();
  ph.open("昨日 太郎"); ph.leave();
  ph.flags.online = true;
  await ph.settle();
  assert.deepEqual(w.frames(), TODAY);
  await pc.pull();
  assert.match(await pc.push(), /no changes/);
});
test("古い版から更新した直後の画面：未送信の入力も当日の枠も残る", async (t) => {
  const { w, phone } = await staleMorning(t, { ...NOW, phoneVersion: "old" });
  const before = phone();
  before.type("昨日 太郎", "未送信の文");
  const ph = w.phone("now", before.store);
  await ph.settle();
  assert.deepEqual(w.frames(), { ...TODAY, "昨日 太郎": "未送信の文" });
});
test("元の版に戻しても、新しい画面とデータはそのまま使える", async (t) => {
  const { w, phone } = await staleMorning(t, NOW);
  w.useServer("old");
  const ph = phone(true);
  await ph.settle();
  ph.type("架空 花子", "文");
  await ph.settle();
  const old = w.phone("old", ph.store);
  await old.settle();
  assert.deepEqual(old.frames(), { "架空 花子": "文", "架空 次郎": "" });
});
