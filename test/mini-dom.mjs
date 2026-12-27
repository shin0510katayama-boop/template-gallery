// The few DOM features extension/comiru-reader.js uses, for well-formed test pages. Real
// browsers are checked with test/browser/extension.mjs.
const BLOCK = /^(div|p|h[1-6]|li|ul|table|tr|td|th|section|caption)$/;
const VOID = /^(input|br|img)$/;

class El {
  constructor(tag, attrs, parent) { Object.assign(this, { tag, attrs, parent, kids: [] }); }
  get parentElement() { return this.parent; }
  get tagName() { return this.tag.toUpperCase(); }
  get type() { return this.attrs.type || "text"; }
  get colSpan() { return Number(this.attrs.colspan || 1); }
  get rowSpan() { return Number(this.attrs.rowspan || 1); }
  get children() { return this.kids.filter((k) => k instanceof El); }
  get textContent() { return this.kids.map((k) => (k instanceof El ? k.textContent : k)).join(""); }
  get hidden() { return /display:\s*none/.test(this.attrs.style || "") || (this.parent ? this.parent.hidden : false); }
  getClientRects() { return this.hidden ? [] : [1]; }
  get innerText() {
    const walk = (el) => el.kids.map((k) => {
      if (!(k instanceof El)) return k.replace(/\s+/g, " ");
      if (k.hidden) return "";
      if (k.tag === "br") return "\n";
      return BLOCK.test(k.tag) ? `\n${walk(k)}\n` : walk(k);
    }).join("");
    return this.hidden ? this.textContent : walk(this).replace(/ *\n[ \n]*/g, "\n").replace(/^\n|\n$/g, "");
  }
  all() { return this.children.flatMap((c) => [c, ...c.all()]); }
  querySelectorAll(selector) { const tags = selector.split(","); return this.all().filter((e) => selector === "*" || tags.includes(e.tag)); }
  get rows() { return this.children.flatMap((c) => (c.tag === "tr" ? [c] : /^(thead|tbody|tfoot)$/.test(c.tag) ? c.children.filter((r) => r.tag === "tr") : [])); }
  get cells() { return this.children.filter((c) => /^t[dh]$/.test(c.tag)); }
}

export function parse(html) {
  const root = new El("#document", {}, null);
  let at = root;
  for (const [, close, tag, attrs, text] of html.matchAll(/<(\/?)([a-z][a-z0-9]*)((?:\s+[a-z-]+(?:="[^"]*")?)*)\s*>|([^<]+)/g)) {
    if (text !== undefined) at.kids.push(text.replace(/&nbsp;/g, "\u00a0"));
    else if (close) { if (at.tag !== tag) throw new Error(`</${tag}> in <${at.tag}>`); at = at.parent; } else {
      const el = new El(tag, Object.fromEntries([...attrs.matchAll(/([a-z-]+)(?:="([^"]*)")?/g)].map((m) => [m[1], m[2] ?? ""])), at);
      at.kids.push(el);
      if (!VOID.test(tag)) at = el;
    }
  }
  if (at !== root) throw new Error(`<${at.tag}> is not closed`);
  return root;
}
