/**
 * Role → room assignment for the Agent Office. Pure (no three.js / DOM), unit-tested.
 *
 * Every room has a ROLE (explicit `room.role`, or inferred from the built-in
 * preset table / its name / its kind) and every agent has one too (from the
 * declarative ROLE_SPECS table below, else id patterns). The resolver seats:
 *
 *   1. manual   — layout.roleAssignments[agentId] (office editor / `office`
 *                 tool assign_agent_room), when that room exists;
 *   2. role     — the agent's role room(s); team leads (acme-ceo, cmo, cdo, qa…)
 *                 get first pick, rooms fill by desk capacity, the CEO is never
 *                 bumped out of the CEO office;
 *   3. fallback — the role's fallback room kinds (creative → studio → exec…);
 *   4. legacy   — room.assignedAgentIds from older saved layouts.
 *
 * Works on every preset because rooms are matched by role KIND, not by id.
 */
import type { OfficeLayout, OfficeRoom, RoomKind } from "./types";

export type OfficeRole =
  | "ceo"
  | "creative"
  | "engineering"
  | "audit"
  | "finance"
  | "sales"
  | "research"
  | "trading"
  | "product"
  | "command";

export const OFFICE_ROLES: readonly OfficeRole[] = ["ceo", "creative", "engineering", "audit", "finance", "sales", "research", "trading", "product", "command"];

export const ROLE_LABEL: Record<OfficeRole, string> = {
  ceo: "CEO Office",
  creative: "Creative Office",
  engineering: "Engineering",
  audit: "Auditor Room",
  finance: "Finance",
  sales: "Sales & Clients",
  research: "Research Library",
  trading: "Trading Floor",
  product: "Product & Strategy",
  command: "Command Desk",
};

export interface RoleSpec {
  role: OfficeRole;
  /** Team lead first — gets the room's best (exec) desk and first pick of rooms. */
  members: readonly string[];
  /** Id patterns for agents not listed explicitly. */
  patterns?: readonly RegExp[];
  /** Room kinds to use when no room carries this role. */
  fallbackKinds: readonly RoomKind[];
}

/** The declarative role table. */
export const ROLE_SPECS: readonly RoleSpec[] = [
  { role: "ceo", members: ["acme-ceo"], fallbackKinds: ["exec"] },
  {
    role: "creative",
    members: ["cmo", "content-director", "scriptwriter", "brand-designer", "video-editor-agent", "designer", "graphic-designer", "canvas"],
    patterns: [/design|creative|video|content|brand|script|copywrit|art-?dir/],
    fallbackKinds: ["studio", "exec"],
  },
  {
    role: "engineering",
    members: ["cdo", "head-of-dev", "coder", "coder-claude", "coder-codex", "coder-opencode", "webdev", "claude", "claude-code", "claude_coder", "shell", "web", "beta"],
    patterns: [/coder|code|dev|engineer|build/],
    fallbackKinds: ["bullpen", "trading", "server"],
  },
  { role: "audit", members: ["qa", "overseer", "monitor", "ops-monitor"], patterns: [/\bqa\b|audit|review|overseer|monitor|verif/], fallbackKinds: ["conference"] },
  { role: "finance", members: ["ledger"], patterns: [/ledger|financ|account|billing/], fallbackKinds: ["exec", "conference"] },
  {
    role: "sales",
    members: ["client-director", "inbox-handler", "outreach", "community"],
    patterns: [/client|sales|outreach|growth|inbox|community|lead-?gen/],
    fallbackKinds: ["conference", "lounge"],
  },
  { role: "research", members: ["research", "scout", "archivist", "archaeologist"], patterns: [/research|scout|archiv|archaeolog|analyst/], fallbackKinds: ["library", "conference"] },
  { role: "trading", members: ["infinitrade-analyst"], patterns: [/trade|trading|infinitrade/], fallbackKinds: ["trading", "bullpen", "exec"] },
  {
    role: "product",
    members: ["pm", "infinibot-manager", "ops-ceo-briefing"],
    patterns: [/-manager$|^pm$|product|strategy/],
    fallbackKinds: ["conference", "exec"],
  },
  { role: "command", members: ["main", "voice"], fallbackKinds: ["lobby", "bullpen"] },
];

const SPEC_BY_ROLE = new Map(ROLE_SPECS.map((s) => [s.role, s]));
const MEMBER_ROLE = new Map<string, { role: OfficeRole; index: number }>();
for (const s of ROLE_SPECS) s.members.forEach((m, i) => MEMBER_ROLE.set(m, { role: s.role, index: i }));

/** Agents whose seat never moves (always shown, never bumped). */
export const ANCHORED_AGENTS: ReadonlySet<string> = new Set(["acme-ceo", "cmo", "cdo", "qa", "main", "ledger", "infinitrade-analyst", "client-director", "research", "pm"]);

