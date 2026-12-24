/**
 * Persona TTS: speak a line with a persona's voice binding, with fallback.
 *
 * Which voice: the persona's own voice ONLY when the user turned on "Custom
 * voice for this persona"; otherwise the user's voice (Setup › Voice). Then
 * that binding's fallback (Kokoro), then whatever Setup › Voice uses. Used by the Voice tab preview and by
 * /api/voice/tts when a call names its agent (server-voice-tts.ts).
 */

import { loadConfig } from "../../../config/config.js";
import {
  probeChatterbox,
  chatterboxTTS,
  resolveChatterboxFromConfig,
} from "../../../tts/chatterbox.js";
import { resolvePersonaVoice } from "./persona-resolve.js";
import type { VoicePersona, VoicePersonaTtsBinding } from "./persona-types.js";

export type PersonaSpeech = {
  audio: Buffer;
  mime: string;
  engine: string;
  voice?: string;
  /** "user" = the user's own voice spoke; "custom" = the persona's own voice. */
  voiceMode?: "user" | "custom";
  /** The primary binding failed and a fallback spoke. */
  fellBack: boolean;
  errors: string[];
};

/** Kokoro voices a persona can bind to (the picker list). */
export const KOKORO_PERSONA_VOICES: Array<{ id: string; name: string }> = [
  { id: "af_heart", name: "Heart (US, warm)" },
  { id: "af_bella", name: "Bella (US)" },
  { id: "af_nicole", name: "Nicole (US, soft)" },
  { id: "af_sky", name: "Sky (US)" },
  { id: "am_michael", name: "Michael (US)" },
  { id: "am_adam", name: "Adam (US)" },
  { id: "am_puck", name: "Puck (US, lively)" },
  { id: "am_fenrir", name: "Fenrir (US, deep)" },
  { id: "am_echo", name: "Echo (US)" },
  { id: "bf_emma", name: "Emma (UK)" },
  { id: "bf_isabella", name: "Isabella (UK)" },
  { id: "bm_george", name: "George (UK)" },
  { id: "bm_lewis", name: "Lewis (UK)" },
];

export type PersonaTtsDeps = {
  chatterbox?: (b: VoicePersonaTtsBinding, text: string, format: "mp3" | "wav") => Promise<Buffer>;
  kokoro?: (
    b: VoicePersonaTtsBinding,
    text: string,
    format: "mp3" | "wav",
  ) => Promise<{ audio: Buffer; mime: string }>;
  provider?: (
    b: VoicePersonaTtsBinding,
    text: string,
    format: "mp3" | "wav",
  ) => Promise<{ audio: Buffer; mime: string; engine: string }>;
};

async function drain(stream: AsyncIterable<unknown>, max = 8 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of stream) {
    const b = Buffer.isBuffer(c) ? c : Buffer.from(c as Uint8Array);
    n += b.length;
    if (n > max) break;
    chunks.push(b);
  }
  return Buffer.concat(chunks);
}

async function defaultChatterbox(b: VoicePersonaTtsBinding, text: string, format: "mp3" | "wav") {
  let cfg;
  try {
    cfg = loadConfig();
  } catch {
    cfg = undefined;
  }
  return chatterboxTTS({
    text,
    config: resolveChatterboxFromConfig(cfg),
    responseFormat: format,
    voice: b.voice,
    speed: b.speed,
  });
}

