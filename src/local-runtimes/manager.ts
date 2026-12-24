import {
  canControlService,
  gpuInfo,
  gpuProcesses,
  httpOk,
  ollamaLoad,
  ollamaLoaded,
  ollamaUnload,
  serviceAction,
  serviceActiveState,
  servedModels,
  systemdActiveState,
  systemdJournalTail,
  systemdLastError,
  systemdSubState,
  systemdStart,
  systemdStop,
  unitPids,
  type GpuInfo,
  type RuntimeDeps,
} from "./drivers.js";
import {
  hfWeightsPresent,
  modelMatches,
  type LocalRuntimeSpec,
  type ManagerPolicy,
} from "./registry.js";

export type RuntimeState = "stopped" | "starting" | "ready" | "stopping" | "failed" | "unavailable";

export type SwapPhase =
  | "waiting"
  | "draining"
  | "freeing"
  | "starting"
  | "loading"
  | "ready"
  | "failed";

export type SwapProgress = {
  runtimeId: string;
  label: string;
  model?: string;
  phase: SwapPhase;
  message: string;
  startedAt: number;
  elapsedSec: number;
  etaSec: number;
  fromRuntimeId?: string;
  fromLabel?: string;
  error?: string;
};

export type SwapLogEntry = {
  at: number;
  kind:
    | "swap"
    | "start"
    | "stop"
    | "idle-stop"
    | "failed"
    | "restore"
    | "drain-timeout"
    | "forced"
    | "recovered";
  runtimeId: string;
  from?: string;
  model?: string;
  reason?: string;
  durationMs?: number;
  message: string;
};

export type RuntimeStatus = {
  id: string;
  label: string;
  kind: LocalRuntimeSpec["kind"];
  unit?: string;
  baseUrl: string;
  providers: string[];
  state: RuntimeState;
  /** systemd ActiveState (systemd runtimes). */
  activeState?: string;
  healthy: boolean;
  holdsGpu: boolean;
  loadedModels: LoadedModel[];
  inflight: number;
  /** How a swap takes this engine off the GPU, and what the host permits. */
  stopMethod?: "stop" | "unload" | "service-stop";
  stopHint?: string;
  lastUsedAt?: number;
  readySince?: number;
  idleStopMinutes: number;
  idleStopAt?: number;
  vramMb: number;
  etaSec: number;
  error?: string;
};

export type LoadedModel = {
  name: string;
  vramMb: number;
  sizeMb?: number;
  contextLength?: number;
};

/** Survives a gateway restart. Units run under systemd, not the gateway. */
export type PersistedState = {
  swap?: {
    target: string;
    model?: string;
    startedAt: number;
    evicting: Array<{ id: string; models: string[] }>;
  };
  failures?: Record<string, { message: string; at: number }>;
  lastUsed?: Record<string, number>;
  lastModel?: Record<string, string>;
};

export type ManagerStatus = {
  enabled: boolean;
  gpu: GpuInfo | null;
  runtimes: RuntimeStatus[];
  swap: SwapProgress | null;
  log: SwapLogEntry[];
};

export type Priority = "interactive" | "background";

export type AcquireOptions = {
  model?: string;
  priority?: Priority;
  reason?: string;
  onProgress?: (p: SwapProgress) => void;
  /** Swap even if runs are active on the engine being stopped. Those runs will fail. */
  force?: boolean;
  /** Ollama: a manual swap should end with a model really in VRAM. */
  ensureLoaded?: boolean;
};

export type InteractiveEvent = { runtimeId: string; state: "busy" | "idle"; at: number };

export type Lease = { runtimeId: string; swapped: boolean; release: () => void };

export class LocalRuntimeError extends Error {
  readonly code = "local_runtime_unavailable";
  readonly runtimeId: string;
  readonly restoredTo?: string;
  constructor(
    message: string,
    params: { runtimeId: string; restoredTo?: string; cause?: unknown },
  ) {
    super(message, { cause: params.cause });
    this.name = "LocalRuntimeError";
    this.runtimeId = params.runtimeId;
    this.restoredTo = params.restoredTo;
  }
}

type Live = {
  state: RuntimeState;
  activeState?: string;
  healthy: boolean;
  holdsGpu: boolean;
  loaded: LoadedModel[];
  inflight: number;
  /** A stop is waiting for leases to end: no new work may start here. */
  draining?: boolean;
  /** In-flight interactive (chat) leases — background work pauses while > 0. */
  interactive: number;
  lastUsedAt?: number;
  lastInteractiveAt?: number;
  readySince?: number;
  error?: string;
};

type Probe = Pick<Live, "healthy" | "holdsGpu" | "loaded" | "activeState"> & {
  state: RuntimeState;
};

type SwapOp = {
  target: string;
  model?: string;
  force?: boolean;
  progress: SwapProgress;
  subscribers: Set<(p: SwapProgress) => void>;
  promise: Promise<void>;
};

export type ManagerOptions = {
  deps: RuntimeDeps;
  getSpecs: () => LocalRuntimeSpec[];
  getPolicy: () => ManagerPolicy;
  log?: (level: "info" | "warn", message: string, meta?: Record<string, unknown>) => void;
  appendLog?: (entry: SwapLogEntry) => void;
  onStatus?: (event: { swap: SwapProgress | null; reason: string }) => void;
  /** Health poll interval while starting (ms). */
  pollMs?: number;
  loadState?: () => PersistedState | null;
  saveState?: (s: PersistedState) => void;
  loadLog?: () => SwapLogEntry[];
  /** The model's one load profile; see ollamaLoadProfile. */
  loadProfile?: (
    runtimeId: string,
    model: string,
  ) => { options?: Record<string, unknown>; keepAlive?: string };
  hasWeights?: (repo: string) => boolean;
  /**
   * Called when a systemd engine can't fit: frees idle Ollama models / lazy
   * voice services (`localRuntimes.autoClearGpu`). Returns MiB freed.
   */
  autoFreeVram?: (req: { needMb: number; runtimeId: string }) => Promise<number>;
};

/** Embedding models share the GPU with anything; only bigger ones conflict. */
const SMALL_MODEL_MB = 1024;

const TRANSIENT_VLLM_CRASH = /Error in memory profiling/;
const MAX_TRANSIENT_CRASHES = 3;

const ACTIVE_STATES = ["active", "activating", "deactivating", "reloading"];

const LOG_RING = 60;

/**
 * Owns the GPU across local runtimes. One swap at a time; requests for the
 * runtime being started batch onto that swap; a swap waits for in-flight
 * requests on the runtime it evicts. Only registry units/models are touched.
 */
