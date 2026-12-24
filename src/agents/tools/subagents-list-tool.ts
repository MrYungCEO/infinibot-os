/**
 * Sub-Agents List Tool
 *
 * The one reliable answer to "which agents are running and what are they
 * doing?": every coder / sub-agent run on this gateway (claude / codex /
 * opencode / grok coders, sessions_spawn), whoever started it — this chat,
 * another chat, an MCP client such as an external Claude Code orchestrator,
 * cron or voice.
 *
 * It used to always pass the caller's own session as `requesterSessionKey`,
 * so a chat agent only ever saw runs IT had spawned and reported "0 active"
 * while a coder started over MCP was live (11-04).
 */

import { Type } from "@sinclair/typebox";

import { callGateway } from "../../gateway/call.js";
import { isSubagentSessionKey } from "../../routing/session-key.js";
import { stringEnum } from "../schema/typebox.js";
import type { AnyAgentTool } from "./common.js";
import { jsonResult } from "./common.js";

const SubagentsListToolSchema = Type.Object({
  // "all" (default for a top-level chat/agent) = every run on the gateway,
  // whoever spawned it. "mine" = only runs this session spawned (default when
  // the caller is itself a sub-agent watching its own children).
  scope: Type.Optional(stringEnum(["all", "mine"] as const)),
  includeCompleted: Type.Optional(Type.Boolean()),
  limit: Type.Optional(Type.Number({ minimum: 1, maximum: 50 })),
  // Default = compact: status, progress, task summary, current checkpoint and
  // last update. verbose:true adds checkpoints + recent update history.
  verbose: Type.Optional(Type.Boolean()),
  // Epoch ms. When set, the server only returns updates newer than this.
  // Use the previous call's `serverTime` to do diff-style polling.
  since: Type.Optional(Type.Number({ minimum: 0 })),
});

type ServerSubagent = {
  runId: string;
  sessionKey: string;
  requesterSessionKey?: string;
  label?: string;
  task: string;
  status: string;
  progress: number;
  checkpoints: string[];
  currentCheckpoint?: string;
  createdAt: number;
  startedAt?: number;
  endedAt?: number;
  lastUpdateAt: number;
  outcome?: { status: string; error?: string };
  recentUpdates: Array<{ status: string; message: string; progress?: number; timestamp: number }>;
  lastActivity?: { kind: string; label: string; at: number };
  coderBackend?: string;
  kanbanTaskId?: string;
  remote?: boolean;
  nodeId?: string;
};

type ServerList = {
  ok: boolean;
  subagents?: ServerSubagent[];
  total?: number;
  serverTime?: number;
  error?: string;
};

const TERMINAL_STATUSES = new Set([
  "completed",
  "complete",
  "done",
  "failed",
  "error",
  "cancelled",
  "canceled",
  "killed",
  "timeout",
  "timed_out",
  "interrupted",
]);

/** A run is live while it has no end time, no outcome and no terminal status. */
export function isLiveSubagent(sa: Pick<ServerSubagent, "status" | "endedAt" | "outcome">) {
  return !sa.endedAt && !sa.outcome && !TERMINAL_STATUSES.has(String(sa.status).toLowerCase());
}

/** Loose session-key equality: keys are stored with and without the agent prefix. */
function sameSession(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  const x = a.trim().toLowerCase();
  const y = b.trim().toLowerCase();
  return x === y || x.endsWith(`:${y}`) || y.endsWith(`:${x}`);
}

/** Human label for who started a run. */
export function describeRequester(key: string | undefined): string | undefined {
  if (!key) return undefined;
  const k = key.toLowerCase();
  if (k.includes(":mcp")) return `MCP client (${key})`;
  if (k.includes(":subagent:")) return `sub-agent (${key})`;
  if (k.includes(":cron:")) return `cron (${key})`;
  if (k.includes("voice")) return `voice (${key})`;
  return key;
}

export function formatAge(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "?";
  if (ms < 1000) return "<1s";
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  if (minutes < 60) return `${minutes}m ${remainingSeconds}s`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return `${hours}h ${remainingMinutes}m`;
}

