import test from "node:test";
import assert from "node:assert/strict";
import FrameVault from "../frame-vault.js";
import { entry, world, SECRET, NAMES, TEXTS, frames, switched } from "./harness.mjs";

// ---- 鍵 ----
test("鍵：毎回違い、打ち間違いは見つけ、小文字や区切りの違いは受け入れる", async () => {
  const code = await FrameVault.newKey();
  assert.match(code, /^([0-9A-HJKMNP-TV-Z]{5}-){5}[0-9A-HJKMNP-TV-Z]{5}$/);
  assert.notEqual(code, await FrameVault.newKey());
  assert.equal((await FrameVault.parseKey(` ${code.toLowerCase().replaceAll("-", " ")} `)).code, code);
  for (let i = 0; i < code.length; i++) {
    if (code[i] === "-") continue;
    const typo = code.slice(0, i) + (code[i] === "7" ? "8" : "7") + code.slice(i + 1);
    await assert.rejects(FrameVault.parseKey(typo), { code: "bad_code" });
  }
  await assert.rejects(FrameVault.parseKey(SECRET), { code: "bad_code" });
});

// ---- 移行 ----
for (const from of ["スマホ", "PC"]) {
  test(`移行（${from}から）：枠の件数と全枠の文章が前後で一致する`, async (t) => {
    const w = await world(t, { saved: [...frames(), { ...entry("d", "架空 四郎", ""), selections: {} }], deleted: { old: Date.now() - 1000 } });
    const pc = w.pc("now");
    await pc.pull();
    const before = [pc.view(), await pc.render("--date", "不明")];
    const code = await FrameVault.newKey();
    pc.setKey(code);
    if (from === "PC") assert.match(await pc.cli("migrate"), /4件/);
    else {
      const ph = w.phone("now");
      await ph.sync.setKey(code);
      assert.equal(await ph.sync.encrypt(), 4);
    }
    await pc.pull();
    assert.deepEqual([pc.view(), await pc.render("--date", "不明")], before);
    assert.equal(before[1].length, 4);
    assert.match(await pc.push(), /no changes/);
    assert.match(await pc.cli("status"), /暗号化[\s\S]*4件/);
  });
}
for (const [op, when] of [["vault:create", "before"], ["vault:create", "after"], ["vault:write", "before"], ["vault:write", "after"], ["vault:GET", "before"], ["vault:activate", "before"]]) {
  test(`移行を途中で止めても元のデータはそのまま（${op} の${when === "before" ? "前" : "後"}）`, async (t) => {
    const w = await world(t, { saved: frames() });
    const ph = w.phone("now");
    await ph.settle();
    await ph.sync.setKey(await FrameVault.newKey());
    const before = [w.redis.d, w.version()];
    w.fault = (x) => (x === op ? when : null);
    await assert.rejects(ph.sync.encrypt());
    assert.deepEqual([w.redis.d, w.version()], before);
    w.fault = null;
    // Everyone carries on as before, and a second try works.
    const old = w.phone("old");
    await old.settle();
    old.type(NAMES[1], "続き");
    await old.settle();
    assert.equal(await ph.sync.encrypt(), 3);
    assert.deepEqual(ph.frames(), { ...TEXTS, [NAMES[1]]: "続き" });
    // What the failed attempt left behind goes away by itself.
    w.laterDays(2);
    w.store.dump();
    assert.equal([...w.store.db.keys()].filter((k) => /:meta$/.test(k)).length, 1);
  });
}
test("切り替えの返事だけ届かなくても、次の同期で切り替わる", async (t) => {
  const w = await world(t, { saved: frames() });
  const ph = w.phone("now");
  await ph.settle();
  await ph.sync.setKey(await FrameVault.newKey());
  w.fault = (x) => (x === "vault:activate" ? "after" : null);
  await assert.rejects(ph.sync.encrypt());
  w.fault = null;
  ph.type(NAMES[1], "続き");
  await ph.settle();
  assert.equal(ph.state().mode, "vault");
  assert.deepEqual(ph.frames(), { ...TEXTS, [NAMES[1]]: "続き" });
});
test("移行の途中で古い画面が書いたら切り替えず、やり直すとその文も入る", async (t) => {
  const w = await world(t, { saved: frames() });
  const [ph, old] = [w.phone("now"), w.phone("old")];
  await ph.settle(); await old.settle();
  await ph.sync.setKey(await FrameVault.newKey());
  let wrote;
  w.fault = (x) => { if (x === "vault:write" && !wrote) { old.type(NAMES[1], "割り込み"); wrote = old.settle(); } return null; };
  // Hold the switch until the old screen's write has landed.
  const client = await FrameVault.connect({ code: ph.sync.keyCode(), url: w.vaultUrl, fetch: async (u, o) => { if (/activate/.test(o.body || "")) await wrote; return fetch(u, o); } });
  await assert.rejects(client.moveIn({ secret: SECRET, source: w.data(), from: { sync: w.version() } }), { code: "changed" });
  assert.equal(w.frames()[NAMES[1]], "割り込み");
  await ph.settle();
  await ph.sync.encrypt();
  assert.equal(ph.frames()[NAMES[1]], "割り込み");
});

// ---- 元に戻す ----
test("元の場所に戻す：切り替え後に書いた分も持って戻り、古い画面も使える", async (t) => {
  const { w, ph, pc } = await switched(t);
  ph.type(NAMES[1], "切り替え後の文");
  await ph.settle();
  // Stopped half way: still switched over, and it can simply be run again.
  w.fault = (x) => (x === "vault:close" ? "before" : null);
  await assert.rejects(pc.cli("rollback"));
  w.fault = null;
  await ph.settle();
  assert.equal(ph.state().mode, "vault");
  assert.match(await pc.cli("rollback"), /3件を書き戻し/);
  const want = { ...TEXTS, [NAMES[1]]: "切り替え後の文" };
  assert.deepEqual(w.frames(), want);
  const old = w.phone("old");
  await old.settle();
  assert.deepEqual(old.frames(), want);
  await ph.settle();
  assert.equal(ph.state().mode, "sync");
  // And over again.
  assert.equal(await ph.sync.encrypt(), 3);
});
test("元の読めるデータは、はっきり頼んだときだけ消える", async (t) => {
  const { w, pc, ph } = await switched(t);
  await assert.rejects(pc.cli("finish"), /元に戻せません/);
  assert.ok(w.store.dump().includes(NAMES[0]));
  await pc.cli("finish", "--yes");
  assert.ok(!w.store.dump().includes(NAMES[0]));
  await ph.settle();
  assert.deepEqual(ph.frames(), TEXTS);
  assert.match(await pc.cli("rollback"), /3件/);
  assert.deepEqual(w.frames(), TEXTS);
});