/** An agent's role, or null when nothing matches (old bullpen behaviour). */
export function roleOfAgent(agentId: string): OfficeRole | null {
  const id = String(agentId || "").toLowerCase();
  const m = MEMBER_ROLE.get(id);
  if (m) return m.role;
  // Never let "ceo" patterns grab other agents: only acme-ceo is the CEO.
  for (const s of ROLE_SPECS) if (s.patterns?.some((p) => p.test(id))) return s.role;
  return null;
}

/** 0 for the team lead, then member order; 99 for pattern-matched / unknown agents. */
export function rolePriority(agentId: string): number {
  return MEMBER_ROLE.get(String(agentId || "").toLowerCase())?.index ?? 99;
}

export function isTeamLead(agentId: string): boolean {
  return rolePriority(agentId) === 0;
}

/**
 * Role of a live RUN's worker avatar. Sub-agent runs of the default/main agent
 * (claude/codex/opencode coders spawned from chat, voice or MCP) are
 * engineering work; other runs follow their agent.
 */
export function roleOfRun(agentId: string, opts: { isBuild?: boolean; defaultId?: string } = {}): OfficeRole {
  const id = String(agentId || "").toLowerCase();
  if (!id || id === "main" || id === opts.defaultId || opts.isBuild) {
    const r = roleOfAgent(id);
    return r && r !== "command" ? r : "engineering";
  }
  return roleOfAgent(id) ?? "engineering";
}

/** Built-in presets' existing rooms (saved layouts don't carry `role`). */
export const PRESET_ROOM_ROLES: Record<string, Record<string, OfficeRole>> = {
  "classic-agency": { lobby: "command", bullpen: "engineering", "exec-1": "product", "exec-2": "creative", "exec-ceo": "ceo" },
  "wolf-wallstreet": { floor: "trading", ceo: "ceo", lobby: "command", partners: "finance" },
  "mansion-villa": { foyer: "command", library: "research", study: "engineering" },
  "highrise-penthouse": { office: "ceo", command: "engineering" },
  "thailand-villa": { "arrival-sala": "command", "work-sala": "engineering", "private-sala": "ceo" },
};

const NAME_RULES: Array<[RegExp, OfficeRole]> = [
  [/\bceo\b|corner office|private office|master office/i, "ceo"],
  [/audit|review|compliance|\bqa\b/i, "audit"],
  [/creative|atelier|design studio|creative studio/i, "creative"],
  [/financ|ledger|account|treasury/i, "finance"],
  [/client|sales|deal room/i, "sales"],
  [/research|library|archive/i, "research"],
  [/trading/i, "trading"],
  [/strategy|product/i, "product"],
  [/lobby|foyer|reception|arrival|command desk/i, "command"],
  [/bullpen|engineering|\bdev\b|command deck|work sala|war room/i, "engineering"],
];

const KIND_ROLE: Partial<Record<RoomKind, OfficeRole>> = { lobby: "command", bullpen: "engineering", trading: "trading", library: "research" };

type RoomLike = Pick<OfficeRoom, "id" | "name" | "kind"> & { role?: string; furniture?: OfficeRoom["furniture"]; assignedAgentIds?: string[] };

const isRole = (v: unknown): v is OfficeRole => typeof v === "string" && (OFFICE_ROLES as readonly string[]).includes(v);

/** A room's role: explicit → preset table → name → kind. */
export function roleOfRoom(room: RoomLike, preset?: string): OfficeRole | null {
  if (isRole(room.role)) return room.role;
  const table = preset ? PRESET_ROOM_ROLES[preset] : undefined;
  if (table && table[room.id]) return table[room.id]!;
  for (const [re, role] of NAME_RULES) if (re.test(room.name || "")) return role;
  return KIND_ROLE[room.kind] ?? null;
}

const DESK_RE = /desk|workstation|console/;
/** Desk seats in a room (from layout data: desk-type furniture). */
export function deskCapacity(room: RoomLike): number {
  return (room.furniture ?? []).filter((f) => DESK_RE.test(f.type)).length;
}
const hasExecDesk = (room: RoomLike) => (room.furniture ?? []).some((f) => /exec|mahogany|reception/.test(f.type));

export interface RoleAssignment {
  roomId: string;
  role: OfficeRole | null;
  source: "manual" | "role" | "fallback" | "legacy";
}

export interface ResolveInput {
  layout: Pick<OfficeLayout, "rooms" | "preset"> & { roleAssignments?: Record<string, string> };
  /** Agent ids to seat (employees + run workers). */
  agents: ReadonlyArray<string | { id: string; role?: OfficeRole | null }>;
}

/**
 * Seat every agent. Deterministic: leads first, then member order, then id.
 * Returns agentId → assignment (agents with no room at all are omitted).
 */
