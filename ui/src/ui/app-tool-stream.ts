import { truncateText } from "./format";
import { sameChatSession } from "./user-input/store";

const TOOL_STREAM_LIMIT = 50;
const TOOL_STREAM_THROTTLE_MS = 80;
const TOOL_OUTPUT_CHAR_LIMIT = 120_000;

export type AgentEventPayload = {
  runId: string;
  seq: number;
  stream: string;
  ts: number;
  sessionKey?: string;
  data: Record<string, unknown>;
};

export type ToolStreamEntry = {
  toolCallId: string;
  runId: string;
  sessionKey?: string;
  name: string;
  args?: unknown;
  output?: string;
  startedAt: number;
  updatedAt: number;
  /** Set when the result arrived (elapsed = endedAt - startedAt). */
  endedAt?: number;
  isError?: boolean;
  message: Record<string, unknown>;
};

export type ToolStreamHost = {
  sessionKey: string;
  chatRunId: string | null;
  toolStreamById: Map<string, ToolStreamEntry>;
  toolStreamOrder: string[];
  chatToolMessages: Record<string, unknown>[];
  toolStreamSyncTimer: number | null;
};

function extractToolOutputText(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (typeof record.text === "string") return record.text;
  const content = record.content;
  if (!Array.isArray(content)) return null;
  const parts = content
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const entry = item as Record<string, unknown>;
      if (entry.type === "text" && typeof entry.text === "string") return entry.text;
      return null;
    })
    .filter((part): part is string => Boolean(part));
  if (parts.length === 0) return null;
  return parts.join("\n");
}

export function formatToolOutput(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  const contentText = extractToolOutputText(value);
  let text: string;
  if (typeof value === "string") {
    text = value;
  } else if (contentText) {
    text = contentText;
  } else {
    try {
      text = JSON.stringify(value, null, 2);
    } catch {
      text = String(value);
    }
  }
  const truncated = truncateText(text, TOOL_OUTPUT_CHAR_LIMIT);
  if (!truncated.truncated) return truncated.text;
  return `${truncated.text}\n\n… truncated (${truncated.total} chars, showing first ${truncated.text.length}).`;
}

function buildToolStreamMessage(entry: ToolStreamEntry): Record<string, unknown> {
  const content: Array<Record<string, unknown>> = [];
  content.push({
    type: "toolcall",
    name: entry.name,
    arguments: entry.args ?? {},
  });
  if (entry.output != null || entry.endedAt != null) {
    content.push({
      type: "toolresult",
      name: entry.name,
      text: entry.output ?? "",
    });
  }
  return {
    role: "assistant",
    toolCallId: entry.toolCallId,
    runId: entry.runId,
    content,
    timestamp: entry.startedAt,
    startedAt: entry.startedAt,
    ...(entry.endedAt != null ? { endedAt: entry.endedAt } : {}),
    ...(entry.isError ? { isError: true } : {}),
  };
}

function trimToolStream(host: ToolStreamHost) {
  if (host.toolStreamOrder.length <= TOOL_STREAM_LIMIT) return;
  const overflow = host.toolStreamOrder.length - TOOL_STREAM_LIMIT;
  const removed = host.toolStreamOrder.splice(0, overflow);
  for (const id of removed) host.toolStreamById.delete(id);
}

function syncToolStreamMessages(host: ToolStreamHost) {
  host.chatToolMessages = host.toolStreamOrder
    .map((id) => host.toolStreamById.get(id)?.message)
    .filter((msg): msg is Record<string, unknown> => Boolean(msg));
}

export function flushToolStreamSync(host: ToolStreamHost) {
  if (host.toolStreamSyncTimer != null) {
    clearTimeout(host.toolStreamSyncTimer);
    host.toolStreamSyncTimer = null;
  }
  syncToolStreamMessages(host);
}

export function scheduleToolStreamSync(host: ToolStreamHost, force = false) {
  if (force) {
    flushToolStreamSync(host);
    return;
  }
  if (host.toolStreamSyncTimer != null) return;
  host.toolStreamSyncTimer = window.setTimeout(
    () => flushToolStreamSync(host),
    TOOL_STREAM_THROTTLE_MS,
  );
}

export function resetToolStream(host: ToolStreamHost) {
  host.toolStreamById.clear();
  host.toolStreamOrder = [];
  host.chatToolMessages = [];
  flushToolStreamSync(host);
}

export type CompactionStatus = {
  active: boolean;
  startedAt: number | null;
  completedAt: number | null;
};

type CompactionHost = ToolStreamHost & {
  compactionStatus?: CompactionStatus | null;
  compactionClearTimer?: number | null;
};

const COMPACTION_TOAST_DURATION_MS = 5000;

export function handleCompactionEvent(host: CompactionHost, payload: AgentEventPayload) {
  const data = payload.data ?? {};
  const phase = typeof data.phase === "string" ? data.phase : "";

  // Clear any existing timer
  if (host.compactionClearTimer != null) {
    window.clearTimeout(host.compactionClearTimer);
    host.compactionClearTimer = null;
  }

  if (phase === "start") {
    host.compactionStatus = {
      active: true,
      startedAt: Date.now(),
      completedAt: null,
    };
  } else if (phase === "end") {
    host.compactionStatus = {
      active: false,
      startedAt: host.compactionStatus?.startedAt ?? null,
      completedAt: Date.now(),
    };
    // Auto-clear the toast after duration
    host.compactionClearTimer = window.setTimeout(() => {
      host.compactionStatus = null;
      host.compactionClearTimer = null;
    }, COMPACTION_TOAST_DURATION_MS);
  }
}

