import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import FrameVault from "../frame-vault.js";
import { SECRET, NAMES, TEXTS, switched } from "./harness.mjs";

// ---- サーバーに見えるもの ----
test("サーバーの保存内容・受け取った通信・ログに、名前も文も鍵も出ない", async (t) => {
  const logged = [];
  const real = { out: process.stdout.write, err: process.stderr.write };
  for (const [k, s] of [["out", process.stdout], ["err", process.stderr]]) s.write = (x, ...r) => { logged.push(String(x)); return real[k].call(s, x, ...r); };
  try {
    const { w, code, ph, pc, texts } = await switched(t);
    ph.type(NAMES[1], "秘密の文");
    await ph.settle();
    await pc.pull();
    await pc.add("--group", "7", "架空 五郎");
    const said = await pc.push();
    w.laterDays(1);
    ph.type(NAMES[1], "秘密の文の続き");
    await ph.settle();
    assert.equal((await texts())["架空 五郎"], "");
    assert.match(await pc.cli("finish", "--yes"), /消しました/);
    const { token } = await FrameVault.connect({ code, url: "" });
    const visible = { 保存: w.store.dump(), 通信: w.seen.join("\n"), ログ: logged.join("\n") + said };
    for (const [where, text] of Object.entries(visible)) {
      for (const word of ["架空", "花子", "五郎", "秘密", "一次関数", "指導報告書", "2026-", ...code.split("-"), code.replaceAll("-", "")]) {
        if (where === "保存" && word === "2026-") continue; // the days of the copies
        if (where === "ログ" && word === "指導報告書") continue; // push names the template it changed
        if (where !== "保存" && word === "2026-") continue;
        assert.ok(!text.includes(word), `${where} に出ている`);
        assert.ok(!text.includes(Buffer.from(word).toString("base64").replace(/=+$/, "").slice(0, -1)) || word.length < 5, `${where} に出ている（符号化）`);
      }
    }
    assert.ok(!visible.保存.includes(token));
    assert.ok(!visible.ログ.includes(token));
  } finally { process.stdout.write = real.out; process.stderr.write = real.err; }
});
test("暗号化されていない内容は、サーバーが受け取らない", async (t) => {
  const { w, client } = await switched(t);
  const { vid, rev } = await client.read();
  const post = (puts) => fetch(w.vaultUrl, { method: "POST", headers: { Authorization: `Bearer ${client.token}` }, body: JSON.stringify({ op: "write", vid, rev, puts, dels: [] }) });
  for (const puts of [{ ["0".repeat(32)]: "架空 花子" }, { 架空: "AAAAAAAAAAAAAAAA.AAAA" }, { ["0".repeat(32)]: { name: "x" } }]) {
    const res = await post(puts);
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: "bad_request" });
  }
});
test("合言葉だけ、違う鍵、鍵なしでは読めない", async (t) => {
  const { w, ph } = await switched(t);
  const status = async (token) => (await fetch(w.vaultUrl, { headers: token ? { Authorization: `Bearer ${token}` } : {} })).status;
  assert.equal(await status(SECRET), 401);
  assert.equal(await status(""), 401);
  const stranger = w.phone("now");
  await assert.rejects(stranger.settle(), /鍵がありません/);
  await stranger.sync.setKey(await FrameVault.newKey());
  await assert.rejects(stranger.settle(), /鍵が違う/);
  assert.deepEqual(stranger.frames(), {});
  await ph.settle();
  assert.deepEqual(ph.frames(), TEXTS);
});
test("保存内容がすり替えられたら開かず、書き込みもしない", async (t) => {
  const { w, ph, client } = await switched(t);
  const items = w.store.db.get(`template:vault:${(await client.read()).vid}:items`);
  const [x, y] = Object.keys(items);
  [items[x], items[y]] = [items[y], items[x]];
  const before = w.store.dump();
  await assert.rejects(ph.settle(), /開けませんでした/);
  assert.equal(w.store.dump(), before);
  assert.deepEqual(ph.frames(), TEXTS);
});

// ---- 鍵の作り直しと端末の追加 ----
test("新しい端末は、合言葉と鍵を入れると同じ内容になる", async (t) => {
  const { other } = await switched(t);
  assert.deepEqual((await other()).frames(), TEXTS);
});
test("PCの鍵の取り込みは、鍵を表示せず元のファイルを消す", async (t) => {
  const { pc, code } = await switched(t);
  fs.rmSync(pc.keyFile);
  await assert.rejects(pc.pull(), /鍵がありません/);
  const file = path.join(pc.dir, "template-key.txt");
  fs.writeFileSync(file, `${code}\n`);
  const said = await pc.cli("key", "import", file) + await pc.cli("key", "check");
  assert.ok(!fs.existsSync(file));
  assert.ok(!code.split("-").some((x) => said.includes(x)));
  await pc.pull();
});
test("鍵を作り直すと、古い鍵では開けず、古い暗号文も残らない", async (t) => {
  const { w, ph, pc, code, other } = await switched(t);
  const second = await other();
  const next = await FrameVault.newKey();
  assert.equal(await ph.sync.replaceKey(next), 3);
  assert.equal([...w.store.db.keys()].filter((k) => /:items$/.test(k)).length, 1);
  second.type(NAMES[1], "未送信の文");
  await assert.rejects(second.settle(), /新しい鍵/);
  await assert.rejects(pc.pull(), /新しい鍵/);
  await second.sync.setKey(next);
  await second.settle();
  await ph.settle();
  assert.deepEqual(ph.frames(), { ...TEXTS, [NAMES[1]]: "未送信の文" });
  assert.notEqual(code, next);
});
test("鍵をなくしても、データの残る端末から作り直せる", async (t) => {
  const { w, ph } = await switched(t);
  const store = { ...ph.store };
  delete store["templateCopier.vault.key.v1"];
  const again = w.phone("now", store);
  await assert.rejects(again.settle(), /鍵がありません/);
  assert.equal(await again.sync.replaceKey(await FrameVault.newKey()), 3);
  assert.deepEqual(again.frames(), TEXTS);
});
test("枠のない端末からは、鍵を作り直せない", async (t) => {
  const { w, client } = await switched(t);
  const { vid } = await client.read();
  const empty = w.phone("now");
  await assert.rejects(empty.settle(), /鍵がありません/);
  await assert.rejects(empty.sync.replaceKey(await FrameVault.newKey()), { code: "no_data" });
  assert.equal((await client.read()).vid, vid);
});
test("通信できないだけのときは、鍵を作り直さない", async (t) => {
  const { w, ph, client } = await switched(t);
  const { vid } = await client.read();
  w.fault = (x) => (x === "vault:GET" ? "before" : null);
  await assert.rejects(ph.sync.replaceKey(await FrameVault.newKey()));
  w.fault = null;
  assert.equal((await client.read()).vid, vid);
});