async function defaultKokoro(b: VoicePersonaTtsBinding, text: string, format: "mp3" | "wav") {
  // 1. The Kokoro container / Speaches (OpenAI-compatible, does mp3).
  try {
    const { resolveReachableVoiceUrl, probeVoiceService } =
      await import("../../server-voice-urls.js");
    const ep = await resolveReachableVoiceUrl("kokoro");
    if (await probeVoiceService(ep.url, 1200)) {
      const res = await fetch(`${ep.url}/v1/audio/speech`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "kokoro",
          voice: b.voice || "af_heart",
          input: text,
          response_format: format,
          ...(b.speed ? { speed: b.speed } : {}),
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (res.ok) {
        return {
          audio: Buffer.from(await res.arrayBuffer()),
          mime: format === "wav" ? "audio/wav" : "audio/mpeg",
        };
      }
    }
  } catch {
    /* next */
  }
  // 2. In-process Kokoro (kokoro-js ONNX; WAV only).
  const { createNativeTts } = await import("../providers/native-tts.js");
  const stream = await createNativeTts({ voice: b.voice }).synthesize(text, {
    voice: b.voice,
    speed: b.speed,
    format: "wav",
    engine: "kokoro",
  });
  return { audio: await drain(stream), mime: "audio/wav" };
}

async function defaultProvider(b: VoicePersonaTtsBinding, text: string, format: "mp3" | "wav") {
  const [{ loadVoiceConfig }, { createTtsProvider }] = await Promise.all([
    import("../config.js"),
    import("../providers/registry.js"),
  ]);
  const vc = loadVoiceConfig();
  if (!vc) throw new Error("no voice set up (Setup › Voice)");
  const tts =
    b.engine !== "auto" && b.engine !== vc.tts.provider
      ? { ...vc.tts, provider: b.engine as typeof vc.tts.provider, voice: b.voice }
      : { ...vc.tts, ...(b.voice ? { voice: b.voice } : {}) };
  const p = createTtsProvider(tts);
  const stream = await p.synthesize(text, { voice: tts.voice, format, speed: b.speed });
  return { audio: await drain(stream), mime: p.mimeFor(format), engine: tts.provider };
}

/** Speak `text` with the persona's voice (fallbacks included). */
export async function synthesizePersonaSpeech(
  text: string,
  persona: VoicePersona | undefined,
  opts: {
    format?: "mp3" | "wav";
    deps?: PersonaTtsDeps;
    /** Config to read the user's voice from (default: the live config). */
    cfg?: Parameters<typeof resolvePersonaVoice>[0];
  } = {},
): Promise<PersonaSpeech> {
  const format = opts.format ?? "mp3";
  const d = opts.deps ?? {};
  let cfg = opts.cfg;
  if (!cfg) {
    try {
      cfg = loadConfig();
    } catch {
      cfg = undefined;
    }
  }
  const resolved = resolvePersonaVoice(cfg, persona);
  const binding = resolved.binding;
  const chain: VoicePersonaTtsBinding[] = [
    binding,
    ...(binding.fallback ? [binding.fallback] : []),
    { engine: "auto" },
  ];
  const errors: string[] = [];
  for (let i = 0; i < chain.length; i++) {
    const b = chain[i];
    try {
      if (b.engine === "chatterbox") {
        const audio = await (d.chatterbox ?? defaultChatterbox)(b, text, format);
        return {
          audio,
          mime: format === "wav" ? "audio/wav" : "audio/mpeg",
          engine: "chatterbox",
          voice: b.voice,
          fellBack: i > 0,
          voiceMode: resolved.mode,
          errors,
        };
      }
      if (b.engine === "kokoro") {
        const r = await (d.kokoro ?? defaultKokoro)(b, text, format);
        return {
          ...r,
          engine: "kokoro",
          voice: b.voice || "af_heart",
          fellBack: i > 0,
          voiceMode: resolved.mode,
          errors,
        };
      }
      const r = await (d.provider ?? defaultProvider)(b, text, format);
      return {
        audio: r.audio,
        mime: r.mime,
        engine: r.engine,
        voice: b.voice,
        fellBack: i > 0,
        voiceMode: resolved.mode,
        errors,
      };
    } catch (err) {
      errors.push(
        `${b.engine}${b.voice ? `/${b.voice}` : ""}: ${(err as Error)?.message ?? String(err)}`,
      );
    }
  }
  throw Object.assign(new Error(`no voice could speak this persona: ${errors.join("; ")}`), {
    errors,
  });
}

/** Voices the Voice tab can bind (live Chatterbox reference voices + Kokoro list). */
export async function listPersonaVoices(): Promise<{
  chatterbox: { ok: boolean; voices: string[]; error?: string };
  kokoro: Array<{ id: string; name: string }>;
}> {
  let cfg;
  try {
    cfg = loadConfig();
  } catch {
    cfg = undefined;
  }
  const h = await probeChatterbox(resolveChatterboxFromConfig(cfg).baseUrl, 1500);
  return {
    chatterbox: {
      ok: h.ok,
      voices: h.voices ?? ["default"],
      ...(h.error ? { error: h.error } : {}),
    },
    kokoro: KOKORO_PERSONA_VOICES,
  };
}
