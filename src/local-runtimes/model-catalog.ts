import type { LocalRuntimeManager } from "./manager.js";
import {
  engineCapabilities,
  estimateMemoryMb,
  kvFactorOf,
  type LocalEngine,
  type LocalModelSettings,
  type ParamCapability,
} from "./model-params.js";
import {
  getModelSettings,
  getSavedModelSettings,
  listModelSpeeds,
  modelKey,
  type ModelSpeed,
} from "./model-settings-store.js";
import { shippedProfile, shippedProfileEntry } from "./model-profiles.js";
import {
  isKvQuantized,
  OLLAMA_KV_DROPIN,
  OLLAMA_KV_DROPIN_PATH,
  OLLAMA_KV_ENABLE_COMMAND,
  ollamaServerEnv,
  type OllamaKvCacheType,
} from "./ollama-server-env.js";
import type { LocalRuntimeSpec } from "./registry.js";
import { engineOf } from "./run-controls.js";
import { readBaseExecStart, readExecFlag } from "./vllm-unit.js";

export type LocalModelRow = {
  runtimeId: string;
  runtimeLabel: string;
  engine: LocalEngine;
  model: string;
  provider: string;
  loaded: boolean;
  maxContext?: number;
  /** What runs if nothing is saved. */
  defaults: Record<string, unknown>;
  settings: LocalModelSettings;
  params: ParamCapability[];
  memoryEstimateMb?: number;
  memoryNote?: string;
  speed?: ModelSpeed;
  capabilities?: string[];
  family?: string;
  quantization?: string;
  /** The context a run really uses (saved, else shipped for this server). */
  effectiveContext?: number;
  /** Ollama server KV cache; the panel offers compression when it is off. */
  kvCache?: {
    type: OllamaKvCacheType;
    quantized: boolean;
    source: string;
    /** Shipped context once compression is on (only for measured models). */
    contextWhenQuantized?: number;
    enableCommand: string;
    dropInPath: string;
    dropIn: string;
  };
};

type ShowCache = Map<string, Promise<OllamaShow | null>>;
const showCache: ShowCache = new Map();

type OllamaShow = {
  parameters?: string;
  capabilities?: string[];
  details?: { family?: string; quantization_level?: string };
  model_info?: Record<string, unknown>;
};

async function ollamaShow(
  base: string,
  model: string,
  f: typeof fetch,
): Promise<OllamaShow | null> {
  const key = `${base}|${model}`;
  let p = showCache.get(key);
  if (!p) {
    p = f(`${base}/api/show`, {
      method: "POST",
      body: JSON.stringify({ model }),
      signal: AbortSignal.timeout(4000),
    })
      .then((r) => (r.ok ? (r.json() as Promise<OllamaShow>) : null))
      .catch(() => null);
    showCache.set(key, p);
    void p.then((v) => {
      if (!v) showCache.delete(key); // an unreachable server isn't a fact worth caching
    });
  }
  return p;
}

const SHOW_TO_KEY: Record<string, string> = {
  temperature: "temperature",
  top_p: "topP",
  top_k: "topK",
  min_p: "minP",
  repeat_penalty: "repeatPenalty",
  presence_penalty: "presencePenalty",
  frequency_penalty: "frequencyPenalty",
  num_ctx: "contextLength",
  num_predict: "maxTokens",
};

export function parseOllamaDefaults(parameters: string | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const line of (parameters ?? "").split("\n")) {
    const [k, v] = line.trim().split(/\s+/);
    const key = k ? SHOW_TO_KEY[k] : undefined;
    if (key && v !== undefined && Number.isFinite(Number(v))) out[key] = Number(v);
  }
  return out;
}

/** Shipped values shown as the field defaults, so the panel tells the truth. */
function shippedDefaults(engine: LocalEngine, model: string): Record<string, unknown> {
  const p = shippedProfile(engine, model);
  return { ...p.load, ...p.inference };
}

function arch(show: OllamaShow | null, suffix: string): number | undefined {
  const info = show?.model_info ?? {};
  const key = Object.keys(info).find((k) => k.endsWith(`.${suffix}`) && k.split(".").length === 2);
  const v = key ? info[key] : undefined;
  return typeof v === "number" ? v : undefined;
}

