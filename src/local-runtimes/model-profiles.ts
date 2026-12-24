import type { LocalEngine, LocalModelSettings } from "./model-params.js";
import { isKvQuantized, ollamaServerEnv, type OllamaServerEnv } from "./ollama-server-env.js";

/**
 * Shipped tuning per engine + model, measured with InfiniBot's real system
 * prompt and tool list (docs/evidence/local-brains-1101). Saved settings win
 * field by field; reset returns here. Add a model only with measurements.
 *
 * Every model on an engine needs enough context for the agent prompt. Local
 * brains get a slim prompt (core tools + more_tools, capped bootstrap files;
 * see agents/local-brain.ts), but Ollama's default 32768 still leaves too
 * little room for a real conversation.
 *
 * Context is the one load value that depends on the server: KV-cache
 * quantization (OLLAMA_KV_CACHE_TYPE=q8_0) halves its memory, so `kvQuantized`
 * replaces the load values when that is detected (ollama-server-env.ts).
 */
export type ShippedProfile = {
  engine: LocalEngine;
  /** Matched against the model id with any ":latest" removed. */
  model: RegExp;
  settings: LocalModelSettings;
  /**
   * Context the server is launched with when the engine sets it outside InfiniBot
   * (llama-server -c in the unit). Must match the provider model's contextWindow.
   */
  serverContext?: number;
  /** Load values used instead when the server quantizes its KV cache. */
  kvQuantized?: LocalModelSettings["load"];
  note: string;
};

export const SHIPPED_PROFILES: ShippedProfile[] = [
  {
    engine: "ollama",
    model: /^huihui_ai\/qwen3\.8-abliterated$/i,
    settings: {
      // Hybrid attention (qwen35: 16 of 65 layers keep a KV cache), so a context
      // token costs 64 KiB at f16. Measured 2026-11-04, 3.7 GB of other GPU work:
      //   f16  49152 100% GPU 79 tok/s | 65536 100% 78 | 73728 100% 77
      //        81920 100% 74 (2.7 GB free) | 98304 8% CPU 44 | 131072 22% CPU 16
      // 65536 keeps ~3.9 GB free for STT/TTS and OCR.
      load: { contextLength: 65_536, batchSize: 2048, keepAlive: "30m" },
      inference: { thinking: "off" },
    },
    // q8_0 KV (32 KiB/token): 98304 100% GPU 77 tok/s | 131072 100% 78 (2.7 GB
    // free) | 163840 9% CPU 37. 131072 is the largest that stays on the GPU.
    kvQuantized: { contextLength: 131_072, batchSize: 2048, keepAlive: "30m" },
    note: "RTX 5090, Ollama 0.33.2: 78 tok/s; 64k context at f16 KV, 128k with q8_0 KV.",
  },
  {
    // ~/models/serve/serve-orchestrator.sh: -c 131072, q8_0 KV, 2 slots on one unified KV pool,
    // MTP speculative decoding when the GGUF has the head. Thinking off like the Ollama brain:
    // tool turns stay fast and the 33.3k prompt leaves ~93k for history.
    engine: "llamacpp",
    model: /^qwen3\.8-27b$/i,
    settings: { inference: { thinking: "off" } },
    serverContext: 131_072,
    note: "RTX 5090, llama.cpp b9415 CUDA, UD-Q5_K_XL. Remeasure with bench-local-brains.sh when the weights land.",
  },
  {
    // ~/models/serve/serve-worker.sh: MoE 3B-active worker, -c 131072, 4 slots.
    engine: "llamacpp",
    model: /^qwen3\.6-35b-a3b$/i,
    settings: { inference: { thinking: "off" } },
    serverContext: 131_072,
    note: "RTX 5090, llama.cpp b9415 CUDA, UD-Q4_K_M. Unmeasured: run bench-local-brains.sh first.",
  },
  {
    // Local Models hub Basalt unit (serve-basalt.sh): Qwen4-35B-A3B NVFP4 pack, int8 KV,
    // 262144 context, 8 slots. Sampling = the settings shown at ~700 tok/s on an RTX 5090.
    engine: "basalt",
    model: /^qwen4-35b-a3b(-nvfp4)?$/i,
    settings: {
      load: { contextLength: 262_144, kvCacheType: "int8" },
      inference: { temperature: 0.4, topK: 64, topP: 0.95, minP: 0.01 },
    },
    serverContext: 262_144,
    note: "RTX 5090, Basalt 0.7.3, Qwen4-35B-A3B NVFP4 pack: temp 0.4, top-k 64, top-p 0.95, min-p 0.01, 262K context (compaction from ~250K).",
  },
];

/** The -c a shipped llama.cpp profile expects the server to run with. */
export function shippedServerContext(engine: LocalEngine, model: string): number | undefined {
  const id = model.replace(/:latest$/, "");
  return SHIPPED_PROFILES.find((p) => p.engine === engine && p.model.test(id))?.serverContext;
}

/** Unmeasured Ollama model: enough context for the agent prompt, nothing more. */
const OLLAMA_FALLBACK: LocalModelSettings = {
  load: { contextLength: 49_152, keepAlive: "30m" },
};
/** OCR and embedding models never carry the agent prompt. */
const NOT_A_BRAIN = /ocr|embed|bge-|minilm|rerank/i;

export function shippedProfile(
  engine: LocalEngine,
  model: string,
  server: Pick<OllamaServerEnv, "kvCacheType"> = engine === "ollama"
    ? ollamaServerEnv()
    : { kvCacheType: "f16" },
): LocalModelSettings {
  const id = model.replace(/:latest$/, "");
  const hit = SHIPPED_PROFILES.find((p) => p.engine === engine && p.model.test(id));
  if (hit) {
    return hit.kvQuantized && isKvQuantized(server)
      ? { ...hit.settings, load: { ...hit.settings.load, ...hit.kvQuantized } }
      : hit.settings;
  }
  return engine === "ollama" && !NOT_A_BRAIN.test(id) ? OLLAMA_FALLBACK : {};
}

/** The shipped profile entry itself (for the settings UI's hints). */
export function shippedProfileEntry(
  engine: LocalEngine,
  model: string,
): ShippedProfile | undefined {
  const id = model.replace(/:latest$/, "");
  return SHIPPED_PROFILES.find((p) => p.engine === engine && p.model.test(id));
}

/** Saved values over shipped ones, field by field. */
export function mergeOverProfile(
  profile: LocalModelSettings,
  saved: LocalModelSettings,
): LocalModelSettings {
  const load = { ...profile.load, ...saved.load };
  const inference = { ...profile.inference, ...saved.inference };
  return {
    ...(Object.keys(load).length ? { load } : {}),
    ...(Object.keys(inference).length ? { inference } : {}),
  };
}
