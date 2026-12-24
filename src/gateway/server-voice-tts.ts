/**
 * Browser-facing TTS proxy.
 *
 * Same-origin so the UI can synthesize without CORS configuration on the
 * upstream service. Default path forwards JSON { voice, input, response_format? }
 * to Kokoro's OpenAI-compatible /v1/audio/speech and streams the audio body
 * straight back.
 *
 * Pass `provider: "elevenlabs"` to route through ElevenLabs instead — used by
 * the voice UI's Jarvis toggle. ElevenLabs needs an API key, sourced from
 * the gateway's config or ELEVENLABS_API_KEY / XI_API_KEY env vars.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";

import { loadConfig } from "../config/config.js";
import {
  chatterboxRequest,
  isChatterboxNativeEngine,
  markChatterboxDown,
  resolveChatterboxFromConfig,
  type ChatterboxFormat,
} from "../tts/chatterbox.js";
import { probeVoiceService, resolveReachableVoiceUrl } from "./server-voice-urls.js";
import { loadVoiceConfig } from "./voice/config.js";
import { createTtsProvider, VoiceConfigError } from "./voice/providers/registry.js";
import {
  personaTtsBinding,
  resolveVoicePersona,
  userVoiceBinding,
} from "./voice/persona/persona-resolve.js";
import { resolveTtsRoute } from "./voice/runtime-status.js";
import { personaDeliveryTts } from "./voice/persona/persona-delivery.js";

// Default voice id for the "Jarvis" preset — ElevenLabs' "Daniel" preset is
// a deep British male voice and the most common stock pick for a Jarvis vibe.
// Override per-request via `voice` if you want a different ElevenLabs voice.
const ELEVENLABS_JARVIS_VOICE_ID = "onwK4e9ZLuTAKqWW03F9";
// Turbo v2.5 trades a hair of quality for ~3× lower TTFB — important for a
// conversational voice UI where the user is staring at the orb.
const ELEVENLABS_DEFAULT_MODEL = "eleven_turbo_v2_5";
const ELEVENLABS_BASE = "https://api.elevenlabs.io";
// Upper bound on a single upstream TTS synthesis request. Sentences are short
// (the voice stream chunks at phrase boundaries), so 15s is generous headroom;
// anything slower is a stuck provider and we want to fail over, not hang.
const TTS_UPSTREAM_TIMEOUT_MS = envMs("INFINIBOT_VOICE_TTS_UPSTREAM_TIMEOUT_MS", 15_000);

/**
 * First-audio budgets for Chatterbox: past this, Kokoro is started NEXT TO
 * the running Chatterbox synthesis and the first engine with audio wins.
 *
 * Chosen from measurements (2026-11-26, raw logs in
 * ~/.infinibot/verification/voice-smooth-2026-11-26/runs/line*): a 52-char
 * line takes Chatterbox ~0.7 s idle and ~1.6-2.0 s under heavy CPU load,
 * while the bundled Kokoro is the CPU image (~1.8 s idle, often >15 s under
 * load). Kokoro also takes CPU that Chatterbox's token loop needs: racing at
 * 1.5 s under CPU load slowed Chatterbox to ~2.7 s and Kokoro never won. So
 * the race starts only when Chatterbox is clearly stuck (2.5 s for a first
 * piece, which is a short clause). Later pieces are prefetched while earlier
 * ones play and get a longer budget. Env overrides for tuning without a rebuild.
 */
export const FIRST_AUDIO_BUDGET_MS = envMs("INFINIBOT_VOICE_FIRST_AUDIO_BUDGET_MS", 2500);
export const LATER_AUDIO_BUDGET_MS = envMs("INFINIBOT_VOICE_LATER_AUDIO_BUDGET_MS", 6000);
/** This many first-piece budget misses in a row → skip Chatterbox for the breaker window. */
const BUDGET_MISSES_TO_TRIP = 2;
let consecutiveBudgetMisses = 0;

function envMs(name: string, dflt: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v >= 200 && v <= 60_000 ? v : dflt;
}

const EXPOSE_HEADERS = "X-TTS-Engine, X-TTS-First-Audio-Ms";

