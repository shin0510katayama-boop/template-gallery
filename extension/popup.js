// 拡張機能の画面。Shows counts, differences and reasons; no names ever reach it.
const $ = (id) => document.getElementById(id);
const el = (tag, text, cls) => Object.assign(document.createElement(tag), { textContent: text, className: cls || "" });
const when = (at) => new Date(at).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
const LINES = [
  ["same", "一致"], ["added", "アプリに足りない枠", "足した枠"], ["moved", "講が変わった枠"], ["returned", "担当に戻った枠"],
  ["goneBlank", "担当から外れた空の枠"], ["goneWritten", "担当から外れた入力済みの枠"],
  ["extra", "アプリにだけある枠"], ["kept", "本日消したので足さない枠"],
];
const headline = (r) => (r.ok ? `${r.count}件を読み、${r.live ? "保存しました" : "比べました（保存なし）"}` : `${r.live ? "取り込み失敗" : "失敗"}：${reasonOf(r.code)}`);
const labelOf = ([, compared, saved], live) => (live && saved) || compared;
const differs = (c, live) => LINES.slice(1).filter(([k]) => c[k]).map((x) => `${labelOf(x, live)} ${c[x[0]]}`).join("、") || "違いなし";

async function show() {
  const { live = false, last, history = [] } = await chrome.storage.local.get();
  // A run takes two or three minutes at most; an older mark was left by one Chrome cut short.
  const since = (await chrome.storage.session.get("running")).running;
  const running = !!since && Date.now() - since < 5 * 60e3;
  $("mode").textContent = live ? "動作：名簿に保存する" : "動作：試しに読むだけ（保存しません）";
  $("run").disabled = !!running;
  $("run").textContent = running ? "読んでいます…" : "いま読む";
  $("toggle").textContent = live ? "試しに読むだけに戻す" : "名簿に保存する動作に切り替える";
  $("sure-text").textContent = live ? "保存をやめ、比べるだけに戻します。" : "次から、読んだ内容をアプリの名簿に保存します。1週間の比較で違いがないことを確かめましたか。";

  const box = $("last");
  box.replaceChildren();
  if (!last) box.append(el("p", "まだ読んでいません"));
  else {
    box.append(el("p", when(last.at)), el("p", headline(last), last.ok ? "" : "failed"));
    if (last.counts) {
      const list = el("ul", "");
      for (const x of LINES) if (last.counts[x[0]] || x[0] === "same") list.append(el("li", `${labelOf(x, last.live)}：${last.counts[x[0]]}`));
      box.append(list);
    }
    const komas = last.byKoma || (last.komas || []).map(([koma, comiru]) => ({ koma, comiru }));
    if (komas.length) {
      const table = el("table", "");
      const row = (tag, cells) => { const tr = el("tr", ""); tr.append(...cells.map((c) => el(tag, c))); table.append(tr); };
      row("th", ["講", "Comiru", "アプリ"]);
      for (const k of komas) row("td", [k.koma ? `${k.koma}講` : "なし", `${k.comiru}`, k.app === undefined ? "−" : `${k.app}`]);
      box.append(table);
    }
  }
  $("history").replaceChildren(...history.map((r) => el("li", `${when(r.at)} ${headline(r)}${r.counts ? `（${differs(r.counts, r.live)}）` : ""}`, r.ok ? "" : "failed")));
}

$("run").addEventListener("click", () => chrome.runtime.sendMessage({ type: "run" }));
$("toggle").addEventListener("click", () => { $("sure").hidden = false; });
$("no").addEventListener("click", () => { $("sure").hidden = true; });
$("yes").addEventListener("click", async () => {
  const { live = false } = await chrome.storage.local.get("live");
  await chrome.storage.local.set({ live: !live });
  // What was only compared today has not been saved yet.
  await chrome.storage.local.remove("ok");
  $("sure").hidden = true;
});
chrome.storage.onChanged.addListener(show);
show();
