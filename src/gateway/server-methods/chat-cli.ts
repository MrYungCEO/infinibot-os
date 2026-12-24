/**
 * Chat "CLI" mode RPCs — the chat composer's Agent | CLI switch.
 *
 *   chat.cli.send   { sessionKey, idempotencyKey, message, backend, cwd?, model? }
 *                   Runs one turn through the chosen coding CLI (runner.ts) in the
 *                   thread's folder, resuming that thread's CLI session. Streams as
 *                   ordinary `chat` events (delta → final) so every chat surface
 *                   renders it with the code it already has, and appends both turns
 *                   to the session transcript so the thread (and chat.history)
 *                   keeps them. Messages carry `cli: { backend, cwd, model }` (the
 *                   UI's backend badge / "Switched to …" divider) and the reply
 *                   carries `cliTools` (tool calls, shown collapsed).
 *   chat.cli.abort  { sessionKey }           stop the running CLI turn
 *   chat.cli.state  { sessionKey }           saved mode + the running turn, if any
 *   chat.cli.mode   { sessionKey, mode, backend?, cwd?, model? }
 *                   remember the thread's Agent/CLI choice on the gateway so it
 *                   follows the thread to other devices
 *
 *   chat.cli.mcpStatus { sessionKey, probe? }   health of the thread's InfiniBot
 *                   tools (MCP): { mcp: { state, tools, detail, live, … } }
 *   chat.cli.mcpReset  { sessionKey }         restart that connection; the CLI
 *                   conversation carries on. Same reply shape
 *
 * Runs a local CLI with full permissions, so these are operator.admin methods
 * (not in READ/WRITE_METHODS) and have no multi-user authz rule (deny).
 */

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { CURRENT_SESSION_VERSION } from "@mariozechner/pi-coding-agent";

import { updateSessionStore } from "../../config/sessions.js";
import type { CliChatState, SessionEntry } from "../../config/sessions/types.js";
import {
  CLI_CHAT_LABELS,
  normalizeCliChatBackend,
  runCliChatTurn,
  type CliChatBackend,
  type CliChatTool,
  type CliTurnHandle,
} from "../cli-chat/runner.js";
import {
  prepareChatMcp,
  probeChatMcp,
  readChatMcpStatus,
  resetChatMcp,
  type ChatMcpStatus,
} from "../cli-chat/mcp-session.js";
import type { CliFailureKind } from "../../agents/cli-runner/stream.js";
import { admitAgentSpawn } from "../../agents/memory-admission.js";
import { emitAgentEvent } from "../../infra/agent-events.js";
import {
  CLI_MODEL_BACKENDS,
  cliModelCatalog,
  resolveCliTurnModel,
} from "../../agents/cli-model-catalog.js";
import { ErrorCodes, errorShape } from "../protocol/index.js";
import { loadConfig } from "../../config/config.js";
import {
  acceptBusyChatMessage,
  chatQueueRuntime,
  isChatQueueDrainRun,
  isChatSessionBusy,
  normalizeChatDeliveryMode,
  pauseChatQueueOnStop,
  registerChatQueueAborter,
  registerChatQueueBusyProbe,
  registerChatQueueDispatcher,
  resolveChatDeliveryDefault,
  scheduleChatQueueDrain,
} from "../chat-queue.js";
import { bindChatQueue } from "./chat-queue.js";
import {
  agentIdOfSessionKey,
  buildConversationHandoff,
  DEFAULT_HANDOFF_CONTEXT,
  readTranscriptTurns,
  withHandoff,
  type HandoffContextReaders,
} from "../../sessions/conversation-handoff.js";
import { loadSessionEntry } from "../session-utils.js";
import { cliChatAttachmentNote, materializeCliChatAttachments } from "../cli-chat-attachments.js";
import type {
  GatewayRequestContext,
  GatewayRequestHandlerOptions,
  GatewayRequestHandlers,
} from "./types.js";

