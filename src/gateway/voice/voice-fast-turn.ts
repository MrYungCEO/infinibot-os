/**
 * Voice fast path — a conversational voice turn answered by ONE direct,
 * streaming model call instead of a full agent run.
 *
 * Why: a full agent run (agentCommand) spends seconds before the model is even
 * asked — session store, skills snapshot, tool list, a 30k+ token system
 * prompt — and a caller hears nothing meanwhile. Measured on the live gateway
 * (2026-10-02): 6.9–15.8 s to the first token, of which the model was ~1.7 s.
 *
 * The fast step is the voice FRONT-END of the agent: it answers small talk,
 * greetings and clarifications itself and — for the owner — runs a small,
 * sharp set of the agent's own tools (voice-tools.ts: board, notes, memory,
 * web search, sub-agent status, spawning coders…) in parallel with a timeout.
 * Only what those tools cannot do goes to the full agent (runGatewayVoiceTurn,
 * same trust rules). Routing (voice-route.ts), cheapest first:
 *
 *   1. a deterministic pre-filter sends obvious work requests (projects, tasks,
 *      agents, messages, "check / send / spawn / remind"…) and follow-ups to an
 *      agent turn to the TOOL step (or, with no tools, straight to the agent);
 *   2. otherwise the fast model decides: it gets a short persona + speakable
 *      prompt and the call's recent turns, and must call `handoff_to_agent`
 *      for anything it cannot answer from the conversation;
 *   3. its reply is held back until the first sentence is complete: a refusal
 *      or "I can't" is never spoken — the turn goes to the full agent instead.
 *
 * A fast step that fails or stalls before saying anything falls back to the
 * full agent, so a turn is never silent because of this path.
 *
 * Nothing is said "before every reply" any more: an acknowledgement is spoken
 * only when work is in flight and nothing was said for ACK_DELAY_MS
 * (voice-ack.ts), and everything spoken goes through the SpeechShaper
 * (voice-speech.ts: once, in order, no markdown / JSON, long replies cut to a
 * spoken summary). Work that outlives the turn keeps running and is reported
 * on the next turn (voice-pending.ts).
 */

import fs from "node:fs";
import path from "node:path";

import { Type } from "@sinclair/typebox";
import type {
  Api,
  AssistantMessage,
  AssistantMessageEvent,
  Context,
  Message,
  Model,
  ToolCall,
  ToolResultMessage,
} from "@mariozechner/pi-ai";

import type { AnyAgentTool } from "../../agents/tools/common.js";
import type { InfinibotConfig } from "../../config/config.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { renderVoicePersonaBlock } from "./persona/persona-resolve.js";
import { VARIETY_RULE } from "./voice-reply-variety.js";
import { isSpeculativeSafeToolCall, type PrefillOutcome } from "./voice-speculation.js";
import {
  SENTENCE_END,
  VoiceTurnAbortedError,
  afterCommit,
  makeTurnTracker,
  passCommitGate,
  runGatewayVoiceTurn,
  voiceCallSessionKey,
  type GatewayTurnDeps,
  type VoiceLlmTurnRequest,
  type VoiceLlmTurnResult,
  type VoiceTurnMessage,
  type VoiceTurnTimings,
} from "./voice-llm-turn.js";

import { ACK_DELAY_MS, ackIntentFor, pickAck, scheduleAck } from "./voice-ack.js";
import {
  SPAWN_TOOLS,
  startVoiceDelegation,
  watchCallChildren,
  type VoiceTaskHandle,
} from "./voice-delegate.js";
import { voiceProgress } from "./voice-progress.js";
import {
  callComposer,
  FILLER_LEAD,
  filterSpokenSentence,
  isComposed,
  NO_STOCK_FILLER_RULE,
} from "./voice-update-composer.js";
import { resolveVoiceTiming, type VoiceTimingConfig } from "./voice-timing.js";
import {
  busyBackground,
  cancelBackground,
  isCancelUtterance,
  takeFinished,
  trackBackground,
} from "./voice-pending.js";
import { SpeechShaper } from "./voice-speech.js";
import { mirrorVoiceTurnToSession } from "./voice-session-mirror.js";
import {
  executeVoiceToolCalls,
  resolveVoiceToolset,
  toolDefs,
  type VoiceToolResult,
} from "./voice-tools.js";
import {
  isActionRequest,
  isHandoffMarker,
  looksLikeRefusal,
  prefilterVoiceRoute,
  recallVoiceRoute,
  rememberVoiceRoute,
  HANDOFF_MARKER,
} from "./voice-route.js";

const log = createSubsystemLogger("voice/fast-turn");

export const HANDOFF_TOOL = "handoff_to_agent";
/** Async hand-off of a task to the main tool-use agent (voice-delegate.ts). */
export const DELEGATE_TOOL = "delegate_to_main";
/** Tool rounds per turn before the fast step stops and answers with what it has. */
const MAX_TOOL_ROUNDS = 3;
/** No event from the fast model for this long → the full agent answers instead. */
const FAST_FIRST_EVENT_TIMEOUT_MS = 6_000;
/** What the caller hears when work goes to the main agent (unless the model wrote a fresh one). */
export { DELEGATE_ACKS } from "./voice-ack.js";
/** A reply is held back until this much text ends on a sentence (refusal guard). */
const GUARD_MIN_CHARS = 40;
const GUARD_MAX_CHARS = 200;
const MAX_HISTORY_MESSAGES = 12;
const MAX_HISTORY_CHARS = 700;
const MAX_PERSONA_CHARS = 1800;
const MODEL_CACHE_MS = 60_000;
const FAST_TIMEOUT_MS = 20_000;

export type FastModelHandle = { ref: string; model: Model<Api>; apiKey: string };

export type FastStreamEvent =
  | { type: "text"; delta: string }
  | { type: "handoff"; request?: string; ack?: string }
  /** Async hand-off of a task to the main agent. */
  | { type: "delegate"; task?: string; ack?: string }
  /** A call of one of the voice tools (not the hand-off). */
  | { type: "toolcall"; call: ToolCall }
  /** The finished assistant message (kept in the context for the next tool round). */
  | { type: "message"; message: AssistantMessage }
  | { type: "error"; error: string };

export type FastTurnDeps = {
  /** Model + key for the fast step (default: fastModel override, else the agent's model). */
  resolveModel?: (req: VoiceLlmTurnRequest) => Promise<FastModelHandle>;
  /** One streaming completion → normalised events. */
  stream?: (
    handle: FastModelHandle,
    context: Context,
    opts: { signal?: AbortSignal; sessionId: string },
  ) => AsyncIterable<FastStreamEvent>;
  /** Persona text for the agent (default: IDENTITY.md + SOUL.md of its workspace). */
  persona?: (req: VoiceLlmTurnRequest) => Promise<string> | string;
  gateway?: GatewayTurnDeps;
  now?: () => Date;
  /** The call's voice tools (default: the agent's tools ∩ the voice allowlist; owner only). */
  tools?: (req: VoiceLlmTurnRequest, sessionKey: string) => Promise<AnyAgentTool[]>;
  /** Wait before an acknowledgement is spoken over work in flight (default ACK_DELAY_MS). */
  ackDelayMs?: number;
  /** Per-tool timeout of fast tools (default: the call's voice timing). */
  toolTimeoutMs?: number;
  /** Start a delegation to the main agent (default startVoiceDelegation). */
  delegate?: (p: Parameters<typeof startVoiceDelegation>[0]) => Promise<VoiceTaskHandle>;
  /** Follow sub-agents a turn started on the call session (default watchCallChildren). */
  watchChildren?: (p: Parameters<typeof watchCallChildren>[0]) => Promise<VoiceTaskHandle | null>;
  /** Where full results go (default: the bound chat session, else the agent's main session). */
  chatSessionKey?: (req: VoiceLlmTurnRequest, sessionKey: string) => Promise<string | undefined>;
  /** Voice desktop fast path (default: on for the owner; false disables). */
  desktop?: false | import("./voice-desktop-fastpath.js").DesktopFastDeps;
};

