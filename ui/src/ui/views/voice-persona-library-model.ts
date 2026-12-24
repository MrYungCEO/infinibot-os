/**
 * Pure model of the Voice page persona library (<voice-persona-library>):
 * the RPC shapes, search, and the tone-slider mapping (formality and brevity
 * are shown as the inverse of the stored casual / chatty values).
 */

export type Style = {
  casual: number;
  humor: number;
  chatty: number;
  slang: number;
  pacing: "slow" | "steady" | "quick";
  sentenceLength: "short" | "medium";
  warmth?: number;
  energy?: number;
};
export type Binding = { engine: string; voice?: string; speed?: number };
export type LibPersona = {
  id: string;
  name: string;
  presetId?: string;
  card: string;
  icon?: string;
  prompt?: string;
  speakingStyle?: string;
  speechSpeed?: number;
  /** "loud" = the Energy: loud tone preset (max energy, loudest TTS settings). */
  delivery?: "normal" | "loud";
  style: Style;
  rules: string[];
  catchphrases: string[];
  avoid: string[];
  /** Words / phrases the character may use (the user's own list). */
  vocabulary?: string[];
  /** Local style rewriter (18+ / private personas only). */
  rewriter?: import("./voice-persona-rewriter.js").RewriterSettings;
  greeting?: string;
  signOff?: string;
  language?: string;
  accent?: string;
  tone: string;
  voiceMode?: "user" | "custom";
  tts?: Binding & { fallback?: Binding };
  suggestedTts?: Binding & { fallback?: Binding };
};
export type LibEntry = {
  id: string;
  kind: "builtin" | "custom" | "agent";
  persona: LibPersona;
  blurb?: string;
  sample: string;
  modified?: boolean;
  ownerAgentId?: string;
  ownerAgentName?: string;
  activeFor: string[];
  channels: string[];
  isDefault: boolean;
  /** 18+ / private-only: the owner's private calls and app chat only. */
  privateOnly?: boolean;
};
export type LibAgent = {
  agentId: string;
  agentName: string;
  activePersonaId: string | null;
  source: "config" | "suggested" | "none";
  enabled: boolean;
  personaIds: string[];
};
export type LibraryView = {
  entries: LibEntry[];
  defaultPersonaId: string | null;
  channelDefaults: Record<string, string>;
  channels: Array<{ id: string; label: string }>;
  agents: LibAgent[];
  userVoice?: { label: string };
  voices?: { chatterbox: { ok: boolean; voices: string[] }; kokoro: Array<{ id: string; name: string }> };
};
export type Filter = "all" | "builtin" | "custom" | "agent";

/** Search haystack for one entry (exported for tests). */
export function entryMatches(e: LibEntry, q: string, filter: Filter): boolean {
  if (filter !== "all" && e.kind !== filter) return false;
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  const p = e.persona;
  return [p.name, p.card, p.prompt, p.speakingStyle, p.tone, e.blurb, e.ownerAgentName, ...p.catchphrases]
    .filter(Boolean)
    .join(" ")
    .toLowerCase()
    .includes(needle);
}

/** Tone sliders the editor shows, as the stored fields (formality / brevity are inverses). */
export const SLIDERS: Array<{ key: "warmth" | "energy" | "formality" | "humor" | "brevity" | "slang"; label: string; lo: string; hi: string }> = [
  { key: "warmth", label: "Warmth", lo: "Cool", hi: "Very warm" },
  { key: "energy", label: "Energy", lo: "Mellow", hi: "High energy" },
  { key: "formality", label: "Formality", lo: "Casual", hi: "Formal" },
  { key: "humor", label: "Humor", lo: "Serious", hi: "Funny" },
  { key: "brevity", label: "Brevity", lo: "Chatty", hi: "Brief" },
  { key: "slang", label: "Vernacular", lo: "None", hi: "Heavy" },
];
export function sliderValue(s: Style, key: (typeof SLIDERS)[number]["key"]): number {
  if (key === "formality") return 100 - s.casual;
  if (key === "brevity") return 100 - s.chatty;
  if (key === "warmth") return s.warmth ?? 50;
  if (key === "energy") return s.energy ?? 50;
  return s[key];
}
export function withSlider(s: Style, key: (typeof SLIDERS)[number]["key"], v: number): Style {
  if (key === "formality") return { ...s, casual: 100 - v };
  if (key === "brevity") return { ...s, chatty: 100 - v };
  return { ...s, [key]: v };
}


/**
 * One-click tone presets ("Energy: loud" and friends). Mirrors
 * VOICE_TONE_PRESETS in src/gateway/voice/persona/persona-delivery.ts (a test
 * keeps the two identical).
 */
export type TonePresetId = "mellow" | "balanced" | "lively" | "loud";
export const TONE_PRESETS: Array<{
  id: TonePresetId;
  label: string;
  hint: string;
  style: Partial<Style>;
  speechSpeed: number;
  delivery: "normal" | "loud";
}> = [
  { id: "mellow", label: "Energy: mellow", hint: "Low-key, slower, relaxed lines.", style: { energy: 15, pacing: "slow" }, speechSpeed: 0.95, delivery: "normal" },
  { id: "balanced", label: "Energy: balanced", hint: "Even energy, steady pace.", style: { energy: 50, pacing: "steady" }, speechSpeed: 1, delivery: "normal" },
  { id: "lively", label: "Energy: lively", hint: "Upbeat and quick.", style: { energy: 75, pacing: "quick" }, speechSpeed: 1.1, delivery: "normal" },
  {
    id: "loud",
    label: "Energy: loud",
    hint: "Max energy, fast punchy delivery, loudest voice settings allowed.",
    style: { energy: 100, pacing: "quick", sentenceLength: "short", chatty: 20 },
    speechSpeed: 1.2,
    delivery: "loud",
  },
];

/** The persona with a tone preset applied (everything else untouched). */
export function applyTonePreset(p: LibPersona, id: TonePresetId): LibPersona {
  const t = TONE_PRESETS.find((x) => x.id === id);
  if (!t) return p;
  const { delivery: _d, ...rest } = p;
  return { ...rest, style: { ...p.style, ...t.style }, speechSpeed: t.speechSpeed, ...(t.delivery === "loud" ? { delivery: "loud" as const } : {}) };
}

/** Which tone preset the persona matches right now (null = custom mix). */
export function activeTonePreset(p: LibPersona): TonePresetId | null {
  for (const t of TONE_PRESETS) {
    const styleOk = Object.entries(t.style).every(([k, v]) => (p.style as Record<string, unknown>)[k] === v);
    const loud = p.delivery === "loud";
    if (styleOk && (p.speechSpeed ?? 1) === t.speechSpeed && loud === (t.delivery === "loud")) return t.id;
  }
  return null;
}

/** Adult words that make a persona 18+ / private-only (mirrors persona-audience.ts). */
const ADULT_TEXT = /\bnigg|\bfuck|\bshit|\bbitch|\bmotherf/i;

/** Client mirror of the gateway rule: a private-only preset, or adult words in its lines. */
export function looksPrivatePersona(p: Pick<LibPersona, "card" | "rules" | "catchphrases"> & Partial<LibPersona>): boolean {
  const text = [p.card, p.greeting, p.signOff, ...(p.rules ?? []), ...(p.catchphrases ?? []), ...(p.vocabulary ?? [])]
    .filter(Boolean)
    .join(" ");
  return ADULT_TEXT.test(text);
}