/** Short correlation tag for the per-piece log lines (client X-Voice-Turn / X-Voice-Seq). */
function pieceTag(req: IncomingMessage): string {
  const turn = String(req.headers["x-voice-turn"] ?? "")
    .replace(/[^\w-]/g, "")
    .slice(0, 24);
  const seq = String(req.headers["x-voice-seq"] ?? "")
    .replace(/\D/g, "")
    .slice(0, 4);
  return turn ? ` turn=${turn}${seq ? ` seq=${seq}` : ""}` : "";
}

/**
 * True when `v` is a local/placeholder voice name that must NOT be forwarded to
 * a cloud provider. Covers the OpenAI/Kokoro placeholders ("onyx", "coral") and
 * the Kokoro `xx_name` voice id pattern (e.g. "am_puck", "af_sky"). Cloud voice
 * ids (ElevenLabs 20-char mixed-case ids; OpenAI single words other than the
 * placeholders) don't match, so legitimate cloud overrides still pass through.
 */
function isLocalPlaceholderVoice(v: unknown): boolean {
  if (typeof v !== "string" || !v.trim()) return true;
  const s = v.trim();
  return s === "onyx" || s === "coral" || /^[a-z]{2}_[a-z]+$/.test(s);
}

function resolveElevenLabsKey(): string | undefined {
  // The gateway's tts.ts resolver reads config.elevenlabs.apiKey too, but it
  // requires the full ResolvedTtsConfig. For this lightweight proxy the env
  // vars are enough — if a user has the key in infinibot.json instead, they
  // can either also export it or we can extend this later.
  return process.env.ELEVENLABS_API_KEY || process.env.XI_API_KEY || undefined;
}