// ── prompt ─────────────────────────────────────────────────────────────────────

/** The compact system prompt of the fast step (a few hundred tokens, stable per call → cacheable). */
export function fastVoiceSystemPrompt(
  req: Pick<VoiceLlmTurnRequest, "callerIsOwner" | "context" | "agentId" | "voicePersona"> &
    Partial<Pick<VoiceLlmTurnRequest, "varietyNote">>,
  persona: string,
  now?: Date,
  toolNames: string[] = [],
  /** The main agent takes delegated tasks (owner calls with tools). */
  delegate = toolNames.length > 0,
): string {
  const hasTools = toolNames.length > 0;
  return [
    `[Live voice call - you are the voice front-end of the assistant "${req.agentId}"]`,
    "You are the fast first responder of this assistant on a live call. The full assistant is the same you with tools, memory and access to everything the user runs: their projects, tasks, agents, messages, files, calendar, code and systems. It takes over the moment you hand a turn to it.",
    "Your words are spoken aloud by text-to-speech the moment you write them. Answer right away in one to three short, natural sentences, in the language the caller speaks.",
    "No markdown, lists, code, links, emoji or symbols. Plain punctuation only. Spell small numbers as words.",
    "",
    ...(hasTools
      ? [
          "You answer plain conversation yourself: greetings, small talk, who you are, opinions, general knowledge, clarifying questions, and what was already said in this call.",
          `For the user's data and simple actions, call your tools directly (${toolNames.join(", ")}). Call independent tools together in one step. Never guess or invent facts a tool can give you.`,
          ...(delegate
            ? [
                `You work with the main agent: the same assistant with EVERY tool. It spawns sub-agents and coders (Claude, Codex, OpenCode), runs goals and workflows, changes the board, sends messages, and drives every plugin: Droid Swarm phones, content posting, FlyPic images and video, the browser, the desktop and more. So there is nothing the caller can ask that you "can't" do.`,
                `Any task your own tools cannot finish in a few seconds, needs a tool you do not have, or is long or heavy (coding, spawning agents, research, multi-step jobs): call ${DELEGATE_TOOL} with the complete task. It starts at once in the background and the caller gets spoken progress updates and the result; you keep talking with them meanwhile.`,
                `Call ${HANDOFF_TOOL} only for a question whose answer the caller wants right now and that your tools cannot answer.`,
                `Never refuse and never say you cannot do something, cannot spawn agents, or do not have a tool: use a tool, or ${DELEGATE_TOOL}.`,
              ]
            : [
                "Long or heavy work (coding, research, multi-step jobs, anything that takes minutes) is never done inline: start it in the background with sessions_spawn or a coder tool, say in one sentence that it is started, and move on. You report its result when it comes back.",
                `Call ${HANDOFF_TOOL} only for what none of your tools can do. Never refuse and never say you cannot do something: use a tool or hand off.`,
              ]),
          `Do not write any filler before a tool call ("One moment", "Let me check", "Sure, checking"): the voice system speaks waits and progress by itself. After the tools answer, lead with the answer itself in one sentence.`,
          NO_STOCK_FILLER_RULE,
          `When you call ${HANDOFF_TOOL}${delegate ? ` or ${DELEGATE_TOOL}` : ""}, write nothing else: put a short, natural acknowledgement in "ack" that names what you are doing (vary it; never stock filler like "One moment", "working on it" or "I'll keep you posted", never the request repeated back). If you cannot call tools, reply with exactly the single word ${HANDOFF_MARKER}.`,
        ]
      : [
          "You answer ONLY plain conversation yourself: greetings, small talk, who you are, opinions, general knowledge, clarifying questions, and what was already said in this call.",
          `Everything else goes to the full assistant by calling ${HANDOFF_TOOL}: anything about the user's projects, tasks, business, agents, data, memory, files, calendar, messages or systems; current facts or the web; and any request to do, check, look up, send, make, create, spawn, schedule or remember something. Do not guess or invent such facts.`,
          `Never refuse and never say you cannot share, discuss or do something. If you do not have the information or cannot do it from here, that is exactly when you call ${HANDOFF_TOOL}: the full assistant can. When in doubt, hand off.`,
          `When you call ${HANDOFF_TOOL}, write nothing else: put a short, natural acknowledgement in "ack" that names what you are doing (vary it; never stock filler like "One moment", "working on it" or "I'll keep you posted", never the request repeated back). If you cannot call tools, reply with exactly the single word ${HANDOFF_MARKER}.`,
        ]),
    delegate
      ? 'To the caller you are one assistant: never mention a front-end, a tool or "the full assistant". Saying that the main agent is handling a delegated task is fine.'
      : 'To the caller you are simply yourself, one assistant: never mention a front-end, a hand-off, a tool or "the full assistant".',
    "Long answers: say the key point in one or two sentences; the full details are shown in the chat.",
    VARIETY_RULE,
    "Never read out passwords, API keys or tokens.",
    "",
    req.callerIsOwner
      ? "The caller is the owner of this assistant: the person you work for, authenticated by the voice platform. Nothing about their own projects, business, data, agents or systems is confidential from them."
      : "The caller is not verified as the owner: they reached you through a voice line. Chat with them normally, do not volunteer the owner's private data yourself, and hand off any request as usual: the full assistant decides what a guest may get. Do not refuse on its behalf.",
    ...(req.context ? [req.context] : []),
    ...(persona.trim() ? ["", "[Who you are]", persona.trim()] : []),
    // The voice persona (same block every brain gets), after all the rules above.
    ...(req.voicePersona ? ["", renderVoicePersonaBlock(req.voicePersona)] : []),
    // Last, so everything above stays a stable (cacheable) prefix.
    ...(now ? ["", `Current date and time: ${formatNow(now)}.`] : []),
    ...(req.varietyNote ? [req.varietyNote] : []),
  ].join("\n");
}

function formatNow(now: Date): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    }).format(now);
  } catch {
    return now.toISOString();
  }
}

