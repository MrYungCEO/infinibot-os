import fs from "node:fs";
import path from "node:path";
import { loadConfig, type InfinibotConfig } from "../config/config.js";
import { resolveStateDir } from "../config/paths.js";
import { emitAgentEvent } from "../infra/agent-events.js";
import { createSubsystemLogger } from "../logging/subsystem.js";
import { getHostLocalityChecker } from "../secure-mode/host-locality.js";
import { isLocalModelTurn } from "../agents/local-model-turn.js";
import type { LocalModelSettings } from "./model-params.js";
import {
  getModelSettings,
  getSavedModelSettings,
  ollamaLoadProfile,
} from "./model-settings-store.js";
import { realDeps, type RuntimeDeps } from "./drivers.js";
import { clearGpu, type RuntimeFact } from "./gpu-clear.js";
import {
  LocalRuntimeManager,
  LocalRuntimeError,
  type InteractiveEvent,
  type Lease,
  type PersistedState,
  type Priority,
  type SwapLogEntry,
  type SwapProgress,
} from "./manager.js";
import { computeContextBudget, type ContextBudget } from "./context-budget.js";
import { LocalRequestQueue } from "./request-queue.js";
import { LlamaSlotCache, llamaServerRoot } from "./slot-cache.js";
import {
  findRuntimeForProvider,
  findRuntimeForUrl,
  resolveManagerPolicy,
  resolveRuntimeSpecs,
  type LocalRuntimeSpec,
} from "./registry.js";
import { localProvidersEnabled } from "../open-core/hosted-compat/config.js";

const log = createSubsystemLogger("local-runtimes");

export const LOCAL_RUNTIMES_STATUS_EVENT = "localRuntimes.status";

type Broadcast = (event: string, payload: unknown) => void;

let manager: LocalRuntimeManager | null = null;
let broadcaster: Broadcast | null = null;
let specCache: { cfg: unknown; specs: LocalRuntimeSpec[] } | null = null;

function cfgNow(): InfinibotConfig | undefined {
  try {
    return loadConfig();
  } catch {
    return undefined;
  }
}

function specsFor(cfg: InfinibotConfig | undefined): LocalRuntimeSpec[] {
  if (specCache && specCache.cfg === cfg) return specCache.specs;
  const specs = resolveRuntimeSpecs(cfg);
  specCache = { cfg, specs };
  return specs;
}

function swapLogPath(): string {
  return path.join(resolveStateDir(), "local-runtimes", "swaps.jsonl");
}

function statePath(): string {
  return path.join(resolveStateDir(), "local-runtimes", "state.json");
}

export function createLocalRuntimeManager(deps: RuntimeDeps = realDeps()): LocalRuntimeManager {
  return new LocalRuntimeManager({
    deps,
    getSpecs: () => specsFor(cfgNow()),
    getPolicy: () => resolveManagerPolicy(cfgNow()),
    log: (level, message, meta) =>
      level === "warn" ? log.warn(message, meta) : log.info(message, meta),
    appendLog: (entry: SwapLogEntry) => {
      const file = swapLogPath();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, `${JSON.stringify(entry)}\n`);
    },
    loadLog: () => {
      try {
        return fs
          .readFileSync(swapLogPath(), "utf8")
          .trim()
          .split("\n")
          .slice(-60)
          .map((l) => JSON.parse(l) as SwapLogEntry);
      } catch {
        return [];
      }
    },
    loadState: () => {
      try {
        return JSON.parse(fs.readFileSync(statePath(), "utf8")) as PersistedState;
      } catch {
        return null;
      }
    },
    saveState: (s: PersistedState) => {
      const file = statePath();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(s));
      fs.renameSync(tmp, file);
    },
    loadProfile: (runtimeId, model) => ({
      options: ollamaLoadProfile(runtimeId, model),
      keepAlive: getModelSettings(runtimeId, model).load?.keepAlive,
    }),
    autoFreeVram: async ({ needMb, runtimeId }) => {
      if (
        (cfgNow() as { localRuntimes?: { autoClearGpu?: boolean } } | undefined)?.localRuntimes
          ?.autoClearGpu === false
      )
        return 0;
      const res = await clearGpu({
        deps,
        shortfallMb: needMb,
        keepRuntimeId: runtimeId,
        autoOnly: true,
        runtimes: gpuRuntimeFacts(),
        gpuIndex: resolveManagerPolicy(cfgNow()).gpuIndex,
      });
      const done = res.cleared.filter((c) => c.ok);
      if (done.length)
        log.info(
          `auto-cleared GPU for ${runtimeId} (autoClearGpu): ${done.map((c) => `${c.label} ${c.mb} MiB`).join(", ")}`,
        );
      return done.reduce((n, c) => n + c.mb, 0);
    },
    onStatus: ({ swap, reason }) => {
      // A (re)started engine has empty slots: forget who was in them.
      if (swap?.phase === "ready" && swap.runtimeId) requestQueue?.resetSlots(swap.runtimeId);
      broadcaster?.(LOCAL_RUNTIMES_STATUS_EVENT, { swap, reason, at: Date.now() });
    },
  });
}

