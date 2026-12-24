/**
 * Conversation hand-off — give a brain that is new to a thread the thread.
 *
 * One chat session can be answered by different brains over its life: the
 * built-in agent, the chat's CLI mode (Claude Code → Codex → OpenCode →
 * Gemini → Grok), a subscription CLI provider (claude-cli/…) and voice calls.
 * Each CLI keeps its OWN conversation (resumed by id), so a CLI that has never
 * answered this thread starts blank, and one resuming its old conversation
 * misses whatever the other brains said since. Both lose context.
 *
 * This module turns the session's persisted transcript (the JSONL every
 * surface already appends to) into one prompt preamble:
 *   - first turn of a brain on the thread → the whole conversation, within a
 *     token budget: the most recent turns verbatim, older ones condensed to a
 *     line each, the oldest dropped with a count;
 *   - a brain resuming its own conversation → only the turns since it last
 *     answered (what the other brains said), or nothing.
 * plus the thread's working context (kanban tasks of the agent and their
 * projects, people linked to those projects, the agent's memory file).
 *
 * Stateless: "since it last answered" is read from the transcript itself
 * (assistant lines carry their origin), so it survives restarts.
 *
 * Pure parsing / formatting is exported for tests; the context readers are
 * injectable and best-effort (a missing store never blocks a turn).
 */

import fs from "node:fs";

export type HandoffTurn = {
  role: "user" | "assistant";
  text: string;
  /** ms since epoch (0 when unknown). */
  ts: number;
  /**
   * Who produced an assistant line: `chat-cli/<backend>` (chat CLI mode),
   * `<provider>` for CLI-provider / agent runs (e.g. `claude-cli`,
   * `anthropic`), `voice` for voice mirror lines. Empty for user lines.
   */
  origin: string;
};

/** ≈ tokens for budgeting (no tokenizer needed for a soft budget). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** Default budget for an injected hand-off (tokens). */
export const DEFAULT_HANDOFF_BUDGET_TOKENS = 6000;
/** Share of the budget the most recent turns get verbatim. */
const RECENT_SHARE = 0.75;
/** One verbatim message is clipped to this many chars. */
const MAX_VERBATIM_CHARS = 4000;
/** One condensed older turn. */
const CONDENSED_CHARS = 180;
/** Read at most this much of a transcript's tail. */
const MAX_TRANSCRIPT_BYTES = 2_000_000;

/** The model-facing note voice turns put in front of the caller's words. */
const VOICE_NOTE_PREFIX = /^\[Live voice call[^\]\n]*\]\s*\n?/;
/** A hand-off preamble this module wrote (never re-injected as conversation). */
const HANDOFF_MARK = "[Conversation hand-off";

function messageText(message: Record<string, unknown>): string {
  const c = message.content;
  if (typeof c === "string") return c;
  if (!Array.isArray(c)) return typeof message.text === "string" ? message.text : "";
  return c
    .map((p) => {
      if (!p || typeof p !== "object" || (p as { type?: unknown }).type !== "text") return "";
      const t = (p as { text?: unknown }).text;
      return typeof t === "string" ? t : "";
    })
    .filter(Boolean)
    .join("\n");
}

function originOf(message: Record<string, unknown>): string {
  const cli = message.cli as { backend?: unknown } | undefined;
  if (cli && typeof cli.backend === "string" && cli.backend) return `chat-cli/${cli.backend}`;
  if (typeof message.voiceOrigin === "string" && message.voiceOrigin) return message.voiceOrigin;
  if (message.source === "voice") return "voice";
  if (typeof message.provider === "string" && message.provider) return message.provider;
  return "agent";
}

/** Strip a hand-off preamble a user line may carry (the brain saw it; the thread didn't say it). */
export function stripHandoffPreamble(text: string): string {
  if (!text.startsWith(HANDOFF_MARK)) return text;
  const at = text.indexOf("\n[New message]\n");
  return at >= 0 ? text.slice(at + "\n[New message]\n".length) : text;
}