export async function handleVoiceTtsRequest(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  if (!req.url?.startsWith("/api/voice/tts")) return false;

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    });
    res.end();
    return true;
  }

  if (req.method !== "POST") {
    res.writeHead(405, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Method not allowed" }));
    return true;
  }

  try {
    let body = "";
    for await (const chunk of req) body += chunk;

    const data = JSON.parse(body || "{}");
    const input = typeof data.input === "string" ? data.input.slice(0, 2000) : "";
    let provider = typeof data.provider === "string" ? data.provider : "kokoro";
    let voice = typeof data.voice === "string" && data.voice.trim() ? data.voice : "onyx";
    // A voice call that names its agent speaks with the USER's voice (Setup ›
    // Voice): a persona only changes the wording. Only a persona the user set
    // to "Custom voice for this persona" brings its own engine + voice + speed
    // (Kokoro fallback). An explicit request voice wins over both.
    let chatterboxVoice: string | undefined;
    let chatterboxSpeed: number | undefined;
    const personaTts =
      typeof data.agentId === "string" &&
      data.agentId &&
      !(typeof data.voice === "string" && data.voice.trim())
        ? personaBindingFor(data.agentId, personaIdOf(data), channelOf(data))
        : undefined;
    // A persona's own speech speed, with the user's voice (custom voices carry it in the binding).
    if (
      !personaTts &&
      typeof data.speed !== "number" &&
      typeof data.agentId === "string" &&
      data.agentId
    ) {
      const speed = personaSpeedFor(data.agentId, personaIdOf(data), channelOf(data));
      if (speed !== undefined) data.speed = speed;
    }
    // "Energy: loud" persona: at least the loud speed and the most intense
    // Chatterbox expression we allow (persona-delivery.ts).
    const delivery =
      typeof data.agentId === "string" && data.agentId
        ? personaDeliveryFor(data.agentId, personaIdOf(data), channelOf(data))
        : { loud: false as const };
    if (personaTts) {
      if (personaTts.engine === "chatterbox") {
        provider = "chatterbox";
        chatterboxVoice = personaTts.voice;
        chatterboxSpeed = personaTts.speed;
        if (personaTts.fallback?.engine === "kokoro" && personaTts.fallback.voice) {
          voice = personaTts.fallback.voice;
        }
        if (typeof data.speed !== "number")
          data.speed = personaTts.fallback?.speed ?? personaTts.speed;
      } else if (personaTts.engine === "kokoro") {
        provider = "kokoro-only";
        if (personaTts.voice) voice = personaTts.voice;
        if (typeof data.speed !== "number" && personaTts.speed) data.speed = personaTts.speed;
      } else {
        if (personaTts.voice) {
          voice = personaTts.voice;
          data.voice = personaTts.voice;
        }
        if (typeof data.speed !== "number" && personaTts.speed) data.speed = personaTts.speed;
      }
    } else if (
      typeof data.agentId === "string" &&
      data.agentId &&
      !(typeof data.voice === "string" && data.voice.trim())
    ) {
      // The user's voice: if Kokoro has to cover a piece, use the Kokoro voice
      // that matches it (jarvis-bm_george → bm_george), not a stock default.
      const uv = userKokoroFallbackVoice();
      if (uv) voice = uv;
    }
    if (delivery.loud) {
      const speedNow = typeof data.speed === "number" ? data.speed : undefined;
      const loudSpeed = personaDeliveryTts({ delivery: "loud" }, speedNow).speed;
      data.speed = loudSpeed;
      if (chatterboxSpeed !== undefined) chatterboxSpeed = Math.max(chatterboxSpeed, loudSpeed!);
    }
    const chatterboxExpression = delivery.loud
      ? { exaggeration: delivery.exaggeration, cfgWeight: delivery.cfgWeight }
      : undefined;
    const responseFormat = typeof data.response_format === "string" ? data.response_format : "mp3";
    // Voice calls mark a reply's first piece (tight first-audio budget) and
    // pin a reply to Kokoro after a fallback (no voice switch mid-reply).
    const firstPiece = data.first === true;
    const pinnedEngine = typeof data.engine === "string" ? data.engine : "";
    const tag = pieceTag(req);

    if (!input) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "input required" }));
      return true;
    }

    // ── Runtime router ───────────────────────────────────────────────────
    // resolveTtsRoute() is the single decision point (cloud / native / docker
    // / unconfigured). Only mode==='docker' falls through to the legacy
    // Kokoro/ElevenLabs proxy below. An unconfigured stack — or a cloud
    // provider with no key — fails here with a specific error instead of
    // silently defaulting to the Kokoro docker container.
    const route = resolveTtsRoute();
    // A persona bound to Chatterbox tries it first on any route (local engine).
    if (provider === "chatterbox" && route.kind !== "docker") {
      const outcome = await tryChatterboxStream({
        input,
        voice,
        responseFormat,
        speed: chatterboxSpeed,
        kokoroSpeed: typeof data.speed === "number" ? data.speed : undefined,
        chatterboxVoice,
        chatterboxExpression,
        forced: true,
        first: firstPiece,
        tag,
        res,
      });
      if (outcome === "streamed" || outcome === "cancelled") return true;
    }
    if (route.kind !== "docker") {
      if (route.error || !route.cfg) {
        res.writeHead(503, {
          "Content-Type": "application/json",
        });
        res.end(JSON.stringify({ error: route.error ?? "TTS not configured" }));
        return true;
      }
      try {
        const ttsProvider = createTtsProvider(route.cfg.tts);
        const stream = await ttsProvider.synthesize(input, {
          // Honor a per-request voice override, BUT ignore local/placeholder
          // voice names when this route resolved to a CLOUD provider. The UI's
          // Kokoro path posts Kokoro voice names (e.g. "am_puck", "coral") that
          // ElevenLabs/OpenAI don't have — forwarding them 404s and silences
          // read-aloud. Treat "onyx"/"coral" and the Kokoro `xx_name` pattern as
          // "use the configured cloud voice".
          voice: isLocalPlaceholderVoice(data.voice) ? undefined : (data.voice as string),
          format: (responseFormat as "mp3" | "wav" | "pcm" | "opus") || "mp3",
          speed: typeof data.speed === "number" ? data.speed : undefined,
        });
        res.writeHead(200, {
          "Content-Type": ttsProvider.mimeFor(responseFormat),
          "Cache-Control": "no-cache",
        });
        stream.pipe(res);
        return true;
      } catch (err) {
        const status = err instanceof VoiceConfigError ? 503 : 502;
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            error: `voice TTS (${route.provider}): ${(err as Error).message}`,
          }),
        );
        return true;
      }
    }

    // ── ElevenLabs branch (Jarvis voice) ─────────────────────────────────
    if (provider === "elevenlabs") {
      const apiKey = resolveElevenLabsKey();
      if (!apiKey) {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            error: "ELEVENLABS_API_KEY not set on gateway",
            hint: "Add it to your environment or infinibot config and restart the gateway.",
          }),
        );
        return true;
      }

      const voiceId = voice && voice !== "onyx" ? voice : ELEVENLABS_JARVIS_VOICE_ID;
      const modelId =
        typeof data.model_id === "string" && data.model_id.trim()
          ? data.model_id
          : ELEVENLABS_DEFAULT_MODEL;
      // ElevenLabs offers a streaming endpoint that emits bytes as the
      // model generates — keeps first-audio latency down for long replies.
      const upstream = await fetch(
        `${ELEVENLABS_BASE}/v1/text-to-speech/${voiceId}/stream?optimize_streaming_latency=2&output_format=mp3_44100_128`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "audio/mpeg",
            "xi-api-key": apiKey,
          },
          body: JSON.stringify({
            text: input,
            model_id: modelId,
            voice_settings: {
              stability: 0.45,
              similarity_boost: 0.8,
              style: 0.0,
              use_speaker_boost: true,
            },
          }),
          // Bound the upstream so a hung provider can't stall the browser's
          // serial TTS queue forever (which would silence the whole reply).
          // On timeout this throws → caller falls back to the other provider.
          signal: AbortSignal.timeout(TTS_UPSTREAM_TIMEOUT_MS),
        },
      );

      if (!upstream.ok || !upstream.body) {
        const errBody = await upstream.text().catch(() => "");
        res.writeHead(upstream.status || 502, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({ error: `elevenlabs ${upstream.status}: ${errBody.slice(0, 200)}` }),
        );
        return true;
      }

      res.writeHead(200, {
        "Content-Type": "audio/mpeg",
        "Cache-Control": "no-cache",
      });
      Readable.fromWeb(upstream.body as any).pipe(res);
      return true;
    }

    // ── Chatterbox branch (voice.native.tts = "chatterbox") ──────────────
    // High-quality local engine on its own GPU server. Streams sentence by
    // sentence. Slow → Kokoro races it (first audio wins); down → Kokoro.
    let kokoroEngine = "kokoro";
    if ((provider === "kokoro" || provider === "chatterbox") && pinnedEngine !== "kokoro") {
      const outcome = await tryChatterboxStream({
        input,
        voice,
        responseFormat,
        speed: chatterboxSpeed ?? (typeof data.speed === "number" ? data.speed : undefined),
        kokoroSpeed: typeof data.speed === "number" ? data.speed : undefined,
        chatterboxVoice,
        chatterboxExpression,
        forced: provider === "chatterbox",
        first: firstPiece,
        tag,
        res,
      });
      if (outcome === "streamed" || outcome === "cancelled") return true;
      if (outcome === "fallback") kokoroEngine = "kokoro-fallback";
    }
    const kokoroStarted = Date.now();

    // ── Kokoro branch (default) ──────────────────────────────────────────
    const kreq = await buildKokoroRequest({
      voice,
      input,
      responseFormat,
      speed: typeof data.speed === "number" ? data.speed : undefined,
    });
    const upstream = await fetch(kreq.url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: kreq.body,
      // Bound the upstream so a hung/unreachable Kokoro container can't stall
      // the browser's serial TTS queue forever. The timeout covers the body:
      // a stall mid-stream ends the response with an error (never a hang).
      signal: AbortSignal.timeout(TTS_UPSTREAM_TIMEOUT_MS),
    });

    if (!upstream.ok || !upstream.body) {
      const errBody = await upstream.text().catch(() => "");
      res.writeHead(upstream.status || 502, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: `kokoro ${upstream.status}: ${errBody.slice(0, 200)}` }));
      return true;
    }

    const contentType = upstream.headers.get("content-type") || audioMimeFor(responseFormat);
    res.writeHead(200, {
      "Content-Type": contentType,
      "Cache-Control": "no-cache",
      "X-TTS-Engine": kokoroEngine,
      "Access-Control-Expose-Headers": EXPOSE_HEADERS,
    });
    console.info(
      `[VoiceTts] engine=${kokoroEngine}${tag} chars=${input.length} headersMs=${Date.now() - kokoroStarted}`,
    );

    Readable.fromWeb(upstream.body as any)
      .on("error", (err) => {
        // pipe() does not end the response on a source error: without this a
        // stalled Kokoro left the caller waiting forever (seen under CPU load).
        console.warn(`[VoiceTts] kokoro stream aborted${tag}: ${(err as Error).message}`);
        res.destroy(err as Error);
      })
      .pipe(res);
    return true;
  } catch (err: any) {
    console.error("[VoiceTts] proxy error:", err?.message || err);
    if (!res.headersSent) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "TTS proxy failed" }));
    }
    return true;
  }
}

