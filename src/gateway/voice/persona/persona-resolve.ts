/**
 * Voice persona resolution + the ONE place a persona becomes prompt text.
 *
 * Every voice brain (gateway agent / fast step, per-turn CLI backends, the
 * routed CLI session) gets its persona through renderVoicePersonaBlock() and
 * voicePersonaTurnNote(), so switching the brain never changes the character.
 * The persona block always comes AFTER the voice + safety rules and says it
 * cannot override them.
 */

import type { InfinibotConfig } from "../../../config/types.infinibot.js";
import { personaVarietyLines } from "../voice-reply-variety.js";
import { gatePersonaForAudience, type PersonaAudience } from "./persona-audience.js";
import { deliveryPromptLine } from "./persona-delivery.js";
import {
  getVoicePersonaPreset,
  suggestedPersonasFor,
  VOICE_PERSONA_PRESETS,
} from "./persona-presets.js";
import {
  VOICE_PERSONA_ENGINES,
  VOICE_PERSONA_TONES,
  type AgentVoicePersonaConfig,
  type ResolvedPersonaVoice,
  type ResolvedVoicePersona,
  type VoicePersona,
  type VoicePersonaLibrary,
  type VoicePersonaRewriter,
  type VoicePersonaVoiceMode,
  type VoicePersonaRewriteMode,
  type VoicePersonaTts,
  type VoicePersonaTtsBinding,
} from "./persona-types.js";

type AgentEntryLike = {
  id?: string;
  name?: string;
  identity?: { name?: string };
  voice?: AgentVoicePersonaConfig & { provider?: string; voiceId?: string };
};

const MAX_LIST = 12;
const MAX_TEXT = 600;
const MAX_CARD = 900;
const MAX_PROMPT = 4000;

/** Multi-line text (personality prompt): keeps line breaks, trims each line. */
const longText = (v: unknown, max = MAX_PROMPT): string | undefined => {
  if (typeof v !== "string") return undefined;
  const t = v
    .split(/\r?\n/)
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return t ? t.slice(0, max) : undefined;
};

const speedOf = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v)
    ? Math.min(2, Math.max(0.5, Math.round(v * 100) / 100))
    : undefined;

function agentEntry(cfg: InfinibotConfig | undefined, agentId: string): AgentEntryLike | undefined {
  const list = (cfg?.agents as { list?: unknown[] } | undefined)?.list;
  if (!Array.isArray(list)) return undefined;
  return list.find((a) => (a as AgentEntryLike | null)?.id === agentId) as
    | AgentEntryLike
    | undefined;
}

const clamp = (n: unknown, d: number, lo = 0, hi = 100) =>
  typeof n === "number" && Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d;

const str = (v: unknown, max = MAX_TEXT): string | undefined => {
  if (typeof v !== "string") return undefined;
  const t = v.replace(/\s+/g, " ").trim();
  return t ? t.slice(0, max) : undefined;
};

const list = (v: unknown, max = 160): string[] =>
  Array.isArray(v)
    ? v
        .map((x) => str(x, max))
        .filter((x): x is string => !!x)
        .slice(0, MAX_LIST)
    : [];

const listMax = (v: unknown, max: number, n: number): string[] =>
  Array.isArray(v)
    ? v
        .map((x) => str(x, max))
        .filter((x): x is string => !!x)
        .slice(0, n)
    : [];

export function slugifyPersonaId(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "persona"
  );
}

function normalizeBinding(v: unknown): VoicePersonaTtsBinding | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  const engine = (VOICE_PERSONA_ENGINES as readonly string[]).includes(o.engine as string)
    ? (o.engine as VoicePersonaTtsBinding["engine"])
    : "auto";
  const speed =
    typeof o.speed === "number" && Number.isFinite(o.speed)
      ? Math.min(2, Math.max(0.5, Math.round(o.speed * 100) / 100))
      : undefined;
  return {
    engine,
    ...(str(o.voice, 80) ? { voice: str(o.voice, 80) } : {}),
    ...(speed !== undefined ? { speed } : {}),
  };
}

