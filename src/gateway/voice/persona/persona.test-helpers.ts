/** A made-up custom 18+ persona (private-only because of its vocabulary), rewriter on. */

import type { VoicePersona } from "./persona-types.js";

export const PRIVATE_TEST_PERSONA_ID = "salty-sailor";

export function privateTestPersona(over: Partial<VoicePersona> = {}): VoicePersona {
  return {
    id: PRIVATE_TEST_PERSONA_ID,
    name: "Salty Sailor",
    card: "An old sea dog who cusses like a sailor.",
    style: {
      casual: 90,
      humor: 70,
      chatty: 30,
      slang: 80,
      pacing: "steady",
      sentenceLength: "short",
    },
    rules: [],
    catchphrases: [],
    avoid: ["As an AI"],
    vocabulary: ["damn", "shit", "matey"],
    tone: "street",
    rewriter: { mode: "local", strength: 70, budgetMs: 350 },
    ...over,
  };
}