const personaIdOf = (data: { personaId?: unknown }) =>
  typeof data.personaId === "string" && data.personaId ? data.personaId : undefined;
/** The call's channel (voice provider id); the Voice page's own calls are "local". */
const channelOf = (data: { channel?: unknown }) =>
  typeof data.channel === "string" && data.channel ? data.channel.slice(0, 40) : "local";

/** The Kokoro voice matching the user's own voice (null-safe; never throws). */
function userKokoroFallbackVoice(): string | undefined {
  try {
    const b = userVoiceBinding(loadConfig());
    return b.engine === "kokoro" ? b.voice : b.fallback?.voice;
  } catch {
    return undefined;
  }
}

/** The agent's active persona's OWN voice binding, only in custom mode (null-safe). */
function personaBindingFor(agentId: string, personaId?: string, channel?: string) {
  try {
    const r = resolveVoicePersona(loadConfig(), agentId, personaId, channel);
    return personaTtsBinding(r?.persona);
  } catch {
    return undefined;
  }
}

/** The active persona's delivery TTS settings ("Energy: loud"; null-safe). */
function personaDeliveryFor(agentId: string, personaId?: string, channel?: string) {
  try {
    return personaDeliveryTts(
      resolveVoicePersona(loadConfig(), agentId, personaId, channel)?.persona,
    );
  } catch {
    return { loud: false as const };
  }
}

