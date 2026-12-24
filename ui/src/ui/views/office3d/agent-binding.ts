/**
 * Live agent data → office occupants. Pure (no three.js / DOM) and unit-tested.
 *
 * Inputs are exactly what the Agent Mesh page already has: the configured
 * agents (agents.list rows) and the live MeshWorldModel runs/sessions
 * (MeshAgent: status, currentTask, checkpoint, latest tool). Every configured
 * agent is an employee with a desk; live runs that don't belong to a
 * configured agent (CLI coders, ad-hoc sessions) join as contractors.
 */
import { defaultSkin } from "./avatar-skin";
import { type OfficeRole, ANCHORED_AGENTS, rolePriority, roleOfAgent, roleOfRun } from "./role-rooms";
import type { PhaseInfo } from "./run-phase";
import { resolveCliCharacter, type CliCharacters } from "../agent-ops/cli-characters";
import type { AgentSkin, OfficeLayout } from "./types";

export type OfficeStatus = "working" | "thinking" | "idle" | "waiting" | "error";

export const STATUS_LABEL: Record<OfficeStatus, string> = {
  working: "Working",
  thinking: "Thinking",
  idle: "Idle",
  waiting: "Waiting",
  error: "Error",
};

/** Structural subset of MeshAgent (views/agent-ops/activity-map). */
export interface LiveRun {
  sessionKey: string;
  agentId: string;
  label: string;
  status: string;
  currentTask?: string;
  currentCheckpoint?: string;
  activityLabel?: string;
  runId?: string;
  isBuild?: boolean;
  lastActivityAt?: number;
  lastUpdateAt?: number;
  startedAt?: number;
  progress?: number;
  [k: string]: unknown;
}

export interface AgentRowLike {
  id: string;
  name?: string;
  identity?: { name?: string; emoji?: string; avatarUrl?: string; avatar?: string };
}

export interface OfficeAgentData {
  id: string;
  name: string;
  /** Profile photo (sidebar agent avatar / uploaded portrait); initials when absent. */
  avatarUrl?: string;
  status: OfficeStatus;
  /** Speech bubble / popover text: current task or checkpoint. */
  task?: string;
  /** Latest tool line ("Bash: pnpm test"). */
  tool?: string;
  skin: AgentSkin;
  /** Room from layout.rooms[].assignedAgentIds, if any. */
  roomId?: string;
  /** Session to message (chat.send) — the live run's, else the agent's main session. */
  sessionKey: string;
  /** Live run backing the status (for subagents.message / Stop). */
  run?: LiveRun;
  contractor?: boolean;
  emoji?: string;
  isDefault?: boolean;
  /** Office role (role-rooms.ts) — decides the room. */
  role?: OfficeRole | null;
  /** The agent this occupant belongs to (= id for employees; the run's agent for workers). */
  agentId?: string;
  /** Pinned in the sidebar contacts (always in their role room). */
  pinned?: boolean;
  /** One avatar per live sub-agent run (id = the run's session key). */
  worker?: boolean;
  /** Clear running status (run-phase.ts); set by the view. */
  phase?: PhaseInfo;
  /** Run already ended; kept on stage for its audit / report-back walk. */
  lingering?: boolean;
  /** Ordered room ids to take a desk in (role-rooms roomCandidates); set by the view. */
  rooms?: string[];
  /** Team lead (takes the private desk). */
  lead?: boolean;
}

const RUNNING = new Set(["working", "starting", "finishing", "running", "checkpoint"]);
const WAITING = new Set(["blocked", "waiting", "needs_input", "paused", "queued", "pending"]);
const FAILED = new Set(["failed", "error"]);

/** A working run with no tool call for this long reads as "Thinking". */
export const THINK_AFTER_MS = 25_000;

export function runStatus(run: LiveRun | undefined, tool: { at: number } | undefined, now: number): OfficeStatus {
  if (!run) return "idle";
  const s = String(run.status || "").toLowerCase();
  if (FAILED.has(s)) return "error";
  if (WAITING.has(s)) return "waiting";
  if (RUNNING.has(s)) {
    const last = Math.max(tool?.at ?? 0, Number(run.lastActivityAt ?? 0));
    if (last && now - last > THINK_AFTER_MS) return "thinking";
    return "working";
  }
  return "idle";
}

const rank: Record<OfficeStatus, number> = { working: 5, thinking: 4, waiting: 3, error: 2, idle: 0 };

function pickRun(runs: LiveRun[], tools: ToolMap, now: number): LiveRun | undefined {
  let best: LiveRun | undefined;
  let bestScore = -1;
  for (const r of runs) {
    const st = runStatus(r, tools.get(r.sessionKey), now);
    const score = rank[st] * 1e13 + Number(r.lastActivityAt ?? r.lastUpdateAt ?? r.startedAt ?? 0);
    if (score > bestScore) {
      bestScore = score;
      best = r;
    }
  }
  return best;
}

