/**
 * The operator's brain: ONE lean chat-completions call per step, streamed.
 *
 * The model writes one JSON action per line; each line is parsed and handed
 * to the executor the moment its newline arrives, so the first click overlaps
 * the rest of the generation ("streaming tool calls", the cheap way: no tool
 * schema round-trips, no 667-skill system prompt). Default brain: the local
 * Basalt Qwen4 35B-A3B (OpenAI-compatible, thinking off).
 */

import type { OpAction } from "./types.js";

export interface BrainConfig {
  baseUrl: string;
  model: string;
  apiKey?: string;
  /** Extra body fields (e.g. chat_template_kwargs). */
  extra?: Record<string, unknown>;
  maxTokens?: number;
}

export const DEFAULT_BRAIN: BrainConfig = {
  baseUrl: "http://127.0.0.1:8095/v1",
  model: "qwen4-35b-a3b-nvfp4",
  extra: { chat_template_kwargs: { enable_thinking: false } },
  maxTokens: 320,
};

/** Resolve the brain from env → config (models.providers.<id>) → Basalt default. */
export async function resolveBrain(env: NodeJS.ProcessEnv = process.env): Promise<BrainConfig> {
  if (env.INFINIBOT_OPERATOR_BRAIN_URL)
    return {
      ...DEFAULT_BRAIN,
      baseUrl: env.INFINIBOT_OPERATOR_BRAIN_URL,
      model: env.INFINIBOT_OPERATOR_BRAIN_MODEL || DEFAULT_BRAIN.model,
      ...(env.INFINIBOT_OPERATOR_BRAIN_KEY ? { apiKey: env.INFINIBOT_OPERATOR_BRAIN_KEY } : {}),
    };
  try {
    const { loadConfig } = await import("../../config/config.js");
    const cfg = loadConfig() as unknown as {
      desktopOperator?: { provider?: string; model?: string };
      models?: {
        providers?: Record<
          string,
          { baseUrl?: string; apiKey?: string; models?: Array<{ id?: string }> }
        >;
      };
    };
    const want = cfg.desktopOperator?.provider || "basalt-qwen4";
    const p = cfg.models?.providers?.[want];
    if (p?.baseUrl) {
      return {
        ...DEFAULT_BRAIN,
        baseUrl: p.baseUrl,
        model: cfg.desktopOperator?.model || p.models?.[0]?.id || DEFAULT_BRAIN.model,
        ...(typeof p.apiKey === "string" && p.apiKey && !p.apiKey.startsWith("$")
          ? { apiKey: p.apiKey }
          : {}),
      };
    }
  } catch {
    /* config optional */
  }
  return DEFAULT_BRAIN;
}

const VALID = new Set([
  "click",
  "type",
  "key",
  "scroll",
  "drag",
  "menu",
  "open_url",
  "launch",
  "focus",
  "window",
  "wait",
  "confirm",
  "done",
  "fail",
]);

/** One line of model output → an action, or null (prose, fences, junk). */
export function parseActionLine(line: string): OpAction | null {
  let s = line.trim();
  if (!s || s.startsWith("```")) return null;
  s = s.replace(/^[-*\d.)\s]+(?=\{)/, "").replace(/,\s*$/, "");
  if (!s.startsWith("{")) return null;
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(s) as Record<string, unknown>;
  } catch {
    return null;
  }
  const d = String(o.do ?? o.action ?? "");
  if (!VALID.has(d)) return null;
  const a = { ...o, do: d } as Record<string, unknown>;
  delete a.action;
  if (d === "click" && typeof a.id !== "string") return null;
  if (d === "type" && typeof a.text !== "string") return null;
  if (d === "key" && typeof a.keys !== "string") return null;
  if (d === "open_url" && typeof a.url !== "string") return null;
  if (d === "launch" && typeof a.app !== "string") return null;
  if (d === "menu" && !Array.isArray(a.path)) return null;
  if (d === "drag" && (typeof a.from !== "string" || typeof a.to !== "string")) return null;
  if (d === "scroll") a.dy = Number(a.dy ?? 3) || 3;
  if (d === "wait") a.ms = Math.min(3000, Math.max(0, Number(a.ms ?? 300) || 300));
  return a as unknown as OpAction;
}

