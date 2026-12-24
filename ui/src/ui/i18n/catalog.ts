/**
 * Translation catalog: English source text → translated text for one locale.
 *
 * Entries come from (1) the static bundle shipped at `i18n/<locale>.json`
 * (pre-translated from the extraction pass, see scripts/i18n/), (2) the
 * key-based `t()` table in ../i18n.ts (so there is ONE system), and (3) the
 * runtime fallback cache (IndexedDB + gateway). Entries containing `{0}`,
 * `{1}` … are patterns: the holes match any text and are carried over.
 */
import { escapeRegExp, normalizeText } from "./text-rules.js";

type Pattern = { re: RegExp; target: string; holes: number; staticLen: number };

const LEAD_RE = /^([\s·•—–\-:|›»→←↗✓✔✕×+*#…]+)/u;
const TRAIL_RE = /([\s:：.。!！?？…,;·•—–\-→←↗›»)]+)$/u;

export class Catalog {
  readonly locale: string;
  private exact = new Map<string, string>();
  private values = new Set<string>();
  private folded = new Map<string, string>();
  private patterns: Pattern[] = [];
  private patternIndex = new Map<string, Pattern[]>();
  private unindexed: Pattern[] = [];

  constructor(locale: string) {
    this.locale = locale;
  }

  get size(): number {
    return this.exact.size + this.patterns.length;
  }

  /** Add many entries (later adds win). */
  addAll(entries: Record<string, string> | Iterable<[string, string]>): void {
    const it = Symbol.iterator in (entries as object) ? (entries as Iterable<[string, string]>) : Object.entries(entries as Record<string, string>);
    for (const [src, tr] of it) this.add(src, tr);
  }

  add(src: string, tr: string): void {
    const key = normalizeText(src);
    const val = typeof tr === "string" ? tr.trim() : "";
    if (!key || !val) return;
    if (/\{\d+\}/.test(key)) {
      this.addPattern(key, val);
      return;
    }
    this.exact.set(key, val);
    this.values.add(normalizeText(val));
    const f = key.toLowerCase();
    if (!this.folded.has(f)) this.folded.set(f, val);
  }

  private addPattern(key: string, target: string): void {
    const parts = key.split(/\{\d+\}/);
    const statics = parts.join(" ");
    if (!/[A-Za-z]{2,}/.test(statics)) return; // all holes: useless + dangerous
    const holeOrder = [...key.matchAll(/\{(\d+)\}/g)].map((m) => Number(m[1]));
    let src = "^";
    const segs = key.split(/(\{\d+\})/);
    for (const seg of segs) {
      if (/^\{\d+\}$/.test(seg)) src += "(.+?)";
      else src += escapeRegExp(seg).replace(/ /g, "\\s+");
    }
    src += "$";
    let re: RegExp;
    try {
      re = new RegExp(src, "su");
    } catch {
      return;
    }
    // Map capture order → hole ids so "{1} of {0}" style targets still work.
    const pat: Pattern = { re, target: remapTarget(target, holeOrder), holes: holeOrder.length, staticLen: statics.replace(/\s+/g, "").length };
    this.patterns.push(pat);
    const words = statics.toLowerCase().match(/[a-z]{3,}/g);
    if (!words?.length) {
      this.unindexed.push(pat);
      return;
    }
    // index under its longest static word (cheap candidate filter)
    const w = words.reduce((a, b) => (b.length > a.length ? b : a));
    const list = this.patternIndex.get(w) ?? [];
    list.push(pat);
    this.patternIndex.set(w, list);
  }

  /** Look up already-normalised text. Returns null when unknown. */
  lookup(text: string): string | null {
    const s = normalizeText(text);
    if (!s) return null;
    const hit = this.exact.get(s);
    if (hit != null) return hit;
    // Decorations around a known core: "• Save:", "Loading…", "(Beta)"
    const lead = LEAD_RE.exec(s)?.[1] ?? "";
    const rest = s.slice(lead.length);
    const trail = TRAIL_RE.exec(rest)?.[1] ?? "";
    const core = rest.slice(0, rest.length - trail.length);
    if (core && (lead || trail)) {
      const c = this.exact.get(core) ?? this.foldedLookup(core);
      if (c != null) return lead + c + trail;
    }
    const f = this.foldedLookup(s);
    if (f != null) return f;
    // (Optional) wrapped in parens
    const paren = /^\((.+)\)$/.exec(s);
    if (paren) {
      const inner = this.lookup(paren[1]!);
      if (inner != null) return `(${inner})`;
    }
    return this.patternLookup(s);
  }

  private foldedLookup(s: string): string | null {
    const v = this.folded.get(s.toLowerCase());
    if (v == null) return null;
    // ALL CAPS source (eyebrows, badges) → keep the shouting
    if (s.length > 2 && s === s.toUpperCase() && /[A-Z]/.test(s)) return v.toLocaleUpperCase(this.locale);
    return v;
  }

  private patternLookup(s: string): string | null {
    if (!this.patterns.length) return null;
    const words = new Set(s.toLowerCase().match(/[a-z]{3,}/g) ?? []);
    // Candidates from every word of the text, most specific (longest static
    // text) first: "{0} of {1} tools" must win over "{0} tools".
    const cand = new Set<Pattern>();
    for (const w of words) for (const p of this.patternIndex.get(w) ?? []) cand.add(p);
    if (this.unindexed.length < 200) for (const p of this.unindexed) cand.add(p);
    const ordered = [...cand].sort((a, b) => b.staticLen - a.staticLen);
    for (const p of ordered) {
      const m = p.re.exec(s);
      if (!m) continue;
      const caps = m.slice(1);
      // Holes must not carry most of the sentence: "Business {0}" must not
      // match "Business & Agency is turned off". Numbers/short ids are fine.
      const holeLen = caps.reduce((n, c) => n + (c?.length ?? 0), 0);
      const smallHoles = caps.every((c) => !c || c.length <= 4 || /^[\d\s.,:/%+-]+$/.test(c));
      if (!smallHoles && holeLen > s.length * 0.55 && s.length > 12) continue;
      if (caps.some((c) => c && c.split(/\s+/).length > 6)) continue;
      // a hole that starts/ends with an English function word means the
      // template split differently ("of 143" in "{0} tools") — not a match
      if (caps.some((c) => c && /(^|\s)(of|the|to|and|in|for|from|with|on|at|by)(\s|$)/i.test(c.trim()))) continue;
      return tidyCjk(
        this.locale,
        p.target.replace(/\{(\d+)\}/g, (whole, i: string) => {
          const v = caps[Number(i)];
          if (v == null) return whole;
          // translate a hole when it is itself a known string ("{0} agents" with {0}="Running")
          return this.exact.get(normalizeText(v)) ?? v;
        }),
      );
    }
    return null;
  }

  /** Is this text one of our translations (i.e. already in the target language)? */
  isTranslation(text: string): boolean {
    return this.values.has(normalizeText(text));
  }

  has(text: string): boolean {
    return this.lookup(text) != null;
  }
}

const CJK = "\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef";
const CJK_SPACE = new RegExp(`([${CJK}])\\s+(?=[${CJK}])`, "g");
/** Japanese/Chinese don't put spaces between words: drop the ones a filled hole left behind. */
export function tidyCjk(locale: string, text: string): string {
  return locale === "ja" || locale === "zh" ? text.replace(CJK_SPACE, "$1") : text;
}

/**
 * Patterns are compiled with captures in source order. The target may use the
 * holes in a different order ("{1} of {0}"); rewrite target hole ids to the
 * capture index of that hole in the source.
 */
function remapTarget(target: string, holeOrder: number[]): string {
  return target.replace(/\{(\d+)\}/g, (whole, id: string) => {
    const idx = holeOrder.indexOf(Number(id));
    return idx >= 0 ? `{${idx}}` : whole;
  });
}
