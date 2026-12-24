/**
 * Gateway wiring for workflow triggers: the process-wide manager singleton,
 * started from src/gateway/server-startup.ts.
 */

import { loadConfig } from "../../config/config.js";
import { onAgentEvent } from "../../infra/agent-events.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { isSubagentSessionKey } from "../../sessions/session-key-utils.js";
import { WorkflowRunStore, markRunCompleted, runWorkflow } from "../runner.js";
import type { WorkflowRun } from "../types.js";
import { emitWorkflowAppEvent } from "./app-events.js";
import { WorkflowTriggerManager } from "./manager.js";
import { VaultTriggerSecretStore } from "./secrets.js";
import { resolveStateDir } from "../../config/paths.js";

const log = createSubsystemLogger("workflow").child("triggers");

export const getTriggerStateDir = () => resolveStateDir();

let manager: WorkflowTriggerManager | null = null;
let unsubAgentEvents: (() => void) | null = null;

function allowPrivatePollHosts(): string[] | undefined {
  try {
    const cfg = loadConfig() as {
      hooks?: { workflowTriggers?: { allowPrivatePollHosts?: unknown } };
    };
    const list = cfg.hooks?.workflowTriggers?.allowPrivatePollHosts;
    return Array.isArray(list) ? list.filter((h): h is string => typeof h === "string") : undefined;
  } catch {
    return undefined;
  }
}

async function waitForRun(run: WorkflowRun, timeoutMs: number): Promise<WorkflowRun> {
  const stateDir = getTriggerStateDir();
  if (!run.spawnRunId || run.status === "failed") return run;
  const { waitForAgentJob } = await import("../../gateway/server-methods/agent-job.js");
  const snap = await waitForAgentJob({ runId: run.spawnRunId, timeoutMs });
  if (!snap) return new WorkflowRunStore(stateDir).get(run.id) ?? run;
  let result: string | undefined;
  if (snap.status === "ok" && run.sessionKey) {
    try {
      const { readLatestAssistantReply } = await import("../../agents/tools/agent-step.js");
      result = (await readLatestAssistantReply({ sessionKey: run.sessionKey })) ?? undefined;
    } catch {
      result = undefined;
    }
  }
  return (
    markRunCompleted(stateDir, run.id, {
      status: snap.status === "error" ? "failed" : "completed",
      error: snap.error,
      result,
    }) ?? run
  );
}

export function getWorkflowTriggerManager(): WorkflowTriggerManager {
  if (manager) return manager;
  const stateDir = getTriggerStateDir();
  manager = new WorkflowTriggerManager({
    stateDir,
    secrets: new VaultTriggerSecretStore(stateDir),
    startRun: async ({ workflow, inputs, trigger }) => {
      const { run } = await runWorkflow({
        stateDir,
        workflowId: workflow.id,
        // Only the trigger context and declared inputs come from the event;
        // agent / model / execution mode stay whatever the workflow defines.
        opts: { inputs, trigger },
      });
      return { run };
    },
    waitForRun,
    allowPrivatePollHosts,
    log: { info: (m) => log.info(m), warn: (m) => log.warn(m) },
  });
  return manager;
}

/** Start schedules, polls and app-event subscriptions. Idempotent. */
export function startWorkflowTriggers(): WorkflowTriggerManager {
  const m = getWorkflowTriggerManager();
  m.start();
  if (!unsubAgentEvents) {
    unsubAgentEvents = onAgentEvent((evt) => {
      if (evt.stream !== "lifecycle") return;
      const phase = evt.data?.phase;
      if (phase !== "end" && phase !== "error") return;
      if (!isSubagentSessionKey(evt.sessionKey)) return;
      emitWorkflowAppEvent("subagent.run.finished", {
        runId: evt.runId,
        sessionKey: evt.sessionKey,
        status: phase === "error" ? "error" : "ok",
        error: typeof evt.data?.error === "string" ? evt.data.error : null,
        label: typeof evt.data?.label === "string" ? evt.data.label : undefined,
      });
    });
  }
  log.info("workflow triggers started");
  return m;
}

export function stopWorkflowTriggers(): void {
  manager?.stop();
  unsubAgentEvents?.();
  unsubAgentEvents = null;
}

/** Test hook. */
export function setWorkflowTriggerManagerForTests(next: WorkflowTriggerManager | null): void {
  manager = next;
}