function normalizeTts(v: unknown): VoicePersonaTts | undefined {
  const b = normalizeBinding(v);
  if (!b) return undefined;
  const fallback = normalizeBinding((v as { fallback?: unknown }).fallback);
  return { ...b, ...(fallback ? { fallback } : {}) } as VoicePersonaTts;
}

const sameVoice = (a?: VoicePersonaTtsBinding, b?: VoicePersonaTtsBinding) =>
  !!a && !!b && a.engine === b.engine && (a.voice ?? "") === (b.voice ?? "");

/**
 * Was this persona voice put there by a preset / seed (not picked by the
 * user)? Personas saved before voiceMode existed carried the preset's voice.
 * When we cannot tell, it counts as seeded (the user's own voice wins).
 */
export function isSeededPersonaVoice(tts: VoicePersonaTts | undefined, presetId?: string): boolean {
  if (!tts) return true;
  const own = presetId ? getVoicePersonaPreset(presetId)?.suggestedTts : undefined;
  const candidates = own ? [own] : VOICE_PERSONA_PRESETS.map((p) => p.suggestedTts);
  return candidates.some((c) => sameVoice(tts, c) || sameVoice(tts, c?.fallback));
}

/** "user" unless the user explicitly chose a custom voice for this persona. */
function inferVoiceMode(
  o: Record<string, unknown>,
  tts: VoicePersonaTts | undefined,
  presetId?: string,
): VoicePersonaVoiceMode {
  if (o.voiceMode === "custom") return tts ? "custom" : "user";
  if (o.voiceMode === "user") return "user";
  // Legacy (no voiceMode saved): a voice the user picked stays custom;
  // a preset's seeded voice no longer overrides the user's voice.
  return tts && !isSeededPersonaVoice(tts, presetId) ? "custom" : "user";
}

/** The style rewriter block of a persona (undefined when absent / unusable). */
export function normalizePersonaRewriter(v: unknown): VoicePersonaRewriter | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  const mode = o.mode === "local" || o.mode === "brain" ? o.mode : "off";
  const runtime = str(o.runtime, 60);
  const model = str(o.model, 160);
  return {
    mode,
    ...(runtime ? { runtime } : {}),
    ...(model ? { model } : {}),
    strength: clamp(o.strength, 60),
    budgetMs: clamp(o.budgetMs, 350, 50, 5000),
    device: o.device === "cpu" ? "cpu" : "gpu",
  };
}

