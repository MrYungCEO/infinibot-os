import crypto from "node:crypto";
import type { StreamFn } from "@mariozechner/pi-agent-core";
import type {
  AssistantMessage,
  Context,
  Model,
  Api,
  TextContent,
  ThinkingContent,
  ToolCall,
} from "@mariozechner/pi-ai";
import { AssistantMessageEventStream } from "@mariozechner/pi-ai/dist/utils/event-stream.js";
import type { EngineTimings } from "./speed-meter.js";

/**
 * Chat over Ollama's native /api/chat. /v1 can't carry sampling or load options
 * and reports no timings, so per-model settings and engine tokens/sec need this.
 * Emits the same event stream pi-ai's OpenAI provider does.
 */

export type NativeMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  images?: string[];
  thinking?: string;
  tool_name?: string;
  tool_calls?: Array<{ function: { name: string; arguments: Record<string, unknown> } }>;
};

type NativeChunk = {
  message?: {
    content?: string;
    thinking?: string;
    tool_calls?: Array<{ function?: { name?: string; arguments?: Record<string, unknown> } }>;
  };
  done?: boolean;
  done_reason?: string;
  error?: string;
  prompt_eval_count?: number;
  prompt_eval_duration?: number;
  eval_count?: number;
  eval_duration?: number;
  load_duration?: number;
};

export function toNativeMessages(context: Context, systemPrompt?: string): NativeMessage[] {
  const out: NativeMessage[] = [];
  const system = systemPrompt ?? context.systemPrompt;
  if (system) out.push({ role: "system", content: system });
  for (const m of context.messages) {
    if (m.role === "user") {
      if (typeof m.content === "string") {
        out.push({ role: "user", content: m.content });
        continue;
      }
      const images = m.content.flatMap((c) => (c.type === "image" ? [c.data] : []));
      out.push({
        role: "user",
        content: m.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("\n"),
        ...(images.length ? { images } : {}),
      });
    } else if (m.role === "assistant") {
      const text = m.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("");
      const thinking = m.content
        .flatMap((c) => (c.type === "thinking" ? [c.thinking] : []))
        .join("");
      const calls = m.content.flatMap((c) => (c.type === "toolCall" ? [c] : []));
      out.push({
        role: "assistant",
        content: text,
        ...(thinking ? { thinking } : {}),
        ...(calls.length
          ? {
              tool_calls: calls.map((c) => ({
                function: { name: c.name, arguments: c.arguments },
              })),
            }
          : {}),
      });
    } else if (m.role === "toolResult") {
      const images = m.content.flatMap((c) => (c.type === "image" ? [c.data] : []));
      out.push({
        role: "tool",
        tool_name: m.toolName,
        content: m.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("\n"),
        ...(images.length ? { images } : {}),
      });
    }
  }
  return out;
}

export function toNativeTools(context: Context) {
  return (context.tools ?? []).map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));
}

/**
 * Characters per token, on the safe side. Measured with Ollama's
 * prompt_eval_count (2026-11-04, huihui Qwen3.8): full cloud-size prompt
 * 219.4k chars = 58,232 tokens (3.77); slim local prompt 77.1k = 19,718
 * (3.91); long chat with tool output 146.4k = 43,162 (3.39). Fitting with
 * 3.3 keeps a fitted prompt under num_ctx, where Ollama would cut it silently.
 */
const CHARS_PER_TOKEN = 3.3;

const noImages = (key: string, value: unknown) => (key === "images" ? undefined : value);

function charsToTokens(chars: number): number {
  return Math.round(chars / CHARS_PER_TOKEN);
}

export function estimatePromptTokens(body: Record<string, unknown>): number {
  return charsToTokens(
    JSON.stringify(body.messages ?? [], noImages).length + JSON.stringify(body.tools ?? []).length,
  );
}

/** Room left for the reply when fitting a prompt into num_ctx. */
export function replyReserve(numCtx: number, numPredict: unknown): number {
  const asked = typeof numPredict === "number" && numPredict > 0 ? numPredict : 4096;
  return Math.min(asked, Math.floor(numCtx / 8));
}

export type FitInfo = {
  numCtx: number;
  before: number;
  after: number;
  /** System prompt + tool schemas + the newest user message. */
  fixed: number;
  systemTokens: number;
  toolTokens: number;
  trimmedToolResults: number;
  droppedMessages: number;
};

const OLD_TOOL_KEEP = 1200;
const CURRENT_TOOL_KEEP = [4000, 1500];

