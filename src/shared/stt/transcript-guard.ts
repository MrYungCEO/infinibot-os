/**
 * Last line of defence against Whisper's repetition loops and silence
 * hallucinations, applied to EVERY speech-to-text result (gateway proxy, server
 * whisper.cpp, native engine, browser on-device Whisper, voice notes).
 *
 *  - collapses a phrase repeated back-to-back ("It's a little bit more stylish
 *    than usual." ×45, cut off mid-word) to one occurrence — while keeping
 *    legit repetition ("no no no", "the first item, the second item…");
 *  - drops runs of one garbage glyph ("ლლლლლლ…", "!!!!!!!!");
 *  - drops sound-event tags ("[BLANK_AUDIO]", "(waves crashing)", "♪");
 *  - drops the classic YouTube-caption hallucinations ("Thank you for
 *    watching!", "Subtitles by the Amara.org community") wherever they end a
 *    clip, and the weak ones ("Thank you.", "you") when the clip was silence.
 *
 *  - drops the vocabulary prompt read back on silence, then rewrites known
 *    mishearings of product names ("King Leave Wall" → KinglyVault,
 *    vocabulary.ts).
 *
 * Deterministic and pure (shared by Node and the browser). Callers log the
 * returned stats whenever `triggered` is true.
 */

import { correctVocabulary, isPromptEcho } from "./vocabulary.js";

export type GuardStats = {
  inChars: number;
  outChars: number;
  /** Each collapsed loop: the repeated unit (first 60 chars), its word count and how many copies there were. */
  loops: Array<{ unit: string; words: number; repeats: number }>;
  droppedHallucinations: string[];
  droppedTags: number;
  droppedGlyphRuns: number;
  /** Product-name mishearings rewritten ("King Leave Wall→KinglyVault"). */
  vocabularyFixes?: string[];
  /** Text compression ratio before / after (when a compressor was supplied). */
  compressionIn?: number;
  compressionOut?: number;
};

export type GuardResult = { text: string; triggered: boolean; stats: GuardStats };

export type GuardOptions = {
  /** The audio was (near) silence: also drop weak one-liners like "Thank you." / "you". */
  nearSilent?: boolean;
  /** zlib-style compression ratio (bytes / compressed bytes). Whisper's own loop test. */
  compressionRatio?: (text: string) => number;
  /** Ratio above which the text is treated as a loop (Whisper uses 2.4). */
  compressionThreshold?: number;
  /** Extra vocabulary terms (besides the built-ins) for the prompt-echo check. */
  vocabulary?: readonly string[];
  /** Skip the product-name rewrite (default: on). */
  noVocabularyFixes?: boolean;
};

const norm = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}']+/gu, "");

/** Copies needed before a unit of `words` words counts as a loop. */
function minRepeats(words: number, chars: number, aggressive: boolean): number {
  if (words >= 8 || chars >= 40) return 2; // a whole sentence said twice back-to-back is a loop
  if (words >= 3 || chars >= 14) return aggressive ? 2 : 3;
  return aggressive ? 4 : 6; // "no no no" / "very very very" stay
}

function isPrefixToken(partial: string, full: string): boolean {
  return partial.length > 0 && full.startsWith(partial);
}

/**
 * Collapse back-to-back repeats of any word n-gram. Picks the SMALLEST period
 * that repeats enough, so "A B A B A B" collapses to "A B", never "A B A B".
 * A trailing partial copy (the decode ran out of tokens mid-word) is dropped too.
 */