type ToolMap = { get(key: string): { kind?: string; label: string; at: number } | undefined };

export function taskText(run: LiveRun | undefined): string | undefined {
  if (!run) return undefined;
  const t = [run.currentCheckpoint, run.currentTask, run.activityLabel].find((s) => typeof s === "string" && s.trim());
  const text = (t ?? "").replace(/\s+/g, " ").trim();
  return text || undefined;
}

export function truncate(s: string | undefined, n: number): string | undefined {
  if (!s) return s;
  return s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s;
}

export interface BindInput {
  rows: readonly AgentRowLike[];
  defaultId?: string;
  mainKey?: string;
  runs: Iterable<LiveRun>;
  tools?: ToolMap;
  layout?: Pick<OfficeLayout, "rooms" | "agents"> | null;
  now?: number;
  /** Max occupants (performance budget). */
  max?: number;
  /** Mesh-map customization portraits (agentId → URL); used when the layout skin has no imageUrl. */
  agentImages?: Readonly<Record<string, string>>;
  /**
   * Sidebar-pinned agent ids. When given (the live office) the population is
   * ONLY pinned agents ∪ agents/runs actually running (+ `lingering` runs
   * finishing their audit / report walk). Omitted = every configured agent
   * (demo / harness only).
   */
  pinned?: readonly string[] | null;
  /** Runs that ended but are still walking (audit → report → leave), with their last-known data. */
  lingering?: Iterable<LiveRun>;
  /** CLI agent characters (same resolver as the mesh): CLI contractors wear their configured look. */
  characters?: CliCharacters | null;
}

const isSubagentKey = (k: string) => /:subagent:/.test(k);

export function bindOfficeAgents(input: BindInput): OfficeAgentData[] {
  const now = input.now ?? Date.now();
  const tools: ToolMap = input.tools ?? { get: () => undefined };
  const max = input.max ?? 16;
  const mainKey = input.mainKey || "main";
  const live = Array.isArray(input.pinned);
  const pinned = new Set((input.pinned ?? []).map((p) => String(p).toLowerCase()));
  const lingering = new Map<string, LiveRun>();
  for (const r of input.lingering ?? []) if (r?.sessionKey) lingering.set(r.sessionKey, r);
  // Lingering runs are finished: they never count as running, whatever the stale model says.
  const runs = [...input.runs].filter((r) => r?.sessionKey && !lingering.has(r.sessionKey));
  const active = (r: LiveRun) => runStatus(r, tools.get(r.sessionKey), now) !== "idle";
  const byAgent = new Map<string, LiveRun[]>();
  for (const r of runs) {
    const list = byAgent.get(r.agentId) ?? [];
    list.push(r);
    byAgent.set(r.agentId, list);
  }
  const skinFor = (id: string, name: string): AgentSkin => {
    const s = input.layout?.agents?.find((a) => a.agentId === id);
    const skin = s ? { ...defaultSkin(id, name), ...s } : defaultSkin(id, name);
    const img = input.agentImages?.[id];
    return !skin.imageUrl && typeof img === "string" && img ? { ...skin, imageUrl: img } : skin;
  };
  const roomFor = (id: string): string | undefined => input.layout?.rooms?.find((r) => r.assignedAgentIds?.includes(id))?.id;
  const out: OfficeAgentData[] = [];
  const known = new Set<string>();
  const claimed = new Set<string>();
  const rows = [...input.rows].sort((a, b) => (a.id === input.defaultId ? -1 : b.id === input.defaultId ? 1 : 0));
  for (const row of rows) {
    if (!row?.id) continue;
    known.add(row.id);
    const isMain = row.id === input.defaultId || row.id === "main";
    const own = byAgent.get(row.id) ?? [];
    // The employee follows its OWN session (chat / contact / channel). Sub-agent runs of the
    // default agent are always separate workers; another agent's first live run is the agent itself.
    const ownSessions = own.filter((r) => !isSubagentKey(r.sessionKey));
    let run = pickRun(ownSessions.filter(active), tools, now) ?? pickRun(ownSessions, tools, now);
    if ((!run || !active(run)) && !isMain) run = pickRun(own.filter(active), tools, now) ?? run;
    const status = runStatus(run, run ? tools.get(run.sessionKey) : undefined, now);
    // A finished run of this agent still walking its audit / report journey IS this agent.
    const linger = status === "idle" && !isMain ? [...lingering.values()].find((r) => r.agentId === row.id) : undefined;
    if (live && !pinned.has(row.id.toLowerCase()) && status === "idle" && !linger) continue;
    const holds = run && status !== "idle" ? run : linger;
    if (holds) claimed.add(holds.sessionKey);
    const name = (input.layout?.agents?.find((a) => a.agentId === row.id)?.displayName || row.identity?.name || row.name || row.id).trim();
    const tool = holds ? tools.get(holds.sessionKey) : undefined;
    out.push({
      id: row.id,
      name,
      status,
      task: holds ? taskText(holds) : undefined,
      tool: tool && now - tool.at < 60_000 ? tool.label : undefined,
      skin: skinFor(row.id, name),
      roomId: roomFor(row.id),
      sessionKey: holds ? holds.sessionKey : `agent:${row.id}:${mainKey}`,
      run: holds,
      emoji: row.identity?.emoji,
      isDefault: row.id === input.defaultId,
      role: roleOfAgent(row.id),
      agentId: row.id,
      pinned: pinned.has(row.id.toLowerCase()),
      lingering: !!linger,
    });
  }
  // Workers: every other live run gets its own avatar (CLI coders, sub-agents, ad-hoc sessions).
  const workers: LiveRun[] = runs.filter((r) => !claimed.has(r.sessionKey) && active(r));
  for (const r of lingering.values()) if (!claimed.has(r.sessionKey)) workers.push(r);
  workers.sort((a, b) => Number(b.lastActivityAt ?? b.startedAt ?? 0) - Number(a.lastActivityAt ?? a.startedAt ?? 0));
  for (const r of workers) {
    const ended = lingering.has(r.sessionKey);
    const status = ended ? "idle" : runStatus(r, tools.get(r.sessionKey), now);
    const name = (characterName(input.characters, r) || r.label || r.agentId || "Agent run").replace(/\s+/g, " ").trim();
    out.push({
      id: r.sessionKey,
      name: truncate(name, 24)!,
      status,
      task: taskText(r),
      tool: tools.get(r.sessionKey)?.label,
      skin: withCharacter(skinFor(r.sessionKey, name), input.characters, r),
      roomId: roomFor(r.sessionKey),
      sessionKey: r.sessionKey,
      run: r,
      contractor: !known.has(r.agentId),
      worker: true,
      role: roleOfRun(r.agentId, { isBuild: !!r.isBuild, defaultId: input.defaultId }),
      agentId: r.agentId,
      lingering: ended,
    });
  }
  // Budget: default agent, journeys in flight, running, pinned, anchored leads.
  if (out.length > max) {
    const score = (o: OfficeAgentData) =>
      (o.isDefault ? 1000 : 0) + (o.pinned ? 900 : 0) + (o.lingering ? 600 : 0) + (o.status !== "idle" ? 500 : 0) + (ANCHORED_AGENTS.has(o.id) ? 200 : 0) + (rank[o.status] ?? 0) * 10 - Math.min(99, rolePriority(o.id));
    const keep = [...out].sort((a, b) => score(b) - score(a)).slice(0, max);
    const ids = new Set(keep.map((k) => k.id));
    return out.filter((o) => ids.has(o.id));
  }
  return out;
}