export function resolveRoleRooms(input: ResolveInput): Map<string, RoleAssignment> {
  const rooms = input.layout.rooms ?? [];
  const preset = input.layout.preset;
  const out = new Map<string, RoleAssignment>();
  const roomIds = new Set(rooms.map((r) => r.id));
  const roomRole = new Map(rooms.map((r) => [r.id, roleOfRoom(r, preset)]));
  const free = new Map(rooms.map((r) => [r.id, deskCapacity(r)]));
  const agents = input.agents.map((a) => (typeof a === "string" ? { id: a, role: roleOfAgent(a) } : { id: a.id, role: a.role === undefined ? roleOfAgent(a.id) : a.role }));
  const manual = input.layout.roleAssignments ?? {};
  const take = (id: string, roomId: string, role: OfficeRole | null, source: RoleAssignment["source"]) => {
    out.set(id, { roomId, role, source });
    free.set(roomId, (free.get(roomId) ?? 0) - 1);
  };
  // 1. manual placements claim their desks first.
  for (const a of agents) {
    const m = manual[a.id];
    if (m && roomIds.has(m)) take(a.id, m, a.role, "manual");
  }
  const order = agents
    .filter((a) => !out.has(a.id))
    .sort((a, b) => (a.id === "acme-ceo" ? -1 : b.id === "acme-ceo" ? 1 : 0) || rolePriority(a.id) - rolePriority(b.id) || a.id.localeCompare(b.id));
  for (const a of order) {
    if (!a.role) continue;
    const spec = SPEC_BY_ROLE.get(a.role)!;
    const lead = rolePriority(a.id) === 0;
    const roleRooms = rooms.filter((r) => roomRole.get(r.id) === a.role);
    // Leads prefer the private (exec) desk; team members the bigger rooms.
    roleRooms.sort((x, y) => (lead ? Number(hasExecDesk(y)) - Number(hasExecDesk(x)) : deskCapacity(y) - deskCapacity(x)));
    // The CEO always sits in the CEO office, capacity or not.
    if (a.id === "acme-ceo" && roleRooms.length) {
      take(a.id, roleRooms[0]!.id, a.role, "role");
      continue;
    }
    const pick = roleRooms.find((r) => (free.get(r.id) ?? 0) > 0) ?? (lead ? roleRooms[0] : undefined);
    if (pick) {
      take(a.id, pick.id, a.role, "role");
      continue;
    }
    const fb = spec.fallbackKinds
      .flatMap((k) => rooms.filter((r) => r.kind === k && roomRole.get(r.id) !== "ceo"))
      .find((r) => (free.get(r.id) ?? 0) > 0);
    if (fb) {
      take(a.id, fb.id, a.role, "fallback");
      continue;
    }
    if (roleRooms[0]) take(a.id, roleRooms[0].id, a.role, "role");
  }
  // 4. legacy assignedAgentIds for agents nothing else placed.
  for (const a of agents) {
    if (out.has(a.id)) continue;
    const r = rooms.find((x) => x.assignedAgentIds?.includes(a.id));
    if (r) take(a.id, r.id, a.role, "legacy");
  }
  return out;
}

/** Ordered rooms to try for a desk (assigned room first, then the role's other rooms, then fallbacks). */
export function roomCandidates(layout: Pick<OfficeLayout, "rooms" | "preset">, role: OfficeRole | null, assigned?: string): string[] {
  const out: string[] = [];
  const add = (id: string | undefined) => id && !out.includes(id) && out.push(id);
  add(assigned);
  if (role) {
    for (const r of layout.rooms) if (roleOfRoom(r, layout.preset) === role) add(r.id);
    for (const k of SPEC_BY_ROLE.get(role)!.fallbackKinds) for (const r of layout.rooms) if (r.kind === k && roleOfRoom(r, layout.preset) !== "ceo") add(r.id);
  }
  return out;
}

/** First room with this role (e.g. the Auditor room, the lobby). */
export function roomWithRole(layout: Pick<OfficeLayout, "rooms" | "preset">, role: OfficeRole): OfficeRoom | undefined {
  const exact = layout.rooms.find((r) => roleOfRoom(r, layout.preset) === role);
  if (exact) return exact;
  const kinds = SPEC_BY_ROLE.get(role)!.fallbackKinds;
  for (const k of kinds) {
    const r = layout.rooms.find((x) => x.kind === k && roleOfRoom(x, layout.preset) !== "ceo");
    if (r) return r;
  }
  return undefined;
}

/**
 * Manually seat an agent (editor / `office` tool). Writes the persistent
 * `roleAssignments` override and mirrors it into `assignedAgentIds` so older
 * consumers agree. roomId null clears the override (role rules apply again).
 * Returns a new layout object; the input is not mutated.
 */
export function assignAgentRoom<L extends Pick<OfficeLayout, "rooms"> & { roleAssignments?: Record<string, string> }>(layout: L, agentId: string, roomId: string | null): L {
  const next = structuredClone(layout) as L;
  const map = { ...(next.roleAssignments ?? {}) };
  for (const r of next.rooms) r.assignedAgentIds = (r.assignedAgentIds ?? []).filter((a) => a !== agentId);
  if (roomId) {
    const r = next.rooms.find((x) => x.id === roomId);
    if (r) r.assignedAgentIds.push(agentId);
    map[agentId] = roomId;
  } else delete map[agentId];
  next.roleAssignments = map;
  return next;
}