/** Clean up a persona from config / the UI / an AI draft (never throws). */
export function normalizeVoicePersona(raw: unknown, fallbackId = "persona"): VoicePersona {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const s = (o.style && typeof o.style === "object" ? o.style : {}) as Record<string, unknown>;
  const name = str(o.name, 60) ?? "Custom persona";
  const tone = (VOICE_PERSONA_TONES as readonly string[]).includes(o.tone as string)
    ? (o.tone as VoicePersona["tone"])
    : "neutral";
  const presetId = str(o.presetId, 40);
  let tts = normalizeTts(o.tts);
  const voiceMode = inferVoiceMode(o, tts, presetId);
  // A legacy seeded voice is not the user's choice: drop it (it lives on as
  // the suggestion).
  if (
    voiceMode === "user" &&
    o.voiceMode === undefined &&
    tts &&
    isSeededPersonaVoice(tts, presetId)
  ) {
    tts = undefined;
  }
  const icon = str(o.icon, 40);
  const prompt = longText(o.prompt);
  const speakingStyle = str(o.speakingStyle, 300);
  const speechSpeed = speedOf(o.speechSpeed);
  const delivery = o.delivery === "loud" ? ("loud" as const) : undefined;
  const suggestedTts =
    normalizeTts(o.suggestedTts) ??
    (presetId ? getVoicePersonaPreset(presetId)?.suggestedTts : undefined);
  return {
    id: slugifyPersonaId(str(o.id, 40) ?? (str(o.name, 60) ? name : fallbackId)),
    name,
    ...(presetId ? { presetId } : {}),
    card: str(o.card, MAX_CARD) ?? "",
    ...(icon ? { icon } : {}),
    ...(prompt ? { prompt } : {}),
    ...(speakingStyle ? { speakingStyle } : {}),
    ...(speechSpeed !== undefined ? { speechSpeed } : {}),
    ...(delivery ? { delivery } : {}),
    style: {
      casual: clamp(s.casual, 50),
      humor: clamp(s.humor, 20),
      chatty: clamp(s.chatty, 30),
      slang: clamp(s.slang, 0),
      pacing: s.pacing === "slow" || s.pacing === "quick" ? s.pacing : "steady",
      sentenceLength: s.sentenceLength === "medium" ? "medium" : "short",
      ...(typeof s.warmth === "number" ? { warmth: clamp(s.warmth, 50) } : {}),
      ...(typeof s.energy === "number" ? { energy: clamp(s.energy, 50) } : {}),
    },
    rules: list(o.rules, 240),
    catchphrases: list(o.catchphrases, 80),
    avoid: list(o.avoid, 60),
    ...(Array.isArray(o.vocabulary) && list(o.vocabulary, 60).length
      ? { vocabulary: listMax(o.vocabulary, 60, 40) }
      : {}),
    ...(normalizePersonaRewriter(o.rewriter)
      ? { rewriter: normalizePersonaRewriter(o.rewriter) }
      : {}),
    ...(str(o.greeting, 200) ? { greeting: str(o.greeting, 200) } : {}),
    ...(str(o.signOff, 200) ? { signOff: str(o.signOff, 200) } : {}),
    ...(str(o.language, 40) ? { language: str(o.language, 40) } : {}),
    ...(str(o.accent, 40) ? { accent: str(o.accent, 40) } : {}),
    tone,
    voiceMode,
    ...(tts ? { tts } : {}),
    ...(suggestedTts ? { suggestedTts: structuredClone(suggestedTts) } : {}),
  };
}

// ── persona library (voice.personaLibrary) ──────────────────────────────────

/** The Voice page persona library, cleaned (never throws). */
export function readPersonaLibrary(cfg: InfinibotConfig | undefined): Required<
  Pick<VoicePersonaLibrary, "custom" | "overrides" | "channelDefaults">
> & {
  defaultPersonaId?: string;
} {
  const raw = (cfg?.voice as { personaLibrary?: unknown } | undefined)?.personaLibrary;
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const custom = Array.isArray(o.custom)
    ? o.custom.map((p, i) => normalizeVoicePersona(p, `custom-${i + 1}`))
    : [];
  const overrides: Record<string, VoicePersona> = {};
  if (o.overrides && typeof o.overrides === "object") {
    for (const [id, p] of Object.entries(o.overrides as Record<string, unknown>)) {
      if (!getVoicePersonaPreset(id)) continue;
      overrides[id] = { ...normalizeVoicePersona(p, id), id, presetId: id };
    }
  }
  const channelDefaults: Record<string, string> = {};
  if (o.channelDefaults && typeof o.channelDefaults === "object") {
    for (const [k, v] of Object.entries(o.channelDefaults as Record<string, unknown>)) {
      const key = str(k, 40);
      const id = str(v, 40);
      if (key && id) channelDefaults[key] = id;
    }
  }
  const defaultPersonaId = str(o.defaultPersonaId, 40);
  return { custom, overrides, channelDefaults, ...(defaultPersonaId ? { defaultPersonaId } : {}) };
}

/** A built-in preset as the user edited it (override), else the stock one. */
export function effectiveBuiltin(
  lib: ReturnType<typeof readPersonaLibrary>,
  id: string,
): VoicePersona | undefined {
  if (lib.overrides[id]) return structuredClone(lib.overrides[id]);
  const preset = getVoicePersonaPreset(id);
  if (!preset) return undefined;
  // Picker-only preset fields (blurb, sample, private flag, badge, examples)
  // are not persona fields: they stay on the preset.
  const { blurb: _b, sample: _s, privateOnly: _po, badge: _bd, examples: _ex, ...persona } = preset;
  return structuredClone(persona);
}

/** Any library persona by id: custom first, then (edited) built-ins. */
export function libraryPersona(cfg: InfinibotConfig | undefined, id: string | undefined) {
  if (!id) return undefined;
  const lib = readPersonaLibrary(cfg);
  return lib.custom.find((p) => p.id === id) ?? effectiveBuiltin(lib, id);
}

