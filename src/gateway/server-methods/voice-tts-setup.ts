/**
 * TTS setup wizard RPCs (Setup › Voice, the Voice page, onboarding voice step):
 *
 *   voice.tts.catalog     providers (ElevenLabs featured) + free tiers + models +
 *                         which keys are saved (masked) + the current default
 *   voice.tts.voices      the provider's live voice list (with preview URLs)
 *   voice.tts.quota       remaining credits/characters (ElevenLabs reports them)
 *   voice.tts.test        synthesize a short line → base64 MP3 to play
 *   voice.tts.setDefault  make {provider, voice, model} this install's voice
 *   voice.stt.server.status  server speech-to-text (whisper.cpp) + queue + RAM/CPU
 *
 * Keys are saved/validated by voice.keys.set into the encrypted per-tenant key
 * store (the same store request_secret writes). Nothing here returns a key, and
 * provider error bodies are never passed through (they can echo the key).
 */
import { Readable } from "node:stream";

import { localProvidersEnabled } from "../../open-core/hosted-compat/config.js";
import {
  DEFAULT_CLOUD_CONFIG,
  loadVoiceConfig,
  normalizeVoiceConfig,
  resolveTtsApiKey,
  saveVoiceConfig,
  type TtsProviderId,
  type VoiceTtsConfig,
} from "../voice/config.js";
import { createTtsProvider } from "../voice/providers/registry.js";
import { serverWhisperStatus } from "../voice/server-whisper.js";
import {
  charsForCredits,
  classifyTtsError,
  ttsProviderInfo,
  ttsProvidersFor,
  type TtsErrorInfo,
  type TtsVoiceInfo,
} from "../voice/tts-catalog.js";
import { lookupVoiceKey, maskKey } from "../voice/voice-keys.js";
import type { GatewayRequestHandlers } from "./types.js";

export const VOICE_TTS_READ_METHODS = [
  "voice.tts.catalog",
  "voice.tts.voices",
  "voice.tts.quota",
  "voice.stt.server.status",
] as const;
export const VOICE_TTS_WRITE_METHODS = ["voice.tts.test", "voice.tts.setDefault"] as const;

const KEYED = new Set(["elevenlabs", "openai", "deepgram", "cartesia"]);
const SERVER_TTS = new Set<TtsProviderId>([
  "elevenlabs",
  "openai",
  "deepgram",
  "cartesia",
  "native",
]);
const TEST_MAX_CHARS = 200;
const TEST_MAX_BYTES = 2 * 1024 * 1024;

type FetchLike = typeof fetch;
let fetchImpl: FetchLike = (...a) => fetch(...a);
export function __setTtsSetupFetchForTests(f: FetchLike | null): void {
  fetchImpl = f ?? ((...a) => fetch(...a));
}
let synthImpl: (tts: VoiceTtsConfig, text: string) => Promise<Buffer> = async (tts, text) => {
  const stream: Readable = await createTtsProvider(tts).synthesize(text, {
    voice: tts.voice,
    format: "mp3",
  });
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of stream) {
    const b = Buffer.isBuffer(c) ? c : Buffer.from(c as Uint8Array);
    n += b.length;
    if (n > TEST_MAX_BYTES) break;
    chunks.push(b);
  }
  return Buffer.concat(chunks);
};
export function __setTtsSynthForTests(f: typeof synthImpl | null): void {
  synthImpl =
    f ??
    (async (tts, text) => {
      const stream: Readable = await createTtsProvider(tts).synthesize(text, {
        voice: tts.voice,
        format: "mp3",
      });
      const chunks: Buffer[] = [];
      for await (const c of stream)
        chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c as Uint8Array));
      return Buffer.concat(chunks);
    });
}

/** "elevenlabs TTS 401: {...}" → status 401 + body. */
export function parseProviderError(err: unknown): { status: number; body: string } {
  const msg = String((err as Error)?.message ?? err);
  const m = /\b(?:TTS|tts)\s+(\d{3})\b:?\s*([\s\S]*)$/.exec(msg);
  return m ? { status: Number(m[1]), body: m[2] ?? "" } : { status: 0, body: msg };
}

function currentDefault() {
  const cfg = loadVoiceConfig();
  if (!cfg) return null;
  return { provider: cfg.tts.provider, voice: cfg.tts.voice ?? null, model: cfg.tts.model ?? null };
}

