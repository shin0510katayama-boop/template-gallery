// The app's screens at iPhone width in a real WebKit, with made-up names and the local fake server.
//   node test/browser/screens.mjs <folder where playwright is installed> [folder for screenshots]
// Not part of `npm test` because it needs a browser. Nothing outside this machine is reached.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import FrameVault from "../../frame-vault.js";
import { world, day, SECRET } from "../harness.mjs";
import { SHELL } from "../report-shell.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const [pwDir, shots] = process.argv.slice(2);
const { webkit } = createRequire(path.join(path.resolve(pwDir), "x.js"))("playwright");

const lesson = (koma, grade, subjects) => ({ no: `${koma}${grade}${subjects}`, koma, start: { 4: "17:00", 5: "18:20", 6: "19:40" }[koma], end: { 4: "18:10", 5: "19:30", 6: "20:50" }[koma], grade, subjects });
const frame = (id, name, koma, grade, subjects, texts = null, more = {}) => ({
  id, name, group: `${koma}講`, date: day(), savedAt: Date.now() - 3600e3, lesson: lesson(koma, grade, subjects),
  values: Object.fromEntries(SHELL.fields.map((f, i) => [f.id, texts ? texts[i] : ""])),
  selections: { q: texts ? "q2" : "q1", mood: "m1", point: "p1" }, ...more,
});
const WROTE = ["例題集", "一次関数", "グラフの読み取り", "切片の意味をもう一度確かめてください。", ""];
const past = FrameVault.markDone(frame("p1", "架空 レン", 5, "中３", "理科", WROTE, { date: day(-1) }));
const saved = [
  frame("a", "架空 ハル", 4, "中１", "英語", WROTE), frame("b", "架空 ユキ", 4, "中３", "数学", WROTE),
  frame("c", "架空 アオ", 5, "中２", "数学", WROTE), frame("d", "架空 モモ", 5, "中２", "英語"), frame("e", "架空 ソラ", 6, "中３", "国語"),
  { ...frame("g", "架空 ツキ", 6, "", ""), group: undefined, lesson: undefined },
  past, frame("p2", "架空 リク", 6, "中１", "数学", WROTE, { date: day(-1) }), frame("p3", "架空 ナギ", 6, "中１", "国語", null, { date: day(-2) }),
];

const cleanups = [];
const w = await world({ after: (f) => cleanups.push(f) }, { saved });
{ // the ひな形 in use instead of the harness's short one
  const store = w.store.db.get("template:sync");
  const d = JSON.parse(store.d);
  Object.assign(d.templates[0], { body: SHELL.body, slots: SHELL.slots, fields: SHELL.fields });
  store.d = JSON.stringify(d);
}
let online = true;
const errors = [];
let closing = false;
const pending = new Set();
/** Answers still on their way are waited for before the servers behind them go away. One that
 * fails while the test is running counts as an error of the test. */