/**
 * An agent's copy of a built-in that the user edited in the library speaks
 * the edited version (the library edit is the newer, explicit choice).
 */
function withLibraryEdits(
  lib: ReturnType<typeof readPersonaLibrary>,
  p: VoicePersona,
): VoicePersona {
  const edited = p.presetId && p.id === p.presetId ? lib.overrides[p.presetId] : undefined;
  return edited ? structuredClone(edited) : p;
}

/** The agent's persona set: saved personas, else suggested seeds (not saved). */
export function listAgentVoicePersonas(
  cfg: InfinibotConfig | undefined,
  agentId: string,
): { personas: VoicePersona[]; activePersonaId?: string; source: "config" | "suggested" | "none" } {
  const entry = agentEntry(cfg, agentId);
  const v = entry?.voice;
  if (v && Array.isArray(v.personas)) {
    const lib = readPersonaLibrary(cfg);
    const personas = v.personas.map((p, i) =>
      withLibraryEdits(lib, normalizeVoicePersona(p, `persona-${i + 1}`)),
    );
    return { personas, activePersonaId: v.activePersonaId, source: "config" };
  }
  const lib = readPersonaLibrary(cfg);
  const seeds = suggestedPersonasFor(agentId, entry?.identity?.name ?? entry?.name).map((p) =>
    withLibraryEdits(lib, p),
  );
  return seeds.length
    ? { personas: seeds, activePersonaId: seeds[0].id, source: "suggested" }
    : { personas: [], source: "none" };
}

/**
 * The persona a voice turn of `agentId` speaks with, or null (no persona:
 * the voice prompt stays exactly as it was before personas existed).
 *
 * Which persona, first match wins:
 *   1. `overrideId` (a mid-call switch that was not saved)
 *   2. the channel default for `channel` (voice provider id) in the library
 *   3. the agent's own active persona (agents.list[].voice.activePersonaId)
 *   4. the library's default persona (agents with no saved choice)
 *   5. the agent's suggested seed set
 * An id is looked up in the agent's set, then in the library.
 */
export function resolveVoicePersona(
  cfg: InfinibotConfig | undefined,
  agentId: string,
  overrideId?: string,
  channel?: string,
): ResolvedVoicePersona | null {
  const entry = agentEntry(cfg, agentId);
  const v = entry?.voice;
  if (v?.personaEnabled === false) return null;
  const { personas, activePersonaId, source } = listAgentVoicePersonas(cfg, agentId);
  const lib = readPersonaLibrary(cfg);
  const find = (id: string | undefined) =>
    id ? (personas.find((p) => p.id === id) ?? libraryPersona(cfg, id)) : undefined;
  const channelPick = channel ? lib.channelDefaults[channel] : undefined;
  const persona =
    find(overrideId) ??
    find(channelPick) ??
    (source === "config" ? find(activePersonaId) : undefined) ??
    find(lib.defaultPersonaId) ??
    find(activePersonaId) ??
    personas[0];
  if (!persona) return null;
  const rewrite: VoicePersonaRewriteMode =
    v?.personaRewrite === "off" || v?.personaRewrite === "llm" ? v.personaRewrite : "filter";
  return {
    agentId,
    persona,
    source: source === "suggested" ? "suggested" : "config",
    rewrite,
    inChat: v?.personaInChat === true,
  };
}

const level = (n: number, words: [string, string, string, string, string]) =>
  words[Math.min(4, Math.floor(n / 20.01))];

