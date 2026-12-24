// Regression tests for the independent review of the encrypted storage.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import FrameVault from "../frame-vault.js";
import Report from "../report.js";
import SyncMerge from "../sync-merge.js";
import { world, entry, report, SECRET, NAMES, TEXTS, frames, day, switched } from "./harness.mjs";

/** Where a text goes that the other device's replaced (see keepOther in sync-merge.js). */
const beside = (name) => `${name}（別の端末の文）`;
const withoutKey = (ph) => { const s = { ...ph.store }; delete s["templateCopier.vault.key.v1"]; return s; };

// ---- 1. 鍵の作り直し ----
test("古い内容の端末が鍵を作り直しても、ほかの端末の新しい文・消した枠・別の欄は戻らない", async (t) => {
  const { w, ph, other } = await switched(t);
  const stale = await other();
  ph.type(NAMES[0], "新しい文");
  ph.remove(NAMES[2]);
  await ph.settle();
  const again = w.phone("now", withoutKey(stale));
  again.type(NAMES[1], "課題の欄", "f2");
  ph.flags.online = false;
  ph.type(NAMES[1], "内容の欄");
  ph.flags.online = true;
  const next = await FrameVault.newKey();
  await again.sync.replaceKey(next);
  await ph.sync.setKey(next);
  await ph.settle();
  await again.settle();
  // Which of the two is the older cannot be known any more, so that one is kept beside it.
  assert.deepEqual(ph.frames(), { [NAMES[0]]: "新しい文", [beside(NAMES[0])]: TEXTS[NAMES[0]], [NAMES[1]]: "内容の欄" });
  assert.deepEqual(again.frames(), ph.frames());
  assert.equal(ph.sync.compareWith && JSON.parse(ph.store["templateCopier.templates.v1"])[0].savedInputs.find((s) => s.name === NAMES[1]).values.f2, "課題の欄");
});
test("切り替えをまたいで未送信だった文は、PCが消していても残る", async (t) => {
  const w = await world(t, { saved: frames() });
  const [ph, away, pc] = [w.phone("now"), w.phone("now"), w.pc("now")];
  await ph.settle(); await away.settle();
  away.flags.online = false;
  away.type(NAMES[1], "電波のない所で書いた文");
  await new Promise((r) => setTimeout(r, 20));
  await pc.pull(); pc.remove(NAMES[1], NAMES[2]); await pc.push();
  await ph.settle();
  const code = await FrameVault.newKey();
  await ph.sync.setKey(code);
  await ph.sync.encrypt();
  away.flags.online = true;
  await away.sync.setKey(code);
  await away.settle();
  assert.deepEqual(away.frames(), { [NAMES[0]]: TEXTS[NAMES[0]], [NAMES[1]]: "電波のない所で書いた文" });
});

// ---- 2. 書き込みと切り替えの重なり ----
test("rollback と同時に書いた文は消えない", async (t) => {
  const { w, ph, client } = await switched(t);
  const { vid, rev } = await client.read();
  // The old place has everything up to now; only the last step is still to come.
  const headers = { Authorization: `Bearer ${SECRET}`, "X-Vault-Token": client.token };
  const url = w.vaultUrl.replace("/vault", "/sync");
  const data = { schema: 1, ...(await client.read()).data };
  const { version } = await (await fetch(url, { headers })).json();
  const put = await (await fetch(url, { method: "PUT", headers, body: JSON.stringify({ baseVersion: version, data, merge: 2 }) })).json();
  let closed;
  w.store.hooks["vault:write"] = () => {
    const src = closeScript();
    closed = w.store.call("EVAL", src, 4, "template:vault", `template:vault:${vid}:meta`, `template:vault:${vid}:items`, "template:sync", vid, rev, put.version, 1000);
  };
  ph.type(NAMES[1], "同時に書いた文");
  await ph.settle();
  assert.equal(closed, 1);
  assert.equal(ph.state().mode, "sync");
  assert.equal(ph.frames()[NAMES[1]], "同時に書いた文");
  assert.equal(w.frames()[NAMES[1]], "同時に書いた文");
});
const closeScript = () => /close: `([\s\S]*?)`/.exec(fs.readFileSync(new URL("../api/vault.js", import.meta.url), "utf8"))[1];
test("鍵のない端末からの作り直しと同時に書いた文は消えない", async (t) => {
  const { w, ph, other } = await switched(t);
  const stale = await other();
  const again = w.phone("now", withoutKey(stale));
  const next = await FrameVault.newKey();
  // The pointer moves on between the check and the write.
  const vault = w.store.db.get("template:vault");
  w.store.hooks["vault:write"] = () => w.store.db.set("template:vault", "0".repeat(32));
  ph.type(NAMES[1], "同時に書いた文");
  await assert.rejects(ph.settle());
  assert.equal(ph.state().dirty, true);
  w.store.db.set("template:vault", vault);
  await again.sync.replaceKey(next);
  await ph.sync.setKey(next);
  await ph.settle();
  assert.equal(ph.frames()[NAMES[1]], "同時に書いた文");
});