/** Transcript JSONL text → user/assistant text turns, oldest first. */
export function parseTranscriptTurns(raw: string): HandoffTurn[] {
  const out: HandoffTurn[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim().startsWith("{")) continue;
    let rec: { type?: string; timestamp?: unknown; message?: Record<string, unknown> };
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    const m = rec?.message;
    if (rec?.type !== "message" || !m) continue;
    const role = m.role;
    if (role !== "user" && role !== "assistant") continue;
    let text = messageText(m).trim();
    if (role === "user") text = stripHandoffPreamble(text.replace(VOICE_NOTE_PREFIX, "")).trim();
    if (!text) continue;
    const tsRaw = typeof m.timestamp === "number" ? m.timestamp : rec.timestamp;
    const ts =
      typeof tsRaw === "number" ? tsRaw : typeof tsRaw === "string" ? Date.parse(tsRaw) || 0 : 0;
    out.push({ role, text, ts, origin: role === "assistant" ? originOf(m) : "" });
  }
  return out;
}

/** The transcript file's turns ([] when it does not exist). */
export function readTranscriptTurns(transcriptPath: string): HandoffTurn[] {
  try {
    const st = fs.statSync(transcriptPath);
    const len = Math.min(st.size, MAX_TRANSCRIPT_BYTES);
    const fd = fs.openSync(transcriptPath, "r");
    try {
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, st.size - len);
      // A cut first line is not JSON and is skipped by the parser.
      return parseTranscriptTurns(buf.toString("utf-8"));
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return [];
  }
}

/**
 * The turns a brain has not seen. `resuming` = it continues its own earlier
 * conversation on this thread: only turns after its last answer. Otherwise
 * (new to the thread) every turn.
 */
export function unseenTurns(
  turns: HandoffTurn[],
  opts: { resuming: boolean; isOwnOrigin: (origin: string) => boolean },
): HandoffTurn[] {
  if (!opts.resuming) return turns;
  for (let i = turns.length - 1; i >= 0; i--) {
    const t = turns[i];
    if (t.role === "assistant" && opts.isOwnOrigin(t.origin)) return turns.slice(i + 1);
  }
  // Resuming but it never answered in this transcript (e.g. a bound session):
  // nothing reliable to diff against — give it the conversation.
  return turns;
}

function speaker(t: HandoffTurn): string {
  return t.role === "user" ? "User" : "Assistant";
}

function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/**
 * Budgeted transcript block: newest turns verbatim (up to RECENT_SHARE of the
 * budget), older turns one condensed line each (the rest), oldest dropped
 * with a count. Returns "" for no turns.
 */
export function formatConversation(turns: HandoffTurn[], budgetTokens: number): string {
  if (!turns.length) return "";
  const recentBudget = Math.max(200, Math.floor(budgetTokens * RECENT_SHARE));
  const recent: string[] = [];
  let used = 0;
  let i = turns.length - 1;
  for (; i >= 0; i--) {
    const t = turns[i];
    const body =
      t.text.length > MAX_VERBATIM_CHARS
        ? `${t.text.slice(0, MAX_VERBATIM_CHARS)}… [clipped]`
        : t.text;
    const block = `${speaker(t)}: ${body}`;
    const cost = estimateTokens(block);
    // Always keep the newest turn, even when it alone is over budget.
    if (recent.length > 0 && used + cost > recentBudget) break;
    recent.unshift(block);
    used += cost;
  }
  const condensed: string[] = [];
  let left = Math.max(0, budgetTokens - used);
  let j = i;
  for (; j >= 0; j--) {
    const line = `- ${speaker(turns[j])}: ${oneLine(turns[j].text, CONDENSED_CHARS)}`;
    const cost = estimateTokens(line);
    if (cost > left) break;
    condensed.unshift(line);
    left -= cost;
  }
  const dropped = j + 1;
  const parts: string[] = [];
  if (dropped > 0) parts.push(`(${dropped} earlier turn${dropped === 1 ? "" : "s"} not shown)`);
  if (condensed.length) parts.push(`Earlier (condensed):\n${condensed.join("\n")}`);
  parts.push(`Most recent turns:\n${recent.join("\n\n")}`);
  return parts.join("\n\n");
}