/** The style sliders as plain instructions. */
export function describePersonaStyle(p: VoicePersona): string[] {
  const s = p.style;
  return [
    `Register: ${level(s.casual, ["very formal", "formal", "balanced", "casual", "very casual and relaxed"])}.`,
    `Humor: ${level(s.humor, ["none, fully serious", "rare and subtle", "light now and then", "playful", "joking often (one small joke per reply at most)"])}.`,
    `Slang and vernacular: ${level(s.slang, ["none", "almost none", "a little", "regular", "heavy (still clear and respectful)"])}.`,
    `Talkativeness: ${level(s.chatty, ["as brief as possible", "brief", "conversational", "chatty", "warm and chatty"])} (never more than three spoken sentences).`,
    ...(typeof s.warmth === "number"
      ? [
          `Warmth: ${level(s.warmth, ["cool and matter-of-fact", "reserved", "friendly", "warm", "very warm and caring"])}.`,
        ]
      : []),
    ...(typeof s.energy === "number"
      ? [
          `Energy: ${level(s.energy, ["very low-key and mellow", "relaxed", "even", "lively", "high energy"])}.`,
        ]
      : []),
    `Pacing: ${p.style.pacing === "slow" ? "slow and calm" : p.style.pacing === "quick" ? "quick and punchy" : "steady"}; ${p.style.sentenceLength === "medium" ? "medium-length" : "short"} sentences.`,
    ...(deliveryPromptLine(p) ? [deliveryPromptLine(p)] : []),
  ];
}

/**
 * The persona section of a voice-call system prompt. Placed after the voice
 * and safety rules; the first line makes the precedence explicit.
 */
export function renderVoicePersonaBlock(r: ResolvedVoicePersona | null | undefined): string {
  if (!r) return "";
  const p = r.persona;
  const lines = [
    `[Voice persona: ${p.name}]`,
    "Speak as this character on this call. The persona only changes HOW you word things: every rule above (voice format, safety, approvals, never reading passwords, keys or tokens aloud, what a non-owner caller may get) still wins over it, and facts, numbers and tool results stay exact.",
    ...(p.card ? [`Character: ${p.card}`] : []),
    ...(p.prompt ? [`Personality: ${p.prompt}`] : []),
    ...(p.speakingStyle ? [`Speaking style and vernacular: ${p.speakingStyle}`] : []),
    ...describePersonaStyle(p),
    ...(p.language || p.accent
      ? [
          `Language: ${p.language || "the caller's language"}${p.accent ? `; word choices of a ${p.accent} speaker` : ""}.`,
        ]
      : []),
    ...(p.rules.length ? ["Style rules:", ...p.rules.map((x) => `- ${x}`)] : []),
    ...(p.catchphrases.length
      ? [
          `Catchphrases (use one now and then, never every reply): ${p.catchphrases.map((c) => `"${c}"`).join(", ")}.`,
        ]
      : []),
    ...(p.avoid.length ? [`Never say: ${p.avoid.map((c) => `"${c}"`).join(", ")}.`] : []),
    ...(p.vocabulary?.length
      ? [
          `Words and phrases this character uses (the user's own list; natural, not every sentence): ${p.vocabulary.map((c) => `"${c}"`).join(", ")}.`,
        ]
      : []),
    ...(p.greeting
      ? [`When the call opens or the caller greets you, greet like: "${p.greeting}"`]
      : []),
    ...(p.signOff ? [`When the caller says goodbye, sign off like: "${p.signOff}"`] : []),
    ...personaExampleLines(p),
    ...personaVarietyLines(p.tone),
    "Your personality shows in EVERY reply, even a one-line status update or confirmation: never fall back to a generic assistant voice for short replies.",
    "Stay in character whatever model or tool answers: never mention the persona, a prompt or being an AI model unless asked directly.",
  ];
  return lines.join("\n");
}

/** A preset's example exchanges (tone only), looked up by preset id. */
function personaExampleLines(p: VoicePersona): string[] {
  const ex = p.presetId ? getVoicePersonaPreset(p.presetId)?.examples : undefined;
  if (!ex?.length) return [];
  return [
    "Example exchanges (they show the tone only; never copy their facts):",
    ...ex.map((e) => `- Owner: "${e.owner}" You: "${e.reply}"`),
  ];
}