export class LocalRuntimeManager {
  private readonly live = new Map<string, Live>();
  private current: SwapOp | null = null;
  private lock: Promise<unknown> = Promise.resolve();
  private readonly ring: SwapLogEntry[] = [];
  private changeWaiters: Array<() => void> = [];
  private readonly interactiveListeners = new Set<(e: InteractiveEvent) => void>();
  private idleTimer: ReturnType<typeof setInterval> | null = null;
  private readonly pollMs: number;
  private persisted: PersistedState = {};
  private readonly serviceAllowed = new Map<string, boolean>();

  constructor(private readonly opts: ManagerOptions) {
    this.pollMs = opts.pollMs ?? 2000;
    try {
      this.persisted = opts.loadState?.() ?? {};
      for (const e of (opts.loadLog?.() ?? []).slice(-LOG_RING)) this.ring.push(e);
    } catch {
      this.persisted = {};
    }
    for (const [id, f] of Object.entries(this.persisted.failures ?? {})) {
      const l = this.liveOf(id);
      l.state = "failed";
      l.error = f.message;
    }
    for (const [id, at] of Object.entries(this.persisted.lastUsed ?? {})) {
      this.liveOf(id).lastUsedAt = at;
    }
  }

  private savePersisted(patch: Partial<PersistedState>): void {
    this.persisted = { ...this.persisted, ...patch };
    try {
      this.opts.saveState?.(this.persisted);
    } catch (err) {
      this.log("warn", `couldn't save runtime state: ${String(err)}`);
    }
  }

  private setFailure(id: string, message: string | null): void {
    const failures = { ...this.persisted.failures };
    if (message) failures[id] = { message, at: this.opts.deps.now() };
    else delete failures[id];
    this.savePersisted({ failures });
  }

  // ── registry ──────────────────────────────────────────────────────────

  specs(): LocalRuntimeSpec[] {
    return this.opts.getSpecs();
  }

  spec(id: string): LocalRuntimeSpec | undefined {
    return this.specs().find((s) => s.id === id);
  }

  private liveOf(id: string): Live {
    let l = this.live.get(id);
    if (!l) {
      l = {
        state: "stopped",
        healthy: false,
        holdsGpu: false,
        loaded: [],
        inflight: 0,
        interactive: 0,
      };
      this.live.set(id, l);
    }
    return l;
  }

  // ── probing ───────────────────────────────────────────────────────────

  async probe(spec: LocalRuntimeSpec): Promise<Probe> {
    const { deps } = this.opts;
    const l = this.liveOf(spec.id);
    let p: Probe;
    if (spec.kind === "systemd") {
      const activeState = await systemdActiveState(deps, spec.unit!);
      // Between crash-loop restarts the unit is "activating" but has no process.
      const waitingRestart =
        activeState === "activating" &&
        (await systemdSubState(deps, spec.unit!)) === "auto-restart";
      const holdsGpu = ACTIVE_STATES.includes(activeState) && !waitingRestart;
      const healthy = activeState === "active" && (await httpOk(deps, spec.healthUrl));
      const state: RuntimeState =
        l.state === "stopping" || activeState === "deactivating"
          ? "stopping"
          : healthy
            ? "ready"
            : activeState === "failed"
              ? "failed"
              : holdsGpu
                ? "starting"
                : activeState === "unknown" || activeState === ""
                  ? "unavailable"
                  : "stopped";
      p = { activeState, holdsGpu, healthy, loaded: [], state };
    } else {
      const healthy = await httpOk(deps, spec.healthUrl);
      const loadedAll = healthy ? ((await ollamaLoaded(deps, spec.baseUrl)) ?? []) : [];
      const loaded = loadedAll
        .filter((m) => modelMatches(spec.models, m.name))
        .map((m) => ({
          name: m.name,
          vramMb: m.sizeVramMb,
          sizeMb: m.sizeMb,
          contextLength: m.contextLength,
        }));
      const holdsGpu = loaded.some((m) => m.vramMb >= SMALL_MODEL_MB);
      let down: RuntimeState = "unavailable";
      if (!healthy && spec.serviceUnit) {
        const active = await serviceActiveState(deps, spec.serviceUnit, spec.serviceScope);
        if (active === "inactive") down = "stopped";
      }
      p = {
        healthy,
        holdsGpu,
        loaded,
        state: !healthy ? down : l.state === "stopping" ? "stopping" : "ready",
      };
    }
    l.healthy = p.healthy;
    l.holdsGpu = p.holdsGpu;
    l.loaded = p.loaded;
    l.activeState = p.activeState;
    // A failure stays visible until a later start clears it; a bare "stopped" would hide why.
    const keepFailed = l.state === "failed" && p.state !== "ready";
    if (!keepFailed && (l.state !== "starting" || p.state === "ready" || p.state === "failed")) {
      l.state = p.state;
    }
    if (p.state === "ready" && l.readySince === undefined) l.readySince = this.opts.deps.now();
    if (p.state === "ready" && this.persisted.failures?.[spec.id]) {
      l.error = undefined;
      this.setFailure(spec.id, null);
    }
    if (p.state !== "ready") l.readySince = undefined;
    return p;
  }

  private async isReady(spec: LocalRuntimeSpec, ensureLoaded?: boolean): Promise<boolean> {
    const l = this.liveOf(spec.id);
    if (l.state === "stopping" || l.draining) return false;
    const p = await this.probe(spec);
    if (!p.healthy) return false;
    if (spec.kind === "ollama" && ensureLoaded && !p.holdsGpu) return false;
    // One engine owns the GPU. Serving requests while another holds it is how
    // both ended up loaded: a "ready" target still has to evict the other.
    const others = this.specs().filter((s) => s.id !== spec.id);
    const probes = await Promise.all(others.map((s) => this.probe(s)));
    return !probes.some((o) => o.holdsGpu);
  }

  // ── acquire / lease ──────────────────────────────────────────────────

  /**
   * Make `runtimeId` ready (swapping the GPU if needed) and hold a lease on
   * it until `release()`. Throws LocalRuntimeError when it can't start.
   */
  async acquire(runtimeId: string, options: AcquireOptions = {}): Promise<Lease> {
    const spec = this.spec(runtimeId);
    if (!spec) throw new LocalRuntimeError(`Unknown local runtime "${runtimeId}"`, { runtimeId });
    const policy = this.opts.getPolicy();
    const priority = options.priority ?? "interactive";
    const { deps } = this.opts;
    const waitStarted = deps.now();
    let swapped = false;
    let announcedWait = false;

    for (;;) {
      const cur = this.current;
      if (cur) {
        if (cur.target === runtimeId) {
          // Batch onto the swap that's already bringing this runtime up.
          await this.follow(cur, options.onProgress);
          return this.lease(spec, priority, true);
        }
        if (priority === "background" && policy.backgroundPriority === "interactive-first") {
          await this.waitBackground(spec, options, waitStarted, announcedWait);
          announcedWait = true;
          continue;
        }
        await cur.promise.catch(() => undefined);
        continue;
      }
      if (
        priority === "background" &&
        policy.backgroundPriority === "interactive-first" &&
        this.liveOf(runtimeId).interactive > 0
      ) {
        // Chat is using this very runtime: pause background work until it's idle.
        await this.waitBackground(spec, options, waitStarted, announcedWait, "paused");
        announcedWait = true;
        continue;
      }
      if (await this.isReady(spec, options.ensureLoaded)) {
        if (this.current && this.current.target !== runtimeId) continue;
        if (
          priority === "background" &&
          policy.backgroundPriority === "interactive-first" &&
          this.liveOf(runtimeId).interactive > 0
        ) {
          continue;
        }
        return this.lease(spec, priority, swapped);
      }
      if (this.current) continue;
      if (
        priority === "background" &&
        policy.backgroundPriority === "interactive-first" &&
        this.gpuBusyElsewhere(runtimeId, policy)
      ) {
        await this.waitBackground(spec, options, waitStarted, announcedWait);
        announcedWait = true;
        continue;
      }
      const op = this.beginSwap(spec, options.model, options.reason ?? priority, options.force);
      await this.follow(op, options.onProgress);
      swapped = true;
      return this.lease(spec, priority, swapped);
    }
  }

