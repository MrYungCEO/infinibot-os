/**
 * Spoken acknowledgements on a live voice call — WHEN to say one and WHAT.
 *
 * The old path said "One moment, let me check." the instant any turn went to
 * the full agent, before every answer, whether the work took 300 ms or 30 s.
 * Callers heard the same six words in front of nearly every reply.
 *
 * Policy:
 *   - No tool / no hand-off  → never acknowledge: the answer itself is first.
 *   - Work in flight         → acknowledge only when nothing has been spoken
 *                              `ACK_DELAY_MS` after the work started. The ack
 *                              is spoken IN PARALLEL with the work (a timer,
 *                              never an awaited turn), so a fast tool answers
 *                              without any filler at all.
 *   - Varied                 → pools per intent, never the same phrase twice
 *                              in a row on a call, and the last few phrases of
 *                              the call are avoided.
 *   - Canned phrases banned  → a model-written ack that is the old canned line,
 *                              any stock filler (voice-update-composer.ts
 *                              BANNED_UPDATE_PHRASES), or a repeat of the
 *                              previous ack is replaced.
 */

import type { VoicePersonaTone } from "./persona/persona-types.js";
import { containsBannedPhrase } from "./voice-update-composer.js";

export const ACK_DELAY_MS = 700;

export type AckIntent = "lookup" | "action" | "status" | "delegate" | "generic";

/**
 * Spoken when a task is delegated (voice-delegate.ts). Never narrates a relay
 * ("handing that to the main agent"): the caller is talking to one assistant.
 */
export const DELEGATE_ACKS = [
  "Starting that in the background now.",
  "Kicking that off now; you'll hear each real step as it lands.",
  "Got it, that's starting now, and the call stays free meanwhile.",
];

const POOLS: Record<AckIntent, string[]> = {
  lookup: [
    "Sure, pulling that up.",
    "Okay, looking.",
    "Checking now.",
    "Let me see.",
    "Looking into it.",
  ],
  action: [
    "On it.",
    "Sure, doing that now.",
    "Okay, starting that.",
    "Got it, doing it now.",
    "Right away.",
  ],
  status: [
    "Pulling up where that's at.",
    "Checking its status.",
    "Looking at the run now.",
    "Opening the status.",
  ],
  delegate: DELEGATE_ACKS,
  generic: ["Sure.", "Okay.", "Got it.", "Mm-hm, checking.", "Alright."],
};

/** Old canned lines and near variants: never spoken as an acknowledgement. */
const BANNED = [
  /^one moment,? let me check\.?$/i,
  /^one moment\.?$/i,
  /^let me check\.?$/i,
  /^on it,? one moment\.?$/i,
  /^one moment,? checking\.?$/i,
];

/**
 * Persona-toned pools (the call's persona tone). Missing intents fall back to
 * POOLS. Shapes differ on purpose so consecutive acks never sound alike.
 */
const TONE_POOLS: Partial<Record<VoicePersonaTone, Partial<Record<AckIntent, string[]>>>> = {
  street: {
    action: ["Bet.", "Say less, on it.", "I got you.", "Aight, doing it now."],
    delegate: ["Bet, I got somebody on it.", "Say less, it's moving.", "On it, I'll hit you back."],
    lookup: ["Hold up, checking.", "Lemme see.", "Pulling it up."],
    generic: ["Bet.", "Aight.", "Say less."],
  },
  formal: {
    action: ["At once.", "Very good.", "Certainly, sir.", "Right away."],
    delegate: ["Very good, it is in hand.", "I shall see to it.", "Consider it under way."],
    lookup: ["Consulting the records.", "Allow me to check.", "Looking into it now."],
    generic: ["Very good.", "Of course.", "Indeed."],
  },
  hype: {
    action: ["Let's go!", "Love it, doing it!", "On it, let's move!"],
    delegate: ["Let's go, it's rolling!", "Boom, it's moving.", "Locked in, the run is live!"],
    lookup: ["Ooh, checking!", "Pulling it up!", "Let's see!"],
    generic: ["Let's go!", "Love it!", "Yes!"],
  },
  dry: {
    action: ["Thrilling. Doing it.", "As you wish.", "Fine, on it."],
    delegate: [
      "Delegated. The suspense begins.",
      "It's in motion. Try to stay calm.",
      "Handled, allegedly.",
    ],
    lookup: ["Consulting the oracle.", "Let me dig.", "Checking, riveting stuff."],
    generic: ["Sure.", "Naturally.", "Fine."],
  },
  warm: {
    action: ["Of course, doing that now.", "Happy to, on it.", "You got it."],
    delegate: [
      "I've got it from here.",
      "That's in good hands now.",
      "On it, and you'll hear each real step.",
    ],
    generic: ["Of course.", "Sure thing.", "Mm-hm."],
  },
  calm: {
    action: ["Copy.", "Executing.", "Understood."],
    delegate: [
      "Copy, it's assigned.",
      "Underway, next update on progress.",
      "Assigned and running.",
    ],
    lookup: ["Checking.", "Pulling status.", "Stand by."],
    generic: ["Copy.", "Understood.", "Roger."],
  },
  funny: {
    action: ["Sidekick mode, engaged.", "Consider it done-ish.", "On it like a bonnet."],
    delegate: ["Releasing the robots.", "Sending in the nerds.", "It's cooking, I'll report back."],
    lookup: ["Detective hat on.", "Snooping now.", "Let me rummage."],
    generic: ["Ooh, okay.", "Gotcha.", "Ha, sure."],
  },
  exec: {
    action: ["Handling it now.", "Executing.", "Moving on it."],
    delegate: [
      "Assigned, I'll report on outcome.",
      "It's owned and moving.",
      "In flight, ETA soon.",
    ],
    lookup: ["Pulling the numbers.", "Checking the facts.", "Quick read coming."],
    generic: ["Noted.", "Understood.", "Fine."],
  },
};