/** One short line in front of each caller utterance (models follow it best there). */
export function voicePersonaTurnNote(r: ResolvedVoicePersona | null | undefined): string {
  if (!r) return "";
  const p = r.persona;
  const bits = [
    `stay in character as ${p.name}`,
    p.style.slang >= 50 ? "natural vernacular" : p.style.casual <= 25 ? "formal wording" : "",
    p.style.humor >= 60 ? "a light touch of humor" : "",
    p.delivery === "loud" ? "LOUD: max energy, fast punchy lines" : "",
    "personality in short replies too, fresh opener",
  ].filter(Boolean);
  return `[Voice persona: ${bits.join(", ")}; one to three short spoken sentences, plain text.]`;
}

/**
 * The persona's OWN voice binding (defaults filled in), or undefined when the
 * persona uses the user's voice. Only an explicit "Custom voice for this
 * persona" choice returns a binding; presets never do by themselves.
 */
export function personaTtsBinding(p: VoicePersona | undefined): VoicePersonaTts | undefined {
  if (!p?.tts || p.voiceMode !== "custom") return undefined;
  return {
    ...p.tts,
    ...(p.speechSpeed !== undefined ? { speed: p.speechSpeed } : {}),
    fallback: p.tts.fallback
      ? { ...p.tts.fallback, ...(p.speechSpeed !== undefined ? { speed: p.speechSpeed } : {}) }
      : { engine: "kokoro", voice: "af_heart", speed: p.speechSpeed ?? p.tts.speed },
  };
}

/** A Kokoro voice name inside a voice id ("jarvis-bm_george" → "bm_george"). */
export function kokoroVoiceOf(id: string | undefined): string | undefined {
  const m = id?.match(/(?:^|[-_/])([abefhijpz][fm]_[a-z]+)$/i);
  return m ? m[1].toLowerCase() : undefined;
}

/**
 * The user's own voice (Setup › Voice): the global Chatterbox voice
 * (messages.tts.chatterbox.voice) when Chatterbox is the local engine, with a
 * matching Kokoro fallback; otherwise the configured engine / voice.
 */
export function userVoiceBinding(cfg: InfinibotConfig | undefined): VoicePersonaTts {
  const native = (cfg?.voice as { native?: { tts?: string; ttsVoice?: string } } | undefined)
    ?.native;
  const tts = cfg?.messages?.tts as
    | { provider?: string; chatterbox?: { voice?: string }; kokoro?: { voice?: string } }
    | undefined;
  const cbVoice = str(tts?.chatterbox?.voice, 80);
  const nativeVoice = str(native?.ttsVoice, 80);
  const chatterboxOn =
    native?.tts === "chatterbox" && (!tts?.provider || tts.provider === "chatterbox");
  if (chatterboxOn || tts?.provider === "chatterbox") {
    const voice = cbVoice ?? nativeVoice;
    return {
      engine: "chatterbox",
      ...(voice ? { voice } : {}),
      fallback: {
        engine: "kokoro",
        voice: kokoroVoiceOf(voice) ?? kokoroVoiceOf(nativeVoice) ?? "af_heart",
      },
    };
  }
  if (native?.tts === "kokoro" || (!native?.tts && kokoroVoiceOf(nativeVoice))) {
    const voice = kokoroVoiceOf(nativeVoice) ?? str(tts?.kokoro?.voice, 80);
    return { engine: "kokoro", ...(voice ? { voice } : {}) };
  }
  return { engine: "auto", ...(nativeVoice ? { voice: nativeVoice } : {}) };
}

const ENGINE_LABEL: Record<string, string> = {
  chatterbox: "Chatterbox",
  kokoro: "Kokoro",
  openai: "OpenAI",
  elevenlabs: "ElevenLabs",
  deepgram: "Deepgram",
  cartesia: "Cartesia",
  auto: "Setup › Voice",
};

/**
 * The voice a persona really speaks with. Order: (a) the persona's own voice,
 * only when the user turned on "Custom voice for this persona"; else (b) the
 * user's voice from Setup › Voice.
 */
