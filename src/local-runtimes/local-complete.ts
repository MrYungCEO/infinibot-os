import {
  clampLocalPayload,
  clampLocalReasoningEffort,
  isLlamaCppLikeEndpoint,
} from "../agents/pi-embedded-runner/local-thinking.js";
import type { AgentMessage, StreamFn } from "@mariozechner/pi-agent-core";
import type {
  Api,
  AssistantMessage,
  AssistantMessageEventStream,
  Context,
  Model,
} from "@mariozechner/pi-ai";
import { complete, completeSimple, streamSimple } from "@mariozechner/pi-ai";
import { convertToLlm, serializeConversation } from "@mariozechner/pi-coding-agent";
import { wrapStreamFnLocalControls } from "./run-controls.js";
import { resolveLocalRunControls } from "./runtime.js";

/**
 * One-shot calls outside the agent runner (voice fast turn, image tool, goal
 * judges and similar). Ollama's /v1 can't carry a load profile, so a call there
 * reloads a tuned model, and the next chat reloads it back. On a local Ollama
 * model these go native with the same profile; anything else is plain pi-ai.
 */
function ollamaStream(model: Model<Api>): StreamFn | null {
  const local = resolveLocalRunControls({
    provider: model.provider,
    modelId: model.id,
    baseUrl: model.baseUrl,
  });
  if (!local?.nativeOllama || local.spec.kind !== "ollama") return null;
  return wrapStreamFnLocalControls({ ...local, runId: "local-helper", emit: () => undefined });
}

export function isLocalOllamaModel(model: Model<Api>): boolean {
  return ollamaStream(model) !== null;
}

/**
 * pi's generateSummary calls /v1 from inside its own package, which would reload
 * the model at compaction time, so tuned local models summarize here instead.
 */
export async function summarizeOnLocalModel(params: {
  messages: AgentMessage[];
  model: Model<Api>;
  apiKey: string;
  signal: AbortSignal;
  reserveTokens: number;
  customInstructions?: string;
  previousSummary?: string;
}): Promise<string> {
  const conversation = serializeConversation(convertToLlm(params.messages));
  const parts = [
    `<conversation>\n${conversation}\n</conversation>`,
    params.previousSummary
      ? `<previous-summary>\n${params.previousSummary}\n</previous-summary>`
      : "",
    "Summarize this conversation so work can continue without it. Keep the goal, decisions, facts the user stated (exact names, numbers and codes), file paths, work done and what is next. Merge in any previous summary. Be concise.",
    params.customInstructions ? `Additional focus: ${params.customInstructions}` : "",
  ];
  const reply = await completeSimpleLocalAware(
    params.model,
    {
      systemPrompt:
        "You summarize conversations. Do not continue them or answer questions in them.",
      messages: [
        { role: "user", content: parts.filter(Boolean).join("\n\n"), timestamp: Date.now() },
      ],
    },
    {
      maxTokens: Math.floor(params.reserveTokens * 0.8),
      apiKey: params.apiKey,
      signal: params.signal,
    },
  );
  if (reply.stopReason === "error") {
    throw new Error(`Summarization failed: ${reply.errorMessage ?? "unknown error"}`);
  }
  return reply.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("\n");
}

export function streamSimpleLocalAware(
  ...args: Parameters<typeof streamSimple>
): ReturnType<typeof streamSimple> {
  const native = ollamaStream(args[0]);
  if (!native) {
    const [model, context, options] = args;
    const m = model as { provider?: string; baseUrl?: string };
    if (!isLlamaCppLikeEndpoint(m.provider ?? "", m.baseUrl)) return streamSimple(...args);
    const reasoning = (options as { reasoning?: unknown } | undefined)?.reasoning;
    return streamSimple(model, context, {
      ...options,
      ...(reasoning !== undefined
        ? { reasoning: clampLocalReasoningEffort(reasoning) as "low" | "high" }
        : {}),
      onPayload: (payload: unknown) => {
        clampLocalPayload(payload);
        options?.onPayload?.(payload);
      },
    });
  }
  return native(...(args as Parameters<StreamFn>)) as AssistantMessageEventStream;
}

async function finished(stream: ReturnType<StreamFn>): Promise<AssistantMessage> {
  return (await stream).result();
}

export function completeSimpleLocalAware(
  ...args: Parameters<typeof completeSimple>
): ReturnType<typeof completeSimple> {
  const native = ollamaStream(args[0]);
  return native ? finished(native(...(args as Parameters<StreamFn>))) : completeSimple(...args);
}

export function completeLocalAware(model: Model<Api>, context: Context, options?: object) {
  const native = ollamaStream(model);
  return native
    ? finished(native(model, context, options as Parameters<StreamFn>[2]))
    : complete(model, context, options as Parameters<typeof complete>[2]);
}
