import type { StreamFn } from "@mariozechner/pi-agent-core";
import type { Api, Model } from "@mariozechner/pi-ai";
import { streamSimple } from "@mariozechner/pi-ai";

/**
 * Thinking "off" on a local reasoning model (Qwen3.x on Ollama / vLLM) still
 * reasons by default: one secure-chat turn spent 9k hidden tokens (~5 min on a
 * shared GPU) before answering. pi-ai only sends reasoning params when thinking
 * is ON, so when it is off we add the endpoint's explicit "don't think" switch:
 *   Ollama (OpenAI compat): reasoning_effort "none"
 *   vLLM, llama.cpp: chat_template_kwargs.enable_thinking = false
 * Returns the wrapped streamFn, or undefined when nothing applies.
 */
export function wrapStreamFnThinkingOff(params: {
  streamFn?: StreamFn;
  provider: string;
  baseUrl?: string;
  thinkLevel?: string;
  local: boolean;
}): StreamFn | undefined {
  if (!params.local) return undefined;
  if (params.thinkLevel && params.thinkLevel !== "off") return undefined;
  const provider = params.provider.trim().toLowerCase();
  const base = params.baseUrl ?? "";
  const kind =
    provider === "ollama" || /:11434(\/|$)/.test(base)
      ? "ollama"
      : /^(vllm|llama)/.test(provider)
        ? "vllm"
        : null;
  if (!kind) return undefined;
  const underlying = params.streamFn ?? streamSimple;
  return (model, context, options) =>
    underlying(model as Model<Api>, context, {
      ...options,
      onPayload: (payload: unknown) => {
        if (payload && typeof payload === "object") {
          const p = payload as Record<string, unknown>;
          if (kind === "ollama") {
            if (p.reasoning_effort === undefined) p.reasoning_effort = "none";
          } else {
            // Qwen4's jinja raises on enable_thinking=false + reasoning_effort=low.
            // llama.cpp maps "off"/"none" to thinking disabled; "off" is the
            // value Qwen4's template accepts.
            p.reasoning_effort = "off";
            const kwargs = (p.chat_template_kwargs ?? {}) as Record<string, unknown>;
            p.chat_template_kwargs = { ...kwargs, enable_thinking: false };
          }
        }
        options?.onPayload?.(payload);
      },
    });
}

/**
 * llama.cpp / vLLM chat templates (Qwen4) accept only low / high / xhigh:
 * `reasoning_effort: "minimal"` (voice) or "medium" (/think medium) is a 400
 * that costs a failed round-trip before any fallback. Map to the nearest level.
 */
export function clampLocalReasoningEffort(effort: unknown): unknown {
  if (typeof effort !== "string") return effort;
  switch (effort.trim().toLowerCase()) {
    case "minimal":
    case "low":
      return "low";
    case "medium":
    case "high":
      return "high";
    default:
      return effort;
  }
}

/** True for an OpenAI-compatible llama.cpp / vLLM / Strata endpoint (not Ollama). */
export function isLlamaCppLikeEndpoint(provider: string, baseUrl?: string): boolean {
  const p = provider.trim().toLowerCase();
  if (p === "ollama" || p.startsWith("ollama-") || /:11434(\/|$)/.test(baseUrl ?? "")) return false;
  return /^(vllm|llama|strata)/.test(p);
}

/** Mutates an outgoing chat-completions payload for a llama.cpp-like endpoint. */
export function clampLocalPayload(payload: unknown): void {
  if (!payload || typeof payload !== "object") return;
  const p = payload as Record<string, unknown>;
  if (p.reasoning_effort !== undefined)
    p.reasoning_effort = clampLocalReasoningEffort(p.reasoning_effort);
}

/**
 * Wrap a streamFn so every local llama.cpp payload gets clamped reasoning
 * effort, the session's pinned slot (`id_slot` — its own KV cache, never
 * another session's) and a reply cap that leaves room in the window.
 */
export function wrapStreamFnLocalClamp(params: {
  streamFn?: StreamFn;
  provider: string;
  baseUrl?: string;
  local: boolean;
  /** Current llama-server slot for this run (changes across suspend/resume). */
  slotId?: () => number | undefined;
  /** Hard cap for max_tokens (context budget). */
  maxTokensCap?: number;
}): StreamFn | undefined {
  if (!params.local || !isLlamaCppLikeEndpoint(params.provider, params.baseUrl)) return undefined;
  const underlying = params.streamFn ?? streamSimple;
  return (model, context, options) =>
    underlying(model as Model<Api>, context, {
      ...options,
      onPayload: (payload: unknown) => {
        clampLocalPayload(payload);
        applyLocalSlotAndBudget(payload, {
          slotId: params.slotId?.(),
          maxTokensCap: params.maxTokensCap,
        });
        options?.onPayload?.(payload);
      },
    });
}

export function applyLocalSlotAndBudget(
  payload: unknown,
  opts: { slotId?: number; maxTokensCap?: number },
): void {
  if (!payload || typeof payload !== "object") return;
  const p = payload as Record<string, unknown>;
  if (typeof opts.slotId === "number" && opts.slotId >= 0) {
    p.id_slot = opts.slotId;
    if (p.cache_prompt === undefined) p.cache_prompt = true;
  }
  if (opts.maxTokensCap && opts.maxTokensCap > 0) {
    for (const k of ["max_tokens", "max_completion_tokens"]) {
      const v = p[k];
      if (typeof v === "number" && v > opts.maxTokensCap) p[k] = opts.maxTokensCap;
    }
    if (p.max_tokens === undefined && p.max_completion_tokens === undefined) {
      p.max_tokens = opts.maxTokensCap;
    }
  }
}
