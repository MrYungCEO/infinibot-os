/**
 * Per-model local LLM parameters: what each engine really honours, and how a
 * saved setting maps onto its wire format.
 *
 * The capability table below is measured, not assumed (2026-11-01, this host):
 * - Ollama 0.33.2 native /api/chat: identical seed gives identical output, and
 *   each sampling option changed it. num_ctx, num_batch, num_thread and num_gpu
 *   each appear on the llama-server command line and each forces a reload;
 *   keep_alive does not. A prompt larger than num_ctx is silently cut to
 *   num_ctx / 2; one that fits is kept whole.
 * - Ollama /v1 ignores `options`, `top_k`, `min_p`, `repeat_penalty` and num_ctx,
 *   which is why local chat moves to the native API.
 * - vLLM 0.29 accepts the sampling fields below per request; load settings are
 *   server flags, so changing them needs an engine restart. Unknown fields such
 *   as num_ctx are silently ignored, so we never send them.
 */

export type LocalEngine =
  | "ollama"
  | "vllm"
  | "openai"
  | "llamacpp"
  | "strata"
  | "basalt"
  | "lmstudio";
export type ThinkingLevel = "default" | "off" | "low" | "medium" | "high";

export type ThinkingMode = "default" | "on" | "off";
export type SystemPromptMode = "append" | "replace";

export type LocalLoadSettings = {
  contextLength?: number;
  gpuLayers?: number;
  threads?: number;
  batchSize?: number;
  keepAlive?: string;
  /** vLLM --gpu-memory-utilization. */
  gpuMemoryFraction?: number;
  /** Physical batch (llama.cpp -ub). */
  ubatchSize?: number;
  /** KV cache element type: f16 | q8_0 | q4_0 (llama.cpp) or int8 | q4_0 | k8v4 | fp16 (Strata). */
  kvCacheType?: string;
  flashAttn?: "auto" | "on" | "off";
  /** Speculative / MTP draft tokens per step; 0 turns drafting off. */
  draftTokens?: number;
  /** MoE expert layers kept on the CPU (llama.cpp --n-cpu-moe). */
  cpuMoeLayers?: number;
};

export type LocalInferenceSettings = {
  temperature?: number;
  topP?: number;
  topK?: number;
  minP?: number;
  repeatPenalty?: number;
  presencePenalty?: number;
  frequencyPenalty?: number;
  seed?: number;
  maxTokens?: number;
  stop?: string[];
  systemPrompt?: string;
  systemPromptMode?: SystemPromptMode;
  thinking?: ThinkingMode;
  /** Off / low / medium / high; wins over `thinking` when set. */
  thinkingLevel?: ThinkingLevel;
  /** Max reasoning tokens before the engine forces the answer. */
  thinkingBudget?: number;
};

export type LocalModelSettings = {
  load?: LocalLoadSettings;
  inference?: LocalInferenceSettings;
};

export type OptionKind = "int" | "float" | "text" | "list" | "longtext" | "choice";
/** none = next request; reload = model reloads; restart = engine restarts. */
export type OptionApply = "none" | "reload" | "restart";

export type ParamDescriptor = {
  key: string;
  group: "load" | "inference";
  label: string;
  hint: string;
  kind: OptionKind;
  min?: number;
  max?: number;
  step?: number;
  choices?: string[];
  applies: OptionApply;
};

export type ParamCapability = ParamDescriptor & { supported: boolean; unsupportedReason?: string };

const D = (d: ParamDescriptor) => d;