/** Registry runtimes as Clear GPU sees them (unit → label, busy flag). */
export function gpuRuntimeFacts(): RuntimeFact[] {
  const m = getLocalRuntimeManager();
  return m.specs().map((s) => ({
    runtimeId: s.id,
    label: s.label,
    unit: s.unit,
    busy: m.inflightOf(s.id) > 0,
    ...(s.kind === "ollama" ? { ollama: true } : {}),
  }));
}

let requestQueue: LocalRequestQueue | null = null;
let slotCache: LlamaSlotCache | null = null;

function slotEventsPath(): string {
  return path.join(resolveStateDir(), "local-runtimes", "slot-events.jsonl");
}

/** llama-server slot save/restore for runtimes with `slotSaveDir`. */
export function getLlamaSlotCache(): LlamaSlotCache {
  slotCache ??= new LlamaSlotCache({
    resolve: (runtimeId) => {
      const spec = specsFor(cfgNow()).find((s) => s.id === runtimeId);
      return spec?.slotSaveDir && spec.kind === "systemd"
        ? { root: llamaServerRoot(spec.baseUrl), saveDir: spec.slotSaveDir }
        : null;
    },
    onEvent: (e) => {
      const msg = `slot ${e.action} ${e.runtimeId}#${e.slotId}${e.owner ? ` ${e.owner}` : ""}: ${e.ok ? "ok" : "FAILED"} ${e.ms} ms${e.tokens !== undefined ? ` ${e.tokens} tok` : ""}${e.error ? ` ${e.error}` : ""}`;
      if (e.ok) log.info(msg);
      else log.warn(msg);
      try {
        const file = slotEventsPath();
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.appendFileSync(file, `${JSON.stringify(e)}\n`);
      } catch {
        // evidence log only
      }
    },
  });
  return slotCache;
}

/** FIFO slot queue per runtime (width = the runtime's `parallel`). */
export function getLocalRequestQueue(): LocalRequestQueue {
  requestQueue ??= new LocalRequestQueue({
    slotsFor: (runtimeId) => specsFor(cfgNow()).find((s) => s.id === runtimeId)?.parallel ?? 1,
    hooks: getLlamaSlotCache().hooks(),
    log: (message, meta) => log.info(`queue: ${message}`, meta),
  });
  return requestQueue;
}

/** Test seam. */
export function setLocalRequestQueueForTest(q: LocalRequestQueue | null): void {
  requestQueue = q;
}

export function getLocalRuntimeManager(): LocalRuntimeManager {
  manager ??= createLocalRuntimeManager();
  return manager;
}

