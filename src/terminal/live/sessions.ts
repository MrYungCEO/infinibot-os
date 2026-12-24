/**
 * What is running right now: merges the real tmux sessions with the subagent
 * registry and the verification records into one list for the Terminals page.
 * Pure (no I/O), so every rule is unit-tested.
 *
 *   infinibot_spawn_<key>  subagent run; <key> is the run id, `<runId>-cN`
 *                          for a resumed attempt, or `<runId8>-<ms>` for an
 *                          interactive CLI pane
 *   infinibot_<id>         terminal (infinibot_term_*, infinibot_chat*, …)
 *   anything else          a session InfiniBot did not create ("other")
 */

import { sanitizeTerminalId } from "../reattachable.js";

export type LiveGroup = "subagent" | "terminal" | "other";
export type LiveState =
  | "working"
  | "waiting"
  | "stalled"
  | "reviewing"
  | "verified"
  | "unverified"
  | "finished"
  | "failed"
  | "stopped"
  | "open";

/** The run is over; the tile moves to the Finished group. */
export const FINISHED_STATES: ReadonlySet<LiveState> = new Set([
  "verified",
  "unverified",
  "finished",
  "failed",
  "stopped",
]);

export interface TmuxSessionRow {
  /** "own" = InfiniBot's socket, otherwise the socket name ("default"). */
  socket: string;
  name: string;
  attached: number;
  createdAt: number;
  activityAt: number;
  command: string;
  cwd: string;
}

export interface LiveSession {
  id: string;
  group: LiveGroup;
  label: string;
  state: LiveState;
  /** Plain-language reason for waiting / stalled / failed / unverified. */
  reason?: string;
  finished: boolean;
  /** A tmux session (or PTY) exists right now. */
  live: boolean;
  backend?: string;
  model?: string;
  runId?: string;
  agentId?: string;
  sessionKey?: string;
  taskId?: string;
  /** Interactive CLI panes only: can be opened as a terminal on request. */
  terminalId?: string;
  attempt?: number;
  cwd?: string;
  branch?: string;
  startedAt?: number;
  endedAt?: number;
  lastActivityAt?: number;
  attached?: number;
  /** "log" = the run writes its output to a log file; "pane" = read the screen. */
  source: "log" | "pane" | "none";
  nodeId?: string;
  nodeName?: string;
}

/** Entry plus what the gateway needs to read it. Never sent to clients. */
export interface LiveSessionInternal extends LiveSession {
  tmux?: { socket: string; name: string };
  durableKey?: string;
}

export interface RunLite {
  runId: string;
  label?: string;
  task?: string;
  agentId?: string;
  childSessionKey?: string;
  terminalId?: string;
  coderBackend?: string;
  kanbanTaskId?: string;
  workdir?: string;
  durableKey?: string;
  createdAt: number;
  startedAt?: number;
  endedAt?: number;
  outcome?: { status?: string; error?: string };
}

export interface RecordLite {
  runId: string;
  label?: string;
  backend?: string | null;
  model?: string | null;
  workdir?: string | null;
  childSessionKey?: string;
  state: string;
  startedAt: number;
  terminalAt: number | null;
  attempts?: Array<{ durableKey?: string | null }>;
  review?: { reasons?: string[] } | null;
}

export interface TerminalLite {
  id: string;
  title?: string;
  cliType?: string;
  cwd?: string;
  createdAt?: number;
  sessionKey?: string;
}

/** Facts read from a durable run's folder. */
export interface DurableFacts {
  backend?: string;
  model?: string;
  label?: string;
  cwd?: string;
  startedAt?: number;
  /** Last write to the output log. */
  activityAt?: number;
  exitCode?: number | null;
}

export interface BuildInput {
  now: number;
  tmux: readonly TmuxSessionRow[];
  runs: readonly RunLite[];
  record: (runId: string) => RecordLite | undefined;
  /** Runs that ended recently (so a gateway restart keeps the Finished group). */
  recentRecords: readonly RecordLite[];
  terminals: readonly TerminalLite[];
  /** Sanitized durable key → real key, for the runs THIS gateway spawned. */
  durableKeys: ReadonlyMap<string, string>;
  facts: (durableKey: string) => DurableFacts;
  /** Waiting on a decision from the owner, with the question. */
  waitingOn?: (runId: string) => string | undefined;
  branch?: (cwd: string) => string | undefined;
  previous?: ReadonlyMap<string, LiveSessionInternal>;
  stalledAfterMs?: number;
  finishedForMs?: number;
}

