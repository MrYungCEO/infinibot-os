/**
 * Public webhook endpoint for workflow triggers: `GET|POST /hooks/wf/<triggerId>`.
 *
 * Self-authenticating (like /hooks/*): each trigger chooses none / token /
 * HMAC-SHA256 auth. Runs before the gateway's HTTP auth gate. A request can
 * only start the one workflow its trigger belongs to; the payload is passed
 * as data (see src/workflows/triggers/manager.ts).
 *
 * Limits: per-trigger rate limit (default 60/min), per-IP limit on the whole
 * prefix (120/min), body cap (default 256 KiB, max 1 MiB).
 */

import type { IncomingMessage, ServerResponse } from "node:http";

import type { WorkflowTriggerManager } from "../workflows/triggers/manager.js";
import { redactHeaders } from "../workflows/triggers/secrets.js";
import type { WebhookTriggerConfig } from "../workflows/triggers/types.js";
import { verifyWebhookAuth } from "../workflows/triggers/webhook-auth.js";
import { deliverSignedHook } from "../flows/hook-delivery.js";

export const WORKFLOW_WEBHOOK_PREFIX = "/hooks/wf/";
const ID_RE = /^wft_[A-Za-z0-9]{6,32}$/;
const PER_IP_PER_MINUTE = 120;
const ipHits = new Map<string, number[]>();

function send(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

function allowIp(ip: string, now: number): boolean {
  const hits = (ipHits.get(ip) ?? []).filter((t) => now - t < 60_000);
  if (hits.length >= PER_IP_PER_MINUTE) {
    ipHits.set(ip, hits);
    return false;
  }
  hits.push(now);
  ipHits.set(ip, hits);
  if (ipHits.size > 10_000) ipHits.clear();
  return true;
}

/** Test hook. */
export function resetWorkflowWebhookIpLimiter(): void {
  ipHits.clear();
}

async function readRawBody(
  req: IncomingMessage,
  maxBytes: number,
): Promise<{ ok: true; buf: Buffer } | { ok: false }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let done = false;
    req.on("data", (chunk: Buffer) => {
      if (done) return;
      total += chunk.length;
      if (total > maxBytes) {
        done = true;
        resolve({ ok: false });
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!done) {
        done = true;
        resolve({ ok: true, buf: Buffer.concat(chunks) });
      }
    });
    req.on("error", () => {
      if (!done) {
        done = true;
        resolve({ ok: false });
      }
    });
  });
}

