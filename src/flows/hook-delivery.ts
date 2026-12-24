/**
 * Verify + fire a v1-signed webhook. Shared by InfiniBot's own
 * `/hooks/wf/<id>` route and KinglyVault proxy deliveries (relay action
 * `flows.hook.deliver`), so both paths enforce the same rules:
 * allow-list → rate limit → size → signature + ±300 s window + nonce + token.
 */
import type { WorkflowTriggerManager } from "../workflows/triggers/manager.js";
import type { WebhookTriggerConfig } from "../workflows/triggers/types.js";
import { redactHeaders } from "../workflows/triggers/secrets.js";
import { verifyFlowHookV1 } from "./hook-auth.js";

export interface HookDeliveryInput {
  triggerId: string;
  method: string;
  headers: Record<string, string>;
  rawBody: Buffer;
  query?: Record<string, string>;
  ip?: string;
  /** Source label for the execution log. */
  via: "kv-proxy" | "direct";
}

export interface HookDeliveryResult {
  status: number;
  accepted: boolean;
  reason?: string;
  runId?: string;
}

function parseBody(buf: Buffer, contentType: string): unknown {
  const text = buf.toString("utf8");
  if (/json/i.test(contentType) || /^\s*[[{]/.test(text)) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  if (/x-www-form-urlencoded/i.test(contentType))
    return Object.fromEntries(new URLSearchParams(text));
  return text;
}

export async function deliverSignedHook(
  manager: WorkflowTriggerManager,
  input: HookDeliveryInput,
): Promise<HookDeliveryResult> {
  const entry = manager.resolve(input.triggerId);
  if (!entry || entry.trigger.type !== "webhook")
    return { status: 404, accepted: false, reason: "not_found" };
  const config = entry.trigger.config as WebhookTriggerConfig;
  const reject = (status: number, reason: string): HookDeliveryResult => {
    manager.state.recordExecution(input.triggerId, {
      at: new Date().toISOString(),
      status: "rejected",
      detail: `${input.via}: ${reason}`,
    });
    return { status, accepted: false, reason };
  };
  if (!entry.trigger.enabled) return reject(403, "disabled");
  if (config.allowIps?.length && (!input.ip || !config.allowIps.includes(input.ip)))
    return reject(403, "ip_not_allowed");
  // The direct route already counted this hit before reading the body.
  if (
    input.via !== "direct" &&
    !manager.allowWebhookHit(input.triggerId, config.rateLimitPerMinute ?? 60)
  )
    return reject(429, "rate_limited");
  if (input.rawBody.length > (config.maxBodyBytes ?? 256 * 1024)) return reject(413, "too_large");
  const headers = Object.fromEntries(
    Object.entries(input.headers).map(([k, v]) => [k.toLowerCase(), String(v)]),
  );
  const secret = await manager.getSecret(input.triggerId);
  const tokenSecret =
    config.requireToken && config.tokenRef
      ? await manager.secretStore.get(config.tokenRef)
      : undefined;
  const verdict = verifyFlowHookV1({
    secret,
    headers,
    rawBody: input.rawBody,
    nonces: manager.hookNonces,
    scope: input.triggerId,
    requireToken: config.requireToken === true,
    tokenSecret,
  });
  if (!verdict.ok) return reject(verdict.reason === "replay" ? 409 : 401, verdict.reason);
  const payload: Record<string, unknown> = {
    method: input.method.toUpperCase(),
    query: input.query ?? {},
    headers: redactHeaders(headers, ["x-kv-signature", "x-kv-token", "x-kv-nonce"]),
    body: parseBody(input.rawBody, headers["content-type"] ?? ""),
    via: input.via,
  };
  if (manager.consumeCapture(input.triggerId, payload))
    return { status: 200, accepted: true, reason: "captured" };
  const result = await manager.fire(input.triggerId, payload);
  if (result.status === "error")
    return {
      status: 500,
      accepted: false,
      reason: result.detail ?? "run_failed",
      runId: result.runId,
    };
  return {
    status: result.status === "fired" ? 202 : 200,
    accepted: true,
    reason: result.status,
    runId: result.runId,
  };
}