export const DEFAULT_STALLED_AFTER_MS = 10 * 60_000;
export const DEFAULT_FINISHED_FOR_MS = 10 * 60_000;
const WAITING_FOR_MS = 60 * 60_000;

const PREFIX = "infinibot_";
const SPAWN_PREFIX = "infinibot_spawn_";

export function backendFromCommand(command: string | undefined): string | undefined {
  const base = command?.split("/").pop()?.toLowerCase() ?? "";
  if (base.startsWith("claude")) return "claude-code";
  for (const b of ["codex", "opencode", "gemini", "grok"]) if (base.startsWith(b)) return b;
  return undefined;
}

export function normalizeBackend(b: string | null | undefined): string | undefined {
  if (!b) return undefined;
  return b === "claude" ? "claude-code" : b;
}

/** Which of the known runs a spawn session key belongs to. */
export function baseRunId(key: string, known: (id: string) => boolean): string {
  if (known(key)) return key;
  const base = key.replace(/-c\d+$/, "");
  return base !== key && known(base) ? base : key;
}

function recordState(rec: RecordLite): { state: LiveState; reason?: string } | null {
  const reason = rec.review?.reasons
    ?.find((r) => r?.trim())
    ?.trim()
    .slice(0, 240);
  switch (rec.state) {
    case "reviewing":
      return { state: "reviewing" };
    case "verified":
    case "accepted":
      return { state: "verified" };
    case "unverified":
      return { state: "unverified", reason };
    case "failed":
    case "rejected":
      return { state: "failed", reason };
    case "stalled":
      return { state: "stalled", reason: reason ?? "It stopped before finishing." };
    case "blocked":
    case "needs_input":
    case "needs_owner":
      return { state: "waiting", reason: reason ?? "It needs your answer to go on." };
    default:
      return null; // running / continuing / interrupted: decided by what is alive
  }
}

