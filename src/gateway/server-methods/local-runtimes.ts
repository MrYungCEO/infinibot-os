/**
 * Local model runtime RPCs (GPU widget in the model picker / System page):
 * status, manual Start/Stop, swap log. Start returns at once and streams
 * progress as `localRuntimes.status` events unless `wait: true`.
 */

import { getLocalRuntimeManager } from "../../local-runtimes/runtime.js";
import { LocalRuntimeError } from "../../local-runtimes/manager.js";
import { listLocalModels } from "../../local-runtimes/model-catalog.js";
import { resetModelSettings, setModelSettings } from "../../local-runtimes/model-settings-store.js";
import { engineOf } from "../../local-runtimes/run-controls.js";
import { realDeps } from "../../local-runtimes/drivers.js";
import {
  gpuRuntimeFacts,
  getLlamaSlotCache,
  getLocalRequestQueue,
  invalidateRuntimeSpecs,
} from "../../local-runtimes/runtime.js";
import { getLocalJob, listLocalJobs, startLocalJob } from "../../local-runtimes/local-jobs.js";
import { applyVllmLoadSettings } from "../../local-runtimes/vllm-unit.js";
import { applyUnitEnvSettings } from "../../local-models-hub/unit-settings.js";
import { getGpuActivity } from "../../local-runtimes/gpu-activity.js";
import { clearGpu, snapshotGpu } from "../../local-runtimes/gpu-clear.js";
import { localProvidersEnabled } from "../../open-core/hosted-compat/config.js";
import type { GatewayRequestHandlerOptions, GatewayRequestHandlers } from "./types.js";

type Respond = GatewayRequestHandlerOptions["respond"];

function fail(respond: Respond, err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  respond(false, undefined, {
    code: err instanceof LocalRuntimeError ? "UNAVAILABLE" : "INTERNAL_ERROR",
    message,
  });
}

function runtimeId(opts: GatewayRequestHandlerOptions): string {
  const p = (opts.params ?? {}) as Record<string, unknown>;
  const id = typeof p.id === "string" ? p.id.trim() : "";
  if (!id) throw new Error("id is required");
  if (!getLocalRuntimeManager().spec(id)) {
    // Only registry runtimes are ever started/stopped.
    throw new LocalRuntimeError(`"${id}" is not in the local runtime registry`, { runtimeId: id });
  }
  return id;
}

function wantsWait(opts: GatewayRequestHandlerOptions): boolean {
  return ((opts.params ?? {}) as Record<string, unknown>).wait === true;
}

function wantsForce(opts: GatewayRequestHandlerOptions): boolean {
  return ((opts.params ?? {}) as Record<string, unknown>).force === true;
}

function stringParam(opts: GatewayRequestHandlerOptions, key: string): string {
  const v = ((opts.params ?? {}) as Record<string, unknown>)[key];
  return typeof v === "string" ? v.trim() : "";
}

async function saveSettings(opts: GatewayRequestHandlerOptions, reset: boolean) {
  const id = stringParam(opts, "runtimeId");
  const model = stringParam(opts, "model");
  if (!id || !model) throw new Error("runtimeId and model are required");
  const m = getLocalRuntimeManager();
  const spec = m.spec(id);
  if (!spec) {
    throw new LocalRuntimeError(`"${id}" is not in the local runtime registry`, { runtimeId: id });
  }
  const engine = engineOf(spec);
  let saved;
  if (reset) resetModelSettings(id, model);
  else
    saved = setModelSettings(id, model, engine, (opts.params as { settings?: unknown }).settings);
  if (spec.kind === "systemd" && spec.unit && engine === "vllm") {
    await applyVllmLoadSettings(realDeps(), spec.unit, saved?.load);
    invalidateRuntimeSpecs();
  }
  let restarting = false;
  if (
    spec.kind === "systemd" &&
    spec.unit &&
    (engine === "llamacpp" || engine === "strata" || engine === "basalt")
  ) {
    const deps = realDeps();
    const r = await applyUnitEnvSettings(deps.exec, spec.unit, engine, reset ? undefined : saved);
    const active = await deps.exec("systemctl", ["--user", "is-active", spec.unit]);
    if (r.changed && active.stdout.trim() === "active") {
      // Restart through the manager so the one-big-model GPU handoff still applies.
      restarting = true;
      void m
        .stop(id, "manual", { force: true })
        .then(() => m.start(id, undefined, { model }))
        .catch(() => undefined);
    }
  }
  const rows = await listLocalModels(m);
  const row = rows.find((r) => r.runtimeId === id && r.model === model) ?? null;
  return row ? { ...row, restarting } : null;
}

