/**
 * Gateway wiring for flows: real approvals, AI, SSRF-guarded HTTP and vault
 * secrets. Tests use src/flows/engine.ts with fakes instead.
 */
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { createApprovalRequest, waitForApprovalRequest } from "../autonomy/approval-registry.js";
import { assertPublicHostname } from "../infra/net/ssrf.js";
import { FLOW_LIMITS } from "../shared/flows/types.js";
import type { TriggerRunContext } from "../workflows/triggers/types.js";
import { getWorkflowTriggerManager, getTriggerStateDir } from "../workflows/triggers/runtime.js";
import type { Workflow, WorkflowRun } from "../workflows/types.js";
import type { ApprovalOutcome, FlowEngineDeps } from "./engine.js";
import { startFlowRun, type FlowInputFile } from "./service.js";

/** Named flow secrets live in the same encrypted vault as trigger secrets, under `vault:flow_<name>`. */
export function flowSecretRef(name: string): string {
  if (name.startsWith("env:") || name.startsWith("vault:")) return name;
  return `vault:flow_${name.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64)}`;
}

async function aiComplete(prompt: string): Promise<string> {
  const { loadConfig } = await import("../config/config.js");
  const { runEmbeddedPiAgent } = await import("../agents/pi-embedded-runner.js");
  const cfg = loadConfig() as {
    agents?: { defaults?: { model?: { primary?: string }; workspace?: string } };
  };
  const primary = cfg.agents?.defaults?.model?.primary;
  const [provider, ...rest] = typeof primary === "string" ? primary.split("/") : [];
  const model = rest.join("/");
  if (!provider || !model) throw new Error("No default AI model is set on this InfiniBot.");
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "infinibot-flow-ai-"));
  try {
    const result = (await runEmbeddedPiAgent({
      sessionId: `flow-ai-${Date.now()}`,
      sessionFile: path.join(tmp, "session.json"),
      workspaceDir: cfg.agents?.defaults?.workspace ?? process.cwd(),
      config: cfg,
      prompt: `Answer in plain text, short. Do not call tools.\n\n${prompt}`,
      timeoutMs: 60_000,
      runId: `flow-ai-${Date.now()}`,
      provider,
      model,
      authProfileIdSource: "auto",
      disableTools: true,
    } as never)) as { payloads?: Array<{ text?: string }> };
    return (result.payloads ?? [])
      .map((p) => p.text ?? "")
      .join("")
      .trim();
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

export function gatewayFlowDeps(): StartDeps {
  const manager = getWorkflowTriggerManager();
  return {
    getSecret: (name) => manager.secretStore.get(flowSecretRef(name)),
    requestApproval: async ({ title, summary, details, nodeId }) => {
      const rec = createApprovalRequest({
        source: "custom",
        title,
        summary,
        details,
        risk: "high",
        options: ["approve", "deny"],
        timeoutMs: FLOW_LIMITS.approvalTimeoutMs,
        sourceRef: { kind: "flow", nodeId },
        resumable: false,
      });
      return {
        id: rec.id,
        wait: async (): Promise<ApprovalOutcome> => {
          for (;;) {
            const r = await waitForApprovalRequest(rec.id, 60_000);
            if (!r) return "expired";
            if (r.status === "approved") return "approved";
            if (r.status === "denied" || r.status === "redirected")
              return r.reason === "expired" ? "expired" : "denied";
          }
        },
      };
    },
    ai: aiComplete,
    checkUrl: async (url) => {
      const u = new URL(url);
      if (u.hostname === "localhost" || u.hostname === "127.0.0.1") return;
      await assertPublicHostname(u.hostname);
    },
    fetch: (url, init) => fetch(url, { ...init, redirect: "manual" }),
  };
}

type StartDeps = Omit<FlowEngineDeps, "workDir" | "loadFile">;

export function startFlowFromWorkflow(
  wf: Workflow,
  opts: {
    trigger?: TriggerRunContext;
    payload?: Record<string, unknown>;
    inputFiles?: FlowInputFile[];
    kvRunId?: string;
    deps?: StartDeps;
    stateDir?: string;
  },
): WorkflowRun {
  return startFlowRun(opts.stateDir ?? getTriggerStateDir(), wf, {
    trigger: opts.trigger,
    payload: opts.payload,
    inputFiles: opts.inputFiles,
    kvRunId: opts.kvRunId,
    deps: opts.deps ?? gatewayFlowDeps(),
  });
}