function trimText(text: string, keep: number, what: string): string {
  if (text.length <= keep) return text;
  const head = Math.floor(keep * 0.75);
  const tail = keep - head;
  return `${text.slice(0, head)}\n…[${what}: ${text.length - keep} chars left out to fit the local context window]…\n${text.slice(-tail)}`;
}

/**
 * Fit a native request into num_ctx instead of failing the turn. In order:
 * old tool results are cut to their head and tail and old thinking dropped;
 * then the oldest whole turns are dropped (the system prompt is told);
 * then the current turn's tool results are cut. Only when the system prompt,
 * tools and newest user message alone don't fit does this return an error.
 * The session transcript is never changed here; compaction still runs.
 */
export function fitMessagesToWindow(
  messages: NativeMessage[],
  tools: unknown[],
  numCtx: number,
  numPredict?: unknown,
): { messages: NativeMessage[]; info: FitInfo; error?: string } {
  const budget = numCtx - replyReserve(numCtx, numPredict);
  const toolChars = tools.length ? JSON.stringify(tools).length : 0;
  const msgChars = (m: NativeMessage) => JSON.stringify(m, noImages).length + 1;
  let out = messages.map((m) => ({ ...m }));
  const total = () => charsToTokens(out.reduce((n, m) => n + msgChars(m), 2) + toolChars);
  const before = total();
  const info: FitInfo = {
    numCtx,
    before,
    after: before,
    fixed: 0,
    systemTokens: out[0]?.role === "system" ? charsToTokens(msgChars(out[0])) : 0,
    toolTokens: charsToTokens(toolChars),
    trimmedToolResults: 0,
    droppedMessages: 0,
  };
  const lastUserIdx = () => {
    for (let i = out.length - 1; i >= 0; i--) if (out[i]?.role === "user") return i;
    return out.length;
  };
  const sysOffset = out[0]?.role === "system" ? 1 : 0;
  if (before <= budget) return { messages: out, info };

  // 1. Old tool results and thinking.
  let lastUser = lastUserIdx();
  for (let i = sysOffset; i < lastUser; i++) {
    const m = out[i];
    if (!m) continue;
    if (m.thinking) delete m.thinking;
    if (m.role === "tool" && m.content.length > OLD_TOOL_KEEP) {
      m.content = trimText(m.content, OLD_TOOL_KEEP, "older tool output");
      info.trimmedToolResults++;
    }
  }

  // 2. Oldest whole turns (user message up to the next user message).
  while (total() > budget) {
    lastUser = lastUserIdx();
    if (lastUser <= sysOffset) break;
    let end = sysOffset + 1;
    while (end < lastUser && out[end]?.role !== "user") end++;
    info.droppedMessages += end - sysOffset;
    out.splice(sysOffset, end - sysOffset);
  }
  if (info.droppedMessages > 0 && sysOffset === 1 && out[0]) {
    out[0] = {
      ...out[0],
      content: `${out[0].content}\n\n[Context note: ${info.droppedMessages} earlier messages of this chat were left out to fit this local model's ${numCtx.toLocaleString("en-US")}-token window. If you need them, use sessions_history or memory_search, or ask.]`,
    };
  }

  // 3. The current turn's tool results, newest kept longest.
  for (const keep of CURRENT_TOOL_KEEP) {
    if (total() <= budget) break;
    lastUser = lastUserIdx();
    const toolIdx = out.flatMap((m, i) => (i > lastUser && m.role === "tool" ? [i] : []));
    for (const i of toolIdx.slice(0, Math.max(0, toolIdx.length - 1))) {
      const m = out[i];
      if (m && m.content.length > keep) {
        m.content = trimText(m.content, keep, "tool output");
        info.trimmedToolResults++;
      }
    }
    const last = toolIdx[toolIdx.length - 1];
    const lm = last !== undefined ? out[last] : undefined;
    if (lm && total() > budget && lm.content.length > keep) {
      lm.content = trimText(lm.content, keep, "tool output");
      info.trimmedToolResults++;
    }
  }

  info.after = total();
  lastUser = lastUserIdx();
  const userMsg = out[lastUser];
  info.fixed =
    info.systemTokens + info.toolTokens + (userMsg ? charsToTokens(msgChars(userMsg)) : 0);
  if (info.after > budget) {
    return {
      messages: out,
      info,
      error: localWindowTooSmallMessage(info),
    };
  }
  return { messages: out, info };
}

