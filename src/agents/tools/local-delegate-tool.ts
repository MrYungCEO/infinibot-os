import crypto from "node:crypto";
import { Type } from "@sinclair/typebox";
import { loadConfig } from "../../config/config.js";
import { callGateway } from "../../gateway/call.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import {
  buildHandoffPack,
  formatChildResults,
  parseChildResult,
  type ChildResult,
  type HandoffPack,
} from "../../local-runtimes/handoff-pack.js";
import { emitRunStatus, listLocalRunHolds } from "../../local-runtimes/run-gate.js";
import { runtimeForModel } from "../../local-runtimes/runtime.js";
import { AGENT_LANE_SUBAGENT } from "../lanes.js";
import type { AnyAgentTool } from "./common.js";
import { jsonResult } from "./common.js";

const log = createSubsystemLogger("local-delegate");

export const LOCAL_DELEGATE_TOOL = "local_delegate";
export const LOCAL_DELEGATE_MAX_DEPTH = 2;
const MAX_CHILDREN = 4;

const ChildSchema = Type.Object({
  label: Type.Optional(Type.String({ description: "Short name for this child." })),
  goal: Type.String({ description: "What this child must do." }),
  acceptance: Type.Optional(
    Type.Array(Type.String(), { description: "Checks that prove it's done." }),
  ),
  constraints: Type.Optional(Type.Array(Type.String())),
  files: Type.Optional(Type.Array(Type.String(), { description: "Exact file paths it needs." })),
  context: Type.Optional(
    Type.Array(Type.String(), {
      description: "Only the memory / history excerpts this child needs (short).",
    }),
  ),
  tools: Type.Optional(
    Type.Array(Type.String(), { description: "Allowed tools, e.g. read, write, exec." }),
  ),
});

const LocalDelegateSchema = Type.Object({
  children: Type.Array(ChildSchema, { minItems: 1, maxItems: MAX_CHILDREN }),
  timeoutSec: Type.Optional(
    Type.Number({ description: "Max wait for all children (default 3600)." }),
  ),
});

/** Depth encoded in the child session key: agent:<id>:ld<depth>-<id>. */
export function localDelegateDepth(sessionKey: string | undefined): number {
  const m = /:ld(\d+)-[0-9a-f]+$/.exec(sessionKey ?? "");
  return m ? Number(m[1]) : 0;
}

function agentIdOf(sessionKey: string | undefined): string {
  const m = /^agent:([^:]+):/.exec(sessionKey ?? "");
  return m?.[1] ?? "main";
}

function modelWindow(cfg: ReturnType<typeof loadConfig>, provider: string, model: string) {
  const providers = (
    cfg as {
      models?: {
        providers?: Record<
          string,
          { models?: Array<{ id: string; contextWindow?: number; maxTokens?: number }> }
        >;
      };
    }
  ).models?.providers;
  const entry = providers?.[provider]?.models?.find((m) => m.id === model);
  return { contextWindow: entry?.contextWindow ?? 32_768, maxTokens: entry?.maxTokens ?? 4096 };
}

function lastAssistantText(messages: unknown[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as { role?: string; content?: unknown };
    if (m?.role !== "assistant") continue;
    if (typeof m.content === "string") return m.content;
    if (Array.isArray(m.content)) {
      const text = m.content
        .filter((b: { type?: string }) => b?.type === "text")
        .map((b: { text?: string }) => b.text ?? "")
        .join("");
      if (text.trim()) return text;
    }
  }
  return "";
}

type ChildRun = {
  label: string;
  sessionKey: string;
  runId: string;
  pack: HandoffPack;
  startedAt: number;
  result?: ChildResult;
  ms?: number;
};

/**
 * Local parent → local children with a context split. Each child gets a
 * bounded handoff pack sized to its model's window and runs in its own
 * session (its own llama-server slot + KV state). While the children run the
 * parent's slot is saved and released (otherwise a 1-slot server deadlocks:
 * the parent would hold the only slot its children need), then restored.
 */