/** Chatterbox config with a persona's expression overrides (exported for tests). */
export function withChatterboxExpression<T extends { exaggeration: number; cfgWeight: number }>(
  config: T,
  expr: { exaggeration?: number; cfgWeight?: number } | undefined,
): T {
  if (!expr) return config;
  return {
    ...config,
    ...(typeof expr.exaggeration === "number" ? { exaggeration: expr.exaggeration } : {}),
    ...(typeof expr.cfgWeight === "number" ? { cfgWeight: expr.cfgWeight } : {}),
  };
}

/** The active persona's speech speed (applies with the user's voice too; null-safe). */
function personaSpeedFor(agentId: string, personaId?: string, channel?: string) {
  try {
    return resolveVoicePersona(loadConfig(), agentId, personaId, channel)?.persona.speechSpeed;
  } catch {
    return undefined;
  }
}

/**
 * Where and how to ask Kokoro for `input`. Honors the satellite-wide voice
 * node toggle with automatic fallback (local Docker Kokoro or the master's,
 * whichever is selected; the other when that side is down), and uses the
 * local Speaches container's Kokoro (ONNX) when no Kokoro container answers.
 */
async function buildKokoroRequest(p: {
  voice: string;
  input: string;
  responseFormat: string;
  speed?: number;
}): Promise<{ url: string; body: string }> {
  const kokoroEndpoint = await resolveReachableVoiceUrl("kokoro");
  let base = kokoroEndpoint.url;
  if (kokoroEndpoint.fellBack) {
    console.warn(
      `[VoiceTts] preferred voice node "${kokoroEndpoint.preferred}" unreachable — fell back to "${kokoroEndpoint.node}" (${base})`,
    );
  }
  const body: Record<string, unknown> = {
    model: "kokoro",
    voice: p.voice,
    input: p.input,
    response_format: p.responseFormat,
    stream: true,
  };
  if (p.speed !== undefined) body.speed = p.speed;
  if (!(await probeVoiceService(base, 1500))) {
    const speaches = await resolveSpeachesKokoro();
    if (speaches) {
      base = speaches.url;
      body.model = speaches.model;
      delete body.stream;
      // Speaches has no OpenAI voice-name aliases ("onyx"): use the
      // configured Kokoro voice (voice.json tts.voice) for a placeholder.
      if (!/^[a-z]{2}_[a-z]+$/.test(p.voice)) {
        const configured = loadVoiceConfig()?.tts.voice ?? "";
        body.voice = /^[a-z]{2}_[a-z]+$/.test(configured) ? configured : "af_heart";
      }
    }
  }
  return { url: `${base}/v1/audio/speech`, body: JSON.stringify(body) };
}

