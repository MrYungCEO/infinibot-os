/**
 * Local style rewriter: the cloud brain thinks, a LOCAL model restyles.
 *
 *   brain reply (streamed) → sentence chunker → per-sentence rewrite into the
 *   persona's voice (local Ollama / llama.cpp model, or the fast voice brain)
 *   → meaning-preservation check → persona filter → TTS
 *
 * Streamed: each sentence is rewritten as soon as it is complete, so TTS
 * starts after the FIRST rewritten sentence, never after the whole reply.
 * A sentence falls back to the brain's original wording instantly when the
 * rewrite is slower than the budget, errors, or fails the meaning check
 * (numbers, names, URLs, negations must survive; no added names or claims).
 * Every sentence logs which path it took.
 *
 * Scope: ONLY 18+ / private-only personas, which the user turns on. Every other
 * persona keeps the brain-direct path with no rewrite and no added latency. And the
 * audience gate stays authoritative: the rewriter runs only for the owner's
 * private one-to-one voice call (persona-audience.ts).
 */

import type { InfinibotConfig } from "../../../config/types.infinibot.js";
import {
  isOwnerPrivateAudience,
  isPrivateOnlyPersona,
  type PersonaAudience,
} from "./persona-audience.js";
import { applyPersonaFilter } from "./persona-enforce.js";
import { DEFAULT_REWRITER_MODEL, getVoicePersonaPreset } from "./persona-presets.js";
import type { VoicePersona, VoicePersonaRewriter } from "./persona-types.js";

export const REWRITER_DEFAULTS: VoicePersonaRewriter = {
  mode: "off",
  runtime: "ollama",
  model: DEFAULT_REWRITER_MODEL,
  strength: 60,
  budgetMs: 350,
  device: "gpu",
};

/** Later sentences have the previous sentence's playback as slack. */
export const LATER_SENTENCE_BUDGET_MS = 1500;
/** After this many slow / failed sentences in one turn the rest pass straight through. */
const MAX_TURN_FAILURES = 2;

// ── which persona / audience gets it ─────────────────────────────────────────

/**
 * The persona's rewriter settings with defaults filled in. A copy saved without
 * settings inherits its preset's; a user's explicit "off" stays off. Non-private personas: always mode "off".
 */
export function personaRewriterSettings(p: VoicePersona | undefined): VoicePersonaRewriter {
  if (!p || !isPrivateOnlyPersona(p)) return { ...REWRITER_DEFAULTS, mode: "off" };
  const preset = p.presetId ? getVoicePersonaPreset(p.presetId) : undefined;
  const own = p.rewriter ?? preset?.rewriter;
  return { ...REWRITER_DEFAULTS, ...own, mode: own?.mode ?? "off" };
}

/** Session keys of automated / shared runs: the rewriter never runs there. */
const AUTOMATED_REWRITE_SESSION =
  /(?:^|:)(?:cron|hook|subagent|spawn|group|channel|broadcast|webhook|discord|guild)(?::|$)/i;

/**
 * The rewriter this turn uses, or null. Null unless the persona is 18+ /
 * private-only, its rewriter is on, AND the audience is the owner alone in a
 * private session (fails closed with no audience).
 */
export function activeStyleRewriter(
  p: VoicePersona | undefined,
  audience: PersonaAudience | null | undefined,
  opts: { sessionKey?: string | null } = {},
): VoicePersonaRewriter | null {
  if (!p || !isPrivateOnlyPersona(p)) return null;
  if (!audience || !isOwnerPrivateAudience(audience)) return null;
  // Unclear session type = off: a voice turn must name its provider.
  if (audience.surface === "voice" && !audience.provider?.trim()) return null;
  // Background agents, scheduled jobs, groups, Discord: never rewritten.
  if (opts.sessionKey && AUTOMATED_REWRITE_SESSION.test(opts.sessionKey)) return null;
  const s = personaRewriterSettings(p);
  return s.mode === "off" ? null : s;
}

// ── the rewrite prompt ───────────────────────────────────────────────────────

const strengthWords = (n: number) =>
  n < 25
    ? "Light touch: keep almost every word, only swap a few words for the character's slang."
    : n < 60
      ? "Medium: reword it in the character's voice, keep the sentence shape."
      : n < 85
        ? "Strong: say it the way the character would, with their slang and attitude."
        : "Full character: rephrase freely in the character's voice and attitude.";