/** The first two words of an ack ("done i"), to avoid the same opener twice. */
function openerOf(s: string): string {
  return norm(s).split(" ").slice(0, 2).join(" ");
}

const MAX_CALLS = 500;
const RECENT = 3;
const recentByCall = new Map<string, string[]>();

function norm(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N} ]/gu, "")
    .replace(/\s+/g, " ");
}

export function isBannedAck(text: string): boolean {
  const t = text.trim();
  return !t || BANNED.some((re) => re.test(t)) || containsBannedPhrase(t);
}

/** Intent of the request, from the tools the model picked (or the utterance). */
export function ackIntentFor(toolNames: string[] = [], utterance = ""): AckIntent {
  const names = toolNames.map((n) => n.toLowerCase());
  if (names.some((n) => /spawn|coder|goal_run|queue_run|research|workflow/.test(n)))
    return "delegate";
  if (
    names.some((n) => /send|message|telegram|gmail|email|cron|schedul|remind|create|update/.test(n))
  )
    return "action";
  if (names.some((n) => /subagents|sessions_list|status|events|wait/.test(n))) return "status";
  if (names.length) return "lookup";
  const u = utterance.toLowerCase();
  if (
    /\b(send|make|create|spawn|start|launch|remind|schedule|book|write|deploy|build|fix)\b/.test(u)
  )
    return "action";
  if (/\b(status|progress|done|finished|working on|update)\b/.test(u)) return "status";
  if (/\b(check|find|look|search|what|who|when|where|how many)\b/.test(u)) return "lookup";
  return "generic";
}

/**
 * The acknowledgement to speak for this call: the model's own words when they
 * are fresh and not canned, else the next unused phrase of the intent's pool.
 */
export function pickAck(
  callKey: string,
  intent: AckIntent,
  modelAck?: string,
  tone?: VoicePersonaTone,
): string {
  const recent = recentByCall.get(callKey) ?? [];
  const recentNorm = new Set(recent.map(norm));
  const lastOpener = recent.length ? openerOf(recent[recent.length - 1]) : "";
  let choice: string | undefined;
  const candidate = modelAck?.trim();
  if (
    candidate &&
    candidate.length <= 80 &&
    !isBannedAck(candidate) &&
    !recentNorm.has(norm(candidate)) &&
    // Same opener as the last ack ("Done, I started..." twice): use the pool.
    openerOf(candidate) !== lastOpener
  ) {
    choice = candidate;
  }
  if (!choice) {
    const pool = (tone && TONE_POOLS[tone]?.[intent]) || POOLS[intent] || POOLS.generic;
    const offset = recent.length % pool.length;
    for (let i = 0; i < pool.length; i++) {
      const p = pool[(offset + i) % pool.length];
      if (!isBannedAck(p) && !recentNorm.has(norm(p)) && openerOf(p) !== lastOpener) {
        choice = p;
        break;
      }
    }
    choice ??= pool[(offset + 1) % pool.length];
  }
  const next = [...recent, choice].slice(-RECENT);
  recentByCall.delete(callKey);
  recentByCall.set(callKey, next);
  if (recentByCall.size > MAX_CALLS) recentByCall.delete(recentByCall.keys().next().value!);
  return /[.!?…]$/.test(choice) ? choice : `${choice}.`;
}

export function clearAcksForTests(): void {
  recentByCall.clear();
}

/**
 * Speak `phrase()` after `delayMs` unless something was spoken first.
 * Returns a cancel function; never blocks the work it covers.
 */
export function scheduleAck(opts: {
  delayMs?: number;
  spoken: () => boolean;
  speak: (text: string) => void;
  phrase: () => string;
}): { cancel: () => void; fired: () => boolean } {
  let fired = false;
  const timer = setTimeout(() => {
    if (opts.spoken()) return;
    fired = true;
    opts.speak(opts.phrase());
  }, opts.delayMs ?? ACK_DELAY_MS);
  return {
    cancel: () => clearTimeout(timer),
    fired: () => fired,
  };
}
