/**
 * REST API for workflow triggers (gateway credential required, like
 * /api/workflow-engine). Same operations as the `workflows.triggers.*` RPCs.
 *
 *   GET    /api/workflow-triggers[?workflowId=]       list (secret-free)
 *   GET    /api/workflow-triggers/catalog              types, operators, app events
 *   POST   /api/workflow-triggers                      upsert {workflowId, trigger, secret?}
 *   DELETE /api/workflow-triggers/:id                  delete
 *   POST   /api/workflow-triggers/:id/run              manual run {payload?, applyFilter?}
 *   POST   /api/workflow-triggers/:id/capture          start "listen for test event"
 *   GET    /api/workflow-triggers/:id/capture          captured payload (if any)
 *   POST   /api/workflow-triggers/poll-test            {config | triggerId}
 */

import type { IncomingMessage, ServerResponse } from "node:http";

import { runTriggerOp, TriggerApiError, type TriggerOp } from "../workflows/triggers/api.js";
import { getTriggerStateDir, getWorkflowTriggerManager } from "../workflows/triggers/runtime.js";
import type { ResolvedGatewayAuth } from "./auth.js";
import { readJsonBodyOrError, sendJson, sendMethodNotAllowed } from "./http-common.js";
import { authorizeHandlerRequest } from "./http-auth.js";

const BASE = "/api/workflow-triggers";

export async function handleWorkflowTriggersApiRequest(
  req: IncomingMessage,
  res: ServerResponse,
  opts: { auth: ResolvedGatewayAuth; trustedProxies?: string[]; preAuthorized?: boolean },
): Promise<boolean> {
  const url = new URL(req.url ?? "/", "http://gateway.local");
  if (url.pathname !== BASE && !url.pathname.startsWith(`${BASE}/`)) return false;
  if (!(await authorizeHandlerRequest(req, res, opts))) return true;
  const method = (req.method ?? "GET").toUpperCase();
  const parts = url.pathname.slice(BASE.length).split("/").filter(Boolean);

  let op: TriggerOp | null = null;
  let params: Record<string, unknown> = {};
  const body = async (): Promise<Record<string, unknown> | undefined> => {
    const b = await readJsonBodyOrError(req, res, 256 * 1024);
    if (b === undefined) return undefined;
    return (b && typeof b === "object" ? b : {}) as Record<string, unknown>;
  };

  if (parts.length === 0) {
    if (method === "GET") {
      op = "list";
      params = { workflowId: url.searchParams.get("workflowId") ?? undefined };
    } else if (method === "POST") {
      const b = await body();
      if (!b) return true;
      op = "upsert";
      params = b;
    } else {
      sendMethodNotAllowed(res, "GET, POST");
      return true;
    }
  } else if (parts[0] === "catalog" && method === "GET") {
    op = "catalog";
  } else if (parts[0] === "poll-test" && method === "POST") {
    const b = await body();
    if (!b) return true;
    op = "poll.test";
    params = b;
  } else {
    const triggerId = parts[0];
    const action = parts[1] ?? "";
    if (action === "" && method === "DELETE") op = "delete";
    else if (action === "run" && method === "POST") {
      const b = await body();
      if (!b) return true;
      op = "run";
      params = b;
    } else if (action === "capture" && method === "POST") op = "capture.start";
    else if (action === "capture" && method === "GET") op = "capture.get";
    params = { ...params, triggerId };
  }

  if (!op) {
    sendJson(res, 404, { error: "Not Found" });
    return true;
  }
  try {
    const result = await runTriggerOp(
      getWorkflowTriggerManager(),
      getTriggerStateDir(),
      op,
      params,
    );
    sendJson(res, op === "upsert" ? 201 : 200, result);
  } catch (e) {
    if (e instanceof TriggerApiError) {
      sendJson(res, e.code === "NOT_FOUND" ? 404 : e.code === "INVALID_REQUEST" ? 400 : 500, {
        error: e.message,
      });
    } else {
      sendJson(res, 500, { error: "internal error" });
    }
  }
  return true;
}
