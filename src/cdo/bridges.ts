/**
 * CDO bridges to the rest of the gateway, each swappable in tests:
 *   - kanban: every request is mirrored as a task in the "CDO — Requests"
 *     project (status + evidence notes), so it shows on the board.
 *   - wakeAgent: start a turn in the CDO agent's contact chat (the watchdog
 *     and the "agent" remediation use it) — the owner sees the work in chat.
 *   - runState: the verification/run registry view of a linked run.
 */

import { randomUUID } from "node:crypto";

import { agentContactSessionKey } from "../shared/agent-contacts/keys.js";
import type { CdoRequest, CdoRequestStatus } from "./types.js";

export const CDO_KANBAN_PROJECT = "CDO — Requests";

export type CdoKanban = {
  createTask: (r: CdoRequest) => Promise<string | null>;
  setStatus: (taskId: string, status: CdoRequestStatus) => Promise<boolean>;
  appendNote: (taskId: string, note: string) => Promise<boolean>;
};

export type RunState = {
  state: string;
  terminal: boolean;
  ok: boolean;
  reasons: string[];
  /** Still running but past its deadline. */
  overdue?: boolean;
};

let kanbanOverride: CdoKanban | null = null;
let wakeOverride:
  | ((agentId: string, message: string) => Promise<{ ok: boolean; detail: string }>)
  | null = null;
let runStateOverride: ((runId: string) => RunState | null) | null = null;

export function setCdoBridgesForTests(b: {
  kanban?: CdoKanban | null;
  wake?: ((agentId: string, message: string) => Promise<{ ok: boolean; detail: string }>) | null;
  runState?: ((runId: string) => RunState | null) | null;
}): void {
  if (b.kanban !== undefined) kanbanOverride = b.kanban;
  if (b.wake !== undefined) wakeOverride = b.wake;
  if (b.runState !== undefined) runStateOverride = b.runState;
}

export function kanbanStatusFor(status: CdoRequestStatus): string {
  switch (status) {
    case "accepted":
      return "todo";
    case "in_progress":
    case "blocked":
      return "in_progress";
    case "verifying":
    case "failed":
      return "review";
    case "monitoring":
    case "done":
      return "done";
    case "cancelled":
      return "cancelled";
  }
}

const realKanban: CdoKanban = {
  async createTask(r) {
    const k = await import("../agents/tools/kanban-tool.js");
    const { getSettings, updateSettings } = await import("./store.js");
    // Resolving the project scans the whole board (slow with Notion): once.
    let projectId = getSettings().kanbanProjectId;
    if (!projectId) {
      const project = await k.findOrCreateProject(CDO_KANBAN_PROJECT, {
        description:
          "Every request the Chief Development Officer accepts: acceptance criteria, status and evidence.",
      });
      projectId = project?.projectId;
      if (projectId) updateSettings({ kanbanProjectId: projectId });
    }
    const criteria = r.criteria.map((c) => `- [ ] ${c.text}`).join("\n");
    const created = await k.mcpCreateTask({
      title: `[CDO] ${r.title}`,
      ...(projectId ? { projectId } : {}),
      description: `${r.ask}\n\nCDO request ${r.id}\n\nAcceptance criteria:\n${criteria || "- (to be written)"}`,
      status: kanbanStatusFor(r.status),
      priority: r.priority,
      assignee: "cdo",
    });
    return created?.id ?? null;
  },
  async setStatus(taskId, status) {
    const k = await import("../agents/tools/kanban-tool.js");
    return k.mcpUpdateTask(taskId, { status: kanbanStatusFor(status) });
  },
  async appendNote(taskId, note) {
    const k = await import("../agents/tools/kanban-tool.js");
    return k.mcpAppendTaskNote(taskId, note);
  },
};

export function cdoKanban(): CdoKanban {
  return kanbanOverride ?? realKanban;
}

export async function wakeCdoAgent(
  agentId: string,
  message: string,
): Promise<{ ok: boolean; detail: string }> {
  if (wakeOverride) return wakeOverride(agentId, message);
  try {
    const { callGateway } = await import("../gateway/call.js");
    const res = (await callGateway({
      method: "agent",
      params: {
        message,
        // The CDO's contact chat — the same conversation the owner opens from
        // the sidebar, so watchdog/incident work is visible where they talk to it.
        sessionKey: agentContactSessionKey(agentId),
        idempotencyKey: `cdo-${randomUUID()}`,
        deliver: false,
        label: "CDO watchdog",
      },
      timeoutMs: 30_000,
    })) as { runId?: string };
    return { ok: true, detail: `woke ${agentId}${res?.runId ? ` (run ${res.runId})` : ""}` };
  } catch (err) {
    return {
      ok: false,
      detail: `could not wake ${agentId}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

const FAIL_STATES = new Set([
  "failed",
  "stalled",
  "unverified",
  "blocked",
  "needs_input",
  "needs_owner",
  "rejected",
  "error",
  "timeout",
]);
const OK_STATES = new Set(["verified", "accepted"]);

export function readRunState(runId: string): RunState | null {
  const reader = runStateOverride ?? liveRunStateReader;
  return reader ? reader(runId) : null;
}

let liveRunStateReader: ((runId: string) => RunState | null) | null = null;

/** Wire the real run/verification registries (service start; keeps imports lazy). */
export async function initLiveRunStateReader(): Promise<void> {
  if (liveRunStateReader) return;
  const [{ getRecord }, { getSubagentRun }] = await Promise.all([
    import("../verification/store.js"),
    import("../agents/subagent-registry.js"),
  ]);
  liveRunStateReader = (runId) => {
    const rec = getRecord(runId);
    const run = getSubagentRun(runId);
    if (!rec && !run) return null;
    if (rec) {
      const state = String(rec.state);
      const reasons = [
        ...((rec as { review?: { reasons?: string[] } }).review?.reasons ?? []),
        ...((rec as { attempts?: Array<{ reasons?: string[] }> }).attempts?.at(-1)?.reasons ?? []),
      ].slice(0, 8);
      const terminal = OK_STATES.has(state) || FAIL_STATES.has(state);
      if (terminal) return { state, terminal, ok: OK_STATES.has(state), reasons };
    }
    if (run) {
      if (run.endedAt) {
        const st = run.outcome?.status ?? "unknown";
        const ok = st === "ok" && !rec; // with a record, wait for its verdict
        if (rec) return { state: String(rec.state), terminal: false, ok: false, reasons: [] };
        return {
          state: st === "ok" ? "completed" : st,
          terminal: true,
          ok,
          reasons: run.outcome?.error ? [run.outcome.error] : [],
        };
      }
      const overdue =
        typeof run.expectedEndByMs === "number" && Date.now() > run.expectedEndByMs + 10 * 60_000;
      return {
        state: "running",
        terminal: false,
        ok: false,
        reasons: [],
        ...(overdue ? { overdue } : {}),
      };
    }
    return { state: String(rec!.state), terminal: false, ok: false, reasons: [] };
  };
}

export function isFailState(s: string): boolean {
  return FAIL_STATES.has(s);
}
