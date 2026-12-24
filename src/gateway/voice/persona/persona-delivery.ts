/**
 * Persona delivery: the "Energy: loud" tone preset.
 *
 * A persona with `delivery: "loud"` gets
 *   - wording: max energy, fast punchy short lines (the persona prompt block);
 *   - TTS: the loudest settings we allow. Speech speed at least
 *     LOUD_DELIVERY.minSpeed, and for Chatterbox the most intense expression
 *     we allow (exaggeration 1.0, cfg weight 0.3 = faster, punchier pacing).
 *     Above exaggeration 1 Chatterbox gets unstable and starts to garble words,
 *     so 1.0 is the cap. Kokoro and cloud voices have no loudness knob: they
 *     get the speed. Playback volume is the caller's own device / app volume
 *     (already 100% by default) and is never raised past it.
 *
 * The same tone preset table drives the editor's preset chips (UI mirrors it
 * in voice-persona-library-model.ts; a test keeps the two in sync).
 */

import type { VoicePersona, VoicePersonaStyle } from "./persona-types.js";

export const LOUD_DELIVERY = {
  /** Minimum speech speed for a loud persona (1 = normal). */
  minSpeed: 1.2,
  /** Chatterbox expression intensity (0–2; above 1 garbles, so 1 is our max). */
  chatterboxExaggeration: 1,
  /** Chatterbox CFG weight (lower = faster, punchier pacing). */
  chatterboxCfgWeight: 0.3,
} as const;

export type PersonaDeliveryTts = {
  loud: boolean;
  /** Speech speed to use (undefined = the persona's / request's own). */
  speed?: number;
  /** Chatterbox overrides (undefined = the configured values). */
  exaggeration?: number;
  cfgWeight?: number;
};

/** TTS settings a persona's delivery asks for. */
export function personaDeliveryTts(
  p: Pick<VoicePersona, "delivery" | "speechSpeed"> | null | undefined,
  requestSpeed?: number,
): PersonaDeliveryTts {
  if (p?.delivery !== "loud") return { loud: false };
  const base = requestSpeed ?? p.speechSpeed ?? 1;
  return {
    loud: true,
    speed: Math.min(2, Math.max(LOUD_DELIVERY.minSpeed, base)),
    exaggeration: LOUD_DELIVERY.chatterboxExaggeration,
    cfgWeight: LOUD_DELIVERY.chatterboxCfgWeight,
  };
}

/** The prompt line for a loud persona ("" otherwise). */
export function deliveryPromptLine(p: Pick<VoicePersona, "delivery">): string {
  return p.delivery === "loud"
    ? "Delivery: LOUD. Maximum energy every reply: fast, punchy, short lines that hit hard, exclamation energy, lead with the strongest word. Never shout in capitals; the voice itself is set loud and fast."
    : "";
}

/** One-click tone presets in the editor ("Energy: loud" and friends). */
export type VoiceTonePreset = {
  id: "mellow" | "balanced" | "lively" | "loud";
  label: string;
  hint: string;
  style: Partial<VoicePersonaStyle>;
  speechSpeed: number;
  delivery: "normal" | "loud";
};

export const VOICE_TONE_PRESETS: VoiceTonePreset[] = [
  {
    id: "mellow",
    label: "Energy: mellow",
    hint: "Low-key, slower, relaxed lines.",
    style: { energy: 15, pacing: "slow" },
    speechSpeed: 0.95,
    delivery: "normal",
  },
  {
    id: "balanced",
    label: "Energy: balanced",
    hint: "Even energy, steady pace.",
    style: { energy: 50, pacing: "steady" },
    speechSpeed: 1,
    delivery: "normal",
  },
  {
    id: "lively",
    label: "Energy: lively",
    hint: "Upbeat and quick.",
    style: { energy: 75, pacing: "quick" },
    speechSpeed: 1.1,
    delivery: "normal",
  },
  {
    id: "loud",
    label: "Energy: loud",
    hint: "Max energy, fast punchy delivery, loudest voice settings allowed.",
    style: { energy: 100, pacing: "quick", sentenceLength: "short", chatty: 20 },
    speechSpeed: LOUD_DELIVERY.minSpeed,
    delivery: "loud",
  },
];

/** A persona with a tone preset applied (other fields untouched). */
export function applyVoiceTonePreset<P extends Pick<VoicePersona, "style">>(
  p: P,
  id: VoiceTonePreset["id"],
): P & { speechSpeed: number; delivery?: "loud" } {
  const t = VOICE_TONE_PRESETS.find((x) => x.id === id);
  if (!t) throw new Error(`unknown tone preset "${id}"`);
  const { delivery: _d, ...rest } = p as P & { delivery?: string };
  return {
    ...(rest as P),
    style: { ...p.style, ...t.style },
    speechSpeed: t.speechSpeed,
    ...(t.delivery === "loud" ? { delivery: "loud" as const } : {}),
  };
}