export const CHAT_CLI_METHODS = [
  "chat.cli.send",
  "chat.cli.abort",
  "chat.cli.state",
  "chat.cli.mode",
  "chat.cli.models",
  "chat.cli.mcpStatus",
  "chat.cli.mcpReset",
] as const;

type ActiveTurn = {
  runId: string;
  backend: CliChatBackend;
  startedAt: number;
  handle: CliTurnHandle;
  /** CLI session being resumed (null = a new one). */
  resumeId: string | null;
};

/** One running CLI turn per chat thread. */
const activeTurns = new Map<string, ActiveTurn>();

export function resolveCliChatCwd(raw: unknown): { cwd?: string; error?: string } {
  const input = typeof raw === "string" ? raw.trim() : "";
  if (!input) return { cwd: os.homedir() };
  const expanded =
    input === "~"
      ? os.homedir()
      : input.startsWith("~/")
        ? path.join(os.homedir(), input.slice(2))
        : input;
  const resolved = path.resolve(expanded);
  try {
    if (fs.statSync(resolved).isDirectory()) return { cwd: resolved };
  } catch {
    /* fall through */
  }
  return { error: `Folder not found: ${resolved}` };
}

/**
 * What a chat-CLI backend has not seen of this thread (conversation-handoff.ts):
 * everything on its first turn, the other brains' turns since its last reply
 * when it resumes. Null = nothing to add. Never throws.
 */
export async function buildCliChatHandoff(p: {
  transcriptPath: string;
  backend: string;
  resuming: boolean;
  sessionKey: string;
  context?: HandoffContextReaders;
  budgetTokens?: number;
}): Promise<string | null> {
  try {
    const turns = readTranscriptTurns(p.transcriptPath);
    if (!turns.length && p.resuming) return null;
    return await buildConversationHandoff({
      turns,
      resuming: p.resuming,
      isOwnOrigin: (o) => o === `chat-cli/${p.backend}`,
      brainLabel: CLI_CHAT_LABELS[p.backend as keyof typeof CLI_CHAT_LABELS] ?? p.backend,
      agentId: agentIdOfSessionKey(p.sessionKey),
      // A brand-new thread gets no preamble at all (nothing to hand off).
      includeContext: !p.resuming && turns.length > 0,
      context: p.context ?? DEFAULT_HANDOFF_CONTEXT,
      ...(p.budgetTokens ? { budgetTokens: p.budgetTokens } : {}),
    });
  } catch {
    return null;
  }
}

function transcriptPathFor(storePath: string, entry: SessionEntry): string {
  return entry.sessionFile || path.join(path.dirname(storePath), `${entry.sessionId}.jsonl`);
}

function appendTranscript(
  transcriptPath: string,
  sessionId: string,
  message: Record<string, unknown>,
): string {
  if (!fs.existsSync(transcriptPath)) {
    fs.mkdirSync(path.dirname(transcriptPath), { recursive: true });
    const header = {
      type: "session",
      version: CURRENT_SESSION_VERSION,
      id: sessionId,
      timestamp: new Date().toISOString(),
      cwd: process.cwd(),
    };
    fs.writeFileSync(transcriptPath, `${JSON.stringify(header)}\n`, "utf-8");
  }
  const entry = {
    type: "message",
    id: randomUUID().slice(0, 8),
    timestamp: new Date().toISOString(),
    message,
  };
  const line = `${JSON.stringify(entry)}\n`;
  fs.appendFileSync(transcriptPath, line, "utf-8");
  return line;
}

/** Drop `line` from the end of the transcript (only if it is still the last line). */
function removeTrailingTranscriptLine(transcriptPath: string, line: string): boolean {
  try {
    const raw = fs.readFileSync(transcriptPath, "utf-8");
    if (!raw.endsWith(line)) return false;
    fs.writeFileSync(transcriptPath, raw.slice(0, raw.length - line.length), "utf-8");
    return true;
  } catch {
    return false;
  }
}

