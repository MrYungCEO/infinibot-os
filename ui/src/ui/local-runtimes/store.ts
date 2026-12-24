/**
 * Local model runtime store (GPU widget + chat status line).
 *
 * Loaded with `localRuntimes.status` on every gateway hello and refreshed on
 * `localRuntimes.status` events (swap progress). Surfaces subscribe via
 * `onLocalRuntimes`. Against an older gateway (no localRuntimes.* methods)
 * the store reports `unsupported` and the widget renders nothing.
 */

export const LOCAL_RUNTIMES_EVENT = "localRuntimes.status";
export const LOCAL_RUNTIMES_WINDOW_EVENT = "ib:local-runtimes";

export type RuntimeState = "stopped" | "starting" | "ready" | "stopping" | "failed" | "unavailable";
export type SwapPhase = "waiting" | "draining" | "freeing" | "starting" | "loading" | "ready" | "failed";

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

export type RuntimeStatus = {
  id: string;
  label: string;
  kind: "systemd" | "ollama";
  unit?: string;
  baseUrl: string;
  providers: string[];
  state: RuntimeState;
  healthy: boolean;
  holdsGpu: boolean;
  loadedModels: Array<{ name: string; vramMb: number; sizeMb?: number; contextLength?: number }>;
  inflight: number;
  stopMethod?: "stop" | "unload" | "service-stop";
  stopHint?: string;
  lastUsedAt?: number;
  idleStopMinutes: number;
  idleStopAt?: number;
  vramMb: number;
  etaSec: number;
  error?: string;
};

export type SwapLogEntry = {
  at: number;
  kind: string;
  runtimeId: string;
  from?: string;
  durationMs?: number;
  message: string;
};

export type LocalRuntimesStatus = {
  enabled: boolean;
  gpu: { name: string; totalMb: number; usedMb: number; freeMb: number } | null;
  runtimes: RuntimeStatus[];
  swap: SwapProgress | null;
  log: SwapLogEntry[];
};

export type LocalRuntimesState = {
  status: LocalRuntimesStatus | null;
  /** null = unknown yet; true = gateway predates localRuntimes.*. */
  unsupported: boolean | null;
  loading: boolean;
  error: string | null;
  /** Runtime id with a Start/Stop click in flight. */
  pending: string | null;
  models: LocalModelRow[];
  /** Latest sample per session key ("" when a run has none). */
  speed: Record<string, LocalSpeedSample>;
  /** The last control failed because runs are active; offer an explicit force. */
  forceOffer: { id: string; method: ControlMethod; message: string } | null;
};

type ControlMethod = "localRuntimes.start" | "localRuntimes.stop";

export type ParamCapability = {
  key: string;
  group: "load" | "inference";
  label: string;
  hint: string;
  kind: "int" | "float" | "text" | "list" | "longtext" | "choice";
  min?: number;
  max?: number;
  step?: number;
  choices?: string[];
  applies: "none" | "reload" | "restart";
  supported: boolean;
  unsupportedReason?: string;
};

export type ModelSpeed = {
  at: number;
  source: "engine" | "measured";
  tokensPerSec?: number;
  promptTokensPerSec?: number;
  outputTokens?: number;
  promptTokens?: number;
  ttftMs?: number;
  loadMs?: number;
};

export type LocalSettings = {
  load?: Record<string, unknown>;
  inference?: Record<string, unknown>;
};

export type LocalModelRow = {
  runtimeId: string;
  runtimeLabel: string;
  engine: "ollama" | "vllm" | "openai" | "llamacpp" | "strata" | "basalt" | "lmstudio";
  model: string;
  provider: string;
  loaded: boolean;
  /** Set after Apply when the engine restarts to take new load settings. */
  restarting?: boolean;
  maxContext?: number;
  defaults: Record<string, unknown>;
  settings: LocalSettings;
  params: ParamCapability[];
  memoryEstimateMb?: number;
  memoryNote?: string;
  speed?: ModelSpeed;
  family?: string;
  quantization?: string;
  /** Context a run really uses (saved, else shipped for this server). */
  effectiveContext?: number;
  kvCache?: {
    type: "f16" | "q8_0" | "q4_0";
    quantized: boolean;
    source: string;
    contextWhenQuantized?: number;
    enableCommand: string;
    dropInPath: string;
    dropIn: string;
  };
};

export type LocalSpeedSample = ModelSpeed & {
  phase: "live" | "final";
  runId?: string;
  sessionKey?: string;
  runtimeId: string;
  engine: string;
  model: string;
  elapsedMs: number;
};