// ---- 3. rollback の前にサーバーを古い版へ戻した ----
for (const page of ["開いたままの新しい画面", "読み直した1.16.0の画面"]) {
  test(`先にサーバーを1.16.0へ戻しても、切り替え後の文は消えない（${page}）`, async (t) => {
    const { w, ph, code } = await switched(t);
    ph.type(NAMES[1], "切り替え後の文");
    ph.remove(NAMES[2]);
    await ph.settle();
    const want = { [NAMES[0]]: TEXTS[NAMES[0]], [NAMES[1]]: "切り替え後の文" };
    w.useServer("1.16");
    if (page.startsWith("開いた")) {
      ph.flags.online = true;
      await assert.rejects(ph.settle(), /古い版/);
      assert.deepEqual(ph.frames(), want);
      assert.equal(ph.state().mode, "vault");
      w.useServer("now");
      await ph.settle();
      assert.deepEqual(ph.frames(), want);
      return;
    }
    const old = w.phone("1.16", ph.store);
    await old.settle();
    assert.deepEqual(old.frames(), want);
    old.type(NAMES[1], "1.16.0で書いた文");
    await old.settle();
    // And forward again: what was written meanwhile comes along.
    w.useServer("now");
    const back = w.phone("now", old.store);
    assert.equal(back.sync.keyCode(), code);
    await back.settle();
    assert.deepEqual(back.frames(), { ...want, [NAMES[1]]: "1.16.0で書いた文", [beside(NAMES[1])]: "切り替え後の文" });
  });
}
test("1.16.0へ戻していた間に書いた文は、その後の rollback でも消えない", async (t) => {
  const { w, ph, pc } = await switched(t);
  ph.type(NAMES[0], "切り替え後の文");
  ph.remove(NAMES[2]);
  await ph.settle();
  w.useServer("1.16");
  const old = w.phone("1.16", ph.store);
  old.type(NAMES[1], "1.16.0で書いた文");
  await old.settle();
  w.useServer("now");
  await pc.cli("rollback");
  assert.deepEqual(w.frames(), { [NAMES[0]]: "切り替え後の文", [NAMES[1]]: "1.16.0で書いた文" });
});
test("切り替え前から閉じていた1.16.0の画面も、rollback 後に新しい内容になる", async (t) => {
  const w = await world(t, { saved: frames() });
  const [ph, old, pc] = [w.phone("now"), w.phone("1.16"), w.pc("now")];
  await ph.settle(); await old.settle();
  const code = await FrameVault.newKey();
  await ph.sync.setKey(code); pc.setKey(code);
  await ph.sync.encrypt();
  ph.type(NAMES[1], "切り替え後の文");
  await ph.settle();
  await pc.cli("rollback");
  await old.settle();
  assert.equal(old.frames()[NAMES[1]], "切り替え後の文");
});

// ---- 4. 控え ----
for (const idle of [31, 200]) {
  test(`${idle}日書き込みがなくても、直前の控えを選んで戻せる`, async (t) => {
    const { w, ph } = await switched(t);
    ph.type(NAMES[1], "休み前の文");
    await ph.settle();
    const last = day();
    w.laterDays(idle);
    ph.remove(NAMES[0]);
    await ph.settle();
    assert.deepEqual([...await ph.sync.copies()], [last]);
    w.laterDays(29);
    ph.type(NAMES[1], "その後"); await ph.settle();
    const found = (await ph.sync.compareWith(last)).filter((x) => x.kind === "missing");
    ph.sync.restore(found, last);
    await ph.settle();
    assert.equal(ph.frames()[NAMES[0]], TEXTS[NAMES[0]]);
    w.laterDays(1);
    assert.ok(!(await ph.sync.copies()).includes(last));
  });
}