/**
 * CLI failures where answering with the built-in model is the right move.
 * Every failure that left no reply qualifies, except the ones only the user
 * can resolve by editing the message (too long for the CLI's argv).
 */
export function shouldFallBackToAgent(res: {
  text: string;
  error: string | null;
  aborted: boolean;
  errorKind?: CliFailureKind;
}): boolean {
  if (res.aborted || !res.error || res.text.trim()) return false;
  if (res.error.startsWith("Message is too long for ")) return false;
  // Off by default (owner, 11-04): the user picked this CLI, so a failure is
  // shown, never re-answered by the built-in agent model (which, under CLI
  // routing, is usually another CLI — Grok failures came back from Claude).
  return process.env.INFINIBOT_CHAT_CLI_FALLBACK === "1";
}

/** The visible line under a CLI failure: who failed, and that nothing else answered. */
export function cliUnavailableText(label: string, error: string): string {
  return `${error.replace(/\s+$/, "")}\n\n_${label} didn't answer, and InfiniBot didn't switch to another model. Try again, pick another model for ${label}, or pick a different brain._`;
}

/** "told once": (thread, backend, failure kind) we've already explained. */
const fallbackNoticed = new Set<string>();

export function cliFallbackNoticeText(label: string, error: string): string {
  return `${error.replace(/\s+$/, "")} Answering with the built-in model instead — ${label} will be tried again on your next message.`;
}

/** Test-only. */
export function resetCliFallbackNoticesForTest(): void {
  fallbackNoticed.clear();
}

/** Load (creating if new) the thread's session entry and apply `patch` to its cliChat state. */
async function upsertCliState(
  sessionKey: string,
  patch: (prev: CliChatState | undefined) => CliChatState,
): Promise<{ storePath: string; entry: SessionEntry }> {
  const { storePath, canonicalKey } = loadSessionEntry(sessionKey);
  let saved: SessionEntry | undefined;
  await updateSessionStore(storePath, (store) => {
    const prev = store[canonicalKey];
    const now = Date.now();
    const next: SessionEntry = prev
      ? { ...prev, updatedAt: now }
      : { sessionId: randomUUID(), updatedAt: now, channel: "webchat" };
    next.cliChat = patch(prev?.cliChat);
    store[canonicalKey] = next;
    saved = next;
  });
  return { storePath, entry: saved! };
}

function nextSeq(context: Pick<GatewayRequestContext, "agentRunSeq">, runId: string): number {
  const n = (context.agentRunSeq.get(runId) ?? 0) + 1;
  context.agentRunSeq.set(runId, n);
  return n;
}

function emitChat(
  context: Pick<GatewayRequestContext, "broadcast" | "nodeSendToSession" | "agentRunSeq">,
  sessionKey: string,
  runId: string,
  payload: Record<string, unknown>,
) {
  const full = { runId, sessionKey, seq: nextSeq(context, runId), ...payload };
  context.broadcast("chat", full);
  context.nodeSendToSession(sessionKey, "chat", full);
}

