// Just enough Redis for the two API files. Scripts run as the JavaScript twins below;
// set FENGARI=<path to the fengari package> to run the real Lua text instead.
import { createRequire } from "node:module";

const TWINS = {
  legacy(call, K, A) {
    const cur = Number(call("HGET", K[0], "v")) || 0;
    if (cur !== Number(A[0])) return [0, cur];
    const old = call("HGET", K[0], "d");
    if (old) { call("LPUSH", K[1], old); call("LTRIM", K[1], 0, A[2] - 1); }
    call("HSET", K[0], "v", cur + 1, "d", A[1], "t", A[3]);
    return [1, cur + 1];
  },
  "sync:write"(call, K, A) {
    if (A[5] !== "1" && call("EXISTS", K[2]) === 1) return [2, 0];
    const r = TWINS.legacy(call, K, A);
    if (r[0] === 1) call("HSET", K[0], "x", A[4]);
    return r;
  },
  "vault:write"(call, K, A) {
    if (call("HGET", K[0], "rev") !== A[0]) return 0;
    if (call("HGET", K[0], "state") === "active" && call("GET", K[3]) !== K[4]) return 0;
    if (A[1] !== "") {
      const all = call("HGETALL", K[1]);
      if (all.length) { call("HSET", K[2], ...all); call("EXPIRE", K[2], A[1]); }
    }
    call("HSET", K[0], "rev", A[2], "day", A[3], "days", A[4]);
    const n = Number(A[6]);
    for (let i = 0; i < n; i++) call("HSET", K[1], A[7 + i * 2], A[8 + i * 2]);
    for (const id of A.slice(7 + n * 2)) call("HDEL", K[1], id);
    if (A[5] !== "") call("EXPIRE", K[1], A[5]);
    return 1;
  },
  "vault:activate"(call, K, A) {
    if ((call("GET", K[0]) || "") !== A[0]) return 0;
    if (call("HGET", K[1], "rev") !== A[2]) return 0;
    if (A[3] === "sync" && (call("HGET", K[3], "v") || "0") !== A[4]) return 0;
    if (A[3] === "vault" && call("HGET", K[5], "rev") !== A[4]) return 0;
    let line = A[7];
    if (A[3] === "vault") line = call("HGET", K[5], "line") || line;
    if (A[3] === "sync" && call("EXISTS", K[3]) === 1) {
      line = call("HGET", K[3], "line") || `sync:${A[4]}`;
      call("RENAME", K[3], K[4]);
      call("HSET", K[3], "v", Number(A[4]) + 1);
    }
    call("SET", K[0], A[1]);
    call("HSET", K[1], "state", "active", "day", A[5], "line", line);
    call("PERSIST", K[1]); call("PERSIST", K[2]);
    for (const k of K.slice(5)) A[3] === "vault" ? call("DEL", k) : call("EXPIRE", k, A[6]);
    return 1;
  },
  "vault:close"(call, K, A) {
    if (call("GET", K[0]) !== A[0] || call("HGET", K[1], "rev") !== A[1]) return 0;
    if ((call("HGET", K[3], "v") || "0") !== A[2]) return 0;
    call("HSET", K[3], "line", call("HGET", K[1], "line") || "sync");
    call("DEL", K[0]); call("EXPIRE", K[1], A[3]); call("EXPIRE", K[2], A[3]);
    return 1;
  },
  "vault:finish"(call, K, A) {
    if (call("GET", K[0]) !== A[0]) return 0;
    const v = call("HGET", K[1], "v");
    for (const k of K.slice(1)) call("DEL", k);
    if (v) call("HSET", K[1], "v", v);
    return 1;
  },
};

