/**
 * Fuzzy matching for the command modal. Pure + dependency-free.
 *
 * Score ladder (higher is better): exact title > title prefix > word-start
 * match > substring > in-order subsequence (penalised by gaps). Keywords and
 * the subtitle count at a discount so a title hit always outranks them.
 */
import type { CommandItem } from "./types";

export interface FuzzyMatch {
  score: number;
  /** Matched character indexes in the title (for highlighting). */
  ranges: Array<[number, number]>;
}

const WORD_BREAK = /[\s\-_./:@#[\]()]/;

function toRanges(idx: number[]): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const i of idx) {
    const last = out[out.length - 1];
    if (last && last[1] === i) last[1] = i + 1;
    else out.push([i, i + 1]);
  }
  return out;
}

/** Score one string. Returns null when `query` is not a subsequence of `text`. */
export function fuzzyScore(query: string, text: string): FuzzyMatch | null {
  const q = query.trim().toLowerCase();
  if (!q) return { score: 1, ranges: [] };
  const t = text.toLowerCase();
  if (!t) return null;
  if (t === q) return { score: 1000, ranges: [[0, text.length]] };
  if (t.startsWith(q)) return { score: 900 - Math.min(text.length, 200) / 10, ranges: [[0, q.length]] };

  // Multi-word query: every word must match somewhere (any order).
  const words = q.split(/\s+/).filter(Boolean);
  if (words.length > 1) {
    let total = 0;
    const idx: number[] = [];
    for (const w of words) {
      const m = fuzzyScore(w, text);
      if (!m) return null;
      total += m.score;
      for (const [a, b] of m.ranges) for (let i = a; i < b; i++) idx.push(i);
    }
    return { score: total / words.length - 5, ranges: toRanges([...new Set(idx)].sort((a, b) => a - b)) };
  }

  const sub = t.indexOf(q);
  if (sub >= 0) {
    const atWord = sub === 0 || WORD_BREAK.test(t[sub - 1] ?? "");
    return { score: (atWord ? 700 : 500) - sub, ranges: [[sub, sub + q.length]] };
  }

  // Subsequence: prefer word starts, penalise gaps.
  const idx: number[] = [];
  let ti = 0;
  let score = 300;
  for (let qi = 0; qi < q.length; qi++) {
    const ch = q[qi];
    let found = -1;
    // Prefer the next word-start occurrence when it is close.
    for (let j = ti; j < t.length; j++) {
      if (t[j] !== ch) continue;
      if (found < 0) found = j;
      if (j === 0 || WORD_BREAK.test(t[j - 1] ?? "")) {
        if (j - found < 12) found = j;
        break;
      }
    }
    if (found < 0) return null;
    const gap = found - ti;
    score -= Math.min(gap, 20) * 3;
    if (found === 0 || WORD_BREAK.test(t[found - 1] ?? "")) score += 12;
    idx.push(found);
    ti = found + 1;
  }
  return { score: Math.max(score, 1), ranges: toRanges(idx) };
}

/** Score an item against a query (title, then keywords/subtitle at a discount). */
export function scoreItem(query: string, item: CommandItem): FuzzyMatch | null {
  let title = fuzzyScore(query, item.title);
  // Commands: "/cli" should hit "/cli codex" as a prefix (the trigger "/"
  // is not part of what the user typed), and outrank same-strength data hits
  // — "/" is first of all the command key.
  if (item.kind === "command" && item.title.startsWith("/")) {
    const bare = fuzzyScore(query.replace(/^\//, ""), item.title.slice(1));
    const shifted = bare ? { score: bare.score + 60, ranges: bare.ranges.map(([s, e]) => [s + 1, e + 1] as [number, number]) } : null;
    if (shifted && (!title || shifted.score > title.score)) title = shifted;
  }
  let best = title;
  const extras = [item.insert ?? "", ...(item.keywords ?? []), item.subtitle ?? ""].filter(Boolean);
  for (const extra of extras) {
    const m = fuzzyScore(query, extra);
    if (m && (!best || m.score * 0.6 > best.score)) best = { score: m.score * 0.6, ranges: title?.ranges ?? [] };
  }
  return best;
}

export interface RankedItem {
  item: CommandItem;
  match: FuzzyMatch;
}

/**
 * Filter + rank items. Ties break on recency then title. An empty query keeps
 * the input order (providers already sort by recency/relevance).
 */
export function rankItems(query: string, items: CommandItem[], limit = 200): RankedItem[] {
  const q = query.trim();
  if (!q) return items.slice(0, limit).map((item) => ({ item, match: { score: 1, ranges: [] } }));
  const out: RankedItem[] = [];
  for (const item of items) {
    const match = scoreItem(q, item);
    if (match) out.push({ item, match });
  }
  out.sort(
    (a, b) =>
      b.match.score - a.match.score ||
      (b.item.updatedAt ?? 0) - (a.item.updatedAt ?? 0) ||
      a.item.title.localeCompare(b.item.title),
  );
  return out.slice(0, limit);
}