function subjectOf(r: LiveRun) {
  return {
    runId: r.runId,
    sessionKey: r.sessionKey,
    label: r.label,
    agentId: r.agentId,
    coderBackend: typeof r.coderBackend === "string" ? r.coderBackend : null,
    isBuild: r.isBuild,
  };
}

function characterName(chars: CliCharacters | null | undefined, r: LiveRun): string | undefined {
  return chars ? resolveCliCharacter(chars, subjectOf(r)).displayName : undefined;
}

/** Overlay a configured CLI character onto an office skin (run > label > backend, same as the mesh). */
export function withCharacter(skin: AgentSkin, chars: CliCharacters | null | undefined, r: LiveRun): AgentSkin {
  if (!chars) return skin;
  const c = resolveCliCharacter(chars, subjectOf(r));
  if (!c.sig) return skin;
  return {
    ...skin,
    ...(c.displayName ? { displayName: c.displayName } : {}),
    ...(c.bodyColor ? { bodyColor: c.bodyColor } : {}),
    ...(c.outfit ? { outfit: c.outfit } : {}),
    ...(c.hair ? { hair: c.hair } : {}),
    ...(c.accessory ? { accessory: c.accessory } : {}),
    ...(c.imageUrl ? { imageUrl: c.imageUrl } : {}),
  };
}

/** Bubble text for an occupant. */
export function bubbleText(a: Pick<OfficeAgentData, "status" | "task" | "tool">, activity?: string): string | undefined {
  if (a.status === "working") return truncate(a.task || a.tool || "Working on a task", 64);
  if (a.status === "thinking") return truncate(a.task ? `Thinking · ${a.task}` : "Thinking…", 64);
  if (a.status === "waiting") return truncate(a.task ? `Waiting · ${a.task}` : "Waiting for input", 64);
  if (a.status === "error") return truncate(a.task ? `Error · ${a.task}` : "Hit an error", 64);
  return activity;
}