function buildRun(
  input: BuildInput,
  runId: string,
  session: { row: TmuxSessionRow; key: string } | undefined,
  run: RunLite | undefined,
): LiveSessionInternal | null {
  const { now } = input;
  const rec = input.record(runId);
  const id = `spawn:${runId}`;
  const prev = input.previous?.get(id);
  const lastAttemptKey =
    rec?.attempts
      ?.map((a) => a.durableKey)
      .filter(Boolean)
      .pop() ?? undefined;
  const key =
    session?.key ??
    [run?.durableKey, lastAttemptKey, prev?.durableKey, runId].find(
      (k): k is string => !!k && input.durableKeys.has(sanitizeTerminalId(k)),
    );
  const isDurable = !!key && input.durableKeys.has(sanitizeTerminalId(key));
  const facts: DurableFacts = isDurable ? input.facts(key) : {};

  const decided = rec ? recordState(rec) : null;
  let state: LiveState;
  let reason = decided?.reason;
  // A killed run is also recorded as failed (exit 137); the person's stop is the real reason.
  const wasStopped = prev?.state === "stopped" && !session && rec?.state === "failed";
  if (wasStopped || /stopped by operator/i.test(run?.outcome?.error ?? "")) {
    state = "stopped";
    reason = undefined;
  } else if (decided) state = decided.state;
  else if (
    !session &&
    isDurable &&
    (prev?.tmux || typeof facts.exitCode === "number") &&
    (rec || !run?.endedAt) &&
    (rec || run)
  ) {
    // Its session just ended; the gateway is still reading the result.
    state = "reviewing";
  } else if (session || (run && !run.endedAt)) {
    const question = input.waitingOn?.(runId);
    const last = facts.activityAt ?? session?.row.activityAt ?? 0;
    const limit = input.stalledAfterMs ?? DEFAULT_STALLED_AFTER_MS;
    if (question !== undefined) {
      state = "waiting";
      reason = question || "It is waiting for your answer.";
    } else if (last && now - last > limit) {
      state = "stalled";
      reason = `No output for ${Math.round((now - last) / 60_000)} minutes.`;
    } else state = "working";
  } else if (run?.endedAt) {
    state =
      run.outcome?.status === "error" || run.outcome?.status === "timeout" ? "failed" : "finished";
    reason = run.outcome?.error?.slice(0, 240);
  } else if (rec) {
    // Interrupted / continuing with nothing alive: the gateway is picking it up again.
    state = "reviewing";
  } else if (typeof facts.exitCode === "number" && facts.exitCode !== 0) {
    state = "failed";
    reason = `The CLI ended with code ${facts.exitCode}.`;
  } else if (isDurable && facts.exitCode === null) state = "stopped";
  else state = "finished";

  const finished = FINISHED_STATES.has(state);
  const over = finished || (!!rec?.terminalAt && !session);
  const endedAt = over ? (rec?.terminalAt ?? run?.endedAt ?? prev?.endedAt ?? now) : undefined;
  const keep = finished ? (input.finishedForMs ?? DEFAULT_FINISHED_FOR_MS) : WAITING_FOR_MS;
  if (!session && endedAt && now - endedAt > keep) return null;
  // A crash can leave a run "reviewing" for good: nothing alive and silent this long is over.
  const lastSign = facts.activityAt ?? prev?.lastActivityAt ?? run?.startedAt ?? rec?.startedAt;
  if (!session && state === "reviewing" && lastSign && now - lastSign > WAITING_FOR_MS) return null;

  const cwd =
    run?.workdir || rec?.workdir || facts.cwd || session?.row.cwd || prev?.cwd || undefined;
  return {
    id,
    group: "subagent",
    label: (rec?.label || run?.label || facts.label || run?.task || runId).trim().slice(0, 160),
    state,
    ...(reason ? { reason } : {}),
    finished,
    live: !!session || (!over && !isDurable && !!run && !run.endedAt),
    backend: normalizeBackend(rec?.backend ?? run?.coderBackend ?? facts.backend ?? prev?.backend),
    model: rec?.model || facts.model || prev?.model || undefined,
    runId,
    agentId: run?.agentId ?? (rec?.childSessionKey ?? run?.childSessionKey)?.split(":")[1],
    sessionKey: run?.childSessionKey ?? rec?.childSessionKey,
    taskId: run?.kanbanTaskId,
    ...(session && !isDurable && run?.terminalId ? { terminalId: run.terminalId } : {}),
    attempt: Number(key?.match(/-c(\d+)$/)?.[1] ?? 1),
    cwd,
    branch: cwd ? input.branch?.(cwd) : undefined,
    startedAt:
      rec?.startedAt ??
      run?.startedAt ??
      run?.createdAt ??
      facts.startedAt ??
      session?.row.createdAt,
    endedAt,
    lastActivityAt: facts.activityAt ?? session?.row.activityAt ?? prev?.lastActivityAt,
    attached: session?.row.attached,
    source: isDurable ? "log" : session ? "pane" : "none",
    ...(session ? { tmux: { socket: session.row.socket, name: session.row.name } } : {}),
    ...(isDurable ? { durableKey: key } : {}),
  };
}