const ALL_PARAMS: ParamDescriptor[] = [
  D({
    key: "contextLength",
    group: "load",
    label: "Context length",
    hint: "Tokens the model can see at once. Bigger uses more memory.",
    kind: "int",
    min: 512,
    step: 1024,
    applies: "reload",
  }),
  D({
    key: "gpuLayers",
    group: "load",
    label: "GPU layers",
    hint: "Layers offloaded to the GPU. The rest run on the CPU, much slower.",
    kind: "int",
    min: 0,
    max: 512,
    step: 1,
    applies: "reload",
  }),
  D({
    key: "gpuMemoryFraction",
    group: "load",
    label: "GPU memory share",
    hint: "Share of total VRAM vLLM reserves at start. It must fit in what is really free.",
    kind: "float",
    min: 0.05,
    max: 0.98,
    step: 0.01,
    applies: "restart",
  }),
  D({
    key: "threads",
    group: "load",
    label: "CPU threads",
    hint: "Threads used for any work on the CPU.",
    kind: "int",
    min: 1,
    max: 256,
    step: 1,
    applies: "reload",
  }),
  D({
    key: "batchSize",
    group: "load",
    label: "Batch size",
    hint: "Prompt tokens processed per step.",
    kind: "int",
    min: 1,
    max: 65536,
    step: 64,
    applies: "reload",
  }),
  D({
    key: "ubatchSize",
    group: "load",
    label: "Micro-batch",
    hint: "Tokens the GPU works on in one pass. Larger reads long prompts faster but uses more memory.",
    kind: "int",
    min: 32,
    max: 8192,
    step: 32,
    applies: "restart",
  }),
  D({
    key: "kvCacheType",
    group: "load",
    label: "Memory format",
    hint: "How the conversation memory (KV cache) is stored. Smaller formats fit longer chats at a small quality cost.",
    kind: "choice",
    choices: ["f16", "q8_0", "q4_0"],
    applies: "restart",
  }),
  D({
    key: "flashAttn",
    group: "load",
    label: "Flash attention",
    hint: "A faster, leaner way to compute attention. Leave on unless a model misbehaves.",
    kind: "choice",
    choices: ["auto", "on", "off"],
    applies: "restart",
  }),
  D({
    key: "draftTokens",
    group: "load",
    label: "Draft tokens",
    hint: "How many tokens the built-in MTP drafter guesses ahead. More can be faster on easy text; 0 turns it off.",
    kind: "int",
    min: 0,
    max: 7,
    step: 1,
    applies: "restart",
  }),
  D({
    key: "cpuMoeLayers",
    group: "load",
    label: "Experts on CPU",
    hint: "Keep the expert weights of this many layers in system RAM. Frees graphics memory, costs speed.",
    kind: "int",
    min: 0,
    max: 128,
    step: 1,
    applies: "restart",
  }),
  D({
    key: "keepAlive",
    group: "load",
    label: "Keep loaded for",
    hint: "How long the model stays in memory when idle, such as 5m, 1h or -1 for always.",
    kind: "text",
    applies: "none",
  }),
  D({
    key: "temperature",
    group: "inference",
    label: "Temperature",
    hint: "Higher is more varied. Lower is more predictable.",
    kind: "float",
    min: 0,
    max: 2,
    step: 0.05,
    applies: "none",
  }),
  D({
    key: "topP",
    group: "inference",
    label: "Top P",
    hint: "Keeps the most likely tokens up to this total probability.",
    kind: "float",
    min: 0,
    max: 1,
    step: 0.01,
    applies: "none",
  }),
  D({
    key: "topK",
    group: "inference",
    label: "Top K",
    hint: "Keeps only this many of the most likely tokens.",
    kind: "int",
    min: 0,
    max: 1000,
    step: 1,
    applies: "none",
  }),
  D({
    key: "minP",
    group: "inference",
    label: "Min P",
    hint: "Drops tokens far less likely than the best one.",
    kind: "float",
    min: 0,
    max: 1,
    step: 0.01,
    applies: "none",
  }),
  D({
    key: "repeatPenalty",
    group: "inference",
    label: "Repeat penalty",
    hint: "Above 1 discourages repeating recent tokens.",
    kind: "float",
    min: 0,
    max: 2,
    step: 0.01,
    applies: "none",
  }),
  D({
    key: "presencePenalty",
    group: "inference",
    label: "Presence penalty",
    hint: "Discourages tokens that already appeared.",
    kind: "float",
    min: -2,
    max: 2,
    step: 0.05,
    applies: "none",
  }),
  D({
    key: "frequencyPenalty",
    group: "inference",
    label: "Frequency penalty",
    hint: "Discourages tokens by how often they appeared.",
    kind: "float",
    min: -2,
    max: 2,
    step: 0.05,
    applies: "none",
  }),
  D({
    key: "seed",
    group: "inference",
    label: "Seed",
    hint: "Same seed and input gives repeatable output.",
    kind: "int",
    min: 0,
    step: 1,
    applies: "none",
  }),
  D({
    key: "maxTokens",
    group: "inference",
    label: "Max output tokens",
    hint: "Longest reply the model may write.",
    kind: "int",
    min: 1,
    step: 256,
    applies: "none",
  }),
  D({
    key: "stop",
    group: "inference",
    label: "Stop strings",
    hint: "One per line. Output ends when one appears.",
    kind: "list",
    applies: "none",
  }),
  D({
    key: "systemPrompt",
    group: "inference",
    label: "System prompt",
    hint: "Extra instructions for this model.",
    kind: "longtext",
    applies: "none",
  }),
  D({
    key: "systemPromptMode",
    group: "inference",
    label: "System prompt mode",
    hint: "Replace removes InfiniBot's tool and safety instructions for this model.",
    kind: "choice",
    choices: ["append", "replace"],
    applies: "none",
  }),
  D({
    key: "thinking",
    group: "inference",
    label: "Thinking",
    hint: "Force reasoning on or off for models that support it.",
    kind: "choice",
    choices: ["default", "on", "off"],
    applies: "none",
  }),
  D({
    key: "thinkingLevel",
    group: "inference",
    label: "Thinking level",
    hint: "How hard the model thinks before it answers. Default follows the chat's thinking setting.",
    kind: "choice",
    choices: ["default", "off", "low", "medium", "high"],
    applies: "none",
  }),
  D({
    key: "thinkingBudget",
    group: "inference",
    label: "Thinking budget",
    hint: "The most tokens the model may spend thinking before it must answer.",
    kind: "int",
    min: 0,
    max: 65536,
    step: 256,
    applies: "none",
  }),
];