/** A unit's drop-in changed: re-read it (vramFraction comes from ExecStart). */
export function invalidateRuntimeSpecs(): void {
  specCache = null;
}

/** Test seam. */
export function setLocalRuntimeManagerForTest(m: LocalRuntimeManager | null): void {
  manager = m;
  specCache = null;
}

/**
 * Gateway boot: wire status broadcasts, the idle-stop sweep, and start any
 * runtime the owner flagged `startAtBoot` (default: none — started on demand).
 */
export function startLocalRuntimeManager(broadcast: Broadcast): LocalRuntimeManager | null {
  // Hosted (InfiniBot Cloud): no local GPU runtimes to manage.
  if (!localProvidersEnabled()) return null;
  const cfg = cfgNow();
  if (!resolveManagerPolicy(cfg).enabled) return null;
  broadcaster = broadcast;
  const m = getLocalRuntimeManager();
  m.startIdleTimer();
  void m.recover().catch((err) => log.warn(`runtime recovery failed: ${String(err)}`));
  const specs = m.specs();
  log.info(
    `registry: ${specs.map((s) => `${s.id}(${s.kind}${s.unit ? ` ${s.unit}` : ""})`).join(", ") || "empty"}`,
  );
  for (const s of specs.filter((x) => x.startAtBoot)) {
    void m.start(s.id).catch((err) => log.warn(`startAtBoot ${s.id} failed: ${String(err)}`));
  }
  return m;
}

export function stopLocalRuntimeManager(): void {
  manager?.dispose();
  broadcaster = null;
}

export function runtimeForModel(
  cfg: InfinibotConfig | undefined,
  provider: string,
  model?: string,
): LocalRuntimeSpec | null {
  if (!resolveManagerPolicy(cfg).enabled) return null;
  return findRuntimeForProvider(specsFor(cfg), provider, model);
}

/**
 * Local-run settings for an agent run, or null when the run isn't on a local
 * runtime (cloud gateways, remote models, a disabled manager).
 */
export function resolveLocalRunControls(params: {
  cfg?: InfinibotConfig;
  provider: string;
  modelId: string;
  baseUrl?: string;
}): {
  spec: LocalRuntimeSpec;
  settings: LocalModelSettings;
  baseUrl?: string;
  nativeOllama: boolean;
  contextPinned: boolean;
} | null {
  if (!localProvidersEnabled()) return null;
  const cfg = params.cfg ?? cfgNow();
  const spec = runtimeForModel(cfg, params.provider, params.modelId);
  if (!spec) return null;
  if (!isLocalModelTurn({ cfg, provider: params.provider, baseUrl: params.baseUrl })) return null;
  const lr = (cfg as { localRuntimes?: { ollamaNativeChat?: boolean } } | undefined)?.localRuntimes;
  return {
    spec,
    settings: getModelSettings(
      spec.id,
      params.modelId,
      spec.kind === "ollama" ? "ollama" : spec.engine,
    ),
    baseUrl: params.baseUrl,
    nativeOllama: lr?.ollamaNativeChat !== false,
    contextPinned: getSavedModelSettings(spec.id, params.modelId).load?.contextLength !== undefined,
  };
}

function emitRuntimeNotice(runId: string, sessionKey: string | undefined, p: SwapProgress): void {
  emitAgentEvent({
    runId,
    stream: "notice",
    ...(sessionKey ? { sessionKey } : {}),
    data: {
      kind: "runtime_status",
      level: p.phase === "failed" ? "warning" : "info",
      runtimeId: p.runtimeId,
      label: p.label,
      phase: p.phase,
      message: p.message,
      etaSec: p.etaSec,
      elapsedSec: p.elapsedSec,
      startedAt: p.startedAt,
      ...(p.fromLabel ? { fromLabel: p.fromLabel } : {}),
    },
  });
}

/**
 * Before an agent run on `provider/model`: make the serving local runtime
 * ready (swapping the GPU if needed), streaming progress to the chat as
 * `runtime_status` notices. Returns null for models no runtime serves.
 */