export function buildLiveSessions(input: BuildInput): LiveSessionInternal[] {
  const out: LiveSessionInternal[] = [];
  const runsById = new Map(input.runs.map((r) => [r.runId, r]));
  const runsByTerminal = new Map(
    input.runs.filter((r) => r.terminalId).map((r) => [sanitizeTerminalId(r.terminalId!), r]),
  );
  const known = (id: string) => runsById.has(id) || !!input.record(id);

  const heldIds = new Set(input.terminals.map((t) => sanitizeTerminalId(t.id)));

  // Subagent panes, newest attempt of a run wins.
  const spawned = new Map<string, { row: TmuxSessionRow; key: string }>();
  const terminals: TmuxSessionRow[] = [];
  for (const row of input.tmux) {
    const own = row.socket === "own";
    if (own && row.name.startsWith(SPAWN_PREFIX)) {
      const id = row.name.slice(PREFIX.length); // spawn_<sanitized key>
      const sanitizedKey = row.name.slice(SPAWN_PREFIX.length);
      const key = input.durableKeys.get(sanitizedKey);
      const viaTerminal = runsByTerminal.get(id);
      if (!key && !viaTerminal && !heldIds.has(id)) {
        // Another gateway's run on a shared socket: listed, never read.
        out.push({ ...otherSession(row, "Agent run from another InfiniBot"), source: "none" });
        continue;
      }
      const runId = viaTerminal?.runId ?? (key ? baseRunId(key, known) : sanitizedKey);
      const seen = spawned.get(runId);
      if (!seen || row.createdAt >= seen.row.createdAt)
        spawned.set(runId, { row, key: key ?? sanitizedKey });
    } else if (own && row.name.startsWith(PREFIX)) terminals.push(row);
    else out.push(otherSession(row));
  }

  const runIds = new Set(spawned.keys());
  for (const r of input.runs) if (r.coderBackend) runIds.add(r.runId);
  for (const r of input.recentRecords) if (r.backend) runIds.add(r.runId);
  for (const p of input.previous?.values() ?? [])
    if (p.group === "subagent" && p.runId && !p.nodeId) runIds.add(p.runId);
  for (const runId of runIds) {
    const entry = buildRun(input, runId, spawned.get(runId), runsById.get(runId));
    if (entry) out.push(entry);
  }

  // Terminals: tmux is the truth; the manager adds titles and PTYs without tmux.
  const meta = new Map(input.terminals.map((t) => [sanitizeTerminalId(t.id), t]));
  for (const row of terminals) {
    const tid = row.name.slice(PREFIX.length);
    const t = meta.get(tid);
    meta.delete(tid);
    out.push(terminalSession(t?.id ?? tid, row, t, input));
  }
  for (const [tid, t] of meta) {
    if (/^spawn_/.test(tid)) continue;
    out.push(terminalSession(t.id, undefined, t, input));
  }
  return out;
}

function terminalSession(
  id: string,
  row: TmuxSessionRow | undefined,
  t: TerminalLite | undefined,
  input: BuildInput,
): LiveSessionInternal {
  const cwd = t?.cwd || row?.cwd;
  const backend = normalizeBackend(t?.cliType) ?? backendFromCommand(row?.command);
  const chat = /^chat/.test(id);
  return {
    id: `term:${sanitizeTerminalId(id)}`,
    group: "terminal",
    label: t?.title || (chat ? "CLI chat" : cwd?.split("/").pop() || "Terminal"),
    state: "open",
    finished: false,
    live: true,
    ...(backend && backend !== "shell" ? { backend } : {}),
    sessionKey: t?.sessionKey,
    cwd,
    branch: cwd ? input.branch?.(cwd) : undefined,
    startedAt: row?.createdAt ?? t?.createdAt,
    lastActivityAt: row?.activityAt,
    attached: row?.attached,
    source: row ? "pane" : "none",
    ...(row ? { tmux: { socket: row.socket, name: row.name } } : {}),
  };
}

function otherSession(row: TmuxSessionRow, label?: string): LiveSessionInternal {
  return {
    id: `other:${row.socket}:${row.name}`,
    group: "other",
    label: label ?? row.name,
    state: "open",
    finished: false,
    live: true,
    backend: backendFromCommand(row.command),
    cwd: row.cwd,
    startedAt: row.createdAt,
    lastActivityAt: row.activityAt,
    attached: row.attached,
    source: "pane",
    tmux: { socket: row.socket, name: row.name },
  };
}

export function toWire(e: LiveSessionInternal): LiveSession {
  const { tmux: _t, durableKey: _d, ...wire } = e;
  return wire;
}

/** Activity time moves every second; on its own it is re-sent at most every 5 s. */
export function sameEntry(a: LiveSession, b: LiveSession, activityStepMs = 5000): boolean {
  if (Math.abs((a.lastActivityAt ?? 0) - (b.lastActivityAt ?? 0)) >= activityStepMs) return false;
  const strip = (e: LiveSession) => JSON.stringify({ ...e, lastActivityAt: 0 });
  return strip(a) === strip(b);
}
