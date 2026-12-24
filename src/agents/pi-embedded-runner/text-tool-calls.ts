import type { StreamFn } from "@mariozechner/pi-agent-core";
import type {
  Api,
  AssistantMessage,
  AssistantMessageEvent,
  Context,
  Model,
  ToolCall,
  Usage,
} from "@mariozechner/pi-ai";
import { streamSimple } from "@mariozechner/pi-ai";
// The package index re-exports this class as type-only too; import the value directly.
import { AssistantMessageEventStream } from "@mariozechner/pi-ai/dist/utils/event-stream.js";
import { log } from "./logger.js";

/**
 * Weak / local models (gpt-oss on ollama-cloud, Qwen on Ollama) sometimes
 * PRINT a tool call as text instead of returning a real `tool_calls` entry:
 *
 *   {"action": "list_projects", "query": "infinibot"}        (gpt-oss, 10-26)
 *   ```json {"name":"kanban","arguments":{…}} ```
 *   <tool_call>{"name":"kanban","arguments":{…}}</tool_call>  (Qwen / Hermes)
 *   <function=kanban><parameter=action>list_projects</parameter></function>
 *   commentary to=functions.kanban <|message|>{…}<|call|>     (harmony leak)
 *
 * The provider reports stopReason "stop", the loop ends and the user sees raw
 * JSON with nothing happening. This module recognises those shapes and either
 * turns them into real tool calls (unambiguous, tool on the allowlist) or asks
 * the model once to call the tool properly (ambiguous). Only tools present in
 * the request's `context.tools` — i.e. the agent's policy-filtered allowlist —
 * can ever be produced.
 */

export type TextToolSpec = { name: string; parameters?: unknown };
export type ParsedTextToolCall = { name: string; arguments: Record<string, unknown> };

export type TextToolCallDetection =
  | { kind: "none" }
  | { kind: "calls"; pattern: string; calls: ParsedTextToolCall[]; residualText: string }
  | { kind: "ambiguous"; pattern: string; reason: string };

const NONE: TextToolCallDetection = { kind: "none" };