export type HandoffContextReaders = {
  /** Kanban/board lines for the agent (its open tasks and their projects). */
  board?: (agentId: string) => Promise<string> | string;
  /** People linked to the agent's active projects. */
  people?: (agentId: string) => Promise<string> | string;
  /** The agent's memory (MEMORY.md head). */
  memory?: (agentId: string) => Promise<string> | string;
};

export type BuildHandoffParams = {
  turns: HandoffTurn[];
  /** The brain continues its own earlier conversation on this thread. */
  resuming: boolean;
  /** Assistant lines this brain wrote (to find "since it last answered"). */
  isOwnOrigin: (origin: string) => boolean;
  /** Human name of the new brain, e.g. "Codex". */
  brainLabel?: string;
  agentId?: string;
  budgetTokens?: number;
  /** Include board / people / memory context (first turn of a brain only by default). */
  includeContext?: boolean;
  context?: HandoffContextReaders;
};

const CONTEXT_CHARS = 2400;
/** A context reader that takes longer is skipped: a hand-off never holds up a turn. */
export const CONTEXT_READ_TIMEOUT_MS = 1500;

async function safeRead(
  fn: ((agentId: string) => Promise<string> | string) | undefined,
  agentId: string,
): Promise<string> {
  if (!fn) return "";
  try {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<string>((resolve) => {
      timer = setTimeout(() => resolve(""), CONTEXT_READ_TIMEOUT_MS);
      timer.unref?.();
    });
    const v =
      (
        await Promise.race([Promise.resolve(fn(agentId)), timeout]).finally(() =>
          clearTimeout(timer),
        )
      )?.trim() ?? "";
    return v.length > CONTEXT_CHARS ? `${v.slice(0, CONTEXT_CHARS)}…` : v;
  } catch {
    return "";
  }
}

/**
 * The preamble for this brain's next prompt, or null when it has nothing to
 * catch up on. Put it in front of the new message with `withHandoff`.
 */
export async function buildConversationHandoff(p: BuildHandoffParams): Promise<string | null> {
  const unseen = unseenTurns(p.turns, { resuming: p.resuming, isOwnOrigin: p.isOwnOrigin });
  const includeContext = p.includeContext ?? !p.resuming;
  const agentId = p.agentId ?? "main";
  const [board, people, memory] = includeContext
    ? await Promise.all([
        safeRead(p.context?.board, agentId),
        safeRead(p.context?.people, agentId),
        safeRead(p.context?.memory, agentId),
      ])
    : ["", "", ""];
  if (!unseen.length && !board && !people && !memory) return null;
  const budget = p.budgetTokens ?? DEFAULT_HANDOFF_BUDGET_TOKENS;
  const ctxParts = [
    board ? `Board (kanban):\n${board}` : "",
    people ? `People:\n${people}` : "",
    memory ? `Agent memory (MEMORY.md, head):\n${memory}` : "",
  ].filter(Boolean);
  const ctxTokens = estimateTokens(ctxParts.join("\n\n"));
  const convo = formatConversation(unseen, Math.max(500, budget - ctxTokens));
  const who = p.brainLabel ? ` to ${p.brainLabel}` : "";
  const head = p.resuming
    ? `${HANDOFF_MARK}${who}] You are continuing this chat thread. Other assistants answered the turns below since your last reply; treat them as part of the conversation.`
    : `${HANDOFF_MARK}${who}] You are taking over an existing chat thread. Below is the conversation so far (and the working context) so you can continue it seamlessly. Do not repeat it back; just answer the new message with this context.`;
  return [
    head,
    ...(convo ? [`## Conversation so far\n${convo}`] : []),
    ...(ctxParts.length ? [`## Working context\n${ctxParts.join("\n\n")}`] : []),
  ].join("\n\n");
}

