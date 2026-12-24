/**
 * In-flight chat turns, per session (chat.turn.snapshot).
 *
 * The transcript only gets a message once it is complete, so a chat opened
 * mid-turn (after a session switch, a reload, in a second tab or on mobile)
 * used to show nothing of the running turn until it ended. The agent event
 * handler (server-chat.ts) feeds this registry with what it already sees —
 * lifecycle start/end, the streamed assistant text and every tool start/result —
 * and chat.turn.snapshot hands it to a client that is (re)opening the chat, so
 * it can paint the partial turn at once and keep streaming from there.
 *
 * Bounded: one entry per running session, at most MAX_TOOLS tools each, text
 * capped, and entries untouched for STALE_MS are dropped on read.
 */

export type LiveTurnTool = {
  toolCallId: string;
  name: string;
  startedAt: number;
  endedAt?: number;
  isError?: boolean;
};

export type LiveTurnSnapshot = {
  sessionKey: string;
  /** The id chat events for this turn carry (clientRunId for chat.send turns). */
  runId: string;
  /** The agent run id (tool events carry this one). */
  agentRunId: string;
  startedAt: number;
  updatedAt: number;
  /** Assistant text streamed so far in this turn (cumulative, like chat deltas). */
  text: string;
  tools: LiveTurnTool[];
};

const MAX_TOOLS = 50;
const MAX_TEXT = 200_000;
export const LIVE_TURN_STALE_MS = 30 * 60_000;

type Entry = LiveTurnSnapshot & { toolIndex: Map<string, LiveTurnTool> };

const bySession = new Map<string, Entry>();
/** When each session's last turn ended (bounded): a chat.send controller that
 *  started before it belongs to that finished turn (its dispatch promise
 *  settles a moment after the final), so it must not read as "running". */
const lastEndedAt = new Map<string, number>();
const MAX_ENDED = 500;

function noteEnded(sessionKey: string, ts: number): void {
  lastEndedAt.delete(sessionKey);
  lastEndedAt.set(sessionKey, ts);
  if (lastEndedAt.size > MAX_ENDED) {
    const oldest = lastEndedAt.keys().next().value;
    if (oldest !== undefined) lastEndedAt.delete(oldest);
  }
}

/** Did a turn of this session end at/after `startedAtMs`? (alias-aware) */
export function turnEndedSince(sessionKey: string, startedAtMs: number): boolean {
  for (const [k, at] of lastEndedAt) {
    if (at >= startedAtMs && sameLiveSession(k, sessionKey)) return true;
  }
  return false;
}

function entryFor(sessionKey: string, runId: string, agentRunId: string, ts: number): Entry {
  const hit = bySession.get(sessionKey);
  if (hit && hit.agentRunId === agentRunId) return hit;
  const fresh: Entry = {
    sessionKey,
    runId,
    agentRunId,
    startedAt: ts,
    updatedAt: ts,
    text: "",
    tools: [],
    toolIndex: new Map(),
  };
  bySession.set(sessionKey, fresh);
  return fresh;
}

export type LiveTurnEvent = {
  sessionKey: string;
  /** Chat-facing run id (clientRunId). */
  runId: string;
  agentRunId: string;
  stream: string;
  ts?: number;
  data?: Record<string, unknown>;
};

/** Feed one agent event (called by the gateway's agent event handler). */
export function noteLiveTurnEvent(evt: LiveTurnEvent): void {
  if (!evt.sessionKey) return;
  const ts = typeof evt.ts === "number" ? evt.ts : Date.now();
  const data = evt.data ?? {};
  const phase = typeof data.phase === "string" ? data.phase : "";
  if (evt.stream === "lifecycle") {
    if (phase === "start") {
      entryFor(evt.sessionKey, evt.runId, evt.agentRunId, ts);
    } else if (phase === "end" || phase === "error") {
      const hit = bySession.get(evt.sessionKey);
      if (hit && hit.agentRunId === evt.agentRunId) {
        bySession.delete(evt.sessionKey);
        noteEnded(evt.sessionKey, ts);
      }
    }
    return;
  }
  if (evt.stream === "assistant") {
    if (typeof data.text !== "string") return;
    const e = entryFor(evt.sessionKey, evt.runId, evt.agentRunId, ts);
    e.text = data.text.length > MAX_TEXT ? data.text.slice(-MAX_TEXT) : data.text;
    e.updatedAt = ts;
    return;
  }
  if (evt.stream === "tool" || evt.stream === "tool_status") {
    const id = typeof data.toolCallId === "string" ? data.toolCallId : "";
    if (!id || (phase !== "start" && phase !== "result" && phase !== "update")) return;
    const e = entryFor(evt.sessionKey, evt.runId, evt.agentRunId, ts);
    let tool = e.toolIndex.get(id);
    if (!tool) {
      tool = {
        toolCallId: id,
        name: typeof data.name === "string" ? data.name : "tool",
        startedAt: ts,
      };
      e.toolIndex.set(id, tool);
      e.tools.push(tool);
      while (e.tools.length > MAX_TOOLS) {
        const dropped = e.tools.shift();
        if (dropped) e.toolIndex.delete(dropped.toolCallId);
      }
    }
    if (phase === "result") {
      tool.endedAt = ts;
      if (data.isError === true) tool.isError = true;
    }
    e.updatedAt = ts;
  }
}

/** A chat turn ended through another path (abort, chat final without lifecycle). */
export function clearLiveTurn(sessionKey: string, runId?: string): void {
  const hit = bySession.get(sessionKey);
  if (!hit) return;
  if (runId && hit.runId !== runId && hit.agentRunId !== runId) return;
  bySession.delete(sessionKey);
}

function publicCopy(e: Entry): LiveTurnSnapshot {
  return {
    sessionKey: e.sessionKey,
    runId: e.runId,
    agentRunId: e.agentRunId,
    startedAt: e.startedAt,
    updatedAt: e.updatedAt,
    text: e.text,
    tools: e.tools.map((t) => ({ ...t })),
  };
}

function dropStale(now: number): void {
  for (const [key, e] of bySession) {
    if (now - e.updatedAt > LIVE_TURN_STALE_MS) bySession.delete(key);
  }
}

/** Alias-aware match: "main" ≡ "agent:main:main", "webchat-x" ≡ "agent:main:webchat-x". */
function restOf(key: string): { agentId?: string; rest: string } {
  const m = /^agent:([^:]+):(.+)$/.exec(key);
  return m ? { agentId: m[1], rest: m[2] } : { rest: key };
}

export function sameLiveSession(a: string, b: string): boolean {
  if (a === b) return true;
  const x = restOf(a);
  const y = restOf(b);
  if (x.rest !== y.rest) return false;
  return !x.agentId || !y.agentId || x.agentId === y.agentId;
}

export function getLiveTurn(sessionKey: string, now = Date.now()): LiveTurnSnapshot | null {
  dropStale(now);
  const exact = bySession.get(sessionKey);
  if (exact) return publicCopy(exact);
  for (const e of bySession.values()) {
    if (sameLiveSession(e.sessionKey, sessionKey)) return publicCopy(e);
  }
  return null;
}

export function listLiveTurns(now = Date.now()): LiveTurnSnapshot[] {
  dropStale(now);
  return [...bySession.values()].map(publicCopy);
}

/** Tests only. */
export function resetLiveTurnsForTest(): void {
  bySession.clear();
  lastEndedAt.clear();
}