/** An engine whose first real audio has arrived (not just headers / a WAV header). */
type FirstAudio = {
  engine: "chatterbox" | "kokoro";
  contentType: string;
  head: Uint8Array[];
  reader: ReadableStreamDefaultReader<Uint8Array>;
  ctl: AbortController;
  firstAudioMs: number;
};

/** Read until the body carries audio: past the 44-byte RIFF header for WAV, any bytes otherwise. */
async function readToFirstAudio(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  fmt: string,
): Promise<Uint8Array[] | null> {
  const min = fmt === "wav" ? 45 : 1;
  const head: Uint8Array[] = [];
  let n = 0;
  while (n < min) {
    const { value, done } = await reader.read();
    if (done) return null;
    if (value?.byteLength) {
      head.push(value);
      n += value.byteLength;
    }
  }
  return head;
}

async function openFirstAudio(
  engine: FirstAudio["engine"],
  started: number,
  ctl: AbortController,
  fmt: string,
  open: () => Promise<Response>,
): Promise<FirstAudio> {
  const upstream = await open();
  if (!upstream.ok || !upstream.body) {
    const body = await upstream.text().catch(() => "");
    throw new Error(`${engine} HTTP ${upstream.status}${body ? `: ${body.slice(0, 120)}` : ""}`);
  }
  const reader = upstream.body.getReader();
  const head = await readToFirstAudio(reader, fmt).catch((err) => {
    void reader.cancel().catch(() => undefined);
    throw err;
  });
  if (!head) throw new Error(`${engine} returned no audio`);
  return {
    engine,
    contentType: upstream.headers.get("content-type") || audioMimeFor(fmt),
    head,
    reader,
    ctl,
    firstAudioMs: Date.now() - started,
  };
}

/** Resolves with the first engine to produce audio; null when every one failed or `capMs` passed. */
function firstToAudio(
  tries: Array<Promise<FirstAudio>>,
  capMs: number,
  onError: (err: Error) => void,
): Promise<FirstAudio | null> {
  return new Promise((resolve) => {
    let pending = tries.length;
    let settled = false;
    const settle = (a: FirstAudio | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(a);
    };
    const timer = setTimeout(() => settle(null), Math.max(0, capMs));
    for (const t of tries) {
      t.then(settle, (err: Error) => {
        if (!settled) onError(err);
        if (--pending === 0) settle(null);
      });
    }
  });
}

function dropAudio(a: FirstAudio | null | undefined): void {
  if (!a) return;
  a.ctl.abort();
  void a.reader.cancel().catch(() => undefined);
}

/**
 * Stream Chatterbox audio to `res` when it is the selected native engine (or
 * explicitly requested), racing Kokoro when it is slow.
 *
 * Chatterbox's streaming response sends headers at once and the first audio
 * only after the first sentence is synthesized, so the gateway waits for the
 * first AUDIO bytes (the real first-audio time) before committing a response.
 *
 *   - audio within the budget → Chatterbox streams (the normal case);
 *   - Chatterbox down / errors → "fallback": the caller speaks it with Kokoro;
 *   - past the budget → Kokoro is started NEXT TO Chatterbox and whichever
 *     produces audio first is streamed, the other is cancelled. Kokoro here is
 *     a CPU engine (measured ~1.8 s for a 52-char line idle, >15 s under CPU
 *     load, vs ~0.7 s / ~1.3 s for Chatterbox), so cancelling Chatterbox at the
 *     budget would make a slow line slower; racing can only make it faster.
 *     Nothing within TTS_UPSTREAM_TIMEOUT_MS → 504, and the browser's own
 *     fallback voice covers the piece.
 *
 * `res` is untouched unless the outcome is "streamed". If the listener goes
 * away (hung up / barged in) every upstream synthesis is cancelled too, so
 * the GPU moves on to the next reply instead of finishing audio nobody hears.
 */
