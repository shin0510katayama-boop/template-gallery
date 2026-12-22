// 暗号化した枠の置き場。The server side of frame-vault.js: it stores blobs it cannot read.
//
//   GET  /api/vault[?vid=V][&day=YYYY-MM-DD]     -> { vid, rev, today, days, items: { id: blob } }
//   POST /api/vault { op: "create" }             -> { vid }      a new, unused vault (X-Sync-Secret)
//                   { op: "write", vid, rev, puts, dels }        409 if someone wrote first
//                   { op: "activate", vid, rev, from }           switch to it   (X-Sync-Secret)
//                   { op: "close", vid, rev, sync }              back to /api/sync
//                   { op: "finish", vid }                        erase the old readable data
//
// `Authorization: Bearer` is a value derived from the key on the device; only its hash is
// kept. The 合言葉 (SYNC_SECRET) alone can start a new vault but cannot open one.
// Nothing here logs, and errors never repeat what was sent.
//
// `line` names an unbroken run of data. It survives every switch that carries everything
// along, and changes when a vault is started from one device's copy (reset); devices use
// it to tell whether what they last agreed on still means anything. The first switch
// names it sync:<version>, the last version of the readable data that went into it.
//
// Redis: template:vault = id of the active vault; template:vault:<vid>:meta / :items /
// :day:<YYYY-MM-DD>. A daily copy is the state before that day's successor first wrote;
// copies expire after 30 days, and a vault that was never switched to after one.
const crypto = require("crypto");

const POINTER = "template:vault";
const SYNC_KEY = "template:sync";
// Where the switch puts the old readable data: out of reach of a server that is rolled
// back to a version without this file, which would otherwise serve it as current.
const SYNC_BEFORE_KEY = "template:sync:before";
const SYNC_HISTORY_KEY = "template:sync:history";
const DAY = 24 * 60 * 60;
const KEEP_DAYS = 30;
const key = (vid, part) => `${POINTER}:${vid}:${part}`;

const SCRIPTS = {
  write: `-- vault:write
if redis.call('HGET', KEYS[1], 'rev') ~= ARGV[1] then return 0 end
if redis.call('HGET', KEYS[1], 'state') == 'active' and redis.call('GET', KEYS[4]) ~= KEYS[5] then return 0 end
if ARGV[2] ~= '' then
  local all = redis.call('HGETALL', KEYS[2])
  for i = 1, #all, 2 do redis.call('HSET', KEYS[3], all[i], all[i + 1]) end
  if #all > 0 then redis.call('EXPIRE', KEYS[3], ARGV[2]) end
end
redis.call('HSET', KEYS[1], 'rev', ARGV[3], 'day', ARGV[4], 'days', ARGV[5])
local n = tonumber(ARGV[7])
for i = 8, 7 + n * 2, 2 do redis.call('HSET', KEYS[2], ARGV[i], ARGV[i + 1]) end
for i = 8 + n * 2, #ARGV do redis.call('HDEL', KEYS[2], ARGV[i]) end
if ARGV[6] ~= '' then redis.call('EXPIRE', KEYS[2], ARGV[6]) end
return 1`,
  // KEYS from 6 on belong to the vault being replaced. The emptied old place keeps
  // counting its version, so nobody mistakes what is written there later for old news.
  activate: `-- vault:activate
if (redis.call('GET', KEYS[1]) or '') ~= ARGV[1] then return 0 end
if redis.call('HGET', KEYS[2], 'rev') ~= ARGV[3] then return 0 end
if ARGV[4] == 'sync' and (redis.call('HGET', KEYS[4], 'v') or '0') ~= ARGV[5] then return 0 end
if ARGV[4] == 'vault' and redis.call('HGET', KEYS[6], 'rev') ~= ARGV[5] then return 0 end
local line = ARGV[8]
if ARGV[4] == 'vault' then line = redis.call('HGET', KEYS[6], 'line') or line end
if ARGV[4] == 'sync' and redis.call('EXISTS', KEYS[4]) == 1 then
  line = redis.call('HGET', KEYS[4], 'line') or ('sync:' .. ARGV[5])
  redis.call('RENAME', KEYS[4], KEYS[5])
  redis.call('HSET', KEYS[4], 'v', tonumber(ARGV[5]) + 1)
end
redis.call('SET', KEYS[1], ARGV[2])
redis.call('HSET', KEYS[2], 'state', 'active', 'day', ARGV[6], 'line', line)
redis.call('PERSIST', KEYS[2])
redis.call('PERSIST', KEYS[3])
for i = 6, #KEYS do
  if ARGV[4] == 'vault' then redis.call('DEL', KEYS[i]) else redis.call('EXPIRE', KEYS[i], ARGV[7]) end
end
return 1`,
  close: `-- vault:close
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
if redis.call('HGET', KEYS[2], 'rev') ~= ARGV[2] then return 0 end
if (redis.call('HGET', KEYS[4], 'v') or '0') ~= ARGV[3] then return 0 end
redis.call('HSET', KEYS[4], 'line', redis.call('HGET', KEYS[2], 'line') or 'sync')
redis.call('DEL', KEYS[1])
redis.call('EXPIRE', KEYS[2], ARGV[4])
redis.call('EXPIRE', KEYS[3], ARGV[4])
return 1`,
  finish: `-- vault:finish
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
local v = redis.call('HGET', KEYS[2], 'v')
for i = 2, #KEYS do redis.call('DEL', KEYS[i]) end
if v then redis.call('HSET', KEYS[2], 'v', v) end
return 1`,
};