const VLLM_NO: Record<string, string> = {
  gpuLayers: "vLLM keeps the whole model on the GPU.",
  threads: "vLLM has no per-model CPU thread setting.",
  keepAlive: "vLLM stays loaded until the engine stops. Use the runtime idle stop.",
};

const OPENAI_NO = "This OpenAI-compatible server has no known way to set this.";

/** llama-server: load options are written to the unit's env drop-in and the unit restarts. */
const LLAMACPP_NO: Record<string, string> = {
  gpuMemoryFraction: "llama.cpp has no memory fraction. Use GPU layers.",
  keepAlive: "llama-server stays loaded until the unit stops. Use the runtime idle stop.",
};

const NEW_LOAD = ["ubatchSize", "kvCacheType", "flashAttn", "draftTokens", "cpuMoeLayers"];
const BUDGET_NO = "This engine has no thinking budget. Use Thinking level.";

/** Strata places layers and streams experts itself; launch flags cover the rest. */
const STRATA_NO: Record<string, string> = {
  gpuLayers: "Strata places every layer itself from its VRAM plan.",
  gpuMemoryFraction: "Strata sizes its memory from the card. Lower Context instead.",
  threads: "Strata picks its CPU threads itself.",
  batchSize: "Strata tunes its batch sizes itself (strata tune).",
  ubatchSize: "Strata tunes its batch sizes itself (strata tune).",
  flashAttn: "Strata's attention kernels are always fused.",
  cpuMoeLayers: "Strata decides which experts stay on the GPU from its expert table.",
  draftTokens:
    "Strata sets the Qwen4 MTP draft depth itself (its --draft-tokens is Hy4-Flash only).",
  keepAlive: "Strata stays loaded until the unit stops. Use the runtime idle stop.",
  thinkingBudget: "Strata has no token budget. Use Thinking level (maps to --effort).",
};

/** Basalt plans VRAM, experts and batches itself; its config file covers the rest. */
const BASALT_NO: Record<string, string> = {
  gpuLayers: "Basalt keeps every layer on the card it plans.",
  gpuMemoryFraction: "Basalt sizes its memory from the card. Lower Context instead.",
  threads: "Basalt picks its CPU pool workers itself.",
  batchSize: "Basalt sizes its batch windows itself.",
  ubatchSize: "Basalt sizes its batch windows itself.",
  flashAttn: "Basalt's attention kernels are always fused.",
  cpuMoeLayers: "Basalt places experts itself (all of Qwen4's stay on a 32 GB card).",
  keepAlive: "Basalt stays loaded until the unit stops. Use the runtime idle stop.",
};