// ---- 5. 授業日のない転記済みの枠 ----
test("授業日のない枠も、転記済みになれば「過去」に入る", async (t) => {
  const { pc, held } = await switched(t);
  await pc.pull();
  pc.remove(NAMES[0]);
  await pc.add("--group", "5", NAMES[0]);
  await pc.push();
  const same = (await held()).filter((s) => s.name === NAMES[0]);
  assert.deepEqual(same.map((s) => FrameVault.inPast(s)), [true, false]);
  assert.deepEqual(same.map((s) => !!s.date), [false, true]);
});
test("画面の一覧：転記済みは「過去」にまとまり、書き足すと元の講に戻る", () => {
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const code = app.slice(app.indexOf("const UNGROUPED"), app.indexOf("function savedGroupNames"));
  const group = new Function("FrameVault", "Report", `${code}; return groupedSavedInputs;`)(FrameVault, Report);
  const old = FrameVault.markDone(entry("a", NAMES[0], "5", "文"));
  const now = { ...entry("b", NAMES[0], "5"), date: day() };
  assert.deepEqual(group([old, now]).map(([g, list]) => [g, list.map((s) => s.id)]), [["5", ["b"]], ["__past__", ["a"]]]);
  assert.deepEqual(group([{ ...old, savedAt: old.savedAt + 1 }, now]).map(([g]) => g), ["5"]);
  // 当日の枠は、転記済みになってもその日のうちは講に残る。決めごとを変えれば、すぐ「過去」へ。
  const doneToday = FrameVault.markDone(now);
  assert.deepEqual(group([doneToday]).map(([g]) => g), ["5"]);
  assert.deepEqual(group([{ ...doneToday, date: day(-1) }]).map(([g]) => g), ["__past__"]);
  Report.RULES.keepDoneToday = false;
  try { assert.deepEqual(group([doneToday]).map(([g]) => g), ["__past__"]); } finally { Report.RULES.keepDoneToday = true; }
});

// ---- 7. 軽い問題 ----
test("時計が進んだ端末で付いた時刻でも、書き足せば未転記に戻る", async (t) => {
  const ahead = Date.now() + 10 * 60e3;
  const { w, ph, pc, held } = await switched(t, [{ ...entry("a", NAMES[0], "5", "文", ahead), date: day(-1) }]);
  await pc.pull(); pc.remove(NAMES[0]); await pc.push();
  assert.ok(FrameVault.isDone((await held())[0]));
  await ph.settle();
  ph.type(NAMES[0], "書き足した文");
  await ph.settle();
  assert.ok(!FrameVault.isDone((await held())[0]));
  w.laterDays(60);
  await ph.settle();
  assert.deepEqual(ph.frames(), { [NAMES[0]]: "書き足した文" });
});
test("時計のずれ：転記済みの印と書き足しが行き違っても未転記に戻る", () => {
  const T = report([]);
  const base = entry("a", NAMES[0], "5", "文", 5000);
  const at = (e) => ({ templates: [{ ...T, savedInputs: [e] }], deleted: {} });
  const typed = { ...base, values: { f1: "書き足した文", f2: "" }, savedAt: 1000 };
  const [e] = SyncMerge.merge(at(base), at(typed), at(FrameVault.markDone(base))).templates[0].savedInputs;
  assert.equal(e.values.f1, "書き足した文");
  assert.ok(!FrameVault.isDone(e));
});
test("形の違う授業日の枠は消さず、PCツールは受け付けない", async (t) => {
  const odd = ["12/22", "2026-13-40", "", 20261222].map((date, i) => ({ ...entry(`o${i}`, `架空 ${i}号`, "5"), date }));
  const { w, ph, pc, held } = await switched(t, odd);
  w.laterDays(60);
  await ph.settle();
  assert.equal((await held()).length, 4);
  assert.ok((await held()).every((s) => !FrameVault.inPast(s)));
  await pc.pull();
  pc.edit((x) => x.savedInputs.push({ ...entry("n", "架空 新入", "5"), date: "12/22" }));
  await assert.rejects(pc.push(), (e) => /YYYY-MM-DD/.test(e.message) && !/架空/.test(e.stderr));
});
test("key import に今の鍵ファイル自身を渡しても、鍵は消えない", async (t) => {
  const { pc } = await switched(t);
  const odd = process.platform === "win32" ? path.join(pc.dir, "KEY.TXT") : path.join(pc.dir, ".", "key.txt");
  await pc.cli("key", "import", odd);
  assert.ok(fs.existsSync(pc.keyFile));
  await pc.pull();
});
test("サーバーで枠が1件抜けたら、欠けたまま使わない", async (t) => {
  const { w, ph, client } = await switched(t);
  const items = w.store.db.get(`template:vault:${(await client.read()).vid}:items`);
  for (const id of Object.keys(items)) {
    const blob = items[id];
    delete items[id];
    await assert.rejects(client.read(), { code: "incomplete" });
    await assert.rejects(ph.settle(), /欠けて/);
    items[id] = blob;
  }
  await ph.settle();
  assert.deepEqual(ph.frames(), TEXTS);
});

