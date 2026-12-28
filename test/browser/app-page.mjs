// The app in a real WebKit at iPhone width, over the local fake server, for the tests in this folder.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { world, day } from "../harness.mjs";
import { SHELL } from "../report-shell.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");

const lesson = (koma, grade, subjects) => ({ no: `${koma}${grade}${subjects}`, koma, start: { 4: "17:00", 5: "18:20", 6: "19:40" }[koma], end: { 4: "18:10", 5: "19:30", 6: "20:50" }[koma], grade, subjects });
export const frame = (id, name, koma, grade, subjects, texts = null, more = {}) => ({
  id, name, group: `${koma}講`, date: day(), savedAt: Date.now() - 3600e3, lesson: lesson(koma, grade, subjects),
  values: Object.fromEntries(SHELL.fields.map((f, i) => [f.id, texts ? texts[i] : ""])),
  selections: { q: texts ? "q2" : "q1", mood: "m1", point: "p1" }, ...more,
});

/** `it.online` false makes the app's own server fail; `it.close()` ends everything. */
export async function openApp(saved, pwDir, shots) {
  const { webkit } = createRequire(path.join(path.resolve(pwDir), "x.js"))("playwright");
  const cleanups = [];
  const w = await world({ after: (f) => cleanups.push(f) }, { saved });
  { // the ひな形 in use instead of the harness's short one
    const store = w.store.db.get("template:sync");
    const d = JSON.parse(store.d);
    Object.assign(d.templates[0], { body: SHELL.body, slots: SHELL.slots, fields: SHELL.fields });
    store.d = JSON.stringify(d);
  }
  const errors = [];
  const it = { online: true, closing: false };
  const pending = new Set();
  /** Answers still on their way are waited for before the servers behind them go away. One that
   * fails while the test is running counts as an error of the test. */
  const site = http.createServer((req, res) => {
    const job = answer(req, res).catch((e) => { if (!it.closing) errors.push(`${req.url}: ${e.message}`); res.destroy(); }).finally(() => pending.delete(job));
    pending.add(job);
  });
  async function answer(req, res) {
    let sent = "";
    for await (const c of req) sent += c;
    const url = new URL(req.url, "http://x");
    if (url.pathname.startsWith("/api/")) {
      if (!it.online) { res.writeHead(500, { "Content-Type": "application/json" }).end("{}"); return; }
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
  async function close() {
    it.closing = true;
    await browser.close();
    await Promise.all(pending);
    site.closeAllConnections();
    site.close();
    for (const f of cleanups) f();
  }
  return Object.assign(it, { APP, w, page, errors, step, until, text, entryOf, synced, check, close });
}