/** System prompt of the per-sentence rewrite, built from the persona's own style rules. */
export function styleRewritePrompt(p: VoicePersona, strength: number): string {
  const s = p.style;
  return [
    `You rewrite ONE spoken sentence into the voice of ${p.name}.`,
    p.card ? `Character: ${p.card.slice(0, 260).replace(/\s+\S*$/, "")}` : "",
    p.speakingStyle ? `Speaking style: ${p.speakingStyle}` : "",
    `Slang ${s.slang}/100, humor ${s.humor}/100, casual ${s.casual}/100.`,
    p.vocabulary?.length ? `Words the character uses: ${p.vocabulary.join(", ")}.` : "",
    p.avoid.length ? `Never say: ${p.avoid.join(", ")}.` : "",
    // Short prompt = fast prefill on a small model (most of the style is in
    // the vocabulary, the sliders and the few-shot pairs).
    ...p.rules
      .filter((r) => r.length <= 160)
      .slice(0, 3)
      .map((r) => `- ${r}`),
    strengthWords(strength),
    "Keep every number, name, file, URL, time and yes/no exactly as given. Keep every 'not' / 'never' / 'no' meaning. Do not add facts, names, offers or questions.",
    "About the same length. Output only the rewritten sentence: plain text, no quotes, no markdown, no emoji, no notes.",
  ]
    .filter(Boolean)
    .join("\n");
}

export type RewriteMessage = { role: "system" | "user" | "assistant"; content: string };

/** The full chat for one sentence: system prompt, few-shot pairs, the sentence. */
export function styleRewriteMessages(
  p: VoicePersona,
  sentence: string,
  strength: number,
): RewriteMessage[] {
  return [
    { role: "system", content: styleRewritePrompt(p, strength) },
    { role: "user", content: sentence },
  ];
}

// ── meaning-preservation check ───────────────────────────────────────────────

const NUMBER_WORDS: Record<string, string> = {
  zero: "0",
  one: "1",
  two: "2",
  three: "3",
  four: "4",
  five: "5",
  six: "6",
  seven: "7",
  eight: "8",
  nine: "9",
  ten: "10",
  eleven: "11",
  twelve: "12",
  thirteen: "13",
  fourteen: "14",
  fifteen: "15",
  sixteen: "16",
  seventeen: "17",
  eighteen: "18",
  nineteen: "19",
  twenty: "20",
  thirty: "30",
  forty: "40",
  fifty: "50",
  sixty: "60",
  seventy: "70",
  eighty: "80",
  ninety: "90",
  hundred: "100",
  thousand: "1000",
  million: "1000000",
  billion: "1000000000",
};

/** Every number in the text (digits and number words), sorted. */
export function numbersOf(text: string): string[] {
  const t = text.replace(/(\d),(?=\d{3}\b)/g, "$1");
  const digits = t.match(/\d+(?:[.:]\d+)*/g) ?? [];
  const words = (t.toLowerCase().match(/\b[a-z]+\b/g) ?? [])
    .map((w) => NUMBER_WORDS[w])
    .filter((x): x is string => !!x);
  return [...digits, ...words].sort();
}

const URLISH =
  /\b(?:https?:\/\/|www\.)\S+|[\w.+-]+@[\w-]+\.[\w.]+|\b[\w-]+(?:\.[\w-]+)*\.(?:com|org|net|io|ai|dev|app|co|ts|js|json|md|py|sh|yml|yaml|txt|html|css)\b|(?:~|\.{1,2})?\/[\w.-]+(?:\/[\w.-]+)+/gi;

const NOT_NAMES = new Set([
  "i",
  "i'm",
  "i've",
  "i'll",
  "i'd",
  "ok",
  "okay",
  "yo",
  "bro",
  "am",
  "pm",
]);