export function handleAgentEvent(host: ToolStreamHost, payload?: AgentEventPayload) {
  if (!payload) return;

  // Handle compaction events
  if (payload.stream === "compaction") {
    handleCompactionEvent(host as CompactionHost, payload);
    return;
  }

  // Loop guard stopped a repeating run: show a small notice card in the live tool stream.
  if (payload.stream === "loop-guard") {
    const d = payload.data ?? {};
    if (d.phase !== "force-final" && d.phase !== "cycle") return;
    if (!host.chatRunId || payload.runId !== host.chatRunId) return;
    const now = Date.now();
    const id = `loop-guard-${payload.runId}-${String(d.phase)}`;
    if (host.toolStreamById.has(id)) return;
    const message =
      typeof d.message === "string" && d.message
        ? d.message
        : "Stopped repeating searches — answering with what it found.";
    const entry: ToolStreamEntry = {
      toolCallId: id,
      runId: payload.runId,
      sessionKey: typeof payload.sessionKey === "string" ? payload.sessionKey : undefined,
      name: "loop-guard",
      args: undefined,
      output: message,
      startedAt: now,
      updatedAt: now,
      endedAt: now,
      message: {},
    };
    entry.message = buildToolStreamMessage(entry);
    host.toolStreamById.set(id, entry);
    host.toolStreamOrder.push(id);
    trimToolStream(host);
    scheduleToolStreamSync(host, true);
    return;
  }

  // "tool" = full events (verbose sessions); "tool_status" = the name-only
  // start/result ping every session gets, so each call still shows up live.
  if (payload.stream !== "tool" && payload.stream !== "tool_status") return;
  const statusOnly = payload.stream === "tool_status";
  const sessionKey =
    typeof payload.sessionKey === "string" ? payload.sessionKey : undefined;
  // Alias-aware: CLI brains' events carry the canonical "agent:<id>:<rest>"
  // key while the chat may hold the short alias ("main", "webchat-x").
  if (sessionKey && !sameChatSession(sessionKey, host.sessionKey)) return;
  // Fallback: only accept session-less events for the active run.
  if (!sessionKey && host.chatRunId && payload.runId !== host.chatRunId) return;
  if (host.chatRunId && payload.runId !== host.chatRunId) return;
  if (!host.chatRunId) return;

  const data = payload.data ?? {};
  const toolCallId = typeof data.toolCallId === "string" ? data.toolCallId : "";
  if (!toolCallId) return;
  const name = typeof data.name === "string" ? data.name : "tool";
  const phase = typeof data.phase === "string" ? data.phase : "";
  const args = phase === "start" && !statusOnly ? data.args : undefined;
  const output = statusOnly
    ? undefined
    : phase === "update"
      ? formatToolOutput(data.partialResult)
      : phase === "result"
        ? formatToolOutput(data.result)
        : undefined;

  const now = Date.now();
  let entry = host.toolStreamById.get(toolCallId);
  if (!entry) {
    entry = {
      toolCallId,
      runId: payload.runId,
      sessionKey,
      name,
      args,
      output,
      startedAt: typeof payload.ts === "number" ? payload.ts : now,
      updatedAt: now,
      message: {},
    };
    host.toolStreamById.set(toolCallId, entry);
    host.toolStreamOrder.push(toolCallId);
  } else {
    entry.name = name;
    if (args !== undefined) entry.args = args;
    if (output !== undefined) entry.output = output;
    entry.updatedAt = now;
  }
  if (phase === "result") {
    entry.endedAt = typeof payload.ts === "number" ? payload.ts : now;
    if (data.isError === true) entry.isError = true;
  }

  entry.message = buildToolStreamMessage(entry);
  trimToolStream(host);
  scheduleToolStreamSync(host, phase === "result");
}

/**
 * Re-open a chat mid-turn: rebuild its tool stream from the per-session live
 * store (chat/live-turns.ts). Tools already persisted in the transcript are
 * skipped by the caller, so nothing renders twice.
 */
export function seedToolStream(
  host: ToolStreamHost,
  runId: string,
  sessionKey: string,
  tools: Array<{ toolCallId: string; name: string; args?: unknown; output?: string; startedAt: number; endedAt?: number; isError?: boolean }>,
) {
  host.toolStreamById.clear();
  host.toolStreamOrder = [];
  for (const t of tools) {
    const entry: ToolStreamEntry = {
      toolCallId: t.toolCallId,
      runId,
      sessionKey,
      name: t.name,
      args: t.args,
      output: t.output,
      startedAt: t.startedAt,
      updatedAt: t.endedAt ?? t.startedAt,
      ...(t.endedAt != null ? { endedAt: t.endedAt } : {}),
      ...(t.isError ? { isError: true } : {}),
      message: {},
    };
    entry.message = buildToolStreamMessage(entry);
    host.toolStreamById.set(t.toolCallId, entry);
    host.toolStreamOrder.push(t.toolCallId);
  }
  trimToolStream(host);
  flushToolStreamSync(host);
}
