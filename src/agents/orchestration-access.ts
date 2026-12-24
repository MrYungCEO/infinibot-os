/**
 * Orchestration by default.
 *
 * Every agent (core, roster, plugin-contributed and agents created later) may
 * spawn other agents and every installed CLI coder, and follow up on the runs
 * it started. The tools that make this possible form the built-in
 * `group:orchestration` tool group (Gemini has no coder tool of its own; it runs
 * through claude_coder's `backend` choice). It is granted at policy-resolution time,
 * so hand-kept allowlists that predate a tool can never leave an agent saying
 * "Claude isn't available": no config rewrite is needed for it to work, on
 * local installs, desktop and cloud tenants alike.
 *
 * The grant is NOT given:
 * - when the agent denies `group:orchestration`, `*`, or sets
 *   `tools.orchestration.enabled: false` (single names it denies are dropped);
 * - in shared rooms (`<channel>:group:<id>` / `<channel>:channel:<id>`, e.g. a
 *   Discord server or a customer group chat) unless the agent sets
 *   `tools.orchestration.sharedRooms: true`;
 * - to untrusted (non-owner) senders: pi-tools.trust replaces their tool set;
 * - through the tight `minimal` / `doc-agent` profiles.
 *
 * Spawning still goes through every existing safeguard (plan gate, memory
 * admission, concurrency lanes, approvals). On top of those, checkSpawnLimits()
 * (src/agents/spawn-limits.ts)
 * stops runaway spawn trees: a maximum depth (default 3) and a per-session
 * fan-out cap on runs still in flight (default 12).
 */
import { isSharedSessionKey } from "./owner-access.js";
import { expandToolGroups, normalizeToolName, TOOL_GROUPS } from "./tool-policy.js";

/** The built-in orchestration tool group (canonical names; defined in tool-policy.ts). */
export const ORCHESTRATION_TOOLS: readonly string[] = TOOL_GROUPS["group:orchestration"];

export const ORCHESTRATION_GROUP = "group:orchestration";

/** Profiles that never receive the default grant. */
const NO_GRANT_PROFILES = new Set(["minimal", "doc-agent"]);

type AgentLike = {
  id?: string;
  tools?: {
    profile?: string;
    allow?: string[];
    deny?: string[];
    orchestration?: { enabled?: boolean; sharedRooms?: boolean };
  };
};

function deniedNames(deny: Array<string | undefined> | undefined): Set<string> {
  const list = (deny ?? []).filter((v): v is string => typeof v === "string");
  const out = new Set(list.map(normalizeToolName));
  for (const name of expandToolGroups(list)) out.add(normalizeToolName(name));
  return out;
}

export type OrchestrationGrant = {
  /** Tool names added on top of the agent's own lists. */
  names: string[];
  /** Why nothing (or less) was granted; for the agents-page preview. */
  reason?: "denied" | "disabled" | "shared-room" | "profile";
};

/** The orchestration tools this agent gets by default in this session. */
export function resolveOrchestrationGrant(params: {
  agent?: AgentLike;
  sessionKey?: string | null;
  globalDeny?: string[];
  profile?: string;
}): OrchestrationGrant {
  const tools = params.agent?.tools;
  if (tools?.orchestration?.enabled === false) return { names: [], reason: "disabled" };
  const profile = params.profile ?? tools?.profile;
  if (profile && NO_GRANT_PROFILES.has(profile)) return { names: [], reason: "profile" };
  const deny = deniedNames([...(tools?.deny ?? []), ...(params.globalDeny ?? [])]);
  if (deny.has("*") || deny.has(ORCHESTRATION_GROUP)) return { names: [], reason: "denied" };
  if (isSharedSessionKey(params.sessionKey) && tools?.orchestration?.sharedRooms !== true) {
    return { names: [], reason: "shared-room" };
  }
  const names = ORCHESTRATION_TOOLS.filter((n) => !deny.has(n));
  return {
    names: [...names],
    reason: names.length < ORCHESTRATION_TOOLS.length ? "denied" : undefined,
  };
}

/**
 * Default spawn targets: an agent with no `subagents.allowAgents` may spawn any
 * configured agent ("*"). An explicit list (the agents page's "Allowed spawn
 * targets") is respected as-is; an empty list means "only itself".
 */
export function resolveAllowedSpawnTargets(allowAgents: string[] | undefined): string[] {
  return Array.isArray(allowAgents) ? allowAgents : ["*"];
}

// ── Config migration ───────────────────────────────────────────────────────

/** Marker written on each agent once the orchestration default was recorded. */
export const ORCHESTRATION_MIGRATION = "2026-11-14";

/**
 * Records the orchestration default in each agent's own config so the agents
 * page shows it ticked: an agent with a hand-kept `tools.allow` gets
 * `group:orchestration` appended once. The runtime grant works without this
 * (resolveOrchestrationGrant); the migration only makes the config honest.
 *
 * A hand-kept `subagents.allowAgents` list (e.g. a roster's delegatesTo) gains
 * "*" the same way: named delegates stay listed, every agent becomes reachable.
 *
 * Idempotent: `_orchestration` marks a processed agent, so an owner who later
 * removes the group (the agents page writes an explicit deny) keeps that
 * choice. Agents that deny it, are turned off, or have no allowlist (every
 * tool already passes) are only marked.
 */
export function migrateOrchestrationDefaults<T>(cfg: T): T {
  const agents = (cfg as { agents?: { list?: unknown } } | undefined)?.agents;
  const list = agents?.list;
  if (!Array.isArray(list)) return cfg;
  let changed = false;
  const next = list.map((raw) => {
    const entry = raw as Record<string, unknown> | null;
    if (!entry || typeof entry !== "object" || typeof entry.id !== "string") return raw;
    if (typeof entry._orchestration === "string") return raw;
    changed = true;
    const tools = (entry.tools ?? undefined) as AgentLike["tools"] | undefined;
    const grant = resolveOrchestrationGrant({ agent: { id: entry.id, tools } });
    const allow = Array.isArray(tools?.allow) ? tools!.allow : undefined;
    const marked: Record<string, unknown> = {
      ...entry,
      _orchestration: ORCHESTRATION_MIGRATION,
    };
    // Spawn targets: a hand-kept delegates list keeps its names (listed first)
    // and gains "*", so the agent can reach every other agent too.
    const sub = entry.subagents as { allowAgents?: unknown } | undefined;
    if (
      grant.reason !== "disabled" &&
      Array.isArray(sub?.allowAgents) &&
      sub!.allowAgents.length > 0 &&
      !sub!.allowAgents.some((v) => String(v).trim() === "*")
    ) {
      marked.subagents = {
        ...sub,
        allowAgents: ["*", ...(sub!.allowAgents as string[])],
      };
    }
    if (!allow || allow.length === 0 || grant.names.length === 0 || grant.reason === "denied") {
      return marked;
    }
    const have = new Set(expandToolGroups(allow).map(normalizeToolName));
    if (have.has("*") || allow.map(normalizeToolName).includes(ORCHESTRATION_GROUP)) return marked;
    marked.tools = { ...tools, allow: [...allow, ORCHESTRATION_GROUP] };
    return marked;
  });
  if (!changed) return cfg;
  return { ...(cfg as object), agents: { ...agents, list: next } } as T;
}
