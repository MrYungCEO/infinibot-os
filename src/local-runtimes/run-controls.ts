import type { StreamFn } from "@mariozechner/pi-agent-core";
import type { Api, AssistantMessage, Context, Model } from "@mariozechner/pi-ai";
import { streamSimple } from "@mariozechner/pi-ai";
import { AssistantMessageEventStream } from "@mariozechner/pi-ai/dist/utils/event-stream.js";
import { emitAgentEvent } from "../infra/agent-events.js";
import { createSubsystemLogger } from "../logging/subsystem.js";
import {
  applySystemPrompt,
  basaltEffort,
  resolveThinking,
  toOllamaRequest,
  toOpenAiPayload,
  type LocalEngine,
  type LocalModelSettings,
} from "./model-params.js";
import { recordModelSpeed } from "./model-settings-store.js";
import { createOllamaNativeStreamFn } from "./ollama-native-stream.js";
import {
  effectiveNumCtx,
  readVramShare,
  recordSpill,
  stepDownContext,
} from "./ollama-spill-guard.js";
import type { LocalRuntimeSpec } from "./registry.js";
import { createSpeedMeter, type EngineTimings } from "./speed-meter.js";

const log = createSubsystemLogger("local-runtimes");

export function engineOf(spec: LocalRuntimeSpec): LocalEngine {
  if (spec.kind === "ollama") return "ollama";
  const unit = spec.unit ?? "";
  // Units the serve kit / Local Models hub write are known engines even when config says "openai".
  if ((!spec.engine || spec.engine === "openai") && unit.startsWith("strata")) return "strata";
  if ((!spec.engine || spec.engine === "openai") && /^(ib-)?llamacpp/.test(unit)) return "llamacpp";
  if ((!spec.engine || spec.engine === "openai") && /^(ib-)?basalt/.test(unit)) return "basalt";
  return spec.engine ?? "openai";
}

export type LocalRunControlsParams = {
  spec: LocalRuntimeSpec;
  settings: LocalModelSettings;
  streamFn?: StreamFn;
  thinkLevel?: string;
  runId: string;
  sessionKey?: string;
  /** Resolved model base (with /v1 for Ollama's OpenAI endpoint). */
  baseUrl?: string;
  nativeOllama?: boolean;
  /** The owner saved a context length: never step it down, only report. */
  contextPinned?: boolean;
  fetchImpl?: typeof fetch;
  emit?: (runId: string, sessionKey: string | undefined, data: Record<string, unknown>) => void;
  persist?: typeof recordModelSpeed;
};

function defaultEmit(runId: string, sessionKey: string | undefined, data: Record<string, unknown>) {
  emitAgentEvent({ runId, stream: "notice", ...(sessionKey ? { sessionKey } : {}), data });
}

/** Re-emit a pi-ai stream while timing its deltas. */
function metered(
  source: ReturnType<StreamFn>,
  onDelta: () => void,
  onEnd: (m: AssistantMessage | undefined) => void,
): ReturnType<StreamFn> {
  const out = new AssistantMessageEventStream();
  void (async () => {
    let finished = false;
    try {
      const events = (await source) as unknown as AsyncIterable<Parameters<typeof out.push>[0]>;
      for await (const ev of events) {
        if (
          ev.type === "text_delta" ||
          ev.type === "thinking_delta" ||
          ev.type === "toolcall_delta"
        ) {
          onDelta();
        }
        if (ev.type === "done") {
          finished = true;
          onEnd(ev.message);
        } else if (ev.type === "error") {
          finished = true;
          onEnd(ev.error);
        }
        out.push(ev);
      }
    } finally {
      if (!finished) onEnd(undefined);
      out.end();
    }
  })();
  return out;
}

/**
 * The single place a local run gets its settings and speed telemetry.
 * Ollama goes native; everything else stays on pi-ai with extra payload fields.
 */
