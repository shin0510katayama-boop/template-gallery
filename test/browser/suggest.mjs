// 「今後の課題」の候補 on the screen, in a real WebKit at iPhone width: made-up names, the real
// reception (tools/suggest-server.mjs) and a pretend agy. Nothing outside this machine is reached.
//   node test/browser/suggest.mjs <folder where playwright is installed> [folder for screenshots]
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SECRET } from "../harness.mjs";
import { createReception, newPairing } from "../../tools/suggest-server.mjs";
import { frame, openApp } from "./app-page.mjs";

const [pwDir, shots] = process.argv.slice(2);
const saved = [
  frame("a", "中村 ハル", 4, "中２", "数学", ["例題集", "一次関数", "グラフの読み取り", "", ""]),
  frame("b", "架空 ユキ", 5, "中３", "英語"),
];
const app = await openApp(saved, pwDir, shots);
const { page, step, until, text, entryOf, synced, check } = app;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "suggest-"));
fs.writeFileSync(path.join(dir, "examples.txt"), "手本の文です。\n");
const mode = (m) => fs.writeFileSync(path.join(dir, "mode"), m);
const calls = () => { try { return fs.readFileSync(path.join(dir, "calls.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)); } catch { return []; } };
const options = {
  origins: [new URL(app.APP).origin], dir: path.join(dir, "own"), examples: path.join(dir, "examples.txt"), brain: path.join(dir, "brain"), perMinute: 100,
  agy: [process.execPath, path.join(path.dirname(fileURLToPath(import.meta.url)), "../fake-agy.mjs"), dir],
};
let pc = await createReception({ ...options, port: 0 });
const port = Number(new URL(pc.url).port);

const asked = [];
page.on("request", (r) => { if (new URL(r.url()).port === String(port) && r.method() === "POST") asked.push([new URL(r.url()).pathname, r.postData()]); });
const field = (id) => page.locator(`[data-field=${id}]`);
const next = () => field("next").inputValue();
const press = (does) => page.locator(`[data-idea=${does}]`).first().tap();
const says = (re) => until(async () => re.test(await text(".ideas")), `出ない：${re}`);
const three = () => until(async () => (await page.locator("[data-idea=pick]").count()) === 3, "候補が出ない");
/** Wherever the phone's own bar takes the top (the OS keeps it clear of the page), and on its side. */
async function look(name) {
  await synced();
  for (const [way, width, height] of [["", 390, 844], ["-上端に余白", 390, 797], ["-横", 844, 390]]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => document.querySelector(".has-ideas").scrollIntoView({ block: "center" }));
    await check(`${name}${way}`);
  }
  await page.setViewportSize({ width: 390, height: 844 });
}

try {
  await page.goto(app.APP);
  await page.click("[data-go=settings]");
  await page.fill("#sync-secret", SECRET);
  await page.click("#sync-form button");
  await synced();
  await page.click("#settings [data-act=back]");
  await page.click("[data-open=a]");
  assert.equal(await page.locator("[data-idea], .has-ideas").count(), 0);
  assert.equal(await page.locator(".field:visible").count(), 4);
  step("つないでいない端末では、「候補」は出ない");

  await page.click("#screen [data-act=back]");
  await page.click("[data-go=settings]");
  await check("20-設定（候補）", true);
  await page.fill("#idea-url", `http://localhost:${port}`);
  await page.fill("#idea-number", newPairing(options.dir));
  await page.click("#idea-form button");
  await until(async () => /つながっています/.test(await text("#idea-status")), "つながらない");
  assert.equal(await page.inputValue("#idea-number"), "");
  assert.equal(await page.locator("#idea-form").isVisible(), false);
  await check("21-設定（つないだ後）", true);
  const token = await page.evaluate(() => JSON.parse(localStorage.getItem("templateCopier.suggest.v1")).token);
  assert.doesNotMatch(await page.evaluate(() => document.documentElement.outerHTML), new RegExp(token));
  await page.click("#settings [data-act=back]");
  asked.length = 0;
  step("設定：番号を入れるとつながる。合言葉は画面に出ない");

  await page.click("[data-open=a]");
  await until(() => asked.length === 1, "先の起動がない");
  assert.deepEqual(asked, [["/ready", "{}"]]);
  await look("22-記入");
  mode("late");
  await press("toggle");
  await says(/候補を作成中/);
  await look("23-作成中");
  await says(/候補を作成中/);
  await field("work").fill("待つ間に書いた内容");
  await field("work").blur();
  await until(async () => (await entryOf("a")).values.work === "待つ間に書いた内容", "待つ間に保存されない");
  await three();
  assert.deepEqual(asked.filter(([p]) => p === "/suggest"), [["/suggest", '{"material":"例題集","unit":"一次関数"}']]);
  assert.equal(await next(), "");
  await look("24-候補");
  step("押すと教材と単元だけが送られ、待つ間も書けて保存される。押すまで文は入らない");

  mode("ok");
  await page.locator("[data-idea=pick]").nth(1).tap();
  assert.equal(await next(), "式と図の対応を、言葉で説明してみてください。");
  assert.equal(await page.evaluate(() => document.activeElement === document.querySelector("[data-field=next]")), false);
  assert.equal((await entryOf("a")).values.next, await next());
  assert.equal(await text("#entry-status"), "記入済み");
  await look("25-選んだ後");
  await synced();
  await press("undo");
  assert.equal(await next(), "");
  assert.equal((await entryOf("a")).values.next, "");
  assert.equal(await page.locator("[data-idea=undo]").count(), 0);
  await press("toggle");
  await three();
  await page.locator("[data-idea=pick]").first().tap();
  await field("next").fill("自分で直した文。");
  assert.equal(await page.locator("[data-idea=undo]").count(), 0);
  step("選ぶと入り、「元に戻す」で消える。自分で直した後は戻さない");

  await press("toggle");
  await three();
  assert.match(await text(".ideas"), /末尾に追加/);
  await look("26-すでに文がある");
  await page.locator("[data-idea=pick]").first().tap();
  assert.equal(await next(), "自分で直した文。符号の変化に気を付けて、途中の式も書いてみてください。");
  await press("undo");
  assert.equal(await next(), "自分で直した文。");
  await synced();
  await press("toggle");
  await three();
  await press("toggle");
  assert.equal(await page.locator("[data-idea=pick]").count(), 0);
  step("すでに文があるときは後ろに足し、戻すと元の文だけ残る。閉じられる");

  // 単元 rewritten while waiting: what comes back is for something else.
  mode("slow");
  await press("toggle");
  await says(/候補を作成中/);
  await field("unit").fill("");
  assert.equal(await text(".ideas"), "");
  await page.waitForTimeout(2000);
  assert.equal(await text(".ideas"), "");
  mode("ok");
  const before = asked.length;
  await press("toggle");
  await says(/先に単元を入力してください/);
  await look("27-単元が空");
  await press("unit");
  assert.equal(await page.evaluate(() => document.activeElement.dataset.field), "unit");
  await page.keyboard.type("中村のまとめ");
  assert.equal(await text(".ideas"), "");
  step("待つ間に単元を直すと、前の候補は出ない。空なら入力を促す");

  await press("toggle");
  await says(/「中村」は生徒の名前と同じ/);
  await look("28-名前が混ざった");
  await field("unit").fill("中村ハルのまとめ");
  await press("toggle");
  await says(/生徒の名前があるので、送りません/);
  assert.equal(await page.locator("[data-idea=allow]").count(), 0);
  await look("29-姓名が混ざった");
  assert.equal(asked.length, before);
  await field("unit").fill("中村のまとめ");
  await press("toggle");
  await press("allow");
  await three();
  assert.equal(asked.at(-1)[1], '{"material":"例題集","unit":"中村のまとめ"}');
  step("名前が混ざったら通信0回。「名前ではない」と押したときだけ送り、姓名は送らない");

  mode("error");
  await field("unit").fill("一次関数");
  await press("toggle");
  await says(/候補を作れませんでした。手で書けます/);
  await look("30-作れない");
  await pc.close();
  const began = Date.now();
  await press("ask");
  await says(/PCにつながりません。手で書けます/);
  assert.ok(Date.now() - began < 4000);
  await look("31-つながらない");
  await field("next").fill("つながらないときに手で書いた文。");
  await field("next").blur();
  await synced();
  const server = () => JSON.parse(app.w.redis.d).templates[0].savedInputs.find((s) => s.id === "a").values.next;
  await until(() => server() === "つながらないときに手で書いた文。", "同期されない");
  assert.equal(await page.locator("#sync-strip").isVisible(), false);
  pc = await createReception({ ...options, port });
  mode("ok");
  await press("ask");
  await three();
  step("作れない・つながらないときも、記入・保存・同期はそのまま。つながれば「もう一度」で出る");

  await page.click("#screen [data-act=back]");
  await page.click("[data-open=b]");
  assert.equal(await text(".ideas"), "");
  await press("toggle");
  await says(/先に教材と単元を入力してください/);
  await page.click("#screen [data-act=back]");
  // Neither the address nor the key goes along with the data.
  for (const x of [await page.evaluate(() => localStorage.getItem("templateCopier.v1") || JSON.stringify(templates)), app.w.redis.d]) assert.ok(!x.includes(token) && !x.includes(String(port)));
  await page.click("[data-go=settings]");
  page.once("dialog", (d) => d.accept());
  await page.click("#btn-idea-off");
  assert.match(await text("#idea-status"), /使っていません/);
  await page.click("#settings [data-act=back]");
  await page.click("[data-open=a]");
  assert.equal(await page.locator("[data-idea]").count(), 0);
  assert.equal(await next(), "つながらないときに手で書いた文。");
  step("別の枠には出ない。やめると「候補」は消え、書いた文は残る");
  assert.deepEqual(app.errors, []);
  assert.ok(calls().filter((c) => c.line).every((c) => !/架空|ハル|中２|待つ間/.test(c.line)));
} catch (e) {
  if (shots) await page.screenshot({ path: path.join(shots, "zz-失敗-候補.png") });
  console.error(app.errors);
  throw e;
} finally {
  await pc.close().catch(() => {});
  await app.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
