/**
 * Per-session live turn store — what is in flight in EVERY chat, not only the
 * one on screen.
 *
 * Root cause this fixes: the chat controllers drop `chat` / `agent` events for
 * any session other than the open one (controllers/chat.ts handleChatEvent,
 * app-tool-stream.ts handleAgentEvent), and switching sessions wipes the
 * open chat's chatRunId / chatStream / tool stream. The history cache only
 * holds transcript rows, and the transcript only gets a message once it is
 * complete — so coming back to a chat mid-turn showed nothing of the running
 * turn (and no new tool rows, since tool events need chatRunId) until it ended.
 *
 * This module is fed every chat/agent event for every session (app-gateway +
 * webchat subscribe it), keeps the partial assistant text and tool calls per
 * session, and lets a surface re-open a chat with the turn exactly where it is.
 * On a reload / second tab / mobile, `seedLiveTurn` takes the gateway's
 * chat.turn.snapshot instead. It also answers "is this session working?" for
 * the sessions list.
 */
import { sameChatSession } from "../user-input/store";

export type LiveTool = {
  toolCallId: string;
  name: string;
  args?: unknown;
  output?: string;
  startedAt: number;
  endedAt?: number;
  isError?: boolean;
};

export type LiveTurn = {
  sessionKey: string;
  /** Chat-event run id (what chatRunId holds). */
  runId: string;
  /** Agent run id seen on tool events (may differ from runId for chat.send). */
  agentRunIds: string[];
  text: string;
  /** When the streamed text last grew (nav "typing…" vs "working…"). */
  textAt?: number;
  /** Text of the last delta seen (detects new text even when it is shorter). */
  lastDelta?: string;
  startedAt: number;
  updatedAt: number;
  tools: LiveTool[];
  /** CLI-mode turn extras (chat.cli.send deltas). */
  cliTools?: unknown;
  cliBackend?: string;
};

const MAX_TOOLS = 50;
/** Silence after which a turn whose terminal event was lost stops counting. */
export const LIVE_TURN_IDLE_MS = 10 * 60_000;
/** An accepted-but-silent turn from chat.turn.snapshot must be confirmed by a real event by then. */
export const PENDING_TURN_TTL_MS = 45_000;
/** Recent finals per session: a snapshot taken around a final can't revive the turn. */
const lastFinalAt = new Map<string, number>();

const turns = new Map<string, LiveTurn>();
// Read-only handle for e2e / support diagnostics (window.__ibLiveTurns.turns).
if (typeof globalThis !== "undefined") (globalThis as { __ibLiveTurns?: unknown }).__ibLiveTurns = { turns };
const listeners = new Set<() => void>();
let notifyQueued = false;

function notify(): void {
  if (notifyQueued) return;
  notifyQueued = true;
  queueMicrotask(() => {
    notifyQueued = false;
    for (const fn of listeners) {
      try {
        fn();
      } catch {
        /* a listener must never break the store */
      }
    }
  });
}