  /**
   * Run an interactive (chat) turn on `runtimeId`: makes it ready, and while
   * `fn` runs, background leases on the same runtime wait (OCR/vision pause).
   */
  withInteractive<T>(
    runtimeId: string,
    fn: () => Promise<T>,
    options: Omit<AcquireOptions, "priority"> = {},
  ): Promise<T> {
    return this.withRuntime(runtimeId, { ...options, priority: "interactive" }, fn);
  }

  /** True while an interactive turn holds `runtimeId`. */
  isInteractiveBusy(runtimeId: string): boolean {
    return this.liveOf(runtimeId).interactive > 0;
  }

  /**
   * `busy` when the first interactive lease on a runtime starts, `idle` when
   * the last one ends — background queues pause/resume on these.
   */
  onInteractive(listener: (e: InteractiveEvent) => void): () => void {
    this.interactiveListeners.add(listener);
    return () => this.interactiveListeners.delete(listener);
  }

  /** Resolves once no interactive turn holds `runtimeId` (or after timeoutMs; returns false then). */
  async waitForInteractiveIdle(runtimeId: string, timeoutMs = 30 * 60_000): Promise<boolean> {
    const start = this.opts.deps.now();
    while (this.liveOf(runtimeId).interactive > 0) {
      const left = timeoutMs - (this.opts.deps.now() - start);
      if (left <= 0) return false;
      await this.waitForChange(Math.min(5000, left));
    }
    return true;
  }

  private emitInteractive(e: InteractiveEvent): void {
    for (const fn of this.interactiveListeners) {
      try {
        fn(e);
      } catch {
        // listener errors never affect leases
      }
    }
  }

  /** Run `fn` while holding a lease on the runtime. */
  async withRuntime<T>(
    runtimeId: string,
    options: AcquireOptions,
    fn: () => Promise<T>,
  ): Promise<T> {
    const lease = await this.acquire(runtimeId, options);
    try {
      return await fn();
    } finally {
      lease.release();
    }
  }

  private lease(spec: LocalRuntimeSpec, priority: Priority, swapped: boolean): Lease {
    const l = this.liveOf(spec.id);
    const now = this.opts.deps.now();
    l.inflight += 1;
    l.lastUsedAt = now;
    this.savePersisted({ lastUsed: { ...this.persisted.lastUsed, [spec.id]: now } });
    if (priority === "interactive") {
      l.lastInteractiveAt = now;
      l.interactive += 1;
      if (l.interactive === 1) this.emitInteractive({ runtimeId: spec.id, state: "busy", at: now });
    }
    let released = false;
    return {
      runtimeId: spec.id,
      swapped,
      release: () => {
        if (released) return;
        released = true;
        l.inflight = Math.max(0, l.inflight - 1);
        l.lastUsedAt = this.opts.deps.now();
        if (priority === "interactive") {
          l.lastInteractiveAt = l.lastUsedAt;
          l.interactive = Math.max(0, l.interactive - 1);
          if (l.interactive === 0) {
            this.emitInteractive({ runtimeId: spec.id, state: "idle", at: l.lastUsedAt });
          }
        }
        this.notifyChange();
      },
    };
  }

  private async follow(op: SwapOp, onProgress?: (p: SwapProgress) => void): Promise<void> {
    if (onProgress) {
      op.subscribers.add(onProgress);
      onProgress({ ...op.progress });
    }
    try {
      await op.promise;
    } finally {
      if (onProgress) op.subscribers.delete(onProgress);
    }
  }

  /** Chat is using another runtime (in flight, or recently) — background work must not evict it. */
  private gpuBusyElsewhere(runtimeId: string, policy: ManagerPolicy): boolean {
    const now = this.opts.deps.now();
    for (const s of this.specs()) {
      if (s.id === runtimeId) continue;
      const l = this.liveOf(s.id);
      if (l.inflight > 0) return true;
      if (
        l.holdsGpu &&
        l.lastInteractiveAt &&
        now - l.lastInteractiveAt < policy.backgroundSwapIdleMs
      ) {
        return true;
      }
    }
    return false;
  }

  private async waitBackground(
    spec: LocalRuntimeSpec,
    options: AcquireOptions,
    waitStarted: number,
    announced: boolean,
    why: "elsewhere" | "paused" = "elsewhere",
  ): Promise<void> {
    const policy = this.opts.getPolicy();
    const { deps } = this.opts;
    const waited = deps.now() - waitStarted;
    if (waited >= policy.backgroundWaitTimeoutMs) {
      throw new LocalRuntimeError(
        `${spec.label} is waiting for the GPU (in use by chat) — gave up after ${Math.round(waited / 1000)} s`,
        { runtimeId: spec.id },
      );
    }
    if (!announced) {
      const p: SwapProgress = {
        runtimeId: spec.id,
        label: spec.label,
        model: options.model,
        phase: "waiting",
        message:
          why === "paused"
            ? `Paused — chat is using ${spec.label}`
            : `Waiting for the GPU — chat is using another local model`,
        startedAt: waitStarted,
        elapsedSec: 0,
        etaSec: 0,
      };
      options.onProgress?.(p);
      this.log(
        "info",
        `background ${options.reason ?? "job"} ${why === "paused" ? `paused: interactive turn on ${spec.id}` : `queued for ${spec.id}: GPU busy elsewhere`}`,
      );
    }
    await this.waitForChange(Math.min(5000, policy.backgroundWaitTimeoutMs - waited));
  }

  private notifyChange(): void {
    const waiters = this.changeWaiters;
    this.changeWaiters = [];
    for (const w of waiters) w();
  }

