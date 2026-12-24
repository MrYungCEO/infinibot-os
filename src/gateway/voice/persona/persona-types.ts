/**
 * Voice Personas — the speaking character an agent has on voice calls.
 *
 * Stored per agent in the agent's config entry (`agents.list[].voice`):
 *
 *   voice: {
 *     personas: VoicePersona[],      // the agent's quick-switch set (one tap)
 *     activePersonaId: "butler",     // which one speaks now
 *     personaEnabled: true,          // false = the plain voice rules only
 *     personaInChat: false,          // opt-in: text chat uses the style too
 *     personaRewrite: "filter",      // post-check: off | filter | llm
 *   }
 *
 * Nothing owner-specific lives here: every user's agents get the same model,
 * the presets library and (for agents that have none) suggested seeds.
 */

/** Voice update tone family — drives the spoken progress-update phrasing. */
export const VOICE_PERSONA_TONES = [
  "neutral",
  "street",
  "formal",
  "hype",
  "dry",
  "warm",
  "calm",
  "funny",
  "exec",
] as const;
export type VoicePersonaTone = (typeof VOICE_PERSONA_TONES)[number];

/** TTS engines a persona can bind to. "auto" = whatever Setup › Voice uses. */
export const VOICE_PERSONA_ENGINES = [
  "auto",
  "chatterbox",
  "kokoro",
  "openai",
  "elevenlabs",
  "deepgram",
  "cartesia",
] as const;
export type VoicePersonaEngine = (typeof VOICE_PERSONA_ENGINES)[number];

export type VoicePersonaTtsBinding = {
  engine: VoicePersonaEngine;
  /** Engine voice id (Chatterbox reference voice, Kokoro voice, provider voice). */
  voice?: string;
  /** Speaking rate, 0.5–2 (1 = normal). */
  speed?: number;
};

export type VoicePersonaTts = VoicePersonaTtsBinding & {
  /** Used when the primary engine is down (default: Kokoro with a matching voice). */
  fallback?: VoicePersonaTtsBinding;
};

/** Sliders, 0–100. */
export type VoicePersonaStyle = {
  /** 0 = formal, 100 = casual. */
  casual: number;
  /** 0 = serious, 100 = funny. */
  humor: number;
  /** 0 = brief, 100 = chatty (still capped at three spoken sentences). */
  chatty: number;
  /** 0 = no slang, 100 = heavy vernacular. */
  slang: number;
  /** Speaking pace the wording should suggest. */
  pacing: "slow" | "steady" | "quick";
  /** Preferred sentence length. */
  sentenceLength: "short" | "medium";
  /** 0 = cool and matter-of-fact, 100 = very warm and caring (optional; default 50). */
  warmth?: number;
  /** 0 = low-key and mellow, 100 = high energy (optional; default 50). */
  energy?: number;
};

/** Line-icon keys a persona can show as its avatar (SVG set in the UI). */
export const VOICE_PERSONA_ICONS = [
  "street",
  "butler",
  "hype",
  "dry",
  "mentor",
  "operator",
  "sidekick",
  "executive",
  "custom",
  "crown",
  "mic",
  "spark",
  "shield",
  "book",
  "wave",
  "flame",
  "compass",
  "star",
] as const;
export type VoicePersonaIcon = (typeof VOICE_PERSONA_ICONS)[number];

