/**
 * flows.* — typed node-based workflows (src/flows). Read methods are
 * operator.read, run/save are operator.write; delete, secrets, hook delivery
 * and KV events are operator.admin (default for unlisted methods).
 */
import { FLOW_NODE_SPECS } from "../../shared/flows/catalog.js";
import { KV_FLOW_EVENTS } from "../../shared/flows/types.js";
import {
  FlowError,
  cancelFlowRun,
  deleteFlow,
  getFlow,
  getFlowRun,
  listFlowRuns,
  listFlows,
  readRunOutput,
  revealHookSecret,
  saveFlow,
  setTriggerEnabled,
  toFlowDoc,
  toRunSummary,
  type FlowInputFile,
} from "../../flows/service.js";
import { flowSecretRef, startFlowFromWorkflow } from "../../flows/runtime.js";
import { deliverSignedHook } from "../../flows/hook-delivery.js";
import { emitWorkflowAppEvent } from "../../workflows/triggers/app-events.js";
import { getTriggerStateDir, getWorkflowTriggerManager } from "../../workflows/triggers/runtime.js";
import type { GatewayRequestHandlers } from "./types.js";

type Respond = (
  ok: boolean,
  payload?: unknown,
  err?: { code: string; message: string; details?: unknown },
) => void;

function wrap(fn: (p: Record<string, unknown>) => Promise<unknown> | unknown) {
  return async ({ params, respond }: { params: unknown; respond: Respond }) => {
    try {
      respond(true, await fn((params ?? {}) as Record<string, unknown>));
    } catch (e) {
      if (e instanceof FlowError) {
        respond(false, undefined, {
          code: "INVALID_REQUEST",
          message: e.message,
          details: { issues: e.issues },
        });
        return;
      }
      respond(false, undefined, {
        code: "INTERNAL_ERROR",
        message: e instanceof Error ? e.message : String(e),
      });
    }
  };
}

const str = (p: Record<string, unknown>, k: string, required = true): string => {
  const v = p[k];
  if (typeof v === "string" && v.trim()) return v.trim();
  if (required) throw new FlowError(`${k} is required`);
  return "";
};

const KV_EVENT_TYPES = new Set<string>(KV_FLOW_EVENTS.map((e) => e.type));