  private waitForChange(ms: number): Promise<void> {
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      this.changeWaiters.push(finish);
      void this.opts.deps.sleep(ms).then(finish);
    });
  }

  // ── swapping ──────────────────────────────────────────────────────────

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lock.then(fn, fn);
    this.lock = run.catch(() => undefined);
    return run;
  }

  private beginSwap(
    spec: LocalRuntimeSpec,
    model: string | undefined,
    reason: string,
    force?: boolean,
  ): SwapOp {
    const now = this.opts.deps.now();
    const op: SwapOp = {
      target: spec.id,
      model,
      force,
      subscribers: new Set(),
      progress: {
        runtimeId: spec.id,
        label: spec.label,
        model,
        phase: spec.kind === "systemd" ? "starting" : "loading",
        message:
          spec.kind === "systemd"
            ? `Starting ${spec.label}… (≈${spec.etaSec} s)`
            : `Switching GPU to ${spec.label}…`,
        startedAt: now,
        elapsedSec: 0,
        etaSec: spec.etaSec,
      },
      promise: Promise.resolve(),
    };
    this.current = op;
    op.promise = this.exclusive(() => this.doSwap(op, spec, model, reason)).finally(() => {
      if (this.current === op) this.current = null;
      this.notifyChange();
      this.opts.onStatus?.({ swap: null, reason: "swap-end" });
    });
    return op;
  }

  private setProgress(op: SwapOp, patch: Partial<SwapProgress>): void {
    const now = this.opts.deps.now();
    op.progress = {
      ...op.progress,
      ...patch,
      elapsedSec: Math.round((now - op.progress.startedAt) / 1000),
    };
    const snap = { ...op.progress };
    for (const s of op.subscribers) {
      try {
        s(snap);
      } catch {
        // a broken listener must not break the swap
      }
    }
    this.opts.onStatus?.({ swap: snap, reason: "progress" });
  }

  private vramNeed(spec: LocalRuntimeSpec, model?: string, gpu?: GpuInfo | null): number {
    if (spec.vramFraction && gpu) return Math.ceil(spec.vramFraction * gpu.totalMb);
    if (spec.kind === "ollama" && model) {
      const exact = spec.modelVramMb[model] ?? spec.modelVramMb[model.replace(/:latest$/, "")];
      if (exact !== undefined) return exact;
    }
    return spec.vramMb;
  }

  /** Runs currently using a runtime (Clear GPU never stops a busy one). */
  inflightOf(runtimeId: string): number {
    return this.live.get(runtimeId)?.inflight ?? 0;
  }

  /** VRAM a runtime needs to start (incl. the reserve); used by Clear GPU. */
  async vramNeedFor(runtimeId: string, model?: string): Promise<number> {
    const spec = this.spec(runtimeId);
    if (!spec) return 0;
    const gpu = await gpuInfo(this.opts.deps, this.opts.getPolicy().gpuIndex);
    return this.vramNeed(spec, model, gpu) + this.opts.getPolicy().reservedVramMb;
  }

  private async doSwap(
    op: SwapOp,
    spec: LocalRuntimeSpec,
    model: string | undefined,
    reason: string,
  ) {
    const { deps } = this.opts;
    const policy = this.opts.getPolicy();
    const t0 = deps.now();
    const others = this.specs().filter((s) => s.id !== spec.id);
    const probes = await Promise.all(others.map((s) => this.probe(s)));
    const holders = others
      .map((s, i) => ({ spec: s, probe: probes[i]! }))
      .filter((h) => h.probe.holdsGpu);
    const from = holders[0]?.spec;
    if (from) this.setProgress(op, { fromRuntimeId: from.id, fromLabel: from.label });
    const evicted: typeof holders = [];
    let startAttempted = false;
    /** Refused for active runs: the engine didn't fail, so don't brand it failed. */
    let cancelled = false;

    try {
      // Everything that can be refused is refused before an engine is touched.
      this.assertWeights(spec);
      const gpuPids = await this.holderGpuUse(holders.map((h) => h.spec));
      let gpu = await gpuInfo(deps, policy.gpuIndex);
      const need = this.vramNeed(spec, model, gpu) + policy.reservedVramMb;
      // Ollama places layers itself; a systemd engine needs its share free up front.
      const hardGate = spec.kind === "systemd";
      if (hardGate && gpu) {
        const reclaimable = holders.reduce((n, h) => {
          const exact = gpuPids.get(h.spec.id);
          if (exact !== undefined && exact > 0) return n + exact;
          return (
            n +
            (h.spec.kind === "ollama"
              ? // size_vram excludes llama-server's compute buffers (~+20% measured).
                Math.round(h.probe.loaded.reduce((a, x) => a + x.vramMb, 0) * 1.25)
              : this.vramNeed(h.spec, undefined, gpu))
          );
        }, 0);
        let reachable = gpu.freeMb + reclaimable;
        if (reachable < need && this.opts.autoFreeVram) {
          // Idle Ollama models / lazy voice services can go without asking.
          const freed = await this.opts
            .autoFreeVram({ needMb: need - reachable, runtimeId: spec.id })
            .catch(() => 0);
          if (freed > 0) {
            gpu = (await gpuInfo(deps, policy.gpuIndex)) ?? gpu;
            reachable = gpu.freeMb + reclaimable;
          }
        }
        if (reachable < need) {
          const fit = Math.floor(((reachable - policy.reservedVramMb) / gpu.totalMb) * 100) / 100;
          const lower =
            spec.vramFraction && fit > 0.05
              ? ` Lower its GPU memory share to about ${(fit - 0.01).toFixed(2)}.`
              : "";
          throw new Error(
            `not enough VRAM: needs ~${need} MiB, at most ${reachable} MiB can be free (${gpu.freeMb} free + ${reclaimable} from ${holders.map((h) => h.spec.id).join(", ") || "no registry runtime"}). Other GPU processes are left alone. The user can free the GPU with the Clear GPU button (gateway localRuntimes.gpu.clear): it unloads idle Ollama models and voice services and then retries.${lower}`,
          );
        }
      }

      // a. drain. Active work is never cut off silently: without force the swap
      // is cancelled here, before anything has stopped.
      const busy = () => holders.reduce((n, h) => n + this.liveOf(h.spec.id).inflight, 0);
      if (holders.length && busy() > 0 && !op.force) {
        const drainStart = deps.now();
        while (busy() > 0 && deps.now() - drainStart < policy.drainTimeoutMs) {
          this.setProgress(op, {
            phase: "draining",
            message: `Waiting for ${busy()} active run(s) on ${from!.label} to finish…`,
          });
          await this.waitForChange(Math.min(this.pollMs, policy.drainTimeoutMs));
        }
        if (busy() > 0) {
          this.record({
            kind: "drain-timeout",
            runtimeId: spec.id,
            from: from?.id,
            message: `swap to ${spec.id} cancelled: ${busy()} run(s) still active on ${from?.id} after ${Math.round(policy.drainTimeoutMs / 1000)} s`,
          });
          cancelled = true;
          throw new Error(
            `${busy()} run(s) are still active on ${from?.label}, so nothing was stopped`,
          );
        }
      } else if (holders.length && busy() > 0) {
        this.record({
          kind: "forced",
          runtimeId: spec.id,
          from: from?.id,
          message: `forced swap to ${spec.id}: ending ${busy()} active run(s) on ${from?.id}`,
        });
      }

      // b. really stop the old engines, and prove they left the GPU
      if (holders.length) {
        this.savePersisted({
          swap: {
            target: spec.id,
            model,
            startedAt: t0,
            evicting: holders.map((h) => ({
              id: h.spec.id,
              models: h.probe.loaded.map((m) => m.name),
            })),
          },
        });
        this.setProgress(op, { phase: "freeing", message: `Stopping ${from!.label}…` });
        for (const h of holders) {
          const pids = await this.enginePids(h.spec);
          await this.stopRuntime(h.spec, `swap→${spec.id}`);
          evicted.push(h);
          this.setProgress(op, {
            phase: "freeing",
            message: `Waiting for ${h.spec.label} to release the GPU…`,
          });
          await this.waitReleased(h.spec, pids);
        }
        if (gpu) gpu = await this.waitForFreeVram(need, 30_000);
        if (gpu) gpu = await this.waitVramSettled(15_000);
      } else {
        this.savePersisted({
          swap: { target: spec.id, model, startedAt: t0, evicting: [] },
        });
      }
      if (gpu && gpu.freeMb < need && !hardGate) {
        this.log(
          "warn",
          `${spec.id}: ${gpu.freeMb} MiB free < ~${need} MiB; letting Ollama place the model`,
        );
      } else if (gpu && gpu.freeMb < need) {
        throw new Error(
          `not enough free VRAM: ${gpu.freeMb} MiB free, needs ~${need} MiB (other GPU processes are left alone)`,
        );
      }

      // c/d. start + wait for health
      startAttempted = true;
      await this.startRuntime(op, spec, model);
      const durationMs = deps.now() - t0;
      this.setFailure(spec.id, null);
      this.record({
        kind: evicted.length ? "swap" : "start",
        runtimeId: spec.id,
        from: evicted[0]?.spec.id,
        model,
        reason,
        durationMs,
        message: evicted.length
          ? `swapped GPU ${evicted.map((h) => h.spec.id).join("+")} → ${spec.id} in ${(durationMs / 1000).toFixed(1)} s`
          : `started ${spec.id} in ${(durationMs / 1000).toFixed(1)} s`,
      });
      this.setProgress(op, { phase: "ready", message: `${spec.label} is ready` });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const l = this.liveOf(spec.id);
      if (cancelled) {
        const text = `Didn't switch to ${spec.label}: ${msg}.`;
        this.setProgress(op, { phase: "failed", message: text, error: msg });
        throw new LocalRuntimeError(text, { runtimeId: spec.id, cause: err });
      }
      l.state = "failed";
      l.error = msg;
      this.record({
        kind: "failed",
        runtimeId: spec.id,
        from: from?.id,
        model,
        reason,
        durationMs: deps.now() - t0,
        message: `start of ${spec.id} failed: ${msg}`,
      });
      if (spec.kind === "systemd" && startAttempted) {
        // Don't leave a half-started server squatting on VRAM.
        await this.stopRuntime(spec, "failed-start").catch(() => undefined);
        l.state = "failed";
        l.error = msg;
      }
      let restoredTo: string | undefined;
      const restoreErrors: string[] = [];
      for (const h of evicted) {
        try {
          await this.restore(h.spec, h.probe);
          restoredTo ??= h.spec.label;
        } catch (e) {
          const why = e instanceof Error ? e.message : String(e);
          restoreErrors.push(`${h.spec.label}: ${why}`);
          const hl = this.liveOf(h.spec.id);
          hl.state = "failed";
          hl.error = `Restore failed: ${why}`;
          this.setFailure(h.spec.id, hl.error);
          this.log("warn", `restore of ${h.spec.id} failed: ${why}`);
        }
      }
      let text = `Couldn't start ${spec.label}: ${msg.replace(/\.$/, "")}.`;
      if (restoredTo) text += ` Back on ${restoredTo}.`;
      else if (restoreErrors.length) {
        text += ` Restoring the previous engine also failed (${restoreErrors.join("; ")}). No local engine is running.`;
      } else if (evicted.length === 0 && holders.length)
        text += ` ${from?.label} is still running.`;
      l.error = text;
      this.setFailure(spec.id, text);
      this.setProgress(op, { phase: "failed", message: text, error: msg });
      throw new LocalRuntimeError(text, { runtimeId: spec.id, restoredTo, cause: err });
    } finally {
      this.savePersisted({
        swap: undefined,
        ...(model ? { lastModel: { ...this.persisted.lastModel, [spec.id]: model } } : {}),
      });
    }
  }

  private assertWeights(spec: LocalRuntimeSpec): void {
    if (!spec.offlineWeights) return;
    const has = this.opts.hasWeights ?? hfWeightsPresent;
    if (!has(spec.offlineWeights)) {
      throw new Error(
        `the model weights for ${spec.offlineWeights} are not on this machine and ${spec.unit} runs offline`,
      );
    }
  }

  /** Every process of an engine, captured before it stops. */
  private async enginePids(spec: LocalRuntimeSpec): Promise<number[]> {
    const { deps } = this.opts;
    if (spec.kind === "systemd") return unitPids(deps, spec.unit!, "user");
    return spec.serviceUnit ? unitPids(deps, spec.serviceUnit, spec.serviceScope) : [];
  }

  /** Exact MiB each engine holds now, keyed by runtime id. */
  private async holderGpuUse(specs: LocalRuntimeSpec[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (!specs.length) return out;
    const procs = await gpuProcesses(this.opts.deps);
    if (!procs) return out;
    for (const s of specs) {
      const pids = await this.enginePids(s);
      if (pids.length)
        out.set(
          s.id,
          pids.reduce((n, p) => n + (procs.get(p) ?? 0), 0),
        );
    }
    return out;
  }

  /** Stopped is not enough: the engine's processes must be off the GPU. */
  private async waitReleased(spec: LocalRuntimeSpec, pids: number[]): Promise<void> {
    const { deps } = this.opts;
    const policy = this.opts.getPolicy();
    const start = deps.now();
    for (;;) {
      const procs = await gpuProcesses(deps);
      if (!procs) {
        this.log("warn", `${spec.id}: can't read GPU processes, release not verified`);
        return;
      }
      const stuck = pids.filter((p) => procs.has(p));
      const modelsLeft =
        spec.kind === "ollama" && (await this.ollamaStillUp(spec))
          ? ((await ollamaLoaded(deps, spec.baseUrl)) ?? []).filter(
              (m) => m.sizeVramMb >= SMALL_MODEL_MB,
            ).length
          : 0;
      if (stuck.length === 0 && modelsLeft === 0) return;
      if (deps.now() - start > policy.releaseTimeoutMs) {
        const mb = stuck.reduce((n, p) => n + (procs.get(p) ?? 0), 0);
        throw new Error(
          `${spec.label} was stopped but still holds the GPU after ${Math.round(policy.releaseTimeoutMs / 1000)} s (${stuck.length} process(es), ${mb} MiB)`,
        );
      }
      await deps.sleep(Math.min(1000, this.pollMs));
    }
  }

  private ollamaStillUp(spec: LocalRuntimeSpec): Promise<boolean> {
    return httpOk(this.opts.deps, spec.healthUrl);
  }

  /** "service" stops the Ollama daemon too; "unload" leaves it idle with nothing in VRAM. */
  private async ollamaStopMethod(spec: LocalRuntimeSpec): Promise<"unload" | "service"> {
    if (spec.ollamaStopMode === "unload" || !spec.serviceUnit) return "unload";
    if (spec.ollamaStopMode === "service") return "service";
    let ok = this.serviceAllowed.get(spec.id);
    if (ok === undefined) {
      ok = await canControlService(this.opts.deps, spec.serviceUnit, spec.serviceScope);
      this.serviceAllowed.set(spec.id, ok);
    }
    return ok ? "service" : "unload";
  }

  /**
   * vLLM aborts startup if free VRAM grows while it profiles ("Error in memory
   * profiling"), which is what a just-evicted engine's memory draining looks
   * like. Start only once the reading holds still.
   */
  private async waitVramSettled(timeoutMs: number): Promise<GpuInfo | null> {
    const { deps } = this.opts;
    const policy = this.opts.getPolicy();
    const start = deps.now();
    let last = await gpuInfo(deps, policy.gpuIndex);
    let still = 0;
    while (last && still < 3 && deps.now() - start < timeoutMs) {
      await deps.sleep(1000);
      const next = await gpuInfo(deps, policy.gpuIndex);
      if (!next) break;
      still = Math.abs(next.freeMb - last.freeMb) <= 32 ? still + 1 : 0;
      last = next;
    }
    return last;
  }

  private async waitForFreeVram(needMb: number, timeoutMs: number): Promise<GpuInfo | null> {
    const { deps } = this.opts;
    const policy = this.opts.getPolicy();
    const start = deps.now();
    let gpu = await gpuInfo(deps, policy.gpuIndex);
    let best = gpu?.freeMb ?? 0;
    let flat = 0;
    while (gpu && gpu.freeMb < needMb && deps.now() - start < timeoutMs) {
      await deps.sleep(1000);
      gpu = await gpuInfo(deps, policy.gpuIndex);
      if (!gpu) break;
      // Memory still draining from the stopped runtime? Give up once it plateaus.
      if (gpu.freeMb > best + 64) {
        best = gpu.freeMb;
        flat = 0;
      } else if (++flat >= 8) {
        break;
      }
    }
    return gpu;
  }

  private async startRuntime(op: SwapOp, spec: LocalRuntimeSpec, model?: string): Promise<void> {
    const { deps } = this.opts;
    const l = this.liveOf(spec.id);
    l.error = undefined;
    l.state = "starting";
    if (spec.kind === "systemd") {
      this.setProgress(op, {
        phase: "starting",
        message: `Starting ${spec.label}… (≈${spec.etaSec} s)`,
      });
      const r = await systemdStart(deps, spec.unit!);
      if (r.code !== 0)
        throw new Error(`systemctl start ${spec.unit} failed: ${r.stderr.trim() || r.code}`);
      const started = deps.now();
      let inRestart = false;
      let transientCrashes = 0;
      for (;;) {
        if (await this.serving(spec)) break;
        const state = await systemdActiveState(deps, spec.unit!);
        const crashLoop =
          state === "activating" && (await systemdSubState(deps, spec.unit!)) === "auto-restart";
        // Other GPU processes moving during vLLM's profiling is not a broken
        // engine: its Restart= policy gets a few tries before we call it failed.
        if (crashLoop && !inRestart && transientCrashes < MAX_TRANSIENT_CRASHES) {
          const log = await systemdJournalTail(deps, spec.unit!, 150);
          if (TRANSIENT_VLLM_CRASH.test(log)) {
            transientCrashes += 1;
            inRestart = true;
            this.log(
              "warn",
              `${spec.unit}: VRAM moved during profiling, restart ${transientCrashes}`,
            );
            this.setProgress(op, {
              phase: "starting",
              message: `Starting ${spec.label}… retrying, GPU memory shifted during startup`,
            });
            await deps.sleep(this.pollMs);
            continue;
          }
        }
        if (crashLoop && inRestart && transientCrashes <= MAX_TRANSIENT_CRASHES) {
          await deps.sleep(this.pollMs);
          continue;
        }
        if (!crashLoop) inRestart = false;
        if (state === "failed" || state === "inactive" || crashLoop) {
          const why = await systemdLastError(deps, spec.unit!);
          throw new Error(
            `${spec.unit} ${crashLoop ? "is crash-looping" : `exited (${state})`}${why ? ` — ${why}` : ""}`,
          );
        }
        const elapsed = deps.now() - started;
        if (elapsed > spec.startupTimeoutSec * 1000) {
          throw new Error(
            `no health response from ${spec.healthUrl} after ${spec.startupTimeoutSec} s`,
          );
        }
        const left = Math.max(0, spec.etaSec - Math.round(elapsed / 1000));
        this.setProgress(op, {
          phase: "starting",
          message: `Starting ${spec.label}… (${left > 0 ? `≈${left} s left` : "almost ready"})`,
        });
        await deps.sleep(this.pollMs);
      }
    } else {
      await this.ensureOllamaUp(spec);
      const loadModel = model ?? this.defaultOllamaModel(spec);
      if (loadModel) {
        this.setProgress(op, {
          phase: "loading",
          message: `Loading ${loadModel.replace(/:latest$/, "")} on Ollama… (≈${spec.etaSec} s)`,
        });
        await this.ollamaPreload(spec, loadModel);
        const loaded = await ollamaLoaded(deps, spec.baseUrl);
        const hit = loaded?.find((m) => modelMatches([loadModel], m.name));
        if (loaded && !hit) throw new Error(`Ollama did not keep ${loadModel} loaded`);
        if (hit?.sizeMb && hit.sizeVramMb < hit.sizeMb * 0.95) {
          this.log(
            "warn",
            `${loadModel}: only ${hit.sizeVramMb} of ${hit.sizeMb} MiB on the GPU; the rest runs on the CPU`,
          );
        }
      }
    }
    l.state = "ready";
    l.healthy = true;
    l.holdsGpu = true;
    l.readySince = deps.now();
    l.lastUsedAt = deps.now();
  }

  private defaultOllamaModel(spec: LocalRuntimeSpec): string | undefined {
    return (
      this.persisted.lastModel?.[spec.id] ??
      spec.models.find((m) => m !== "*") ??
      spec.visionModels[0]
    );
  }

  /** Up, and for a vLLM-style server, actually serving a registry model. */
  private async serving(spec: LocalRuntimeSpec): Promise<boolean> {
    const { deps } = this.opts;
    if (!(await httpOk(deps, spec.healthUrl))) return false;
    if (!spec.models.length) return true;
    const ids = await servedModels(deps, spec.healthUrl);
    return ids === null || ids.some((id) => modelMatches(spec.models, id));
  }

  private ollamaPreload(spec: LocalRuntimeSpec, model: string): Promise<void> {
    const profile = this.opts.loadProfile?.(spec.id, model);
    return ollamaLoad(this.opts.deps, spec.baseUrl, model, {
      keepAlive: profile?.keepAlive ?? spec.keepAlive,
      options: profile?.options,
      timeoutMs: spec.startupTimeoutSec * 1000,
    });
  }

  /** Start the Ollama service if a swap stopped it. */
  private async ensureOllamaUp(spec: LocalRuntimeSpec): Promise<void> {
    const { deps } = this.opts;
    if (await httpOk(deps, spec.healthUrl)) return;
    if (!spec.serviceUnit) throw new Error(`Ollama isn't answering at ${spec.baseUrl}`);
    const r = await serviceAction(deps, "start", spec.serviceUnit, spec.serviceScope);
    if (r.code !== 0) {
      throw new Error(
        `Ollama isn't answering at ${spec.baseUrl} and starting ${spec.serviceUnit} failed: ${r.stderr.trim().split("\n")[0] || r.code}`,
      );
    }
    const t0 = deps.now();
    while (!(await httpOk(deps, spec.healthUrl))) {
      if (deps.now() - t0 > 30_000) throw new Error(`Ollama didn't answer 30 s after starting`);
      await deps.sleep(Math.min(1000, this.pollMs));
    }
  }

  private async stopRuntime(spec: LocalRuntimeSpec, reason: string): Promise<void> {
    const { deps } = this.opts;
    const l = this.liveOf(spec.id);
    l.state = "stopping";
    let daemonStopped = false;
    try {
      if (spec.kind === "systemd") {
        const r = await systemdStop(deps, spec.unit!);
        if (r.code !== 0) throw new Error(`systemctl stop ${spec.unit} failed: ${r.stderr.trim()}`);
      } else {
        const loaded = (await ollamaLoaded(deps, spec.baseUrl)) ?? [];
        for (const m of loaded) {
          if (!modelMatches(spec.models, m.name)) continue; // only registry models
          await ollamaUnload(deps, spec.baseUrl, m.name);
        }
        if ((await this.ollamaStopMethod(spec)) === "service") {
          const r = await serviceAction(deps, "stop", spec.serviceUnit!, spec.serviceScope);
          if (r.code !== 0) {
            throw new Error(
              `stopping ${spec.serviceUnit} failed: ${r.stderr.trim().split("\n")[0] || r.code}`,
            );
          }
          daemonStopped = true;
        }
      }
      const down = spec.kind === "systemd" || daemonStopped;
      l.state = down ? "stopped" : "ready";
      l.holdsGpu = false;
      l.loaded = [];
      l.readySince = down ? undefined : l.readySince;
      l.healthy = down ? false : l.healthy;
      if (reason !== "failed-start") {
        this.record({
          kind: reason === "idle" ? "idle-stop" : "stop",
          runtimeId: spec.id,
          reason,
          message: `stopped ${spec.id} (${reason})`,
        });
      }
    } catch (err) {
      l.state = "failed";
      l.error = err instanceof Error ? err.message : String(err);
      throw err;
    } finally {
      this.notifyChange();
    }
  }

  private async restore(spec: LocalRuntimeSpec, before: Probe): Promise<void> {
    const { deps } = this.opts;
    const t0 = deps.now();
    if (spec.kind === "systemd") {
      if (!before.holdsGpu) return;
      const r = await systemdStart(deps, spec.unit!);
      if (r.code !== 0) throw new Error(r.stderr);
      while (!(await this.serving(spec))) {
        if (deps.now() - t0 > spec.startupTimeoutSec * 1000)
          throw new Error("restore health timeout");
        const st = await systemdActiveState(deps, spec.unit!);
        if (st === "failed" || st === "inactive") throw new Error(`${spec.unit} ${st}`);
        await deps.sleep(this.pollMs);
      }
    } else {
      await this.ensureOllamaUp(spec);
      for (const m of before.loaded) await this.ollamaPreload(spec, m.name);
    }
    const l = this.liveOf(spec.id);
    l.state = "ready";
    l.healthy = true;
    l.holdsGpu = true;
    l.readySince = deps.now();
    this.record({
      kind: "restore",
      runtimeId: spec.id,
      durationMs: deps.now() - t0,
      message: `restored ${spec.id} after failed swap`,
    });
  }

  // ── manual control ───────────────────────────────────────────────────

  /** Start (swapping the GPU) and immediately release — owner's Start button. */
  async start(
    runtimeId: string,
    onProgress?: (p: SwapProgress) => void,
    opts: { model?: string; force?: boolean } = {},
  ): Promise<void> {
    const lease = await this.acquire(runtimeId, {
      priority: "interactive",
      reason: "manual",
      onProgress,
      ensureLoaded: true,
      ...opts,
    });
    lease.release();
  }

  /** Owner's Stop button / idle policy. New work waits; active work finishes first. */
  async stop(runtimeId: string, reason = "manual", opts: { force?: boolean } = {}): Promise<void> {
    const spec = this.spec(runtimeId);
    if (!spec) throw new LocalRuntimeError(`Unknown local runtime "${runtimeId}"`, { runtimeId });
    if (this.current) await this.current.promise.catch(() => undefined);
    await this.exclusive(async () => {
      const policy = this.opts.getPolicy();
      const l = this.liveOf(spec.id);
      const start = this.opts.deps.now();
      l.draining = true;
      try {
        while (
          !opts.force &&
          l.inflight > 0 &&
          this.opts.deps.now() - start < policy.drainTimeoutMs
        ) {
          await this.waitForChange(Math.min(this.pollMs, policy.drainTimeoutMs));
        }
        if (l.inflight > 0 && !opts.force) {
          throw new LocalRuntimeError(
            `${l.inflight} run(s) are still active on ${spec.label}, so it was not stopped`,
            { runtimeId },
          );
        }
        if (l.inflight > 0) {
          this.record({
            kind: "forced",
            runtimeId,
            message: `forced stop of ${runtimeId}: ending ${l.inflight} active run(s)`,
          });
        }
        const pids = await this.enginePids(spec);
        await this.stopRuntime(spec, reason);
        await this.waitReleased(spec, pids);
      } finally {
        l.draining = false;
        this.notifyChange();
      }
    });
    this.opts.onStatus?.({ swap: null, reason: "stop" });
  }

  /**
   * A gateway that died mid-swap leaves its plan on disk. Units outlive the
   * gateway, so finish the job from what is really running: keep the target if
   * it came up, otherwise clear it and put the old engine back.
   */
  async recover(): Promise<void> {
    const swap = this.persisted.swap;
    if (!swap) return;
    const spec = this.spec(swap.target);
    this.savePersisted({ swap: undefined });
    const healthy = spec ? (await this.probe(spec)).healthy : false;
    const loaded = spec?.kind === "ollama" ? (await this.probe(spec)).holdsGpu : healthy;
    if (spec && healthy && loaded) {
      this.record({
        kind: "recovered",
        runtimeId: spec.id,
        message: `gateway restarted mid-swap: ${spec.id} had come up, keeping it`,
      });
      return;
    }
    if (spec?.kind === "systemd")
      await this.stopRuntime(spec, "failed-start").catch(() => undefined);
    const message = `gateway restarted during the swap to ${swap.target}`;
    if (spec) {
      const l = this.liveOf(spec.id);
      l.state = "failed";
      l.error = message;
      this.setFailure(spec.id, message);
    }
    for (const e of swap.evicting) {
      const old = this.spec(e.id);
      if (!old) continue;
      try {
        await this.restore(old, {
          healthy: false,
          holdsGpu: true,
          activeState: undefined,
          state: "stopped",
          loaded: e.models.map((name) => ({ name, vramMb: 0 })),
        });
      } catch (err) {
        const why = `Restore failed after a gateway restart: ${err instanceof Error ? err.message : String(err)}`;
        const l = this.liveOf(old.id);
        l.state = "failed";
        l.error = why;
        this.setFailure(old.id, why);
      }
    }
    this.record({
      kind: "recovered",
      runtimeId: swap.target,
      message: `${message}; restored ${swap.evicting.map((e) => e.id).join(", ") || "nothing"}`,
    });
  }

  // ── idle policy ──────────────────────────────────────────────────────

  /** Stop runtimes idle longer than their idleStopMinutes. Returns ids stopped. */
  async idleSweep(): Promise<string[]> {
    if (this.current) return [];
    const now = this.opts.deps.now();
    const stopped: string[] = [];
    for (const spec of this.specs()) {
      if (spec.kind !== "systemd" || spec.idleStopMinutes <= 0) continue;
      const l = this.liveOf(spec.id);
      const p = await this.probe(spec);
      if (!p.healthy || l.inflight > 0) continue;
      const since = Math.max(l.lastUsedAt ?? 0, l.readySince ?? now);
      if (now - since < spec.idleStopMinutes * 60_000) continue;
      this.log("info", `idle stop ${spec.id} after ${Math.round((now - since) / 60_000)} min`);
      try {
        await this.stop(spec.id, "idle");
        stopped.push(spec.id);
      } catch (err) {
        this.log("warn", `idle stop of ${spec.id} failed: ${String(err)}`);
      }
    }
    return stopped;
  }

  startIdleTimer(intervalMs = 60_000): void {
    if (this.idleTimer) return;
    this.idleTimer = setInterval(() => {
      void this.idleSweep().catch(() => undefined);
    }, intervalMs);
    this.idleTimer.unref?.();
  }

  dispose(): void {
    if (this.idleTimer) clearInterval(this.idleTimer);
    this.idleTimer = null;
  }

  // ── status / log ─────────────────────────────────────────────────────

  currentSwap(): SwapProgress | null {
    return this.current ? { ...this.current.progress } : null;
  }

  async status(): Promise<ManagerStatus> {
    const specs = this.specs();
    const policy = this.opts.getPolicy();
    await Promise.all(specs.map((s) => this.probe(s).catch(() => undefined)));
    const gpu = await gpuInfo(this.opts.deps, policy.gpuIndex).catch(() => null);
    const stop = new Map<string, Pick<RuntimeStatus, "stopMethod" | "stopHint">>();
    for (const s of specs) {
      if (s.kind === "systemd") stop.set(s.id, { stopMethod: "stop" });
      else if ((await this.ollamaStopMethod(s)) === "service") {
        stop.set(s.id, { stopMethod: "service-stop" });
      } else {
        stop.set(s.id, {
          stopMethod: "unload",
          stopHint:
            "Swaps unload every Ollama model, which frees its VRAM. The Ollama service keeps running until the permission in docs/local-runtimes.md is installed.",
        });
      }
    }
    return {
      enabled: policy.enabled,
      gpu,
      swap: this.currentSwap(),
      log: [...this.ring].reverse().slice(0, 20),
      runtimes: specs.map((s) => {
        const l = this.liveOf(s.id);
        const since = Math.max(l.lastUsedAt ?? 0, l.readySince ?? 0);
        return {
          id: s.id,
          label: s.label,
          kind: s.kind,
          unit: s.unit,
          baseUrl: s.baseUrl,
          providers: s.providers,
          state: this.current?.target === s.id ? "starting" : l.state,
          activeState: l.activeState,
          healthy: l.healthy,
          holdsGpu: l.holdsGpu,
          loadedModels: l.loaded,
          inflight: l.inflight,
          lastUsedAt: l.lastUsedAt,
          readySince: l.readySince,
          idleStopMinutes: s.idleStopMinutes,
          idleStopAt:
            s.kind === "systemd" && s.idleStopMinutes > 0 && l.healthy && since
              ? since + s.idleStopMinutes * 60_000
              : undefined,
          vramMb: s.vramMb,
          etaSec: s.etaSec,
          error: l.error,
          ...stop.get(s.id),
        };
      }),
    };
  }

  recentLog(): SwapLogEntry[] {
    return [...this.ring];
  }

  private record(e: Omit<SwapLogEntry, "at">): void {
    const entry: SwapLogEntry = { at: this.opts.deps.now(), ...e };
    this.ring.push(entry);
    if (this.ring.length > LOG_RING) this.ring.shift();
    this.log(e.kind === "failed" || e.kind === "drain-timeout" ? "warn" : "info", e.message, {
      runtime: e.runtimeId,
      from: e.from,
      durationMs: e.durationMs,
    });
    try {
      this.opts.appendLog?.(entry);
    } catch {
      // log file is best effort
    }
    this.opts.onStatus?.({ swap: this.currentSwap(), reason: e.kind });
  }

  private log(level: "info" | "warn", message: string, meta?: Record<string, unknown>): void {
    this.opts.log?.(level, message, meta);
  }
}