function luaRunner(dir) {
  const F = createRequire(import.meta.url)(dir);
  const { lua, lauxlib, lualib, to_luastring: L, to_jsstring: J } = F;
  return (src, call, K, A) => {
    const S = lauxlib.luaL_newstate();
    lualib.luaL_openlibs(S);
    const table = (list) => { lua.lua_newtable(S); list.forEach((x, i) => { value(x); lua.lua_rawseti(S, -2, i + 1); }); };
    const value = (x) => {
      if (Array.isArray(x)) table(x);
      else if (x === null || x === undefined) lua.lua_pushboolean(S, false);
      else if (typeof x === "number") lua.lua_pushinteger(S, x);
      else lua.lua_pushstring(S, L(String(x)));
    };
    table(K); lua.lua_setglobal(S, L("KEYS"));
    table(A); lua.lua_setglobal(S, L("ARGV"));
    lua.lua_newtable(S);
    lua.lua_pushcfunction(S, () => {
      const args = [];
      for (let i = 1; i <= lua.lua_gettop(S); i++) { args.push(J(lauxlib.luaL_tolstring(S, i))); lua.lua_pop(S, 1); }
      value(call(...args));
      return 1;
    });
    lua.lua_setfield(S, -2, L("call"));
    lua.lua_setglobal(S, L("redis"));
    if (lauxlib.luaL_dostring(S, L(src))) throw new Error(J(lua.lua_tostring(S, -1)));
    if (!lua.lua_istable(S, -1)) return lua.lua_tonumber(S, -1);
    return [1, 2].map((i) => { lua.lua_rawgeti(S, -1, i); const n = lua.lua_tonumber(S, -1); lua.lua_pop(S, 1); return n; });
  };
}
const runLua = process.env.FENGARI ? luaRunner(process.env.FENGARI) : null;

export function fakeRedis() {
  const db = new Map();
  const ends = new Map();
  const alive = (k) => { if (ends.has(k) && ends.get(k) <= Date.now()) { db.delete(k); ends.delete(k); } return db.get(k); };
  const hash = (k) => { if (!alive(k)) db.set(k, {}); return db.get(k); };
  const ops = {
    GET: (k) => alive(k) ?? null,
    SET: (k, v) => { db.set(k, v); ends.delete(k); return "OK"; },
    RENAME: (a, b) => { if (alive(a) === undefined) throw new Error("no such key"); db.set(b, db.get(a)); db.delete(a); ends.delete(b); if (ends.has(a)) { ends.set(b, ends.get(a)); ends.delete(a); } return "OK"; },
    EXISTS: (k) => (alive(k) === undefined ? 0 : 1),
    DEL: (k) => { ends.delete(k); return db.delete(k) ? 1 : 0; },
    HGET: (k, f) => alive(k)?.[f] ?? null,
    HMGET: (k, ...f) => f.map((x) => alive(k)?.[x] ?? null),
    HGETALL: (k) => Object.entries(alive(k) || {}).flat(),
    HSET: (k, ...kv) => { const h = hash(k); for (let i = 0; i < kv.length; i += 2) h[kv[i]] = kv[i + 1]; return 1; },
    HDEL: (k, ...f) => { for (const x of f) delete alive(k)?.[x]; return 1; },
    LPUSH: (k, v) => { if (!alive(k)) db.set(k, []); db.get(k).unshift(v); return 1; },
    LTRIM: (k, a, b) => { db.get(k).splice(Number(b) + 1); return "OK"; },
    EXPIRE: (k, s) => { if (alive(k) === undefined) return 0; ends.set(k, Date.now() + s * 1000); return 1; },
    PERSIST: (k) => (ends.delete(k) ? 1 : 0),
    EVAL(src, n, ...rest) {
      const K = rest.slice(0, Number(n));
      const A = rest.slice(Number(n));
      if (runLua) return runLua(src, call, K, A);
      const name = /^\s*-- (\S+)/.exec(src)?.[1] || "legacy";
      return TWINS[name](call, K, A);
    },
  };
  function call(cmd, ...args) {
    if (!ops[cmd]) throw new Error(`fake redis: ${cmd}`);
    return ops[cmd](...args.map(String));
  }
  // For tests that need something to happen just before a script runs.
  const hooks = {};
  const evalScript = ops.EVAL;
  ops.EVAL = (src, ...rest) => {
    const name = /^\s*-- (\S+)/.exec(src)?.[1];
    const hook = hooks[name];
    if (hook) { delete hooks[name]; hook(); }
    return evalScript(src, ...rest);
  };
  return { call, hooks, db, ends, dump: () => { for (const k of [...db.keys()]) alive(k); return JSON.stringify([...db]); } };
}