export async function acquireRuntimeForRun(params: {
  cfg?: InfinibotConfig;
  provider: string;
  model: string;
  runId: string;
  sessionKey?: string;
  priority?: Priority;
}): Promise<Lease | null> {
  const cfg = params.cfg ?? cfgNow();
  const spec = runtimeForModel(cfg, params.provider, params.model);
  if (!spec) return null;
  return getLocalRuntimeManager().acquire(spec.id, {
    model: params.model,
    priority: params.priority ?? "interactive",
    reason: `run ${params.provider}/${params.model}`,
    onProgress: (p) => emitRuntimeNotice(params.runId, params.sessionKey, p),
  });
}

/**
 * Background (OCR / video) access to a local endpoint. Never forces a swap
 * while chat holds the GPU (interactive-first policy); waits instead.
 * Returns null when the URL isn't a registry runtime.
 */
export async function acquireRuntimeForEndpoint(params: {
  url: string;
  model?: string;
  reason: string;
  onProgress?: (p: SwapProgress) => void;
}): Promise<Lease | null> {
  const cfg = cfgNow();
  if (!resolveManagerPolicy(cfg).enabled) return null;
  const spec = findRuntimeForUrl(specsFor(cfg), params.url);
  if (!spec) return null;
  return getLocalRuntimeManager().acquire(spec.id, {
    model: params.model,
    priority: "background",
    reason: params.reason,
    onProgress: params.onProgress,
  });
}

/**
 * Vision routing for OCR: when a vision-capable registry runtime other than
 * the default endpoint is already up (e.g. vLLM serving a VL model), use it
 * instead of swapping the GPU back to Ollama.
 */
export async function pickActiveVisionRuntime(
  defaultUrl: string,
): Promise<{ baseUrl: string; model: string; runtimeId: string; verifiedLocal: boolean } | null> {
  const cfg = cfgNow();
  if (!resolveManagerPolicy(cfg).enabled) return null;
  const specs = specsFor(cfg);
  const def = findRuntimeForUrl(specs, defaultUrl);
  const m = getLocalRuntimeManager();
  for (const s of specs) {
    if (s.id === def?.id || s.kind !== "systemd" || s.visionModels.length === 0) continue;
    const p = await m.probe(s).catch(() => null);
    if (!p?.healthy) continue;
    // OCR is local-only: the runtime's host must be bound to this machine.
    const verdict = await getHostLocalityChecker()
      .check(new URL(s.baseUrl).hostname, cfg)
      .catch(() => null);
    if (!verdict?.local) continue;
    return { baseUrl: s.baseUrl, model: s.visionModels[0]!, runtimeId: s.id, verifiedLocal: true };
  }
  return null;
}

/**
 * Interactive-priority hooks for background queues (OCR / video):
 * - `withInteractiveRuntime(id, fn)` runs a chat-priority section;
 * - `onLocalRuntimeInteractive(cb)` fires `busy`/`idle` per runtime so a queue
 *   can pause and resume;
 * - `runtimeIdForEndpoint(url)` maps an endpoint (e.g. OCR's Ollama URL) to its id.
 */
export function withInteractiveRuntime<T>(runtimeId: string, fn: () => Promise<T>): Promise<T> {
  return getLocalRuntimeManager().withInteractive(runtimeId, fn);
}

export function onLocalRuntimeInteractive(listener: (e: InteractiveEvent) => void): () => void {
  return getLocalRuntimeManager().onInteractive(listener);
}

export function isLocalRuntimeInteractiveBusy(runtimeId: string): boolean {
  return getLocalRuntimeManager().isInteractiveBusy(runtimeId);
}

/** Load profile for OCR and other direct callers, by endpoint. Empty when unmanaged. */
export function ollamaLoadOptionsForEndpoint(url: string, model: string): Record<string, unknown> {
  const id = runtimeIdForEndpoint(url);
  return id ? ollamaLoadProfile(id, model) : {};
}

