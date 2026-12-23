// Made-up copies of Comiru's list, following what is known of it: the words and their order.
// The markup is a guess, so the two likely shapes are both here. All names are fictional.
export const TIMES = { 4: "17:00-18:10", 5: "18:20-19:30", 6: "19:40-20:50", 7: "21:00-22:10" };
export const student = (no, name, koma, grade = "高校2年生", subjects = "数IIB 数IA") => ({ no: String(no), name, koma, grade, subjects });
export const CLASS = [student(90001, "架空 花子", 5), student(90002, "架空 次郎", 5, "中学3年生", "英語"), student(90003, "例示 三郎", 6, "小学6年生", "算数 国語")];
/** What reading `list` should give. */
export const rowsOf = (list) => list.map((s) => ({ ...s, start: TIMES[s.koma].split("-")[0], end: TIMES[s.koma].split("-")[1] }));

const HEAD = ["コマ", "氏名", "授業時間", "入室状況", "学年", "科目", "前回の実施単元", "前回の宿題"];
const cells = (s) => `<td class="tooltip"><div>${s.no}</div><div>${s.name.replace(" ", "　")}</div><i class="icon">\ue88e</i>
  <div style="display:none">読まない注記</div><div><a href="/x/students/1/reports">前回指導報告書</a> <a href="/x/students/1/lessons">授業履歴・予定</a></div></td>
  <td>${s.time ?? TIMES[s.koma]}</td><td>退室中</td><td>${s.grade}</td><td>${s.subjects.replace(" ", "<br>")}</td><td>読まない単元</td><td>読まない宿題</td>`;

/** `shape`: "heading" (each 講 has a row of its own) or "merged" (one tall cell per 講). */
export function page({ date, list = CLASS, shape = "heading", body, title = "本日の担当生徒一覧" }) {
  const byKoma = [...new Set(list.map((s) => s.koma))].sort().map((k) => [k, list.filter((s) => s.koma === k)]);
  const rows = body ?? (list.length === 0 ? `<tr><td colspan="8">データがありません</td></tr>` : byKoma.map(([k, of]) => (shape === "heading"
    ? `<tr><td colspan="8">${k}講 ${TIMES[k]}</td></tr>${of.map((s) => `<tr><td></td>${cells(s)}</tr>`).join("")}`
    : of.map((s, i) => `<tr>${i ? "" : `<td rowspan="${of.length}"><div>${k}講</div><div>${TIMES[k]}</div></td>`}${cells(s)}</tr>`).join(""))).join(""));
  return `<div><h2>${title}<span>（${date.replaceAll("-", "/")} 講師：架空 先生）</span></h2><input id="date" type="date"><button>表示</button>
    <table><tr><th>お知らせ</th></tr><tr><td>読まない表</td></tr></table>
    <table class="list"><thead><tr>${HEAD.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></div>`;
}
export const LOGIN = `<div><h1>ログイン</h1><input type="text"><input type="password"><button>ログイン</button></div>`;