function parseBody(buf: Buffer, contentType: string): unknown {
  if (buf.length === 0) return undefined;
  const text = buf.toString("utf8");
  if (/json/i.test(contentType) || /^\s*[[{]/.test(text)) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  if (/application\/x-www-form-urlencoded/i.test(contentType)) {
    return Object.fromEntries(new URLSearchParams(text));
  }
  return text;
}

function flatHeaders(req: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined) continue;
    out[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : v;
  }
  return out;
}

export function createWorkflowTriggerHttpHandler(getManager: () => WorkflowTriggerManager) {
  return async function handleWorkflowTriggerRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<boolean> {
    const url = new URL(req.url ?? "/", "http://gateway.local");
    if (!url.pathname.startsWith(WORKFLOW_WEBHOOK_PREFIX)) return false;
    const now = Date.now();
    const ip = req.socket?.remoteAddress ?? "unknown";
    if (!allowIp(ip, now)) {
      res.setHeader("Retry-After", "60");
      send(res, 429, { ok: false, error: "rate limited" });
      return true;
    }
    const triggerId = url.pathname.slice(WORKFLOW_WEBHOOK_PREFIX.length).replace(/\/+$/, "");
    if (!ID_RE.test(triggerId)) {
      send(res, 404, { ok: false, error: "not found" });
      return true;
    }
    const manager = getManager();
    const entry = manager.resolve(triggerId);
    if (!entry || entry.trigger.type !== "webhook") {
      send(res, 404, { ok: false, error: "not found" });
      return true;
    }
    const config = entry.trigger.config as WebhookTriggerConfig;
    const method = (req.method ?? "GET").toUpperCase();
    const methods = config.methods?.length ? config.methods : ["POST", "GET"];
    if (!methods.includes(method as "GET" | "POST")) {
      res.setHeader("Allow", methods.join(", "));
      send(res, 405, { ok: false, error: "method not allowed" });
      return true;
    }
    if (!manager.allowWebhookHit(triggerId, config.rateLimitPerMinute ?? 60)) {
      res.setHeader("Retry-After", "60");
      send(res, 429, { ok: false, error: "rate limited" });
      return true;
    }
    const maxBytes = config.maxBodyBytes ?? 256 * 1024;
    const declared = Number(req.headers["content-length"] ?? 0);
    if (declared > maxBytes) {
      send(res, 413, { ok: false, error: "payload too large" });
      req.resume();
      return true;
    }
    const raw =
      method === "POST"
        ? await readRawBody(req, maxBytes)
        : { ok: true as const, buf: Buffer.alloc(0) };
    if (!raw.ok) {
      send(res, 413, { ok: false, error: "payload too large" });
      return true;
    }

    const headers = flatHeaders(req);
    if (config.signatureVersion === "v1") {
      // Replay-safe flow webhooks: same checks as KinglyVault proxy deliveries.
      const r = await deliverSignedHook(manager, {
        triggerId,
        method,
        headers,
        rawBody: raw.buf,
        query: Object.fromEntries(url.searchParams),
        ip,
        via: "direct",
      });
      send(res, r.status, { ok: r.accepted, status: r.reason, runId: r.runId });
      return true;
    }
    let secret: string | undefined;
    try {
      secret = config.auth === "none" ? undefined : await manager.getSecret(triggerId);
    } catch {
      send(res, 503, { ok: false, error: "trigger secret unavailable" });
      return true;
    }
    const auth = verifyWebhookAuth({
      config,
      secret,
      headers: req.headers,
      rawBody: raw.buf,
      rawQuery: url.search.replace(/^\?/, ""),
      method,
    });
    if (!auth.ok) {
      manager.state.recordExecution(triggerId, {
        at: new Date().toISOString(),
        status: "rejected",
        detail: `auth: ${auth.reason}`,
      });
      send(res, 401, { ok: false, error: "unauthorized" });
      return true;
    }

    const payload: Record<string, unknown> = {
      method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers: redactHeaders(
        headers,
        [config.tokenHeader ?? "", config.signatureHeader ?? ""].filter(Boolean),
      ),
      body: parseBody(raw.buf, headers["content-type"] ?? ""),
    };

    if (manager.consumeCapture(triggerId, payload)) {
      send(res, 200, {
        ok: true,
        captured: true,
        message: "test event captured; workflow not started",
      });
      return true;
    }

    const result = await manager.fire(triggerId, payload);
    if (result.status === "error") {
      send(res, 500, {
        ok: false,
        status: result.status,
        runId: result.runId,
        error: result.detail ?? "run failed",
      });
      return true;
    }
    if (result.status !== "fired" || !result.run) {
      send(res, result.status === "debounced" ? 202 : 200, {
        ok: true,
        status: result.status,
        detail: result.detail,
      });
      return true;
    }
    if (config.responseMode === "wait") {
      const timeoutMs = Math.min(120, config.responseTimeoutSeconds ?? 30) * 1000;
      const finished = await manager.waitForRun(result.run, timeoutMs);
      const terminal = ["completed", "failed", "cancelled", "timeout"].includes(finished.status);
      send(res, terminal ? 200 : 202, {
        ok: finished.status !== "failed",
        status: finished.status,
        runId: finished.id,
        result: finished.result,
        error: finished.error,
      });
      return true;
    }
    send(res, 202, { ok: true, status: "fired", runId: result.runId });
    return true;
  };
}