export function buildTtsCatalog() {
  const localSupported = localProvidersEnabled();
  return {
    providers: ttsProvidersFor({ localSupported }).map((p) => {
      const key = KEYED.has(p.id) ? lookupVoiceKey(p.id) : undefined;
      return { ...p, hasKey: Boolean(key), masked: key ? maskKey(key) : null };
    }),
    current: currentDefault(),
    localSupported,
  };
}

async function elevenLabsVoices(key: string): Promise<TtsVoiceInfo[]> {
  const res = await fetchImpl("https://api.elevenlabs.io/v1/voices", {
    headers: { "xi-api-key": key },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok)
    throw Object.assign(new Error("voices"), {
      status: res.status,
      body: await res.text().catch(() => ""),
    });
  const j = (await res.json()) as {
    voices?: Array<{
      voice_id?: string;
      name?: string;
      preview_url?: string;
      category?: string;
      labels?: Record<string, string>;
    }>;
  };
  return (j.voices ?? [])
    .filter((v) => v.voice_id && v.name)
    .slice(0, 60)
    .map((v) => ({
      id: v.voice_id!,
      name: v.name!,
      note:
        [
          v.labels?.accent,
          v.labels?.gender,
          v.labels?.description ?? v.labels?.use_case,
          v.category === "cloned" ? "your clone" : "",
        ]
          .filter(Boolean)
          .join(" · ") || undefined,
      previewUrl:
        typeof v.preview_url === "string" && v.preview_url.startsWith("https://")
          ? v.preview_url
          : undefined,
    }));
}

export interface TtsQuota {
  provider: string;
  tier: string | null;
  used: number;
  limit: number;
  remaining: number;
  resetAt: string | null;
  /** Characters left per model at that model's credit cost. */
  charsLeft: Array<{ model: string; label: string; chars: number }>;
  upgradeUrl?: string;
}

export async function elevenLabsQuota(key: string): Promise<TtsQuota> {
  const res = await fetchImpl("https://api.elevenlabs.io/v1/user/subscription", {
    headers: { "xi-api-key": key },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok)
    throw Object.assign(new Error("quota"), {
      status: res.status,
      body: await res.text().catch(() => ""),
    });
  const j = (await res.json()) as {
    tier?: string;
    character_count?: number;
    character_limit?: number;
    next_character_count_reset_unix?: number;
  };
  const used = Number(j.character_count) || 0;
  const limit = Number(j.character_limit) || 0;
  const remaining = Math.max(0, limit - used);
  const info = ttsProviderInfo("elevenlabs")!;
  return {
    provider: "elevenlabs",
    tier: typeof j.tier === "string" ? j.tier : null,
    used,
    limit,
    remaining,
    resetAt: j.next_character_count_reset_unix
      ? new Date(j.next_character_count_reset_unix * 1000).toISOString()
      : null,
    charsLeft: info.models.map((m) => ({
      model: m.id,
      label: m.label,
      chars: charsForCredits(remaining, m),
    })),
    upgradeUrl: info.pricingUrl,
  };
}

function errorOf(provider: string, err: unknown): TtsErrorInfo {
  const e = err as { status?: number; body?: string };
  if (typeof e?.status === "number") return classifyTtsError(provider, e.status, e.body ?? "");
  const p = parseProviderError(err);
  return classifyTtsError(provider, p.status, p.body);
}

export const voiceTtsSetupHandlers: GatewayRequestHandlers = {
  "voice.tts.catalog": async ({ respond }) => {
    respond(true, buildTtsCatalog());
  },

  "voice.tts.voices": async ({ params, respond }) => {
    const provider = String((params as { provider?: unknown })?.provider ?? "");
    const info = ttsProviderInfo(provider);
    if (!info)
      return respond(false, undefined, {
        code: "BAD_PROVIDER",
        message: `unknown provider: ${provider}`,
      });
    if (provider === "elevenlabs") {
      const key = lookupVoiceKey("elevenlabs");
      if (!key) return respond(true, { provider, voices: info.voices, live: false });
      try {
        const voices = await elevenLabsVoices(key);
        return respond(true, {
          provider,
          voices: voices.length ? voices : info.voices,
          live: voices.length > 0,
        });
      } catch (err) {
        return respond(true, {
          provider,
          voices: info.voices,
          live: false,
          error: errorOf(provider, err),
        });
      }
    }
    respond(true, { provider, voices: info.voices, live: false });
  },

  "voice.tts.quota": async ({ params, respond }) => {
    const provider = String((params as { provider?: unknown })?.provider ?? "");
    if (provider !== "elevenlabs")
      return respond(true, {
        provider,
        quota: null,
        reason: "This provider doesn't report usage over its API.",
      });
    const key = lookupVoiceKey("elevenlabs");
    if (!key)
      return respond(true, { provider, quota: null, reason: "No ElevenLabs key saved yet." });
    try {
      respond(true, { provider, quota: await elevenLabsQuota(key) });
    } catch (err) {
      respond(true, { provider, quota: null, error: errorOf(provider, err) });
    }
  },

  "voice.tts.test": async ({ params, respond }) => {
    const p = (params ?? {}) as {
      provider?: unknown;
      voice?: unknown;
      model?: unknown;
      text?: unknown;
    };
    const provider = String(p.provider ?? "") as TtsProviderId;
    if (!SERVER_TTS.has(provider))
      return respond(false, undefined, {
        code: "BAD_PROVIDER",
        message: `unknown provider: ${provider}`,
      });
    if (provider === "native" && !localProvidersEnabled())
      return respond(false, undefined, {
        code: "UNAVAILABLE",
        message: "Kokoro runs on a desktop install — pick a cloud voice here.",
      });
    const info = ttsProviderInfo(provider);
    const text = (
      typeof p.text === "string" && p.text.trim()
        ? p.text.trim()
        : "Hi! This is how I'll sound when I read your replies aloud."
    ).slice(0, TEST_MAX_CHARS);
    const tts: VoiceTtsConfig = {
      provider,
      voice: typeof p.voice === "string" && p.voice ? p.voice : info?.defaultVoice,
      ...(typeof p.model === "string" && /^[\w.:-]{1,64}$/.test(p.model)
        ? { model: p.model }
        : info?.defaultModel
          ? { model: info.defaultModel }
          : {}),
    };
    if (provider !== "native" && !resolveTtsApiKey(tts))
      return respond(true, {
        ok: false,
        error: {
          kind: "bad-key",
          message: `Add your ${info?.label ?? provider} key first.`,
        } satisfies TtsErrorInfo,
      });
    const started = Date.now();
    try {
      const audio = await synthImpl(tts, text);
      if (!audio.length)
        return respond(true, {
          ok: false,
          error: { kind: "other", message: "The provider returned no audio." },
        });
      respond(true, {
        ok: true,
        mime: "audio/mpeg",
        audioBase64: audio.toString("base64"),
        bytes: audio.length,
        ms: Date.now() - started,
        chars: text.length,
      });
    } catch (err) {
      const e = errorOf(provider, err);
      let quota: TtsQuota | null = null;
      if (e.kind === "quota" && provider === "elevenlabs") {
        const key = lookupVoiceKey("elevenlabs");
        if (key) quota = await elevenLabsQuota(key).catch(() => null);
      }
      respond(true, { ok: false, error: e, quota });
    }
  },

  "voice.tts.setDefault": async ({ params, respond }) => {
    const p = (params ?? {}) as { provider?: unknown; voice?: unknown; model?: unknown };
    const provider = String(p.provider ?? "") as TtsProviderId;
    if (!SERVER_TTS.has(provider))
      return respond(false, undefined, {
        code: "BAD_PROVIDER",
        message: `unknown provider: ${provider}`,
      });
    if (provider === "native" && !localProvidersEnabled())
      return respond(false, undefined, {
        code: "UNAVAILABLE",
        message: "Kokoro runs on a desktop install — pick a cloud voice here.",
      });
    const info = ttsProviderInfo(provider);
    const voice =
      typeof p.voice === "string" && p.voice.trim()
        ? p.voice.trim().slice(0, 128)
        : info?.defaultVoice;
    const model =
      typeof p.model === "string" && /^[\w.:-]{1,64}$/.test(p.model) ? p.model : info?.defaultModel;
    if (provider !== "native" && !resolveTtsApiKey({ provider, voice }))
      return respond(false, undefined, {
        code: "NO_KEY",
        message: `Add your ${info?.label ?? provider} key before making it the default.`,
      });
    const base =
      loadVoiceConfig() ??
      normalizeVoiceConfig({ ...DEFAULT_CLOUD_CONFIG, stt: { provider: "native" } });
    const next = normalizeVoiceConfig({
      ...base,
      tts: { provider, voice, ...(model && provider !== "native" ? { model } : {}) },
    });
    saveVoiceConfig(next);
    respond(true, { ok: true, current: currentDefault() });
  },

  "voice.stt.server.status": async ({ respond }) => {
    respond(true, serverWhisperStatus());
  },
};
