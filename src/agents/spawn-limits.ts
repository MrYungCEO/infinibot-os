/**
 * Spawn-tree limits for sessions_spawn and the CLI coder tools: a maximum
 * depth (default 3) and a per-session cap on runs still in flight (default
 * 12), so agents that can spawn each other can't loop. Configurable via
 * agents.defaults.subagents.{maxDepth,maxChildrenPerSession} and per agent via
 * agents.list[].subagents.{maxDepth,maxChildren}.
 */
import type { InfinibotConfig } from "../config/config.js";
import { normalizeAgentId } from "../routing/session-key.js";
import {
  getSubagentRunBySessionKey,
  isSubagentRunActive,
  listSubagentRunsForRequester,
} from "./subagent-registry.js";

export const DEFAULT_MAX_SPAWN_DEPTH = 3;
export const DEFAULT_MAX_CHILDREN_PER_SESSION = 12;

/** How many spawns deep this session already is (a top-level chat is 0). */
export function resolveSpawnDepth(sessionKey: string | null | undefined): number {
  let key = (sessionKey ?? "").trim();
  let depth = 0;
  const seen = new Set<string>();
  while (key && !seen.has(key) && depth < 50) {
    seen.add(key);
    const run = getSubagentRunBySessionKey(key);
    if (!run) {
      // Not in the registry (e.g. pruned): a subagent-shaped key still counts once.
      if (/(^|:)subagent:/.test(key) && depth === 0) depth = 1;
      break;
    }
    depth += 1;
    key = (run.requesterSessionKey ?? "").trim();
  }
  return depth;
}

export type SpawnLimitRefusal = {
  status: "forbidden";
  error: string;
  limit: "depth" | "fan-out";
  depth?: number;
  maxDepth?: number;
  active?: number;
  maxChildren?: number;
};

function positiveInt(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v >= 1 ? Math.floor(v) : undefined;
}

export function resolveSpawnLimits(cfg: InfinibotConfig | undefined, agentId?: string) {
  const defaults = cfg?.agents?.defaults?.subagents as
    | { maxDepth?: number; maxChildrenPerSession?: number }
    | undefined;
  const id = agentId ? normalizeAgentId(agentId) : undefined;
  const entry = id
    ? (cfg?.agents?.list ?? []).find((a) => a?.id && normalizeAgentId(a.id) === id)
    : undefined;
  const own = entry?.subagents as { maxDepth?: number; maxChildren?: number } | undefined;
  return {
    maxDepth:
      positiveInt(own?.maxDepth) ?? positiveInt(defaults?.maxDepth) ?? DEFAULT_MAX_SPAWN_DEPTH,
    maxChildren:
      positiveInt(own?.maxChildren) ??
      positiveInt(defaults?.maxChildrenPerSession) ??
      DEFAULT_MAX_CHILDREN_PER_SESSION,
  };
}

/**
 * Refuses a spawn that would go deeper than maxDepth or start more than
 * maxChildren concurrent runs from one session. null = go ahead.
 */
export function checkSpawnLimits(params: {
  cfg?: InfinibotConfig;
  requesterSessionKey?: string | null;
  requesterAgentId?: string;
  /** Runs accepted but still launching (fast-accept spawns, not in the registry yet). */
  extraActive?: number;
}): SpawnLimitRefusal | null {
  const key = (params.requesterSessionKey ?? "").trim();
  if (!key) return null;
  const { maxDepth, maxChildren } = resolveSpawnLimits(params.cfg, params.requesterAgentId);
  const depth = resolveSpawnDepth(key);
  if (depth + 1 > maxDepth) {
    return {
      status: "forbidden",
      limit: "depth",
      depth,
      maxDepth,
      error:
        `Spawn refused: this run is already ${depth} level${depth === 1 ? "" : "s"} deep and the ` +
        `limit is ${maxDepth} (agents.defaults.subagents.maxDepth). Finish the work here or ` +
        `report back to the agent that started you.`,
    };
  }
  const active =
    listSubagentRunsForRequester(key).filter(isSubagentRunActive).length +
    Math.max(0, params.extraActive ?? 0);
  if (active >= maxChildren) {
    return {
      status: "forbidden",
      limit: "fan-out",
      active,
      maxChildren,
      error:
        `Spawn refused: ${active} runs started from this session are still running (limit ` +
        `${maxChildren}). Wait for some with subagents_wait, then try again.`,
    };
  }
  return null;
}
