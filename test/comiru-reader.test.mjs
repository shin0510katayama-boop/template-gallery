// Reading Comiru's list, on made-up pages.
import test from "node:test";
import assert from "node:assert/strict";
import ComiruReader from "../extension/comiru-reader.js";
import { parse } from "./mini-dom.mjs";
import { page, emptyDay, listTable, student, rowsOf, CLASS, LOGIN, NO_DATA } from "./comiru-page.mjs";

const DAY = "2026-12-21";
const read = (html, today = DAY) => ComiruReader.read(parse(html), today);

for (const shape of ["real", "heading", "merged"]) {
  test(`一覧を読む（${{ real: "実物と同じ作り", heading: "講が見出しの行", merged: "講が縦に結合" }[shape]}）`, () => {
    assert.deepEqual(read(page({ date: DAY, shape })), { ok: true, date: DAY, rows: rowsOf(CLASS) });
  });
  test(`同じ生徒の2コマは2件になる（${shape}）`, () => {
    const list = [student(90001, "架空 花子", 5), student(90001, "架空 花子", 6)];
    assert.deepEqual(read(page({ date: DAY, shape, list })).rows, rowsOf(list));
  });
}
test("一覧の外の「データがありません」で0人にしない。実物と同じ作りで6人を読む", () => {
  const six = [4, 5, 6].flatMap((k) => [student(100 + k, `架空 ${"甲乙丙"[k - 4]}`, k), student(2000 + k, `例示 ${"甲乙丙"[k - 4]}`, k, "中学1年生", "国")]);
  const html = page({ date: DAY, list: six });
  assert.match(html, /データがありません/);
  assert.deepEqual(read(html), { ok: true, date: DAY, rows: rowsOf(six) });
  // 表の行がまだ出ていないだけなら、0人ではなく失敗
  assert.equal(read(html.replace(/<tbody>[^]*<\/tbody>/, "<tbody></tbody>")).code, "empty_unsure");
  // 2人目の行が欠けた形や、氏名のない行は、全体を失敗にする
  assert.equal(read(html.replace("例示　甲", "")).code, "unreadable_row");
});
test("0人は「データがありません」があるときだけ", () => {
  assert.deepEqual(read(page({ date: DAY, list: [] })), { ok: true, date: DAY, rows: [] });
  assert.equal(read(page({ date: DAY, body: "" })).code, "empty_unsure");
});
test("表がまったく出ない0人の日（実物と同じ作り）を、0人と読む", () => {
  assert.deepEqual(read(emptyDay({ date: DAY })), { ok: true, date: DAY, rows: [] });
  assert.equal(read(emptyDay({ date: "2026-12-20" })).code, "date_mismatch");
  assert.equal(read(emptyDay({ date: DAY, title: "前日の担当生徒一覧" })).code, "no_heading");
  // 同じ作りの中に表が出ていれば、その表を読む
  assert.deepEqual(read(emptyDay({ date: DAY, content: listTable(DAY) })).rows, rowsOf(CLASS));
});
test("表がないとき、はっきり0人と分からなければ失敗にする", () => {
  const holder = `<div class="cr-block__content-table"></div>`;
  const cases = {
    "ほかの囲みだけが空": holder,
    "見えない「データがありません」": `${holder}<div style="display:none">${NO_DATA}</div>`,
    "2つある": NO_DATA + NO_DATA,
    "ほかの文の一部": "<div>前回のデータがありません</div>",
    "ほかの文にも出てくる": `${NO_DATA}<p>宿題のデータがありません</p>`,
    "見出しの違う表がある": `<table><tr><th>コマ</th><th>名前</th></tr><tr><td>5講</td><td>架空　花子</td></tr></table>${NO_DATA}`,
    "見えない表がある": `<div style="display:none"><table><tr><td>読み込み中</td></tr></table></div>${NO_DATA}`,
    "別の一覧が同じ囲みにある": `${holder}<h2>お知らせ</h2>${NO_DATA}`,
  };
  for (const [name, content] of Object.entries(cases)) assert.equal(read(emptyDay({ date: DAY, content })).code, "no_table", name);
  // 囲みがなければ、どの一覧のものか分からない
  assert.equal(read(emptyDay({ date: DAY }).replace(/<(\/?)section/g, "<$1div")).code, "no_table");
  // 囲みがページ全体でも同じ
  assert.equal(read(`<section>${emptyDay({ date: DAY }).replace(/<(\/?)section/g, "<$1div")}</section>`).code, "no_table");
});
test("読めないときは理由だけを返し、読めた分も渡さない", () => {
  const good = page({ date: DAY, shape: "heading" });
  const cases = [
    [LOGIN, "login"],
    ["<div><h1>お知らせ</h1></div>", "no_heading"],
    [good.replaceAll("2026/12/21", ""), "no_date"],
    [page({ date: "2026-12-20" }), "date_mismatch"],
    [good.replace("<th>氏名</th>", "<th>名前</th>"), "no_table"],
    [good.replace("<div>90002</div>", ""), "unreadable_row"],
    [good.replace("架空　次郎", ""), "unreadable_row"],
    [good.replace("架空　次郎", "架空　次郎</div><div>かくう じろう"), "unreadable_row"],
    [good.replace("中学3年生", ""), "unreadable_row"],
    [good.replace("5講 18:20-19:30", "").replaceAll("18:20-19:30", ""), "unreadable_row"],
    [page({ date: DAY, list: [CLASS[0], CLASS[0]] }), "duplicate_row"],
  ];
  for (const [html, code] of cases) {
    const got = read(html);
    assert.equal(got.code, code);
    assert.equal(got.ok, false);
    assert.doesNotMatch(JSON.stringify(got), /架空|例示|9000/);
  }
});
test("後から表示される一覧は、落ち着くまで待つ", async () => {
  const pages = [page({ date: DAY, body: "" }), page({ date: DAY, list: [] }), page({ date: DAY, list: CLASS.slice(0, 1) }), page({ date: DAY })];
  const run = (at) => {
    let now = 0;
    const doc = { querySelectorAll: (s) => parse(pages[at(now)]).querySelectorAll(s) };
    return ComiruReader.settled(doc, DAY, { now: () => now, wait: async (ms) => { now += ms; } });
  };
  assert.deepEqual((await run((t) => Math.min(3, Math.floor(t / 1500)))).rows, rowsOf(CLASS));
  assert.deepEqual((await run(() => 1)).rows, []);
  assert.equal((await run(() => 0)).code, "empty_unsure");
  assert.equal((await run((t) => 2 + (Math.floor(t / 1000) % 2))).code, "still_changing");
});
test("表のない0人の日も、6秒変わらないことを確かめてから決める", async () => {
  const run = async (at) => {
    let now = 0;
    const doc = { querySelectorAll: (s) => parse(at(now)).querySelectorAll(s) };
    const got = await ComiruReader.settled(doc, DAY, { now: () => now, wait: async (ms) => { now += ms; } });
    return { ...got, at: now };
  };
  const none = emptyDay({ date: DAY });
  const loading = emptyDay({ date: DAY, content: "" });
  const list = emptyDay({ date: DAY, content: listTable(DAY) });
  assert.deepEqual(await run(() => none), { ok: true, date: DAY, rows: [], at: 6000 });
  // 「データがありません」の後から表が出る。空のまま待たされた後に出る
  assert.deepEqual((await run((t) => (t < 5500 ? none : list))).rows, rowsOf(CLASS));
  assert.deepEqual((await run((t) => (t < 12000 ? loading : list))).rows, rowsOf(CLASS));
  // 出た後から数え直す
  assert.equal((await run((t) => (t < 4000 ? loading : none))).at, 10000);
  assert.equal((await run(() => loading)).code, "no_table");
  // 途中でログアウトした
  assert.equal((await run((t) => (t < 3000 ? none : LOGIN))).code, "login");
  assert.equal((await run(() => LOGIN)).code, "login");
});