const bare = (w: string) =>
  w
    .replace(/['’]s$/i, "")
    .replace(/^[^\p{L}\p{N}@~./]+|[^\p{L}\p{N}]+$/gu, "")
    .toLowerCase();

/**
 * Protected tokens: URLs / emails / files / paths, and names: capitalized
 * words that do not start a sentence, ALL-CAPS acronyms, and words that mix
 * letters with digits or code characters (v2, GPT-5, config_dev).
 */
export function protectedTokensOf(text: string): string[] {
  const out = new Set<string>();
  for (const u of text.match(URLISH) ?? []) out.add(u.replace(/[.,;:!?)]+$/, "").toLowerCase());
  const scrubbed = text.replace(URLISH, " ");
  const words = scrubbed.split(/\s+/).filter(Boolean);
  let sentenceStart = true;
  for (const raw of words) {
    const w = raw.replace(/^["'(\[]+|["')\],;:!?.]+$/g, "");
    const b = bare(w);
    if (b && !NOT_NAMES.has(b)) {
      const caps = /^\p{Lu}/u.test(w);
      const acronym = /^\p{Lu}{2,}\d*$/u.test(w);
      const codey = /\p{L}/u.test(w) && /[\d_]/.test(w);
      if ((caps && !sentenceStart) || acronym || codey) out.add(b);
    }
    sentenceStart = /[.!?…:]["')\]]*$/.test(raw);
  }
  return [...out];
}

const NEGATION =
  /\b(?:not|no|never|none|nothing|nobody|nowhere|neither|nor|cannot|without|nah|nope|ain'?t|\w+n['’]t)\b/gi;

export function negationsOf(text: string): number {
  // "no cap" (for real) is slang emphasis, not a negation.
  return (text.replace(/\bno cap\b/gi, "").match(NEGATION) ?? []).length;
}

const META =
  /\b(?:as an ai|language model|i can(?:no|['’])t (?:help|assist|do that|rewrite)|i'?m sorry,? but|here(?:['’]s| is) (?:the|a|your) (?:rewrit|version)|rewritten|original sentence|sure[,!] here)/i;

/** Words that carry an outcome (it failed / it broke) — the rewrite must keep one. */
const BAD_OUTCOME =
  /\b(?:fail\w*|error\w*|broke\w*|crash\w*|down|missing|denied|rejected|blocked|stuck|bug\w*|flop\w*|bust\w*|bomb\w*|tank\w*|mess\w* up|trash|cooked)\b/i;
const STOP = new Set(
  "the and that this with from have has had was were are been being your you our they them their there then than into onto about just also only very some more most what when where which while will would could should can did does done for not but all any its it's".split(
    " ",
  ),
);
const stem = (w: string) =>
  w
    .toLowerCase()
    .replace(/[^a-z]/g, "")
    .slice(0, 4);

/** Share of the original's content words (4+ letters) still in the rewrite (4-letter stems). */
export function contentCoverage(original: string, rewritten: string): number {
  const words = (s: string) =>
    (s.toLowerCase().match(/[a-z']{4,}/g) ?? []).filter((w) => !STOP.has(w)).map(stem);
  const o = [...new Set(words(original))];
  if (!o.length) return 1;
  const r = new Set(words(rewritten));
  return o.filter((w) => r.has(w)).length / o.length;
}

/** Opposite status words: a rewrite may not swap one side for the other. */
const ANTONYMS: Array<[RegExp, RegExp]> = [
  [
    /\b(?:start\w*|begin\w*|began|launch\w*)\b/i,
    /\b(?:finish\w*|done|complet\w*|end(?:ed|s)?|over)\b/i,
  ],
  [
    /\b(?:pass\w*|success\w*|succeed\w*|work(?:s|ed|ing)?|green)\b/i,
    /\b(?:fail\w*|broke\w*|red|flop\w*)\b/i,
  ],
  [/\bopen\w*\b/i, /\bclos\w*\b/i],
  [/\b(?:up|online|live)\b/i, /\b(?:down|offline)\b/i],
  [/\b(?:add\w*|creat\w*)\b/i, /\b(?:remov\w*|delet\w*)\b/i],
  [/\b(?:accept\w*|approv\w*)\b/i, /\b(?:reject\w*|declin\w*|denied|deny)\b/i],
  [/\bbefore\b/i, /\bafter\b/i],
  [
    /\b(?:more|increas\w*|higher|above|rais\w*)\b/i,
    /\b(?:less|fewer|decreas\w*|lower|below|drop\w*)\b/i,
  ],
  [/\b(?:enabl\w*|turn(?:ed)? on)\b/i, /\b(?:disabl\w*|turn(?:ed)? off)\b/i],
  [/\b(?:buy\w*|bought|long)\b/i, /\b(?:sell\w*|sold|short)\b/i],
  [/\b(?:win\w*|won|profit\w*|gain\w*)\b/i, /\b(?:los[se]\w*|lost)\b/i],
  [/\b(?:early|earlier)\b/i, /\b(?:late|later)\b/i],
  [/\b(?:yes|true)\b/i, /\bfalse\b/i],
];

export function antonymSwap(original: string, rewritten: string): boolean {
  for (const [a, b] of ANTONYMS) {
    if (a.test(original) && !b.test(original) && b.test(rewritten) && !a.test(rewritten))
      return true;
    if (b.test(original) && !a.test(original) && a.test(rewritten) && !b.test(rewritten))
      return true;
  }
  return false;
}

export type MeaningCheck = { ok: true } | { ok: false; reason: string };

/**
 * Does the rewrite keep the sentence's meaning? Numbers must match exactly,
 * every name / URL / file of the original must survive, negations may not be
 * lost (or appear out of nowhere), no new names, no meta talk or refusals,
 * no runaway or truncated output.
 */
export function checkMeaningPreserved(
  original: string,
  rewritten: string,
  allowed: string[] = [],
): MeaningCheck {
  const o = original.trim();
  const r = rewritten.trim();
  if (!r) return { ok: false, reason: "empty" };
  if (r.length > Math.max(o.length * 2.5, o.length + 120)) return { ok: false, reason: "too long" };
  if (r.length < Math.min(o.length * 0.35, 40)) return { ok: false, reason: "too short" };
  if (META.test(r) && !META.test(o)) return { ok: false, reason: "meta / refusal" };
  if (numbersOf(o).join(",") !== numbersOf(r).join(",")) return { ok: false, reason: "numbers" };
  const rTokens = new Set(protectedTokensOf(r));
  const rText = r.toLowerCase();
  for (const t of protectedTokensOf(o)) {
    if (!rTokens.has(t) && !rText.includes(t)) return { ok: false, reason: `name: ${t}` };
  }
  const oText = o.toLowerCase();
  const ok = new Set(allowed.flatMap((a) => a.toLowerCase().split(/\s+/).map(bare)));
  for (const t of rTokens) {
    if (!oText.includes(t) && !ok.has(t)) return { ok: false, reason: `added name: ${t}` };
  }
  const no = negationsOf(o);
  const nr = negationsOf(r);
  if (no === 0 ? nr > 0 : nr < no) return { ok: false, reason: "negation" };
  if (BAD_OUTCOME.test(o) && !BAD_OUTCOME.test(r) && nr === 0)
    return { ok: false, reason: "outcome" };
  if (antonymSwap(o, r)) return { ok: false, reason: "antonym" };
  // Who it is about: "your call" may not become "my call" (vocabulary like
  // "my bro" / the user's own vocabulary is address, not a pronoun, and is ignored here).
  let rCore = ` ${r.toLowerCase()} `;
  for (const a of allowed) if (a.trim()) rCore = rCore.split(a.toLowerCase()).join(" ");
  rCore = rCore.replace(/\bmy (?:bro|dude|man|g|guy|boy|homie|friend)\b/g, " ");
  const SECOND = /\b(?:you|your|yours|ya|y'all|u|yourself)\b/i;
  const FIRST = /\b(?:i|me|my|mine|we|our|us|myself)\b|\bi['’](?:m|ve|ll|d)\b/i;
  if (SECOND.test(o) && !SECOND.test(rCore)) return { ok: false, reason: "pronoun" };
  if (!FIRST.test(o) && FIRST.test(rCore)) return { ok: false, reason: "pronoun" };
  // A number keeps its unit ("4 minutes" may not become a bare "4").
  for (const m of o.matchAll(/\d+(?:[.,:]\d+)*\s+([a-z]{3,})/gi)) {
    const unit = m[1].toLowerCase();
    if (STOP.has(unit) || /^(?:and|but)$/.test(unit)) continue;
    if (!rText.includes(unit.slice(0, 3))) return { ok: false, reason: `unit: ${unit}` };
  }
  if (contentCoverage(o, r) < 0.5) return { ok: false, reason: "dropped content" };
  const sentences = r.split(/[.!?…]+(?:\s|$)/).filter((x) => x.trim()).length;
  if (sentences > 2) return { ok: false, reason: "too many sentences" };
  return { ok: true };
}

/** Clean a model's output: first paragraph, no labels / quotes / think blocks. */
export function cleanRewrite(out: string): string {
  return out
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/^\s*(?:rewritten(?: sentence)?|output|answer)\s*:\s*/i, "")
    .trim()
    .split(/\n\s*\n/)[0]
    .replace(/\s*\n\s*/g, " ")
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, "")
    .trim();
}

// ── one sentence ─────────────────────────────────────────────────────────────

export type RewriteSentenceFn = (
  messages: RewriteMessage[],
  opts: { signal: AbortSignal; temperature: number; maxTokens: number },
) => Promise<string>;

export type SentencePath = "rewritten" | "original";
export type SentenceResult = {
  original: string;
  text: string;
  path: SentencePath;
  /** Why the original was kept (timeout, error, meaning check). */
  reason?: string;
  /** The model's rejected rewrite (failed the meaning check), for the Test panel / logs. */
  candidate?: string;
  /** ms the rewrite took (or until the budget gave up). */
  ms: number;
};

const sleepAbort = (ms: number, signal: AbortSignal) =>
  new Promise<"timeout">((resolve) => {
    const t = setTimeout(() => resolve("timeout"), ms);
    signal.addEventListener("abort", () => clearTimeout(t), { once: true });
  });

/** Rewrite one sentence within `budgetMs`, or keep the original. Never throws. */
export async function rewriteSentence(
  sentence: string,
  p: VoicePersona,
  s: VoicePersonaRewriter,
  rewrite: RewriteSentenceFn,
  budgetMs: number,
  signal?: AbortSignal,
): Promise<SentenceResult> {
  const started = Date.now();
  const original = sentence.trim();
  const lead = /^\s*/.exec(sentence)?.[0] ?? "";
  const trail = /\s*$/.exec(sentence)?.[0] ?? "";
  const keep = (reason: string, candidate?: string): SentenceResult => ({
    original,
    text: applyPersonaFilter(sentence, p),
    path: "original",
    reason,
    ...(candidate ? { candidate } : {}),
    ms: Date.now() - started,
  });
  // Nothing to restyle (a bare "OK." or a lone number) — skip the model call.
  if (original.replace(/[^\p{L}]/gu, "").length < 3) return keep("too short to restyle");
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const call = rewrite(styleRewriteMessages(p, original, s.strength), {
      signal: ctrl.signal,
      temperature: 0.3 + (s.strength / 100) * 0.5,
      maxTokens: Math.min(120, Math.ceil(original.length / 3) + 16),
    }).then(
      (v) => ({ v }),
      (e: unknown) => ({ e }),
    );
    const res = await Promise.race([call, sleepAbort(budgetMs, ctrl.signal)]);
    if (res === "timeout") return keep(`timeout ${budgetMs}ms`);
    if ("e" in res)
      return keep(`error: ${String((res.e as Error)?.message ?? res.e).slice(0, 80)}`);
    const out = cleanRewrite(res.v);
    const allowed = [p.name, ...(p.vocabulary ?? []), ...p.catchphrases];
    const check = checkMeaningPreserved(original, out, allowed);
    if (!check.ok) return keep(`check: ${check.reason}`, out);
    const filtered = applyPersonaFilter(out, p);
    if (!filtered.trim()) return keep("check: empty after filter");
    return {
      original,
      text: `${lead}${filtered}${trail}`,
      path: "rewritten",
      ms: Date.now() - started,
    };
  } finally {
    ctrl.abort();
    signal?.removeEventListener("abort", onAbort);
  }
}

// ── the streaming pipeline ───────────────────────────────────────────────────

const SENTENCE = /[.!?…](?:["')\]]*)(?:\s|$)|\n/;

export type RewriteTurnStats = {
  mode: VoicePersonaRewriter["mode"];
  model?: string;
  sentences: SentenceResult[];
  /** ms from the first brain sentence being complete to its spoken (rewritten or original) form. */
  firstSentenceAddedMs: number | null;
};

/**
 * Streaming wrapper around a brain turn: push() the brain's deltas, every
 * complete sentence is rewritten right away (in parallel with the brain still
 * streaming) and emitted IN ORDER; flush() at the end waits for the tail.
 */
export function createStyleRewriteStream(params: {
  persona: VoicePersona;
  settings: VoicePersonaRewriter;
  rewrite: RewriteSentenceFn;
  emit: (text: string) => void;
  signal?: AbortSignal;
  log?: (line: string) => void;
}): { push: (t: string) => void; flush: () => Promise<RewriteTurnStats> } {
  const { persona, settings, rewrite, emit, signal } = params;
  const log = params.log ?? ((l: string) => console.log(l));
  let buf = "";
  let index = 0;
  let failures = 0;
  let first = true;
  let chain: Promise<void> = Promise.resolve();
  let firstAdded: number | null = null;
  const results: SentenceResult[] = [];
  const trip = new AbortController();
  signal?.addEventListener("abort", () => trip.abort(), { once: true });

  const queue = (sentence: string) => {
    if (!sentence.trim()) return;
    const i = index++;
    const readyAt = Date.now();
    const budget =
      i === 0 ? settings.budgetMs : Math.max(settings.budgetMs, LATER_SENTENCE_BUDGET_MS);
    // Starts NOW (while earlier sentences are still being spoken / rewritten).
    const skipped = (): SentenceResult => ({
      original: sentence.trim(),
      text: applyPersonaFilter(sentence, persona),
      path: "original",
      reason: "rewriter skipped (slow this turn)",
      ms: Date.now() - readyAt,
    });
    const job =
      failures >= MAX_TURN_FAILURES
        ? Promise.resolve(skipped())
        : rewriteSentence(sentence, persona, settings, rewrite, budget, trip.signal).then((r) => {
            if (trip.signal.aborted && r.path === "original" && r.reason?.startsWith("error"))
              return skipped();
            if (r.path === "original" && /^(?:timeout|error)/.test(r.reason ?? "")) {
              // Slow / down model: after MAX_TURN_FAILURES the rest of the
              // turn (including sentences already in flight) is spoken as is.
              if (++failures >= MAX_TURN_FAILURES) trip.abort();
            }
            return r;
          });
    chain = chain.then(async () => {
      const r = await job;
      results.push(r);
      if (i === 0) firstAdded = Date.now() - readyAt;
      log(
        `[voice-rewriter] persona=${persona.id} mode=${settings.mode} model=${settings.mode === "local" ? settings.model : "brain"} s${i + 1} path=${r.path} ms=${r.ms}${r.reason ? ` reason=${r.reason}` : ""}`,
      );
      const text = first ? r.text.replace(/^\s+/, "") : r.text;
      if (!text.trim()) return;
      emit(text);
      first = false;
    });
  };

  return {
    push(t: string) {
      if (!t) return;
      buf += t;
      for (;;) {
        const m = SENTENCE.exec(buf);
        if (!m) break;
        const end = m.index + m[0].length;
        queue(buf.slice(0, end));
        buf = buf.slice(end);
      }
    },
    async flush() {
      if (buf.trim()) queue(buf);
      buf = "";
      await chain;
      return {
        mode: settings.mode,
        ...(settings.mode === "local" ? { model: settings.model } : {}),
        sentences: results,
        firstSentenceAddedMs: firstAdded,
      };
    },
  };
}

/** Rewrite a whole (already finished) reply, e.g. for the Test button. */
export async function rewriteReply(
  text: string,
  persona: VoicePersona,
  settings: VoicePersonaRewriter,
  rewrite: RewriteSentenceFn,
  log?: (line: string) => void,
): Promise<RewriteTurnStats & { text: string; totalMs: number }> {
  const started = Date.now();
  let out = "";
  const stream = createStyleRewriteStream({
    persona,
    settings,
    rewrite,
    emit: (t) => (out += t),
    log,
  });
  stream.push(text);
  const stats = await stream.flush();
  return { ...stats, text: out.trim(), totalMs: Date.now() - started };
}

// ── last-turn stats (status chip) ────────────────────────────────────────────

export type RewriterLastStats = {
  personaId: string;
  at: number;
  mode: VoicePersonaRewriter["mode"];
  model?: string;
  firstSentenceAddedMs: number | null;
  rewritten: number;
  kept: number;
  reasons: string[];
};

const lastStats = new Map<string, RewriterLastStats>();

export function recordRewriterStats(personaId: string, s: RewriteTurnStats): RewriterLastStats {
  const row: RewriterLastStats = {
    personaId,
    at: Date.now(),
    mode: s.mode,
    ...(s.model ? { model: s.model } : {}),
    firstSentenceAddedMs: s.firstSentenceAddedMs,
    rewritten: s.sentences.filter((x) => x.path === "rewritten").length,
    kept: s.sentences.filter((x) => x.path === "original").length,
    reasons: s.sentences.map((x) => x.reason).filter((x): x is string => !!x),
  };
  lastStats.set(personaId, row);
  return row;
}

export function rewriterLastStats(personaId?: string): RewriterLastStats[] {
  const all = [...lastStats.values()];
  return personaId ? all.filter((x) => x.personaId === personaId) : all;
}

// ── local model backends ─────────────────────────────────────────────────────

export type LocalRewriterTarget = {
  kind: "ollama" | "openai";
  baseUrl: string;
  model: string;
  cpu: boolean;
};

const DEFAULT_OLLAMA = "http://127.0.0.1:11434";

/** Where the persona's local model lives (local-runtimes registry; Ollama default). */
export async function resolveLocalRewriterTarget(
  s: VoicePersonaRewriter,
): Promise<LocalRewriterTarget> {
  const model = s.model || DEFAULT_REWRITER_MODEL;
  const cpu = s.device === "cpu";
  const runtime = s.runtime || "ollama";
  try {
    const { getLocalRuntimeManager } = await import("../../../local-runtimes/runtime.js");
    const spec =
      getLocalRuntimeManager().spec(runtime) ??
      (runtime === "ollama"
        ? getLocalRuntimeManager()
            .specs()
            .find((x) => x.kind === "ollama")
        : undefined);
    if (spec) {
      const base = spec.baseUrl.replace(/\/+$/, "");
      return spec.kind === "ollama"
        ? { kind: "ollama", baseUrl: base.replace(/\/v1$/, ""), model, cpu }
        : { kind: "openai", baseUrl: /\/v1$/.test(base) ? base : `${base}/v1`, model, cpu };
    }
  } catch {
    /* registry unavailable (tests / side tools): Ollama default */
  }
  return { kind: "ollama", baseUrl: DEFAULT_OLLAMA, model, cpu };
}

const thinkingModels = new Map<string, boolean>();

async function ollamaThinks(t: LocalRewriterTarget, f: typeof fetch): Promise<boolean> {
  const key = `${t.baseUrl}|${t.model}`;
  const known = thinkingModels.get(key);
  if (known !== undefined) return known;
  try {
    const res = await f(`${t.baseUrl}/api/show`, {
      method: "POST",
      body: JSON.stringify({ model: t.model }),
      signal: AbortSignal.timeout(1500),
    });
    const caps = ((await res.json()) as { capabilities?: string[] }).capabilities ?? [];
    thinkingModels.set(key, caps.includes("thinking"));
  } catch {
    return false;
  }
  return thinkingModels.get(key) ?? false;
}

type LoadedModel = { vram: number; ctx?: number };
const loadedCache = new Map<string, { at: number; loaded: Map<string, LoadedModel> }>();

/** Models Ollama has loaded now (name → VRAM bytes + context), cached 5 s. */
async function ollamaLoaded(
  t: LocalRewriterTarget,
  f: typeof fetch,
): Promise<Map<string, LoadedModel>> {
  const hit = loadedCache.get(t.baseUrl);
  if (hit && Date.now() - hit.at < 5000) return hit.loaded;
  const loaded = new Map<string, LoadedModel>();
  try {
    const res = await f(`${t.baseUrl}/api/ps`, { signal: AbortSignal.timeout(1000) });
    const body = (await res.json()) as {
      models?: Array<{ name: string; size_vram?: number; context_length?: number }>;
    };
    for (const m of body.models ?? []) {
      loaded.set(m.name, { vram: m.size_vram ?? 0, ctx: m.context_length });
    }
  } catch {
    /* unknown: treat as not loaded */
  }
  loadedCache.set(t.baseUrl, { at: Date.now(), loaded });
  return loaded;
}

/** The context the rewriter loads its own model with. */
export const REWRITER_NUM_CTX = 2048;

/**
 * Load options for a request. Ollama reloads a model whenever the requested
 * load options differ from the loaded ones, so a model that is ALREADY loaded
 * (maybe shared with other agents) gets exactly its current context and
 * placement: the rewriter never makes Ollama reload it under everyone else.
 * Only an explicit CPU pick moves a GPU-loaded model.
 */
export async function ollamaOptions(
  t: LocalRewriterTarget,
  f: typeof fetch,
  extra: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const m = (await ollamaLoaded(t, f)).get(t.model);
  if (m) {
    // Same context as loaded; placement follows the persona's device pick
    // (a GPU <-> CPU switch is the one reload the user asked for).
    return { ...(m.ctx ? { num_ctx: m.ctx } : {}), ...(t.cpu ? { num_gpu: 0 } : {}), ...extra };
  }
  return { num_ctx: REWRITER_NUM_CTX, ...(t.cpu ? { num_gpu: 0 } : {}), ...extra };
}

/** The per-sentence rewrite call against a local model. */
export function localRewriteFn(t: LocalRewriterTarget, f: typeof fetch = fetch): RewriteSentenceFn {
  return async (messages, opts) => {
    if (t.kind === "ollama") {
      const think = await ollamaThinks(t, f);
      const res = await f(`${t.baseUrl}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: t.model,
          messages,
          stream: false,
          keep_alive: "30m",
          ...(think ? { think: false } : {}),
          options: await ollamaOptions(t, f, {
            temperature: opts.temperature,
            num_predict: opts.maxTokens,
          }),
        }),
        signal: opts.signal,
      });
      if (!res.ok) throw new Error(`ollama ${res.status}: ${(await res.text()).slice(0, 120)}`);
      const body = (await res.json()) as { message?: { content?: string } };
      return body.message?.content ?? "";
    }
    const res = await f(`${t.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: t.model,
        messages,
        stream: false,
        temperature: opts.temperature,
        max_tokens: opts.maxTokens,
      }),
      signal: opts.signal,
    });
    if (!res.ok) throw new Error(`local model ${res.status}`);
    const body = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return body.choices?.[0]?.message?.content ?? "";
  };
}

/** Load the local model ahead of the first reply (call warm-up). Best effort. */
export async function prewarmLocalRewriter(
  t: LocalRewriterTarget,
  f: typeof fetch = fetch,
): Promise<boolean> {
  if (t.kind !== "ollama") return false;
  try {
    const res = await f(`${t.baseUrl}/api/generate`, {
      method: "POST",
      body: JSON.stringify({
        model: t.model,
        prompt: "",
        keep_alive: "30m",
        options: await ollamaOptions(t, f),
      }),
      signal: AbortSignal.timeout(30_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** The fast voice brain as a per-sentence rewriter ("same brain" mode). */
export async function brainRewriteFn(agentId: string): Promise<RewriteSentenceFn> {
  const { defaultPersonaComplete } = await import("./persona-enforce.js");
  const complete = await defaultPersonaComplete(agentId);
  return async (messages, opts) => {
    const system = messages.find((m) => m.role === "system")?.content ?? "";
    const shots = messages
      .filter((m) => m.role !== "system")
      .slice(0, -1)
      .reduce<string[]>(
        (acc, m) => [...acc, `${m.role === "user" ? "Sentence" : "Rewrite"}: ${m.content}`],
        [],
      );
    const last = messages[messages.length - 1]?.content ?? "";
    return complete(
      [system, shots.length ? `Examples:\n${shots.join("\n")}` : ""].filter(Boolean).join("\n\n"),
      last,
      opts.signal,
    );
  };
}

/** The rewrite function for these settings. */
export async function rewriteFnFor(
  s: VoicePersonaRewriter,
  agentId: string,
): Promise<RewriteSentenceFn> {
  return s.mode === "brain"
    ? brainRewriteFn(agentId)
    : localRewriteFn(await resolveLocalRewriterTarget(s));
}

// ── local model discovery (Voice tab picker) ─────────────────────────────────

export type RewriterModelRow = {
  runtime: string;
  model: string;
  loaded: boolean;
  sizeMb?: number;
  params?: string;
  recommended: boolean;
};

/** Installed chat models (local-model discovery), smallest first. Embedding models are skipped. */
export async function listRewriterModels(): Promise<{
  models: RewriterModelRow[];
  runtimeUp: boolean;
  error?: string;
}> {
  try {
    const [{ getLocalRuntimeManager }, { listLocalModels }] = await Promise.all([
      import("../../../local-runtimes/runtime.js"),
      import("../../../local-runtimes/model-catalog.js"),
    ]);
    const rows = await listLocalModels(getLocalRuntimeManager());
    const models = rows
      .filter((r) => !(r.capabilities ?? []).includes("embedding") && !/embed/i.test(r.model))
      .map((r) => ({
        runtime: r.runtimeId,
        model: r.model,
        loaded: r.loaded,
        ...(r.memoryEstimateMb ? { sizeMb: r.memoryEstimateMb } : {}),
        recommended: r.model === DEFAULT_REWRITER_MODEL,
      }))
      .sort((a, b) => (a.sizeMb ?? 1e9) - (b.sizeMb ?? 1e9));
    return { models, runtimeUp: rows.length > 0 };
  } catch (err) {
    return { models: [], runtimeUp: false, error: String((err as Error)?.message ?? err) };
  }
}

/** Ollama: is it up, and which models are installed (sizes, params)? Fallback discovery. */
export async function ollamaInstalled(
  baseUrl = DEFAULT_OLLAMA,
  f: typeof fetch = fetch,
): Promise<{ up: boolean; models: RewriterModelRow[] }> {
  try {
    const [tags, ps] = await Promise.all([
      f(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(2000) }).then((r) => r.json()),
      f(`${baseUrl}/api/ps`, { signal: AbortSignal.timeout(2000) })
        .then((r) => r.json())
        .catch(() => ({ models: [] })),
    ]);
    const loaded = new Set(
      ((ps as { models?: Array<{ name: string }> }).models ?? []).map((m) => m.name),
    );
    type Tag = {
      name: string;
      size?: number;
      details?: { parameter_size?: string; family?: string };
      capabilities?: string[];
    };
    const models = ((tags as { models?: Tag[] }).models ?? [])
      .filter((m) => !/embed|bert/i.test(`${m.name} ${m.details?.family ?? ""}`))
      .map((m) => ({
        runtime: "ollama",
        model: m.name,
        loaded: loaded.has(m.name),
        ...(m.size ? { sizeMb: Math.round(m.size / 1e6) } : {}),
        ...(m.details?.parameter_size ? { params: m.details.parameter_size } : {}),
        recommended: m.name === DEFAULT_REWRITER_MODEL,
      }))
      .sort((a, b) => (a.sizeMb ?? 1e9) - (b.sizeMb ?? 1e9));
    return { up: true, models };
  } catch {
    return { up: false, models: [] };
  }
}

/** Is the config's GPU shared with Chatterbox TTS (so CPU may be the safer pick)? */
export function chatterboxOnGpu(cfg: InfinibotConfig | undefined): boolean {
  const native = (cfg?.voice as { native?: { tts?: string } } | undefined)?.native;
  const provider = (cfg?.messages?.tts as { provider?: string } | undefined)?.provider;
  return native?.tts === "chatterbox" || provider === "chatterbox";
}
