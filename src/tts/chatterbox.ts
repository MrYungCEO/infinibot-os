/**
 * Chatterbox (Resemble AI, MIT) — local high-quality TTS engine.
 *
 * Runs as its own OpenAI-compatible server (default http://127.0.0.1:8893,
 * the `chatterbox-tts` systemd --user unit; see docs/voice/chatterbox.md).
 * Shared by every TTS path that can pick it:
 *   - messages.tts / `tts.convert` RPC (src/tts/tts.ts, provider "chatterbox")
 *   - the browser voice proxy /api/voice/tts (src/gateway/server-voice-tts.ts)
 *   - the in-process native provider (src/gateway/voice/providers/native-tts.ts)
 *
 * Kokoro is ALWAYS the fallback: when Chatterbox is down, slow (> timeoutMs)
 * or out of VRAM (server answers 503), callers use Kokoro instead. A short
 * circuit breaker skips Chatterbox for a while after a failure so a dead
 * server never adds its timeout to every reply.
 */

import { restoreClearedVoiceUnit } from "../local-runtimes/gpu-clear.js";
import type { InfinibotConfig } from "../config/config.js";
import type { TtsConfig } from "../config/types.tts.js";

export const DEFAULT_CHATTERBOX_BASE_URL = "http://127.0.0.1:8893";
/** "default" = the model's built-in reference voice (natural, neutral). */
export const DEFAULT_CHATTERBOX_VOICE = "default";
/** Natural conversational, not over-acted. Turbo ignores exaggeration/cfgWeight. */
export const DEFAULT_CHATTERBOX_EXAGGERATION = 0.5;
export const DEFAULT_CHATTERBOX_CFG_WEIGHT = 0.5;
export const DEFAULT_CHATTERBOX_TEMPERATURE = 0.8;
/** Beyond this the reply falls back to Kokoro (a long paragraph takes ~7 s on a 5090). */
export const DEFAULT_CHATTERBOX_TIMEOUT_MS = 20_000;
/** After a failure, skip Chatterbox for this long (fallback is instant meanwhile). */
export const CHATTERBOX_BREAKER_MS = 30_000;

export type ResolvedChatterboxConfig = {
  baseUrl: string;
  voice: string;
  exaggeration: number;
  cfgWeight: number;
  temperature: number;
  timeoutMs: number;
  model: string;
};

function num(v: unknown, min: number, max: number, dflt: number): number {
  return typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : dflt;
}

export function resolveChatterboxConfig(
  raw?: TtsConfig["chatterbox"],
  env: NodeJS.ProcessEnv = process.env,
): ResolvedChatterboxConfig {
  return {
    baseUrl: (
      raw?.baseUrl?.trim() ||
      env.CHATTERBOX_API_URL?.trim() ||
      DEFAULT_CHATTERBOX_BASE_URL
    ).replace(/\/+$/, ""),
    voice: raw?.voice?.trim() || DEFAULT_CHATTERBOX_VOICE,
    exaggeration: num(raw?.exaggeration, 0, 2, DEFAULT_CHATTERBOX_EXAGGERATION),
    cfgWeight: num(raw?.cfgWeight, 0, 1, DEFAULT_CHATTERBOX_CFG_WEIGHT),
    temperature: num(raw?.temperature, 0.05, 2, DEFAULT_CHATTERBOX_TEMPERATURE),
    timeoutMs: num(raw?.timeoutMs, 1000, 120_000, DEFAULT_CHATTERBOX_TIMEOUT_MS),
    model: raw?.model?.trim() || "chatterbox",
  };
}

/** Resolve from a full InfiniBot config (messages.tts.chatterbox). */
export function resolveChatterboxFromConfig(cfg: InfinibotConfig | undefined) {
  return resolveChatterboxConfig(cfg?.messages?.tts?.chatterbox);
}

/** True when the owner picked Chatterbox as the native voice engine
 *  (`voice.native.tts = "chatterbox"`). */
export function isChatterboxNativeEngine(cfg: InfinibotConfig | undefined): boolean {
  return (cfg?.voice as { native?: { tts?: string } } | undefined)?.native?.tts === "chatterbox";
}

// ── Circuit breaker ─────────────────────────────────────────────────────────
let downUntil = 0;
let lastFailure: string | undefined;

