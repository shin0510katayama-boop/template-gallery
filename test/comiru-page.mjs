// Made-up copies of Comiru's list. "real" has the structure seen on the page itself on a day
// with six students; the other two are variations it might change to. emptyDay() has the
// structure seen on days without students, where the list has no table at all. All names, numbers and ids are fictional.
export const TIMES = { 4: "17:00-18:10", 5: "18:20-19:30", 6: "19:40-20:50", 7: "21:00-22:10" };
export const student = (no, name, koma, grade = "高校2年生", subjects = "数IIB 数IA") => ({ no: String(no), name, koma, grade, subjects });
export const CLASS = [student(90001, "架空 花子", 5), student(90002, "架空 次郎", 5, "中学3年生", "英語"), student(90003, "例示 三郎", 6, "小学6年生", "算数 国語")];
/** What reading `list` should give. */
export const rowsOf = (list) => list.map((s) => ({ ...s, start: TIMES[s.koma].split("-")[0], end: TIMES[s.koma].split("-")[1] }));

const TITLE = "本日の担当生徒一覧";
const HEAD = ["コマ", "氏名", "授業時間", "入室状況", "学年", "科目", "前回の実施単元", "前回の宿題"];
const cells = (s) => `<td class="tooltip"><div>${s.no}</div><div>${s.name.replace(" ", "　")}</div><i class="icon">\ue88e</i>
  <div style="display:none">読まない注記</div><div><a href="/x/students/1/reports">前回指導報告書</a> <a href="/x/students/1/lessons">授業履歴・予定</a></div></td>
  <td>${s.time ?? TIMES[s.koma]}</td><td>退室中</td><td>${s.grade}</td><td>${s.subjects.replace(" ", "<br>")}</td><td>読まない単元</td><td>読まない宿題</td>`;

// One tall cell per 講 for the checkbox and the コマ, so the second student's row has two fewer.
const REAL_HEAD = ["", "コマ", "", "氏名", "授業時間", "入室状況", "学年", "科目", "前回の実施単元", "前回の宿題", ""];
const SITE = "/sakurasaku-izumoekiminami";
const realRow = (s, i, of, k) => `<tr class="seat-data-record">${i ? "" : `<td rowspan="${of.length}"><input type="checkbox"></td>
  <td rowspan="${of.length}"><div class="mb-4">${k}講</div><div>${TIMES[k]}</div></td>`}<td><input type="checkbox"></td>
  <td class="tooltip"><div><a href="${SITE}/student/S_kakuuNoId${"abc"[i % 3]}">${s.no}</a></div>
    <div class="student-name">${s.name.replace(" ", "　")}<span class="tooltip-line"><div class="cr-tooltip-question"><div class="cr-tooltip-question-icon">\ue88e</div>
    <div class="cr-tooltip-question-content hide" style="display:none">読まない説明 123</div></div></span></div></td>
  <td><span>${s.time ?? TIMES[s.koma]}</span></td><td><span class="touch-record--exit"><i class="cr cr-24 cr-sign-out"></i>退室中</span></td>
  <td>${s.grade}</td><td class="whitespace-normal"><span>${s.subjects}</span></td><td class="whitespace-normal"><div></div></td>
  <td class="whitespace-normal"><div>読まない宿題 5講 p.10</div></td>
  <td><a class="btn-yellow" href="${SITE}/students/7${s.no}/reports/555">前回指導報告書</a><br><a class="class-schedule" href="${SITE}/students/7${s.no}/attendance_record">授業履歴・予定</a></td>
  <td class="whitespace-normal"><div></div></td></tr>`;
function realPage(date, byKoma) {
  const rows = byKoma.map(([k, of]) => of.map((s, i) => realRow(s, i, of, k)).join("")).join("") || `<tr><td colspan="12">データがありません</td></tr>`;
  return `<div><div class="cr-block__header daily-student"><h1>本日の担当生徒一覧（${date.replaceAll("-", "/")} 講師：架空　先生）</h1></div>
    <input id="date" type="text" value="${date}"><button>表示</button>
    <table class="table daily-student-table"><thead><tr>${REAL_HEAD.map((h) => `<th>${h}</th>`).join("")}<th><div><div><a href="?edit"><i class="cr cr-edit cr-18"></i></a></div></div>メモ</th></tr></thead><tbody>${rows}</tbody></table>
    <h1>お知らせ</h1><div class="notice"><p>データがありません</p></div></div>`;
}

const NO_DATA = `<div class="no-data-box no-data-box-8"><i class="cr cr-24 cr-info-circle"></i>データがありません</div>`;
/** The page on a day without students. `content` is what stands below the heading in the
 * list's own block; the other lists on the page are empty as well, or have a table. */
export function emptyDay({ date, content = `<div class="cr-block__content-table"></div>${NO_DATA}`, title = TITLE }) {
  const other = (name, inside) => `<section class="cr-block"><div class="cr-block__header"><h1>${name}</h1></div><div class="cr-block__content">${inside}</div></section>`;
  return `<div>${other("お知らせ", NO_DATA)}
    <section class="cr-block"><form><div class="cr-block__header daily-student"><h1>${title}（${date.replaceAll("-", "/")} 講師：架空　先生）</h1></div>
      <div class="change-date-block mb-16"><input id="date" type="text" value="${date}"><button>表示</button></div>
      <div class="header_sub_content"><input type="hidden" value="1"></div>
      <div class="cr-block__content">${content}</div></form></section>
    ${other("未読の連絡", NO_DATA)}${other("予定", "<table><tr><th>日付</th><th>氏名</th></tr><tr><td>読まない日</td><td>読まない人</td></tr></table>")}
    ${other("宿題の提出", NO_DATA)}${other("入退室", "<table><tr><th>読まない表</th></tr></table>")}</div>`;
}
/** The list's table alone, for a page where it arrives late. */
export const listTable = (date, list = CLASS) => /<table[^]*?<\/table>/.exec(page({ date, list }))[0];
export { NO_DATA };

/** `shape`: "real", "heading" (each 講 has a row of its own) or "merged" (one tall cell per 講). */
export function page({ date, list = CLASS, shape = "real", body, title = TITLE }) {
  const byKoma = [...new Set(list.map((s) => s.koma))].sort().map((k) => [k, list.filter((s) => s.koma === k)]);
  if (shape === "real" && body === undefined && title === TITLE) return realPage(date, byKoma);
  const rows = body ?? (list.length === 0 ? `<tr><td colspan="8">データがありません</td></tr>` : byKoma.map(([k, of]) => (shape === "heading"
    ? `<tr><td colspan="8">${k}講 ${TIMES[k]}</td></tr>${of.map((s) => `<tr><td></td>${cells(s)}</tr>`).join("")}`
    : of.map((s, i) => `<tr>${i ? "" : `<td rowspan="${of.length}"><div>${k}講</div><div>${TIMES[k]}</div></td>`}${cells(s)}</tr>`).join(""))).join(""));
  return `<div><h2>${title}<span>（${date.replaceAll("-", "/")} 講師：架空 先生）</span></h2><input id="date" type="date"><button>表示</button>
    <table><tr><th>お知らせ</th></tr><tr><td>読まない表</td></tr></table>
    <table class="list"><thead><tr>${HEAD.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></div>`;
}
export const LOGIN = `<div><h1>ログイン</h1><input type="text"><input type="password"><button>ログイン</button></div>`;