/** Saved context for a local model; caps the run's budget to what really loads. */
/**
 * Compaction budget for a tuned local model. The default 20k reserve and 20k
 * kept history are sized for a 200k window; here the system prompt and tools
 * alone are 33k of 49k, so the default compacts after every turn.
 */
export function localCompactionBudget(
  cfg: InfinibotConfig | undefined,
  model: {
    provider: string;
    id: string;
    baseUrl?: string;
    contextWindow?: number;
    maxTokens?: number;
  },
  thinkLevel?: string,
): { reserveTokens: number; keepRecentTokens: number } | null {
  const window = localContextOverride(cfg, model.provider, model.id) ?? model.contextWindow ?? 0;
  const local = isLocalModelTurn({ cfg, provider: model.provider, baseUrl: model.baseUrl });
  if (!local || window <= 0) return null;
  // Long-context local engines (Basalt at 262144): compact once the prompt passes ~250K.
  if (window >= 131_072) return localLongContextCompaction(window);
  // Compact before prompt + reply reserve (max_tokens incl. thinking) + safety
  // margin can cross the slot's window: the old fixed 4096 reserve let a
  // prompt reach 102,424 tokens on a 102,400 window and the server refused it.
  const budget = computeContextBudget({
    contextWindow: window,
    maxTokens: model.maxTokens ?? 8192,
    thinkLevel,
  });
  return {
    reserveTokens: Math.max(4096, window - budget.compactAt),
    keepRecentTokens: Math.min(6000, Math.floor(budget.compactAt / 4)),
  };
}

/** Context budget for a local run (null when not local). */
export function localRunBudget(
  cfg: InfinibotConfig | undefined,
  model: {
    provider: string;
    id: string;
    baseUrl?: string;
    contextWindow?: number;
    maxTokens?: number;
  },
  thinkLevel?: string,
): ContextBudget | null {
  const window = localContextOverride(cfg, model.provider, model.id) ?? model.contextWindow ?? 0;
  if (window <= 0) return null;
  if (!isLocalModelTurn({ cfg, provider: model.provider, baseUrl: model.baseUrl })) return null;
  return computeContextBudget({
    contextWindow: window,
    maxTokens: model.maxTokens ?? 8192,
    thinkLevel,
  });
}

/**
 * Compaction for a long local window (>=131K): start at ~96K tokens, keep the last 20K.
 * Waiting until ~250K meant every turn on a big chat re-prefilled hundreds of
 * thousands of tokens ("restoring this chat's context…"); 96K keeps prefill sane.
 */
export const LOCAL_LONG_CONTEXT_COMPACT_AT = 96_000;
export function localLongContextCompaction(
  window: number,
): { reserveTokens: number; keepRecentTokens: number } | null {
  return window >= 131_072
    ? {
        reserveTokens: Math.max(8192, window - LOCAL_LONG_CONTEXT_COMPACT_AT),
        keepRecentTokens: 20_000,
      }
    : null;
}

export function localContextOverride(
  cfg: InfinibotConfig | undefined,
  provider: string,
  modelId: string,
): number | undefined {
  const spec = runtimeForModel(cfg, provider, modelId);
  // A prompt that fits is kept whole; one that doesn't is cut to num_ctx / 2
  // (measured: 33320 tokens accepted at 33400, 16502 at 33000), so num_ctx is
  // the real window. The compaction reserve leaves room for the reply.
  return spec ? getModelSettings(spec.id, modelId).load?.contextLength : undefined;
}

export function runtimeIdForEndpoint(url: string): string | null {
  const cfg = cfgNow();
  if (!resolveManagerPolicy(cfg).enabled) return null;
  return findRuntimeForUrl(specsFor(cfg), url)?.id ?? null;
}

export { LocalRuntimeError };
