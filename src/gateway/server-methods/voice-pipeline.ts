/**
 * Voice pipeline RPCs behind Setup › Voice (Local + Cloud side by side).
 *
 *   voice.local.pipeline   live per-component status (stt / tts), GPU + RAM,
 *                          warnings, last self-test
 *   voice.local.start      { component?: "stt"|"tts"|"all", engine?, cpuOnly? }
 *                          one button for the whole local pipeline; nothing
 *                          installed → the one-click setup with live download %
 *   voice.local.stop       { component? }
 *   voice.local.restart    { component? }
 *   voice.local.selfTest   speak a phrase with the chosen voice, transcribe it
 *                          back with the chosen speech-to-text
 *   voice.local.gpuFix     { fix: "cpu" | "smaller-model" | "retry" }
 *   voice.local.autoStart  { enabled } — start local voice with the gateway
 *   voice.keys.status      which cloud voice providers have a key (masked)
 *   voice.keys.set         { provider, apiKey } validate (free listing call)
 *                          then save into InfiniBot's API keys
 *   voice.keys.delete      { provider }
 *   voice.pipeline.get     the chosen STT + TTS and where each runs
 *   voice.pipeline.set     { stt?: {provider, model?}, tts?: {provider, voice?} }
 *
 * Status changes stream on the existing `voice.local.progress` event as
 * `{ ...setupState, pipeline }`.
 *
 * Node-local and owner/admin only (not in the READ/WRITE method sets). On
 * InfiniBot Cloud the local methods say local voice isn't available there;
 * cloud keys and the pipeline choice work everywhere.
 */

import { localProvidersEnabled } from "../../open-core/hosted-compat/config.js";
import { probeChatterbox, resolveChatterboxFromConfig } from "../../tts/chatterbox.js";
import {
  getNativeTtsEngine,
  setNativeTtsEngine,
  type NativeTtsEngine,
} from "../../voice/config.js";
import { loadConfig } from "../../config/config.js";
import {
  STT_ENV_KEYS,
  TTS_ENV_KEYS,
  VOICE_STT_CATALOG,
  VOICE_TTS_CATALOG,
  loadVoiceConfig,
  normalizeVoiceConfig,
  resolveVoiceKey,
  saveVoiceConfig,
  type SttProviderId,
  type TtsProviderId,
  type VoiceConfig,
} from "../voice/config.js";
import {
  VOICE_KEY_CAPABILITIES,
  VOICE_KEY_PROVIDERS,
  deleteVoiceKey,
  isVoiceKeyProvider,
  maskKey,
  saveVoiceKey,
} from "../voice/voice-keys.js";
import { validateCloudVoiceKey } from "../../voice/validate.js";
import { getLocalVoiceSetup } from "../voice/local-setup/runner.js";
import {
  getLocalVoicePipeline,
  type ComponentId,
  type PipelineStatus,
} from "../voice/local-setup/pipeline.js";
import { VOICE_LOCAL_PROGRESS_EVENT } from "./voice-local-setup.js";
import {
  loadSttSettings,
  saveSttSettings,
  sttLiveStatus,
  sttSettingsPath,
} from "../voice/stt-settings.js";
import type { GatewayRequestHandlerOptions, GatewayRequestHandlers } from "./types.js";

const CLOUD_ONLY = {
  supported: false,
  reason: "cloud",
  message:
    "Local voice runs on InfiniBot on your own computer. Here, add a cloud voice key (OpenAI, ElevenLabs, Deepgram, Groq or Cartesia) instead.",
};

let subscribed = false;
async function subscribe(opts: GatewayRequestHandlerOptions): Promise<void> {
  if (subscribed) return;
  subscribed = true;
  const pipeline = await getLocalVoicePipeline();
  const send = (p: PipelineStatus) => {
    try {
      opts.context.broadcast(
        VOICE_LOCAL_PROGRESS_EVENT,
        { ...getLocalVoiceSetup().status(), pipeline: p },
        { dropIfSlow: true },
      );
    } catch {
      /* ui may be gone */
    }
  };
  pipeline.onChange(send);
  // Setup job progress (downloads) → refreshed component statuses.
  let pending: ReturnType<typeof setTimeout> | null = null;
  getLocalVoiceSetup().onChange(() => {
    if (pending) return;
    pending = setTimeout(() => {
      pending = null;
      void pipeline.status({ gpu: false }).then(send, () => undefined);
    }, 400);
  });
}

function component(v: unknown): ComponentId | "all" {
  return v === "stt" || v === "tts" ? v : "all";
}

