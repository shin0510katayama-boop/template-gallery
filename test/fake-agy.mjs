// Stands in for the real agy: the same way of talking (JSON lines through stdin and stdout), as a
// real child process. What it was started with and given is written to <folder>/calls.jsonl.
//   node test/fake-agy.mjs <folder> [conversations clean --yes <id> | --input-format …]
// <folder>/mode says how it behaves: ok | slow | late | closing | error | rubbish | silent | extra
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

const [dir, ...args] = process.argv.slice(2);
const note = (x) => fs.appendFileSync(path.join(dir, "calls.jsonl"), `${JSON.stringify(x)}\n`);
const mode = () => { try { return fs.readFileSync(path.join(dir, "mode"), "utf8"); } catch { return "ok"; } };
const say = (x) => process.stdout.write(`${JSON.stringify(x)}\n`);

if (args[0] === "conversations") {
  note({ clean: args.slice(1) });
} else {
  const id = crypto.randomUUID();
  note({ start: args, cwd: process.cwd(), id });
  fs.mkdirSync(path.join(dir, "brain", id), { recursive: true });
  say({ event: "init", conversation_id: id });
  const input = readline.createInterface({ input: process.stdin });
  input.on("close", () => { note({ end: id }); process.exit(0); });
  input.on("line", (line) => {
    note({ line, id });
    const how = mode();
    const three = ["符号の変化に気を付けて、途中の式も書いてみてください。", "式と図の対応を、言葉で説明してみてください", "間違えた問題を、時間を空けて解き直してみてください。"];
    const list = how === "closing" ? three.map((s) => `${s.replace(/。$/, "")}。引き続き頑張りましょう。`) : three;
    const text = how === "rubbish" ? "できません" : JSON.stringify({ suggestions: list });
    const answer = () => {
      if (how !== "error") {
        say({ event: "step_update", step_update: { step_type: "agent_response", state: "ACTIVE", text_delta: text.slice(0, 20) } });
        say({ event: "step_update", step_update: { step_type: "agent_response", state: "DONE", text_delta: text.slice(20) } });
      }
      say({ event: "result", result: { conversation_id: id, status: how === "error" ? "ERROR" : "SUCCESS", response: how === "error" ? "" : text } });
    };
    if (how !== "silent") setTimeout(answer, { slow: 1500, late: 6000 }[how] || 30);
  });
}