const LMSTUDIO_LOAD = "Set in LM Studio's model loader (lms load). InfiniBot doesn't drive it.";

const OLLAMA_SERVER =
  "Ollama sets this for the whole server (OLLAMA_* env), not per model. See the KV note below.";

const UNSUPPORTED: Record<LocalEngine, Record<string, string>> = {
  ollama: {
    gpuMemoryFraction: "Ollama places layers itself. Use GPU layers.",
    ubatchSize: "Ollama has no micro-batch option.",
    kvCacheType: OLLAMA_SERVER,
    flashAttn: OLLAMA_SERVER,
    draftTokens: "Ollama has no speculative decoding.",
    cpuMoeLayers: "Ollama has no per-layer expert placement. Use GPU layers.",
    thinkingBudget: BUDGET_NO,
  },
  vllm: {
    ...VLLM_NO,
    ...Object.fromEntries(NEW_LOAD.map((k) => [k, "Set on the vLLM unit command line."])),
    thinkingBudget: BUDGET_NO,
  },
  llamacpp: LLAMACPP_NO,
  strata: STRATA_NO,
  basalt: BASALT_NO,
  lmstudio: {
    ...Object.fromEntries(
      [
        "contextLength",
        "gpuLayers",
        "gpuMemoryFraction",
        "threads",
        "batchSize",
        "keepAlive",
        ...NEW_LOAD,
      ].map((k) => [k, LMSTUDIO_LOAD]),
    ),
    thinkingBudget: BUDGET_NO,
  },
  openai: Object.fromEntries(
    [
      "contextLength",
      "gpuLayers",
      "gpuMemoryFraction",
      "threads",
      "batchSize",
      "keepAlive",
      "topK",
      "minP",
      "repeatPenalty",
      ...NEW_LOAD,
      "thinkingBudget",
    ].map((k) => [k, OPENAI_NO]),
  ),
};

/** Load keys that restart a systemd engine (llama.cpp / Strata unit env drop-in). */
const UNIT_LOAD_KEYS = new Set(["contextLength", "gpuLayers", "threads", "batchSize", ...NEW_LOAD]);

/** Engine-specific choices for the memory format. */
const KV_CHOICES: Partial<Record<LocalEngine, string[]>> = {
  strata: ["int8", "q4_0", "k8v4", "fp16"],
  basalt: ["int8", "nvfp4", "fp16"],
};

const RESTART_ON_VLLM = new Set(["contextLength", "batchSize", "gpuMemoryFraction"]);

/** Every option with its real support on `engine`; the UI renders from this. */
export function engineCapabilities(
  engine: LocalEngine,
  model?: { thinking?: boolean; maxContext?: number },
): ParamCapability[] {
  return ALL_PARAMS.map((p) => {
    const reason = UNSUPPORTED[engine][p.key];
    const noThinking = p.key === "thinking" && model?.thinking === false;
    const cap: ParamCapability = {
      ...p,
      applies:
        (engine === "vllm" && RESTART_ON_VLLM.has(p.key)) ||
        ((engine === "llamacpp" || engine === "strata" || engine === "basalt") &&
          UNIT_LOAD_KEYS.has(p.key))
          ? "restart"
          : p.applies,
      supported: !reason && !noThinking,
      ...(reason ? { unsupportedReason: reason } : {}),
      ...(noThinking ? { unsupportedReason: "This model does not support thinking." } : {}),
    };
    if (p.key === "contextLength" && model?.maxContext) cap.max = model.maxContext;
    if (p.key === "kvCacheType" && KV_CHOICES[engine]) cap.choices = KV_CHOICES[engine];
    if (p.key === "thinkingLevel" && model?.thinking === false) {
      cap.supported = false;
      cap.unsupportedReason = "This model does not support thinking.";
    }
    if (p.key === "contextLength" && engine === "ollama") {
      cap.hint += " A prompt that doesn't fit is silently cut to half of this.";
    }
    return cap;
  });
}

