import { DEFAULT_MODEL, DEFAULT_PROVIDER } from "../agents/defaults.js";
import { FailoverError } from "../agents/failover-error.js";
import type { InfinibotConfig } from "../config/config.js";
import { emitAgentEvent } from "../infra/agent-events.js";
import type { QueueStatus, SlotLease } from "./request-queue.js";
import {
  acquireRuntimeForRun,
  getLocalRequestQueue,
  LocalRuntimeError,
  runtimeForModel,
} from "./runtime.js";

/**
 * What a local run holds: the manager lease (the model stays loaded, no swap
 * evicts it) and a llama-server slot from the FIFO queue (pinned `id_slot`).
 * `suspend()` gives both back while the run waits on something else (a local
 * child agent) and `resume()` takes them again — the deadlock-free wait.
 */
export type LocalRunHold = {
  runId: string;
  sessionKey?: string;
  runtimeId: string;
  provider: string;
  model: string;
  /** Current llama-server slot, or undefined while suspended. */
  slotId: () => number | undefined;
  suspend: () => Promise<void>;
  resume: () => Promise<void>;
  readonly suspended: boolean;
};

const holds = new Map<string, LocalRunHold>();
const watchdogs = new Map<string, { pause: () => void; resume: () => void }>();

/** Hard ceiling for a local run even while it keeps making progress (6 h). */
export const LOCAL_HARD_CEILING_MS = 6 * 60 * 60 * 1000;

export function resolveNoProgressTimeoutMs(cfg: InfinibotConfig | undefined): number {
  const sec = (cfg as { localRuntimes?: { noProgressTimeoutSec?: number } } | undefined)
    ?.localRuntimes?.noProgressTimeoutSec;
  return Math.max(30, sec ?? 600) * 1000;
}

/** attempt.ts registers its progress watchdog so a suspended run doesn't time out while waiting. */
export function registerRunWatchdog(
  runId: string,
  wd: { pause: () => void; resume: () => void } | null,
): void {
  if (wd) watchdogs.set(runId, wd);
  else watchdogs.delete(runId);
}

/** The live hold for an agent run (used to pin `id_slot` and by local_delegate). */
export function getLocalRunHold(runId: string | undefined): LocalRunHold | undefined {
  return runId ? holds.get(runId) : undefined;
}

export function listLocalRunHolds(): LocalRunHold[] {
  return [...holds.values()];
}

export function emitRunStatus(
  runId: string,
  sessionKey: string | undefined,
  data: {
    runtimeId?: string;
    label?: string;
    phase: string;
    message: string;
    etaSec?: number;
    elapsedSec?: number;
    level?: "info" | "warning";
    /** The run is parked on a VRAM shortfall: the UI shows the Clear GPU card. */
    gpuShortfall?: boolean;
  },
): void {
  emitAgentEvent({
    runId,
    stream: "notice",
    ...(sessionKey ? { sessionKey } : {}),
    data: {
      kind: "runtime_status",
      level: data.level ?? "info",
      ...(data.gpuShortfall ? { gpuShortfall: true } : {}),
      runtimeId: data.runtimeId ?? "",
      label: data.label ?? data.runtimeId ?? "local model",
      phase: data.phase,
      message: data.message,
      etaSec: data.etaSec ?? 0,
      elapsedSec: data.elapsedSec ?? 0,
    },
  });
}

/** Swap refusals that clear by themselves (another runtime's runs finish). */
function isRetryableRuntimeError(err: LocalRuntimeError): boolean {
  return /still active|nothing was stopped|drain|in progress/i.test(err.message);
}

/** A start refused for VRAM: the owner can clear the GPU, so the run waits for that. */
export function isVramShortfall(err: unknown): boolean {
  return err instanceof LocalRuntimeError && /not enough VRAM/i.test(err.message);
}

function gpuWaitMs(cfg: InfinibotConfig | undefined): number {
  const sec = (cfg as { localRuntimes?: { gpuWaitSec?: number } } | undefined)?.localRuntimes
    ?.gpuWaitSec;
  return Math.max(0, sec ?? 120) * 1000;
}

function pinWaitMs(cfg: InfinibotConfig | undefined): number {
  const sec = (cfg as { localRuntimes?: { localPinWaitSec?: number } } | undefined)?.localRuntimes
    ?.localPinWaitSec;
  return Math.max(10, sec ?? 1800) * 1000;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        resolve();
      },
      { once: true },
    );
  });
}

/**
 * Agent run on a local model whose runtime shares the GPU: make it ready
 * first (swapping the GPU and streaming "Starting…" status), wait FIFO for a
 * slot ("queued #2 · …"), pin the slot to the session (restoring its KV
 * cache), and hold both until the run ends.
 *
 * A pinned local run waits for its own model — retrying swap refusals that
 * clear by themselves (another runtime draining) with a visible status — for
 * up to `localRuntimes.localPinWaitSec`, instead of churning through fallbacks.
 * Only a permanent failure becomes a FailoverError.
 */
