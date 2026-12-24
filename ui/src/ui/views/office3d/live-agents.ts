/**
 * Live office population — the mapping layer between the shared mesh data
 * (MeshWorldModel: the same subagents.list / sessions.list / agent.* feed the
 * 2D map draws) and `bindOfficeAgents()`.
 *
 * Who is in the office:
 *   pinned agent contacts (always)  ∪  agents / runs that are running right now.
 *
 * Why this layer exists (P0 2026-11-29): every coder sub-agent run is keyed
 * `agent:main:subagent:<uuid>`, so its agentId is "main". Passed straight to
 * the binder, all running coders collapsed into the single INFINI desk, and
 * the office seated every configured agent (idle) instead — the running runs
 * were simply not on the map. Here each sub-agent run gets its own occupant id
 * (its session key), finished runs are dropped, and the configured-agent list
 * is cut to pinned ∪ busy. The full "every configured agent" office is only
 * shown behind an explicit demo flag.
 *
 * Pure (no DOM / three.js) and unit-tested in live-agents.test.ts.
 */
import type { AgentRowLike, LiveRun, OfficeAgentData } from "./agent-binding";

/** Run statuses that mean "on the floor right now". */
const ACTIVE = new Set(["working", "starting", "finishing", "running", "checkpoint", "blocked", "waiting", "needs_input", "paused", "queued", "pending"]);
const FAILED = new Set(["failed", "error"]);
/** A failed run stays visible briefly (status "Error") before it leaves. */
export const FAILED_LINGER_MS = 90_000;

export const isSubagentKey = (k: string | undefined): boolean => typeof k === "string" && k.includes(":subagent:");

/** Is this run on the floor right now (running / waiting / just failed)? */
export function isRunActive(run: LiveRun | null | undefined, now = Date.now()): boolean {
  if (!run?.sessionKey) return false;
  const s = String(run.status || "").toLowerCase();
  const endedAt = Number((run as { endedAt?: unknown }).endedAt ?? 0);
  if (FAILED.has(s)) return !endedAt || now - endedAt < FAILED_LINGER_MS;
  if (!ACTIVE.has(s)) return false;
  // subagents.list stamps endedAt once the run is over (e.g. "finishing" + live:false).
  return !endedAt;
}

const activityOf = (r: LiveRun): number => Number(r.lastActivityAt ?? r.lastUpdateAt ?? r.startedAt ?? 0);

/**
 * One entry per run: the same runId can arrive under two session keys (a run
 * re-attached after a gateway restart, or a durable-dir replay). Keep the
 * freshest; then dedupe by session key.
 */
export function dedupeRuns(runs: Iterable<LiveRun>): LiveRun[] {
  const byRun = new Map<string, LiveRun>();
  const byKey = new Map<string, LiveRun>();
  for (const r of runs) {
    if (!r?.sessionKey) continue;
    const rid = typeof r.runId === "string" && r.runId ? r.runId : "";
    if (rid) {
      const prev = byRun.get(rid);
      if (!prev || activityOf(r) >= activityOf(prev)) byRun.set(rid, r);
      continue;
    }
    const prev = byKey.get(r.sessionKey);
    if (!prev || activityOf(r) >= activityOf(prev)) byKey.set(r.sessionKey, r);
  }
  const out = new Map<string, LiveRun>(byKey);
  for (const r of byRun.values()) {
    const prev = out.get(r.sessionKey);
    if (!prev || activityOf(r) >= activityOf(prev)) out.set(r.sessionKey, r);
  }
  return [...out.values()];
}

export interface LiveInputsArgs {
  rows: readonly AgentRowLike[];
  /** Sidebar-pinned agent ids (agentContacts). null = not loaded yet. */
  pinnedIds: readonly string[] | null;
  runs: Iterable<LiveRun>;
  defaultId?: string;
  /** Show every configured agent (old behaviour) — demo / harness only. */
  demo?: boolean;
  now?: number;
}

export interface LiveInputs {
  rows: AgentRowLike[];
  runs: LiveRun[];
  /** Session keys of the runs on the floor (for counts + tests). */
  activeKeys: string[];
}

/**
 * Build the binder's inputs: rows = pinned ∪ default ∪ agents with an active
 * own session; runs = active runs, deduped, each sub-agent run re-keyed to its
 * own occupant (agentId = its session key, owner kept in `ownerAgentId`).
 */
export function liveOfficeInputs(a: LiveInputsArgs): LiveInputs {
  const now = a.now ?? Date.now();
  const active = dedupeRuns(a.runs).filter((r) => isRunActive(r, now));
  const runs: LiveRun[] = active.map((r) =>
    isSubagentKey(r.sessionKey) ? { ...r, ownerAgentId: r.agentId, agentId: r.sessionKey } : r,
  );
  const busyAgents = new Set(runs.filter((r) => !isSubagentKey(r.sessionKey)).map((r) => r.agentId));
  const pinned = new Set((a.pinnedIds ?? []).map((p) => String(p).toLowerCase()));
  const rows = a.demo
    ? [...a.rows]
    : a.rows.filter((row) => row?.id && (row.id === a.defaultId || pinned.has(row.id.toLowerCase()) || busyAgents.has(row.id)));
  return { rows, runs, activeKeys: runs.map((r) => r.sessionKey) };
}

/** Explicit demo flag: ?officeDemo=1 or localStorage infinibot:office3d:demo = "1". */
export function officeDemoEnabled(): boolean {
  try {
    if (typeof location !== "undefined" && new URLSearchParams(location.search).get("officeDemo") === "1") return true;
    return typeof localStorage !== "undefined" && localStorage.getItem("infinibot:office3d:demo") === "1";
  } catch {
    return false;
  }
}

/** A CLI coder / build run (claude / codex / opencode / grok coders, coder-* runIds). */
export function isCoderRun(run: LiveRun | undefined): boolean {
  if (!run) return false;
  if (run.isBuild || (run as { coderBackend?: unknown }).coderBackend) return true;
  const rid = String(run.runId ?? "");
  return /^coder-/.test(rid) || /^agent:coder/.test(run.sessionKey);
}

export interface RoomLike {
  id: string;
  kind?: string;
  name?: string;
  assignedAgentIds?: readonly string[];
}

const ENGINEERING = /engineer|bullpen|dev|build|code/i;

/**
 * Room for an occupant. STUB for the role-rooms branch to replace with the full
 * role → room map: layout assignment first, running coders → the bullpen /
 * engineering room, everyone else → no preference (agents.ts falls back to the
 * exec room for the default agent, then the bullpen).
 */
export function roomForAgent(a: Pick<OfficeAgentData, "id" | "roomId" | "run" | "contractor">, rooms: readonly RoomLike[]): string | undefined {
  if (a.roomId) return a.roomId;
  const assigned = rooms.find((r) => r.assignedAgentIds?.includes(a.id));
  if (assigned) return assigned.id;
  if (isCoderRun(a.run) || a.contractor) {
    const eng =
      rooms.find((r) => r.kind === "bullpen" && ENGINEERING.test(`${r.name ?? ""} ${r.id}`)) ??
      rooms.find((r) => r.kind === "bullpen") ??
      rooms.find((r) => ENGINEERING.test(`${r.name ?? ""} ${r.id}`));
    return eng?.id;
  }
  return undefined;
}