async function tryChatterboxStream(params: {
  input: string;
  /** Kokoro voice, used when Kokoro races a slow Chatterbox. */
  voice: string;
  responseFormat: string;
  speed?: number;
  /** Kokoro speed for the race (persona fallback speed); default = `speed`. */
  kokoroSpeed?: number;
  /** Chatterbox reference voice (persona binding); default = the configured one. */
  chatterboxVoice?: string;
  /** Expression overrides ("Energy: loud" persona); default = the configured ones. */
  chatterboxExpression?: { exaggeration?: number; cfgWeight?: number };
  forced: boolean;
  first?: boolean;
  tag?: string;
  res: ServerResponse;
}): Promise<"streamed" | "skipped" | "fallback" | "cancelled"> {
  let cfg: ReturnType<typeof loadConfig> | undefined;
  try {
    cfg = loadConfig();
  } catch {
    cfg = undefined;
  }
  if (!params.forced && !isChatterboxNativeEngine(cfg)) return "skipped";
  const fmt = (["mp3", "wav", "opus", "pcm", "flac", "aac"] as const).includes(
    params.responseFormat as ChatterboxFormat,
  )
    ? (params.responseFormat as ChatterboxFormat)
    : "mp3";
  const { res } = params;
  const tag = params.tag ?? "";
  const started = Date.now();
  const budgetMs = params.first ? FIRST_AUDIO_BUDGET_MS : LATER_AUDIO_BUDGET_MS;
  const cbCtl = new AbortController();
  let kCtl: AbortController | undefined;
  let closed = false;
  const onClose = () => {
    if (res.writableFinished) return;
    closed = true;
    cbCtl.abort();
    kCtl?.abort();
  };
  res.once("close", onClose);
  const cb = openFirstAudio("chatterbox", started, cbCtl, fmt, () =>
    chatterboxRequest({
      text: params.input,
      config: withChatterboxExpression(
        resolveChatterboxFromConfig(cfg),
        params.chatterboxExpression,
      ),
      responseFormat: fmt,
      speed: params.speed,
      ...(params.chatterboxVoice ? { voice: params.chatterboxVoice } : {}),
      stream: true,
      signal: cbCtl.signal,
    }),
  );
  let kokoro: Promise<FirstAudio> | undefined;
  let winner: FirstAudio | null = null;
  try {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const early = await Promise.race([
      cb.then(
        (a) => ({ kind: "audio" as const, a }),
        (err: Error) => ({ kind: "error" as const, err }),
      ),
      new Promise<{ kind: "budget" }>((resolve) => {
        timer = setTimeout(() => resolve({ kind: "budget" }), budgetMs);
      }),
    ]).finally(() => clearTimeout(timer));
    if (closed) {
      if (early.kind === "audio") dropAudio(early.a);
      return "cancelled";
    }
    if (early.kind === "error") {
      console.warn(`[VoiceTts] engine=kokoro-fallback${tag} reason=${early.err.message}`);
      return "fallback";
    }
    let late = false;
    if (early.kind === "audio") {
      winner = early.a;
    } else {
      // Slow: race Kokoro against the Chatterbox synthesis already running.
      late = true;
      kCtl = new AbortController();
      const kSignal = AbortSignal.any([kCtl.signal, AbortSignal.timeout(TTS_UPSTREAM_TIMEOUT_MS)]);
      const kc = kCtl;
      kokoro = openFirstAudio("kokoro", started, kc, fmt, async () => {
        const kreq = await buildKokoroRequest({
          voice: params.voice,
          input: params.input,
          responseFormat: fmt,
          speed: params.kokoroSpeed ?? params.speed,
        });
        return fetch(kreq.url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: kreq.body,
          signal: kSignal,
        });
      });
      console.warn(
        `[VoiceTts] race${tag} reason=first-audio>${budgetMs}ms chars=${params.input.length} (kokoro started next to chatterbox)`,
      );
      winner = await firstToAudio(
        [cb, kokoro],
        TTS_UPSTREAM_TIMEOUT_MS - (Date.now() - started),
        (err) => {
          if (!closed) console.warn(`[VoiceTts] race${tag} loser-error=${err.message}`);
        },
      );
      // Whoever lost (or is still synthesizing) is cancelled, including a
      // late finisher that resolves after the winner was picked.
      for (const p of [cb, kokoro])
        void p.then(
          (a) => a !== winner && dropAudio(a),
          () => undefined,
        );
      if (!winner) {
        cbCtl.abort();
        kCtl.abort();
      } else if (winner.engine === "kokoro") {
        cbCtl.abort();
      } else {
        kCtl.abort();
      }
      if (closed) {
        dropAudio(winner);
        return "cancelled";
      }
      if (!winner) {
        console.warn(
          `[VoiceTts] engine=none${tag} reason=no-audio-within-${TTS_UPSTREAM_TIMEOUT_MS}ms chars=${params.input.length}`,
        );
        res.writeHead(504, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "no TTS engine produced audio in time" }));
        return "streamed";
      }
      if (params.first) {
        if (winner.engine === "kokoro" && ++consecutiveBudgetMisses >= BUDGET_MISSES_TO_TRIP) {
          consecutiveBudgetMisses = 0;
          markChatterboxDown(
            `kokoro beat chatterbox to first audio twice in a row (>${budgetMs}ms)`,
          );
        } else if (winner.engine === "chatterbox") {
          consecutiveBudgetMisses = 0;
        }
      }
    }
    if (params.first && !late) consecutiveBudgetMisses = 0;
    const engineHeader =
      winner.engine === "kokoro" ? "kokoro-fallback" : late ? "chatterbox-late" : "chatterbox";
    res.writeHead(200, {
      "Content-Type": winner.contentType,
      "Cache-Control": "no-cache",
      "X-TTS-Engine": engineHeader,
      "X-TTS-First-Audio-Ms": String(winner.firstAudioMs),
      "Access-Control-Expose-Headers": EXPOSE_HEADERS,
    });
    let bytes = 0;
    for (const chunk of winner.head) {
      bytes += chunk.byteLength;
      res.write(chunk);
    }
    // Pump the rest with backpressure; the event loop is free between reads.
    for (;;) {
      const { value, done } = await winner.reader.read();
      if (done || closed) break;
      bytes += value.byteLength;
      if (!res.write(value)) await new Promise<void>((r) => res.once("drain", () => r()));
    }
    res.end();
    console.info(
      `[VoiceTts] engine=${engineHeader}${tag} first=${params.first ? 1 : 0} chars=${params.input.length} firstAudioMs=${winner.firstAudioMs} totalMs=${Date.now() - started} bytes=${bytes}`,
    );
    return "streamed";
  } catch (err) {
    dropAudio(winner);
    if (closed && !res.headersSent) return "cancelled";
    if (res.headersSent) {
      console.warn(
        `[VoiceTts] ${winner?.engine ?? "tts"} stream aborted${tag}: ${(err as Error).message}`,
      );
      res.destroy(err as Error);
      return "streamed";
    }
    console.warn(`[VoiceTts] engine=kokoro-fallback${tag} reason=${(err as Error).message}`);
    return "fallback";
  } finally {
    res.off("close", onClose);
  }
}