export function wrapStreamFnLocalControls(params: LocalRunControlsParams): StreamFn {
  const { spec, settings } = params;
  const engine = engineOf(spec);
  const emit = params.emit ?? defaultEmit;
  const underlying = params.streamFn ?? streamSimple;

  return (model, context, options) => {
    const id = (model as Model<Api>).id;
    const meter = createSpeedMeter({
      runtimeId: spec.id,
      engine,
      model: id,
      emit: (s) => emit(params.runId, params.sessionKey, s),
      persist: params.persist ?? recordModelSpeed,
    });
    const systemPrompt = applySystemPrompt((context as Context).systemPrompt, settings);

    if (engine === "ollama" && params.nativeOllama !== false) {
      const { options: wire, keepAlive } = toOllamaRequest(settings);
      const base = (params.baseUrl ?? spec.baseUrl).replace(/\/v1\/?$/, "").replace(/\/+$/, "");
      const configuredCtx = typeof wire.num_ctx === "number" ? wire.num_ctx : undefined;
      if (configuredCtx !== undefined) {
        const eff = effectiveNumCtx(id, configuredCtx, { pinned: params.contextPinned });
        if (eff !== configuredCtx) {
          log.warn(
            `local model ${id}: using num_ctx ${eff} instead of ${configuredCtx} (it loaded partly on the CPU at ${configuredCtx}; retrying the full size in 20 min)`,
          );
          wire.num_ctx = eff;
        }
      }
      const sentCtx = typeof wire.num_ctx === "number" ? wire.num_ctx : undefined;
      const checkSpill = async () => {
        if (sentCtx === undefined) return;
        const vram = await readVramShare(base, id, params.fetchImpl);
        if (!vram || vram.share >= 0.98 || (vram.contextLength && vram.contextLength !== sentCtx))
          return;
        recordSpill(id, sentCtx, vram.share);
        const pct = Math.round(vram.share * 100);
        log.warn(
          params.contextPinned
            ? `local model ${id} is only ${pct}% on the GPU at the saved num_ctx ${sentCtx}: it runs slower. Lower Context length or free GPU memory.`
            : `local model ${id} is only ${pct}% on the GPU at num_ctx ${sentCtx}; next turns use ${stepDownContext(sentCtx)} so it stays on the GPU`,
        );
      };
      let timings: EngineTimings | undefined;
      const native = createOllamaNativeStreamFn({
        baseUrl: base,
        options: wire,
        keepAlive,
        think: resolveThinking(settings, params.thinkLevel),
        systemPrompt,
        fetchImpl: params.fetchImpl,
        onDelta: () => meter.chunk(),
        onDone: (t) => {
          timings = t;
          void checkSpill().catch(() => undefined);
        },
        onFit: (f) => {
          log.info(
            `local context fit: runId=${params.runId} model=${id} num_ctx=${f.numCtx} prompt ${f.before}→${f.after} tokens (fixed ${f.fixed}: system ${f.systemTokens}, tools ${f.toolTokens}), dropped ${f.droppedMessages} old messages, trimmed ${f.trimmedToolResults} tool results`,
          );
        },
      });
      return metered(
        native(model, context, options),
        () => undefined,
        (m) => {
          if (m?.stopReason === "error" && !timings) return;
          meter.finish({ engine: timings });
        },
      );
    }

    const extra = toOpenAiPayload(settings, engine);
    const level = settings.inference?.thinkingLevel;
    const mode =
      level && level !== "default"
        ? level === "off"
          ? "off"
          : "on"
        : settings.inference?.thinking;
    const stream = underlying(
      model as Model<Api>,
      { ...(context as Context), systemPrompt },
      {
        ...options,
        ...(settings.inference?.maxTokens !== undefined
          ? { maxTokens: settings.inference.maxTokens }
          : {}),
        onPayload: (payload: unknown) => {
          if (payload && typeof payload === "object") {
            const p = payload as Record<string, unknown>;
            Object.assign(p, extra);
            // Loop-guard companion: a small flat presence penalty nudges Basalt off
            // re-emitting the same tool call. Flat (not count-based) and tiny so tool-call
            // JSON keys are unaffected; skipped when the user set any penalty or runs greedy.
            if (
              engine === "basalt" &&
              extra.presence_penalty === undefined &&
              extra.frequency_penalty === undefined &&
              extra.repetition_penalty === undefined &&
              p.presence_penalty === undefined &&
              p.temperature !== 0
            ) {
              p.presence_penalty = 0.2;
            }
            const templated = engine === "vllm" || engine === "llamacpp" || engine === "strata";
            if (templated && mode && mode !== "default") {
              p.chat_template_kwargs = {
                ...(p.chat_template_kwargs as Record<string, unknown> | undefined),
                enable_thinking: mode === "on",
              };
            }
            if (engine === "basalt") {
              // Basalt takes thinking on/off through reasoning_effort (none | low | high | xhigh);
              // a value it doesn't know (minimal, medium) is a 400.
              // No per-model level: the chat's think level decides (off → "none").
              const chatOff = !params.thinkLevel || params.thinkLevel === "off";
              const want =
                mode === "off"
                  ? "none"
                  : level && level !== "default"
                    ? basaltEffort(level)
                    : mode === "on"
                      ? (basaltEffort(p.reasoning_effort as string | undefined) ?? "high")
                      : chatOff
                        ? "none"
                        : basaltEffort(
                            (p.reasoning_effort as string | undefined) ?? params.thinkLevel,
                          );
              if (want) p.reasoning_effort = want;
              else delete p.reasoning_effort;
              delete p.chat_template_kwargs;
            } else if (mode === "off") delete p.reasoning_effort;
            // Never send an effort with thinking off: Qwen4's template 500s on that combo.
            else if (level && level !== "default" && level !== "off") p.reasoning_effort = level;
          }
          options?.onPayload?.(payload);
        },
      },
    );
    return metered(
      stream,
      () => meter.chunk(),
      (m) => {
        if (m?.stopReason === "error" && !m.usage.output) return;
        meter.finish({
          outputTokens: m?.usage.output || undefined,
          promptTokens: m ? m.usage.input + m.usage.cacheRead : undefined,
        });
      },
    );
  };
}