function assistantMessage(params: {
  text: string;
  tools: CliChatTool[];
  meta: Record<string, unknown>;
  timestamp: number;
  stopReason: string;
}): Record<string, unknown> {
  return {
    role: "assistant",
    content: [{ type: "text", text: params.text }],
    timestamp: params.timestamp,
    stopReason: params.stopReason,
    usage: { input: 0, output: 0, totalTokens: 0 },
    cli: params.meta,
    ...(params.tools.length ? { cliTools: params.tools } : {}),
  };
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/**
 * Run `message` through the ordinary agent chat (chat.send) for this thread.
 * Resolves true once chat.send accepted it; false (nothing started) otherwise.
 */
async function runAgentFallback(params: {
  opts: GatewayRequestHandlerOptions;
  sessionKey: string;
  runId: string;
  message: string;
  onStart: () => void;
}): Promise<boolean> {
  try {
    const { chatHandlers } = await import("./chat.js");
    const send = chatHandlers["chat.send"];
    if (!send) return false;
    params.onStart();
    const sendParams = {
      sessionKey: params.sessionKey,
      message: params.message,
      deliver: false,
      idempotencyKey: params.runId,
    };
    let accepted = false;
    await send({
      ...params.opts,
      params: sendParams,
      req: { ...params.opts.req, method: "chat.send", params: sendParams },
      respond: (ok) => {
        accepted = ok;
      },
    });
    return accepted;
  } catch (err) {
    params.opts.context.logGateway.warn(`chat.cli: agent fallback failed: ${String(err)}`);
    return false;
  }
}

/** One MCP check / reset per thread at a time; a second click gets the same answer. */
const mcpChecks = new Map<string, Promise<ChatMcpStatus>>();

async function respondMcp(
  respond: GatewayRequestHandlerOptions["respond"],
  sessionKey: string,
  run: (sessionKey: string) => ChatMcpStatus | Promise<ChatMcpStatus>,
): Promise<void> {
  if (!sessionKey) {
    respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, "sessionKey is required"));
    return;
  }
  try {
    let check = mcpChecks.get(sessionKey);
    if (!check) {
      const out = run(sessionKey);
      if (!(out instanceof Promise)) {
        respond(true, { mcp: out });
        return;
      }
      check = out.finally(() => mcpChecks.delete(sessionKey));
      mcpChecks.set(sessionKey, check);
    }
    respond(true, { mcp: await check });
  } catch (err) {
    respond(
      false,
      undefined,
      errorShape(
        ErrorCodes.UNAVAILABLE,
        `Could not reset InfiniBot tools: ${err instanceof Error ? err.message : String(err)}`,
      ),
    );
  }
}