const site = http.createServer((req, res) => {
  const job = answer(req, res).catch((e) => { if (!closing) errors.push(`${req.url}: ${e.message}`); res.destroy(); }).finally(() => pending.delete(job));
  pending.add(job);
});
async function answer(req, res) {
  let sent = "";
  for await (const c of req) sent += c;
  const url = new URL(req.url, "http://x");
  if (url.pathname.startsWith("/api/")) {
    if (!online) { res.writeHead(500, { "Content-Type": "application/json" }).end("{}"); return; }
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([h]) => /^(authorization|content-type|x-sync-secret)$/.test(h)));
    const r = await fetch(w.vaultUrl.replace("/api/vault", "") + url.pathname + url.search, { method: req.method, headers, body: sent || undefined });
    res.writeHead(r.status, { "Content-Type": "application/json" }).end(await r.text());
    return;
  }
  const file = path.join(ROOT, url.pathname === "/" ? "index.html" : url.pathname);
  if (!fs.existsSync(file)) { res.writeHead(404).end(); return; }
  res.writeHead(200, { "Content-Type": { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png" }[path.extname(file)] }).end(fs.readFileSync(file));
}
await new Promise((r) => site.listen(0, "127.0.0.1", r));
const APP = `http://localhost:${site.address().port}/`;

const browser = await webkit.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
await ctx.route((url) => url.hostname !== "localhost", (r) => r.abort());
const page = await ctx.newPage();
page.setDefaultTimeout(8000);
page.on("pageerror", (e) => errors.push(e.message));
// Nothing leaves this page's clipboard: keep what would have been copied.
// A stand-in for the phone's keyboard: WebKit here has none, so its effect on the visible area is played.
await page.addInitScript(() => {
  const seen = Object.assign(new EventTarget(), { height: innerHeight, offsetTop: 0, scale: 1 });
  Object.defineProperty(window, "visualViewport", { value: seen });
  window.keyboard = (up) => { seen.height = innerHeight - (up ? 380 : 0); seen.dispatchEvent(new Event("resize")); };
});
await page.addInitScript(() => { Object.defineProperty(navigator, "clipboard", { value: { writeText: async (x) => { window.copied = x; } } }); });

const step = (name) => console.log(`✔ ${name}`);
const until = async (ok, what) => { for (let i = 0; i < 100; i++) { if (await ok()) return; await page.waitForTimeout(100); } assert.fail(what || String(ok)); };
const text = (sel) => page.locator(sel).innerText();
const entryOf = (id) => page.evaluate((x) => templates[0].savedInputs.find((s) => s.id === x), id);
const synced = () => until(() => page.evaluate(() => !TemplateSync.unsent && !TemplateSync.syncing && !TemplateSync.state.lastError), "同期が終わらない");
/** Every screen: nothing wider than the phone, 44px to tap, 16px to type. */
async function check(name, full = false) {
  await page.evaluate(() => { document.getElementById("toast").hidden = true; });
  const bad = await page.evaluate(() => {
    const seen = (el) => el.checkVisibility() && el.getBoundingClientRect().width > 0;
    const root = document.querySelector("dialog[open]") || document;
    const out = [];
    if (document.documentElement.scrollWidth > innerWidth) out.push(`横にはみ出す ${document.documentElement.scrollWidth}`);
    for (const el of root.querySelectorAll("button, summary, select")) {
      const r = el.getBoundingClientRect();
      if (seen(el) && (r.height < 43.9 || r.width < 43.9)) out.push(`小さい ${el.id || el.textContent.trim()} ${r.width}x${r.height}`);
    }
    for (const el of root.querySelectorAll("textarea.fill:not(#field-body)")) if (seen(el) && el.scrollHeight > el.clientHeight + 1) out.push(`欄に隠れた文 ${el.dataset.field}`);
    for (const el of root.querySelectorAll("input:not([type=checkbox]):not([type=file]):not([type=hidden]), textarea, select")) {
      if (seen(el) && parseFloat(getComputedStyle(el).fontSize) < 16) out.push(`文字が小さい ${el.id || el.className}`);
      if (seen(el) && el.getBoundingClientRect().height < 43.9) out.push(`欄が低い ${el.id || el.className}`);
    }
    return out;
  });
  assert.deepEqual(bad, [], name);
  if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`), fullPage: full });
}

try {
  await page.goto(APP);
  await check("00-初めて開いた時");
  await page.click("[data-go=settings]");
  await page.fill("#sync-secret", SECRET);
  await page.click("#sync-form button");
  await synced();
  await page.click("#settings [data-act=back]");
  await page.waitForSelector(".row");
  assert.match(await text(".day-head p"), /記入済　3 \/ 6/);
  assert.equal(await page.locator(".row").count(), 6);
  assert.match(await text(".links"), /未転記が1件/);
  // The yellow mark follows the clock, and only the 講 going on has it.
  const at = (time) => page.evaluate((x) => { const real = Date.now; Date.now = () => Date.parse(`${FrameVault.today(real())}T${x}:00+09:00`); markNow(); Date.now = real; return [...document.querySelectorAll(".is-now h3")].map((h) => h.textContent); }, time);
  assert.deepEqual([await at("16:59"), await at("17:00"), await at("18:15"), await at("20:50")], [[], ["4講"], [], ["6講"]]);
  await at("18:30");
  await check("01-一覧");
  step("一覧：講ごとに並び、3 / 6。今の講だけ黄色。講や科目のない枠も並ぶ");

  await page.click("[data-open=d]");
  assert.equal(await text("#entry-status"), "未記入");
  assert.deepEqual(await page.locator(".option[aria-checked=true]").allInnerTexts(), ["なし", "可", "なし"]);
  assert.equal(await page.locator(".field:visible").count(), 4);
  assert.doesNotMatch(await text("#screen"), /集中して取り組む/);
  await check("02-記入前");
  step("記入前：なし・可・なし から始まり、完成文は混ざらない");

  const field = (id) => page.locator(`[data-field=${id}]`);
  await field("book").tap();
  await page.keyboard.type("例題集");
  await page.keyboard.press("Enter");
  await page.keyboard.type("過去形");
  assert.equal(await field("unit").inputValue(), "過去形");
  await field("work").fill("書き換え練習");
  await page.tap("[data-option=q2]");
  await page.tap("[data-option=m1]");
  await field("next").tap();
  await page.keyboard.type("不規則動詞の過去形を覚えるには、声に出して練習してみてください。次回は小テストをします。");
  assert.equal(await text("#entry-status"), "記入済み");
  await page.evaluate(() => { document.querySelector("[data-field=next]").value = "不規則動詞の過去形を"; document.querySelector("[data-field=next]").dispatchEvent(new Event("input", { bubbles: true })); });
  await field("unit").evaluate((el) => { el.value = ""; el.dispatchEvent(new Event("input", { bubbles: true })); });
  assert.equal(await text("#entry-status"), "入力中");
  assert.equal(await page.evaluate(() => document.activeElement.dataset.field), "next");
  assert.equal(await page.evaluate(() => TemplateSync.busy), true);
  await check("03-入力中");
  await page.click("#btn-text");
  assert.match(await text(".missing"), /まだの欄：単元$/);
  await check("05-完成文（まだの欄あり）");
  await page.click("[data-act=back]");
  await field("unit").fill("過去形");
  await field("next").fill("不規則動詞の過去形を覚えるには、声に出して練習してみてください。次回は小テストをします。");
  await page.reload();
  await page.waitForSelector("[data-field=next]");
  assert.match(await field("next").inputValue(), /小テストをします。$/);
  step("入力中：Enterで次の欄へ。読み込み直しても同じ枠に、書いた所まで残る");

  // What the PC writes meanwhile arrives without disturbing what was typed here.
  await synced();
  await page.tap("[data-option=m2]");
  await page.tap("[data-option=p2]");
  assert.equal(await text("#entry-status"), "入力中");
  assert.match(await text(".sheet"), /ポイントの内容/);
  // Closed with the keyboard still up: sent, and the field left as it was.
  const hide = (hidden) => page.evaluate((x) => { Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (x ? "hidden" : "visible") }); document.dispatchEvent(new Event("visibilitychange")); }, hidden);
  await field("tip").tap();
  await page.keyboard.type("閉じる前");
  await field("tip").evaluate((el) => { window.fieldBefore = el; });
  await hide(true);
  const onServer = () => JSON.parse(w.redis.d).templates[0].savedInputs.find((s) => s.id === "d").values.tip;
  await until(() => onServer() === "閉じる前", "閉じるときに送られない");
  await hide(false);
  assert.equal(await page.evaluate(() => document.activeElement === window.fieldBefore), true);
  // Rewritten elsewhere while away: emptying the old text it still shows leaves the new one.
  const other = w.phone("now");
  await other.settle();
  other.type("架空 モモ", "別の端末の文", "tip");
  await other.settle();
  await hide(true);
  await page.evaluate(() => TemplateSync.sync());
  await until(async () => (await entryOf("d")).values.tip === "別の端末の文", "裏で受け取らない");
  await hide(false);
  assert.equal(await field("tip").inputValue(), "閉じる前");
  await field("tip").fill("");
  await field("tip").blur();
  await until(async () => (await field("tip").inputValue()) === "別の端末の文", "新しい文が画面に出ない");
  await synced();
  assert.equal(onServer(), "別の端末の文");
  await field("tip").fill("");
  // The keyboard comes up over the lowest field: it has to stay in sight, also while it grows.
  const inSight = () => page.evaluate(() => { const r = document.activeElement.getBoundingClientRect(); return [r.top >= 0, r.bottom <= visualViewport.height, r.height]; });
  await field("tip").tap();
  await page.evaluate(() => keyboard(true));
  assert.deepEqual((await inSight()).slice(0, 2), [true, true]);
  const low = (await inSight())[2];
  await page.keyboard.type("語尾の変化が不規則な動詞は、意味と一緒に声に出して覚えると忘れにくいことを伝えました。");
  assert.deepEqual((await inSight()).slice(0, 2), [true, true]);
  assert.ok((await inSight())[2] > low + 40);
  if (shots) await page.screenshot({ path: path.join(shots, "04-キーボードの上.png"), clip: { x: 0, y: 0, width: 390, height: 464 } });
  await field("tip").blur();
  await page.evaluate(() => keyboard(false));
  await page.waitForFunction(() => document.body.style.paddingBottom === "");
  const long = { book: "例題集（中学英語 二年生 後期 発展編 改訂版）", work: "不規則動詞の書き換え練習と、過去進行形との使い分けの確認問題" };
  for (const [k, x] of Object.entries(long)) await field(k).fill(x);
  await page.evaluate(() => scrollTo(0, 0));
  await check("06-長い文を入れた記入", true);
  await field("book").fill("例題集");
  await field("work").fill("書き換え練習");
  await field("tip").fill("特になし");
  assert.equal(await text("#entry-status"), "記入済み");
  await field("tip").blur();
  await synced();
  // Another sync may just have begun; it has to end the same way.
  await until(async () => /同期済み/.test(await text(".sync-label")), "同期済みと出ない");
  await check("07-記入済み");
  step("記入済み：「あり」で本文の欄が出て、全部埋まると変わる");

  await page.click("#btn-text");
  await page.click("[data-act=copy]");
  assert.equal(await text(".text-head span:last-child"), `${[...(await page.evaluate(() => window.copied)).replace(/\n/g, "")].length} 字`);
  const copied = await page.evaluate(() => window.copied);
  assert.equal(copied, SHELL.body.replaceAll("〔教材〕", "例題集").replaceAll("〔単元〕", "過去形").replace("〔内容〕", "書き換え練習")
    .replace("【質問】", "疑問点に関しては質問対応を行いました").replace("ました。 \n", "ました。\n").replace("〔今後の課題〕", "不規則動詞の過去形を覚えるには、声に出して練習してみてください。次回は小テストをします。")
    .replace("【印象】", "っていき").replace("【授業のポイント】", "授業のポイント").replace("〔授業のポイント〕", "特になし"));
  await check("08-完成文");
  await page.click("[data-act=back]");
  await page.tap("[data-option=p1]");
  assert.equal(await page.locator(".field:visible").count(), 4);
  await page.click("#btn-text");
  assert.doesNotMatch(await text(".text"), /ポイント|特になし/);
  step("完成文：そのままコピーでき、「なし」なら見出しごと消える");

  await page.click("[data-act=done]");
  assert.equal(FrameVault.isDone(await entryOf("d")), true);
  await page.goBack();
  await page.waitForSelector(".sheet");
  await page.goBack();
  await page.waitForSelector(".top");
  assert.match(await text("[data-open=d]"), /転記済/);
  assert.match(await text(".day-head p"), /4 \/ 6/);
  await check("09-一覧（転記済み）");
  // The next day: over, so in 過去.
  await page.evaluate((d) => { templates[0].savedInputs.find((s) => s.id === "d").date = d; saveTemplates(); render(); }, day(-1));
  assert.equal(await page.locator("[data-open=d]").count(), 0);
  await page.click(".top [data-go=past]");
  await page.waitForSelector(".head");
  assert.deepEqual(await page.locator(".row").evaluateAll((els) => els.map((x) => `${x.querySelector(".row-name").innerText} ${x.querySelector(".mark").innerText}`)),
    ["架空 モモ 転記済", "架空 レン 転記済", "架空 リク 未転記", "架空 ナギ 未記入"]);
  assert.match(await text("#screen .note"), /自動では消えません/);
  await check("10-過去");
  await page.click("[data-open=d]");
  await page.tap("[data-option=q3]");
  await page.click("#btn-text");
  assert.match(await text("[data-act=done]"), /転記済みにする/);
  step("転記済み：その日は一覧に残り、翌日「過去」へ。書き直すと印が外れる");

  // 同期の失敗
  await synced();
  online = false;
  await page.evaluate(() => history.go(-3));
  await page.waitForSelector(".top");
  await page.click("[data-open=e]");
  await field("book").fill("漢字ドリル");
  await field("book").blur();
  await until(() => page.locator("#sync-strip").isVisible());
  assert.match(await text("#sync-strip"), /同期に失敗しました\s*30秒後に自動で再試行します\s*今すぐ再試行/);
  await check("11-同期失敗（記入）");
  await page.click("#screen [data-act=back]");
  await page.waitForSelector(".top");
  assert.equal(await page.locator("#sync-strip").isVisible(), true);
  await check("12-同期失敗（一覧）");
  online = true;
  await page.click("#btn-strip");
  await synced();
  assert.equal(await page.locator("#sync-strip").isVisible(), false);
  step("同期の失敗：知らせが出て、「今すぐ再試行」で届く");

  // 枠を足す・直す・消す
  await page.click("[data-act=add]");
  await page.fill("#saved-input-name", "架空 ミオ");
  await page.fill("#saved-input-group", "6講");
  await check("13-枠を足す");
  await page.click("#btn-saved-input-submit");
  await page.locator(".row", { hasText: "架空 ミオ" }).click();
  await page.click("[data-act=edit]");
  await page.fill("#saved-input-group", "5講");
  await page.click("#btn-saved-input-submit");
  assert.match(await text("#screen .head"), /5講/);
  page.once("dialog", (d) => d.accept());
  await page.click("[data-act=edit]");
  await page.click("#btn-saved-input-delete");
  await page.waitForSelector(".top");
  assert.equal(await page.locator(".row", { hasText: "架空 ミオ" }).count(), 0);
  step("枠を足す・講を直す・消す");

  // 2台で同じ欄：裏にいる間に届いた文を見ないまま書き足す
  await synced();
  const about = await text(".day-head p");
  await page.click("[data-open=e]");
  await field("work").tap();
  const second = w.phone("now");
  await second.settle();
  second.type("架空 ソラ", "別の端末で書いた内容", "work");
  await second.settle();
  await hide(true);
  await page.evaluate(() => TemplateSync.sync());
  await until(async () => (await entryOf("e")).values.work === "別の端末で書いた内容", "裏で受け取らない");
  await hide(false);
  await page.keyboard.type("この端末で書いた内容");
  await field("work").blur();
  await synced();
  assert.equal(await field("work").inputValue(), "この端末で書いた内容");
  await page.click("#screen [data-act=back]");
  await page.waitForSelector(".top");
  assert.equal(await text(".day-head p"), about); // still as many students
  await check("18-一覧（別の端末の文）");
  // The day after, 未転記 counts students, not a second text of someone.
  const nextDay = (frames) => page.evaluate(([ids, d]) => {
    const list = templates[0].savedInputs.filter((s) => ids.includes(s.id));
    const were = list.map((s) => s.date);
    list.forEach((s) => { s.date = d; });
    render();
    const said = document.querySelector(".links").innerText;
    list.forEach((s, i) => { s.date = were[i]; });
    render();
    return Number(/未転記が(\d+)件/.exec(said)[1]);
  }, [frames, day(-1)]);
  assert.equal(await nextDay(["e", "e:other"]), await nextDay([]) + 1);
  await page.locator(".row", { hasText: "架空 ソラ（別の端末の文）" }).click();
  assert.equal(await field("work").inputValue(), "別の端末で書いた内容");
  await check("19-別の端末の文");
  page.once("dialog", (d) => d.accept());
  await page.click("[data-act=edit]");
  await page.click("#btn-saved-input-delete");
  await page.waitForSelector(".top");
  await synced();
  assert.equal(await page.locator(".row", { hasText: "別の端末の文" }).count(), 0);
  step("2台で同じ欄：両方の文が残り、片方は「（別の端末の文）」の枠で読めて、消せる");

  // 鍵と設定
  await synced();
  await page.click("[data-go=settings]");
  await check("14-設定", true);
  await page.click("#btn-key-new");
  await check("15-鍵を作る");
  const code = await text("#key-code");
  await page.fill("#key-check", code.slice(-5));
  await page.click("#btn-key-ok");
  await page.waitForSelector("#btn-encrypt:not([disabled])");
  page.once("dialog", (d) => d.accept());
  await page.click("#btn-encrypt");
  await until(() => page.evaluate(() => TemplateSync.state.mode === "vault"));
  await synced();
  await page.evaluate(() => { templates[0].imported = { at: Date.now(), ok: false, reason: "Comiruにログインし直してください", okAt: Date.now() - 86400e3 }; saveTemplates(); });
  await synced();
  await check("16-設定（暗号化した後）", true);
  await page.click("#settings [data-act=back]");
  assert.match(await text("#sync-strip"), /名簿を取り込めませんでした/);
  await page.click(".top [data-go=past]");
  await page.waitForSelector("#screen .note");
  assert.match(await text("#screen .note"), /30日で消えます/);
  await page.click("#screen [data-act=back]");
  await page.waitForSelector(".top");
  await page.click("[data-go=settings]");
  await page.click("#btn-template");
  await check("17-ひな形の文面");
  await page.evaluate(() => { const b = document.getElementById("field-body"); b.focus(); b.setSelectionRange(0, 3); });
  await page.click("#btn-make-slot");
  await page.fill("#slots-editor .slot-block:first-child .slot-label", "始まり");
  assert.match(await page.inputValue("#field-body"), /^【始まり】/);
  await page.click("#slots-editor .slot-block:first-child .btn-add-option");
  await page.click("#btn-make-field");
  await page.click("#btn-cancel");
  await page.click("#btn-template");
  await page.click("#template-form [type=submit]");
  const shell = await page.evaluate(() => { const { body, slots, fields } = templates[0]; return { body, slots, fields }; });
  assert.deepEqual(shell, { body: SHELL.body, slots: SHELL.slots, fields: SHELL.fields });
  step("鍵の登録・暗号化への切り替え・ひな形の画面。開いて保存しても文面は変わらない");

  // ファイル
  const file = { ...SHELL, id: "T", savedInputs: [{ ...frame("a", "架空 ハル", 4, "中１", "英語"), values: {} }, frame("n", "架空 ルイ", 4, "中２", "英語", WROTE)] };
  await page.setInputFiles("#import-file", { name: "x.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify([file, { ...SHELL, id: "other" }])) });
  await until(async () => !!(await entryOf("n")));
  assert.equal((await entryOf("a")).values.book, "例題集");
  assert.equal(await page.evaluate(() => templates.length), 1);
  step("読み込み：足りない枠だけ足し、今ある枠もひな形も変えない");

  await synced();
  assert.deepEqual(errors, []);
  // Closed while a sync is still on its way: nothing may fail because of that.
  let asked = 0;
  w.fault = () => { asked++; return new Promise((r) => setTimeout(r, 400)); };
  await page.evaluate(() => { TemplateSync.sync(); });
  await until(() => asked > 0, "同期が始まらない");
} catch (e) {
  if (shots) await page.screenshot({ path: path.join(shots, "zz-失敗.png") });
  console.error(errors);
  throw e;
} finally {
  closing = true;
  await browser.close();
  await Promise.all(pending);
  site.closeAllConnections();
  site.close();
  for (const f of cleanups) f();
}
