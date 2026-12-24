/**
 * Variety of short spoken replies on a voice call.
 *
 * The problem: quick status replies came out as the same shape every turn
 * ("Done, I started a coder on X." / "Done, I started ..."), whatever the
 * persona. Three fixes, shared by every brain:
 *
 *   1. A standing rule in the voice prompt (VARIETY_RULE): never open two
 *      replies in a row with the same words or the same sentence shape.
 *   2. Persona-aware examples (statusExamplesFor): how THIS character says
 *      "I started it" / "it's done" in a few different shapes, so the
 *      personality shows even in one-line replies.
 *   3. A per-call memory of the openers the caller just heard
 *      (recordVoiceReply / varietyTurnNote): the next turn is told which
 *      openers to avoid, and a reply that still repeats a stock filler
 *      opener ("Done,", "Okay,", "Alright,") has it trimmed (trimRepeatedOpener).
 */

import type { VoicePersonaTone } from "./persona/persona-types.js";

export const VARIETY_RULE =
  "Vary how you talk: never open two replies in a row with the same word or phrase, and never reuse a sentence shape (for example not 'Done, I started ...' every time). Short status replies and confirmations still sound like you, in fresh words each time.";

/** A few ways each tone says "started it" / "it's done" / "status" (shapes differ on purpose). */
const STATUS_EXAMPLES: Record<VoicePersonaTone, string[]> = {
  neutral: [
    "A coder has the login bug now; I'll tell you when it lands.",
    "That's running in the background, first update in a minute.",
    "Finished: the build passed and both tests are green.",
  ],
  street: [
    "Bet, I got a coder on that login bug.",
    "Say less, it's running. I'll hit you when it's done.",
    "We good: build passed, tests green.",
  ],
  formal: [
    "Very good, a coder is attending to the login fault now.",
    "It is under way, sir; I shall report when it completes.",
    "Complete, and the build passed without incident.",
  ],
  hype: [
    "Let's go, a coder is already ripping into that bug!",
    "It's rolling, and it's moving fast.",
    "Boom, build passed, tests green, we're winning!",
  ],
  dry: [
    "A coder is now heroically battling the login bug.",
    "It's running. Try to contain your excitement.",
    "Against all odds, the build passed.",
  ],
  warm: [
    "I've got a coder looking after that bug for you.",
    "That's underway, nothing for you to do yet.",
    "Good news, it's finished and everything passed.",
  ],
  calm: [
    "Coder assigned to the login bug. Next update on progress.",
    "Running now, no action needed.",
    "Complete. Build green, two tests passed.",
  ],
  funny: [
    "Dispatching a coder to fight the login gremlin.",
    "The robots are working; I'm supervising with snacks.",
    "Plot twist: it actually worked. Build passed.",
  ],
  exec: [
    "Coder assigned to the login bug, ETA ten minutes.",
    "In flight, on track, no blockers.",
    "Shipped: build green, tests passed.",
  ],
};

export function statusExamplesFor(tone: VoicePersonaTone | undefined): string[] {
  return STATUS_EXAMPLES[tone ?? "neutral"] ?? STATUS_EXAMPLES.neutral;
}

/** The persona prompt lines for short replies (examples + the variety rule). */
export function personaVarietyLines(tone: VoicePersonaTone | undefined): string[] {
  return [
    `Short replies and status lines in this voice (examples of shape and tone only, never repeat one word for word): ${statusExamplesFor(
      tone,
    )
      .map((x) => `"${x}"`)
      .join(" / ")}.`,
  ];
}

// ── per-call opener memory ───────────────────────────────────────────────────

const MAX_CALLS = 500;
const KEEP = 4;
const recentByCall = new Map<string, string[]>();