/** Parsed by humanizeProviderError into an actionable message. */
export function localWindowTooSmallMessage(
  info: Pick<FitInfo, "numCtx" | "fixed" | "systemTokens" | "toolTokens" | "after">,
): string {
  return `context length exceeded (local window): prompt needs about ${info.after} tokens (fixed part ${info.fixed}: system ${info.systemTokens}, tools ${info.toolTokens}) but num_ctx is ${info.numCtx}`;
}

/**
 * Ollama never reports an overflow: it cuts the prompt to num_ctx / 2 and answers
 * anyway, so tools or the system prompt vanish with no error. These two checks
 * turn that into an overflow error, which the runner compacts and retries.
 */
export function promptOverflowMessage(estimated: number, numCtx: unknown): string | null {
  // Kept for callers that only check; native chat fits first (fitMessagesToWindow).
  if (typeof numCtx !== "number" || estimated <= numCtx * 1.1) return null;
  return `context length exceeded: prompt is about ${estimated} tokens, num_ctx is ${numCtx}`;
}

/** The cut's signature: about num_ctx / 2 accepted of a prompt well above that. */
export function promptWasCut(
  estimated: number,
  accepted: number | undefined,
  numCtx: unknown,
): boolean {
  if (typeof numCtx !== "number" || accepted === undefined) return false;
  return accepted < estimated * 0.6 && Math.abs(accepted - numCtx / 2) < numCtx * 0.05;
}

export type OllamaNativeOptions = {
  /** Ollama root, no /v1. */
  baseUrl: string;
  options: Record<string, unknown>;
  keepAlive?: string;
  think: boolean;
  systemPrompt?: string;
  fetchImpl?: typeof fetch;
  onDelta?: () => void;
  onDone?: (t: EngineTimings) => void;
  onRequest?: (body: Record<string, unknown>) => void;
  /** Called when a request had to be fitted into num_ctx. */
  onFit?: (info: FitInfo) => void;
};