type JsonSchema = {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  enum?: unknown[];
  const?: unknown;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  items?: JsonSchema;
  additionalProperties?: unknown;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function tryJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Index just past the balanced JSON object/array starting at `start`, or -1. */
function scanJsonEnd(text: string, start: number): number {
  const open = text[start];
  if (open !== "{" && open !== "[") return -1;
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{" || ch === "[") depth++;
    else if (ch === "}" || ch === "]") {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

/** First JSON object in `text` (from `from`), parsed, with its span. */
function extractFirstJsonObject(
  text: string,
  from = 0,
): { value: unknown; start: number; end: number } | null {
  const start = text.indexOf("{", from);
  if (start < 0) return null;
  const end = scanJsonEnd(text, start);
  if (end < 0) return null;
  const value = tryJson(text.slice(start, end));
  return value === undefined ? null : { value, start, end };
}

function schemaOf(tool: TextToolSpec): JsonSchema {
  return isRecord(tool.parameters) ? (tool.parameters as JsonSchema) : {};
}

function valueMatches(schema: JsonSchema | undefined, value: unknown): boolean {
  if (!schema || !isRecord(schema)) return true;
  const branches = schema.anyOf ?? schema.oneOf;
  if (Array.isArray(branches) && branches.length > 0) {
    return branches.some((b) => valueMatches(b, value));
  }
  if (schema.const !== undefined && schema.const !== value) return false;
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) return false;
  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
  if (types.length === 0) return true;
  return types.some((t) => {
    switch (t) {
      case "string":
        return typeof value === "string";
      case "number":
        return typeof value === "number";
      case "integer":
        return typeof value === "number" && Number.isInteger(value);
      case "boolean":
        return typeof value === "boolean";
      case "array":
        return Array.isArray(value);
      case "object":
        return isRecord(value);
      case "null":
        return value === null;
      default:
        return true;
    }
  });
}

/** strict: keys ⊆ properties, required present, values match; loose: keys ⊆ properties. */
function matchArgsToTool(
  tool: TextToolSpec,
  args: Record<string, unknown>,
): "strict" | "loose" | null {
  const schema = schemaOf(tool);
  const props = isRecord(schema.properties) ? schema.properties : {};
  const keys = Object.keys(args);
  if (keys.length === 0 || Object.keys(props).length === 0) return null;
  if (!keys.every((k) => Object.prototype.hasOwnProperty.call(props, k))) return null;
  const required = Array.isArray(schema.required) ? schema.required : [];
  if (!required.every((k) => k in args)) return "loose";
  if (!keys.every((k) => valueMatches(props[k], args[k]))) return "loose";
  return "strict";
}

function normalizeToolName(raw: string): string {
  return raw
    .trim()
    .replace(/^functions?[.:]/i, "")
    .replace(/^["'`]|["'`]$/g, "")
    .trim();
}

function findTool(tools: TextToolSpec[], raw: string): TextToolSpec | undefined {
  const name = normalizeToolName(raw);
  return (
    tools.find((t) => t.name === name) ??
    tools.find((t) => t.name.toLowerCase() === name.toLowerCase())
  );
}

function coerceArgs(raw: unknown): Record<string, unknown> | null {
  if (raw === undefined || raw === null) return {};
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return {};
    const parsed = tryJson(trimmed);
    return isRecord(parsed) ? parsed : null;
  }
  return isRecord(raw) ? raw : null;
}

/** `{name, arguments}`-style wrapper → {name, args}; undefined when not wrapper-shaped. */
function unwrapNamedCall(
  obj: Record<string, unknown>,
): { name: string; args: unknown } | undefined {
  const fn = obj.function;
  if (isRecord(fn) && typeof fn.name === "string") {
    return { name: fn.name, args: fn.arguments ?? fn.parameters };
  }
  const nameKey = ["name", "tool", "tool_name", "toolName", "function", "recipient_name"].find(
    (k) => typeof obj[k] === "string",
  );
  if (!nameKey) return undefined;
  const argKey = ["arguments", "parameters", "args", "input", "params"].find((k) => k in obj);
  const extra = Object.keys(obj).filter(
    (k) => k !== nameKey && k !== argKey && k !== "type" && k !== "id",
  );
  if (!argKey && extra.length > 0) return undefined;
  if (argKey && extra.length > 0) return undefined;
  return { name: obj[nameKey] as string, args: argKey ? obj[argKey] : {} };
}

type Resolved = { ok: true; call: ParsedTextToolCall } | { ok: false; reason: string };

function resolveNamed(tools: TextToolSpec[], name: string, rawArgs: unknown): Resolved {
  const tool = findTool(tools, name);
  if (!tool) return { ok: false, reason: `tool "${normalizeToolName(name)}" is not available` };
  const args = coerceArgs(rawArgs);
  if (!args) return { ok: false, reason: `arguments for "${tool.name}" are not a JSON object` };
  return { ok: true, call: { name: tool.name, arguments: args } };
}

function mentions(hint: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^A-Za-z0-9_])${escaped}([^A-Za-z0-9_]|$)`, "i").test(hint);
}

/** A JSON value that is the whole reply (bare or fenced). */
function detectFromJsonValue(
  value: unknown,
  tools: TextToolSpec[],
  hint: string,
  pattern: string,
): TextToolCallDetection {
  if (isRecord(value) && Array.isArray(value.tool_calls)) {
    return detectFromJsonValue(value.tool_calls, tools, hint, pattern);
  }
  if (Array.isArray(value)) {
    if (value.length === 0 || !value.every(isRecord)) return NONE;
    const unwrapped = value.map((v) => unwrapNamedCall(v as Record<string, unknown>));
    if (unwrapped.some((u) => !u)) return NONE;
    const calls: ParsedTextToolCall[] = [];
    for (const u of unwrapped) {
      const r = resolveNamed(tools, u!.name, u!.args);
      if (!r.ok) return { kind: "ambiguous", pattern: `${pattern}-array`, reason: r.reason };
      calls.push(r.call);
    }
    return { kind: "calls", pattern: `${pattern}-array`, calls, residualText: "" };
  }
  if (!isRecord(value)) return NONE;

  const named = unwrapNamedCall(value);
  if (named && findTool(tools, named.name)) {
    const r = resolveNamed(tools, named.name, named.args);
    if (r.ok)
      return { kind: "calls", pattern: `${pattern}-named`, calls: [r.call], residualText: "" };
    return { kind: "ambiguous", pattern: `${pattern}-named`, reason: r.reason };
  }

  // Bare arguments object: must fit exactly one allowed tool's schema.
  const strict: TextToolSpec[] = [];
  const loose: TextToolSpec[] = [];
  for (const tool of tools) {
    const m = matchArgsToTool(tool, value);
    if (m === "strict") strict.push(tool);
    else if (m === "loose") loose.push(tool);
  }
  if (strict.length === 1) {
    return {
      kind: "calls",
      pattern: `${pattern}-args`,
      calls: [{ name: strict[0].name, arguments: value }],
      residualText: "",
    };
  }
  if (strict.length > 1) {
    const hinted = strict.filter((t) => mentions(hint, t.name));
    if (hinted.length === 1) {
      return {
        kind: "calls",
        pattern: `${pattern}-args-hinted`,
        calls: [{ name: hinted[0].name, arguments: value }],
        residualText: "",
      };
    }
    return {
      kind: "ambiguous",
      pattern: `${pattern}-args`,
      reason: `arguments fit ${strict.length} tools (${strict.map((t) => t.name).join(", ")})`,
    };
  }
  if (named) {
    return {
      kind: "ambiguous",
      pattern: `${pattern}-named`,
      reason: `tool "${normalizeToolName(named.name)}" is not available`,
    };
  }
  // Partial fit only counts when the model/user named that tool — otherwise a
  // JSON answer the user asked for (e.g. {"title": …}) would get nudged.
  const hintedLoose = loose.filter((t) => mentions(hint, t.name));
  if (hintedLoose.length > 0) {
    return {
      kind: "ambiguous",
      pattern: `${pattern}-args`,
      reason: `arguments partly fit ${hintedLoose.map((t) => t.name).join(", ")}`,
    };
  }
  return NONE;
}

const HARMONY_TOKEN_RE = /<\|(?:start|end|message|channel|constrain|call|return)\|>/g;

function parseXmlFunction(body: string, tools: TextToolSpec[]): Resolved | null {
  const fn = /<function=([^>\s]+)\s*>([\s\S]*?)(?:<\/function>|$)/.exec(body);
  if (!fn) return null;
  const tool = findTool(tools, fn[1]);
  if (!tool) return { ok: false, reason: `tool "${normalizeToolName(fn[1])}" is not available` };
  const props = schemaOf(tool).properties ?? {};
  const args: Record<string, unknown> = {};
  const paramRe = /<parameter=([^>\s]+)\s*>([\s\S]*?)(?:<\/parameter>|(?=<parameter=)|$)/g;
  let m: RegExpExecArray | null;
  while ((m = paramRe.exec(fn[2]))) {
    const key = m[1].trim();
    const raw = m[2].replace(/^\n/, "").replace(/\n$/, "");
    const propType = props[key]?.type;
    const wantsString =
      propType === "string" || (Array.isArray(propType) && propType.includes("string"));
    const parsed = wantsString ? undefined : tryJson(raw.trim());
    args[key] = parsed === undefined ? raw : parsed;
  }
  return { ok: true, call: { name: tool.name, arguments: args } };
}

/** Explicit tool-call markup anywhere in the text. null = no markup present. */
function detectMarkup(text: string, tools: TextToolSpec[]): TextToolCallDetection | null {
  const spans: Array<[number, number]> = [];
  const calls: ParsedTextToolCall[] = [];
  let pattern = "";
  const fail = (p: string, reason: string): TextToolCallDetection => ({
    kind: "ambiguous",
    pattern: p,
    reason,
  });

  // <tool_call>…</tool_call> (Qwen / Hermes); closing tag may be cut off.
  const tagRe = /<tool_call>([\s\S]*?)(?:<\/tool_call>|$)/g;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(text))) {
    pattern ||= "tool_call-tag";
    spans.push([m.index, m.index + m[0].length]);
    const inner = m[1].trim();
    const xml = parseXmlFunction(inner, tools);
    if (xml) {
      if (!xml.ok) return fail("tool_call-xml", xml.reason);
      calls.push(xml.call);
      continue;
    }
    const json = tryJson(inner) ?? extractFirstJsonObject(inner)?.value;
    const named = isRecord(json) ? unwrapNamedCall(json) : undefined;
    if (!named) return fail("tool_call-tag", "tool_call body is not {name, arguments}");
    const r = resolveNamed(tools, named.name, named.args);
    if (!r.ok) return fail("tool_call-tag", r.reason);
    calls.push(r.call);
  }
  if (calls.length > 0 || pattern) {
    return finish(text, spans, calls, pattern);
  }

  // Bare <function=NAME>…</function> (Qwen3-coder XML without the wrapper).
  if (/<function=[^>\s]+\s*>/.test(text)) {
    const fnRe = /<function=[^>\s]+\s*>[\s\S]*?(?:<\/function>|$)/g;
    while ((m = fnRe.exec(text))) {
      spans.push([m.index, m.index + m[0].length]);
      const r = parseXmlFunction(m[0], tools);
      if (!r || !r.ok)
        return fail("function-xml", r && !r.ok ? r.reason : "unparseable <function=…>");
      calls.push(r.call);
    }
    return finish(text, spans, calls, "function-xml");
  }

  // gpt-oss harmony leakage: "to=functions.NAME … {json} <|call|>".
  if (/to=functions\.[\w.-]+/.test(text) || /<\|call\|>/.test(text)) {
    const harmonyRe = /(?:<\|start\|>assistant)?(?:<\|channel\|>)?[^\n<]*?to=functions\.([\w.-]+)/g;
    while ((m = harmonyRe.exec(text))) {
      const name = m[1];
      const obj = extractFirstJsonObject(text, m.index + m[0].length);
      const between = obj
        ? text.slice(m.index + m[0].length, obj.start).replace(HARMONY_TOKEN_RE, "")
        : "";
      if (
        !obj ||
        /to=functions\./.test(between) ||
        between.replace(/\bjson\b/gi, "").trim().length > 40
      ) {
        // to=functions.X with no arguments object right after it.
        return fail("harmony", `no arguments object after to=functions.${name}`);
      }
      let end = obj.end;
      const tail = /^\s*<\|call\|>/.exec(text.slice(end));
      if (tail) end += tail[0].length;
      spans.push([m.index, end]);
      const r = resolveNamed(tools, name, obj.value);
      if (!r.ok) return fail("harmony", r.reason);
      calls.push(r.call);
      harmonyRe.lastIndex = end;
    }
    if (calls.length === 0) return fail("harmony", "harmony call markers without a tool name");
    return finish(text, spans, calls, "harmony");
  }

  // Mistral-style "[TOOL_CALLS] [{…}]".
  const mistral = /\[TOOL_CALLS\]\s*/.exec(text);
  if (mistral) {
    const start = mistral.index + mistral[0].length;
    const end = scanJsonEnd(text, start);
    const value = end > 0 ? tryJson(text.slice(start, end)) : undefined;
    if (value === undefined) return fail("mistral", "unparseable [TOOL_CALLS] payload");
    const det = detectFromJsonValue(value, tools, "", "mistral");
    if (det.kind !== "calls")
      return det.kind === "none" ? fail("mistral", "no calls in [TOOL_CALLS]") : det;
    return finish(text, [[mistral.index, end]], det.calls, "mistral");
  }
  return null;
}

function finish(
  text: string,
  spans: Array<[number, number]>,
  calls: ParsedTextToolCall[],
  pattern: string,
): TextToolCallDetection {
  if (calls.length === 0)
    return { kind: "ambiguous", pattern, reason: "markup without a parsable call" };
  let residual = "";
  let cursor = 0;
  for (const [s, e] of [...spans].sort((a, b) => a[0] - b[0])) {
    residual += text.slice(cursor, s);
    cursor = Math.max(cursor, e);
  }
  residual += text.slice(cursor);
  residual = residual
    .replace(HARMONY_TOKEN_RE, "")
    .replace(/<\/?tool_call>/g, "")
    .replace(/^\s*(?:assistant)?\s*(?:commentary|analysis|final)?\s*$/gim, "")
    .trim();
  return { kind: "calls", pattern, calls, residualText: residual };
}

/**
 * Classify a final assistant text. `hint` (the turn's reasoning + the user's
 * request) is only used to break a tie when bare arguments fit several tools.
 */
export function detectTextToolCalls(
  text: string,
  tools: TextToolSpec[],
  opts: { hint?: string } = {},
): TextToolCallDetection {
  const trimmed = text.trim();
  if (!trimmed || tools.length === 0) return NONE;
  const markup = detectMarkup(trimmed, tools);
  if (markup) return markup;

  const fence = /^```[\w-]*[ \t]*\n?([\s\S]*?)\n?[ \t]*```$/.exec(trimmed);
  if (fence) {
    const inner = fence[1].trim();
    if (!inner.startsWith("{") && !inner.startsWith("[")) return NONE;
    const value = tryJson(inner);
    return value === undefined
      ? NONE
      : detectFromJsonValue(value, tools, opts.hint ?? "", "fenced-json");
  }
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    const value = tryJson(trimmed);
    return value === undefined
      ? NONE
      : detectFromJsonValue(value, tools, opts.hint ?? "", "bare-json");
  }
  return NONE;
}

/** Cheap streaming check: could this reply turn out to be a printed tool call? */
export function looksLikeTextToolCallStart(textSoFar: string): boolean {
  const t = textSoFar.trimStart();
  if (!t) return false;
  return /^(?:[{[]|```|<tool_call>|<function=|<\||\[TOOL_CALLS\]|(?:assistant\s*)?(?:commentary\s+)?to=functions\.)/.test(
    t,
  );
}

export const TEXT_TOOL_CALL_NUDGE =
  "Your last reply printed a tool call as plain text, so nothing ran. " +
  "If you meant to use a tool, call it through the tools API (a real tool call), " +
  "and only with one of the tools you were given. Do not print the call as JSON or tags. " +
  "If you did not mean to use a tool, reply to the user in plain language.";

function textOf(message: AssistantMessage): string {
  return message.content
    .filter((c): c is { type: "text"; text: string } => c.type === "text")
    .map((c) => c.text)
    .join("");
}

function thinkingOf(message: AssistantMessage): string {
  return message.content
    .map((c) => (c.type === "thinking" ? c.thinking : ""))
    .filter(Boolean)
    .join("\n");
}

function lastUserText(context: Context): string {
  for (let i = context.messages.length - 1; i >= 0; i--) {
    const msg = context.messages[i];
    if (msg.role !== "user") continue;
    if (typeof msg.content === "string") return msg.content;
    return msg.content.map((c) => (c.type === "text" ? c.text : "")).join(" ");
  }
  return "";
}

let callSeq = 0;
function makeToolCallId(): string {
  callSeq = (callSeq + 1) % 1_000_000;
  return `call_text_${Date.now().toString(36)}${callSeq.toString(36)}`;
}

/** Rewrite a text-only final message into a tool-use message. */
export function convertMessageToToolCalls(
  message: AssistantMessage,
  calls: ParsedTextToolCall[],
  residualText: string,
): AssistantMessage {
  const content: AssistantMessage["content"] = message.content.filter((c) => c.type === "thinking");
  if (residualText) content.push({ type: "text", text: residualText });
  for (const call of calls) {
    const block: ToolCall = {
      type: "toolCall",
      id: makeToolCallId(),
      name: call.name,
      arguments: call.arguments,
    };
    content.push(block);
  }
  return { ...message, content, stopReason: "toolUse" };
}

function addUsage(a: Usage, b: Usage): Usage {
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    totalTokens: a.totalTokens + b.totalTokens,
    cost: {
      input: a.cost.input + b.cost.input,
      output: a.cost.output + b.cost.output,
      cacheRead: a.cost.cacheRead + b.cost.cacheRead,
      cacheWrite: a.cost.cacheWrite + b.cost.cacheWrite,
      total: a.cost.total + b.cost.total,
    },
  };
}

/** Whether recovery applies to this model: chat-completions style endpoints. */
export function shouldRecoverTextToolCalls(params: {
  api?: string;
  env?: NodeJS.ProcessEnv;
}): boolean {
  const flag = (params.env ?? process.env).INFINIBOT_TEXT_TOOLCALL_RECOVERY?.trim().toLowerCase();
  if (flag === "0" || flag === "false" || flag === "off") return false;
  if (flag === "1" || flag === "true" || flag === "on") return true;
  return params.api === "openai-completions";
}

type Attempt = {
  events: AssistantMessageEvent[];
  final: AssistantMessage;
  terminal: AssistantMessageEvent;
};

/**
 * Wrap a streamFn so a final text reply that is really a tool call becomes a
 * real tool call (unambiguous) or gets one corrective retry (ambiguous).
 * Text that might be a printed call is held back from the live stream until
 * the reply ends, so the user never sees the raw JSON flash by.
 */
export function wrapStreamFnTextToolCalls(underlyingFn?: StreamFn): StreamFn {
  const underlying = underlyingFn ?? streamSimple;
  return (model, context, options) => {
    const tools = (context.tools ?? []) as TextToolSpec[];
    if (tools.length === 0) return underlying(model as Model<Api>, context, options);
    const out = new AssistantMessageEventStream();

    const run = async (ctx: Context, live: boolean): Promise<Attempt> => {
      const source = await underlying(model as Model<Api>, ctx, options);
      const events: AssistantMessageEvent[] = [];
      let holding = !live;
      let decided = !live;
      for await (const ev of source) {
        if (ev.type === "done" || ev.type === "error") {
          const final = ev.type === "done" ? ev.message : ev.error;
          return { events, final, terminal: ev };
        }
        if (!decided && (ev.type === "text_start" || ev.type === "text_delta")) {
          const soFar = textOf(ev.partial);
          if (soFar.trim()) {
            decided = true;
            holding = looksLikeTextToolCallStart(soFar);
          }
        }
        if (live && (ev.type === "start" || !holding)) {
          out.push(ev);
        } else {
          events.push(ev);
        }
      }
      const final = await source.result();
      return {
        events,
        final,
        terminal: { type: "done", reason: "stop", message: final } as AssistantMessageEvent,
      };
    };

    const flush = (attempt: Attempt, skipStart: boolean) => {
      for (const ev of attempt.events) {
        if (skipStart && ev.type === "start") continue;
        out.push(ev);
      }
    };
    const done = (message: AssistantMessage) => {
      out.push({
        type: "done",
        reason: message.stopReason as "stop" | "toolUse" | "length",
        message,
      });
    };

    const classify = (message: AssistantMessage): TextToolCallDetection => {
      if (message.stopReason !== "stop") return NONE;
      if (message.content.some((c) => c.type === "toolCall")) return NONE;
      const text = textOf(message);
      if (!text.trim()) return NONE;
      return detectTextToolCalls(text, tools, {
        hint: `${thinkingOf(message)}\n${lastUserText(context)}`,
      });
    };

    void (async () => {
      try {
        const first = await run(context, true);
        if (first.terminal.type === "error") {
          flush(first, false);
          out.push(first.terminal);
          return;
        }
        const det = classify(first.final);
        if (det.kind === "calls") {
          log.info(
            `text tool-call recovered: pattern=${det.pattern} tools=${det.calls.map((c) => c.name).join(",")} provider=${first.final.provider} model=${first.final.model}`,
          );
          done(convertMessageToToolCalls(first.final, det.calls, det.residualText));
          return;
        }
        if (det.kind === "none" || options?.signal?.aborted) {
          flush(first, false);
          done(first.final);
          return;
        }

        log.info(
          `text tool-call ambiguous (${det.reason}); nudging once: pattern=${det.pattern} provider=${first.final.provider} model=${first.final.model}`,
        );
        const retryContext: Context = {
          ...context,
          messages: [
            ...context.messages,
            { ...first.final, content: first.final.content.filter((c) => c.type === "text") },
            { role: "user", content: TEXT_TOOL_CALL_NUDGE, timestamp: Date.now() },
          ],
        };
        let second: Attempt;
        try {
          second = await run(retryContext, false);
        } catch (err) {
          log.warn(`text tool-call nudge failed: ${String(err)}`);
          flush(first, false);
          done(first.final);
          return;
        }
        if (second.terminal.type === "error") {
          flush(first, false);
          done(first.final);
          return;
        }
        const merged: AssistantMessage = {
          ...second.final,
          usage: addUsage(first.final.usage, second.final.usage),
        };
        const det2 = classify(merged);
        if (det2.kind === "calls") {
          log.info(
            `text tool-call recovered after nudge: pattern=${det2.pattern} tools=${det2.calls.map((c) => c.name).join(",")}`,
          );
          done(convertMessageToToolCalls(merged, det2.calls, det2.residualText));
          return;
        }
        if (merged.content.some((c) => c.type === "toolCall")) {
          log.info("text tool-call nudge produced a real tool call");
        }
        flush(second, true);
        done(merged);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        out.push({
          type: "error",
          reason: options?.signal?.aborted ? "aborted" : "error",
          error: {
            role: "assistant",
            content: [],
            api: model.api,
            provider: model.provider,
            model: model.id,
            usage: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 0,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            stopReason: options?.signal?.aborted ? "aborted" : "error",
            errorMessage: message,
            timestamp: Date.now(),
          },
        });
      } finally {
        out.end();
      }
    })();
    return out;
  };
}