/** The first two or three words of a reply, lowercased ("done i started"). */
export function replyOpener(text: string): string {
  const words = (
    text
      .trim()
      .toLowerCase()
      .match(/[a-z0-9']+/g) ?? []
  ).slice(0, 3);
  // Two words when the second is short filler (done, i / okay so), else three.
  return words.slice(0, words.length >= 3 && words[1].length <= 2 ? 3 : 2).join(" ");
}

/** The sentence shape of a reply's first clause ("done, i started" → "done|started"). */
function shapeOf(text: string): string {
  const w = (
    text
      .trim()
      .toLowerCase()
      .match(/[a-z']+/g) ?? []
  ).filter((x) => !/^(?:i|i've|i'm|we|we've|a|the|it|it's|is|has|have)$/.test(x));
  return w.slice(0, 2).join("|");
}

export function recordVoiceReply(callKey: string, text: string): void {
  const t = text.trim();
  if (!callKey || !t) return;
  const list = recentByCall.get(callKey) ?? [];
  list.push(t.slice(0, 160));
  while (list.length > KEEP) list.shift();
  recentByCall.delete(callKey);
  recentByCall.set(callKey, list);
  if (recentByCall.size > MAX_CALLS) recentByCall.delete(recentByCall.keys().next().value!);
}

export function recentVoiceReplies(callKey: string): string[] {
  return [...(recentByCall.get(callKey) ?? [])];
}

export function clearVoiceRepliesForTests(): void {
  recentByCall.clear();
}

/**
 * The turn's variety reminder: which openers the caller just heard (from this
 * call's memory and the history the provider sent). "" when nothing to avoid.
 */
export function varietyTurnNote(
  callKey: string,
  history?: Array<{ role: string; content: string }>,
): string {
  const fromHistory = (history ?? [])
    .filter((m) => m.role === "assistant" && m.content.trim())
    .slice(-3)
    .map((m) => m.content);
  const all = [...fromHistory, ...recentVoiceReplies(callKey)];
  const openers: string[] = [];
  for (const t of all.slice(-4).reverse()) {
    const o = replyOpener(t);
    if (o && !openers.includes(o)) openers.push(o);
    if (openers.length >= 3) break;
  }
  if (!openers.length) return "";
  return `[Variety: your last replies opened with ${openers
    .map((o) => `"${o}"`)
    .join(", ")}. Open this one differently, with a different sentence shape.]`;
}

/** Stock filler openers that may be trimmed when they repeat. */
const FILLER_OPENER =
  /^\s*(?:done|okay|ok|alright|all right|got it|sure|so|right|yep|yes|great|perfect|cool)\s*[,.!:;-]+\s*/i;

/**
 * Trim a filler opener ("Done, ") that the previous reply on this call also
 * started with, so the caller never hears the same opener twice in a row.
 * Only strips a filler word followed by punctuation, and only when more text
 * follows. Returns the text unchanged otherwise.
 */
export function trimRepeatedOpener(text: string, previous: string | undefined): string {
  if (!previous) return text;
  const m = text.match(FILLER_OPENER);
  if (!m) return text;
  const prevM = previous.match(FILLER_OPENER);
  const sameFiller =
    prevM &&
    m[0]
      .replace(/[^a-z ]/gi, "")
      .trim()
      .toLowerCase() ===
      prevM[0]
        .replace(/[^a-z ]/gi, "")
        .trim()
        .toLowerCase();
  const sameShape = shapeOf(text) && shapeOf(text) === shapeOf(previous);
  if (!sameFiller && !sameShape) return text;
  const rest = text.slice(m[0].length);
  if (!rest.trim()) return text;
  return rest[0].toUpperCase() + rest.slice(1);
}

/**
 * A streaming wrapper: buffers the first few characters of a reply so a
 * repeated filler opener can be trimmed before TTS speaks it, then passes
 * everything straight through.
 */
export function createOpenerGuard(previous: string | undefined, out: (t: string) => void) {
  let buf = "";
  let open = !previous;
  const release = () => {
    open = true;
    if (buf) out(trimRepeatedOpener(buf, previous));
    buf = "";
  };
  return {
    push(t: string) {
      if (!t) return;
      if (open) return out(t);
      buf += t;
      // Enough to see "Alright, so" / "Done, I started": a word, punctuation and more.
      if (buf.length >= 18 || /[,.!:;-]\s+\S{2,}/.test(buf)) release();
    },
    flush() {
      if (!open) release();
    },
  };
}
