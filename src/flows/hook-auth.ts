/**
 * Replay-safe webhook signatures (v1) for flows.
 *
 * Used both by the KinglyVault proxy delivery (relay `flows.hook.deliver`)
 * and by InfiniBot's own `/hooks/wf/<id>` when the trigger has
 * `signatureVersion: "v1"`.
 *
 *   X-KV-Timestamp: unix seconds        (must be within ±300 s)
 *   X-KV-Nonce:     16-64 chars [A-Za-z0-9_-] (never accepted twice)
 *   X-KV-Signature: v1=<hex HMAC-SHA256(secret, "v1:" + ts + ":" + nonce + ":" + rawBody)>
 *   X-KV-Token:     optional static token (when the trigger requires one)
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import {
  FLOW_HOOK_HEADERS,
  FLOW_HOOK_WINDOW_SECONDS,
  flowHookSigningString,
} from "../shared/flows/host.js";

export type HookVerdict =
  | { ok: true }
  | {
      ok: false;
      reason:
        | "missing_signature"
        | "malformed"
        | "stale"
        | "replay"
        | "bad_signature"
        | "bad_token"
        | "no_secret";
    };

export function signFlowHook(
  secret: string,
  timestamp: string,
  nonce: string,
  rawBody: string | Buffer,
): string {
  const body = typeof rawBody === "string" ? rawBody : rawBody.toString("utf8");
  return `v1=${createHmac("sha256", secret)
    .update(flowHookSigningString(timestamp, nonce, body))
    .digest("hex")}`;
}

function eq(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

function hv(headers: Record<string, string | string[] | undefined>, name: string): string {
  const v = headers[name] ?? headers[name.toLowerCase()];
  return (Array.isArray(v) ? v[0] : v)?.trim() ?? "";
}

/** Nonce cache with a time window (in memory; per process). */
export class NonceCache {
  private seen = new Map<string, number>();
  constructor(
    private readonly windowMs = FLOW_HOOK_WINDOW_SECONDS * 2 * 1000,
    private readonly max = 20000,
  ) {}
  /** true when fresh (and records it), false when seen before. */
  check(key: string, now = Date.now()): boolean {
    if (this.seen.size > this.max) this.prune(now);
    const prev = this.seen.get(key);
    if (prev !== undefined && now - prev < this.windowMs) return false;
    this.seen.set(key, now);
    return true;
  }
  private prune(now: number) {
    for (const [k, t] of this.seen) if (now - t >= this.windowMs) this.seen.delete(k);
  }
}

export function verifyFlowHookV1(params: {
  secret: string | undefined;
  headers: Record<string, string | string[] | undefined>;
  rawBody: Buffer | string;
  nonces: NonceCache;
  scope: string;
  tokenSecret?: string;
  requireToken?: boolean;
  nowMs?: number;
}): HookVerdict {
  const { secret, headers } = params;
  if (!secret) return { ok: false, reason: "no_secret" };
  const ts = hv(headers, FLOW_HOOK_HEADERS.timestamp);
  const nonce = hv(headers, FLOW_HOOK_HEADERS.nonce);
  const sig = hv(headers, FLOW_HOOK_HEADERS.signature);
  if (!sig) return { ok: false, reason: "missing_signature" };
  if (
    !/^\d{9,11}$/.test(ts) ||
    !/^[A-Za-z0-9_-]{16,64}$/.test(nonce) ||
    !/^v1=[0-9a-f]{64}$/.test(sig)
  ) {
    return { ok: false, reason: "malformed" };
  }
  const now = params.nowMs ?? Date.now();
  if (Math.abs(now / 1000 - Number(ts)) > FLOW_HOOK_WINDOW_SECONDS)
    return { ok: false, reason: "stale" };
  const expected = signFlowHook(secret, ts, nonce, params.rawBody);
  if (!eq(sig, expected)) return { ok: false, reason: "bad_signature" };
  if (params.requireToken) {
    // Direct calls send X-KV-Token; the KinglyVault proxy forwards only its SHA-256
    // (X-KV-Token-Sha256) so the token never sits in KV's database.
    const tok = hv(headers, FLOW_HOOK_HEADERS.token);
    const tokHash = hv(headers, "x-kv-token-sha256").toLowerCase();
    const okToken =
      !!params.tokenSecret &&
      ((tok && eq(tok, params.tokenSecret)) ||
        (/^[0-9a-f]{64}$/.test(tokHash) &&
          eq(tokHash, createHash("sha256").update(params.tokenSecret).digest("hex"))));
    if (!okToken) return { ok: false, reason: "bad_token" };
  }
  // Only record the nonce once the signature is valid, so junk cannot burn nonces.
  if (!params.nonces.check(`${params.scope}:${nonce}`, now)) return { ok: false, reason: "replay" };
  return { ok: true };
}