export const flowHandlers: GatewayRequestHandlers = {
  "flows.catalog": wrap(() => ({
    nodes: FLOW_NODE_SPECS.map(({ risky, ...s }) => ({ ...s, risky: !!risky })),
    kvEvents: KV_FLOW_EVENTS,
  })),

  "flows.list": wrap((p) => ({
    flows: listFlows(getTriggerStateDir(), getWorkflowTriggerManager(), {
      kvOnly: p.kvOnly === true,
    }),
  })),

  "flows.get": wrap((p) => {
    const stateDir = getTriggerStateDir();
    return {
      flow: toFlowDoc(stateDir, getWorkflowTriggerManager(), getFlow(stateDir, str(p, "id"))),
    };
  }),

  "flows.save": wrap(async (p) =>
    saveFlow(getTriggerStateDir(), getWorkflowTriggerManager(), {
      id: typeof p.id === "string" && p.id ? p.id : undefined,
      name: String(p.name ?? ""),
      description: typeof p.description === "string" ? p.description.slice(0, 2000) : undefined,
      graph: p.graph,
      kvFlowId: typeof p.kvFlowId === "string" ? p.kvFlowId : undefined,
      kvHooks:
        p.kvHooks && typeof p.kvHooks === "object"
          ? (p.kvHooks as Record<string, string>)
          : undefined,
    }),
  ),

  "flows.delete": wrap((p) => {
    deleteFlow(getTriggerStateDir(), getWorkflowTriggerManager(), str(p, "id"));
    return { ok: true };
  }),

  "flows.run": wrap((p) => {
    const stateDir = getTriggerStateDir();
    const wf = getFlow(stateDir, str(p, "id"));
    const payload =
      p.payload && typeof p.payload === "object" ? (p.payload as Record<string, unknown>) : {};
    const inputFiles = Array.isArray(p.inputFiles)
      ? (p.inputFiles as FlowInputFile[]).slice(0, 10)
      : undefined;
    const manualNode = wf.graph?.nodes.find((n) => n.type === "trigger.manual");
    const run = startFlowFromWorkflow(wf, {
      trigger: {
        triggerId: (manualNode?.config?.triggerId as string) ?? "manual",
        type: "manual",
        firedAt: new Date().toISOString(),
        payload,
      },
      inputFiles,
      kvRunId: typeof p.kvRunId === "string" ? p.kvRunId : undefined,
      stateDir,
    });
    return { run: toRunSummary(run) };
  }),

  "flows.runs": wrap((p) => ({
    runs: listFlowRuns(getTriggerStateDir(), {
      id: typeof p.id === "string" ? p.id : undefined,
      limit: typeof p.limit === "number" ? p.limit : 30,
      kvOnly: p.kvOnly === true,
      since: typeof p.since === "string" ? p.since : undefined,
    }).map(toRunSummary),
  })),

  "flows.run.get": wrap((p) => ({
    run: toRunSummary(getFlowRun(getTriggerStateDir(), str(p, "runId"))),
  })),

  "flows.run.cancel": wrap((p) => ({ cancelled: cancelFlowRun(str(p, "runId")) })),

  "flows.output.read": wrap((p) =>
    readRunOutput(
      getTriggerStateDir(),
      str(p, "runId"),
      str(p, "name"),
      Number(p.offset ?? 0) || 0,
      Number(p.length ?? 256 * 1024) || 256 * 1024,
    ),
  ),

  "flows.trigger.set": wrap((p) => ({
    ok: true,
    triggers: setTriggerEnabled(
      getTriggerStateDir(),
      getWorkflowTriggerManager(),
      str(p, "id"),
      str(p, "nodeId"),
      p.enabled === true,
    ),
  })),

  /** Plaintext secret for the LOCAL control UI only (the relay encrypts it to the browser). */
  "flows.hook.secret": wrap((p) =>
    revealHookSecret(
      getWorkflowTriggerManager(),
      getTriggerStateDir(),
      str(p, "id"),
      str(p, "nodeId"),
      p.rotate === true,
    ),
  ),

  /** Store a named secret for http.request `secretRef` (local UI only; never via the relay). */
  "flows.secret.set": wrap(async (p) => {
    const name = str(p, "name");
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(name))
      throw new FlowError("Secret names use letters, numbers, - and _.");
    const value = str(p, "value");
    await getWorkflowTriggerManager().secretStore.set(flowSecretRef(name), value);
    return { ok: true, name };
  }),

  /** Verify + fire a KV-proxied webhook (called by the kinglyvault-relay extension). */
  "flows.hook.deliver": wrap(async (p) => {
    const triggerId = str(p, "triggerId");
    const bodyB64 = typeof p.bodyB64 === "string" ? p.bodyB64 : "";
    const raw = Buffer.from(bodyB64, "base64");
    const headers =
      p.headers && typeof p.headers === "object" ? (p.headers as Record<string, string>) : {};
    return deliverSignedHook(getWorkflowTriggerManager(), {
      triggerId,
      method: typeof p.method === "string" ? p.method : "POST",
      headers,
      rawBody: raw,
      query: p.query && typeof p.query === "object" ? (p.query as Record<string, string>) : {},
      ip: typeof p.ip === "string" ? p.ip : undefined,
      via: "kv-proxy",
    });
  }),

  /** KinglyVault events (lesson completed, form submitted, file uploaded). */
  "flows.event": wrap((p) => {
    const event = str(p, "event");
    if (!KV_EVENT_TYPES.has(event)) throw new FlowError(`unknown KinglyVault event ${event}`);
    const payload =
      p.payload && typeof p.payload === "object" ? (p.payload as Record<string, unknown>) : {};
    emitWorkflowAppEvent(event, payload);
    return { ok: true };
  }),
};