type RequestClient = {
  request<T = unknown>(method: string, params?: unknown): Promise<T>;
  supports?: (method: string) => boolean;
};

let client: RequestClient | null = null;
let state: LocalRuntimesState = {
  status: null,
  unsupported: null,
  loading: false,
  error: null,
  pending: null,
  models: [],
  speed: {},
  forceOffer: null,
};
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let seq = 0;

function emit(): void {
  if (typeof window === "undefined" || typeof CustomEvent === "undefined") return;
  window.dispatchEvent(new CustomEvent(LOCAL_RUNTIMES_WINDOW_EVENT, { detail: state }));
}

function set(patch: Partial<LocalRuntimesState>): void {
  state = { ...state, ...patch };
  emit();
  syncPoll();
}

/** While a swap runs, poll so VRAM + states stay live (events carry only progress). */
function syncPoll(): void {
  const swapping = !!state.status?.swap || state.pending !== null;
  if (swapping && !pollTimer && typeof setInterval !== "undefined") {
    pollTimer = setInterval(() => void refreshLocalRuntimes(), 3000);
  } else if (!swapping && pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

/** Any gateway call through the attached client (Local Models hub + settings panel). */
export async function localRequest<T = unknown>(method: string, params?: unknown): Promise<T> {
  if (!client) throw new Error("Not connected to the gateway");
  return client.request<T>(method, params ?? {});
}

export function getLocalRuntimesState(): LocalRuntimesState {
  return state;
}

export function onLocalRuntimes(fn: (s: LocalRuntimesState) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const h = (e: Event) => fn((e as CustomEvent<LocalRuntimesState>).detail ?? state);
  window.addEventListener(LOCAL_RUNTIMES_WINDOW_EVENT, h);
  return () => window.removeEventListener(LOCAL_RUNTIMES_WINDOW_EVENT, h);
}

/** Called on every gateway hello. */
export function attachLocalRuntimesClient(next: RequestClient | null): void {
  client = next;
  if (!next) return;
  if (typeof next.supports === "function" && !next.supports("localRuntimes.status")) {
    set({ unsupported: true, status: null });
    return;
  }
  void refreshLocalRuntimes();
}

export function normalizeStatus(raw: unknown): LocalRuntimesStatus | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.runtimes)) return null;
  return {
    enabled: r.enabled !== false,
    gpu: (r.gpu as LocalRuntimesStatus["gpu"]) ?? null,
    runtimes: r.runtimes as RuntimeStatus[],
    swap: (r.swap as SwapProgress | null) ?? null,
    log: Array.isArray(r.log) ? (r.log as SwapLogEntry[]) : [],
  };
}

export async function refreshLocalRuntimes(): Promise<LocalRuntimesState> {
  if (!client) return state;
  const mine = ++seq;
  if (!state.status) set({ loading: true });
  try {
    const res = await client.request<unknown>("localRuntimes.status", {});
    if (mine !== seq) return state;
    set({ status: normalizeStatus(res), unsupported: false, loading: false, error: null });
  } catch (err) {
    if (mine !== seq) return state;
    const msg = err instanceof Error ? err.message : String(err);
    if (/unknown method|not found/i.test(msg)) set({ unsupported: true, loading: false });
    else set({ loading: false, error: msg });
  }
  return state;
}

function scheduleRefresh(ms = 500): void {
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    void refreshLocalRuntimes();
  }, ms);
}

/** Route a gateway event; returns true when it was a runtime status event. */
export function handleLocalRuntimesEvent(event: string, payload: unknown): boolean {
  if (event !== LOCAL_RUNTIMES_EVENT) return false;
  const p = (payload ?? {}) as { swap?: SwapProgress | null };
  if (state.status) set({ status: { ...state.status, swap: p.swap ?? null } });
  scheduleRefresh(p.swap ? 1500 : 300);
  return true;
}

async function control(method: ControlMethod, id: string, force = false): Promise<boolean> {
  if (!client) return false;
  set({ pending: id, error: null, forceOffer: null });
  try {
    // Waiting lets a refusal (active runs, no VRAM) reach the button that asked.
    await client.request(method, { id, wait: true, ...(force ? { force: true } : {}) });
    await refreshLocalRuntimes();
    void refreshLocalModels();
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    set({
      error: message,
      forceOffer: /still active/.test(message) ? { id, method, message } : null,
    });
    return false;
  } finally {
    // Start returns at once; keep "pending" until the swap event clears it.
    setTimeout(() => {
      if (state.pending === id) set({ pending: null });
    }, 1500);
  }
}