async function ollamaRows(
  spec: LocalRuntimeSpec,
  f: typeof fetch,
  speeds: Record<string, ModelSpeed>,
  loaded: Map<string, { contextLength?: number }>,
): Promise<LocalModelRow[]> {
  const res = await f(`${spec.baseUrl}/api/tags`, { signal: AbortSignal.timeout(4000) }).catch(
    () => null,
  );
  if (!res?.ok) return [];
  const tags = (await res.json()) as { models?: Array<{ name: string; size?: number }> };
  const rows: LocalModelRow[] = [];
  for (const t of tags.models ?? []) {
    const show = await ollamaShow(spec.baseUrl, t.name, f);
    if (show?.capabilities && !show.capabilities.includes("completion")) continue; // embedders
    const settings = getSavedModelSettings(spec.id, t.name);
    const effective = getModelSettings(spec.id, t.name, "ollama");
    const maxContext = arch(show, "context_length");
    const live = loaded.get(t.name);
    const ctx = effective.load?.contextLength ?? live?.contextLength ?? 32_768;
    const server = ollamaServerEnv();
    const est = estimateMemoryMb({
      fileBytes: t.size ?? 0,
      contextLength: ctx,
      blockCount: arch(show, "block_count"),
      embeddingLength: arch(show, "embedding_length"),
      kvFactor: kvFactorOf(server.kvCacheType),
    });
    const entry = shippedProfileEntry("ollama", t.name);
    const thinking = show?.capabilities ? show.capabilities.includes("thinking") : undefined;
    rows.push({
      runtimeId: spec.id,
      runtimeLabel: spec.label,
      engine: "ollama",
      model: t.name,
      provider: spec.providers[0] ?? "ollama",
      loaded: loaded.has(t.name),
      maxContext,
      defaults: {
        ...parseOllamaDefaults(show?.parameters),
        contextLength: live?.contextLength,
        ...shippedDefaults("ollama", t.name),
      },
      settings,
      params: engineCapabilities("ollama", { thinking, maxContext }),
      ...(est
        ? { memoryEstimateMb: est, memoryNote: `at ${ctx.toLocaleString("en-US")} context` }
        : {}),
      speed: speeds[modelKey(spec.id, t.name)],
      capabilities: show?.capabilities,
      family: show?.details?.family,
      quantization: show?.details?.quantization_level,
      effectiveContext: ctx,
      kvCache: {
        type: server.kvCacheType,
        quantized: isKvQuantized(server),
        source: server.source,
        ...(entry?.kvQuantized?.contextLength
          ? { contextWhenQuantized: entry.kvQuantized.contextLength }
          : {}),
        enableCommand: OLLAMA_KV_ENABLE_COMMAND,
        dropInPath: OLLAMA_KV_DROPIN_PATH,
        dropIn: OLLAMA_KV_DROPIN,
      },
    });
  }
  return rows;
}

function systemdRows(
  spec: LocalRuntimeSpec,
  speeds: Record<string, ModelSpeed>,
  healthy: boolean,
): LocalModelRow[] {
  const engine = engineOf(spec);
  const cmd = spec.unit ? readBaseExecStart(spec.unit) : null;
  return spec.models.map((model) => {
    const settings = getSavedModelSettings(spec.id, model);
    const unitCtx = readExecFlag(cmd, "--max-model-len");
    return {
      runtimeId: spec.id,
      runtimeLabel: spec.label,
      engine,
      model,
      provider: spec.providers[0] ?? spec.id,
      loaded: healthy,
      ...(unitCtx ? { maxContext: unitCtx } : {}),
      defaults: {
        contextLength: unitCtx,
        gpuMemoryFraction: readExecFlag(cmd, "--gpu-memory-utilization"),
        batchSize: readExecFlag(cmd, "--max-num-batched-tokens"),
        ...shippedDefaults(engine, model),
      },
      settings,
      params: engineCapabilities(engine, {}),
      ...(spec.vramFraction ? { memoryNote: "share of total VRAM, reserved at start" } : {}),
      speed: speeds[modelKey(spec.id, model)],
    };
  });
}

export async function listLocalModels(
  manager: LocalRuntimeManager,
  f: typeof fetch = fetch,
): Promise<LocalModelRow[]> {
  const status = await manager.status();
  const speeds = listModelSpeeds();
  const rows: LocalModelRow[] = [];
  for (const spec of manager.specs()) {
    const rt = status.runtimes.find((r) => r.id === spec.id);
    if (spec.kind === "ollama") {
      const loaded = new Map((rt?.loadedModels ?? []).map((m) => [m.name, m]));
      rows.push(...(await ollamaRows(spec, f, speeds, loaded)));
    } else rows.push(...systemdRows(spec, speeds, Boolean(rt?.healthy)));
  }
  return rows;
}