function num(v: unknown, min?: number, max?: number, int = false): number | undefined {
  if (v === "" || v === null || v === undefined || typeof v === "boolean") return undefined;
  const n = typeof v === "string" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isFinite(n)) return undefined;
  const clamped = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, n));
  return int ? Math.round(clamped) : clamped;
}

/** Validate untrusted input against the table and drop what `engine` can't honour. */
export function sanitizeSettings(raw: unknown, engine: LocalEngine): LocalModelSettings {
  const src = (raw ?? {}) as {
    load?: Record<string, unknown>;
    inference?: Record<string, unknown>;
  };
  const out: { load: Record<string, unknown>; inference: Record<string, unknown> } = {
    load: {},
    inference: {},
  };
  for (const p of engineCapabilities(engine)) {
    if (!p.supported) continue;
    const v = (src[p.group] ?? {})[p.key];
    if (v === undefined || v === null || v === "") continue;
    let clean: unknown;
    if (p.kind === "int") clean = num(v, p.min, p.max, true);
    else if (p.kind === "float") clean = num(v, p.min, p.max);
    else if (p.kind === "list") {
      const list = (Array.isArray(v) ? v : String(v).split("\n"))
        .map((s) => String(s))
        .filter((s) => s.length > 0)
        .slice(0, 16);
      clean = list.length ? list : undefined;
    } else if (p.kind === "choice") clean = p.choices?.includes(String(v)) ? String(v) : undefined;
    else if (p.key === "keepAlive") {
      clean = /^-?\d+(\.\d+)?(ms|s|m|h)?$/.test(String(v).trim()) ? String(v).trim() : undefined;
    } else clean = String(v).slice(0, 20_000);
    if (clean !== undefined) out[p.group][p.key] = clean;
  }
  const result: LocalModelSettings = {};
  if (Object.keys(out.load).length) result.load = out.load as LocalLoadSettings;
  if (Object.keys(out.inference).length) result.inference = out.inference as LocalInferenceSettings;
  return result;
}

/** Options that are part of Ollama's runner identity: a change forces a reload. */
export type OllamaLoadOptions = {
  num_ctx?: number;
  num_gpu?: number;
  num_thread?: number;
  num_batch?: number;
};

export function toOllamaLoadOptions(s: LocalModelSettings | undefined): OllamaLoadOptions {
  const l = s?.load ?? {};
  return {
    ...(l.contextLength !== undefined ? { num_ctx: l.contextLength } : {}),
    ...(l.gpuLayers !== undefined ? { num_gpu: l.gpuLayers } : {}),
    ...(l.threads !== undefined ? { num_thread: l.threads } : {}),
    ...(l.batchSize !== undefined ? { num_batch: l.batchSize } : {}),
  };
}

export function toOllamaRequest(s: LocalModelSettings | undefined): {
  options: Record<string, unknown>;
  keepAlive?: string;
} {
  const i = s?.inference ?? {};
  const options: Record<string, unknown> = { ...toOllamaLoadOptions(s) };
  if (i.temperature !== undefined) options.temperature = i.temperature;
  if (i.topP !== undefined) options.top_p = i.topP;
  if (i.topK !== undefined) options.top_k = i.topK;
  if (i.minP !== undefined) options.min_p = i.minP;
  if (i.repeatPenalty !== undefined) options.repeat_penalty = i.repeatPenalty;
  if (i.presencePenalty !== undefined) options.presence_penalty = i.presencePenalty;
  if (i.frequencyPenalty !== undefined) options.frequency_penalty = i.frequencyPenalty;
  if (i.seed !== undefined) options.seed = i.seed;
  if (i.maxTokens !== undefined) options.num_predict = i.maxTokens;
  if (i.stop?.length) options.stop = i.stop;
  return { options, ...(s?.load?.keepAlive ? { keepAlive: s.load.keepAlive } : {}) };
}

