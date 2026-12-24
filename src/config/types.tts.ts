export type TtsProvider = "elevenlabs" | "openai" | "edge" | "kokoro" | "chatterbox";

export type TtsMode = "final" | "all";

export type TtsAutoMode = "off" | "always" | "inbound" | "tagged";

export type TtsModelOverrideConfig = {
  /** Enable model-provided overrides for TTS. */
  enabled?: boolean;
  /** Allow model-provided TTS text blocks. */
  allowText?: boolean;
  /** Allow model-provided provider override. */
  allowProvider?: boolean;
  /** Allow model-provided voice/voiceId override. */
  allowVoice?: boolean;
  /** Allow model-provided modelId override. */
  allowModelId?: boolean;
  /** Allow model-provided voice settings override. */
  allowVoiceSettings?: boolean;
  /** Allow model-provided normalization or language overrides. */
  allowNormalization?: boolean;
  /** Allow model-provided seed override. */
  allowSeed?: boolean;
};

export type TtsConfig = {
  /** Auto-TTS mode (preferred). */
  auto?: TtsAutoMode;
  /** Legacy: enable auto-TTS when `auto` is not set. */
  enabled?: boolean;
  /** Apply TTS to final replies only or to all replies (tool/block/final). */
  mode?: TtsMode;
  /** Primary TTS provider (fallbacks are automatic). */
  provider?: TtsProvider;
  /** Optional model override for TTS auto-summary (provider/model or alias). */
  summaryModel?: string;
  /** Allow the model to override TTS parameters. */
  modelOverrides?: TtsModelOverrideConfig;
  /** ElevenLabs configuration. */
  elevenlabs?: {
    apiKey?: string;
    baseUrl?: string;
    voiceId?: string;
    modelId?: string;
    seed?: number;
    applyTextNormalization?: "auto" | "on" | "off";
    languageCode?: string;
    voiceSettings?: {
      stability?: number;
      similarityBoost?: number;
      style?: number;
      useSpeakerBoost?: boolean;
      speed?: number;
    };
  };
  /** OpenAI configuration. */
  openai?: {
    apiKey?: string;
    model?: string;
    voice?: string;
  };
  /** Microsoft Edge (node-edge-tts) configuration. */
  edge?: {
    /** Explicitly allow Edge TTS usage (no API key required). */
    enabled?: boolean;
    voice?: string;
    lang?: string;
    outputFormat?: string;
    pitch?: string;
    rate?: string;
    volume?: string;
    saveSubtitles?: boolean;
    proxy?: string;
    timeoutMs?: number;
  };
  /** Kokoro local server (OpenAI-compatible). */
  kokoro?: {
    /** Base URL of the Kokoro server (defaults to KOKORO_API_URL env or http://localhost:8882). */
    baseUrl?: string;
    /** Voice id (e.g. "af_nova"). */
    voice?: string;
    /** Playback rate. */
    speed?: number;
    /** Model override (defaults to "kokoro"). */
    model?: string;
  };
  /** Chatterbox local server (Resemble AI, OpenAI-compatible; falls back to Kokoro). */
  chatterbox?: {
    /** Base URL (defaults to CHATTERBOX_API_URL env or http://127.0.0.1:8893). */
    baseUrl?: string;
    /** Voice: "default" (built-in) or the name of a reference clip in the server's voices/ dir. */
    voice?: string;
    /** Emotion intensity 0–2 (standard model only; Turbo ignores it). Default 0.5. */
    exaggeration?: number;
    /** Classifier-free guidance 0–1 (standard model only). Default 0.5. */
    cfgWeight?: number;
    /** Sampling temperature. Default 0.8. */
    temperature?: number;
    /** Give up and fall back to Kokoro after this long (ms). Default 20000. */
    timeoutMs?: number;
    /** Model id sent upstream (informational; the server picks turbo/standard). */
    model?: string;
  };
  /** Optional path for local TTS user preferences JSON. */
  prefsPath?: string;
  /** Hard cap for text sent to TTS (chars). */
  maxTextLength?: number;
  /** API request timeout (ms). */
  timeoutMs?: number;
};
