/**
 * Webhook trigger authentication: shared token or HMAC-SHA256 signature.
 * All comparisons are constant-time.
 */

import { createHmac, timingSafeEqual } from "node:crypto";

import type { WebhookTriggerConfig } from "./types.js";

export const DEFAULT_TOKEN_HEADER = "x-webhook-token";
export const DEFAULT_SIGNATURE_HEADER = "x-signature-256";

export type WebhookAuthResult = { ok: true } | { ok: false; reason: string };

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) {
    // Still burn a comparison so timing does not leak the length check.
    timingSafeEqual(ba, ba);
    return false;
  }
  return timingSafeEqual(ba, bb);
}

export function computeHmacSha256Hex(secret: string, rawBody: Buffer | string): string {
  return createHmac("sha256", secret).update(rawBody).digest("hex");
}

function headerValue(headers: Record<string, string | string[] | undefined>, name: string): string {
  const v = headers[name.toLowerCase()];
  if (Array.isArray(v)) return v[0] ?? "";
  return typeof v === "string" ? v : "";
}

/**
 * Verify a webhook request.
 *  - token: `<tokenHeader>: <secret>` or `Authorization: Bearer <secret>`
 *  - hmac:  `<signatureHeader>: sha256=<hex>` (or bare hex) over the raw body
 *           (GET requests sign the raw query string instead).
 */
export function verifyWebhookAuth(params: {
  config: Pick<WebhookTriggerConfig, "auth" | "tokenHeader" | "signatureHeader">;
  secret: string | undefined;
  headers: Record<string, string | string[] | undefined>;
  rawBody: Buffer;
  rawQuery?: string;
  method?: string;
}): WebhookAuthResult {
  const { config, secret, headers } = params;
  if (config.auth === "none") return { ok: true };
  if (!secret) return { ok: false, reason: "trigger secret is not configured" };

  if (config.auth === "token") {
    const header = (config.tokenHeader || DEFAULT_TOKEN_HEADER).toLowerCase();
    let presented = headerValue(headers, header);
    if (!presented) {
      const authz = headerValue(headers, "authorization");
      const m = authz.match(/^Bearer\s+(.+)$/i);
      if (m) presented = m[1].trim();
    }
    if (!presented) return { ok: false, reason: "missing token" };
    return safeEqual(presented, secret) ? { ok: true } : { ok: false, reason: "invalid token" };
  }

  if (config.auth === "hmac") {
    const header = (config.signatureHeader || DEFAULT_SIGNATURE_HEADER).toLowerCase();
    const presented = headerValue(headers, header).trim();
    if (!presented) return { ok: false, reason: "missing signature" };
    const sig = presented.replace(/^sha256=/i, "").toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(sig)) return { ok: false, reason: "malformed signature" };
    const signed =
      (params.method ?? "POST").toUpperCase() === "GET"
        ? Buffer.from(params.rawQuery ?? "", "utf8")
        : params.rawBody;
    const expected = computeHmacSha256Hex(secret, signed);
    return safeEqual(sig, expected) ? { ok: true } : { ok: false, reason: "invalid signature" };
  }

  return { ok: false, reason: `unknown auth mode ${String(config.auth)}` };
}
