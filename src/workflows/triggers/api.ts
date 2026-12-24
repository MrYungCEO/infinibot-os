/**
 * One operation layer for triggers, shared by the gateway RPC methods
 * (`workflows.triggers.*`), the REST API (`/api/workflow-triggers`) and the
 * `workflows` agent tool. Every response is secret-free: configs carry only
 * `secretRef` + `hasSecret` + a masked preview. `revealSecret` is the one
 * explicit, operator-authenticated way to read a webhook secret back.
 */

import { WorkflowStore } from "../store.js";
import { APP_EVENT_TYPES } from "./app-events.js";
import { evaluateFilter, validateExpression } from "./conditions.js";
import {
  normalizeConditionNode,
  TriggerValidationError,
  type WorkflowTriggerManager,
} from "./manager.js";
import { redactSecretsDeep } from "./secrets.js";
import { CONDITION_OPERATORS, TRIGGER_TYPES, type ConditionGroup } from "./types.js";

export type TriggerOp =
  | "catalog"
  | "list"
  | "upsert"
  | "delete"
  | "run"
  | "capture.start"
  | "capture.get"
  | "capture.stop"
  | "poll.test"
  | "filter.test"
  | "secret.reveal"
  | "secret.rotate";

export class TriggerApiError extends Error {
  constructor(
    readonly code: "INVALID_REQUEST" | "NOT_FOUND" | "INTERNAL_ERROR",
    message: string,
  ) {
    super(message);
  }
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function req(p: Record<string, unknown>, key: string): string {
  const v = str(p[key]);
  if (!v) throw new TriggerApiError("INVALID_REQUEST", `${key} is required`);
  return v;
}

function obj(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
}

export async function runTriggerOp(
  manager: WorkflowTriggerManager,
  stateDir: string,
  op: TriggerOp,
  p: Record<string, unknown>,
): Promise<unknown> {
  try {
    switch (op) {
      case "catalog":
        return {
          types: TRIGGER_TYPES,
          operators: CONDITION_OPERATORS,
          appEvents: APP_EVENT_TYPES,
          webhookPathPrefix: "/hooks/wf/",
        };
      case "list": {
        const workflowId = str(p.workflowId);
        const store = new WorkflowStore(stateDir);
        const items = workflowId ? [store.get(workflowId)].filter(Boolean) : store.list();
        const out: unknown[] = [];
        for (const wf of items) {
          for (const t of wf!.triggers ?? []) out.push(await manager.describe(t, wf!.id));
        }
        return { triggers: out, count: out.length };
      }
      case "upsert": {
        const workflowId = req(p, "workflowId");
        const trigger = obj(p.trigger);
        if (!trigger) throw new TriggerApiError("INVALID_REQUEST", "trigger object is required");
        const secret = typeof p.secret === "string" ? p.secret : undefined;
        const { trigger: saved, revealedSecret } = await manager.upsertTrigger(
          workflowId,
          trigger,
          { secret },
        );
        return { trigger: await manager.describe(saved, workflowId), revealedSecret };
      }
      case "delete": {
        const ok = await manager.deleteTrigger(req(p, "triggerId"));
        if (!ok) throw new TriggerApiError("NOT_FOUND", "trigger not found");
        return { deleted: true };
      }
      case "run": {
        const triggerId = req(p, "triggerId");
        const r = await manager.runNow(triggerId, obj(p.payload), {
          applyFilter: p.applyFilter === true,
        });
        if (r.detail === "trigger not found")
          throw new TriggerApiError("NOT_FOUND", "trigger not found");
        return { status: r.status, runId: r.runId, detail: r.detail };
      }
      case "capture.start": {
        const triggerId = req(p, "triggerId");
        if (manager.resolve(triggerId)?.trigger.type !== "webhook") {
          throw new TriggerApiError("NOT_FOUND", "webhook trigger not found");
        }
        const ttl = typeof p.ttlSeconds === "number" ? p.ttlSeconds * 1000 : undefined;
        return manager.startCapture(triggerId, ttl);
      }
      case "capture.get":
        return manager.getCapture(req(p, "triggerId"));
      case "capture.stop":
        manager.stopCapture(req(p, "triggerId"));
        return { listening: false };
      case "poll.test": {
        const triggerId = str(p.triggerId);
        let config = obj(p.config);
        if (!config && triggerId)
          config = manager.resolve(triggerId)?.trigger.config as Record<string, unknown>;
        if (!config)
          throw new TriggerApiError("INVALID_REQUEST", "config or triggerId is required");
        const res = await manager.testPoll(config, triggerId);
        return {
          status: res.status,
          ok: res.ok,
          contentType: res.contentType,
          request: res.request,
          body: res.body,
          items: res.items.slice(0, 50),
          itemCount: res.items.length,
          itemKeys: res.itemKeys.slice(0, 50),
          newItemCount: res.newItemKeys.length,
        };
      }
      case "filter.test": {
        const payload = obj(p.payload) ?? {};
        const filter = obj(p.filter) ?? {};
        const expression = str(filter.expression);
        if (expression) {
          const err = validateExpression(expression);
          if (err) return { pass: false, reason: `expression rejected: ${err}` };
        }
        const conditions = filter.conditions
          ? (normalizeConditionNode(filter.conditions) as ConditionGroup)
          : undefined;
        return evaluateFilter({ conditions, expression }, payload);
      }
      case "secret.reveal": {
        const triggerId = req(p, "triggerId");
        const secret = await manager.getSecret(triggerId);
        if (!secret) throw new TriggerApiError("NOT_FOUND", "no secret for this trigger");
        return { secret };
      }
      case "secret.rotate":
        return { secret: await manager.rotateSecret(req(p, "triggerId")) };
      default:
        throw new TriggerApiError("INVALID_REQUEST", `unknown trigger op ${String(op)}`);
    }
  } catch (e) {
    if (e instanceof TriggerApiError) throw e;
    if (e instanceof TriggerValidationError)
      throw new TriggerApiError("INVALID_REQUEST", e.message);
    const msg = e instanceof Error ? e.message : String(e);
    throw new TriggerApiError("INTERNAL_ERROR", String(redactSecretsDeep(msg)));
  }
}