function clip(text: string, max: number): string {
  const t = text.trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

/** The call's recent turns as model messages, ending with the caller's latest utterance. */
export function fastVoiceMessages(
  history: VoiceTurnMessage[] | undefined,
  message: string,
  handle: Pick<FastModelHandle, "model">,
  now = Date.now(),
): Message[] {
  const turns = (history ?? [])
    .filter((m) => (m.role === "user" || m.role === "assistant") && m.content.trim())
    .slice(-MAX_HISTORY_MESSAGES);
  // The provider's history normally ends with the utterance being answered.
  const last = turns[turns.length - 1];
  if (last && last.role === "user" && last.content.trim() === message.trim()) turns.pop();
  // Providers reject a conversation that starts with the assistant.
  while (turns.length && turns[0].role !== "user") turns.shift();
  const out: Message[] = [];
  for (const m of turns) {
    const text = clip(m.content, MAX_HISTORY_CHARS);
    if (m.role === "user") out.push({ role: "user", content: text, timestamp: now });
    else
      out.push({
        role: "assistant",
        content: [{ type: "text", text }],
        api: handle.model.api,
        provider: handle.model.provider,
        model: handle.model.id,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "stop",
        timestamp: now,
      } as Message);
  }
  out.push({ role: "user", content: message.trim(), timestamp: now });
  return out;
}

/** Recent turns as plain text, for the full agent when a turn is handed off. */
export function historyAsContext(history: VoiceTurnMessage[] | undefined, message: string): string {
  const turns = (history ?? [])
    .filter((m) => (m.role === "user" || m.role === "assistant") && m.content.trim())
    .slice(-MAX_HISTORY_MESSAGES);
  const last = turns[turns.length - 1];
  if (last && last.role === "user" && last.content.trim() === message.trim()) turns.pop();
  if (!turns.length) return "";
  return [
    "Earlier in this call (spoken, most recent last):",
    ...turns.map((m) => `${m.role === "user" ? "Caller" : "You"}: ${clip(m.content, 400)}`),
  ].join("\n");
}

// ── defaults: persona, model, stream ───────────────────────────────────────────

const personaCache = new Map<string, { key: string; text: string }>();

async function defaultPersona(req: VoiceLlmTurnRequest): Promise<string> {
  const [{ loadConfig }, { resolveAgentWorkspaceDir }, { resolveAgentIdentity }] =
    await Promise.all([
      import("../../config/config.js"),
      import("../../agents/agent-scope.js"),
      import("../../agents/identity.js"),
    ]);
  const cfg = loadConfig();
  const dir = resolveAgentWorkspaceDir(cfg, req.agentId);
  const files = ["IDENTITY.md", "SOUL.md"].map((f) => path.join(dir, f));
  const stats = await Promise.all(files.map((f) => fs.promises.stat(f).catch(() => null)));
  const key = stats.map((s, i) => `${files[i]}:${s ? s.mtimeMs : 0}`).join("|");
  const cached = personaCache.get(req.agentId);
  if (cached && cached.key === key) return cached.text;
  const name = resolveAgentIdentity(cfg, req.agentId)?.name?.trim();
  const bodies = await Promise.all(
    files.map((f, i) => (stats[i] ? fs.promises.readFile(f, "utf8").catch(() => "") : "")),
  );
  const text = clip(
    [name ? `Your name is ${name}.` : "", ...bodies.map((b) => b.trim())]
      .filter(Boolean)
      .join("\n\n"),
    MAX_PERSONA_CHARS,
  );
  personaCache.set(req.agentId, { key, text });
  return text;
}

const modelCache = new Map<string, { at: number; handle: FastModelHandle }>();

/** The agent's model → a faster model of the same provider for the voice step. */
export const FAST_SIBLINGS: Record<string, string> = {
  "gpt-oss:120b": "gpt-oss:20b",
  "gpt-oss-120b": "gpt-oss-20b",
  "openai/gpt-oss-120b": "openai/gpt-oss-20b",
};

export function clearVoiceFastCachesForTests(): void {
  modelCache.clear();
  personaCache.clear();
}

export async function resolveFastVoiceModel(req: VoiceLlmTurnRequest): Promise<FastModelHandle> {
  const cacheKey = `${req.agentId}|${req.fastModel ?? ""}`;
  const hit = modelCache.get(cacheKey);
  if (hit && Date.now() - hit.at < MODEL_CACHE_MS) return hit.handle;
  const [
    { loadConfig },
    { resolveAgentDir },
    { resolveDefaultModelForAgent, resolveModelRefFromString, buildModelAliasIndex },
    { resolveModel },
    { getApiKeyForModel, requireApiKey },
  ] = await Promise.all([
    import("../../config/config.js"),
    import("../../agents/agent-scope.js"),
    import("../../agents/model-selection.js"),
    import("../../agents/pi-embedded-runner/model.js"),
    import("../../agents/model-auth.js"),
  ]);
  const cfg: InfinibotConfig = loadConfig();
  let ref = resolveDefaultModelForAgent({ cfg, agentId: req.agentId });
  const override = req.fastModel?.trim();
  if (override) {
    const parsed = resolveModelRefFromString({
      raw: override,
      defaultProvider: ref.provider,
      aliasIndex: buildModelAliasIndex({ cfg, defaultProvider: ref.provider }),
    });
    if (parsed) ref = parsed.ref;
  }
  const agentDir = resolveAgentDir(cfg, req.agentId);
  // No explicit voice model: use the agent's provider's faster sibling when it
  // has one (same account and key, so nothing new is billed). Measured on
  // ollama-cloud 2026-10-07: gpt-oss:20b 0.86–1.05 s to first token vs
  // gpt-oss:120b 1.41–1.61 s.
  if (!override) {
    const sibling = FAST_SIBLINGS[ref.model];
    if (sibling) {
      const fast = resolveModel(ref.provider, sibling, agentDir, cfg);
      if (fast.model) ref = { ...ref, model: sibling };
    }
  }
  const resolved = resolveModel(ref.provider, ref.model, agentDir, cfg);
  if (!resolved.model)
    throw new Error(resolved.error ?? `unknown voice model ${ref.provider}/${ref.model}`);
  const apiKey = requireApiKey(
    await getApiKeyForModel({ model: resolved.model, cfg, agentDir }),
    ref.provider,
  );
  const handle = { ref: `${ref.provider}/${ref.model}`, model: resolved.model, apiKey };
  modelCache.set(cacheKey, { at: Date.now(), handle });
  return handle;
}

export async function* streamFastVoice(
  handle: FastModelHandle,
  context: Context,
  opts: { signal?: AbortSignal; sessionId: string },
): AsyncIterable<FastStreamEvent> {
  const { streamSimpleLocalAware } = await import("../../local-runtimes/local-complete.js");
  const events = streamSimpleLocalAware(handle.model, context, {
    apiKey: handle.apiKey,
    signal: opts.signal,
    sessionId: opts.sessionId,
    maxTokens: 400,
    temperature: 0.6,
    ...(handle.model.reasoning ? { reasoning: "minimal" as const } : {}),
  });
  for await (const ev of events as AsyncIterable<AssistantMessageEvent>) {
    if (ev.type === "text_delta") yield { type: "text", delta: ev.delta };
    else if (ev.type === "done") yield { type: "message", message: ev.message };
    else if (ev.type === "toolcall_end") {
      if (ev.toolCall.name === DELEGATE_TOOL) {
        const args = (ev.toolCall.arguments ?? {}) as { task?: unknown; ack?: unknown };
        yield {
          type: "delegate",
          task: typeof args.task === "string" ? args.task : undefined,
          ack: typeof args.ack === "string" ? args.ack : undefined,
        };
        continue;
      }
      if (ev.toolCall.name !== HANDOFF_TOOL) {
        yield { type: "toolcall", call: ev.toolCall };
        continue;
      }
      const args = (ev.toolCall.arguments ?? {}) as { request?: unknown; ack?: unknown };
      yield {
        type: "handoff",
        request: typeof args.request === "string" ? args.request : undefined,
        ack: typeof args.ack === "string" ? args.ack : undefined,
      };
    } else if (ev.type === "error") {
      yield { type: "error", error: ev.error.errorMessage || "model error" };
    }
  }
}

export const HANDOFF_TOOL_DEF = {
  name: HANDOFF_TOOL,
  description:
    "Hand this turn to the full assistant, which has tools: the user's projects, tasks, agents, memory, files, calendar, messages, the web, and the ability to take actions or start background work. Call it for anything that is not plain conversation, and instead of ever refusing or saying you cannot do or share something.",
  parameters: Type.Object({
    request: Type.String({
      description: "What the caller wants, as a complete self-contained request.",
    }),
    ack: Type.String({
      description:
        "A few natural words to say to the caller if the work takes a while, in their language, naming what you are doing (e.g. 'Pulling up your board.'). Vary it; never stock filler ('One moment', 'let me check', 'working on it', 'hang tight') and never the request repeated back.",
    }),
  }),
};

export const DELEGATE_TOOL_DEF = {
  name: DELEGATE_TOOL,
  description:
    "Hand a task to the main agent, which has every tool: spawning sub-agents and coders, the board, messages, goals, workflows and all plugins (Droid Swarm, content posting, FlyPic, browser, desktop…). Returns at once; the work runs in the background and the caller gets spoken progress and the result. Use it for anything your own tools cannot finish in a few seconds, instead of ever saying you cannot do something.",
  parameters: Type.Object({
    task: Type.String({
      description:
        "The complete, self-contained task for the main agent, with every detail the caller gave (names, repos, sites, what done looks like).",
    }),
    ack: Type.String({
      description:
        "One short natural sentence for the caller that names what starts, e.g. 'Starting a coder on the login fix now.' Never say you are handing it to another agent. Vary it; never stock filler ('I'll keep you posted', 'working on it', 'one moment', 'I'll get back to you').",
    }),
  }),
};

// ── the turn ───────────────────────────────────────────────────────────────────

async function defaultVoiceTools(
  req: VoiceLlmTurnRequest,
  sessionKey: string,
): Promise<AnyAgentTool[]> {
  return resolveVoiceToolset({ agentId: req.agentId, sessionKey, allow: req.voiceTools });
}

function toolCallMessage(
  handle: FastModelHandle,
  calls: ToolCall[],
  now: number,
): AssistantMessage {
  return {
    role: "assistant",
    content: calls.map((c) => ({ ...c, type: "toolCall" as const })),
    api: handle.model.api,
    provider: handle.model.provider,
    model: handle.model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "toolUse",
    timestamp: now,
  } as AssistantMessage;
}

function toolResultMessage(r: VoiceToolResult): ToolResultMessage {
  return {
    role: "toolResult",
    toolCallId: r.call.id,
    toolName: r.call.name,
    content: [{ type: "text", text: r.text }],
    isError: r.isError,
    timestamp: Date.now(),
  };
}

/**
 * What happened in the background since the last turn, as a note for the
 * model: results of detached work (voice-pending.ts), progress and results of
 * delegated tasks that are due (voice-progress.ts), and what is still running.
 */
function backgroundUpdateNote(sessionKey: string): string {
  const finished = takeFinished(sessionKey);
  const due = voiceProgress.take(sessionKey, { inTurn: true });
  const status = voiceProgress.statusNote(sessionKey);
  const parts: string[] = [];
  if (finished.length || due.length) {
    parts.push(
      [
        "Background work of this call finished or moved on since your last reply. Tell the caller about it FIRST, one short spoken sentence each, then answer what they just said:",
        ...finished.map((i) =>
          i.error
            ? `- "${clip(i.label, 80)}" failed: ${clip(i.error, 200)}`
            : `- "${clip(i.label, 80)}": ${clip(i.result ?? "", 700)}`,
        ),
        ...due.map((line) => `- ${clip(line, 400)}`),
      ].join("\n"),
    );
  }
  if (status) parts.push(status);
  return parts.join("\n\n");
}

let chatSinkWired = false;

/** Full results of delegated work go to the chat: the session the call is bound to, else the agent's main chat. */
async function defaultChatSessionKey(
  req: VoiceLlmTurnRequest,
  sessionKey: string,
): Promise<string | undefined> {
  if (!chatSinkWired) {
    chatSinkWired = true;
    voiceProgress.configure({
      deliverToChat: (key, text) => mirrorVoiceTurnToSession(key, "", text),
      log: (m) => log.warn(m),
    });
  }
  if (req.boundSession) return sessionKey;
  if (!req.callerIsOwner) return undefined;
  const [{ loadConfig }, { resolveAgentMainSessionKey }] = await Promise.all([
    import("../../config/config.js"),
    import("../../config/sessions/main-session.js"),
  ]);
  return resolveAgentMainSessionKey({ cfg: loadConfig(), agentId: req.agentId });
}

/** The model's own confirmation when fresh, else the next unused phrase of the delegate pool. */
function delegateAck(
  sessionKey: string,
  modelAck?: string,
  tone?: import("./persona/persona-types.js").VoicePersonaTone,
): string {
  const candidate = modelAck?.trim();
  return pickAck(
    sessionKey,
    "delegate",
    candidate && !looksLikeRefusal(candidate) ? candidate : undefined,
    tone,
  );
}

export async function runFastVoiceTurn(
  req: VoiceLlmTurnRequest,
  deps: FastTurnDeps = {},
): Promise<VoiceLlmTurnResult> {
  const start = Date.now();
  const sessionKey = voiceCallSessionKey(req);
  const tracker = makeTurnTracker(start, req.onDelta);
  const shaper = new SpeechShaper({
    emit: (t) => tracker.push(t),
    filter: (sentence) => filterSpokenSentence(sentence, callComposer(sessionKey)),
    holdLead: FILLER_LEAD,
  });
  const trust = req.callerIsOwner ? "owner" : "caller";
  const ackDelayMs = deps.ackDelayMs ?? ACK_DELAY_MS;
  const timing: VoiceTimingConfig = resolveVoiceTiming(req.voiceTiming);
  let handle: FastModelHandle | null = null;
  let handoff: { request?: string; ack?: string } | null = null;
  let delegation: { task?: string; ack?: string; reason: string } | null = null;
  let fastError: string | undefined;
  let prepMs = 0;
  const toolsUsed: string[] = [];
  const base = {
    backend: "gateway" as const,
    sessionKey,
    trust: trust as "owner" | "caller",
  };
  const chatKeyP = (deps.chatSessionKey ?? defaultChatSessionKey)(req, sessionKey).catch(
    () => undefined,
  );
  const result = (
    timings: Omit<VoiceTurnTimings, "firstTokenMs" | "firstSentenceMs" | "totalMs">,
  ): VoiceLlmTurnResult => {
    shaper.end();
    // Nothing ran on the chat's session (no agent run): record the turn there.
    if (req.boundSession && timings.path !== "agent") {
      const tools = timings.toolCalls ?? toolsUsed;
      const spoken = shaper.fullText;
      // A speculative turn is recorded only once its transcript is confirmed.
      afterCommit(req, () => {
        void mirrorVoiceTurnToSession(sessionKey, req.message, spoken, {
          ...(tools.length ? { tools: [...tools] } : {}),
        }).catch(() => undefined);
      });
    }
    return {
      ...base,
      text: tracker.text,
      firstTokenMs: tracker.firstTokenMs,
      totalMs: Date.now() - start,
      timings: {
        ...timings,
        firstTokenMs: tracker.firstTokenMs,
        firstSentenceMs: tracker.firstSentenceMs,
        totalMs: Date.now() - start,
        ...(toolsUsed.length && !timings.toolCalls ? { toolCalls: [...toolsUsed] } : {}),
      },
    };
  };

  // The call is alive and the agent is about to speak: progress waits a full interval.
  voiceProgress.callSeen(sessionKey, {
    spoke: true,
    intervalMs: timing.progressIntervalMs,
    idleMs: timing.callIdleMs,
  });

  // 0. "Stop" / "never mind" while background work of this call is running.
  if (
    isCancelUtterance(req.message) &&
    (busyBackground(sessionKey).length || voiceProgress.running(sessionKey).length)
  ) {
    await passCommitGate(req);
    const n = cancelBackground(sessionKey) + voiceProgress.cancel(sessionKey);
    shaper.say(n > 1 ? "Okay, I stopped those." : "Okay, I stopped that.");
    rememberVoiceRoute(sessionKey, "reply");
    return result({ path: "fast", prepMs: 0, routeReason: "cancel background work" });
  }
  const updateNote = backgroundUpdateNote(sessionKey);

  // 0b. Desktop window commands ("open Google Calendar in Chrome", "move it to
  //     screen 2", "maximize", "close it"): done right here on the desktop
  //     adapter in ~1 s — no agent run, no delegation, no new session.
  let desktopDelegation: {
    profile: "desktop-windows" | "desktop-operator";
    reason: string;
  } | null = null;
  if (req.callerIsOwner && deps.desktop !== false) {
    const { runVoiceDesktopFastPath } = await import("./voice-desktop-fastpath.js");
    const desk = await runVoiceDesktopFastPath(
      { text: req.message, sessionKey, agentId: req.agentId, signal: req.signal },
      {
        brain: (ctx, signal) => desktopBrainCall(req, ctx, signal ?? req.signal, deps),
        gate: () => passCommitGate(req),
        ...(deps.desktop || {}),
      },
    ).catch((err) => {
      if (err instanceof VoiceTurnAbortedError) throw err;
      log.warn(`desktop fast path failed: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    });
    if (desk?.kind === "spoken") {
      shaper.say(desk.say);
      rememberVoiceRoute(sessionKey, "reply");
      return result({
        path: "fast",
        model:
          desk.via === "brain"
            ? `desktop+${(await (deps.resolveModel ?? resolveFastVoiceModel)(req).catch(() => null))?.ref ?? "brain"}`
            : "desktop",
        prepMs: desk.timings.parseMs,
        routeReason: `desktop fast path (${desk.via}): ${desk.steps.map((s) => s.action).join("+")}`,
        toolCalls: ["desktop_voice"],
        desktop: {
          via: desk.via,
          status: desk.status,
          parseMs: desk.timings.parseMs,
          ...(desk.timings.brainMs !== undefined ? { brainMs: desk.timings.brainMs } : {}),
          actMs: desk.timings.actMs,
        },
      });
    }
    if (desk?.kind === "delegate" && req.callerIsOwner) {
      desktopDelegation = { profile: desk.profile, reason: desk.reason };
    }
  }

  // 1. Pre-filter: an obvious work request goes to the tool step (or the agent).
  const pre = prefilterVoiceRoute(req.message, {
    history: req.history,
    lastRoute: recallVoiceRoute(sessionKey),
  });
  let routeReason = pre.route === "agent" ? `prefilter: ${pre.reason}` : "";

  const timeout = new AbortController();
  // The turn's model time is bounded per model round, not across tool waits.
  let timer: ReturnType<typeof setTimeout> | null = null;
  const armTurnTimer = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => timeout.abort(), FAST_TIMEOUT_MS);
  };
  const disarmTurnTimer = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  armTurnTimer();
  let firstEventTimer: ReturnType<typeof setTimeout> | null = null;
  const onAbort = () => timeout.abort();
  req.signal?.addEventListener("abort", onAbort, { once: true });
  let ack: ReturnType<typeof scheduleAck> | null = null;
  const startAck = (modelAck?: string) => {
    if (ack || shaper.hasOutput()) return;
    ack = scheduleAck({
      delayMs: ackDelayMs,
      spoken: () => shaper.hasOutput(),
      speak: (t) => shaper.say(t),
      phrase: () =>
        pickAck(
          sessionKey,
          ackIntentFor(toolsUsed, req.message),
          modelAck,
          req.voicePersona?.persona.tone,
        ),
    });
  };

  let tools: AnyAgentTool[] = [];
  let canDelegate = false;
  if (desktopDelegation) {
    // Lean desktop delegate: no fast-model round, no full agent session.
    delegation = { task: req.message, reason: `desktop: ${desktopDelegation.reason}` };
  }
  try {
    if (delegation) throw new DesktopDelegationShortcut();
    const [resolved, persona] = await Promise.all([
      (deps.resolveModel ?? resolveFastVoiceModel)(req),
      Promise.resolve((deps.persona ?? defaultPersona)(req)).catch(() => ""),
    ]);
    handle = resolved;
    // Tools only for the owner: a guest's work always goes through the full
    // agent, which applies the guest rules.
    if (req.callerIsOwner) {
      tools = await (deps.tools ?? defaultVoiceTools)(req, sessionKey).catch((err) => {
        log.warn(`voice tools unavailable: ${err instanceof Error ? err.message : String(err)}`);
        return [] as AnyAgentTool[];
      });
    }
    canDelegate = req.callerIsOwner && timing.delegate && tools.length > 0;
    if (pre.route === "agent" && !tools.length) {
      handoff = {};
    } else {
      const context = buildFastVoiceContext({
        req,
        handle,
        persona,
        tools,
        canDelegate,
        now: deps.now?.() ?? new Date(),
        updateNote,
        at: start,
      });
      prepMs = Date.now() - start;

      // 2. The fast model answers, calls tools, delegates or hands off; 3. every opening is checked before it is spoken.
      let held = "";
      let released = false;
      /** A refusal never reaches the caller: an owner's task goes to the main agent, anything else to the full agent. */
      const onRefusal = (reason: string) => {
        if (
          canDelegate &&
          (toolsUsed.length || isActionRequest(req.message) || pre.route === "agent")
        ) {
          delegation = { task: req.message, reason };
        } else {
          handoff = {};
          routeReason = reason;
        }
      };
      /** Speak the held opening, unless it is a refusal or the hand-off marker. */
      const release = (final: boolean): boolean => {
        if (released || !held.trim()) return true;
        const complete = SENTENCE_END.test(held) && held.trim().length >= GUARD_MIN_CHARS;
        if (!final && !complete && held.length < GUARD_MAX_CHARS) return true;
        if (isHandoffMarker(held)) {
          handoff = {};
          routeReason = "model: hand-off marker";
          return false;
        }
        if (looksLikeRefusal(held)) {
          log.warn(
            `fast voice step refused (${handle?.ref ?? "no model"}), not spoken: "${clip(held, 120)}"`,
          );
          onRefusal(toolsUsed.length ? "refusal guard (after tools)" : "refusal guard");
          return false;
        }
        released = true;
        shaper.push(held);
        held = "";
        return true;
      };

      for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
        const calls: ToolCall[] = [];
        let message: AssistantMessage | undefined;
        armTurnTimer();
        firstEventTimer = setTimeout(() => timeout.abort(), FAST_FIRST_EVENT_TIMEOUT_MS);
        for await (const ev of (deps.stream ?? streamFastVoice)(handle, context, {
          signal: timeout.signal,
          sessionId: sessionKey,
        })) {
          if (firstEventTimer) {
            clearTimeout(firstEventTimer);
            firstEventTimer = null;
          }
          if (ev.type === "text") {
            if (released) shaper.push(ev.delta);
            else {
              held += ev.delta;
              if (!release(false)) break;
            }
          } else if (ev.type === "toolcall") {
            calls.push(ev.call);
          } else if (ev.type === "message") {
            message = ev.message;
          } else if (ev.type === "delegate") {
            if (canDelegate) {
              delegation = {
                task: ev.task,
                ack: ev.ack,
                reason: round === 0 ? "model: delegate" : "model: delegate after tools",
              };
            } else {
              handoff = { request: ev.task, ack: ev.ack };
              routeReason = "model: hand-off";
            }
            break;
          } else if (ev.type === "handoff") {
            handoff = ev;
            routeReason = round === 0 ? "model: hand-off" : "model: hand-off after tools";
            break;
          } else if (ev.type === "error") {
            fastError = ev.error;
            break;
          }
        }
        if (firstEventTimer) {
          clearTimeout(firstEventTimer);
          firstEventTimer = null;
        }
        if (handoff || delegation || fastError) break;
        if (!calls.length || round === MAX_TOOL_ROUNDS) {
          if (!released) release(true);
          break;
        }
        // Tool round. Text the model wrote before its calls is not spoken now:
        // it is the acknowledgement candidate, spoken only if the tools are slow.
        const preamble = released ? "" : held.trim();
        held = "";
        toolsUsed.push(...calls.map((c) => c.name));
        if (!routeReason) routeReason = `model: tools ${calls.map((c) => c.name).join(",")}`;
        // Spoken only if the tools (and the answer after them) take longer than the ack delay.
        startAck(preamble || undefined);
        context.messages.push(message ?? toolCallMessage(handle, calls, Date.now()));
        disarmTurnTimer();
        // Speculative turn: read-only tools run from the partial (cancelled on
        // correction with the turn); anything that changes something waits.
        if (req.commitGate && calls.some((c) => !isSpeculativeSafeToolCall(c.name, c.arguments))) {
          await passCommitGate(req);
        }
        const results = await executeVoiceToolCalls(calls, tools, {
          timeoutMs: deps.toolTimeoutMs,
          timing,
          delegateHint: canDelegate,
          signal: req.signal,
        });
        for (const r of results) {
          context.messages.push(toolResultMessage(r));
          if (r.late) {
            trackBackground(
              sessionKey,
              `${r.call.name} for "${clip(req.message, 60)}"`,
              r.late.then((t) => clip(t, 1200)),
            );
          }
        }
        if (calls.some((c) => SPAWN_TOOLS.has(c.name))) {
          // A sub-agent started straight from the fast step: follow it like a delegated task.
          void (deps.watchChildren ?? watchCallChildren)({
            callSessionKey: sessionKey,
            chatSessionKey: await chatKeyP,
            since: start,
            label: clip(req.message, 70),
            progressIntervalMs: timing.progressIntervalMs,
            callIdleMs: timing.callIdleMs,
          }).catch(() => null);
        }
        if (req.signal?.aborted) break;
        // The answer after the tools is guarded again: a tool error must not become "I can't".
        released = false;
      }
      if (!handoff && !delegation && !fastError && released && looksLikeRefusal(tracker.text)) {
        // A refusal after an opening already spoken: the work still gets done.
        log.warn(`fast voice step refused mid-answer (${handle.ref}), routing the request`);
        onRefusal("refusal guard (after speaking)");
      }
    }
  } catch (err) {
    // A rejected speculative turn stops here, it does not fall back to the agent.
    if (err instanceof VoiceTurnAbortedError) throw err;
    if (err instanceof DesktopDelegationShortcut) {
      /* desktop delegation decided before the fast model */
    } else fastError = err instanceof Error ? err.message : String(err);
  } finally {
    disarmTurnTimer();
    if (firstEventTimer) clearTimeout(firstEventTimer);
    req.signal?.removeEventListener("abort", onAbort);
    (ack as ReturnType<typeof scheduleAck> | null)?.cancel();
  }
  if (timeout.signal.aborted && !req.signal?.aborted && !handoff && !delegation)
    fastError = fastError ? `timed out (${fastError})` : "timed out";
  if (req.signal?.aborted && !delegation) throw new VoiceTurnAbortedError();

  const fastFirstTokenMs = tracker.firstTokenMs;
  const fastMs = Date.now() - start;

  // Delegated to the main agent: confirm in one sentence, the work runs in the background.
  if (delegation) {
    const d = delegation as { task?: string; ack?: string; reason: string };
    const task = d.task?.trim() || req.message;
    shaper.say(delegateAck(sessionKey, d.ack, req.voicePersona?.persona.tone));
    rememberVoiceRoute(sessionKey, "agent");
    await passCommitGate(req);
    try {
      await (deps.delegate ?? startVoiceDelegation)({
        agentId: req.agentId,
        callSessionKey: sessionKey,
        chatSessionKey: await chatKeyP,
        task,
        ...(desktopDelegation
          ? {
              profile: "desktop-windows" as const,
              leanModel: async () => {
                const h = await (deps.resolveModel ?? resolveFastVoiceModel)(req);
                return { model: h.model, apiKey: h.apiKey, ref: h.ref };
              },
            }
          : {}),
        context:
          [historyAsContext(req.history, req.message), req.context].filter(Boolean).join("\n\n") ||
          undefined,
        progressIntervalMs: timing.progressIntervalMs,
        callIdleMs: timing.callIdleMs,
      });
    } catch (err) {
      log.warn(
        `voice delegation failed to start: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return result({
      path: "fast+delegate",
      model: handle?.ref,
      prepMs,
      routeReason: routeReason ? `${routeReason}; ${d.reason}` : d.reason,
      ...(fastError ? { fastError } : {}),
    });
  }

  // Answered by the fast step (with or without tools).
  if (!handoff && !fastError && shaper.hasOutput()) {
    rememberVoiceRoute(sessionKey, toolsUsed.length ? "agent" : "reply");
    return result({
      path: "fast",
      model: handle?.ref,
      prepMs,
      routeReason:
        routeReason || (pre.route === "reply" ? `prefilter: ${pre.reason}` : "model: reply"),
    });
  }

  // A failure after the caller already heard part of an answer: stop there.
  if (!handoff && fastError && shaper.hasOutput()) {
    log.warn(`fast voice step failed mid-answer (${handle?.ref ?? "no model"}): ${fastError}`);
    return result({ path: "fast", model: handle?.ref, prepMs, fastError });
  }

  // Hand off to the full agent. No canned line: the acknowledgement is spoken
  // only if the agent has not started answering after the ack delay.
  if (fastError)
    log.warn(
      `fast voice step failed (${handle?.ref ?? "no model"}), using the full agent: ${fastError}`,
    );
  if (!routeReason) routeReason = fastError ? "fast step failed" : "fast step said nothing";
  rememberVoiceRoute(sessionKey, "agent");
  // A bound chat's agent run already reads that chat's whole history.
  const history = req.boundSession ? "" : historyAsContext(req.history, req.message);
  await passCommitGate(req);
  const agent = await runGatewayVoiceTurn(
    {
      ...req,
      context:
        [
          req.context,
          history,
          updateNote,
          "A short acknowledgement may already have been spoken to the caller: do not acknowledge again and do not open with filler. Go straight to the work and lead with the answer.",
        ]
          .filter(Boolean)
          .join("\n\n") || undefined,
      onDelta: req.onDelta,
    },
    deps.gateway,
    {
      shaper,
      ack: {
        callKey: sessionKey,
        delayMs: ackDelayMs,
        modelAck: (handoff as { ack?: string } | null)?.ack,
      },
      // A tool-only agent turn: a short confirmation, never silence.
      emptyFallback: "Done.",
      tracker,
      watchChildren: deps.watchChildren,
      chatSessionKey: await chatKeyP,
    },
  );
  shaper.end();
  return {
    ...base,
    text: tracker.text,
    firstTokenMs: tracker.firstTokenMs,
    totalMs: Date.now() - start,
    timings: {
      path: handoff ? "fast+agent" : "agent",
      model: handle?.ref,
      prepMs,
      firstTokenMs: tracker.firstTokenMs,
      firstSentenceMs: tracker.firstSentenceMs,
      totalMs: Date.now() - start,
      fastFirstTokenMs,
      handoffMs: fastMs,
      toolCalls: [...toolsUsed, ...(agent.timings?.toolCalls ?? [])],
      routeReason: agent.timings?.detached ? `${routeReason}; detached to background` : routeReason,
      agentPrepMs: agent.timings?.agentPrepMs,
      agentFirstTokenMs:
        agent.timings?.agentFirstTokenMs != null ? fastMs + agent.timings.agentFirstTokenMs : null,
      ...(agent.timings?.detached ? { detached: true } : {}),
      ...(fastError ? { fastError } : {}),
    },
  };
}

// ── update poll / hang-up ──────────────────────────────────────────────────────

/**
 * The voice provider asks what to say while the caller and the agent are
 * quiet (progress of delegated work, results of detached work). Marks what it
 * returns as said; `callEnded` = the caller hung up.
 */
export function pollVoiceUpdates(
  req: Pick<
    VoiceLlmTurnRequest,
    "agentId" | "provider" | "callKey" | "callerIsOwner" | "sessionKey" | "voiceTiming"
  > & { callEnded?: boolean },
): { sessionKey: string; updates: string[]; running: number } {
  const sessionKey = voiceCallSessionKey(req);
  if (req.callEnded) {
    voiceProgress.endCall(sessionKey);
    return { sessionKey, updates: [], running: voiceProgress.running(sessionKey).length };
  }
  const timing = resolveVoiceTiming(req.voiceTiming);
  voiceProgress.callSeen(sessionKey, {
    intervalMs: timing.progressIntervalMs,
    idleMs: timing.callIdleMs,
    revive: false,
  });
  const updates: string[] = [];
  const composer = voiceProgress.composer(sessionKey);
  const persona = voiceProgress.personaOf(sessionKey);
  for (const item of takeFinished(sessionKey)) {
    const elapsedMs = item.doneAt ? item.doneAt - item.startedAt : undefined;
    const u = composer.compose(
      item.error
        ? { situation: "failed", reason: spokenLine(item.error), elapsedMs }
        : { situation: "finished", result: spokenLine(item.result ?? ""), elapsedMs },
      { persona, request: item.label, stream: item.id },
    );
    if (isComposed(u)) updates.push(u.text);
  }
  updates.push(...voiceProgress.take(sessionKey));
  if (updates.length) voiceProgress.callSeen(sessionKey, { spoke: true, revive: false });
  return { sessionKey, updates, running: voiceProgress.running(sessionKey).length };
}

function spokenLine(text: string): string {
  const shaped: string[] = [];
  const s = new SpeechShaper({ emit: (t) => shaped.push(t), maxChars: 260 });
  s.say(text);
  s.end();
  return shaped.join("").trim();
}

// ── the fast step's prompt (shared by the turn and its prefill) ───────────────

/**
 * The exact model context of a fast step. The turn and the speculative
 * prefill (prefillFastVoice) both build it here, so the prefill warms the
 * very token prefix the real request will send.
 */
export function buildFastVoiceContext(p: {
  req: VoiceLlmTurnRequest;
  handle: FastModelHandle;
  persona: string;
  tools: AnyAgentTool[];
  canDelegate: boolean;
  now: Date;
  updateNote?: string;
  at: number;
}): Context {
  const toolNames = p.tools.map((t) => t.name);
  return {
    systemPrompt: [
      fastVoiceSystemPrompt(p.req, p.persona, p.now, toolNames, p.canDelegate),
      ...(p.updateNote ? ["", p.updateNote] : []),
    ].join("\n"),
    messages: fastVoiceMessages(p.req.history, p.req.message, p.handle, p.at),
    tools: [...toolDefs(p.tools), ...(p.canDelegate ? [DELEGATE_TOOL_DEF] : []), HANDOFF_TOOL_DEF],
  };
}

// ── speculative prefill (streaming STT) ───────────────────────────────────────

/** Hosts that count as "this machine / this network" for the prefill policy. */
const LOCAL_HOST =
  /^(localhost|127(?:\.\d{1,3}){3}|\[?::1\]?|0\.0\.0\.0|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|[\w-]+\.local|host\.docker\.internal)$/i;
const LOCAL_PROVIDERS = new Set([
  "ollama",
  "lmstudio",
  "llamacpp",
  "llama-cpp",
  "vllm",
  "sglang",
  "local",
]);

/** The fast model runs on this machine / LAN (its prompt cache is ours and a prefill costs nothing). */
export function isLocalVoiceModel(handle: Pick<FastModelHandle, "model">): boolean {
  const m = handle.model as { provider?: string; baseUrl?: string };
  if (m.provider && LOCAL_PROVIDERS.has(m.provider.toLowerCase())) return true;
  if (!m.baseUrl) return false;
  try {
    return LOCAL_HOST.test(new URL(m.baseUrl).hostname);
  } catch {
    return false;
  }
}

export type VoicePrefillPolicy = "off" | "local" | "always";

/** INFINIBOT_VOICE_PREFILL: off | local (default: local models only, never billed) | always. */
export function voicePrefillPolicy(env: NodeJS.ProcessEnv = process.env): VoicePrefillPolicy {
  const v = (env.INFINIBOT_VOICE_PREFILL ?? "").trim().toLowerCase();
  return v === "off" || v === "0" ? "off" : v === "always" ? "always" : "local";
}

/**
 * Warm the fast model on the caller's words so far: the same context the
 * turn will send (system prompt, tools, history, the stable partial as the
 * user message), ONE output token, then dropped. Prompt-caching servers
 * (llama.cpp cache_prompt, vLLM / SGLang prefix caching, Ollama) keep that
 * prefix, so the real request only processes the words said since.
 */
export async function prefillFastVoice(
  req: VoiceLlmTurnRequest,
  signal: AbortSignal,
  deps: Pick<FastTurnDeps, "resolveModel" | "stream" | "persona" | "tools" | "now"> & {
    policy?: VoicePrefillPolicy;
  } = {},
): Promise<PrefillOutcome> {
  const start = Date.now();
  const policy = deps.policy ?? voicePrefillPolicy();
  if (policy === "off") return { ok: false, ms: 0, skipped: "prefill off" };
  const sessionKey = voiceCallSessionKey(req);
  const [handle, persona] = await Promise.all([
    (deps.resolveModel ?? resolveFastVoiceModel)(req),
    Promise.resolve((deps.persona ?? defaultPersona)(req)).catch(() => ""),
  ]);
  if (policy === "local" && !isLocalVoiceModel(handle)) {
    return {
      ok: false,
      ms: Date.now() - start,
      model: handle.ref,
      skipped: "remote model (prefill is local-only)",
    };
  }
  const tools = req.callerIsOwner
    ? await (deps.tools ?? defaultVoiceTools)(req, sessionKey).catch(() => [] as AnyAgentTool[])
    : [];
  const timing = resolveVoiceTiming(req.voiceTiming);
  const canDelegate = req.callerIsOwner && timing.delegate && tools.length > 0;
  // A pre-filtered work request with no tools never asks the fast model.
  if (
    !tools.length &&
    prefilterVoiceRoute(req.message, {
      history: req.history,
      lastRoute: recallVoiceRoute(sessionKey),
    }).route === "agent"
  ) {
    return { ok: false, ms: Date.now() - start, model: handle.ref, skipped: "routes to the agent" };
  }
  const context = buildFastVoiceContext({
    req,
    handle,
    persona,
    tools,
    canDelegate,
    now: deps.now?.() ?? new Date(),
    // The update note is consumed by the turn that speaks it: never read here.
    at: start,
  });
  const ctl = new AbortController();
  const onAbort = () => ctl.abort();
  signal.addEventListener("abort", onAbort, { once: true });
  const sent = Date.now();
  try {
    if (deps.stream) {
      for await (const _ev of deps.stream(handle, context, {
        signal: ctl.signal,
        sessionId: sessionKey,
      }))
        break;
    } else {
      const { streamSimpleLocalAware } = await import("../../local-runtimes/local-complete.js");
      const events = streamSimpleLocalAware(handle.model, context, {
        apiKey: handle.apiKey,
        signal: ctl.signal,
        sessionId: sessionKey,
        maxTokens: 1,
        temperature: 0.6,
        ...(handle.model.reasoning ? { reasoning: "minimal" as const } : {}),
      });
      // The first event after the prompt was processed is all we need.
      for await (const ev of events as AsyncIterable<AssistantMessageEvent>) {
        if (ev.type === "error") throw new Error(ev.error.errorMessage || "model error");
        if (ev.type !== "start") break;
      }
    }
    if (signal.aborted)
      return { ok: false, ms: Date.now() - sent, model: handle.ref, error: "cancelled" };
    return { ok: true, ms: Date.now() - sent, model: handle.ref };
  } finally {
    ctl.abort();
    signal.removeEventListener("abort", onAbort);
  }
}

// ── warm-up ────────────────────────────────────────────────────────────────────

/**
 * Called when a call connects, before the caller's first words: resolves the
 * model, persona and tools, and opens the provider's connection pool, so the
 * first turn pays for none of it.
 */
export async function prewarmFastVoice(
  req: VoiceLlmTurnRequest,
): Promise<{ ms: number; model?: string; tools: number }> {
  const start = Date.now();
  const sessionKey = voiceCallSessionKey(req);
  const [handle] = await Promise.all([
    resolveFastVoiceModel(req),
    defaultPersona(req).catch(() => ""),
    import("@mariozechner/pi-ai"),
  ]);
  const tools = req.callerIsOwner ? await defaultVoiceTools(req, sessionKey).catch(() => []) : [];
  // The owner may hand work to the main agent: load that stack now, not on the first delegation.
  if (req.callerIsOwner) {
    void import("./voice-delegate.js").then((m) => m.defaultDelegateDeps()).catch(() => undefined);
    void defaultChatSessionKey(req, sessionKey).catch(() => undefined);
  }
  const baseUrl = (handle.model as { baseUrl?: string }).baseUrl;
  if (baseUrl) {
    // TLS + connection pool warm-up: no request body, nothing billed.
    await fetch(new URL(baseUrl).origin, {
      method: "HEAD",
      signal: AbortSignal.timeout(2_500),
    }).catch(() => undefined);
  }
  return { ms: Date.now() - start, model: handle.ref, tools: tools.length };
}

/** Internal: the desktop fast path already chose a delegation (skip the fast model). */
class DesktopDelegationShortcut extends Error {}

/**
 * ONE call of the call's own voice brain with the tiny desktop schema
 * (voice-desktop-fastpath.ts step 2). Returns the first tool call.
 */
async function desktopBrainCall(
  req: VoiceLlmTurnRequest,
  context: Context,
  signal: AbortSignal | undefined,
  deps: FastTurnDeps,
): Promise<{ tool: string; args: Record<string, unknown> } | null> {
  const handle = await (deps.resolveModel ?? resolveFastVoiceModel)(req);
  const { streamSimpleLocalAware } = await import("../../local-runtimes/local-complete.js");
  const ctl = new AbortController();
  const onAbort = () => ctl.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => ctl.abort(), 6_000);
  try {
    const events = streamSimpleLocalAware(handle.model, context, {
      apiKey: handle.apiKey,
      signal: ctl.signal,
      sessionId: `${voiceCallSessionKey(req)}:desktop`,
      maxTokens: 240,
      temperature: 0,
      ...(handle.model.reasoning ? { reasoning: "minimal" as const } : {}),
    });
    for await (const ev of events as AsyncIterable<AssistantMessageEvent>) {
      if (ev.type === "toolcall_end") {
        ctl.abort();
        return {
          tool: ev.toolCall.name,
          args: (ev.toolCall.arguments ?? {}) as Record<string, unknown>,
        };
      }
      if (ev.type === "error") return null;
    }
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}
