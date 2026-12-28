// 「今後の課題」の候補。Asks the PC's own reception (tools/suggest-server.mjs) for three sentences.
//
// The one rule: what leaves this device is the 教材 and the 単元, and nothing else. `payload`
// is the only place that decides it, and it is given nothing but those two texts. Names are
// looked for here (`nameHits`) and are never sent, nor is the fact that one was found.
//
// Where the PC is and the key to it are kept on this device only: not in the synced data,
// not in the written-out file. Shared by the app (script tag) and the reception on the PC.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.Suggest = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, () => {
  const LINK_KEY = "templateCopier.suggest.v1";
  const OK_KEY = "templateCopier.suggest.ok.v1";
  const MAX = 80; // characters, each of 教材 and 単元
  const REACH_MS = 3000;
  const WAIT_MS = 30000;
  const COUNT = 3;

  const fail = (code) => Object.assign(new Error(code), { code });
  const length = (s) => [...s].length;
  const oneLine = (s) => String(s || "").replace(/[\s\u0000-\u001f\u007f]+/g, " ").trim();

  /** Exactly what is sent. */
  const payload = (material, unit) => ({ material: oneLine(material), unit: oneLine(unit) });

  /** The same check on both sides: these two texts, and nothing besides. */
  function isPayload(x) {
    return !!x && typeof x === "object" && !Array.isArray(x)
      && Object.keys(x).sort().join() === "material,unit"
      && [x.material, x.unit].every((s) => typeof s === "string" && s !== "" && s === oneLine(s) && length(s) <= MAX);
  }

  // ---- 名前 ----
  /** 全角・半角、空白、ひらがな・カタカナの違いをそろえる。 */
  const plain = (s) => String(s || "").normalize("NFKC").toLowerCase().replace(/\s+/g, "")
    .replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
  /** 「名前（別の端末の文）」「名前（控え 日付）」 are the same student. */
  const bare = (name) => String(name || "").replace(/（(?:別の端末の文|控え[^（）]*)）/g, "").normalize("NFKC").trim();

  /** What to look for: `whole` when it can only be the name itself, never a part of a title. */
  function pieces(name) {
    const parts = bare(name).split(/\s+/).filter(Boolean);
    const all = parts.join("");
    if (!all) return [];
    if (parts.length > 1) return [{ text: all, whole: true }, ...parts.map((text) => ({ text, whole: false }))];
    // Without a space there is no telling where the 姓 ends: up to three letters may be just that.
    const letters = [...all];
    return [{ text: all, whole: letters.length > 3 }, ...[2, 3].filter((n) => n < letters.length).map((n) => ({ text: letters.slice(0, n).join(""), whole: false }))];
  }

  /** Students' names inside the 教材 or 単元. @returns {{text:string,whole:boolean,where:"material"|"unit",value:string}[]} */
  function nameHits(names, sent) {
    const found = new Map();
    for (const name of names) {
      for (const p of pieces(name)) {
        for (const where of ["material", "unit"]) {
          if (!plain(p.text) || !plain(sent[where]).includes(plain(p.text))) continue;
          const id = `${where}/${plain(p.text)}`;
          if (!found.has(id) || p.whole) found.set(id, { ...p, where, value: sent[where] });
        }
      }
    }
    return [...found.values()].sort((a, b) => b.whole - a.whole || b.text.length - a.text.length);
  }

  // ---- 候補の文 ----
  /** The report itself ends with 「引き続き…頑張…」, so a candidate must not. */
  const withoutClosing = (s) => (s.match(/[^。！？!?]+[。！？!?]*/g) || []).filter((x) => !/引き?続き|(?:頑張|がんば)(?:り|って)/.test(x)).join("").trim();

  /** Three usable sentences out of what came back, or null. */
  function sentences(list) {
    if (!Array.isArray(list)) return null;
    const out = [];
    for (const x of list) {
      if (typeof x !== "string") return null;
      let s = withoutClosing(oneLine(x));
      if (!s) continue;
      if (!/[。！？!?]$/.test(s)) s += "。";
      if (length(s) >= 5 && length(s) <= 120 && !out.includes(s)) out.push(s);
    }
    return out.length >= COUNT ? out.slice(0, COUNT) : null;
  }

  /** What is there stays as it is; the sentence goes after it. */
  function append(before, sentence) {
    if (!before.trim()) return sentence;
    return before + (/[。．.！？!?\n]\s*$/.test(before) ? "" : "。") + sentence;
  }

  // ---- PCとのやりとり ----
  /** Only a PC of one's own network (Tailscale), or this very machine. @returns {string|null} */
  function address(text) {
    const raw = String(text || "").normalize("NFKC").trim();
    if (!raw) return null;
    try {
      const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
      if (url.username || url.password || url.search || url.hash || url.pathname !== "/") return null;
      const own = url.hostname === "localhost" || url.hostname === "127.0.0.1";
      return own || (url.protocol === "https:" && url.hostname.endsWith(".ts.net")) ? url.origin : null;
    } catch { return null; }
  }

  function client({ storage, fetch }) {
    const read = (key, none) => { try { return JSON.parse(storage.getItem(key)) || none; } catch { return none; } };
    const link = () => { const l = read(LINK_KEY, null); return l && address(l.url) && l.token ? l : null; };

    async function post(url, path, token, body, ms, signal) {
      const stop = new AbortController();
      const give = () => stop.abort();
      if (signal) { if (signal.aborted) give(); signal.addEventListener("abort", give); }
      const timer = setTimeout(give, ms);
      try {
        const res = await fetch(`${url}${path}`, {
          method: "POST", mode: "cors", cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", signal: stop.signal,
          headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
          body: JSON.stringify(body),
        });
        const json = await res.json();
        if (!res.ok) throw fail(typeof json.error === "string" ? json.error : "failed");
        return json;
      } catch (e) {
        if (signal && signal.aborted) throw fail("stopped");
        throw e.code && typeof e.code === "string" ? e : fail("unreachable");
      } finally {
        clearTimeout(timer);
        if (signal) signal.removeEventListener("abort", give);
      }
    }

    let preparedAt = 0;
    return {
      get linked() { return !!link(); },
      get url() { return link()?.url || ""; },
      /** Trade the number shown on the PC for a key of this device's own. */
      async connect(where, number) {
        const url = address(where);
        if (!url) throw fail("bad_address");
        const code = String(number || "").normalize("NFKC").replace(/\D/g, "");
        if (code.length !== 6) throw fail("bad_number");
        const { token } = await post(url, "/pair", "", { code }, 10000);
        if (typeof token !== "string" || token.length < 40) throw fail("failed");
        storage.setItem(LINK_KEY, JSON.stringify({ url, token }));
      },
      disconnect() { storage.removeItem(LINK_KEY); storage.removeItem(OK_KEY); },
      /** A 枠 was opened: have the PC start up. Says nothing about which one; may fail in silence. */
      prepare() {
        const l = link();
        if (!l || Date.now() - preparedAt < 60000) return;
        preparedAt = Date.now();
        post(l.url, "/ready", l.token, {}, REACH_MS).catch(() => { preparedAt = 0; });
      },
      /** @returns {Promise<string[]>} */
      async ask({ material, unit, names, signal }) {
        const l = link();
        if (!l) throw fail("not_linked");
        const sent = payload(material, unit);
        if (!isPayload(sent)) throw fail("too_long");
        const hits = this.hits(names, sent);
        if (hits.length) throw Object.assign(fail("name"), { hits });
        // First whether the PC is there at all, so that this is known within three seconds.
        await post(l.url, "/ready", l.token, {}, REACH_MS, signal);
        const res = await post(l.url, "/suggest", l.token, sent, WAIT_MS, signal).catch((e) => { throw e.code === "unreachable" ? fail("failed") : e; });
        const list = sentences(res.suggestions);
        if (!list) throw fail("failed");
        return list;
      },
      /** Names found, less those the user said are part of this very title. */
      hits(names, sent) {
        const ok = read(OK_KEY, []);
        return nameHits(names, sent).filter((h) => h.whole || !ok.some(([value, text]) => value === h.value && text === plain(h.text)));
      },
      allow(hits) {
        const more = hits.filter((h) => !h.whole).map((h) => [h.value, plain(h.text)]);
        storage.setItem(OK_KEY, JSON.stringify([...read(OK_KEY, []), ...more].slice(-100)));
      },
    };
  }

  return { MAX, COUNT, payload, isPayload, nameHits, sentences, append, address, client };
});
