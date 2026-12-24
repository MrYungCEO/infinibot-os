/**
 * User STT settings + live STT status.
 *
 *   ~/.infinibot/voice-stt.json = { language: "en" | "auto" | "<iso>", vocabulary: ["Spectre", ...] }
 *
 * Its own file (not voice.json) on purpose: every voice.json save rewrites the
 * stt block, and the local GPU STT server (scripts/voice/stt-gpu/server.py)
 * re-reads this file per utterance, so an edit applies to the next sentence
 * with no restart of anything.
 *
 * `sttLiveStatus()` asks the server that ACTUALLY answers /api/voice/stt
 * (voice.speachesUrl) which model and device it is running, and warns when
 * that differs from the configured model. On 2026-11-28 config said
 * large-v3-turbo while calls were transcribed by something else.
 */
import * as fs from "node:fs";
import * as path from "node:path";

import { resolveStateDir } from "../../config/paths.js";
import { resolveReachableVoiceUrl } from "../server-voice-urls.js";
import { loadVoiceConfig } from "./config.js";
import { localSttModel } from "./local-setup/wire.js";

export interface SttUserSettings {
  /** ISO code ("en") or "auto" (detect per clip). */
  language: string;
  /** Names / terms Whisper should spell right (biases the decoder). */
  vocabulary: string[];
}

export const DEFAULT_STT_LANGUAGE = "en";
const MAX_TERMS = 80;
const MAX_TERM_LEN = 60;

export function sttSettingsPath(): string {
  return path.join(resolveStateDir(), "voice-stt.json");
}

export function normalizeSttSettings(raw: unknown): SttUserSettings {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const lang = typeof o.language === "string" ? o.language.trim() : "";
  const language = /^(?:auto|[a-z]{2,3}(?:-[A-Za-z]{2})?)$/.test(lang)
    ? lang
    : DEFAULT_STT_LANGUAGE;
  const seen = new Set<string>();
  const vocabulary: string[] = [];
  const list = Array.isArray(o.vocabulary)
    ? o.vocabulary
    : typeof o.vocabulary === "string"
      ? o.vocabulary.split(/[\n,]+/)
      : [];
  for (const v of list) {
    if (typeof v !== "string") continue;
    const t = v.replace(/\s+/g, " ").trim().slice(0, MAX_TERM_LEN);
    if (!t || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    vocabulary.push(t);
    if (vocabulary.length >= MAX_TERMS) break;
  }
  return { language, vocabulary };
}

export function loadSttSettings(file = sttSettingsPath()): SttUserSettings {
  try {
    return normalizeSttSettings(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch {
    // Fall back to the voice.json fields older builds wrote.
    const stt = loadVoiceConfig()?.stt;
    return normalizeSttSettings({ language: stt?.language, vocabulary: stt?.vocabulary });
  }
}

export function saveSttSettings(next: unknown, file = sttSettingsPath()): SttUserSettings {
  const value = normalizeSttSettings(next);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(tmp, file);
  return value;
}

export interface SttLiveStatus {
  /** Model the config says local STT should use. */
  configuredModel: string;
  /** Where /api/voice/stt sends audio. */
  url: string;
  reachable: boolean;
  /** What that server reports it is running (null when it doesn't say). */
  liveModel: string | null;
  device: string | null;
  computeType: string | null;
  language: string | null;
  customVocabulary: number | null;
  lastLatencyMs: number | null;
  lastAudioSec: number | null;
  lastAt: number | null;
  msPerAudioSecP50: number | null;
  cpuFallbacks: number | null;
  /** Human warnings: model mismatch, CPU fallback, unreachable server. */
  warnings: string[];
}

type Health = {
  model?: unknown;
  device?: unknown;
  computeType?: unknown;
  language?: unknown;
  customVocabulary?: unknown;
  warning?: unknown;
  degraded?: unknown;
  configuredDevice?: unknown;
  stats?: {
    cpuFallbacks?: unknown;
    msPerAudioSecP50?: unknown;
    last?: { latencyMs?: unknown; audioSec?: unknown; at?: unknown } | null;
  };
};

const str = (v: unknown) => (typeof v === "string" && v ? v : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Pure: turn a server /health body into the status (unit-tested). */
export function sttStatusFromHealth(
  configuredModel: string,
  url: string,
  health: Health | null,
): SttLiveStatus {
  const warnings: string[] = [];
  const liveModel = str(health?.model);
  const device = str(health?.device);
  if (!health) {
    warnings.push(
      `Speech-to-text server ${url} is not answering. Voice input will fail until it is back.`,
    );
  } else {
    if (liveModel && configuredModel && liveModel !== configuredModel) {
      warnings.push(
        `Configured model is ${configuredModel} but the running listener is ${liveModel}. Calls use ${liveModel}.`,
      );
    }
    if (str(health.warning)) warnings.push(String(health.warning));
    else if (
      device === "cpu" &&
      str(health.configuredDevice) &&
      health.configuredDevice !== "cpu"
    ) {
      warnings.push("Speech-to-text is running on the CPU, not the GPU (slower).");
    }
  }
  const last = health?.stats?.last ?? null;
  return {
    configuredModel,
    url,
    reachable: Boolean(health),
    liveModel,
    device,
    computeType: str(health?.computeType),
    language: str(health?.language),
    customVocabulary: num(health?.customVocabulary),
    lastLatencyMs: num(last?.latencyMs),
    lastAudioSec: num(last?.audioSec),
    lastAt: num(last?.at),
    msPerAudioSecP50: num(health?.stats?.msPerAudioSecP50),
    cpuFallbacks: num(health?.stats?.cpuFallbacks),
    warnings,
  };
}

export async function sttLiveStatus(fetchImpl: typeof fetch = fetch): Promise<SttLiveStatus> {
  const configured = localSttModel();
  const { url } = await resolveReachableVoiceUrl("speaches");
  let health: Health | null = null;
  try {
    const r = await fetchImpl(`${url}/health`, { signal: AbortSignal.timeout(3000) });
    if (r.ok) health = (await r.json().catch(() => ({}))) as Health;
    else health = r.status < 500 ? {} : null;
  } catch {
    health = null;
  }
  // Plain Speaches has no model in /health: ask /v1/models.
  if (health && !str(health.model)) {
    try {
      const r = await fetchImpl(`${url}/v1/models`, { signal: AbortSignal.timeout(3000) });
      const data = (await r.json().catch(() => null)) as { data?: Array<{ id?: unknown }> } | null;
      const ids = (data?.data ?? []).map((m) => str(m.id)).filter((x): x is string => Boolean(x));
      if (ids.length) health.model = ids.includes(configured) ? configured : ids[0];
    } catch {
      /* unknown model */
    }
  }
  return sttStatusFromHealth(configured, url, health);
}
