/**
 * Group chat → inline agent mesh: map a member reply's activity ledger to the
 * spawn refs `<ib-chat-agent-mesh>` renders.
 *
 * Group messages carry compact `ToolActivity` entries, not the full tool-result
 * JSON, so `extractSpawns` cannot be used here. A spawn is any entry with a
 * non-empty `spawnedRunId`. Pure (unit-tested in mesh-spawns.test.ts).
 */
import type { ToolActivity } from "../../../../../src/shared/group-chat/activity.js";
import { normalizeToolName, type MeshBackend, type SpawnRef } from "../../chat/agent-mesh-logic";

const TOOL_BACKENDS: Record<string, MeshBackend> = {
  claude_coder: "claude-code",
  codex_coder: "codex",
  opencode_coder: "opencode",
  grok_coder: "grok",
  gemini_coder: "gemini",
  sessions_spawn: "agent",
};

export function spawnsFromActivity(activity: readonly ToolActivity[] | null | undefined): SpawnRef[] {
  const out: SpawnRef[] = [];
  const seen = new Set<string>();
  for (const a of activity ?? []) {
    const runId = typeof a?.spawnedRunId === "string" ? a.spawnedRunId.trim() : "";
    if (!runId || seen.has(runId)) continue;
    seen.add(runId);
    const tool = normalizeToolName(a.tool);
    out.push({
      runId,
      label: (a.summary ?? "").trim() || "Sub-agent",
      backend: TOOL_BACKENDS[tool] ?? "agent",
      tool,
    });
  }
  return out;
}