export type VoicePersona = {
  /** Stable id within the agent (slug). */
  id: string;
  /** Display name ("Formal Butler"). */
  name: string;
  /** Preset it was created from (presets library id), if any. */
  presetId?: string;
  /** Short "voice character card": who this character is, in plain words. */
  card: string;
  /** Avatar line-icon key (VOICE_PERSONA_ICONS); default = the preset's icon. */
  icon?: string;
  /**
   * Rich personality / system-prompt text: backstory, worldview, how the
   * character thinks and reacts. Goes into the voice prompt after the card.
   */
  prompt?: string;
  /** Speaking style and vernacular in plain words ("Bay Area slang, laid back, drops g's"). */
  speakingStyle?: string;
  /** Speech speed for this persona, 0.5–2 (1 = normal). Applies with the user's voice too. */
  speechSpeed?: number;
  /**
   * Delivery: "loud" = the "Energy: loud" tone preset: max energy wording, fast
   * punchy lines and the loudest TTS settings we allow (persona-delivery.ts).
   * Default "normal".
   */
  delivery?: VoicePersonaDelivery;
  style: VoicePersonaStyle;
  /** Extra speaking rules, one per line ("Call the caller 'sir'"). */
  rules: string[];
  /** Phrases to use now and then (never every reply). */
  catchphrases: string[];
  /** Words / phrases never to say. */
  avoid: string[];
  /**
   * Words / phrases this character may use (the user's own vocabulary list:
   * their slang, their culture). Used by the voice prompt and the style
   * rewriter. Adult words here make the persona private-only.
   */
  vocabulary?: string[];
  /**
   * Local style rewriter (18+ / private personas only, persona-rewriter.ts):
   * a local model restyles each sentence of the brain's reply into this
   * character before TTS. Ignored on every other persona.
   */
  rewriter?: VoicePersonaRewriter;
  /** How it greets the caller at the start of a call. */
  greeting?: string;
  /** How it signs off when the caller says bye. */
  signOff?: string;
  /** Spoken language, e.g. "English". Empty = the caller's language. */
  language?: string;
  /** Accent / dialect hint for wording, e.g. "British", "Southern US". */
  accent?: string;
  tone: VoicePersonaTone;
  /**
   * Whose voice speaks this persona. "user" (default) = the user's own voice
   * from Setup › Voice (messages.tts / voice.native); the persona only changes
   * the wording. "custom" = this persona's own `tts` binding.
   */
  voiceMode?: VoicePersonaVoiceMode;
  /** The persona's own voice; applied ONLY when voiceMode is "custom". */
  tts?: VoicePersonaTts;
  /** A voice that suits the character (presets). Shown as a suggestion, never applied by itself. */
  suggestedTts?: VoicePersonaTts;
};

export type VoicePersonaVoiceMode = "user" | "custom";

export const VOICE_PERSONA_DELIVERIES = ["normal", "loud"] as const;
export type VoicePersonaDelivery = (typeof VOICE_PERSONA_DELIVERIES)[number];

/** The voice a persona actually speaks with, and why. */
export type ResolvedPersonaVoice = {
  mode: VoicePersonaVoiceMode;
  binding: VoicePersonaTts;
  /** Plain label for the UI ("jarvis-bm_george (Chatterbox)"). */
  label: string;
};

export type VoicePersonaRewriteMode = "off" | "filter" | "llm";

/** Style rewriter engine: off, a local model (Ollama / llama.cpp), or the fast voice brain. */
export const VOICE_PERSONA_REWRITER_MODES = ["off", "local", "brain"] as const;
export type VoicePersonaRewriterMode = (typeof VOICE_PERSONA_REWRITER_MODES)[number];

export type VoicePersonaRewriter = {
  mode: VoicePersonaRewriterMode;
  /** Local runtime id from the local-model registry (default "ollama"). */
  runtime?: string;
  /** Local model name, e.g. "huihui_ai/qwen2.5-abliterate:1.5b". */
  model?: string;
  /** 0 = light touch (swap a few words), 100 = full character. */
  strength: number;
  /** Max added latency before the first rewritten sentence, ms (default 350). */
  budgetMs: number;
  /** Where the local model runs: "gpu" (shares it with Chatterbox) or "cpu". */
  device?: "gpu" | "cpu";
};

/** What `agents.list[].voice` may carry for personas (all optional). */
export type AgentVoicePersonaConfig = {
  personas?: VoicePersona[];
  activePersonaId?: string;
  personaEnabled?: boolean;
  personaInChat?: boolean;
  personaRewrite?: VoicePersonaRewriteMode;
};

/** The persona a voice turn speaks with, resolved once per turn. */
export type ResolvedVoicePersona = {
  agentId: string;
  persona: VoicePersona;
  /** "config" = the user saved it; "suggested" = a built-in seed (not saved yet). */
  source: "config" | "suggested";
  rewrite: VoicePersonaRewriteMode;
  inChat: boolean;
};

/**
 * The shared persona library on the Voice page (`voice.personaLibrary` in the
 * config). Built-in presets can be edited (stored as overrides, reset removes
 * the override); custom personas are the user's own. Defaults pick which
 * persona speaks on a channel (voice provider id, e.g. "local", "robovoice")
 * or for agents that have no persona of their own.
 */
export type VoicePersonaLibrary = {
  /** The user's own personas (any agent can use them). */
  custom?: VoicePersona[];
  /** Edited built-in presets, keyed by preset id. */
  overrides?: Record<string, VoicePersona>;
  /** Persona for agents without their own active persona. */
  defaultPersonaId?: string;
  /** Voice provider id → persona id ("local" = in-app calls, "robovoice" = phone line). */
  channelDefaults?: Record<string, string>;
};
