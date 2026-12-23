// 取り込みの進行役。Opens Comiru's list, has comiru-reader.js read it, and hands the result
// to the 指導報告書 app opened in this same Chrome.
//
// This extension holds no 合言葉 and no 鍵 and sends nothing over the network itself: the app
// page already has both, and it does the matching, encrypting and sending. Names pass
// through memory only. What is stored here is times, counts and reasons. Nothing is logged.
importScripts("reasons.js", "schedule.js");

const COMIRU = "https://comiru.jp/sakurasaku-izumoekiminami/top";
const APP = "https://template-gallery-tan.vercel.app/";
const HISTORY = 40;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stop = (code) => Object.assign(new Error(code), { code });
const within = (ms, promise) => Promise.race([promise, sleep(ms).then(() => { throw stop("timeout"); })]);
const load = async () => ({ live: false, last: null, ok: null, history: [], ...await chrome.storage.local.get() });

// ---- タブ ----
// Tabs opened here are closed here, including those left by a run Chrome cut short.
async function openTab(url, code) {
  let tab;
  try { tab = await chrome.tabs.create({ url, active: false }); } catch { throw stop("no_window"); }
  const { opened = [] } = await chrome.storage.session.get("opened");
  await chrome.storage.session.set({ opened: [...opened, tab.id] });
  for (let i = 0; i < 90; i++) {
    const now = await chrome.tabs.get(tab.id).catch(() => null);
    if (!now) throw stop(code);
    if (now.status === "complete") return tab.id;
    await sleep(500);
  }
  throw stop(code);
}
async function closeTabs() {
  const { opened = [] } = await chrome.storage.session.get("opened");
  await Promise.all(opened.map((id) => chrome.tabs.remove(id).catch(() => {})));
  await chrome.storage.session.remove("opened");
}

// ---- Comiru ----
async function readComiru(date) {
  const id = await openTab(COMIRU, "not_open");
  // Chrome puts the reader on that one page only. No answer means we were sent elsewhere.
  for (let i = 0; ; i++) {
    try { return await within(40e3, chrome.tabs.sendMessage(id, { type: "read", date })); } catch (e) {
      if (e.code) throw e;
      if (i === 5) throw stop("not_open");
      await sleep(500);
    }
  }
}

// ---- アプリ ----
/** An app tab that is already open is used as it is: two at once would each keep their own copy. */
async function appTab() {
  return (await chrome.tabs.query({ url: `${APP}*` })).find((t) => !t.discarded && t.status === "complete" && new URL(t.url).pathname === "/");
}
async function openApp() {
  const open = await appTab();
  return open ? open.id : openTab(APP, "app_not_open");
}
/** Someone is typing in the app: no point in reading Comiru yet. */
async function appBusy() {
  const open = await appTab();
  if (!open) return false;
  const [{ result }] = await within(10e3, chrome.scripting.executeScript({
    target: { tabId: open.id }, world: "MAIN", func: () => typeof TemplateSync !== "undefined" && TemplateSync.busy === true,
  })).catch(() => [{}]);
  return result === true;
}
async function inApp(id, read) {
  const [{ result }] = await within(90e3, chrome.scripting.executeScript({
    target: { tabId: id },
    world: "MAIN",
    args: [read],
    func: async (x) => {
      if (typeof TemplateSync === "undefined" || !TemplateSync.importRoster) return { ok: false, code: "app_old" };
      try { return await TemplateSync.importRoster(x); } catch { return { ok: false, code: "unknown" }; }
    },
  }).catch(() => { throw stop("app_not_open"); }));
  return result || { ok: false, code: "unknown" };
}

// ---- 1回分 ----
async function once(trigger) {
  const { live } = await load();
  const date = Schedule.today(Date.now());
  const out = { at: Date.now(), date, trigger, live, ok: false };
  try {
    await closeTabs();
    if (await appBusy()) throw stop("app_busy");
    let read;
    try { read = await readComiru(date); } catch (e) { read = { ok: false, code: e.code || "unknown" }; }
    if (!read || !read.ok) {
      out.code = (read && read.code) || "unknown";
      // The app shows the reason too, once saving is switched on.
      if (live) await openApp().then((id) => inApp(id, { date, live, fail: reasonOf(out.code) })).catch(() => {});
      return out;
    }
    out.count = read.rows.length;
    out.first = read.rows.map((r) => r.start).sort()[0] || null;
    out.komas = Object.entries(Object.groupBy(read.rows, (r) => r.koma)).map(([koma, list]) => [Number(koma), list.length]);
    const done = await inApp(await openApp(), { date, live, rows: read.rows });
    out.ok = done.ok === true;
    if (!out.ok) out.code = done.code;
    out.counts = done.counts;
    out.byKoma = done.byKoma;
  } catch (e) {
    out.code = e.code || "unknown";
  } finally {
    await closeTabs();
  }
  return out;
}

let running = null;
function run(trigger) {
  running = running || (async () => {
    // Chrome stops an extension that looks idle; asking it anything counts as activity.
    const awake = setInterval(() => chrome.runtime.getPlatformInfo(), 15e3);
    await chrome.storage.session.set({ running: Date.now() });
    try {
      const out = await once(trigger);
      const { history } = await load();
      await chrome.storage.local.set({
        last: out,
        history: [out, ...history].slice(0, HISTORY),
        ...(out.ok ? { ok: { date: out.date, at: out.at, first: out.first } } : {}),
      });
      await chrome.action.setBadgeText({ text: out.ok ? "" : "!" });
      await chrome.action.setBadgeBackgroundColor({ color: "#c62828" });
      if (out.code === "app_busy") await chrome.alarms.create("retry", { delayInMinutes: 5 });
      else await chrome.alarms.clear("retry");
    } finally {
      clearInterval(awake);
      await chrome.storage.session.remove("running");
      running = null;
      await plan();
    }
  })();
  return running;
}
async function plan() {
  await chrome.alarms.create("next", { when: Schedule.next(Date.now(), (await load()).ok) });
}

chrome.runtime.onInstalled.addListener(plan);
// A minute after Chrome opens, so the network and the login are there.
chrome.runtime.onStartup.addListener(async () => { await plan(); await chrome.alarms.create("start", { delayInMinutes: 1 }); });
chrome.alarms.onAlarm.addListener(async ({ name }) => {
  if (Schedule.due(Date.now(), (await load()).ok)) await run(name === "start" ? "start" : "time");
  else await plan();
});
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !msg || msg.type !== "run") return false;
  run("button").then(() => reply(true), () => reply(false));
  return true;
});