export const chatCliHandlers: GatewayRequestHandlers = {
  /**
   * chat.cli.models { backend? } → { backends: [{ backend, defaultModel,
   * defaultLabel, models: [{ id, label }], source }] } — every CLI's model
   * list + default (agents/cli-model-catalog.ts). Read-only.
   */
  "chat.cli.models": ({ params, respond }) => {
    const p = (params ?? {}) as Record<string, unknown>;
    const only = p.backend === undefined ? null : normalizeCliChatBackend(p.backend);
    if (p.backend !== undefined && !only) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.INVALID_REQUEST, `Unknown CLI: ${String(p.backend)}`),
      );
      return;
    }
    const all = cliModelCatalog();
    respond(true, {
      backends: only ? all.filter((e) => e.backend === only) : all,
      order: CLI_MODEL_BACKENDS,
    });
  },

  "chat.cli.send": async (handlerOpts) => {
    const { params, respond, context } = handlerOpts;
    bindChatQueue(handlerOpts);
    const p = (params ?? {}) as Record<string, unknown>;
    const sessionKey = str(p.sessionKey);
    const runId = str(p.idempotencyKey) || randomUUID();
    const message = typeof p.message === "string" ? p.message.trim() : "";
    const backend = normalizeCliChatBackend(p.backend);
    if (!sessionKey) {
      respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, "sessionKey is required"));
      return;
    }
    if (!backend) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.INVALID_REQUEST, `Unknown CLI: ${String(p.backend)}`),
      );
      return;
    }
    const hasAttachments = Array.isArray(p.attachments) && p.attachments.length > 0;
    if (!message && !hasAttachments) {
      respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, "message is required"));
      return;
    }
    // Busy thread (a CLI turn or an agent turn is running): queue the message
    // instead of refusing it. `delivery: "interrupt"` stops the turn first.
    if (!isChatQueueDrainRun(runId) && isChatSessionBusy(sessionKey)) {
      const mode =
        normalizeChatDeliveryMode(p.delivery) ?? resolveChatDeliveryDefault(loadConfig());
      try {
        const forward: Record<string, unknown> = { backend };
        for (const k of ["cwd", "model"] as const) if (str(p[k])) forward[k] = str(p[k]);
        const out = acceptBusyChatMessage({
          id: runId,
          sessionKey,
          message,
          rpc: "chat.cli.send",
          params: forward,
          attachments: hasAttachments ? (p.attachments as unknown[]) : undefined,
          // A CLI can't take a mid-turn message, so steer = run next.
          mode: mode === "steer" ? "steer" : mode,
          source: str(p.source) || "webchat",
        });
        respond(true, {
          runId,
          status: out.status,
          ...(out.status === "queued"
            ? {
                queueItemId: out.item.id,
                position: out.position,
                interrupted: out.interrupted ?? false,
              }
            : {}),
        });
      } catch (err) {
        respond(
          false,
          undefined,
          errorShape(ErrorCodes.INVALID_REQUEST, String(err instanceof Error ? err.message : err)),
        );
      }
      return;
    }
    const cwdResult = resolveCliChatCwd(p.cwd);
    if (!cwdResult.cwd) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.INVALID_REQUEST, cwdResult.error ?? "bad folder"),
      );
      return;
    }
    const cwd = cwdResult.cwd;
    const pickedModel = str(p.model) || null;
    // Memory gate (Linux): a CLI turn spawns the CLI + its MCP servers; refuse
    // with a clear message instead of freezing a machine that is out of RAM.
    // Small machines queue (up to a minute here, the RPC answers after the
    // spawn) and show "waiting for memory, position N" in the chat meanwhile.
    const memLimit = await admitAgentSpawn("chat-cli", {
      maxQueueWaitMs: 60_000,
      onQueued: (status) =>
        emitChat(context, sessionKey, runId, {
          state: "delta",
          message: assistantMessage({
            text: status.message,
            tools: [],
            meta: { backend, memoryQueue: status.position },
            timestamp: Date.now(),
            stopReason: "streaming",
          }),
        }),
    });
    if (memLimit) {
      respond(false, undefined, errorShape(ErrorCodes.UNAVAILABLE, memLimit.message));
      return;
    }

    let storePath: string;
    let entry: SessionEntry;
    try {
      ({ storePath, entry } = await upsertCliState(sessionKey, (prev) => ({
        ...prev,
        mode: "cli",
        backend,
        cwd,
        models: { ...prev?.models, ...(pickedModel ? { [backend]: pickedModel } : {}) },
        updatedAt: Date.now(),
      })));
    } catch (err) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.UNAVAILABLE, `Could not save the chat: ${String(err)}`),
      );
      return;
    }
    const resumeId = entry.cliChat?.sessions?.[backend] ?? null;
    // The thread's model for THIS backend: this send's pick, else the one saved
    // for the backend (chat.cli.mode / an earlier send), else the catalogue
    // default (Claude Code: claude-opus-5-6). Never another backend's model.
    const resolved = resolveCliTurnModel(backend, pickedModel ?? entry.cliChat?.models?.[backend]);
    const model = resolved.model;
    const meta = { backend, cwd, ...(model ? { model } : {}) };
    context.logGateway.info(
      `chat.cli: turn ${runId} backend=${backend} model=${model ?? "cli-default"} (${resolved.source}) resume=${resumeId ? "yes" : "no"} session=${sessionKey}`,
    );
    // Attachments become real files the CLI reads with its own tools, as in a terminal.
    const attachedFiles = hasAttachments
      ? await materializeCliChatAttachments(p.attachments, { runId })
      : [];
    const prompt =
      `${message || "(see the attached files)"}${cliChatAttachmentNote(attachedFiles)}`.trim();
    const transcriptPath = transcriptPathFor(storePath, entry);
    // Backend switch (or this CLI's first turn on a thread with history): the
    // CLI gets the thread's conversation it has not seen, plus the board /
    // people / memory context — read BEFORE this message is appended.
    const handoff = await buildCliChatHandoff({
      transcriptPath,
      backend,
      resuming: Boolean(resumeId),
      sessionKey,
    });
    if (handoff) {
      context.logGateway.info(
        `chat.cli: turn ${runId} hand-off to ${backend} (${handoff.length} chars, resume=${resumeId ? "yes" : "no"})`,
      );
    }
    let userLine: string | null = null;
    try {
      userLine = appendTranscript(transcriptPath, entry.sessionId, {
        role: "user",
        content: [{ type: "text", text: prompt }],
        timestamp: Date.now(),
        cli: meta,
      });
    } catch (err) {
      context.logGateway.warn(`chat.cli: transcript append failed: ${String(err)}`);
    }

    // Deltas: coalesced to ~8/s so a fast stream doesn't flood every client.
    let pending: { text: string; tools: CliChatTool[] } | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastSent = "";
    let lastToolSig = "";
    const flush = () => {
      timer = null;
      if (!pending) return;
      const { text, tools } = pending;
      pending = null;
      const toolSig = tools.map((t) => `${t.id}:${t.status}`).join("|");
      if (text === lastSent && toolSig === lastToolSig) return;
      lastSent = text;
      lastToolSig = toolSig;
      emitChat(context, sessionKey, runId, {
        state: "delta",
        message: assistantMessage({
          text,
          tools,
          meta,
          timestamp: Date.now(),
          stopReason: "streaming",
        }),
      });
    };
    const scheduleDelta = (text: string, tools: CliChatTool[]) => {
      pending = { text, tools: tools.map((t) => ({ ...t })) };
      if (!timer) timer = setTimeout(flush, 120);
    };

    // (the .then below declares its own `message` for the reply)
    const userMessage = prompt;
    const handle = runCliChatTurn({
      backend,
      prompt: withHandoff(handoff, prompt),
      cwd,
      model,
      resumeId,
      prepareMcp: () => prepareChatMcp(sessionKey, backend),
      onProgress: (acc) => scheduleDelta(acc.reply, acc.tools),
    });
    const turn: ActiveTurn = { runId, backend, startedAt: Date.now(), handle, resumeId };
    activeTurns.set(sessionKey, turn);
    respond(true, { runId, status: "started", backend, cwd, resumed: Boolean(resumeId) });

    void handle.result
      .then(async (res) => {
        if (timer) clearTimeout(timer);
        timer = null;
        pending = null;
        const mcp = readChatMcpStatus(sessionKey, false);
        if (mcp.state === "down") {
          context.logGateway.warn(`chat.cli: turn ${runId} ${backend} MCP: ${mcp.detail}`);
        }
        if (res.sessionId) {
          await upsertCliState(sessionKey, (prev) => ({
            ...(prev ?? { mode: "cli" }),
            sessions: { ...prev?.sessions, [backend]: res.sessionId! },
            // A bound thread follows its session if the CLI forked / restarted it.
            ...(prev?.link && prev.link.backend === backend && prev.link.id !== res.sessionId
              ? { link: { ...prev.link, id: res.sessionId! } }
              : {}),
            updatedAt: Date.now(),
          })).catch((err) =>
            context.logGateway.warn(`chat.cli: session save failed: ${String(err)}`),
          );
        }
        const label = CLI_CHAT_LABELS[backend];
        let removedUserLine = false;
        if (shouldFallBackToAgent(res)) {
          // Don't dead-end the chat: answer this message with the thread's
          // built-in agent model under the SAME runId, so the UI that is
          // waiting on it just keeps streaming. The thread stays in CLI mode.
          const fallbackRan = await runAgentFallback({
            opts: handlerOpts,
            sessionKey,
            runId,
            message: userMessage,
            onStart: () => {
              // chat.send writes the user turn itself; drop ours so it isn't doubled.
              if (userLine)
                removedUserLine = removeTrailingTranscriptLine(transcriptPath, userLine);
              const key = `${sessionKey}|${backend}|${res.errorKind ?? "unknown"}`;
              if (fallbackNoticed.has(key)) return;
              fallbackNoticed.add(key);
              emitAgentEvent({
                runId,
                stream: "notice",
                sessionKey,
                data: {
                  kind: "cli_fallback",
                  level: "warning",
                  from: label,
                  to: "built-in model",
                  backend,
                  errorKind: res.errorKind ?? "unknown",
                  message: cliFallbackNoticeText(label, res.error ?? ""),
                },
              });
            },
          });
          if (fallbackRan) {
            context.logGateway.warn(
              `chat.cli: ${backend} failed (${res.errorKind ?? "unknown"}); answered with the agent model`,
            );
            return;
          }
          // chat.send refused it: put the user turn back and show the error.
          if (userLine && removedUserLine) {
            try {
              appendTranscript(transcriptPath, entry.sessionId, JSON.parse(userLine).message);
            } catch {
              /* best effort */
            }
          }
        }
        let text = res.text;
        // res.error is already a plain-English sentence (runner humanizes it).
        if (res.error) {
          context.logGateway.warn(
            `chat.cli: ${backend} failed (${res.errorKind ?? "unknown"}), no fallback: ${res.error.slice(0, 200)}`,
          );
          text = `${text ? `${text}\n\n` : ""}⚠️ ${res.text.trim() ? res.error : cliUnavailableText(label, res.error)}`;
          emitAgentEvent({
            runId,
            stream: "notice",
            sessionKey,
            data: {
              kind: "cli_fallback",
              level: "warning",
              from: label,
              to: "nothing (no fallback)",
              backend,
              errorKind: res.errorKind ?? "unknown",
              message: `${label} couldn't answer: ${res.error.replace(/\s+$/, "")} No other model answered in its place.`,
            },
          });
        }
        if (res.aborted) text = `${text ? `${text}\n\n` : ""}_Stopped._`;
        if (!text) text = `_${label} finished with no text reply._`;
        if (res.restarted)
          text = `_The previous ${label} session was gone, so this started a new one._\n\n${text}`;
        const message = assistantMessage({
          text,
          tools: res.tools,
          meta: { ...meta, ...(res.error ? { error: true } : {}) },
          timestamp: Date.now(),
          stopReason: res.aborted ? "aborted" : res.error ? "error" : "stop",
        });
        try {
          appendTranscript(transcriptPath, entry.sessionId, message);
        } catch (err) {
          context.logGateway.warn(`chat.cli: transcript append failed: ${String(err)}`);
        }
        emitChat(context, sessionKey, runId, { state: "final", message });
      })
      .catch((err) => {
        emitChat(context, sessionKey, runId, { state: "error", errorMessage: String(err) });
      })
      .finally(() => {
        if (activeTurns.get(sessionKey) === turn) activeTurns.delete(sessionKey);
        scheduleChatQueueDrain(sessionKey);
      });
  },

  "chat.cli.abort": ({ params, respond }) => {
    const sessionKey = str((params as Record<string, unknown> | undefined)?.sessionKey);
    const turn = sessionKey ? activeTurns.get(sessionKey) : undefined;
    if (!turn) {
      respond(true, { aborted: false });
      return;
    }
    turn.handle.abort();
    pauseChatQueueOnStop(sessionKey);
    respond(true, { aborted: true, runId: turn.runId });
  },

  "chat.cli.state": ({ params, respond }) => {
    const sessionKey = str((params as Record<string, unknown> | undefined)?.sessionKey);
    if (!sessionKey) {
      respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, "sessionKey is required"));
      return;
    }
    const { entry } = loadSessionEntry(sessionKey);
    const turn = activeTurns.get(sessionKey);
    respond(true, {
      state: entry?.cliChat ?? null,
      active: turn ? { runId: turn.runId, backend: turn.backend, startedAt: turn.startedAt } : null,
      mcp: readChatMcpStatus(sessionKey, Boolean(turn)),
    });
  },

  "chat.cli.mcpStatus": async ({ params, respond }) => {
    const p = (params ?? {}) as Record<string, unknown>;
    await respondMcp(respond, str(p.sessionKey), (key) =>
      p.probe === true && !activeTurns.has(key)
        ? probeChatMcp(key)
        : readChatMcpStatus(key, activeTurns.has(key)),
    );
  },

  "chat.cli.mcpReset": async ({ params, respond, context }) => {
    const p = (params ?? {}) as Record<string, unknown>;
    await respondMcp(respond, str(p.sessionKey), async (key) => {
      const mcp = await resetChatMcp(key, () => activeTurns.has(key));
      context.logGateway.info(`chat.cli: MCP reset session=${key} → ${mcp.state} (${mcp.detail})`);
      return mcp;
    });
  },

  "chat.cli.mode": async ({ params, respond }) => {
    const p = (params ?? {}) as Record<string, unknown>;
    const sessionKey = str(p.sessionKey);
    const mode = p.mode === "cli" ? "cli" : p.mode === "agent" ? "agent" : null;
    if (!sessionKey || !mode) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.INVALID_REQUEST, "sessionKey and mode (agent|cli) are required"),
      );
      return;
    }
    const backend = p.backend === undefined ? undefined : normalizeCliChatBackend(p.backend);
    if (p.backend !== undefined && !backend) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.INVALID_REQUEST, `Unknown CLI: ${String(p.backend)}`),
      );
      return;
    }
    let cwd: string | undefined;
    if (p.cwd !== undefined) {
      const r = resolveCliChatCwd(p.cwd);
      if (!r.cwd) {
        respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, r.error ?? "bad folder"));
        return;
      }
      cwd = r.cwd;
    }
    const model = str(p.model);
    // model: null / "" = back to this CLI's default (forget the saved pick).
    const clearModel = Boolean(backend) && (p.model === null || p.model === "");
    try {
      const { entry } = await upsertCliState(sessionKey, (prev) => {
        const models = { ...prev?.models, ...(backend && model ? { [backend]: model } : {}) };
        if (clearModel && backend) delete models[backend];
        return {
          ...prev,
          mode,
          ...(backend ? { backend } : {}),
          ...(cwd ? { cwd } : {}),
          models,
          updatedAt: Date.now(),
        };
      });
      respond(true, { state: entry.cliChat });
    } catch (err) {
      respond(false, undefined, errorShape(ErrorCodes.UNAVAILABLE, String(err)));
    }
  },
};