function redisConfig() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url: url.replace(/\/$/, ""), token } : null;
}
async function redis(...command) {
  const cfg = redisConfig();
  const res = await fetch(cfg.url, {
    method: "POST",
    headers: { Authorization: `Bearer ${cfg.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(command.map(String)),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.error) throw new Error("redis");
  return json.result;
}
const run = (name, keys, args) => redis("EVAL", SCRIPTS[name], keys.length, ...keys, ...args);

const sha256 = (text) => crypto.createHash("sha256").update(String(text)).digest();
const same = (a, b) => crypto.timingSafeEqual(sha256(a), sha256(b));
const today = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const isVid = (x) => typeof x === "string" && /^[0-9a-f]{32}$/.test(x);
const isRev = (x) => Number.isInteger(x) && x >= 0;

function bearer(req) {
  const h = req.headers.authorization || "";
  return h.startsWith("Bearer ") ? h.slice(7).trim() : "";
}
function knowsSecret(req) {
  let given = "";
  try { given = decodeURIComponent(req.headers["x-sync-secret"] || ""); } catch { /* not it */ }
  return same(given, process.env.SYNC_SECRET);
}

async function load(vid) {
  const [rev, auth, state, day, days, line] = await redis("HMGET", key(vid, "meta"), "rev", "auth", "state", "day", "days", "line");
  return auth ? { vid, rev: Number(rev), auth, state, day, line, days: days ? JSON.parse(days) : {} } : null;
}
const opens = (vault, token) => !!vault && !!token && same(sha256(token).toString("hex"), vault.auth);
/** { day shown: day the copy was made }, for copies made in the last 30 days. They are kept
 * from when they were made, so the one before a long break is there when it is needed. */
const liveDays = (vault) => {
  const limit = new Date(Date.parse(`${today()}T00:00:00Z`) - KEEP_DAYS * DAY * 1000).toISOString().slice(0, 10);
  return Object.fromEntries(Object.entries(vault.days).filter(([, made]) => made > limit));
};

/** For /api/sync: is the switch made, and does this request hold the key? */
async function gate(token) {
  const vid = await redis("GET", POINTER);
  return { active: !!vid, allowed: !!vid && opens(await load(vid), token) };
}

async function readBody(req) {
  if (req.body !== undefined) return typeof req.body === "string" ? JSON.parse(req.body) : req.body;
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

function send(res, status, obj) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(obj));
}

async function get(req, res) {
  const q = new URL(req.url, "http://x").searchParams;
  const vid = q.get("vid") || await redis("GET", POINTER);
  if (!vid) return send(res, 404, { error: "not_active" });
  const vault = isVid(vid) ? await load(vid) : null;
  if (!opens(vault, bearer(req))) return send(res, 401, { error: "wrong_key" });
  const days = Object.keys(liveDays(vault)).sort();
  const day = q.get("day");
  if (day && !days.includes(day)) return send(res, 404, { error: "no_such_day" });
  const flat = await redis("HGETALL", key(vid, day ? `day:${day}` : "items")) || [];
  const items = {};
  for (let i = 0; i < flat.length; i += 2) items[flat[i]] = flat[i + 1];
  return send(res, 200, { vid, rev: vault.rev, line: vault.line, today: today(), days, items });
}

const BLOB = /^[A-Za-z0-9+/]{16}\.[A-Za-z0-9+/]+={0,2}$/;
const ITEM = /^[0-9a-f]{32}$/;

async function post(req, res) {
  let body;
  try { body = await readBody(req); } catch { return send(res, 400, { error: "bad_request" }); }
  const token = bearer(req);
  if (body.op === "create") {
    if (!knowsSecret(req)) return send(res, 401, { error: "wrong_secret" });
    if (token.length < 40) return send(res, 400, { error: "bad_request" });
    const vid = crypto.randomBytes(16).toString("hex");
    await redis("HSET", key(vid, "meta"), "rev", 0, "auth", sha256(token).toString("hex"), "state", "preparing", "day", today(), "days", "{}");
    await redis("EXPIRE", key(vid, "meta"), DAY);
    return send(res, 200, { vid });
  }
  if (!isVid(body.vid)) return send(res, 400, { error: "bad_request" });
  const vault = await load(body.vid);
  if (!opens(vault, token)) return send(res, 401, { error: "wrong_key" });
  const { vid } = vault;
  const answer = (ok, extra) => send(res, ok ? 200 : 409, ok ? { ok: true, ...extra } : { error: "changed" });

  if (body.op === "write") {
    const puts = Object.entries(body.puts || {});
    const dels = body.dels || [];
    // Anything that does not look encrypted is refused, so a faulty client cannot leave names here.
    const good = isRev(body.rev) && Array.isArray(dels) && dels.every((id) => ITEM.test(id))
      && puts.every(([id, blob]) => ITEM.test(id) && typeof blob === "string" && BLOB.test(blob));
    if (!good) return send(res, 400, { error: "bad_request" });
    // Whether this is still the vault in use is decided inside the script, with the write.
    const active = vault.state === "active";
    const day = today();
    const copy = active && vault.day < day;
    const days = { ...liveDays(vault), ...(copy ? { [vault.day]: day } : {}) };
    const ok = await run("write", [key(vid, "meta"), key(vid, "items"), key(vid, `day:${vault.day}`), POINTER, vid], [
      body.rev, copy ? KEEP_DAYS * DAY : "", body.rev + 1, day, JSON.stringify(days), active ? "" : DAY,
      puts.length, ...puts.flat(), ...dels,
    ]);
    return answer(ok, { rev: body.rev + 1 });
  }

  if (body.op === "activate") {
    if (!knowsSecret(req)) return send(res, 401, { error: "wrong_secret" });
    const from = body.from || {};
    const current = await redis("GET", POINTER) || "";
    if (current === vid) return answer(true);
    const old = current ? await load(current) : null;
    let mode;
    let at = "";
    if (isRev(from.sync)) { mode = "sync"; at = from.sync; if (current) return answer(false); }
    else if (from.vault) {
      mode = "vault"; at = from.rev;
      if (from.vault !== current) return answer(false);
      if (!opens(old, from.token)) return send(res, 401, { error: "wrong_key" });
    } else if (from.reset === true && current) mode = "reset";
    else return send(res, 400, { error: "bad_request" });
    const oldKeys = current ? [key(current, "meta"), key(current, "items"), ...Object.keys(old ? old.days : {}).map((d) => key(current, `day:${d}`))] : [];
    return answer(await run("activate", [POINTER, key(vid, "meta"), key(vid, "items"), SYNC_KEY, SYNC_BEFORE_KEY, ...oldKeys],
      [current, vid, body.rev, mode, at, today(), KEEP_DAYS * DAY, crypto.randomBytes(8).toString("hex")]));
  }
  if (body.op === "close") {
    return answer(await run("close", [POINTER, key(vid, "meta"), key(vid, "items"), SYNC_KEY], [vid, body.rev, body.sync, KEEP_DAYS * DAY]));
  }
  if (body.op === "finish") return answer(await run("finish", [POINTER, SYNC_KEY, SYNC_BEFORE_KEY, SYNC_HISTORY_KEY], [vid]));
  return send(res, 400, { error: "bad_request" });
}

module.exports = async (req, res) => {
  if (!process.env.SYNC_SECRET || !redisConfig()) return send(res, 503, { error: "not_configured" });
  try {
    if (req.method === "GET") return await get(req, res);
    if (req.method === "POST") return await post(req, res);
    res.setHeader("Allow", "GET, POST");
    return send(res, 405, { error: "method_not_allowed" });
  } catch {
    return send(res, 502, { error: "storage_error" });
  }
};
module.exports.gate = gate;
module.exports.POINTER = POINTER;
