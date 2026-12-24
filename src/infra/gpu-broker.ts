/**
 * GPU broker client. Every local GPU
 * workload should run inside a lease, so the default resident LLM (Qwen on
 * :8095) is evicted only when a job really can't fit, is batched across
 * jobs, and is always restored afterwards.
 *
 * Degrades gracefully: when no broker is listening (other installs, Cloud,
 * tests) or `INFINIBOT_GPU_BROKER=off`, `withGpuLease` just runs the work.
 */
import { createSubsystemLogger } from "../logging/subsystem.js";

// Lazy: this module is imported by build-time scripts (tsx), where creating a
// subsystem logger at import time trips the keepNames `__name` helper.
let _log: ReturnType<typeof createSubsystemLogger> | undefined;
const log = {
  info: (m: string) => (_log ??= createSubsystemLogger("gpu-broker")).info(m),
  warn: (m: string) => (_log ??= createSubsystemLogger("gpu-broker")).warn(m),
};

export type GpuPriority = "interactive" | "owner" | "batch";
export type GpuLease = {
  id: string;
  profile: string;
  status: string;
  etaSec?: number;
  waitReason?: string;
  reason?: string;
};
export type ResidentReady = {
  ready: boolean;
  state: string;
  etaSec: number;
  message: string;
};

function brokerUrl(): string | null {
  const v = process.env.INFINIBOT_GPU_BROKER ?? process.env.GPU_BROKER_URL;
  if (v === "off" || v === "0" || v === "false") return null;
  return (v && /^https?:/.test(v) ? v : "http://127.0.0.1:18790").replace(/\/$/, "");
}

class BrokerUnavailable extends Error {}

async function call<T>(
  method: string,
  path: string,
  body?: unknown,
  timeoutMs = 75_000,
): Promise<T> {
  const base = brokerUrl();
  if (!base) throw new BrokerUnavailable("disabled");
  let res: Response;
  try {
    res = await fetch(base + path, {
      method,
      headers: body ? { "content-type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const code = String(
      (err as { cause?: { code?: string } })?.cause?.code ?? (err as Error)?.message ?? err,
    );
    if (/ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|fetch failed/i.test(code))
      throw new BrokerUnavailable(code);
    throw err;
  }
  const text = await res.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = { error: text };
  }
  if (!res.ok && res.status !== 503) {
    throw new Error(
      `gpu-broker ${method} ${path}: ${res.status} ${(json as { error?: string }).error ?? text}`.slice(
        0,
        400,
      ),
    );
  }
  return json as T;
}

/** Non-blocking: is the resident LLM usable right now? null when no broker runs. */
export async function residentReady(interactive = true): Promise<ResidentReady | null> {
  try {
    return await call<ResidentReady>(
      "GET",
      `/v1/resident${interactive ? "?interactive=1" : ""}`,
      undefined,
      3000,
    );
  } catch {
    return null;
  }
}

export type LeaseOptions = {
  priority?: GpuPriority;
  maxSec?: number;
  note?: string;
  /** Give up waiting for the GPU after this long (default 2 h). */
  maxWaitSec?: number;
  onWait?: (lease: GpuLease) => void;
  vramMiB?: number;
  ramMiB?: number;
};

/**
 * Run `fn` while holding a GPU lease for `profile`. Heartbeats every 20 s and
 * always releases (also on throw). Runs `fn(null)` directly when no broker
 * is available.
 */
export async function withGpuLease<T>(
  profile: string,
  owner: string,
  fn: (lease: GpuLease | null) => Promise<T>,
  opts: LeaseOptions = {},
): Promise<T> {
  let lease: GpuLease;
  try {
    lease = await call<GpuLease>("POST", "/v1/leases", {
      profile,
      owner,
      priority: opts.priority ?? "batch",
      maxSec: opts.maxSec,
      note: opts.note,
      vramMiB: opts.vramMiB,
      ramMiB: opts.ramMiB,
      wait: 60,
    });
  } catch (err) {
    if (err instanceof BrokerUnavailable) return await fn(null);
    throw err;
  }
  const deadline = Date.now() + (opts.maxWaitSec ?? 7200) * 1000;
  try {
    while (lease.status === "queued" || lease.status === "preparing") {
      opts.onWait?.(lease);
      if (Date.now() > deadline)
        throw new Error(
          `GPU busy: ${profile} lease not granted within ${opts.maxWaitSec ?? 7200}s (${lease.waitReason ?? ""})`,
        );
      await call("POST", `/v1/leases/${lease.id}/heartbeat`).catch(() => {});
      lease = await call<GpuLease>("GET", `/v1/leases/${lease.id}?wait=60`);
    }
  } catch (err) {
    await call("DELETE", `/v1/leases/${lease.id}`).catch(() => {});
    throw err;
  }
  if (lease.status !== "granted")
    throw new Error(`gpu-broker: ${profile} lease ${lease.status}: ${lease.reason ?? ""}`);
  log.info(`lease ${lease.id} granted for ${profile} (${owner})`);
  const hb = setInterval(() => {
    call("POST", `/v1/leases/${lease.id}/heartbeat`).catch(() => {});
  }, 20_000);
  hb.unref?.();
  let ok = false;
  let error: string | undefined;
  try {
    const r = await fn(lease);
    ok = true;
    return r;
  } catch (err) {
    error = String((err as Error)?.message ?? err).slice(0, 300);
    throw err;
  } finally {
    clearInterval(hb);
    await call("POST", `/v1/leases/${lease.id}/release`, { ok, error }).catch((e) =>
      log.warn(`release ${lease.id} failed: ${String(e)}`),
    );
  }
}
