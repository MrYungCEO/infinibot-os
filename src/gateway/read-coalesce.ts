/**
 * Read-RPC coalescing (2026-12-13, gateway load).
 *
 * Every open control-UI tab polls the same read-only RPCs on its own timer, so
 * with 3 tabs the gateway computed node.list / desk.snapshot / wallet balances
 * three times in the same millisecond (p50 0.6-2.8 s each under load). This
 * shares one in-flight computation between identical concurrent calls and
 * reuses a successful result for a very short TTL.
 *
 * Safety:
 * - Only an explicit whitelist of read-only methods with no side effects.
 * - The key includes method, params and the caller identity facts some
 *   handlers read (tenant, user, client mode), so nothing crosses callers.
 * - Errors are never cached; only the in-flight call is shared.
 * - Multi-user workspace callers (client.access) are never coalesced.
 * - INFINIBOT_RPC_COALESCE=0 turns it off.
 */

import { ErrorCodes, errorShape } from "./protocol/index.js";

import type { RespondFn } from "./server-methods/types.js";

type Captured = Parameters<RespondFn>;

/** method -> TTL (ms) a successful result is reused for. */
export const COALESCE_TTL_MS: Readonly<Record<string, number>> = {
  "node.list": 2000,
  "infinitrade.desk.snapshot": 1000,
  "omnitrade.desk.snapshot": 1000,
  "solatrix.wallets.balances": 2000,
  "terminal.listReattachable": 1500,
  "device.pair.list": 2000,
  "localRuntimes.status": 3000,
  "nav.sidebar.get": 2000,
  "ui.mode.get": 2000,
};

/** A write drops the cached answer of the read it changes: a setting must not flip back. */
const INVALIDATES: Readonly<Record<string, string>> = {
  "ui.mode.set": "ui.mode.get",
  "nav.sidebar.set": "nav.sidebar.get",
  "nav.sidebar.reset": "nav.sidebar.get",
};

export function invalidateCoalesced(writeMethod: string): void {
  const read = INVALIDATES[writeMethod];
  if (!read) return;
  for (const key of entries.keys()) if (key.startsWith(`${read}\u0000`)) entries.delete(key);
}

type Entry = { at: number; result?: Captured; waiters?: RespondFn[] };
const entries = new Map<string, Entry>();
const MAX_ENTRIES = 500;

export function isCoalescingEnabled(): boolean {
  return process.env.INFINIBOT_RPC_COALESCE !== "0";
}

type ClientFacts = {
  access?: unknown;
  saasNamespace?: string;
  saasTenantId?: string;
  saasRole?: string;
  saasEmail?: string;
  authUser?: string;
  connect?: { client?: { mode?: string } };
};

/** Returns a cache key, or null when this call must not be coalesced. */
export function coalesceKey(method: string, params: unknown, client: unknown): string | null {
  if (!isCoalescingEnabled()) return null;
  if (!(method in COALESCE_TTL_MS)) return null;
  const c = (client ?? {}) as ClientFacts;
  if (c.access) return null;
  if (params && typeof params === "object" && (params as { force?: unknown }).force === true) {
    return null; // explicit refresh always hits the handler
  }
  let p: string;
  try {
    p = JSON.stringify(params ?? {});
  } catch {
    return null;
  }
  const who = [
    c.saasNamespace ?? "",
    c.saasTenantId ?? "",
    c.saasRole ?? "",
    c.authUser ?? c.saasEmail ?? "",
    c.connect?.client?.mode ?? "",
  ].join("|");
  return `${method}\u0000${who}\u0000${p}`;
}

/**
 * Run `invoke` (which must eventually call the respond it is given) at most once
 * for concurrent identical calls, replaying its response to every caller.
 */
export async function runCoalesced(
  key: string,
  method: string,
  respond: RespondFn,
  invoke: (respond: RespondFn) => Promise<void> | void,
  now: () => number = Date.now,
): Promise<void> {
  const ttl = COALESCE_TTL_MS[method] ?? 0;
  const existing = entries.get(key);
  if (existing?.result && now() - existing.at < ttl) {
    respond(...existing.result);
    return;
  }
  if (existing?.waiters) {
    existing.waiters.push(respond);
    return;
  }
  const entry: Entry = { at: now(), waiters: [respond] };
  entries.set(key, entry);
  if (entries.size > MAX_ENTRIES) {
    const oldest = entries.keys().next().value;
    if (oldest !== undefined && oldest !== key) entries.delete(oldest);
  }
  let settled = false;
  const settle = (result: Captured) => {
    if (settled) return;
    settled = true;
    const waiters = entry.waiters ?? [];
    entry.waiters = undefined;
    if (result[0]) {
      entry.result = result;
      entry.at = now();
    } else if (entries.get(key) === entry) {
      entries.delete(key);
    }
    for (const w of waiters) {
      try {
        w(...result);
      } catch {
        // one closed socket must not break the other callers
      }
    }
  };
  // Handler threw or returned without responding: the first caller behaves
  // exactly as before (the error propagates / no response); callers that
  // joined it get an UNAVAILABLE error instead of hanging.
  const releaseJoined = (message: string) => {
    if (settled) return;
    settled = true;
    const joined = (entry.waiters ?? []).slice(1);
    entry.waiters = undefined;
    if (entries.get(key) === entry) entries.delete(key);
    for (const w of joined) {
      try {
        w(false, undefined, errorShape(ErrorCodes.UNAVAILABLE, message));
      } catch {
        // ignore closed sockets
      }
    }
  };
  try {
    await invoke((ok, payload, error, meta) => settle([ok, payload, error, meta]));
  } catch (err) {
    releaseJoined(`${method} failed: ${err instanceof Error ? err.message : String(err)}`);
    throw err;
  } finally {
    releaseJoined(`${method} returned no response`);
  }
}

/** Test helper. */
export function resetCoalesceCache(): void {
  entries.clear();
}