export const startLocalRuntime = (id: string) => control("localRuntimes.start", id);
export const stopLocalRuntime = (id: string) => control("localRuntimes.stop", id);
/** Only ever from an explicit "End those runs" click. */
export function forceLocalRuntime(): Promise<boolean> {
  const offer = state.forceOffer;
  return offer ? control(offer.method, offer.id, true) : Promise.resolve(false);
}

export async function refreshLocalModels(): Promise<LocalModelRow[]> {
  if (!client) return state.models;
  try {
    const res = await client.request<{ models?: LocalModelRow[] }>("localRuntimes.models", {});
    set({ models: res?.models ?? [] });
  } catch {
    // older gateway: the settings list just stays empty
  }
  return state.models;
}

export async function saveLocalModelSettings(
  row: LocalModelRow,
  settings: LocalSettings | null,
): Promise<LocalModelRow | null> {
  if (!client) return null;
  const res = await client.request<{ model: LocalModelRow | null }>(
    settings ? "localRuntimes.modelSettings.set" : "localRuntimes.modelSettings.reset",
    { runtimeId: row.runtimeId, model: row.model, ...(settings ? { settings } : {}) },
  );
  await refreshLocalModels();
  return res?.model ?? null;
}

/** Route an agent event; true when it was a local speed sample. */
export function handleLocalSpeedEvent(payload: unknown): boolean {
  const s = parseLocalSpeedNotice(payload);
  if (!s) return false;
  set({ speed: { ...state.speed, [s.sessionKey ?? ""]: s } });
  return true;
}

export function parseLocalSpeedNotice(payload: unknown): LocalSpeedSample | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as { stream?: unknown; runId?: unknown; sessionKey?: unknown; data?: unknown };
  if (p.stream !== "notice" || !p.data || typeof p.data !== "object") return null;
  const d = p.data as Record<string, unknown>;
  if (d.kind !== "local_speed") return null;
  return {
    ...(d as unknown as LocalSpeedSample),
    at: Date.now(),
    runId: typeof p.runId === "string" ? p.runId : undefined,
    sessionKey: typeof p.sessionKey === "string" ? p.sessionKey : undefined,
  };
}

export function formatTps(n: number | undefined): string {
  if (n === undefined) return "–";
  return `${n >= 100 ? Math.round(n) : n.toFixed(1)} tok/s`;
}

export function formatMs(ms: number | undefined): string {
  if (ms === undefined) return "–";
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;
}

/** Agent `notice` with kind `runtime_status` (the chat status line). */
export type RuntimeStatusNotice = {
  runId?: string;
  sessionKey?: string;
  runtimeId: string;
  label: string;
  phase: SwapPhase;
  message: string;
  etaSec: number;
  elapsedSec: number;
  fromLabel?: string;
  /** Client clock when received, minus elapsed — for a smooth local timer. */
  startedAtLocal: number;
};

export function parseRuntimeStatusNotice(payload: unknown, now = Date.now()): RuntimeStatusNotice | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as { stream?: unknown; runId?: unknown; sessionKey?: unknown; data?: unknown };
  if (p.stream !== "notice" || !p.data || typeof p.data !== "object") return null;
  const d = p.data as Record<string, unknown>;
  if (d.kind !== "runtime_status" || typeof d.message !== "string") return null;
  const elapsedSec = typeof d.elapsedSec === "number" ? d.elapsedSec : 0;
  return {
    runId: typeof p.runId === "string" ? p.runId : undefined,
    sessionKey: typeof p.sessionKey === "string" ? p.sessionKey : undefined,
    runtimeId: String(d.runtimeId ?? ""),
    label: String(d.label ?? d.runtimeId ?? "local model"),
    phase: (d.phase as SwapPhase) ?? "starting",
    message: d.message,
    etaSec: typeof d.etaSec === "number" ? d.etaSec : 0,
    elapsedSec,
    ...(typeof d.fromLabel === "string" ? { fromLabel: d.fromLabel } : {}),
    startedAtLocal: now - elapsedSec * 1000,
  };
}

export function formatMb(mb: number): string {
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}

export function resetLocalRuntimesForTests(): void {
  client = null;
  state = {
    status: null,
    unsupported: null,
    loading: false,
    error: null,
    pending: null,
    models: [],
    speed: {},
    forceOffer: null,
  };
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
}