/** MiB still missing for `runtimeId` after the swap evicts other registry runtimes itself. */
async function runtimeShortfall(
  runtimeId: string,
  model: string | undefined,
  snap: Awaited<ReturnType<typeof snapshotGpu>>,
): Promise<{ needMb: number; shortfallMb: number }> {
  const m = getLocalRuntimeManager();
  const needMb = await m.vramNeedFor(runtimeId, model);
  const swapReclaims = snap.holders
    .filter((h) => h.kind === "infinibot-runtime" && h.runtimeId !== runtimeId && !h.locked)
    .reduce((n, h) => n + h.mb, 0);
  return {
    needMb,
    shortfallMb: Math.max(0, needMb - (snap.gpu?.freeMb ?? 0) - swapReclaims),
  };
}

export const localRuntimesHandlers: GatewayRequestHandlers = {
  // What is on the GPU right now, classified (kind, safe-to-clear, reserved-by).
  "localRuntimes.gpu.list": async (opts) => {
    try {
      const m = getLocalRuntimeManager();
      const snap = await snapshotGpu({ runtimes: gpuRuntimeFacts() });
      const id = stringParam(opts, "runtimeId");
      const need =
        id && m.spec(id)
          ? await runtimeShortfall(id, stringParam(opts, "model") || undefined, snap)
          : null;
      opts.respond(true, { ...snap, need });
    } catch (err) {
      fail(opts.respond, err);
    }
  },
  // Free the minimum (or the chosen targets), then optionally start `retryRuntimeId`.
  "localRuntimes.gpu.clear": async (opts) => {
    try {
      const p = (opts.params ?? {}) as {
        targets?: unknown;
        minFreeMb?: unknown;
        retryRuntimeId?: unknown;
        model?: unknown;
        confirmPids?: unknown;
      };
      const m = getLocalRuntimeManager();
      const retryId = typeof p.retryRuntimeId === "string" ? p.retryRuntimeId.trim() : "";
      if (retryId && !m.spec(retryId))
        throw new Error(`"${retryId}" is not in the local runtime registry`);
      const model = typeof p.model === "string" && p.model.trim() ? p.model.trim() : undefined;
      const runtimes = gpuRuntimeFacts();
      const snap = await snapshotGpu({ runtimes });
      const targets = Array.isArray(p.targets)
        ? p.targets.filter((t): t is string => typeof t === "string")
        : undefined;
      const minFreeMb = typeof p.minFreeMb === "number" ? p.minFreeMb : undefined;
      const need = retryId ? await runtimeShortfall(retryId, model, snap) : null;
      const result = await clearGpu({
        snapshot: snap,
        runtimes,
        targets: targets?.length ? targets : undefined,
        confirmPids: Array.isArray(p.confirmPids)
          ? p.confirmPids.filter((n): n is number => typeof n === "number")
          : undefined,
        minFreeMb,
        shortfallMb: targets?.length ? undefined : (need?.shortfallMb ?? undefined),
        keepRuntimeId: retryId || undefined,
        stopRuntime: async (id) => {
          await m.stop(id, "manual");
        },
      });
      let retry: { ok: boolean; error?: string } | undefined;
      if (retryId && !result.reserved) {
        try {
          await m.start(retryId, undefined, { model });
          retry = { ok: true };
        } catch (err) {
          retry = { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
      }
      opts.respond(true, { ...result, need, retry });
    } catch (err) {
      fail(opts.respond, err);
    }
  },
  "localRuntimes.models": async (opts) => {
    try {
      opts.respond(true, { models: await listLocalModels(getLocalRuntimeManager()) });
    } catch (err) {
      fail(opts.respond, err);
    }
  },
  "localRuntimes.modelSettings.set": async (opts) => {
    try {
      opts.respond(true, { model: await saveSettings(opts, false) });
    } catch (err) {
      fail(opts.respond, err);
    }
  },
  "localRuntimes.modelSettings.reset": async (opts) => {
    try {
      opts.respond(true, { model: await saveSettings(opts, true) });
    } catch (err) {
      fail(opts.respond, err);
    }
  },
  "localRuntimes.status": async (opts) => {
    try {
      opts.respond(true, await getLocalRuntimeManager().status());
    } catch (err) {
      fail(opts.respond, err);
    }
  },
  // Is a local LLM resident on the GPU? Drives the control UI's `auto` GPU mode.
  "localRuntimes.gpuActivity": async (opts) => {
    try {
      if (!localProvidersEnabled()) {
        opts.respond(true, { active: false, loading: false, runtimes: [], checkedAt: Date.now() });
        return;
      }
      opts.respond(true, await getGpuActivity());
    } catch (err) {
      fail(opts.respond, err);
    }
  },
  "localRuntimes.log": async (opts) => {
    try {
      opts.respond(true, { entries: getLocalRuntimeManager().recentLog().reverse() });
    } catch (err) {
      fail(opts.respond, err);
    }
  },
  "localRuntimes.start": async (opts) => {
    try {
      const id = runtimeId(opts);
      const m = getLocalRuntimeManager();
      const model = stringParam(opts, "model") || undefined;
      const job = m.start(id, undefined, { model, force: wantsForce(opts) });
      if (wantsWait(opts)) {
        await job;
        opts.respond(true, { ok: true, status: await m.status() });
        return;
      }
      job.catch(() => undefined); // failure is reported via status/log + events
      opts.respond(true, { ok: true, started: true, swap: m.currentSwap() });
    } catch (err) {
      fail(opts.respond, err);
    }
  },
  "localRuntimes.stop": async (opts) => {
    try {
      const id = runtimeId(opts);
      const m = getLocalRuntimeManager();
      const job = m.stop(id, "manual", { force: wantsForce(opts) });
      if (wantsWait(opts)) {
        await job;
        opts.respond(true, { ok: true, status: await m.status() });
        return;
      }
      job.catch(() => undefined);
      opts.respond(true, { ok: true, stopping: true });
    } catch (err) {
      fail(opts.respond, err);
    }
  },
};

Object.assign(localRuntimesHandlers, {
  // Checkpointed multi-step jobs on a local model (resume after restart).
  "localJobs.start": async (opts: GatewayRequestHandlerOptions) => {
    try {
      const p = (opts.params ?? {}) as {
        goal?: string;
        steps?: Array<{ title?: string; prompt?: string }>;
        agentId?: string;
        model?: string;
        sessionKey?: string;
        jobId?: string;
      };
      const steps = (p.steps ?? [])
        .filter((s) => s?.prompt?.trim())
        .map((s, i) => ({ title: s.title?.trim() || `step ${i + 1}`, prompt: s.prompt!.trim() }));
      if (!p.goal?.trim() || !steps.length) {
        opts.respond(false, undefined, {
          code: "INVALID_REQUEST",
          message: "goal and steps[].prompt required",
        });
        return;
      }
      const job = startLocalJob({ ...p, goal: p.goal.trim(), steps });
      opts.respond(true, { jobId: job.jobId, steps: job.steps.length });
    } catch (err) {
      fail(opts.respond, err);
    }
  },
  "localJobs.status": async (opts: GatewayRequestHandlerOptions) => {
    const id = stringParam(opts, "jobId");
    const job = id ? getLocalJob(id) : null;
    if (!job) {
      opts.respond(false, undefined, { code: "NOT_FOUND", message: "unknown job" });
      return;
    }
    opts.respond(true, job);
  },
  "localJobs.list": async (opts: GatewayRequestHandlerOptions) => {
    opts.respond(true, {
      jobs: listLocalJobs().map((j) => ({
        jobId: j.jobId,
        status: j.status,
        done: j.steps.filter((s) => s.status === "done").length,
        total: j.steps.length,
        resumes: j.resumes.length,
        updatedAt: j.updatedAt,
      })),
    });
  },
  // Queue + slot state per runtime (debug / status UI).
  "localRuntimes.queue": async (opts: GatewayRequestHandlerOptions) => {
    const m = getLocalRuntimeManager();
    const q = getLocalRequestQueue();
    opts.respond(true, {
      runtimes: m.specs().map((s) => ({
        id: s.id,
        parallel: s.parallel,
        slotSaveDir: s.slotSaveDir ?? null,
        ...q.snapshot(s.id),
      })),
      slotEvents: getLlamaSlotCache().events.slice(-50),
    });
  },
});

export const LOCAL_RUNTIMES_READ_METHODS = [
  "localRuntimes.status",
  "localRuntimes.log",
  "localRuntimes.models",
  "localRuntimes.gpuActivity",
  "localRuntimes.gpu.list",
  "localRuntimes.queue",
  "localJobs.status",
  "localJobs.list",
] as const;
export const LOCAL_RUNTIMES_WRITE_METHODS = [
  "localJobs.start",
  "localRuntimes.start",
  "localRuntimes.stop",
  "localRuntimes.gpu.clear",
  "localRuntimes.modelSettings.set",
  "localRuntimes.modelSettings.reset",
] as const;