const STT_IDS = new Set<string>(["native", ...VOICE_STT_CATALOG.map((p) => p.id)]);
const TTS_IDS = new Set<string>(["native", ...VOICE_TTS_CATALOG.map((p) => p.id)]);

/** Pure: apply a pipeline choice to voice.json (keys are never written here). */
export function applyPipelineChoice(
  prev: VoiceConfig | null,
  choice: {
    stt?: { provider?: string; model?: string };
    tts?: { provider?: string; voice?: string };
  },
): VoiceConfig {
  const cur = prev ?? normalizeVoiceConfig({ mode: "docker" });
  const sttProvider = (
    choice.stt?.provider && STT_IDS.has(choice.stt.provider)
      ? choice.stt.provider
      : cur.stt.provider
  ) as SttProviderId;
  const ttsProvider = (
    choice.tts?.provider && TTS_IDS.has(choice.tts.provider)
      ? choice.tts.provider
      : cur.tts.provider
  ) as TtsProviderId;
  const sttChanged = sttProvider !== cur.stt.provider;
  const ttsChanged = ttsProvider !== cur.tts.provider;
  const sttDefault =
    sttProvider === "native"
      ? cur.stt.provider === "native"
        ? cur.stt.model
        : undefined
      : VOICE_STT_CATALOG.find((p) => p.id === sttProvider)?.default;
  const ttsDefault =
    ttsProvider === "native"
      ? "af_heart"
      : VOICE_TTS_CATALOG.find((p) => p.id === ttsProvider)?.default;
  const local = sttProvider === "native" || ttsProvider === "native";
  const { apiKey: _sk, ...stt } = cur.stt;
  const { apiKey: _tk, ...tts } = cur.tts;
  return normalizeVoiceConfig({
    ...cur,
    // Any local component keeps the local stack (mode docker = OpenAI-compatible
    // local endpoints, served by Docker or the built-in engine).
    mode: local ? (cur.mode === "cloud" ? "docker" : cur.mode) : "cloud",
    stt: {
      ...stt,
      // A key the old wizard wrote into voice.json stays usable for the same provider.
      ...(!sttChanged && cur.stt.apiKey ? { apiKey: cur.stt.apiKey } : {}),
      provider: sttProvider,
      model: choice.stt?.model?.trim() || (sttChanged ? sttDefault : cur.stt.model),
    },
    tts: {
      ...tts,
      ...(!ttsChanged && cur.tts.apiKey ? { apiKey: cur.tts.apiKey } : {}),
      provider: ttsProvider,
      voice: choice.tts?.voice?.trim() || (ttsChanged ? ttsDefault : cur.tts.voice),
    },
  });
}

/** Secret-free summary of the chosen STT + TTS. */
export function pipelineSummary(cfg: VoiceConfig | null) {
  const side = (kind: "stt" | "tts") => {
    if (!cfg) return { provider: "native", local: true, model: undefined, hasKey: false };
    const c = kind === "stt" ? cfg.stt : cfg.tts;
    const env = kind === "stt" ? STT_ENV_KEYS[cfg.stt.provider] : TTS_ENV_KEYS[cfg.tts.provider];
    const key = resolveVoiceKey(c.provider, c.apiKey, env ?? []);
    return {
      provider: c.provider,
      local: c.provider === "native",
      model: kind === "stt" ? cfg.stt.model : cfg.tts.voice,
      hasKey: c.provider === "native" ? false : Boolean(key),
      keySource: key?.source ?? null,
    };
  };
  return { configured: Boolean(cfg), mode: cfg?.mode ?? null, stt: side("stt"), tts: side("tts") };
}

/** Secret-free: which voice providers have a key and where it comes from. */
export function voiceKeysStatus() {
  const cfg = loadVoiceConfig();
  return VOICE_KEY_PROVIDERS.map((provider) => {
    const caps = VOICE_KEY_CAPABILITIES[provider];
    const sttEnv = STT_ENV_KEYS[provider as SttProviderId] ?? [];
    const ttsEnv = TTS_ENV_KEYS[provider as TtsProviderId] ?? [];
    const configKey =
      cfg?.stt.provider === provider
        ? cfg.stt.apiKey
        : cfg?.tts.provider === provider
          ? cfg.tts.apiKey
          : undefined;
    const found = resolveVoiceKey(provider, configKey, [...sttEnv, ...ttsEnv]);
    return {
      provider,
      capabilities: caps,
      hasKey: Boolean(found),
      source: found?.source ?? null,
      masked: found ? maskKey(found.key) : null,
      signupUrl:
        VOICE_STT_CATALOG.find((p) => p.id === provider)?.signupUrl ??
        VOICE_TTS_CATALOG.find((p) => p.id === provider)?.signupUrl,
    };
  });
}