export function collapseRepeats(
  text: string,
  aggressive = false,
): { text: string; loops: GuardStats["loops"] } {
  const tokens = text.split(/\s+/).filter(Boolean);
  const keys = tokens.map(norm);
  const out: string[] = [];
  const loops: GuardStats["loops"] = [];
  let i = 0;
  while (i < tokens.length) {
    let hit: { n: number; k: number } | null = null;
    const maxN = Math.min(80, Math.floor((tokens.length - i) / 2));
    for (let n = 1; n <= maxN; n++) {
      if (!keys[i]) break;
      let k = 1;
      while (i + (k + 1) * n <= tokens.length) {
        let same = true;
        for (let t = 0; t < n; t++) {
          if (keys[i + t] !== keys[i + k * n + t]) {
            same = false;
            break;
          }
        }
        if (!same) break;
        k++;
      }
      if (k < 2) continue;
      const unit = tokens.slice(i, i + n).join(" ");
      if (k >= minRepeats(n, unit.length, aggressive)) {
        hit = { n, k };
        break;
      }
    }
    if (!hit) {
      out.push(tokens[i]!);
      i++;
      continue;
    }
    const { n, k } = hit;
    const unitTokens = tokens.slice(i, i + n);
    out.push(...unitTokens);
    let j = i + k * n;
    // Drop a cut-off partial copy right after the loop ("It's a little bi").
    let m = 0;
    while (j + m < tokens.length && m < n && keys[j + m] === keys[i + m]) m++;
    if (
      m < n &&
      j + m < tokens.length &&
      j + m === tokens.length - 1 &&
      isPrefixToken(keys[j + m]!, keys[i + m]!)
    )
      m++;
    if (m > 0 && j + m === tokens.length) j += m;
    loops.push({ unit: unitTokens.join(" ").slice(0, 60), words: n, repeats: k });
    i = j;
  }
  return { text: out.join(" "), loops };
}

// Sound-event / caption tags Whisper emits for non-speech.
const SOUND_WORDS =
  /music|silence|blank|applause|laugh|cough|sigh|breath|noise|static|inaudible|buzz|crash|wind|rain|beep|click|typing|clapping|footsteps|door|engine|waves|birds|chirp|sad|upbeat|dramatic|speaking|foreign|no speech|no_speech|clippers/i;

function stripTags(text: string): { text: string; dropped: number } {
  let dropped = 0;
  let t = text.replace(/\[[^\]]{0,60}\]/g, () => {
    dropped++;
    return " ";
  });
  t = t.replace(
    /\(([^)]{0,60})\)|\*([^*]{1,40})\*/g,
    (m, a: string | undefined, b: string | undefined) => {
      const inner = (a ?? b ?? "").trim();
      const words = inner.split(/\s+/).filter(Boolean).length;
      if (!inner || (words <= 6 && (SOUND_WORDS.test(inner) || /^[a-z]/.test(inner)))) {
        dropped++;
        return " ";
      }
      return m;
    },
  );
  t = t.replace(/[♪♫♬🎵🎶]+/gu, () => {
    dropped++;
    return " ";
  });
  return { text: t, dropped };
}

/** 1–3 characters repeated ≥ 8 times inside one run ("ლლლლლლლლ", "!!!!!!!!", "�����"). */
function stripGlyphRuns(text: string): { text: string; dropped: number } {
  let dropped = 0;
  const t = text
    .replace(/�+/g, () => {
      dropped++;
      return " ";
    })
    .replace(/([^\s\d]{1,3}?)\1{7,}/gu, () => {
      dropped++;
      return " ";
    });
  return { text: t, dropped };
}

