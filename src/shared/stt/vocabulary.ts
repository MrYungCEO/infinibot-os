/**
 * Speech-to-text vocabulary: the product and business names Whisper keeps
 * mishearing ("King Leave Wall" for KinglyVault, "Infinity Box" for InfiniBot,
 * "AWS map" for mesh map, "WAP" for web app).
 *
 * Two layers, both lenient:
 *  1. `sttVocabularyPrompt()` — a short comma list sent as Whisper's `prompt`
 *     (initial_prompt). Biasing the decoder is the real fix: it spells the names
 *     right in the first place.
 *  2. `correctVocabulary()` — a small, explicit table of known mishearings,
 *     rewritten to the right name. Only multi-word or otherwise
 *     unambiguous patterns; ordinary words ("clerk", "resend", "pro") are never
 *     touched.
 *
 * Plus `isPromptEcho()`: on silence/noise Whisper sometimes "transcribes" the
 * prompt itself; such output is dropped by the transcript guard.
 *
 * Pure and deterministic (shared by Node and the browser). Keep
 * scripts/voice/stt-gpu/vocabulary.json in sync with DEFAULT_STT_VOCABULARY.
 */

export const DEFAULT_STT_VOCABULARY: readonly string[] = [
  "InfiniBot",
  "KinglyVault",
  "Kingly Intelligence Systems",
  "Robovoice",
  "FlyPic",
  "Whop",
  "Vector Games",
  "Infinitrade",
  "mesh map",
  "gateway",
  "coder",
  "persona",
  "Starter",
  "Pro",
  "Agency",
  "web app",
];

/** Whisper's prompt window is ~224 tokens; keep the vocabulary well under it. */
const MAX_PROMPT_CHARS = 600;

/** Comma list for Whisper's `prompt`, built-ins first, then `extra` (deduped, case-insensitive). */
export function sttVocabularyPrompt(extra: readonly string[] = []): string {
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const raw of [...DEFAULT_STT_VOCABULARY, ...extra]) {
    const t = String(raw ?? "")
      .replace(/[\r\n,]+/g, " ")
      .trim();
    if (!t || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    terms.push(t);
  }
  let out = "";
  for (const t of terms) {
    const next = out ? `${out}, ${t}` : t;
    if (next.length + 1 > MAX_PROMPT_CHARS) break;
    out = next;
  }
  return out ? `${out}.` : "";
}

type Fix = { re: RegExp; to: string };

/**
 * Known mishearings → the right name. Each pattern is anchored on word
 * boundaries and is either multi-word or a non-word ("WAP"), so normal speech
 * is never rewritten.
 */
const FIXES: Fix[] = [
  // KinglyVault: "King Leave Wall", "Kingly Vault", "Kingley Volt", "King Lee Vault", "Kinglyvault"
  {
    re: /\bking[\s-]?(?:ly|ley|lee|li|leigh|leave|leaf)[\s-]?(?:vault|volt|vaults|wall|walls|bolt|vote)\b/gi,
    to: "KinglyVault",
  },
  // Kingly Intelligence Systems: "Keely Intelligent Systems", "Kingly Intelligent Systems"
  {
    re: /\b(?:kingly|kingley|keely|kealy|keeley|kinley)\s+intelligen(?:t|ce)\s+systems?\b/gi,
    to: "Kingly Intelligence Systems",
  },
  // InfiniBot: "Infinity Box", "Infinity Bot", "Infini Bot", "Infinite Bot", "Infinibot"
  { re: /\binfin(?:ity|ite|i|e)[\s-]?(?:bot|bots|box)\b/gi, to: "InfiniBot" },
  // Infinitrade: "Infini Trade", "Infinity Trade", "Infinite Trade"
  { re: /\binfin(?:ity|ite|i)[\s-]?trade\b/gi, to: "Infinitrade" },
  // Robovoice: "Robo Voice", "Robot Voice" is real speech, so only "robo"
  { re: /\brobo[\s-]?voice\b/gi, to: "Robovoice" },
  // FlyPic: "Fly Pic", "Fly Pick", "Flypick", "Fly Pics"
  { re: /\bfly[\s-]?(?:pic|pick|pix|pics|picks)\b/gi, to: "FlyPic" },
  // ManyChat: "Many Chat"
  { re: /\bmany[\s-]chat\b/gi, to: "ManyChat" },
  // Namecheap: "Name Cheap"
  { re: /\bname[\s-]cheap\b/gi, to: "Namecheap" },
  // Vector Games casing
  { re: /\bvector\s+games\b/gi, to: "Vector Games" },
  // mesh map: "AWS map", "mash map", "mess map", "mush map"
  { re: /\b(?:a\.?\s?w\.?\s?s\.?|mash|mess|mush|meshed)\s+maps?\b/gi, to: "mesh map" },
  // web app: "WAP" / "wap" on its own, "web-app"
  { re: /\bwap\b/gi, to: "web app" },
  { re: /\bweb-app\b/gi, to: "web app" },
];

export type VocabularyResult = { text: string; fixes: string[] };

/** Rewrite known mishearings to the right names. Returns what was changed. */
export function correctVocabulary(text: string): VocabularyResult {
  let t = String(text ?? "");
  const fixes: string[] = [];
  for (const f of FIXES) {
    t = t.replace(f.re, (m) => {
      if (m !== f.to) fixes.push(`${m}→${f.to}`);
      return f.to;
    });
  }
  return { text: t, fixes };
}

const normTerm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/**
 * True when a transcript is just the vocabulary prompt read back (Whisper does
 * this on silence / noise): at least 4 vocabulary terms and almost nothing else.
 */
export function isPromptEcho(text: string, extra: readonly string[] = []): boolean {
  const t = ` ${normTerm(text)} `;
  if (t.trim().length === 0) return false;
  const terms = [...DEFAULT_STT_VOCABULARY, ...extra]
    .map(normTerm)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  let rest = t;
  let hits = 0;
  for (const term of terms) {
    const needle = ` ${term} `;
    while (rest.includes(needle)) {
      rest = rest.replace(needle, " ");
      hits++;
    }
  }
  const leftover = rest.trim().split(/\s+/).filter(Boolean).length;
  return hits >= 4 && leftover <= 2;
}
