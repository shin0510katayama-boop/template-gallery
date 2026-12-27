// The real extension in a real Chromium, with a made-up Comiru and the local fake server.
//   node test/browser/extension.mjs <folder where playwright is installed> [folder for screenshots]
// Not part of `npm test` because it needs a browser (and openssl). Every address leads to a
// server started here, so neither production nor Comiru is ever reached.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import FrameVault from "../../frame-vault.js";
import { world, entry, day, SECRET } from "../harness.mjs";
import { page as comiruPage, emptyDay, listTable, student, CLASS, LOGIN } from "../comiru-page.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const EXT = path.join(ROOT, "extension");
const APP = "https://template-gallery-tan.vercel.app";
const TOP = "https://comiru.jp/sakurasaku-izumoekiminami/top";
const [pwDir, shots] = process.argv.slice(2);
const { chromium } = createRequire(path.join(path.resolve(pwDir), "x.js"))("playwright");

const cleanups = [];
const w = await world({ after: (f) => cleanups.push(f) }, { saved: [{ ...entry("a", "架空 花子", "5", "入力済みの文"), date: day() }] });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ext-test-"));
const [keyFile, certFile] = ["key.pem", "cert.pem"].map((f) => path.join(profile, f));
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=test", "-keyout", keyFile, "-out", certFile], { stdio: "ignore" });

let list = CLASS;
let mode = "list"; // "login", "none" (no students, no table) or "late" (the same, until the table comes)
const LATE = `<script>setTimeout(()=>{document.querySelector(".daily-student").parentElement.querySelector(".cr-block__content").innerHTML=${JSON.stringify(listTable(day())).replaceAll("</", "<\\/")}},4000)</script>`;
const asked = [];
const html = (body) => `<!DOCTYPE html><meta charset="utf-8"><body>${body}</body>`;
/** @returns {Promise<{status?:number, type?:string, body:string|Buffer, headers?:Object}>} */
async function answer(req, url, sent) {
  if (url.host === "comiru.jp") {
    if (mode === "login" && url.pathname.endsWith("/top")) return { status: 302, body: "", headers: { Location: "/login" } };
    if (url.pathname === "/login") return { body: html(LOGIN) };
    if (url.pathname !== new URL(TOP).pathname) return { status: 404, body: "" };
    // Like the real page, which replaces these and would break a reader sharing its scripts.
    return { body: html(`<script>String.prototype.trim=()=>"x";Array.prototype.filter=()=>[];document.addEventListener("click",()=>{window.clicked=1})</script>${mode === "list" ? comiruPage({ date: day(), list }) : emptyDay({ date: day() })}${mode === "late" ? LATE : ""}`) };
  }
  if (url.origin !== APP) return { status: 404, body: "" };
  if (url.pathname.startsWith("/api/")) {
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([h]) => /^(authorization|content-type|x-sync-secret)$/.test(h)));
    const res = await fetch(w.vaultUrl.replace("/api/vault", "") + url.pathname + url.search, { method: req.method, headers, body: sent || undefined });
    return { status: res.status, type: "application/json", body: await res.text() };
  }
  const file = path.join(ROOT, url.pathname === "/" ? "index.html" : url.pathname);
  if (!fs.existsSync(file)) return { status: 404, body: "" };
  const type = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png" }[path.extname(file)];
  return { type, body: fs.readFileSync(file) };
}
const errors = [];
let closing = false;
const pending = new Set();
// As in screens.mjs: wait for answers still on their way, and let no failure pass unseen.
const sites = https.createServer({ key: fs.readFileSync(keyFile), cert: fs.readFileSync(certFile) }, (req, res) => {
  const job = serve(req, res).catch((e) => { if (!closing) errors.push(`${req.url}: ${e.message}`); res.destroy(); }).finally(() => pending.delete(job));
  pending.add(job);
});
async function serve(req, res) {
  let sent = "";
  for await (const c of req) sent += c;
  const url = new URL(req.url, `https://${req.headers.host}`);
  asked.push(`${req.method} ${url.origin}${url.pathname}`);
  const a = await answer(req, url, sent);
  res.writeHead(a.status || 200, { "Content-Type": a.type || "text/html; charset=utf-8", ...a.headers });
  res.end(a.body);
}
await new Promise((r) => sites.listen(0, "127.0.0.1", r));
const ctx = await chromium.launchPersistentContext(path.join(profile, "chrome"), {
  channel: "chromium", headless: true, viewport: { width: 390, height: 844 }, timeout: 40e3,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, `--host-resolver-rules=MAP * 127.0.0.1:${sites.address().port}`, "--ignore-certificate-errors"],
});
const logged = [];
ctx.on("page", (p) => { p.on("pageerror", (e) => errors.push(e.message)); p.on("console", (m) => logged.push(m.text())); });

