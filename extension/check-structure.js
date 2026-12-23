// Comiruの一覧の「作り」だけを調べる確認用スクリプト。
// Run in the console (or a JavaScript tool) on https://comiru.jp/sakurasaku-izumoekiminami/top.
// It only looks at the page and sends nothing. Every word outside KEEP is reduced to the kind
// of letters it has (漢 か カ A 9), so names, numbers and the like do not come out.
// The page replaces String.trim and Array.filter, so neither is used here.
(() => {
  const KEEP = /本日の担当生徒一覧|コマ|氏名|授業時間|入室状況|学年|科目|前回の実施単元|前回の宿題|前回指導報告書|授業履歴・予定|データがありません|退室中|入室中|未入室|生徒番号|講師|講|年生|表示/g;
  const maskPart = (s) => s.replace(/\p{Script=Han}+/gu, "漢").replace(/\p{Script=Hiragana}+/gu, "か")
    .replace(/[\p{Script=Katakana}ー]+/gu, "カ").replace(/[A-Za-zＡ-Ｚａ-ｚ]+/g, "A").replace(/\p{Nd}/gu, "9")
    .replace(/\p{Co}/gu, "■").replace(/[^\s\p{ASCII}漢かカ■、。・（）「」：〜～−–—]/gu, "?");
  const mask = (s) => {
    let out = "";
    let at = 0;
    for (const m of s.matchAll(KEEP)) { out += maskPart(s.slice(at, m.index)) + m[0]; at = m.index + m[0].length; }
    return (out + maskPart(s.slice(at))).replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, " / ").slice(0, 160);
  };
  // Ids can be letters as well as digits (S_…), so in addresses only known words are kept.
  const WORDS = /^(sakurasaku-izumoekiminami|top|student|students|reports|attendance_record|edit|new|)$/;
  const address = (href) => {
    const [, path, rest] = /^([^?#]*)(.*)$/s.exec(href);
    return path.split("/").map((x) => (WORDS.test(x) ? x : /^\d+$/.test(x) ? "9" : /^S_/.test(x) ? "S_＊" : "＊")).join("/") + (rest ? "?" : "");
  };
  const cls = (el) => (el.getAttribute("class") || "").replace(/S_[\w-]+/g, "S_＊")
    .replace(/[A-Za-z0-9]+/g, (x) => (/^\d+$/.test(x) ? "9" : /\d/.test(x) ? "＊" : x)).replace(/[^\x20-\x7e＊]+/g, "?").slice(0, 80);
  const tag = (el) => el.tagName.toLowerCase() + (cls(el) ? `.${cls(el).split(/\s+/).join(".")}` : "");
  const tree = (el, depth) => (depth === 0 ? [] : Array.from(el.children, (c) => {
    const kids = tree(c, depth - 1);
    const href = c.tagName === "A" ? `[${address(c.getAttribute("href") || "")}]` : "";
    return tag(c) + href + (c.getClientRects().length ? "" : "(非表示)") + (kids.length ? `>(${kids.join(" ")})` : "");
  }));
  const out = { ページ: location.pathname === "/sakurasaku-izumoekiminami/top", 引数あり: location.search !== "", 状態: document.readyState };

  let head = null;
  for (const el of document.querySelectorAll("body *")) {
    if (/^(SCRIPT|STYLE)$/.test(el.tagName) || !el.textContent.includes("本日の担当生徒一覧")) continue;
    if (!head || el.textContent.length <= head.textContent.length) head = el;
  }
  out.見出し = head ? { 要素: tag(head), 親: tag(head.parentElement), 文字: mask(head.innerText), 親の文字: mask(head.parentElement.innerText).slice(0, 80) } : null;
  const now = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10).split("-").map(Number);
  const shown = head && /(\d{4})\D(\d{1,2})\D(\d{1,2})/.exec(head.parentElement.innerText);
  out.見出しは今日 = !!shown && now.every((n, i) => n === Number(shown[i + 1]));
  const date = document.getElementById("date");
  out.日付欄 = date ? { 種類: date.type, 値の形: mask(date.value) } : null;
  out.パスワード欄 = document.querySelectorAll("input[type=password]").length;
  out.枠内ページ = document.querySelectorAll("iframe").length;
  // Other parts of the page say this too, so where it is matters, not whether.
  out.空の表示 = [];
  for (const el of document.querySelectorAll("body *")) {
    if (/^(SCRIPT|STYLE)$/.test(el.tagName) || !el.textContent.includes("データがありません")) continue;
    if (Array.from(el.children).some((c) => c.textContent.includes("データがありません"))) continue;
    const path = [];
    for (let up = el; up && up !== document.body && path.length < 5; up = up.parentElement) path.unshift(tag(up));
    out.空の表示.push({ 場所: path.join(">"), 見える: el.getClientRects().length > 0, 一覧の表の中: !!el.closest("table") && /コマ/.test(el.closest("table").innerText) });
  }

  out.表 = [];
  for (const table of document.querySelectorAll("table")) {
    if (!/氏名/.test(table.innerText) || !/コマ/.test(table.innerText)) continue;
    const kinds = {};
    const order = [];
    const perNumber = {};
    let linkIsNumber = 0;
    let linkIsOther = 0;
    for (const tr of table.rows) {
      const cells = Array.from(tr.cells, (c) => ({
        要素: tag(c), 結合: `${c.rowSpan}x${c.colSpan}`, 文字: mask(c.innerText),
        隠れた文字: c.textContent.replace(/\s/g, "") !== c.innerText.replace(/\s/g, ""), 中: tree(c, 4).join(" ").slice(0, 400),
      }));
      const key = JSON.stringify([tag(tr.parentElement), tag(tr), tr.getClientRects().length > 0, cells]);
      kinds[key] = (kinds[key] || 0) + 1;
      order.push(Object.keys(kinds).indexOf(key) + 1);
      const no = (/(?:^|\s)(\d{2,})(?=\s|$)/.exec(tr.innerText) || [])[1];
      if (no) perNumber[no] = (perNumber[no] || 0) + 1;
      const link = (/\/students\/(\d+)/.exec(tr.innerHTML) || [])[1];
      if (link) { if (link === no) linkIsNumber++; else linkIsOther++; }
    }
    out.表.push({
      要素: tag(table), 行数: table.rows.length,
      同じ生徒が2行以上: Object.values(perNumber).some((n) => n > 1),
      リンクの番号: { 生徒番号と同じ: linkIsNumber, 違う: linkIsOther },
      行の並び: order.join(" "),
      行の種類: Object.entries(kinds).slice(0, 12).map(([k, n]) => { const [親, 行, 見える, セル] = JSON.parse(k); return { 件数: n, 親, 行, 見える, セル }; }),
    });
  }
  return JSON.stringify(out, null, 1);
})();