/** Hand-off preamble + the user's new message (the marker lets transcripts strip it). */
export function withHandoff(handoff: string | null | undefined, message: string): string {
  return handoff ? `${handoff}\n\n[New message]\n${message}` : message;
}

// ── default context readers (best effort, lazy) ───────────────────────────────

const OPEN_STATUSES = new Set(["in_progress", "todo", "review", "backlog", "in progress"]);

/** The agent's open kanban tasks (in-progress first) and their projects. */
export async function defaultBoardContext(agentId: string): Promise<string> {
  const { listTasks, getProject } = await import("../databases/kanban-store-ops.js");
  const mine = listTasks().filter((t) => {
    const a = `${t.assignee ?? ""} ${t.assignedAgent ?? ""}`.toLowerCase();
    return (
      a.split(/[\s,]+/).includes(agentId.toLowerCase()) &&
      OPEN_STATUSES.has(String(t.status).toLowerCase())
    );
  });
  if (!mine.length) return "";
  const rank = (s: string) => (s === "in_progress" ? 0 : s === "review" ? 1 : s === "todo" ? 2 : 3);
  mine.sort((a, b) => rank(String(a.status)) - rank(String(b.status)) || b.updatedAt - a.updatedAt);
  const projectNames = new Map<string, string>();
  const lines = mine.slice(0, 12).map((t) => {
    let proj = "";
    if (t.projectId) {
      if (!projectNames.has(t.projectId)) {
        const pr = getProject(t.projectId);
        projectNames.set(
          t.projectId,
          pr ? `${pr.name}${pr.projectDirectory ? ` (${pr.projectDirectory})` : ""}` : "",
        );
      }
      proj = projectNames.get(t.projectId) ?? "";
    }
    return `- [${t.status}] ${oneLine(t.title, 120)}${proj ? ` — project: ${proj}` : ""}${t.description ? ` — ${oneLine(t.description, 160)}` : ""}`;
  });
  return lines.join("\n");
}

/** People linked (My Network) to the projects of the agent's open tasks. */
export async function defaultPeopleContext(agentId: string): Promise<string> {
  const [{ listTasks }, { linkedPeopleContext }] = await Promise.all([
    import("../databases/kanban-store-ops.js"),
    import("../network/links.js"),
  ]);
  const ids = new Set<string>();
  for (const t of listTasks()) {
    const a = `${t.assignee ?? ""} ${t.assignedAgent ?? ""}`.toLowerCase();
    if (
      t.projectId &&
      a.split(/[\s,]+/).includes(agentId.toLowerCase()) &&
      OPEN_STATUSES.has(String(t.status).toLowerCase())
    )
      ids.add(t.projectId);
  }
  const blocks: string[] = [];
  for (const id of [...ids].slice(0, 4)) {
    const text = await linkedPeopleContext("project", id);
    if (text) blocks.push(text);
  }
  return blocks.join("\n");
}

/** Head of the agent workspace's MEMORY.md. */
export async function defaultMemoryContext(agentId: string): Promise<string> {
  const [{ loadConfig }, { resolveAgentWorkspaceDir }, path] = await Promise.all([
    import("../config/config.js"),
    import("../agents/agent-scope.js"),
    import("node:path"),
  ]);
  const dir = resolveAgentWorkspaceDir(loadConfig(), agentId);
  for (const name of ["MEMORY.md", "memory.md"]) {
    try {
      return fs.readFileSync(path.join(dir, name), "utf-8").slice(0, CONTEXT_CHARS);
    } catch {
      /* next */
    }
  }
  return "";
}

export const DEFAULT_HANDOFF_CONTEXT: HandoffContextReaders = {
  board: defaultBoardContext,
  people: defaultPeopleContext,
  memory: defaultMemoryContext,
};

/** `agent:<id>:…` → `<id>` ("main" otherwise). */
export function agentIdOfSessionKey(sessionKey: string | undefined): string {
  const parts = (sessionKey ?? "").split(":");
  return parts[0] === "agent" && parts[1] ? parts[1] : "main";
}