// ---- テストの弱い所 ----
test("読み戻した内容が違えば切り替えない", async (t) => {
  const w = await world(t, { saved: frames() });
  const code = await FrameVault.newKey();
  const sneaky = await FrameVault.connect({ code, url: w.vaultUrl });
  let done = false;
  const client = await FrameVault.connect({ code, url: w.vaultUrl, fetch: async (u, o) => {
    const vid = /\?vid=(\w+)/.exec(u)?.[1];
    if (vid && !done) { done = true; const now = await sneaky.read({ vid }); now.data.templates[0].savedInputs[0].values.f1 = "違う文"; await sneaky.write(now, now.data); }
    return fetch(u, o);
  } });
  const before = w.redis.d;
  await assert.rejects(client.moveIn({ secret: SECRET, source: w.data(), from: { sync: w.version() } }), { code: "verify_failed" });
  assert.ok(done);
  assert.equal(w.redis.d, before);
  assert.equal(w.store.call("GET", "template:vault"), null);
});
test("暗号化に使い捨てる値は、二度と同じにならない", async (t) => {
  const { w, ph } = await switched(t);
  for (let i = 0; i < 10; i++) { ph.type(NAMES[1], `${i}`); await ph.settle(); }
  const blobs = w.seen.flatMap((x) => [...x.matchAll(/"([A-Za-z0-9+/]{16})\.[A-Za-z0-9+/]+=*"/g)].map((m) => m[1]));
  assert.ok(blobs.length > 20);
  assert.equal(new Set(blobs).size, blobs.length);
});
test("画面の部品がそろっている", () => {
  const [page, ...js] = ["index.html", "sync.js", "app.js"].map((f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8"));
  const ids = [...js.join().matchAll(/(?:\$|getElementById)\("([\w-]+)"\)/g)].map((m) => m[1]);
  assert.ok(ids.length > 20);
  // Some parts are drawn by app.js itself.
  const html = page + js[1];
  for (const id of ids) assert.ok(html.includes(`id="${id}"`), id);
});

// ---- 再確認の指摘 ----
/** After others have moved on: one entry in Comiru, one emptied, one renamed. */
async function moveOn(w, ph, pc) {
  await pc.pull();
  pc.edit((x) => { x.savedInputs = x.savedInputs.filter((s) => s.name !== NAMES[0]); });
  await pc.push();
  await ph.settle();
  ph.rename(NAMES[1], "架空 改名");
}
const marks = (list) => list.map((s) => [s.name, s.values.f1, FrameVault.isDone(s)]);

for (const version of ["1.16", "1.16の後に今の版", "now"]) {
  test(`遅れて鍵を入れた端末（${version}で同期済み）は、転記済み・空にした文・名前を戻さない`, async (t) => {
    const w = await world(t, { saved: [...frames(), entry("d", "架空 四郎", "7", "消す文")] });
    const [ph, first, pc] = [w.phone("now"), w.phone(version.split("の")[0]), w.pc("now")];
    await ph.settle(); await first.settle();
    const late = version.includes("の") ? w.phone("now", first.store) : first;
    if (late !== first) await late.settle();
    const code = await FrameVault.newKey();
    await ph.sync.setKey(code); pc.setKey(code);
    await ph.sync.encrypt();
    await moveOn(w, ph, pc);
    ph.type("架空 四郎", "");
    await ph.settle();
    // Opened without a 鍵 first, then again with one.
    const opened = w.phone("now", late.store);
    await assert.rejects(opened.settle(), /鍵がありません/);
    const joined = w.phone("now", opened.store);
    joined.type(NAMES[2], "未送信の文");
    await joined.sync.setKey(code);
    await joined.settle();
    const client = await FrameVault.connect({ code, url: w.vaultUrl });
    assert.deepEqual(marks((await client.read()).data.templates[0].savedInputs), [
      [NAMES[0], TEXTS[NAMES[0]], true], ["架空 改名", "", false], [NAMES[2], "未送信の文", false], ["架空 四郎", "", false],
    ]);
    await pc.pull();
    assert.equal(pc.view().templates[0].savedInputs.length, 3);
  });
}
test("鍵を失った端末からの作り直しの後も、遅れて入った端末は転記済みと名前を戻さない", async (t) => {
  const { w, ph, pc, other } = await switched(t);
  const [late, lost] = [await other(), await other()];
  const again = w.phone("now", withoutKey(lost));
  const next = await FrameVault.newKey();
  await again.sync.replaceKey(next);
  pc.setKey(next);
  await ph.sync.setKey(next);
  await moveOn(w, ph, pc);
  await ph.settle();
  await late.sync.setKey(next);
  await late.settle();
  const client = await FrameVault.connect({ code: next, url: w.vaultUrl });
  assert.deepEqual(marks((await client.read()).data.templates[0].savedInputs), [
    [NAMES[0], TEXTS[NAMES[0]], true], ["架空 改名", "", false], [NAMES[2], TEXTS[NAMES[2]], false],
  ]);
});
test("切り替えに加わる前の端末が、古い版へ戻していた間に書いた文は、鍵を入れても消えない", async (t) => {
  const w = await world(t, { saved: frames() });
  const [ph, late] = [w.phone("now"), w.phone("1.16")];
  await ph.settle(); await late.settle();
  const code = await FrameVault.newKey();
  await ph.sync.setKey(code);
  await ph.sync.encrypt();
  w.useServer("1.16");
  late.type(NAMES[1], "戻していた間の文");
  await late.settle();
  w.useServer("now");
  const joined = w.phone("now", late.store);
  await joined.sync.setKey(code);
  await joined.settle();
  await ph.settle();
  assert.deepEqual(ph.frames(), { ...TEXTS, [NAMES[1]]: "戻していた間の文" });
});
test("途中で止まった rollback の後に空にした文・消した枠は、次の rollback で戻らない", async (t) => {
  const { w, ph, pc } = await switched(t);
  w.fault = (x) => (x === "vault:close" ? "before" : null);
  await assert.rejects(pc.cli("rollback"));
  w.fault = null;
  ph.type(NAMES[0], "");
  ph.remove(NAMES[2]);
  ph.type(NAMES[1], "後から書いた文");
  await ph.settle();
  await pc.cli("rollback");
  assert.deepEqual(w.frames(), { [NAMES[0]]: "", [NAMES[1]]: "後から書いた文" });
  const old = w.phone("1.16");
  await old.settle();
  assert.deepEqual(old.frames(), w.frames());
});
for (const harm of ["抜けた", "壊れた"]) {
  test(`サーバーの枠が${harm}後も、「鍵を作り直す」で端末の枠から復旧できる`, async (t) => {
    const { w, ph, client, other } = await switched(t);
    const second = await other();
    second.type(NAMES[1], "別の端末の新しい文");
    await second.settle();
    const items = w.store.db.get(`template:vault:${(await client.read()).vid}:items`);
    const [id] = Object.keys(items);
    if (harm === "抜けた") delete items[id];
    else items[id] = `${"A".repeat(16)}.AAAA`;
    await assert.rejects(ph.settle(), /鍵を作り直す/);
    const next = await FrameVault.newKey();
    assert.equal(await ph.sync.replaceKey(next), 3);
    assert.deepEqual(ph.frames(), TEXTS);
    await second.sync.setKey(next);
    await second.settle(); await ph.settle();
    assert.deepEqual(ph.frames(), { ...TEXTS, [NAMES[1]]: "別の端末の新しい文" });
  });
}

// ---- 差分確認の指摘 ----
/** Save `first`; the server takes it but the reply is lost, and nothing gets through after. */
async function replyLost(w, ph, name, first) {
  let cut = false;
  w.fault = (op) => {
    if (cut) return "before";
    cut = op === "vault:write" || op === "sync:PUT";
    return cut ? "after" : null;
  };
  ph.type(name, first);
  await assert.rejects(ph.settle());
  assert.ok(cut);
}
const LONG = "もとの長い文";
for (const place of ["暗号化", "切り替え前"]) {
  for (const [label, was, first, second] of [["空にして入れ直す", LONG, "", LONG], ["短くして元に戻す", LONG, "短い", LONG], ["書いて消す", "", "書いた文", ""], ["別の文にする", LONG, "途中", "最後の文"]]) {
    test(`返事が途切れた直後に${label}と、最後の状態が残る（${place}）`, async (t) => {
      const saved = [entry("a", NAMES[0], "5", was), entry("b", NAMES[1], "6", "別の枠")];
      let w, ph;
      if (place === "暗号化") ({ w, ph } = await switched(t, saved));
      else { w = await world(t, { saved }); ph = w.phone("now"); }
      await ph.settle();
      await replyLost(w, ph, NAMES[0], first);
      // The page may well have been reloaded before the connection is back.
      const back = w.phone("now", { ...ph.store });
      ph.flags.online = false;
      back.type(NAMES[0], second);
      w.fault = null;
      await back.settle();
      const fresh = w.phone("now", place === "暗号化" ? { "templateCopier.vault.key.v1": ph.store["templateCopier.vault.key.v1"] } : {});
      await fresh.settle();
      assert.deepEqual(fresh.frames(), { [NAMES[0]]: second, [NAMES[1]]: "別の枠" });
      assert.deepEqual(back.frames(), fresh.frames());
    });
  }
}
test("返事が途切れた間にほかの端末が書いた新しい文は、消えない", async (t) => {
  const { w, ph, other } = await switched(t);
  const second = await other();
  await replyLost(w, ph, NAMES[0], "途中");
  w.fault = null;
  second.type(NAMES[0], "ほかの端末の新しい文");
  second.type(NAMES[1], "ほかの枠の文");
  await second.settle();
  await ph.settle();
  assert.deepEqual(ph.frames(), { ...TEXTS, [NAMES[0]]: "ほかの端末の新しい文", [beside(NAMES[0])]: "途中", [NAMES[1]]: "ほかの枠の文" });
});
for (const typed of [false, true]) {
  test(`鍵を失った端末から作り直しても、ほかの端末に残る転記済みの印は外れない${typed ? "（文も新しい）" : ""}`, async (t) => {
    const { w, ph, pc, other } = await switched(t);
    const lost = withoutKey(await other());
    if (typed) { ph.type(NAMES[0], "転記した新しい文"); await ph.settle(); }
    await pc.pull(); pc.remove(NAMES[0]); await pc.push();
    await ph.settle();
    const next = await FrameVault.newKey();
    let told = 0;
    await w.phone("now", lost).sync.replaceKey(next, () => { told++; });
    assert.equal(told, 1);
    await ph.sync.setKey(next);
    await ph.settle();
    pc.setKey(next);
    await pc.pull();
    const old = typed ? [beside(NAMES[0])] : []; // the text from before, on the device that lost the 鍵
    assert.deepEqual(pc.view().templates[0].savedInputs.map((s) => s.name), [...old, NAMES[1], NAMES[2]]);
    // The mark is for that text only: more typing makes it 未転記 again.
    ph.type(NAMES[0], "書き足した文");
    await ph.settle(); await pc.pull();
    assert.equal(pc.view().templates[0].savedInputs.length, 3 + old.length);
  });
}
test("基準のない突き合わせ：印を付けた後に書き足した文は、未転記のまま", () => {
  const old = FrameVault.markDone(entry("a", NAMES[0], "5", "転記した文", 1000));
  const typed = { ...old, values: { f1: "書き足した文", f2: "" }, savedAt: 2000 };
  for (const [l, r] of [[old, typed], [typed, old]]) {
    const [e] = SyncMerge.merge(null, { templates: [report([l])] }, { templates: [report([r])] }).templates[0].savedInputs;
    assert.equal(e.values.f1, "書き足した文");
    assert.equal(FrameVault.isDone(e), false);
  }
});
test("未送信の入力がある間は、切り替えも鍵の作り直しも押せない。鍵を失った端末は作り直せる", async (t) => {
  const { w, ph, other } = await switched(t);
  const lost = w.phone("now", withoutKey(await other()));
  assert.deepEqual([ph.sync.canEncrypt, ph.sync.canReplaceKey], [true, true]);
  ph.flags.online = false;
  ph.type(NAMES[0], "未送信の文");
  await assert.rejects(ph.settle());
  assert.deepEqual([ph.sync.canEncrypt, ph.sync.canReplaceKey], [false, false]);
  ph.flags.online = true;
  await ph.settle();
  assert.deepEqual([ph.sync.canEncrypt, ph.sync.canReplaceKey], [true, true]);
  let told = 0;
  await ph.sync.replaceKey(await FrameVault.newKey(), () => { told++; });
  assert.equal(told, 0);
  lost.type(NAMES[1], "鍵のない端末の文");
  await assert.rejects(lost.settle(), /鍵がありません/);
  assert.deepEqual([lost.sync.canEncrypt, lost.sync.canReplaceKey], [false, true]);
});
