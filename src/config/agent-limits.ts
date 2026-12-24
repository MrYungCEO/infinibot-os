import type { InfinibotConfig } from "./types.js";

export const DEFAULT_AGENT_MAX_CONCURRENT = 4;
export const DEFAULT_SUBAGENT_MAX_CONCURRENT = 8;

/**
 * Parallel agents each InfiniBot Cloud plan promises (pricing page + `plans.features.parallel_agents`,
 * users-schema v14): Cloud 4, Pro 8, Agency 24. Keyed by the fleet tier the orchestrator puts in
 * FLEET_TENANT_PLAN (scale = Agency, business = legacy Business). Before 2026-12-02 every Cloud Machine
 * ran the self-host defaults (4 main / 8 sub-agents), so an Agency member got 4 parallel runs, not 24.
 */
const FLEET_PLAN_PARALLEL_AGENTS: Record<string, number> = {
  free: 2,
  starter: 4,
  cloud: 4,
  pro: 8,
  business: 16,
  scale: 24,
  agency: 24,
  ceo: 24,
};

/**
 * The plan's parallel-agent floor on an InfiniBot Cloud Machine, or null off-fleet.
 * FLEET_PARALLEL_AGENTS (set by the orchestrator from the plans row) wins over the built-in table.
 */
export function fleetPlanParallelAgents(env: NodeJS.ProcessEnv = process.env): number | null {
  const explicit = Number(env.FLEET_PARALLEL_AGENTS);
  if (Number.isFinite(explicit) && explicit >= 1) return Math.floor(explicit);
  const plan = env.FLEET_TENANT_PLAN?.trim().toLowerCase();
  if (!plan) return null;
  return FLEET_PLAN_PARALLEL_AGENTS[plan] ?? null;
}

function withPlanFloor(value: number, env: NodeJS.ProcessEnv): number {
  const floor = fleetPlanParallelAgents(env);
  return floor ? Math.max(value, floor) : value;
}

export function resolveAgentMaxConcurrent(
  cfg?: InfinibotConfig,
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = cfg?.agents?.defaults?.maxConcurrent;
  const base =
    typeof raw === "number" && Number.isFinite(raw)
      ? Math.max(1, Math.floor(raw))
      : DEFAULT_AGENT_MAX_CONCURRENT;
  return withPlanFloor(base, env);
}

export function resolveSubagentMaxConcurrent(
  cfg?: InfinibotConfig,
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = cfg?.agents?.defaults?.subagents?.maxConcurrent;
  const base =
    typeof raw === "number" && Number.isFinite(raw)
      ? Math.max(1, Math.floor(raw))
      : DEFAULT_SUBAGENT_MAX_CONCURRENT;
  return withPlanFloor(base, env);
}