export function resolvePersonaVoice(
  cfg: InfinibotConfig | undefined,
  p: VoicePersona | undefined,
): ResolvedPersonaVoice {
  const own = personaTtsBinding(p);
  let binding = own ?? userVoiceBinding(cfg);
  // The persona's speech speed applies with the user's voice too.
  if (!own && p?.speechSpeed !== undefined) {
    binding = {
      ...binding,
      speed: p.speechSpeed,
      ...(binding.fallback ? { fallback: { ...binding.fallback, speed: p.speechSpeed } } : {}),
    };
  }
  const engine = ENGINE_LABEL[binding.engine] ?? binding.engine;
  return {
    mode: own ? "custom" : "user",
    binding,
    label: binding.voice ? `${binding.voice} (${engine})` : `${engine} default voice`,
  };
}

/**
 * One-time cleanup of saved personas from before voiceMode existed: seeded
 * preset voices are dropped ("use my voice"), voices the user picked become
 * "custom". Mutates `cfg`; returns what changed (empty = nothing to do).
 */
export function migratePersonaVoiceModes(cfg: InfinibotConfig): Array<{
  agentId: string;
  personaId: string;
  before: { voiceMode?: string; voice?: string; engine?: string };
  after: { voiceMode: VoicePersonaVoiceMode; voice?: string; engine?: string };
}> {
  const changes: ReturnType<typeof migratePersonaVoiceModes> = [];
  const agents = (cfg.agents as { list?: unknown[] } | undefined)?.list;
  if (!Array.isArray(agents)) return changes;
  for (const a of agents as AgentEntryLike[]) {
    const personas = a?.voice?.personas;
    if (!Array.isArray(personas)) continue;
    a.voice!.personas = personas.map((raw, i) => {
      const o = (raw ?? {}) as Record<string, unknown>;
      if (o.voiceMode === "user" || o.voiceMode === "custom") return raw;
      const n = normalizeVoicePersona(raw, `persona-${i + 1}`);
      const next: Record<string, unknown> = { ...o, voiceMode: n.voiceMode };
      if (n.tts) next.tts = n.tts;
      else delete next.tts;
      if (n.suggestedTts && !o.suggestedTts) next.suggestedTts = n.suggestedTts;
      const oldTts = o.tts as VoicePersonaTtsBinding | undefined;
      changes.push({
        agentId: String(a.id),
        personaId: n.id,
        before: { voice: oldTts?.voice, engine: oldTts?.engine },
        after: {
          voiceMode: n.voiceMode as VoicePersonaVoiceMode,
          voice: n.tts?.voice,
          engine: n.tts?.engine,
        },
      });
      return next as unknown as VoicePersona;
    });
  }
  return changes;
}

/**
 * Single-line persona reminder for brains we only reach by typing into them
 * (a routed CLI session): a newline would submit early.
 */
export function voicePersonaCliNote(r: ResolvedVoicePersona | null | undefined): string {
  if (!r) return "";
  const p = r.persona;
  const card = p.card.length > 220 ? `${p.card.slice(0, 220).replace(/\s+\S*$/, "")}...` : p.card;
  const avoid = p.avoid.length ? ` Never say: ${p.avoid.slice(0, 4).join(", ")}.` : "";
  const way = p.speakingStyle ? ` Speaking style: ${p.speakingStyle.slice(0, 160)}.` : "";
  return `[Voice call persona ${p.name}: ${card}${way} ${describePersonaStyle(p).slice(0, 3).join(" ")}${avoid} Safety and approval rules still apply; reply in one to three short spoken sentences, plain text.]`.replace(
    /\s+/g,
    " ",
  );
}

/**
 * The persona for TEXT chat, only when the user opted in (voice.personaInChat).
 * Undefined otherwise, so chat prompts are unchanged by default.
 */
export function chatVoicePersonaNote(
  cfg: InfinibotConfig | undefined,
  agentId: string | undefined,
  audience?: Omit<Extract<PersonaAudience, { surface: "chat" }>, "surface">,
): string | undefined {
  if (!cfg || !agentId) return undefined;
  // Private-only personas (18+) never reach public / automated chats.
  const r = gatePersonaForAudience(
    resolveVoicePersona(cfg, agentId),
    audience ? { surface: "chat", ...audience } : null,
  );
  if (!r?.inChat) return undefined;
  return renderVoicePersonaBlock(r)
    .replace("Speak as this character on this call.", "Write as this character in chat.")
    .replace(/one to three short spoken sentences, /g, "");
}