export function createLocalDelegateTool(opts?: { agentSessionKey?: string }): AnyAgentTool {
  return {
    label: "Local delegate",
    name: LOCAL_DELEGATE_TOOL,
    description:
      "Split work across local sub-agents on the same local model. Give each child a goal, acceptance checks, exact files and only the context it needs; waits for all and returns their RESULTs (summary, changed files, evidence, open issues).",
    parameters: LocalDelegateSchema,
    execute: async (_toolCallId, args, signal) => {
      const params = args as {
        children?: Array<{
          label?: string;
          goal?: string;
          acceptance?: string[];
          constraints?: string[];
          files?: string[];
          context?: string[];
          tools?: string[];
        }>;
        timeoutSec?: number;
      };
      const parentKey = opts?.agentSessionKey;
      const depth = localDelegateDepth(parentKey);
      if (depth >= LOCAL_DELEGATE_MAX_DEPTH) {
        return jsonResult({
          status: "error",
          error: `delegation depth limit (${LOCAL_DELEGATE_MAX_DEPTH}) reached — do the task yourself`,
        });
      }
      const children = (params.children ?? [])
        .filter((c) => c?.goal?.trim())
        .slice(0, MAX_CHILDREN);
      if (!children.length)
        return jsonResult({ status: "error", error: "children[].goal required" });

      const hold = listLocalRunHolds().find((h) => h.sessionKey === parentKey && !h.suspended);
      if (!hold) {
        return jsonResult({
          status: "error",
          error: "local_delegate runs only inside a local-model run (use sessions_spawn otherwise)",
        });
      }
      const cfg = loadConfig();
      const spec = runtimeForModel(cfg, hold.provider, hold.model);
      const win = modelWindow(cfg, hold.provider, hold.model);
      const parallel = spec?.parallel ?? 1;
      const childCtx = Math.floor(win.contextWindow);
      const agentId = agentIdOf(parentKey);
      const modelRef = `${hold.provider}/${hold.model}`;
      const timeoutMs = Math.max(60, params.timeoutSec ?? 3600) * 1000;

      // 1. Build packs (sized to the child's slot window).
      const runs: ChildRun[] = children.map((c, i) => {
        const pack = buildHandoffPack({
          goal: c.goal!,
          acceptance: c.acceptance,
          constraints: c.constraints,
          files: c.files,
          memory: (c.context ?? []).map((text, j) => ({
            source: `ctx${j + 1}`,
            text,
            relevance: -j,
          })),
          allowedTools: c.tools ?? ["read", "write", "edit", "exec"],
          child: {
            contextWindow: childCtx,
            maxTokens: win.maxTokens,
            thinkLevel: "high",
            overheadTokens: Math.min(40_000, Math.floor(childCtx * 0.3)),
          },
          depth,
          maxDepth: LOCAL_DELEGATE_MAX_DEPTH,
        });
        return {
          label: c.label?.trim() || `child ${i + 1}`,
          sessionKey: `agent:${agentId}:ld${depth + 1}-${crypto.randomBytes(4).toString("hex")}`,
          runId: crypto.randomUUID(),
          pack,
          startedAt: 0,
        };
      });

      // 2. Release the parent's slot + lease while children run (no deadlock).
      emitRunStatus(hold.runId, hold.sessionKey, {
        runtimeId: hold.runtimeId,
        phase: "waiting",
        message: `delegating to ${runs.length} local sub-agent(s) · ${parallel} slot(s)`,
      });
      await hold.suspend();
      log.info(
        `parent ${parentKey} suspended; children ${runs.map((r) => `${r.sessionKey}(${r.pack.tokens}/${r.pack.capTokens} tok)`).join(", ")}`,
      );
      try {
        // 3. Launch children (each: pin the model, then an `agent` run).
        for (const r of runs) {
          await callGateway({
            method: "sessions.patch",
            params: { key: r.sessionKey, model: modelRef, spawnedBy: parentKey },
            timeoutMs: 15_000,
          }).catch(async () =>
            callGateway({
              method: "sessions.patch",
              params: { key: r.sessionKey, model: modelRef },
              timeoutMs: 15_000,
            }),
          );
          r.startedAt = Date.now();
          await callGateway({
            method: "agent",
            params: {
              message: r.pack.text,
              sessionKey: r.sessionKey,
              idempotencyKey: r.runId,
              deliver: false,
              lane: AGENT_LANE_SUBAGENT,
              label: r.label,
              spawnedBy: parentKey,
              extraSystemPrompt: `You are a local sub-agent (depth ${depth + 1}/${LOCAL_DELEGATE_MAX_DEPTH}). Use only these tools: ${r.pack.allowedTools.join(", ") || "none"}. Finish with the RESULT block.`,
              timeout: Math.ceil(timeoutMs / 1000),
            },
            timeoutMs: 15_000,
          });
        }
        // 4. Wait for all (each child queues FIFO for a slot).
        const deadline = Date.now() + timeoutMs;
        await Promise.all(
          runs.map(async (r) => {
            for (;;) {
              if (signal?.aborted) throw new Error("aborted");
              const left = deadline - Date.now();
              if (left <= 0) break;
              const w = (await callGateway({
                method: "agent.wait",
                params: { runId: r.runId, timeoutMs: Math.min(60_000, left) },
                timeoutMs: Math.min(60_000, left) + 10_000,
              }).catch(() => ({ status: "timeout" }))) as { status?: string; error?: string };
              if (w.status && w.status !== "timeout") {
                if (w.status === "error")
                  r.result = {
                    status: "failed",
                    summary: w.error ?? "child failed",
                    changed_files: [],
                    evidence: [],
                    open_issues: [w.error ?? "error"],
                  };
                break;
              }
            }
            r.ms = Date.now() - r.startedAt;
            const hist = (await callGateway({
              method: "chat.history",
              params: { sessionKey: r.sessionKey, limit: 20 },
              timeoutMs: 15_000,
            }).catch(() => ({ messages: [] }))) as { messages?: unknown[] };
            const text = lastAssistantText(hist.messages ?? []);
            if (!r.result || text) r.result = parseChildResult(text, r.pack.resultTokens);
            emitRunStatus(hold.runId, hold.sessionKey, {
              runtimeId: hold.runtimeId,
              phase: "waiting",
              message: `${r.label} ${r.result.status} (${runs.filter((x) => x.result).length}/${runs.length})`,
            });
          }),
        );
      } finally {
        // 5. Take the slot back (front of the queue) and restore the parent's KV.
        await hold.resume();
        log.info(`parent ${parentKey} resumed`);
      }
      const merged = formatChildResults(
        runs.map((r) => ({
          label: r.label,
          result: r.result ?? {
            status: "failed",
            summary: "no result",
            changed_files: [],
            evidence: [],
            open_issues: [],
          },
          sessionKey: r.sessionKey,
          ms: r.ms,
        })),
        3000,
      );
      return jsonResult({
        status: runs.every((r) => r.result?.status === "done") ? "done" : "partial",
        depth: depth + 1,
        children: runs.map((r) => ({
          label: r.label,
          sessionKey: r.sessionKey,
          runId: r.runId,
          packTokens: r.pack.tokens,
          packCap: r.pack.capTokens,
          ms: r.ms,
          result: r.result,
        })),
        merged,
      });
    },
  };
}