function trimTask(task: string | undefined, max = 200): string | undefined {
  if (!task) return undefined;
  const one = task.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

/** Compact row: enough to answer "what is it working on" without verbose. */
export function formatSubagentRow(
  sa: ServerSubagent,
  opts: { now: number; callerKey?: string; verbose: boolean },
): Record<string, unknown> {
  const started = sa.startedAt || sa.createdAt;
  const tail =
    sa.recentUpdates && sa.recentUpdates.length > 0
      ? sa.recentUpdates[sa.recentUpdates.length - 1]
      : undefined;
  const live = isLiveSubagent(sa);
  const row: Record<string, unknown> = {
    runId: sa.runId,
    label: sa.label || "(unnamed)",
    live,
    status: sa.status,
    progress: sa.progress,
    task: trimTask(sa.task),
    currentCheckpoint: sa.currentCheckpoint,
    lastUpdate: tail?.message,
    age: formatAge((sa.endedAt ?? opts.now) - started),
    lastUpdateAgo: sa.lastUpdateAt ? formatAge(opts.now - sa.lastUpdateAt) : undefined,
    lastActivity: sa.lastActivity
      ? {
          kind: sa.lastActivity.kind,
          label: sa.lastActivity.label,
          ago: formatAge(opts.now - sa.lastActivity.at),
        }
      : undefined,
    backend: sa.coderBackend,
    startedBy: describeRequester(sa.requesterSessionKey),
    mine: sameSession(sa.requesterSessionKey, opts.callerKey),
    outcome: sa.outcome,
    kanbanTaskId: sa.kanbanTaskId,
    sessionKey: sa.sessionKey,
    ...(sa.remote ? { remote: true, nodeId: sa.nodeId } : {}),
  };
  if (opts.verbose) {
    row.taskFull = sa.task;
    row.checkpoints = sa.checkpoints;
    row.recentUpdates = sa.recentUpdates;
  }
  return row;
}

export function createSubagentsListTool(opts?: { agentSessionKey?: string }): AnyAgentTool {
  return {
    label: "Sub-Agents",
    name: "subagents_list",
    description: `Status board of ALL sub-agent / coder runs on this gateway — claude/codex/opencode/grok coders and sessions_spawn runs — no matter who started them (this chat, another chat, an MCP client like an external Claude Code orchestrator, cron, voice).

USE THIS for "which agents are running?", "what are the agents working on?", "is anything still running?". Do NOT answer that from sessions_list — sessions are chat windows/connections, not work.

Each row: label, live (true = still running), status, progress %, task (what it was asked to do), currentCheckpoint, lastUpdate, age, lastUpdateAgo, backend, startedBy, mine (did this session spawn it). Live runs come first. Recently finished runs stay listed for a short grace window (live:false) — say they just finished. includeCompleted:true adds older finished runs.

scope: "all" (default) = every run; "mine" = only runs this session spawned.
verbose:true adds checkpoints + recent update history (bigger payload).
Token-aware polling: pass the returned serverTime back as \`since\` to get only new updates. Sub-agents ping you on completion — don't poll in a loop.

Returns: { live, total, subagents:[...], scope, serverTime, note? }`,
    parameters: SubagentsListToolSchema,
    execute: async (_toolCallId, args) => {
      const params = args as Record<string, unknown>;
      const callerKey = opts?.agentSessionKey;
      const defaultScope = isSubagentSessionKey(callerKey) ? "mine" : "all";
      const scope = params.scope === "mine" || params.scope === "all" ? params.scope : defaultScope;
      const includeCompleted = params.includeCompleted === true;
      const limit =
        typeof params.limit === "number" && params.limit > 0 ? Math.min(params.limit, 50) : 20;
      const verbose = params.verbose === true;
      const since = typeof params.since === "number" && params.since > 0 ? params.since : undefined;

      const fetchList = (requesterSessionKey: string | undefined, max: number) =>
        callGateway({
          method: "subagents.list",
          params: {
            requesterSessionKey,
            includeCompleted,
            limit: max,
            // The server's compact mode drops every update, so ask for a
            // one-update tail instead: it carries the latest progress
            // message ("what is it doing right now").
            compact: false,
            since,
            updatesTail: verbose ? 3 : 1,
          },
          timeoutMs: 10_000,
        }) as Promise<ServerList>;

      try {
        const result = await fetchList(
          scope === "mine" ? callerKey : undefined,
          // Over-fetch so live runs aren't cut by recently-finished ones.
          Math.min(limit * 2, 100),
        );

        if (!result.ok) {
          return jsonResult({
            status: "error",
            error: result.error || "Failed to list sub-agents",
          });
        }

        const now = Date.now();
        const all = (result.subagents || []).map((sa) =>
          formatSubagentRow(sa, { now, callerKey, verbose }),
        );
        // Live first, then most recently updated (server order).
        const ordered = [...all.filter((r) => r.live), ...all.filter((r) => !r.live)];
        const subagents = ordered.slice(0, limit);
        const live = all.filter((r) => r.live).length;

        // "mine" came back empty-handed: say whether other requesters have
        // live runs so the agent never reports "nothing running" by mistake.
        let elsewhere: Record<string, unknown>[] | undefined;
        if (scope === "mine" && live === 0) {
          try {
            const global = await fetchList(undefined, 50);
            if (global.ok) {
              elsewhere = (global.subagents || [])
                .filter((sa) => isLiveSubagent(sa))
                .slice(0, 10)
                .map((sa) => formatSubagentRow(sa, { now, callerKey, verbose: false }));
            }
          } catch {
            /* the scoped answer still stands */
          }
        }

        const notes: string[] = [];
        if (live === 0 && !elsewhere?.length) {
          notes.push(
            scope === "all"
              ? "No sub-agent or coder runs are live on this gateway right now."
              : "None of this session's runs are live.",
          );
        }
        if (elsewhere?.length) {
          notes.push(
            `${elsewhere.length} run(s) started by other sessions/clients are live — see elsewhere. Call again with scope:"all" for the full board.`,
          );
        }

        return jsonResult({
          status: "ok",
          scope,
          live,
          // Back-compat alias for older prompts/consumers.
          active: live,
          total: result.total,
          subagents,
          ...(elsewhere?.length ? { elsewhere } : {}),
          ...(notes.length ? { note: notes.join(" ") } : {}),
          serverTime: result.serverTime,
          // Echo the since cursor used so the caller can chain calls.
          since,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return jsonResult({
          status: "error",
          error: message,
        });
      }
    },
  };
}