/** `${backend}:${cliSessionId}` → chat thread, for every CLI turn running now. */
export function activeCliChatSessions(): Map<string, string> {
  const out = new Map<string, string>();
  for (const [sessionKey, t] of activeTurns)
    if (t.resumeId) out.set(`${t.backend}:${t.resumeId}`, sessionKey);
  return out;
}

/** Test seam. */
export function __activeCliTurnsForTest(): Map<string, ActiveTurn> {
  return activeTurns;
}

// ── Message queue wiring (../chat-queue.ts) ────────────────────────────────
registerChatQueueBusyProbe((sessionKey) => activeTurns.has(sessionKey));
registerChatQueueAborter((sessionKey) => {
  const turn = activeTurns.get(sessionKey);
  if (!turn) return false;
  turn.handle.abort();
  return true;
});

registerChatQueueDispatcher("chat.cli.send", async (item) => {
  const base = chatQueueRuntime().requestOpts as
    | Parameters<GatewayRequestHandlers[string]>[0]
    | null;
  if (!base) return { ok: false, error: "gateway not ready" };
  const params: Record<string, unknown> = {
    ...item.params,
    sessionKey: item.sessionKey,
    message: item.message,
    idempotencyKey: item.id,
    ...(item.attachments?.length ? { attachments: item.attachments } : {}),
  };
  let ok = false;
  let error: string | undefined;
  await chatCliHandlers["chat.cli.send"]({
    ...base,
    params,
    req: { ...base.req, method: "chat.cli.send", params } as typeof base.req,
    respond: (accepted, _payload, err) => {
      ok = accepted;
      if (!accepted) error = (err as { message?: string } | undefined)?.message;
    },
  });
  return { ok, error };
});
