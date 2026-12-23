// Sync storage for the app (replaces the old GitHub-repo sync).
//
//   GET  /api/sync                          -> { version, data, line }   (data is null until the first
//                                              write; `line`: see api/vault.js)
//   PUT  /api/sync  { baseVersion, data, merge: 2 }
//                                           -> { version }          409 { version } if someone wrote first
//
// `merge: 2` says the writer matched entries one by one (sync-merge.js, ver1.16 on) and
// records what it deleted, so its data is stored as sent. Without it the writer is an
// older screen or tool that may be missing entries: the server matches them itself, and
// if that changed anything it stores the result and answers 409 so the writer rereads.
//
// After the switch to encrypted storage (api/vault.js) this window answers 423 to
// everyone, so an old screen or tool can neither read stale data nor split it in two.
// Only a holder of the key may still use it (X-Vault-Token), to write the data back.
//
// Every request needs `Authorization: Bearer <SYNC_SECRET>`. Data lives in Upstash
// Redis (Vercel Marketplace "Upstash for Redis"), reached over its REST API so no
// packages are needed. Each write keeps the previous copy in a short history list.
const crypto = require("crypto");
const SyncMerge = require("../sync-merge.js");
const vault = require("./vault.js");

const KEY = "template:sync";
const HISTORY_KEY = "template:sync:history";
const HISTORY_LEN = 30;

// Compare-and-set: write only when the caller saw the latest version.
const CAS_SCRIPT = `-- sync:write
if ARGV[6] ~= '1' and redis.call('EXISTS', KEYS[3]) == 1 then return {2, 0} end
local cur = tonumber(redis.call('HGET', KEYS[1], 'v')) or 0
if cur ~= tonumber(ARGV[1]) then return {0, cur} end
local old = redis.call('HGET', KEYS[1], 'd')
if old then
  redis.call('LPUSH', KEYS[2], old)
  redis.call('LTRIM', KEYS[2], 0, tonumber(ARGV[3]) - 1)
end
redis.call('HSET', KEYS[1], 'v', cur + 1, 'd', ARGV[2], 't', ARGV[4], 'x', ARGV[5])
return {1, cur + 1}
`;

function redisConfig() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url: url.replace(/\/$/, ""), token } : null;
}

async function redis(cfg, command) {
  const res = await fetch(cfg.url, {
    method: "POST",
    headers: { Authorization: `Bearer ${cfg.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(command),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.error) throw new Error(json.error || `redis HTTP ${res.status}`);
  return json.result;
}

function authorized(req, secret) {
  const header = req.headers.authorization || "";
  const given = Buffer.from(header.startsWith("Bearer ") ? header.slice(7).trim() : "");
  const want = Buffer.from(secret);
  return given.length === want.length && crypto.timingSafeEqual(given, want);
}

async function readBody(req) {
  if (req.body !== undefined) return typeof req.body === "string" ? JSON.parse(req.body) : req.body;
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

const digest = (text) => crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);

function send(res, status, obj) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(obj));
}

module.exports = async (req, res) => {
  const secret = process.env.SYNC_SECRET;
  const cfg = redisConfig();
  if (!secret || !cfg) return send(res, 503, { error: "not_configured" });
  if (!authorized(req, secret)) return send(res, 401, { error: "unauthorized" });

  try {
    const { active, allowed } = await vault.gate(req.headers["x-vault-token"]);
    if (active && !allowed) return send(res, 423, { error: "moved" });
    if (req.method === "GET") {
      const [v, d, line] = await redis(cfg, ["HMGET", KEY, "v", "d", "line"]);
      return send(res, 200, { version: Number(v) || 0, data: d ? JSON.parse(d) : null, line: line || "sync" });
    }
    if (req.method === "PUT") {
      const body = await readBody(req);
      const base = Number(body.baseVersion);
      if (!Number.isInteger(base) || base < 0 || !body.data || !Array.isArray(body.data.templates)) {
        return send(res, 400, { error: "bad_request" });
      }
      // 'x' holds digests of deleted entries (no text, no names).
      const [v, d, x] = await redis(cfg, ["HMGET", KEY, "v", "d", "x"]);
      const current = Number(v) || 0;
      if (current !== base) return send(res, 409, { version: current });
      const stored = d ? JSON.parse(d) : null;
      const trash = x ? JSON.parse(x) : {};
      const { data, same } = body.merge === 2 || !stored
        ? { data: body.data, same: true }
        : SyncMerge.mergeLegacy(stored, body.data, trash, digest);
      const nextTrash = SyncMerge.nextTrash(stored, data, trash, digest);
      const [ok, version] = await redis(cfg, [
        "EVAL", CAS_SCRIPT, "3", KEY, HISTORY_KEY, vault.POINTER,
        String(base), JSON.stringify(data), String(HISTORY_LEN), new Date().toISOString(), JSON.stringify(nextTrash),
        allowed ? "1" : "",
      ]);
      if (ok === 2) return send(res, 423, { error: "moved" });
      return send(res, ok === 1 && same ? 200 : 409, { version: Number(version) });
    }
    res.setHeader("Allow", "GET, PUT");
    return send(res, 405, { error: "method_not_allowed" });
  } catch {
    return send(res, 502, { error: "storage_error" });
  }
};
