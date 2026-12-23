// Reading Comiru's list, on made-up pages.
import test from "node:test";
import assert from "node:assert/strict";
import ComiruReader from "../extension/comiru-reader.js";
import { parse } from "./mini-dom.mjs";
import { page, student, rowsOf, CLASS, LOGIN } from "./comiru-page.mjs";

const DAY = "2026-12-21";
const read = (html, today = DAY) => ComiruReader.read(parse(html), today);

for (const shape of ["heading", "merged"]) {
  test(`一覧を読む（${shape === "heading" ? "講が見出しの行" : "講が縦に結合"}）`, () => {
    assert.deepEqual(read(page({ date: DAY, shape })), { ok: true, date: DAY, rows: rowsOf(CLASS) });
  });
  test(`同じ生徒の2コマは2件になる（${shape}）`, () => {
    const list = [student(90001, "架空 花子", 5), student(90001, "架空 花子", 6)];
    assert.deepEqual(read(page({ date: DAY, shape, list })).rows, rowsOf(list));
  });
}
test("0人は「データがありません」があるときだけ", () => {
  assert.deepEqual(read(page({ date: DAY, list: [] })), { ok: true, date: DAY, rows: [] });
  assert.equal(read(page({ date: DAY, body: "" })).code, "empty_unsure");
});
test("読めないときは理由だけを返し、読めた分も渡さない", () => {
  const good = page({ date: DAY });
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