// Strong: never real dictation — dropped wherever they END a transcript (and when they are all of it).
const STRONG_HALLUCINATIONS: RegExp[] = [
  /(?:thank you|thanks) (?:so much |very much |all |guys |everyone )?for watching(?: (?:and|&) (?:see you|goodbye|bye)[^.!?]*)?/i,
  /(?:please|don't forget to|make sure to|remember to) (?:like (?:and|&) )?subscribe(?: to (?:my|our|the) channel)?[^.!?]*/i,
  /like (?:and|&) subscribe[^.!?]*/i,
  /subscribe to (?:my|our) channel[^.!?]*/i,
  /(?:subtitles?|captions?|closed captioning|transcription|translation)s? (?:by|made by|created by|provided by)[^.!?]*/i,
  /[^.!?]*amara\.org[^.!?]*/i,
  /see you in the next (?:video|episode)/i,
  /ご視聴ありがとうございました/,
  /sous-titr(?:es|age) (?:réalisés|par)[^.!?]*/i,
  /untertitel (?:der|im auftrag|von)[^.!?]*/i,
];
// Weak: only when the audio itself was silence and this is ALL Whisper said.
const WEAK_ONLY =
  /^(?:thank you|thanks|thank you very much|thank you so much|you|bye|bye bye|goodbye|okay|ok|oh|uh|um|hmm|mm|so|yeah|the end|peace)[.!?…]*$/i;

function stripTrailingHallucinations(text: string): { text: string; dropped: string[] } {
  const dropped: string[] = [];
  let t = text.trim();
  for (let pass = 0; pass < 6; pass++) {
    let changed = false;
    for (const re of STRONG_HALLUCINATIONS) {
      const m = new RegExp(`^([\\s\\S]*?)(${re.source})[\\s.!?…,]*$`, "i").exec(t);
      if (!m) continue;
      const before = m[1]!;
      // Only a whole trailing phrase: the prefix is empty or ends at a word / sentence boundary.
      if (before && !/[\s.!?…,]$/.test(before)) continue;
      dropped.push(m[2]!.trim().slice(0, 80));
      t = before.trim();
      changed = true;
    }
    if (!changed || !t) break;
  }
  return { text: t, dropped };
}

const tidy = (t: string) =>
  t
    .replace(/\s+/g, " ")
    .replace(/\s+([,.!?;:…])/g, "$1")
    .replace(/^[\s,.;:…-]+/, "")
    .trim();

/** Run every filter. `triggered` = anything was removed (callers log `stats`). */
export function guardTranscript(raw: string, opts: GuardOptions = {}): GuardResult {
  const input = String(raw ?? "");
  const stats: GuardStats = {
    inChars: input.length,
    outChars: 0,
    loops: [],
    droppedHallucinations: [],
    droppedTags: 0,
    droppedGlyphRuns: 0,
  };
  let t = input;
  const tags = stripTags(t);
  t = tags.text;
  stats.droppedTags = tags.dropped;
  const glyph = stripGlyphRuns(t);
  t = glyph.text;
  stats.droppedGlyphRuns = glyph.dropped;

  let c = collapseRepeats(tidy(t));
  t = c.text;
  stats.loops.push(...c.loops);
  // Whisper's own loop test: a transcript that compresses too well is still looping.
  const threshold = opts.compressionThreshold ?? 2.4;
  if (opts.compressionRatio && input.length >= 80)
    stats.compressionIn = Math.round(opts.compressionRatio(input) * 100) / 100;
  if (opts.compressionRatio && t.length >= 80) {
    if (opts.compressionRatio(t) > threshold) {
      c = collapseRepeats(t, true);
      t = c.text;
      stats.loops.push(...c.loops);
    }
  }

  const tail = stripTrailingHallucinations(tidy(t));
  t = tail.text;
  stats.droppedHallucinations.push(...tail.dropped);
  t = tidy(t);
  if (opts.nearSilent && WEAK_ONLY.test(t)) {
    stats.droppedHallucinations.push(t);
    t = "";
  }
  if (t && isPromptEcho(t, opts.vocabulary)) {
    stats.droppedHallucinations.push(t.slice(0, 60));
    t = "";
  }
  if (t && !opts.noVocabularyFixes) {
    const v = correctVocabulary(t);
    t = v.text;
    if (v.fixes.length) stats.vocabularyFixes = v.fixes;
  }
  if (/^[\s.,!?…'"-]*$/.test(t)) t = "";
  stats.outChars = t.length;
  if (opts.compressionRatio && t.length >= 80)
    stats.compressionOut = Math.round(opts.compressionRatio(t) * 100) / 100;
  const triggered =
    stats.loops.length > 0 ||
    stats.droppedHallucinations.length > 0 ||
    stats.droppedGlyphRuns > 0 ||
    (stats.vocabularyFixes?.length ?? 0) > 0;
  return { text: t, triggered, stats };
}

/** One compact log line for a triggered guard. */
export function formatGuardLog(
  where: string,
  r: GuardResult,
  extra: Record<string, unknown> = {},
): string {
  const s = r.stats;
  const parts = [
    `[stt-guard] ${where}`,
    `chars ${s.inChars}→${s.outChars}`,
    s.loops.length ? `loops=${JSON.stringify(s.loops)}` : "",
    s.droppedHallucinations.length
      ? `hallucinations=${JSON.stringify(s.droppedHallucinations)}`
      : "",
    s.droppedGlyphRuns ? `glyphRuns=${s.droppedGlyphRuns}` : "",
    s.droppedTags ? `tags=${s.droppedTags}` : "",
    s.vocabularyFixes?.length ? `vocab=${JSON.stringify(s.vocabularyFixes)}` : "",
    s.compressionIn !== undefined ? `cr=${s.compressionIn}→${s.compressionOut ?? "?"}` : "",
    ...Object.entries(extra).map(
      ([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`,
    ),
  ];
  return parts.filter(Boolean).join(" ");
}
