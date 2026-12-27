// Comiruの「本日の担当生徒一覧」を読む部分。Everything that depends on how that page is
// built is in this file. It only looks: no clicks, no typing, no requests, no links followed.
//
// Chrome runs it on that one page (see manifest.json) and it stays idle until the
// extension asks. It runs apart from the page's own scripts, which replace String.trim.
//
// Reading is all or nothing: a row that does not look exactly as expected fails the
// whole list, so a changed page can never pass for a changed 担当.
(function (root, factory) {
  const reader = factory();
  if (typeof module === "object" && module.exports) { module.exports = reader; return; }
  root.chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (sender.id !== root.chrome.runtime.id || !msg || msg.type !== "read") return false;
    reader.settled(root.document, msg.date).then(reply);
    return true;
  });
})(globalThis, () => {
  const HEADING = "本日の担当生徒一覧";
  const EMPTY = "データがありません";
  const COLUMNS = { koma: "コマ", name: "氏名", time: "授業時間", grade: "学年", subjects: "科目" };
  // Things that may share a cell with the name.
  const NOT_NAMES = /^(?:(?:前回指導報告書|授業履歴・予定|入室中|退室中|未入室|入室|退室|欠席|振替|生徒番号)\s*)+$/;
  const TIMES = /(\d{1,2}:\d{2})\s*[-‐-―ー−~〜～]\s*(\d{1,2}:\d{2})/;
  const GRADE = /年生|年長|年中|年少|既卒|高卒|卒業|浪人|社会人/;

  const tidy = (s) => String(s || "").replace(/\s+/gu, " ").replace(/\p{C}/gu, "").trim();
  // Full-width digits and the like, for matching. Names and 科目 are kept as written.
  const plain = (s) => s.normalize("NFKC");
  /** Visible lines only: icons and hidden hints are left out. */
  const lines = (el) => (el ? el.innerText.split("\n").map(tidy).filter(Boolean) : []);
  const text = (el) => lines(el).join(" ");
  const shown = (el) => !el.getClientRects || el.getClientRects().length > 0;
  const fail = (code, extra) => ({ ok: false, code, ...extra });

  /** Rows as arrays by column, with merged cells repeated in every place they cover. */
  function gridOf(table) {
    const rows = [];
    const below = [];
    for (const tr of table.rows) {
      if (!shown(tr)) continue;
      const row = [];
      let c = 0;
      const fill = () => { while (below[c] && below[c].left > 0) { row[c] = below[c].cell; below[c].left--; c++; } };
      for (const cell of tr.cells) {
        fill();
        for (let i = 0; i < (cell.colSpan || 1); i++, c++) {
          row[c] = cell;
          below[c] = { cell, left: (cell.rowSpan || 1) - 1 };
        }
      }
      fill();
      rows.push(row);
    }
    return rows;
  }

  function columnsOf(row) {
    const names = row.map((c) => plain(text(c)));
    const at = Object.fromEntries(Object.entries(COLUMNS).map(([k, label]) => [k, names.indexOf(label)]));
    return Object.values(at).every((i) => i >= 0) ? at : null;
  }

  /** The innermost element with the list's heading. */
  function headingOf(doc) {
    let best = null;
    for (const el of doc.querySelectorAll("h1,h2,h3,h4,h5,h6,div,p,span,caption,legend,strong,b,th,td")) {
      const t = el.textContent;
      if (!t.includes(HEADING) || (best && t.length >= best.textContent.length)) continue;
      best = el;
    }
    return best;
  }

  /** The date in the heading, as YYYY-MM-DD. */
  function dateOf(heading) {
    if (!heading) return null;
    const m = /[((](\d{4})[/.\-年](\d{1,2})[/.\-月](\d{1,2})/.exec(heading.textContent.normalize("NFKC").replace(/\s+/g, "").split(HEADING)[1]);
    return m ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` : "";
  }

  /** On a day without students the list has no table at all, only 「データがありません」 below
   * its heading. Other lists on the page say the same, so only the block this heading is in
   * counts, and only if nothing else in there could be the list or belong to another one. */
  function saysNobody(heading) {
    let block = heading;
    while (block && block.tagName !== "SECTION") block = block.parentElement;
    if (!block || !shown(heading) || block.querySelectorAll("table").length) return false;
    for (const h of block.querySelectorAll("h1,h2,h3,h4,h5,h6")) if (!h.textContent.includes(HEADING)) return false;
    const says = [];
    for (const el of block.querySelectorAll("*")) {
      if (shown(el) && text(el).includes(EMPTY) && ![...el.children].some((c) => shown(c) && text(c).includes(EMPTY))) says.push(text(el));
    }
    return says.length === 1 && says[0] === EMPTY;
  }

  function studentOf(row, at, koma, times) {
    const nameLines = lines(row[at.name]).flatMap((l) => {
      const m = /^(\d{2,})\s+(\D+)$/u.exec(l);
      return m ? [m[1], m[2]] : [l];
    }).map((l) => l.replace(/^生徒番号\s*[:：]?\s*(?=\p{Nd})/u, "")).filter((l) => !NOT_NAMES.test(l) && !TIMES.test(plain(l)));
    const isNumber = (l) => /^\d{2,}$/.test(plain(l));
    const numbers = nameLines.filter(isNumber).map(plain);
    const names = nameLines.filter((l) => !isNumber(l));
    const own = TIMES.exec(plain(text(row[at.time])));
    const [start, end] = own ? [own[1], own[2]] : times || [];
    const grade = plain(text(row[at.grade]));
    const good = koma && start && numbers.length === 1 && names.length === 1
      && !/\p{Nd}/u.test(names[0]) && names[0].length <= 40 && GRADE.test(grade) && grade.length <= 20;
    return good ? { koma, no: numbers[0], name: names[0], start: start.padStart(5, "0"), end: end.padStart(5, "0"), grade, subjects: text(row[at.subjects]) } : null;
  }

  /** @returns {{ok:true,date:string,rows:Object[]}|{ok:false,code:string,bad?:number}} */
  function read(doc, today) {
    const heading = headingOf(doc);
    const date = dateOf(heading);
    if (date === null) return fail([...doc.querySelectorAll("input")].some((i) => i.type === "password") ? "login" : "no_heading");
    if (date === "") return fail("no_date");
    if (date !== today) return fail("date_mismatch");

    const rows = [];
    let bad = 0;
    let tables = 0;
    let empty = false;
    for (const table of doc.querySelectorAll("table")) {
      if (!shown(table)) continue;
      const grid = gridOf(table);
      const head = grid.findIndex((row) => columnsOf(row));
      if (head < 0) continue;
      tables++;
      const at = columnsOf(grid[head]);
      let koma = null;
      let times = null;
      for (const row of grid.slice(head + 1)) {
        const cells = [...new Set(row)].filter((c) => c && text(c));
        if (!cells.length || columnsOf(row)) continue;
        if (cells.length === 1 && text(cells[0]) === EMPTY) { empty = true; continue; }
        const first = /^(\d{1,2})\s*講/.exec(plain(text(cells[0])));
        if (first) {
          koma = Number(first[1]);
          const m = TIMES.exec(plain(text(cells[0])));
          times = m ? [m[1], m[2]] : null;
          if (cells.length === 1) continue;
        }
        const student = studentOf(row, at, koma, times);
        if (student) rows.push(student); else bad++;
      }
    }
    if (!tables) return saysNobody(heading) ? { ok: true, date, rows: [] } : fail("no_table");
    if (bad) return fail("unreadable_row", { bad });
    if (new Set(rows.map((r) => `${r.no}/${r.koma}`)).size !== rows.length) return fail("duplicate_row");
    if (!rows.length && !empty) return fail("empty_unsure");
    if (rows.length && empty) return fail("empty_unsure");
    return { ok: true, date, rows };
  }

  /** The list may arrive after the page itself: wait until it has stopped changing. */
  async function settled(doc, today, { wait = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now(), limit = 20000 } = {}) {
    const from = now();
    let last = null;
    let since = 0;
    for (;;) {
      const got = read(doc, today);
      const key = JSON.stringify(got);
      if (key !== last) { last = key; since = now(); }
      // 「データがありません」 can be what a list shows while it is still loading.
      if (got.ok && now() - since >= (got.rows.length ? 2000 : 6000)) return got;
      if (now() - from >= limit) return got.ok ? fail("still_changing") : got;
      await wait(500);
    }
  }

  return { read, settled };
});
