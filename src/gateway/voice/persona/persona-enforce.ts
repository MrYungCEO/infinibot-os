/**
 * Persona post-check: keep brains that ignore style rules on the persona.
 *
 *   "filter" (default) — deterministic, per sentence, no model call: drops the
 *                        persona's "never say" phrases, markdown and emoji.
 *                        Costs nothing measurable (TTS waits for a sentence
 *                        end anyway).
 *   "llm"              — after the reply is complete, one short rewrite by the
 *                        fast voice model into the persona's wording. Adds a
 *                        model round trip, so it is opt-in.
 *   "off"              — speak the brain's words as they come.
 */

import type { ResolvedVoicePersona, VoicePersona } from "./persona-types.js";
import { describePersonaStyle } from "./persona-resolve.js";

const EMOJI = /[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu;
const MARKDOWN = /(\*\*|__|`+|^#{1,6}\s+|^\s*[-*•]\s+|^\s*>\s+)/gm;
const SENTENCE = /[.!?…](?:["')\]]*)(?:\s|$)|\n/;

/** Never spoken by any persona, whatever the brain says (the -er slur). */
const HARD_BLOCK = /(^|[^\p{L}\p{N}])nigg(?:er|ah?r)s?[,;:!]?(?=$|[^\p{L}\p{N}])/giu;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** One piece of spoken text with the persona's hard rules applied. */
export function applyPersonaFilter(text: string, persona: VoicePersona | undefined): string {
  if (!text) return text;
  let out = text.replace(EMOJI, "").replace(MARKDOWN, "").replace(HARD_BLOCK, "$1");
  for (const phrase of persona?.avoid ?? []) {
    const p = phrase.trim();
    if (!p) continue;
    // Phrase plus the punctuation / comma that hung off it.
    const re = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(p)}[,;:!]?(?=$|[^\\p{L}\\p{N}])`, "giu");
    out = out.replace(re, "$1");
  }
  // Tidy what the removals left behind, keep leading/trailing whitespace
  // (streamed pieces are concatenated by the caller).
  const lead = /^\s*/.exec(text)?.[0] ?? "";
  const trail = /\s*$/.exec(text)?.[0] ?? "";
  let core = out
    .trim()
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([,.!?;:])/g, "$1")
    .replace(/^[,;:]\s*/, "");
  if (core && /^[a-z]/.test(core) && /^[A-Z]/.test(text.trim())) {
    core = core[0].toUpperCase() + core.slice(1);
  }
  return core ? `${lead}${core}${trail}` : "";
}

/**
 * Streaming wrapper: buffers to sentence ends so a phrase split across
 * deltas is still caught, then emits the filtered sentence.
 */
export function createPersonaSpeechFilter(
  persona: VoicePersona | undefined,
  emit: (text: string) => void,
): { push: (t: string) => void; flush: () => void } {
  let buf = "";
  let first = true;
  const out = (s: string) => {
    const f = applyPersonaFilter(s, persona);
    if (!f.trim()) return;
    emit(first ? f.replace(/^\s+/, "") : f);
    first = false;
  };
  return {
    push(t: string) {
      if (!t) return;
      buf += t;
      for (;;) {
        const m = SENTENCE.exec(buf);
        if (!m) break;
        const end = m.index + m[0].length;
        out(buf.slice(0, end));
        buf = buf.slice(end);
      }
    },
    flush() {
      if (buf) out(buf);
      buf = "";
    },
  };
}

export type PersonaRewriteComplete = (
  system: string,
  user: string,
  signal?: AbortSignal,
) => Promise<string>;

/** System prompt of the opt-in LLM rewrite pass. */
export function personaRewritePrompt(persona: VoicePersona): string {
  return [
    `Rewrite the assistant's spoken reply in the voice of this character: ${persona.name}.`,
    persona.card ? `Character: ${persona.card}` : "",
    ...describePersonaStyle(persona),
    ...persona.rules.map((r) => `- ${r}`),
    persona.avoid.length ? `Never say: ${persona.avoid.join(", ")}.` : "",
    "Keep EVERY fact, number, name and decision exactly the same. Do not add information, offers or questions that were not there.",
    "Never add passwords, keys or tokens. Keep any refusal or safety warning intact.",
    "Output only the rewritten reply: one to three short spoken sentences, plain text, no markdown, no emoji, no quotes around it.",
  ]
    .filter(Boolean)
    .join("\n");
}

/** The LLM rewrite pass; returns the original on any failure or a suspicious result. */
export async function rewriteInPersona(
  text: string,
  r: ResolvedVoicePersona,
  complete: PersonaRewriteComplete,
  opts: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<string> {
  const original = text.trim();
  if (!original) return text;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 4000);
  const onAbort = () => ctrl.abort();
  opts.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const out = (await complete(personaRewritePrompt(r.persona), original, ctrl.signal)).trim();
    // Guard: an empty, runaway or number-losing rewrite keeps the original.
    if (!out || out.length > Math.max(400, original.length * 2.5)) return original;
    const nums = (s: string) => (s.match(/\d+(?:[.,]\d+)?/g) ?? []).sort().join(",");
    if (nums(out) !== nums(original)) return original;
    return applyPersonaFilter(out, r.persona);
  } catch {
    return original;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onAbort);
  }
}

/** The fast voice model as a one-shot completion (rewrite pass, AI drafting). */
export async function defaultPersonaComplete(agentId: string): Promise<PersonaRewriteComplete> {
  const [{ resolveFastVoiceModel }, { completeSimpleLocalAware }] = await Promise.all([
    import("../voice-fast-turn.js"),
    import("../../../local-runtimes/local-complete.js"),
  ]);
  const handle = await resolveFastVoiceModel({ agentId } as Parameters<
    typeof resolveFastVoiceModel
  >[0]);
  return async (system, user, signal) => {
    const res = await completeSimpleLocalAware(
      handle.model,
      {
        systemPrompt: system,
        messages: [{ role: "user", content: user, timestamp: Date.now() }],
      },
      {
        apiKey: handle.apiKey,
        maxTokens: 900,
        temperature: 0.4,
        signal,
        ...(handle.model.reasoning ? { reasoning: "minimal" as const } : {}),
      },
    );
    return res.content
      .map((c) => (c.type === "text" ? c.text : ""))
      .join("")
      .trim();
  };
}