/** Splits a token stream into complete lines. */
export class LineSplitter {
  private buf = "";
  push(chunk: string): string[] {
    this.buf += chunk;
    const parts = this.buf.split("\n");
    this.buf = parts.pop() ?? "";
    return parts;
  }
  flush(): string[] {
    const rest = this.buf;
    this.buf = "";
    return rest.trim() ? [rest] : [];
  }
}

export interface BrainMessage {
  role: "system" | "user" | "assistant";
  content:
    | string
    | Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }>;
}

export interface StreamResult {
  text: string;
  firstTokenMs: number | null;
  ms: number;
  promptTokens?: number;
  completionTokens?: number;
}

/**
 * Stream one completion; `onAction` fires per parsed action line as soon as
 * its newline arrives. Returning false from onAction stops the stream (the
 * executor hit something that invalidates the rest of the plan).
 */
export async function streamActions(
  cfg: BrainConfig,
  messages: BrainMessage[],
  onAction: (a: OpAction) => boolean | Promise<boolean>,
  signal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<StreamResult> {
  const t0 = Date.now();
  const ctl = new AbortController();
  const onAbort = () => ctl.abort(signal?.reason);
  signal?.addEventListener("abort", onAbort, { once: true });
  const res = await fetchFn(`${cfg.baseUrl.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}),
    },
    body: JSON.stringify({
      model: cfg.model,
      messages,
      stream: true,
      temperature: 0,
      max_tokens: cfg.maxTokens ?? 320,
      stream_options: { include_usage: true },
      ...cfg.extra,
    }),
    signal: ctl.signal,
  });
  if (!res.ok || !res.body) {
    signal?.removeEventListener("abort", onAbort);
    throw new Error(
      `brain HTTP ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`,
    );
  }
  const lines = new LineSplitter();
  const sse = new LineSplitter();
  let text = "";
  let first: number | null = null;
  let stop = false;
  let usage: { prompt_tokens?: number; completion_tokens?: number } | undefined;
  const decoder = new TextDecoder();
  const handle = async (l: string) => {
    if (stop) return;
    const a = parseActionLine(l);
    if (a && (await onAction(a)) === false) {
      stop = true;
      ctl.abort();
    }
  };
  try {
    const reader = res.body.getReader();
    while (!stop) {
      const { value, done } = await reader.read();
      if (done) break;
      for (const ev of sse.push(decoder.decode(value, { stream: true }))) {
        const s = ev.trim();
        if (!s.startsWith("data:")) continue;
        const data = s.slice(5).trim();
        if (data === "[DONE]") continue;
        let j: { choices?: Array<{ delta?: { content?: string } }>; usage?: typeof usage };
        try {
          j = JSON.parse(data);
        } catch {
          continue;
        }
        if (j.usage) usage = j.usage;
        const piece = j.choices?.[0]?.delta?.content ?? "";
        if (!piece) continue;
        if (first === null) first = Date.now() - t0;
        text += piece;
        // Degenerate decode (a long run of one character, no action line yet): stop paying for it.
        if (/(.)\1{23}/.test(text.slice(-48)) && !/\n/.test(text)) {
          stop = true;
          ctl.abort();
          break;
        }
        for (const l of lines.push(piece)) await handle(l);
        if (stop) break;
      }
    }
    if (!stop) for (const l of lines.flush()) await handle(l);
  } catch (e) {
    if (!stop) throw e;
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
  return {
    text,
    firstTokenMs: first,
    ms: Date.now() - t0,
    ...(usage?.prompt_tokens !== undefined ? { promptTokens: usage.prompt_tokens } : {}),
    ...(usage?.completion_tokens !== undefined
      ? { completionTokens: usage.completion_tokens }
      : {}),
  };
}

/** Non-streaming JSON answer (vision grounding). */
export async function completeText(
  cfg: BrainConfig,
  messages: BrainMessage[],
  signal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
  maxTokens = 600,
): Promise<string> {
  const res = await fetchFn(`${cfg.baseUrl.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}),
    },
    body: JSON.stringify({
      model: cfg.model,
      messages,
      temperature: 0,
      max_tokens: maxTokens,
      ...cfg.extra,
    }),
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) throw new Error(`brain HTTP ${res.status}`);
  const j = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  return j.choices?.[0]?.message?.content ?? "";
}