export async function withLocalRuntimeForRun<T>(
  params: {
    config?: InfinibotConfig;
    provider?: string;
    model?: string;
    runId: string;
    sessionKey?: string;
    abortSignal?: AbortSignal;
  },
  fn: () => Promise<T>,
): Promise<T> {
  const provider = (params.provider ?? DEFAULT_PROVIDER).trim() || DEFAULT_PROVIDER;
  const model = (params.model ?? DEFAULT_MODEL).trim() || DEFAULT_MODEL;
  const spec = runtimeForModel(params.config, provider, model);
  if (!spec) return fn();

  const acquireManager = async () => {
    const started = Date.now();
    const limit = pinWaitMs(params.config);
    for (let attempt = 0; ; attempt++) {
      try {
        return await acquireRuntimeForRun({
          cfg: params.config,
          provider,
          model,
          runId: params.runId,
          sessionKey: params.sessionKey,
        });
      } catch (err) {
        if (
          isVramShortfall(err) &&
          Date.now() - started < gpuWaitMs(params.config) &&
          !params.abortSignal?.aborted
        ) {
          // Park the turn: Clear GPU (card, voice, agent) frees VRAM and this retry resumes it.
          emitRunStatus(params.runId, params.sessionKey, {
            runtimeId: spec.id,
            label: spec.label,
            phase: "waiting",
            level: "warning",
            gpuShortfall: true,
            message: `Not enough GPU memory for ${spec.label}. Clear the GPU and this turn continues on its own.`,
            elapsedSec: Math.round((Date.now() - started) / 1000),
          });
          await sleep(3000, params.abortSignal);
          continue;
        }
        if (
          err instanceof LocalRuntimeError &&
          isRetryableRuntimeError(err) &&
          Date.now() - started < limit &&
          !params.abortSignal?.aborted
        ) {
          emitRunStatus(params.runId, params.sessionKey, {
            runtimeId: spec.id,
            label: spec.label,
            phase: "waiting",
            message: `waiting for ${spec.label}: ${err.message}`,
            elapsedSec: Math.round((Date.now() - started) / 1000),
          });
          await sleep(Math.min(15_000, 2000 * (attempt + 1)), params.abortSignal);
          continue;
        }
        if (err instanceof LocalRuntimeError) {
          throw new FailoverError(err.message, {
            reason: "timeout",
            provider,
            model,
            code: err.code,
            cause: err,
          });
        }
        throw err;
      }
    }
  };

  const queueStatus = (s: QueueStatus) =>
    emitRunStatus(params.runId, params.sessionKey, {
      runtimeId: spec.id,
      label: spec.label,
      phase: s.phase === "queued" ? "waiting" : s.phase === "restoring" ? "loading" : "ready",
      message: s.phase === "queued" ? `${s.message} · ${spec.label}` : s.message,
      etaSec: s.etaSec,
    });

  let lease = await acquireManager();
  let slot: SlotLease | null = null;
  try {
    slot = await getLocalRequestQueue().acquire(spec.id, {
      sessionKey: params.sessionKey,
      runId: params.runId,
      label: spec.label,
      signal: params.abortSignal,
      onStatus: queueStatus,
    });
  } catch (err) {
    lease?.release();
    throw err;
  }

  let suspended = false;
  const hold: LocalRunHold = {
    runId: params.runId,
    sessionKey: params.sessionKey,
    runtimeId: spec.id,
    provider,
    model,
    slotId: () => (suspended ? undefined : slot?.slotId),
    get suspended() {
      return suspended;
    },
    suspend: async () => {
      if (suspended) return;
      suspended = true;
      watchdogs.get(params.runId)?.pause();
      await slot?.suspend();
      lease?.release();
      lease = null;
      emitRunStatus(params.runId, params.sessionKey, {
        runtimeId: spec.id,
        label: spec.label,
        phase: "waiting",
        message: "waiting for sub-agents (slot released)",
      });
    },
    resume: async () => {
      if (!suspended) return;
      lease = await acquireManager();
      await slot?.resume({ onStatus: queueStatus, signal: params.abortSignal });
      suspended = false;
      watchdogs.get(params.runId)?.resume();
      emitRunStatus(params.runId, params.sessionKey, {
        runtimeId: spec.id,
        label: spec.label,
        phase: "ready",
        message: "sub-agents done · resuming",
      });
    },
  };
  holds.set(params.runId, hold);
  try {
    return await fn();
  } finally {
    holds.delete(params.runId);
    slot?.release();
    lease?.release();
  }
}