try {
  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker");
  sw.on("console", (m) => logged.push(m.text()));
  const popup = await ctx.newPage();
  await popup.goto(sw.url().replace("background.js", "popup.html"));
  const shot = async (p, name) => { if (shots) await p.screenshot({ path: path.join(shots, `${name}.png`) }); };
  const read = async () => {
    const before = await popup.evaluate(async () => (await chrome.storage.local.get("last")).last?.at || 0);
    await popup.click("#run");
    for (let i = 0; ; i++) {
      const done = await popup.evaluate(async (at) => ((await chrome.storage.local.get("last")).last?.at || 0) > at && !(await chrome.storage.session.get("running")).running, before);
      if (done) break;
      assert.ok(i < 200, "終わらない");
      await popup.waitForTimeout(300);
    }
    assert.equal(ctx.pages().filter((p) => p.url().startsWith("https://comiru.jp")).length, 0, "Comiruのタブは閉じる");
    return popup.evaluate(async () => ({ text: document.querySelector("#last").innerText, last: (await chrome.storage.local.get("last")).last, badge: await chrome.action.getBadgeText({}) }));
  };
  const step = (name, got) => console.log(`✔ ${name}`, got ? got.text.replace(/\n+/g, " / ") : "");

  assert.match(await popup.textContent("#mode"), /試しに読むだけ/);
  let got = await read();
  assert.deepEqual([got.last.code, got.last.count, got.badge], ["app_no_secret", 3, "!"]);
  step("アプリが未設定でも、Comiruの件数は出る", got);

  const app = await ctx.newPage();
  await app.goto(`${APP}/`);
  const code = await FrameVault.newKey();
  await app.evaluate(async ([secret, key]) => { await TemplateSync.configure(secret); await TemplateSync.setKey(key); await TemplateSync.encrypt(); }, [SECRET, code]);
  const client = await FrameVault.connect({ code, url: w.vaultUrl });
  const held = async () => (await client.read()).data.templates[0];
  const names = async () => (await held()).savedInputs.map((e) => [e.name, e.group, e.values.f1, !!e.lesson?.gone]);
  const start = JSON.stringify(await held());

  got = await read();
  assert.deepEqual([got.last.ok, got.last.counts.same, got.last.counts.added, got.badge], [true, 1, 2, ""]);
  assert.equal(JSON.stringify(await held()), start);
  step("試しに読むだけ：差分が出て、何も保存しない", got);
  await shot(popup, "popup-trial");

  await app.close();
  await popup.click("#toggle");
  await popup.click("#yes");
  got = await read();
  assert.equal(got.last.ok, true);
  assert.deepEqual(await names(), [["架空 花子", "5講", "入力済みの文", false], ["架空 次郎", "5講", "", false], ["例示 三郎", "6講", "", false]]);
  assert.equal(ctx.pages().filter((p) => p.url().startsWith(APP)).length, 0, "自分で開いたアプリのタブは閉じる");
  step("保存する動作：アプリを閉じていても枠が足される", got);

  list = [CLASS[2], student(90004, "架空 四郎", 7)];
  got = await read();
  assert.deepEqual([got.last.counts.goneWritten, got.last.counts.goneBlank, got.last.counts.added], [1, 1, 1]);
  assert.deepEqual((await names())[0], ["架空 花子", "5講", "入力済みの文", true]);
  step("担当の入れ替わり", got);
  await shot(popup, "popup-live");

  const phone = await ctx.newPage();
  await phone.goto(`${APP}/`);
  await phone.waitForFunction(() => templates[0]?.savedInputs.length === 4);
  const groups = await phone.evaluate(() => [...document.querySelectorAll(".row")].map((g) => g.innerText.replace(/\s+/g, " ")));
  assert.ok(groups.some((g) => /架空 花子.*担当から外れました/.test(g)));
  assert.ok(!groups.some((g) => /架空 次郎/.test(g)));
  await shot(phone, "app-list");

  mode = "login";
  const kept = await names();
  got = await read();
  assert.deepEqual([got.last.code, got.badge], ["not_open", "!"]);
  assert.deepEqual(await names(), kept);
  assert.match(await phone.evaluate(() => document.querySelector("#roster-status").textContent), /取り込み失敗.*ログイン.*最後の成功/);
  assert.equal(phone.isClosed(), false, "開いていたアプリのタブは閉じない");
  step("ログイン切れ：枠はそのまま、理由が両方に出る", got);
  assert.match(await phone.innerText("#sync-strip"), /名簿を取り込めませんでした/);
  await phone.click("[data-go=settings]");
  await phone.focus("#sync-secret");
  await shot(phone, "app-failed");
  got = await read();
  assert.equal(got.last.code, "app_busy");
  step("アプリで打っている間は待つ", got);
  await phone.click("#settings [data-act=back]");

  // 変換の途中で裏に回す：途中の文が送られ、変換はそのまま続けられる。
  await phone.click(".row");
  await phone.locator(".fill").first().fill("");
  await phone.locator(".fill").first().focus();
  const ime = await ctx.newCDPSession(phone);
  await ime.send("Input.imeSetComposition", { text: "へんかん", selectionStart: 4, selectionEnd: 4 });
  const hide = (hidden) => phone.evaluate((x) => { Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (x ? "hidden" : "visible") }); document.dispatchEvent(new Event("visibilitychange")); }, hidden);
  await phone.evaluate(() => { window.ended = 0; document.activeElement.addEventListener("compositionend", () => { window.ended++; }); });
  await hide(true);
  for (let i = 0; !JSON.stringify(await held()).includes("へんかん"); i++) { assert.ok(i < 50, "変換の途中の文が届かない"); await phone.waitForTimeout(100); }
  assert.equal(await phone.evaluate(() => window.ended), 0);
  await hide(false);
  await ime.send("Input.insertText", { text: "変換" });
  assert.equal(await phone.locator(".fill").first().inputValue(), "変換");
  await phone.locator(".fill").first().fill("入力済みの文");
  await phone.locator(".fill").first().blur();
  await phone.click("#screen [data-act=back]");
  step("変換の途中で裏に回しても、文は届き、変換は続けられる");

  mode = "list";
  list = [];
  got = await read();
  assert.deepEqual([got.last.ok, got.last.count], [true, 0]);
  step("0人の日", got);
  mode = "late";
  got = await read();
  assert.deepEqual([got.last.ok, got.last.count], [true, 3]);
  step("「データがありません」の後から表が出る日は、表を読む", got);
  mode = "none";
  got = await read();
  assert.deepEqual([got.last.ok, got.last.count, got.badge], [true, 0, ""]);
  step("表がまったく出ない0人の日（実物と同じ作り）", got);
  mode = "list";

  // The structure script must work on the page as it is and give no names away.
  list = CLASS;
  const p = await ctx.newPage();
  await p.goto(TOP);
  const shape = await p.evaluate(fs.readFileSync(path.join(EXT, "check-structure.js"), "utf8"));
  assert.doesNotMatch(shape, /架空|花子|次郎|例示|三郎|先生|9000|数IIB|算数|英語|kakuu|NoId|宿題 5|読まない/);
  assert.match(shape, /student\/S_＊\]/);
  assert.deepEqual(JSON.parse(shape).空の表示.map((x) => x.一覧の表の中), [false]);
  assert.match(shape, /コマ/);
  assert.equal(await p.evaluate(() => window.clicked), undefined);
  if (shots) fs.writeFileSync(path.join(shots, "structure.json"), shape);
  step("確認用スクリプトは名前を出さない");

  const stored = await popup.evaluate(async () => JSON.stringify([await chrome.storage.local.get(), await chrome.storage.session.get()]));
  for (const text of [stored, logged.join("\n")]) assert.doesNotMatch(text, /架空|例示|9000|入力済みの文/);
  assert.ok(!stored.includes(code) && !stored.includes(SECRET));
  assert.deepEqual([...new Set(asked.filter((u) => u.includes("comiru.jp") && !u.endsWith("/favicon.ico")))].sort(), ["GET https://comiru.jp/login", `GET ${TOP}`]);
  assert.deepEqual(errors, []);
  step("拡張機能の中に名前・合言葉・鍵が残らず、Comiruは一覧を開いただけ");
} finally {
  closing = true;
  await ctx.close();
  await Promise.all(pending);
  sites.closeAllConnections();
  sites.close();
  for (const f of cleanups) f();
  fs.rmSync(profile, { recursive: true, force: true });
}