/** Fields merged into an OpenAI-style chat request. Only fields the engine honours. */
export function toOpenAiPayload(
  s: LocalModelSettings | undefined,
  engine: LocalEngine,
): Record<string, unknown> {
  const i = s?.inference ?? {};
  const body: Record<string, unknown> = {};
  if (i.temperature !== undefined) body.temperature = i.temperature;
  if (i.topP !== undefined) body.top_p = i.topP;
  if (i.presencePenalty !== undefined) body.presence_penalty = i.presencePenalty;
  if (i.frequencyPenalty !== undefined) body.frequency_penalty = i.frequencyPenalty;
  if (i.seed !== undefined) body.seed = i.seed;
  if (i.stop?.length) body.stop = i.stop;
  if (engine === "llamacpp" && i.thinkingBudget !== undefined && i.thinkingLevel !== "off") {
    body.thinking_budget_tokens = i.thinkingBudget;
  }
  if (engine === "basalt" && i.thinkingBudget !== undefined && i.thinkingLevel !== "off") {
    body.reasoning_budget_tokens = i.thinkingBudget;
  }
  if (
    engine === "vllm" ||
    engine === "llamacpp" ||
    engine === "strata" ||
    engine === "basalt" ||
    engine === "lmstudio"
  ) {
    if (i.topK !== undefined) body.top_k = i.topK;
    if (i.minP !== undefined) body.min_p = i.minP;
    if (i.repeatPenalty !== undefined) body.repetition_penalty = i.repeatPenalty;
  }
  return body;
}

export function applySystemPrompt(base: string | undefined, s?: LocalModelSettings): string {
  const text = s?.inference?.systemPrompt;
  if (!text) return base ?? "";
  if (s?.inference?.systemPromptMode === "replace") return text;
  return base ? `${base}\n\n${text}` : text;
}

/** Effective thinking: the per-model override beats the chat's think level. */
export function resolveThinking(
  s: LocalModelSettings | undefined,
  thinkLevel: string | undefined,
): boolean {
  const level = s?.inference?.thinkingLevel;
  if (level && level !== "default") return level !== "off";
  const mode = s?.inference?.thinking;
  if (mode === "on") return true;
  if (mode === "off") return false;
  return Boolean(thinkLevel && thinkLevel !== "off");
}

export type MemoryEstimateInput = {
  fileBytes: number;
  contextLength: number;
  blockCount?: number;
  embeddingLength?: number;
  /** KV-cache element size against f16: q8_0 ≈ 0.53, q4_0 ≈ 0.28. */
  kvFactor?: number;
};

/**
 * Basalt's reasoning_effort values: Qwen4's encoder takes xhigh / high / low / off
 * ("none" on the wire). InfiniBot's levels (minimal … xhigh) map to the nearest.
 */
export function basaltEffort(level: string | undefined): string | undefined {
  switch ((level ?? "").trim().toLowerCase()) {
    case "off":
    case "none":
      return "none";
    case "minimal":
    case "low":
      return "low";
    case "medium":
    case "high":
      return "high";
    case "xhigh":
    case "max":
      return "xhigh";
    default:
      return undefined;
  }
}

export function kvFactorOf(type: string | undefined): number {
  if (type === "q8_0" || type === "int8" || type === "k8v8") return 0.53;
  if (type === "k8v4") return 0.41;
  if (type === "nvfp4") return 0.3;
  return type === "q4_0" ? 0.28 : 1;
}

/**
 * VRAM estimate before load: weights plus KV cache plus compute buffers.
 * Calibrated on this host's 27B Qwen (65 blocks, 5120 embedding): measured
 * 18.3 GiB at 4096 and 20.7 GiB at 32768 against 18.3 / 20.8 here. Ollama's
 * /api/ps size understates this. Null when the model doesn't report the sizes
 * this needs: we don't guess.
 */
export function estimateMemoryMb(m: MemoryEstimateInput): number | null {
  if (!m.fileBytes || !m.blockCount || !m.embeddingLength) return null;
  // Checked 2026-11-04 (same model): 22.5 GiB at 65536 f16 against 22.3 here;
  // 23.6 GiB at 131072 q8_0 against 23.6.
  const kvBytes = ((m.contextLength * m.blockCount * m.embeddingLength) / 4) * (m.kvFactor ?? 1);
  return Math.round(((m.fileBytes + kvBytes) / (1024 * 1024)) * 1.06);
}