/** Speaches' Kokoro TTS model, cached per URL (model ids differ per image: fp16 / fp32). */
let speachesKokoro: { url: string; model: string; at: number } | null = null;
export async function resolveSpeachesKokoro(): Promise<{ url: string; model: string } | null> {
  const { url } = await resolveReachableVoiceUrl("speaches");
  const base = url.replace(/\/+$/, "");
  if (
    speachesKokoro &&
    speachesKokoro.url === base &&
    Date.now() - speachesKokoro.at < 5 * 60_000
  ) {
    return speachesKokoro;
  }
  try {
    const res = await fetch(`${base}/v1/models`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return null;
    const body = (await res.json()) as { data?: Array<{ id?: string }> };
    const preferred = process.env.SPEACHES_TTS_MODEL?.trim();
    const ids = (body.data ?? []).map((m) => m.id ?? "").filter(Boolean);
    const model =
      (preferred && ids.includes(preferred) ? preferred : ids.find((id) => /kokoro/i.test(id))) ??
      null;
    if (!model) return null;
    speachesKokoro = { url: base, model, at: Date.now() };
    return speachesKokoro;
  } catch {
    return null;
  }
}

function audioMimeFor(format: string): string {
  switch (format) {
    case "mp3":
      return "audio/mpeg";
    case "wav":
      return "audio/wav";
    case "opus":
      return "audio/opus";
    case "pcm":
      return "audio/pcm";
    default:
      return "application/octet-stream";
  }
}