/** Re-render hook (sessions list "working…" dots). Returns an unsubscribe. */
export function subscribeLiveTurns(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function keyOf(sessionKey: string): string | undefined {
  if (turns.has(sessionKey)) return sessionKey;
  for (const k of turns.keys()) if (sameChatSession(k, sessionKey)) return k;
  return undefined;
}

export function getLiveTurn(sessionKey: string | null | undefined, now = Date.now()): LiveTurn | undefined {
  if (!sessionKey) return undefined;
  const k = keyOf(sessionKey);
  if (!k) return undefined;
  const t = turns.get(k)!;
  const ttl = t.runId.startsWith("pending:") ? PENDING_TURN_TTL_MS : LIVE_TURN_IDLE_MS;
  if (now - t.updatedAt > ttl) {
    turns.delete(k);
    return undefined;
  }
  return t;
}

export function isSessionWorking(sessionKey: string | null | undefined, now = Date.now()): boolean {
  return Boolean(getLiveTurn(sessionKey, now));
}

export function workingSessionKeys(now = Date.now()): string[] {
  return [...turns.keys()].filter((k) => getLiveTurn(k, now));
}

function upsert(sessionKey: string, runId: string, ts: number): LiveTurn {
  const k = keyOf(sessionKey);
  const hit = k ? turns.get(k) : undefined;
  if (hit && (hit.runId === runId || hit.agentRunIds.includes(runId))) return hit;
  if (hit && k) turns.delete(k);
  const fresh: LiveTurn = {
    sessionKey,
    runId,
    agentRunIds: [],
    text: "",
    startedAt: ts,
    updatedAt: ts,
    tools: [],
  };
  turns.set(sessionKey, fresh);
  return fresh;
}

export function clearLiveTurn(sessionKey: string, runId?: string): void {
  const k = keyOf(sessionKey);
  if (!k) return;
  const t = turns.get(k)!;
  if (runId && t.runId !== runId && !t.agentRunIds.includes(runId)) return;
  turns.delete(k);
  notify();
}

type ChatEvt = {
  runId?: string;
  sessionKey?: string;
  state?: string;
  message?: unknown;
};

function deltaText(message: unknown): string | null {
  if (!message || typeof message !== "object") return null;
  const m = message as { content?: unknown; text?: unknown };
  if (typeof m.text === "string") return m.text;
  if (typeof m.content === "string") return m.content;
  if (!Array.isArray(m.content)) return null;
  const parts = m.content
    .map((p) => (p && typeof p === "object" && (p as { type?: unknown }).type === "text" ? (p as { text?: unknown }).text : null))
    .filter((v): v is string => typeof v === "string");
  return parts.length ? parts.join("\n") : null;
}

/** Feed one `chat` event (any session). */
export function ingestChatEvent(payload: unknown, now = Date.now()): void {
  const p = payload as ChatEvt | undefined;
  if (!p?.sessionKey || !p.runId) return;
  if (p.state === "delta") {
    const t = upsert(p.sessionKey, p.runId, now);
    const text = deltaText(p.message);
    // Any new streamed text (also the shorter start of the next assistant
    // message after a tool) means the agent is typing right now.
    if (typeof text === "string" && text !== t.lastDelta) {
      t.textAt = now;
      t.lastDelta = text;
    }
    if (typeof text === "string" && (!t.text || text.length >= t.text.length)) t.text = text;
    const msg = p.message as { cliTools?: unknown; cli?: { backend?: unknown } } | undefined;
    if (msg?.cliTools) t.cliTools = msg.cliTools;
    if (typeof msg?.cli?.backend === "string") t.cliBackend = msg.cli.backend;
    t.updatedAt = now;
    notify();
    return;
  }
  if (p.state === "final" || p.state === "error" || p.state === "aborted") {
    lastFinalAt.set(p.sessionKey, now);
    if (lastFinalAt.size > 200) lastFinalAt.delete(lastFinalAt.keys().next().value!);
    clearLiveTurn(p.sessionKey, p.runId);
    // A placeholder from a snapshot taken mid-final goes too.
    const k = keyOf(p.sessionKey);
    if (k && turns.get(k)!.runId.startsWith("pending:")) clearLiveTurn(k);
  }
}

type AgentEvt = {
  runId?: string;
  sessionKey?: string;
  stream?: string;
  ts?: number;
  data?: Record<string, unknown>;
};

/** Feed one `agent` event (any session). Tool rows + lifecycle. */
export function ingestAgentEvent(
  payload: unknown,
  formatOutput: (v: unknown) => string | null = () => null,
  now = Date.now(),
): void {
  const p = payload as AgentEvt | undefined;
  if (!p?.sessionKey || !p.runId) return;
  const data = p.data ?? {};
  const phase = typeof data.phase === "string" ? data.phase : "";
  const ts = typeof p.ts === "number" ? p.ts : now;
  if (p.stream === "lifecycle") {
    if (phase === "start") {
      // A sub-run (memory flush) must not replace the user's running turn.
      const existing = getLiveTurn(p.sessionKey, now);
      if (!existing) {
        const t = upsert(p.sessionKey, p.runId, ts);
        if (!t.agentRunIds.includes(p.runId)) t.agentRunIds.push(p.runId);
        notify();
      }
    } else if (phase === "end" || phase === "error") {
      const k = keyOf(p.sessionKey);
      const t = k ? turns.get(k) : undefined;
      // Only the run that owns the turn ends it; the chat final usually follows.
      if (t && (t.runId === p.runId || (t.agentRunIds[0] === p.runId && t.agentRunIds.length === 1))) {
        turns.delete(k!);
        notify();
      }
    }
    return;
  }
  if (p.stream !== "tool" && p.stream !== "tool_status") return;
  const id = typeof data.toolCallId === "string" ? data.toolCallId : "";
  if (!id) return;
  const existing = getLiveTurn(p.sessionKey, now);
  const t = existing ?? upsert(p.sessionKey, p.runId, ts);
  if (!t.agentRunIds.includes(p.runId) && t.runId !== p.runId) t.agentRunIds.push(p.runId);
  let tool = t.tools.find((x) => x.toolCallId === id);
  if (!tool) {
    tool = { toolCallId: id, name: typeof data.name === "string" ? data.name : "tool", startedAt: ts };
    t.tools.push(tool);
    if (t.tools.length > MAX_TOOLS) t.tools.splice(0, t.tools.length - MAX_TOOLS);
  } else if (typeof data.name === "string") {
    tool.name = data.name;
  }
  const full = p.stream === "tool";
  if (full && phase === "start" && data.args !== undefined) tool.args = data.args;
  if (full && phase === "update") tool.output = formatOutput(data.partialResult) ?? tool.output;
  if (full && phase === "result") tool.output = formatOutput(data.result) ?? tool.output;
  if (phase === "result") {
    tool.endedAt = ts;
    if (data.isError === true) tool.isError = true;
  }
  t.updatedAt = now;
  notify();
}

export type TurnSnapshot = {
  runId: string;
  agentRunId?: string;
  startedAt: number;
  updatedAt?: number;
  text?: string;
  tools?: Array<{ toolCallId: string; name: string; startedAt: number; endedAt?: number; isError?: boolean }>;
};

/**
 * Seed from the gateway's chat.turn.snapshot (reload / second tab / mobile).
 * Live data this tab already has wins: text only grows, tools merge by id.
 */
export function seedLiveTurn(sessionKey: string, snap: TurnSnapshot | null | undefined, now = Date.now()): LiveTurn | undefined {
  if (!snap?.runId) return getLiveTurn(sessionKey, now);
  const t = upsert(sessionKey, snap.runId, snap.startedAt ?? now);
  if (snap.agentRunId && !t.agentRunIds.includes(snap.agentRunId)) t.agentRunIds.push(snap.agentRunId);
  t.startedAt = Math.min(t.startedAt, snap.startedAt ?? t.startedAt);
  if (typeof snap.text === "string" && snap.text.length > t.text.length) t.text = snap.text;
  for (const s of snap.tools ?? []) {
    const have = t.tools.find((x) => x.toolCallId === s.toolCallId);
    if (have) {
      if (s.endedAt && !have.endedAt) have.endedAt = s.endedAt;
      if (s.isError) have.isError = true;
    } else {
      t.tools.push({ ...s });
    }
  }
  t.tools.sort((a, b) => a.startedAt - b.startedAt);
  t.updatedAt = Math.max(t.updatedAt, snap.updatedAt ?? now, now);
  notify();
  return t;
}

/** Seed the "working" set from chat.turn.snapshot {} (sessions list after a reload). */
export function seedWorkingSessions(snaps: TurnSnapshot[] | undefined, running: string[] | undefined, now = Date.now()): void {
  for (const s of snaps ?? []) {
    const key = (s as { sessionKey?: string }).sessionKey;
    if (key) seedLiveTurn(key, s, now);
  }
  for (const key of running ?? []) {
    const finalAt = [...lastFinalAt].find(([k]) => sameChatSession(k, key))?.[1];
    if (finalAt && now - finalAt < 15_000) continue;
    if (!getLiveTurn(key, now)) upsert(key, `pending:${key}`, now);
  }
  notify();
}

/**
 * Tool call ids already persisted in the transcript. A chat re-opened mid-turn
 * gets the turn's finished steps from chat.history AND from the live store;
 * the live rows for those ids are dropped so nothing shows twice.
 */
export function persistedToolCallIds(messages: unknown[]): Set<string> {
  const ids = new Set<string>();
  for (const m of messages ?? []) {
    if (!m || typeof m !== "object") continue;
    const r = m as Record<string, unknown>;
    for (const k of ["toolCallId", "tool_call_id", "toolUseId"]) {
      if (typeof r[k] === "string") ids.add(r[k] as string);
    }
    if (Array.isArray(r.content)) {
      for (const b of r.content) {
        if (!b || typeof b !== "object") continue;
        const blk = b as Record<string, unknown>;
        const type = String(blk.type ?? "").toLowerCase();
        if (type === "toolcall" || type === "tool_use" || type === "tooluse" || type === "toolresult" || type === "tool_result") {
          for (const k of ["id", "toolCallId", "tool_use_id", "toolUseId"]) {
            if (typeof blk[k] === "string") ids.add(blk[k] as string);
          }
        }
      }
    }
  }
  return ids;
}

/** Tests only. */
export function resetLiveTurnsForTest(): void {
  turns.clear();
  lastFinalAt.clear();
  listeners.clear();
}

function textOf(m: Record<string, unknown>): string {
  if (typeof m._extractedText === "string") return m._extractedText;
  return deltaText(m) ?? "";
}

/**
 * The gateway streams text per assistant message. A chat re-opened mid-turn
 * may already have the message whose text is still in the live buffer (it
 * ended, a tool is now running): then the buffer must not render twice.
 */
export function streamAlreadyPersisted(messages: unknown[], stream: string | null | undefined): boolean {
  const s = (stream ?? "").trim();
  if (!s) return false;
  const list = messages ?? [];
  for (let i = list.length - 1, seen = 0; i >= 0 && seen < 40; i--, seen++) {
    const m = list[i] as Record<string, unknown> | undefined;
    if (!m || typeof m !== "object") continue;
    const role = String(m.role ?? "").toLowerCase();
    if (role === "user") return false;
    if (role === "assistant" && textOf(m).trim() === s) return true;
  }
  return false;
}

/** Live tool rows minus the ones the transcript already shows. */
export function unpersistedToolMessages<T>(messages: unknown[], live: T[]): T[] {
  if (!live.length) return live;
  const tail = (messages ?? []).slice(-120);
  const done = persistedToolCallIds(tail);
  if (!done.size) return live;
  return live.filter((m) => {
    const id = (m as { toolCallId?: unknown } | null)?.toolCallId;
    return typeof id !== "string" || !done.has(id);
  });
}

/**
 * The turn that just finished ended on a provider error (the embedded runner
 * ends with a normal final + an assistant row carrying `errorMessage`).
 * Returns that row when it is the newest one after the last user message.
 */
export function erroredTailMessage(messages: unknown[]): Record<string, unknown> | null {
  const list = messages ?? [];
  for (let i = list.length - 1, seen = 0; i >= 0 && seen < 12; i--, seen++) {
    const m = list[i] as Record<string, unknown> | undefined;
    if (!m || typeof m !== "object") continue;
    const role = String(m.role ?? "").toLowerCase();
    if (role === "user") return null;
    if (role === "assistant") {
      const err = typeof m.errorMessage === "string" ? m.errorMessage.trim() : "";
      return err || m.stopReason === "error" ? m : null;
    }
  }
  return null;
}