export function createOllamaNativeStreamFn(cfg: OllamaNativeOptions): StreamFn {
  return (model, context, streamOptions) => {
    const stream = new AssistantMessageEventStream();
    const output: AssistantMessage = {
      role: "assistant",
      content: [],
      api: (model as Model<Api>).api,
      provider: (model as Model<Api>).provider,
      model: (model as Model<Api>).id,
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "stop",
      timestamp: Date.now(),
    };

    const run = async () => {
      const options = { ...cfg.options };
      if (options.temperature === undefined && streamOptions?.temperature !== undefined) {
        options.temperature = streamOptions.temperature;
      }
      if (options.num_predict === undefined && streamOptions?.maxTokens !== undefined) {
        options.num_predict = streamOptions.maxTokens;
      }
      const tools = toNativeTools(context as Context);
      const body: Record<string, unknown> = {
        model: (model as Model<Api>).id,
        stream: true,
        think: cfg.think,
        messages: toNativeMessages(context as Context, cfg.systemPrompt),
        options,
        ...(tools.length ? { tools } : {}),
        ...(cfg.keepAlive ? { keep_alive: cfg.keepAlive } : {}),
      };
      let fittedFrom: number | undefined;
      if (typeof options.num_ctx === "number" && options.num_ctx > 0) {
        const fit = fitMessagesToWindow(
          body.messages as NativeMessage[],
          tools,
          options.num_ctx,
          options.num_predict,
        );
        if (fit.info.after !== fit.info.before || fit.error) cfg.onFit?.(fit.info);
        if (fit.error) throw new Error(fit.error);
        if (fit.info.after !== fit.info.before) fittedFrom = fit.info.before;
        body.messages = fit.messages;
      }
      cfg.onRequest?.(body);
      streamOptions?.onPayload?.(body);
      const estimated = estimatePromptTokens(body);
      const res = await (cfg.fetchImpl ?? fetch)(`${cfg.baseUrl}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: streamOptions?.signal,
      });
      if (!res.ok || !res.body) {
        const text = await res.text().catch(() => "");
        throw new Error(`${res.status} ${text.slice(0, 400)}`);
      }
      stream.push({ type: "start", partial: output });

      type Open = { block: TextContent | ThinkingContent; index: number } | null;
      let open: Open = null;
      const closeOpen = () => {
        if (!open) return;
        const { block, index } = open;
        if (block.type === "text") {
          stream.push({
            type: "text_end",
            contentIndex: index,
            content: block.text,
            partial: output,
          });
        } else {
          stream.push({
            type: "thinking_end",
            contentIndex: index,
            content: block.thinking,
            partial: output,
          });
        }
        open = null;
      };
      const addText = (delta: string, kind: "text" | "thinking") => {
        if (open?.block.type !== kind) {
          closeOpen();
          const block: TextContent | ThinkingContent =
            kind === "text" ? { type: "text", text: "" } : { type: "thinking", thinking: "" };
          output.content.push(block);
          open = { block, index: output.content.length - 1 };
          stream.push({
            type: kind === "text" ? "text_start" : "thinking_start",
            contentIndex: open.index,
            partial: output,
          });
        }
        const cur = open as NonNullable<Open>;
        if (cur.block.type === "text") cur.block.text += delta;
        else cur.block.thinking += delta;
        stream.push({
          type: kind === "text" ? "text_delta" : "thinking_delta",
          contentIndex: cur.index,
          delta,
          partial: output,
        });
        cfg.onDelta?.();
      };

      let finalChunk: NativeChunk | undefined;
      let hadTools = false;
      const handle = (chunk: NativeChunk) => {
        if (chunk.error) throw new Error(chunk.error);
        if (chunk.message?.thinking) addText(chunk.message.thinking, "thinking");
        if (chunk.message?.content) addText(chunk.message.content, "text");
        for (const call of chunk.message?.tool_calls ?? []) {
          closeOpen();
          hadTools = true;
          const toolCall: ToolCall = {
            type: "toolCall",
            id: `call_${crypto.randomBytes(6).toString("hex")}`,
            name: String(call.function?.name ?? ""),
            arguments: call.function?.arguments ?? {},
          };
          output.content.push(toolCall);
          const index = output.content.length - 1;
          stream.push({ type: "toolcall_start", contentIndex: index, partial: output });
          stream.push({
            type: "toolcall_delta",
            contentIndex: index,
            delta: JSON.stringify(toolCall.arguments),
            partial: output,
          });
          stream.push({ type: "toolcall_end", contentIndex: index, toolCall, partial: output });
          cfg.onDelta?.();
        }
        if (chunk.done) finalChunk = chunk;
      };

      const decoder = new TextDecoder();
      let buf = "";
      for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
        buf += decoder.decode(part, { stream: true });
        let nl = buf.indexOf("\n");
        while (nl >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (line) handle(JSON.parse(line) as NativeChunk);
          nl = buf.indexOf("\n");
        }
      }
      if (buf.trim()) handle(JSON.parse(buf) as NativeChunk);
      closeOpen();
      if (!finalChunk) throw new Error("Ollama closed the stream before finishing");
      if (promptWasCut(estimated, finalChunk.prompt_eval_count, options.num_ctx)) {
        throw new Error(
          `context length exceeded: Ollama kept ${finalChunk.prompt_eval_count} of about ${estimated} prompt tokens`,
        );
      }

      output.usage.input = finalChunk.prompt_eval_count ?? 0;
      // The request was cut to fit: report it as (just under) a full window so
      // the session's threshold compaction (window − reserve) summarizes the
      // history after this turn, instead of old turns silently falling out of
      // every later request. Never above num_ctx: pi treats input > window on
      // a good reply as a silent overflow and would drop the reply and retry.
      if (fittedFrom !== undefined && typeof options.num_ctx === "number") {
        // The budget the session compacts against (it can exceed num_ctx after
        // a spill step-down); pi calls input > contextWindow an overflow.
        const window = Math.max(options.num_ctx, (model as Model<Api>).contextWindow ?? 0);
        const full = Math.min(fittedFrom, window - 1);
        if (full > output.usage.input) output.usage.input = full;
      }
      output.usage.output = finalChunk.eval_count ?? 0;
      output.usage.totalTokens = output.usage.input + output.usage.output;
      cfg.onDone?.({
        promptTokens: finalChunk.prompt_eval_count,
        promptEvalNs: finalChunk.prompt_eval_duration,
        outputTokens: finalChunk.eval_count,
        evalNs: finalChunk.eval_duration,
        loadNs: finalChunk.load_duration,
      });
      output.stopReason = hadTools
        ? "toolUse"
        : finalChunk.done_reason === "length"
          ? "length"
          : "stop";
      stream.push({
        type: "done",
        reason: output.stopReason as "stop" | "length" | "toolUse",
        message: output,
      });
      stream.end();
    };

    run().catch((err: unknown) => {
      output.stopReason = streamOptions?.signal?.aborted ? "aborted" : "error";
      output.errorMessage = err instanceof Error ? err.message : String(err);
      stream.push({ type: "error", reason: output.stopReason, error: output });
      stream.end();
    });
    return stream;
  };
}