export const voicePipelineHandlers: GatewayRequestHandlers = {
  "voice.local.pipeline": async (opts) => {
    if (!localProvidersEnabled()) return opts.respond(true, CLOUD_ONLY);
    await subscribe(opts);
    const p = await getLocalVoicePipeline();
    opts.respond(true, await p.status());
  },

  "voice.local.start": async (opts) => {
    if (!localProvidersEnabled())
      return opts.respond(false, undefined, { code: "UNAVAILABLE", message: CLOUD_ONLY.message });
    await subscribe(opts);
    const params = (opts.params ?? {}) as Record<string, unknown>;
    const p = await getLocalVoicePipeline();
    const setup: Record<string, unknown> = {};
    if (params.engine === "native" || params.engine === "docker") setup.engine = params.engine;
    if (params.cpuOnly === true) setup.cpuOnly = true;
    const run = p.start(component(params.component), { setup });
    if (params.wait === true) return opts.respond(true, await run);
    // Answer at once; the statuses stream on voice.local.progress.
    run.catch(() => undefined);
    opts.respond(true, await p.status({ gpu: false }));
  },

  "voice.local.stop": async (opts) => {
    if (!localProvidersEnabled()) return opts.respond(true, CLOUD_ONLY);
    await subscribe(opts);
    const p = await getLocalVoicePipeline();
    opts.respond(
      true,
      await p.stop(component((opts.params as { component?: unknown })?.component)),
    );
  },

  "voice.local.restart": async (opts) => {
    if (!localProvidersEnabled()) return opts.respond(true, CLOUD_ONLY);
    await subscribe(opts);
    const p = await getLocalVoicePipeline();
    const run = p.restart(component((opts.params as { component?: unknown })?.component));
    if ((opts.params as { wait?: unknown })?.wait === true) return opts.respond(true, await run);
    run.catch(() => undefined);
    opts.respond(true, await p.status({ gpu: false }));
  },

  "voice.local.selfTest": async (opts) => {
    await subscribe(opts);
    const p = await getLocalVoicePipeline();
    opts.respond(true, await p.selfTest());
  },

  "voice.local.gpuFix": async (opts) => {
    if (!localProvidersEnabled()) return opts.respond(true, CLOUD_ONLY);
    const fix = (opts.params as { fix?: unknown })?.fix;
    if (fix !== "cpu" && fix !== "smaller-model" && fix !== "retry") {
      return opts.respond(false, undefined, {
        code: "BAD_FIX",
        message: 'fix must be "cpu", "smaller-model" or "retry"',
      });
    }
    await subscribe(opts);
    const p = await getLocalVoicePipeline();
    const run = p.applyGpuFix(fix);
    run.catch(() => undefined);
    opts.respond(true, await p.status({ gpu: false }));
  },

  "voice.local.autoStart": async (opts) => {
    const enabled = (opts.params as { enabled?: unknown })?.enabled;
    if (typeof enabled !== "boolean") {
      return opts.respond(false, undefined, {
        code: "BAD_PARAMS",
        message: "enabled must be true or false",
      });
    }
    const cfg = loadVoiceConfig();
    if (cfg) saveVoiceConfig({ ...cfg, autoStart: enabled });
    opts.respond(true, { autoStart: enabled });
  },

  "voice.keys.status": async (opts) => {
    opts.respond(true, {
      providers: voiceKeysStatus(),
      pipeline: pipelineSummary(loadVoiceConfig()),
    });
  },

  "voice.keys.set": async (opts) => {
    const params = (opts.params ?? {}) as {
      provider?: unknown;
      apiKey?: unknown;
      skipValidate?: unknown;
    };
    if (!isVoiceKeyProvider(params.provider)) {
      return opts.respond(false, undefined, {
        code: "BAD_PROVIDER",
        message: `provider must be one of ${VOICE_KEY_PROVIDERS.join(", ")}`,
      });
    }
    const apiKey = typeof params.apiKey === "string" ? params.apiKey.trim() : "";
    if (!apiKey)
      return opts.respond(false, undefined, { code: "EMPTY_KEY", message: "API key is empty" });
    const check =
      params.skipValidate === true
        ? { ok: true, message: "saved without checking" }
        : await validateCloudVoiceKey(params.provider, apiKey);
    if (!check.ok) return opts.respond(true, { saved: false, validation: check });
    saveVoiceKey(params.provider, apiKey);
    opts.respond(true, { saved: true, validation: check, providers: voiceKeysStatus() });
  },

  "voice.keys.delete": async (opts) => {
    const provider = (opts.params as { provider?: unknown })?.provider;
    if (!isVoiceKeyProvider(provider)) {
      return opts.respond(false, undefined, { code: "BAD_PROVIDER", message: "unknown provider" });
    }
    const removed = deleteVoiceKey(provider);
    opts.respond(true, { removed, providers: voiceKeysStatus() });
  },

  /** What the live speech-to-text listener is ACTUALLY running + last latency + mismatch warnings. */
  "voice.stt.status": async (opts) => {
    opts.respond(true, { ...(await sttLiveStatus()), settings: loadSttSettings() });
  },

  /** Language + custom vocabulary (~/.infinibot/voice-stt.json); applies to the next utterance. */
  "voice.stt.settings.get": async (opts) => {
    opts.respond(true, { ...loadSttSettings(), path: sttSettingsPath() });
  },

  "voice.stt.settings.set": async (opts) => {
    const params = (opts.params ?? {}) as { language?: unknown; vocabulary?: unknown };
    const cur = loadSttSettings();
    const saved = saveSttSettings({
      language: params.language ?? cur.language,
      vocabulary: params.vocabulary ?? cur.vocabulary,
    });
    opts.respond(true, { ...saved, path: sttSettingsPath() });
  },

  "voice.pipeline.get": async (opts) => {
    opts.respond(true, {
      ...pipelineSummary(loadVoiceConfig()),
      ...(await nativeEngineView()),
      sttOptions: [
        { id: "native", label: "Local (this computer)" },
        ...VOICE_STT_CATALOG.map(({ id, label }) => ({ id, label })),
      ],
      ttsOptions: [
        { id: "native", label: "Local (this computer)" },
        ...VOICE_TTS_CATALOG.map(({ id, label }) => ({ id, label })),
      ],
      localSupported: localProvidersEnabled(),
    });
  },

  "voice.pipeline.set": async (opts) => {
    const params = (opts.params ?? {}) as {
      stt?: { provider?: string; model?: string };
      tts?: { provider?: string; voice?: string; engine?: string };
    };
    const engine = params.tts?.engine;
    if (engine !== undefined) {
      if (engine !== "kokoro" && engine !== "chatterbox") {
        return opts.respond(false, undefined, {
          code: "BAD_ENGINE",
          message: "engine must be kokoro or chatterbox",
        });
      }
      if (!localProvidersEnabled()) {
        return opts.respond(false, undefined, { code: "UNAVAILABLE", message: CLOUD_ONLY.message });
      }
      await setNativeTtsEngine(engine as NativeTtsEngine);
      // Engine-only change: leave voice.json (mode, STT, keys) untouched.
      if (!params.stt && !params.tts?.provider) {
        return opts.respond(true, {
          ...pipelineSummary(loadVoiceConfig()),
          ...(await nativeEngineView(engine as NativeTtsEngine)),
        });
      }
    }
    if (
      !localProvidersEnabled() &&
      (params.stt?.provider === "native" || params.tts?.provider === "native")
    ) {
      return opts.respond(false, undefined, { code: "UNAVAILABLE", message: CLOUD_ONLY.message });
    }
    const next = applyPipelineChoice(loadVoiceConfig(), params);
    saveVoiceConfig(next);
    opts.respond(true, pipelineSummary(next));
  },
};

/** Local voice engine choice (voice.native.tts) + live Chatterbox availability. */
async function nativeEngineView(override?: NativeTtsEngine) {
  let cfg: ReturnType<typeof loadConfig> | undefined;
  try {
    cfg = loadConfig();
  } catch {
    cfg = undefined;
  }
  const engine = override ?? (cfg ? getNativeTtsEngine(cfg) : "kokoro");
  const health = await probeChatterbox(resolveChatterboxFromConfig(cfg).baseUrl, 1200);
  return {
    ttsEngine: engine,
    ttsEngineOptions: [
      { id: "kokoro", label: "Kokoro — fast, light", available: true },
      {
        id: "chatterbox",
        label: "Chatterbox — high quality (GPU)",
        available: health.ok,
        ...(health.ok ? {} : { hint: "Chatterbox server not running — Kokoro is used meanwhile" }),
      },
    ],
  };
}
