import { Type } from "@sinclair/typebox";

import { loadConfig } from "../../config/config.js";
import {
  DEFAULT_AGENT_ID,
  normalizeAgentId,
  parseAgentSessionKey,
} from "../../routing/session-key.js";
import { resolveAgentConfig } from "../agent-scope.js";
import { resolveAllowedSpawnTargets } from "../orchestration-access.js";
import { coderReadiness } from "../coder-install/readiness.js";
import type { CoderBackendId } from "../coder-backend/types.js";
import type { AnyAgentTool } from "./common.js";
import { jsonResult } from "./common.js";
import { resolveInternalSessionKey, resolveMainSessionAlias } from "./sessions-helpers.js";

const AgentsListToolSchema = Type.Object({});

const CLI_CODERS: Array<{
  backend: CoderBackendId;
  tool: string;
  name: string;
}> = [
  { backend: "claude-code", tool: "claude_coder", name: "Claude Code" },
  { backend: "codex", tool: "codex_coder", name: "Codex" },
  { backend: "opencode", tool: "opencode_coder", name: "OpenCode" },
  { backend: "grok", tool: "grok_coder", name: "Grok Build" },
  { backend: "gemini", tool: "claude_coder", name: "Gemini CLI" },
];

/** Per-CLI readiness; never a dead end: a CLI that can't run says how to connect it. */
export function listCliCoders() {
  return CLI_CODERS.map((c) => {
    let r: { usable: boolean; installed: boolean; reason?: string };
    try {
      r = coderReadiness(c.backend);
    } catch {
      r = { usable: true, installed: true };
    }
    return {
      backend: c.backend,
      tool: c.tool,
      ...(c.backend === "gemini" ? { args: { backend: "gemini" } } : {}),
      name: c.name,
      ready: r.usable,
      installed: r.installed,
      ...(r.usable
        ? {}
        : {
            reason: r.reason,
            connect:
              `${r.reason ?? `${c.name} can't run here`}. Offer the user a one-click fix with ` +
              `offer_setup {kind:"connection", id:"coders"} ("${r.reason ?? c.name}: Connect"); meanwhile ${c.tool} still runs the ` +
              `task on the built-in agent.`,
          }),
    };
  });
}

type AgentListEntry = {
  id: string;
  name?: string;
  configured: boolean;
};

export function createAgentsListTool(opts?: {
  agentSessionKey?: string;
  /** Explicit agent ID override for cron/hook sessions. */
  requesterAgentIdOverride?: string;
}): AnyAgentTool {
  return {
    label: "Agents",
    name: "agents_list",
    description:
      "List the agents you can spawn with sessions_spawn (agentId) and the CLI coders you can start (claude_coder / codex_coder / opencode_coder / grok_coder), with whether each CLI is ready on this machine.",
    parameters: AgentsListToolSchema,
    execute: async () => {
      const cfg = loadConfig();
      const { mainKey, alias } = resolveMainSessionAlias(cfg);
      const requesterInternalKey =
        typeof opts?.agentSessionKey === "string" && opts.agentSessionKey.trim()
          ? resolveInternalSessionKey({
              key: opts.agentSessionKey,
              alias,
              mainKey,
            })
          : alias;
      const requesterAgentId = normalizeAgentId(
        opts?.requesterAgentIdOverride ??
          parseAgentSessionKey(requesterInternalKey)?.agentId ??
          DEFAULT_AGENT_ID,
      );

      // No list = any configured agent (orchestration by default).
      const allowAgents = resolveAllowedSpawnTargets(
        resolveAgentConfig(cfg, requesterAgentId)?.subagents?.allowAgents,
      );
      const allowAny = allowAgents.some((value) => value.trim() === "*");
      const allowSet = new Set(
        allowAgents
          .filter((value) => value.trim() && value.trim() !== "*")
          .map((value) => normalizeAgentId(value)),
      );

      // Archived agents (agents page) are not offered as spawn targets.
      const configuredAgents = (Array.isArray(cfg.agents?.list) ? cfg.agents?.list : []).filter(
        (entry) => entry?.archived !== true,
      );
      const configuredIds = configuredAgents.map((entry) => normalizeAgentId(entry.id));
      const configuredNameMap = new Map<string, string>();
      for (const entry of configuredAgents) {
        const name = entry?.name?.trim() ?? "";
        if (!name) continue;
        configuredNameMap.set(normalizeAgentId(entry.id), name);
      }

      const allowed = new Set<string>();
      allowed.add(requesterAgentId);
      if (allowAny) {
        for (const id of configuredIds) allowed.add(id);
      } else {
        for (const id of allowSet) allowed.add(id);
      }

      const all = Array.from(allowed);
      const rest = all.filter((id) => id !== requesterAgentId).sort((a, b) => a.localeCompare(b));
      const ordered = [requesterAgentId, ...rest];
      const agents: AgentListEntry[] = ordered.map((id) => ({
        id,
        name: configuredNameMap.get(id),
        configured: configuredIds.includes(id),
      }));

      return jsonResult({
        requester: requesterAgentId,
        allowAny,
        agents,
        cliCoders: listCliCoders(),
      });
    },
  };
}