export function chatterboxBreakerOpen(now = Date.now()): boolean {
  return now < downUntil;
}
export function markChatterboxDown(reason: string, now = Date.now()): void {
  downUntil = now + CHATTERBOX_BREAKER_MS;
  lastFailure = reason;
}
export function markChatterboxUp(): void {
  downUntil = 0;
}
export function chatterboxLastFailure(): string | undefined {
  return lastFailure;
}
/** Test hook. */
export function resetChatterboxBreaker(): void {
  downUntil = 0;
  lastFailure = undefined;
}

export class ChatterboxUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChatterboxUnavailableError";
  }
}

export type ChatterboxFormat = "mp3" | "wav" | "opus" | "pcm" | "flac" | "aac";

function requestBody(
  text: string,
  config: ResolvedChatterboxConfig,
  opts: { responseFormat: ChatterboxFormat; voice?: string; speed?: number; stream?: boolean },
) {
  return JSON.stringify({
    input: text,
    model: config.model,
    voice: opts.voice?.trim() || config.voice,
    response_format: opts.responseFormat,
    speed: opts.speed && opts.speed > 0 ? opts.speed : 1.0,
    exaggeration: config.exaggeration,
    cfg_weight: config.cfgWeight,
    temperature: config.temperature,
    ...(opts.stream ? { stream: true } : {}),
  });
}

/**
 * Open a synthesis request. Returns the upstream Response (body not yet read)
 * so streaming callers can pipe it. Throws ChatterboxUnavailableError (and
 * trips the breaker) on network errors, timeouts or non-2xx.
 */
export async function chatterboxRequest(params: {
  text: string;
  config: ResolvedChatterboxConfig;
  responseFormat: ChatterboxFormat;
  voice?: string;
  speed?: number;
  stream?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  /** Caller-side cancel (the listener hung up / barged in). Never trips the breaker. */
  signal?: AbortSignal;
}): Promise<Response> {
  if (chatterboxBreakerOpen()) {
    throw new ChatterboxUnavailableError(
      `chatterbox skipped (recent failure: ${lastFailure ?? "unknown"})`,
    );
  }
  const doFetch = params.fetchImpl ?? fetch;
  const timeoutMs = params.timeoutMs ?? params.config.timeoutMs;
  let res: Response;
  try {
    res = await doFetch(`${params.config.baseUrl}/v1/audio/speech`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: requestBody(params.text, params.config, params),
      signal: params.signal
        ? AbortSignal.any([params.signal, AbortSignal.timeout(timeoutMs)])
        : AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (params.signal?.aborted)
      throw new ChatterboxUnavailableError("chatterbox: request cancelled");
    const e = err as Error;
    const why =
      e?.name === "TimeoutError" || e?.name === "AbortError"
        ? `timed out after ${timeoutMs}ms`
        : e?.message || String(err);
    // Clear GPU may have stopped the unit: start it again for the next sentence.
    void restoreClearedVoiceUnit(/chatterbox/i).catch(() => false);
    markChatterboxDown(why);
    throw new ChatterboxUnavailableError(`chatterbox: ${why}`);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    const why = `HTTP ${res.status}${body ? `: ${body.slice(0, 200)}` : ""}`;
    // 503 = server up but no VRAM / model not loadable; 5xx = crash → fall back.
    if (res.status >= 500) markChatterboxDown(why);
    throw new ChatterboxUnavailableError(`chatterbox ${why}`);
  }
  markChatterboxUp();
  return res;
}

/** Buffered synthesis (whole reply). The timeout covers the full body. */
export async function chatterboxTTS(params: {
  text: string;
  config: ResolvedChatterboxConfig;
  responseFormat: ChatterboxFormat;
  voice?: string;
  speed?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<Buffer> {
  const res = await chatterboxRequest(params);
  try {
    return Buffer.from(await res.arrayBuffer());
  } catch (err) {
    const why = `body read failed: ${(err as Error)?.message ?? err}`;
    markChatterboxDown(why);
    throw new ChatterboxUnavailableError(`chatterbox ${why}`);
  }
}

export type ChatterboxHealth = {
  ok: boolean;
  model?: string;
  device?: string;
  loaded?: boolean;
  voices?: string[];
  vram?: { allocated_mb?: number; reserved_mb?: number; free_mb?: number };
  error?: string;
};

export async function probeChatterbox(
  baseUrl: string,
  timeoutMs = 1500,
  fetchImpl: typeof fetch = fetch,
): Promise<ChatterboxHealth> {
  try {
    const res = await fetchImpl(`${baseUrl.replace(/\/+$/, "")}/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const j = (await res.json()) as Omit<ChatterboxHealth, "ok">;
    return { ok: true, ...j };
  } catch (err) {
    return { ok: false, error: (err as Error)?.message ?? String(err) };
  }
}
