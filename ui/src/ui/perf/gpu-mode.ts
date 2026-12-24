/**
 * GPU mode — how much GPU memory (VRAM) the control UI may use.
 *
 * When the owner runs local LLMs (llama.cpp / vLLM / Ollama) on the same GPU,
 * every MB the browser's GPU process holds is model context lost. A browser
 * showing the full UI (WebGL backgrounds, the PIXI/three.js world map, big
 * backdrop-filter blurs, promoted layers) measured 5.5 GB of VRAM.
 *
 *   full  — everything on.
 *   low   — no animated WebGL/canvas backgrounds, static/2D map, no
 *           backdrop-filter blur, rAF loops capped, CSS animations off,
 *           autoplay video paused, no layer promotion.
 *   none  — low + no WebGL contexts at all (existing ones are released via
 *           WEBGL_lose_context), CPU-backed 2D canvases, minimal compositing.
 *   auto  — (default) `low` while the gateway reports a local LLM resident on
 *           the GPU (`localRuntimes.gpuActivity`), `full` otherwise. A one-click
 *           override ("Use full effects") lasts until the model goes away.
 *
 * The resolved mode lands on <html data-gpu-mode="full|low|none"> (+ the legacy
 * `low-power` class for low/none, so every existing low-power gate applies).
 * Modules that own GPU work subscribe with `onGpuModeChange` and tear down /
 * re-create their contexts.
 *
 * Persisted in localStorage `infinibot:gpuMode`. Self-contained (no settings
 * store import) so engines can use it without import cycles.
 */

export type GpuModePref = "auto" | "full" | "low" | "none";
export type GpuMode = "full" | "low" | "none";
export type GpuModeReason = "user" | "local-llm" | "override" | "device" | "default";

export type LocalLlmActivity = {
  active: boolean;
  loading?: boolean;
  runtimes?: Array<{ id: string; label: string; state: string; vramMb?: number }>;
  checkedAt?: number;
};

export type GpuModeState = {
  pref: GpuModePref;
  mode: GpuMode;
  reason: GpuModeReason;
  localLlm: LocalLlmActivity | null;
  /** auto + local LLM, but the owner clicked "Use full effects". */
  overridden: boolean;
};

export const GPU_MODE_EVENT = "infinibot:gpu-mode";
export const GPU_MODE_PREFS: readonly GpuModePref[] = ["auto", "full", "low", "none"] as const;

/** Own key (not the settings blob): applySettings() rewrites that blob from
 *  in-memory state and would clobber a value written behind its back. */
const PREF_KEY = "infinibot:gpuMode";
const LEGACY_PERF_KEY = "infinibot:perfMode"; // "on" | "off" (perf.ts)
const LLM_CACHE_KEY = "infinibot:gpuMode:localLlm";
const OVERRIDE_KEY = "infinibot:gpuMode:override";
/** A cached "local LLM active" survives a reload for this long (boots straight into low). */
const LLM_CACHE_TTL_MS = 10 * 60_000;

export function isGpuModePref(v: unknown): v is GpuModePref {
  return v === "auto" || v === "full" || v === "low" || v === "none";
}

/**
 * Pure resolution. `auto` → `low` while a local LLM is active (unless the
 * owner overrode it for this LLM session), `low` on a weak device, else `full`.
 */
export function resolveGpuMode(input: {
  pref: GpuModePref;
  localLlmActive: boolean;
  lowPowerDevice?: boolean;
  override?: GpuMode | null;
}): { mode: GpuMode; reason: GpuModeReason; overridden: boolean } {
  if (input.pref !== "auto") return { mode: input.pref, reason: "user", overridden: false };
  if (input.localLlmActive) {
    if (input.override) return { mode: input.override, reason: "override", overridden: true };
    return { mode: "low", reason: "local-llm", overridden: false };
  }
  if (input.lowPowerDevice) return { mode: "low", reason: "device", overridden: false };
  return { mode: "full", reason: "default", overridden: false };
}

/** Normalise a `localRuntimes.gpuActivity` payload (tolerant of older gateways). */
export function normalizeLocalLlmActivity(raw: unknown): LocalLlmActivity | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.active !== "boolean") return null;
  return {
    active: r.active,
    loading: r.loading === true,
    runtimes: Array.isArray(r.runtimes)
      ? (r.runtimes as Array<Record<string, unknown>>).map((x) => ({
          id: String(x.id ?? ""),
          label: String(x.label ?? x.id ?? ""),
          state: String(x.state ?? "active"),
          ...(typeof x.vramMb === "number" ? { vramMb: x.vramMb } : {}),
        }))
      : [],
    checkedAt: typeof r.checkedAt === "number" ? r.checkedAt : Date.now(),
  };
}

/** Short human label for the chip ("llama.cpp (:8091)", "2 local models"). */
export function describeLocalLlm(a: LocalLlmActivity | null): string {
  const rs = a?.runtimes ?? [];
  if (rs.length === 0) return "local LLM";
  if (rs.length === 1) return rs[0]!.label || "local LLM";
  return `${rs.length} local models`;
}

// ── storage ────────────────────────────────────────────────────────────

function safeLocal(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

function safeSession(): Storage | null {
  try {
    return typeof sessionStorage !== "undefined" ? sessionStorage : null;
  } catch {
    return null;
  }
}

/** The stored preference, migrating the old perfMode switch. */
export function readGpuModePref(): GpuModePref {
  const ls = safeLocal();
  if (!ls) return "auto";
  try {
    const v = ls.getItem(PREF_KEY);
    if (isGpuModePref(v)) return v;
    const legacy = ls.getItem(LEGACY_PERF_KEY);
    if (legacy === "on") return "low";
    if (legacy === "off") return "full";
  } catch {
    /* blocked */
  }
  return "auto";
}

function writeGpuModePref(pref: GpuModePref): void {
  const ls = safeLocal();
  if (!ls) return;
  try {
    ls.setItem(PREF_KEY, pref);
    // The explicit choice supersedes the legacy switch.
    ls.removeItem(LEGACY_PERF_KEY);
  } catch {
    /* blocked */
  }
}

function readCachedLocalLlm(now = Date.now()): LocalLlmActivity | null {
  try {
    const raw = safeLocal()?.getItem(LLM_CACHE_KEY);
    if (!raw) return null;
    const a = normalizeLocalLlmActivity(JSON.parse(raw));
    if (!a || !a.checkedAt || now - a.checkedAt > LLM_CACHE_TTL_MS) return null;
    return a;
  } catch {
    return null;
  }
}

function readOverride(): GpuMode | null {
  try {
    const v = safeSession()?.getItem(OVERRIDE_KEY);
    return v === "full" || v === "low" || v === "none" ? v : null;
  } catch {
    return null;
  }
}

function writeOverride(v: GpuMode | null): void {
  try {
    const ss = safeSession();
    if (!ss) return;
    if (v) ss.setItem(OVERRIDE_KEY, v);
    else ss.removeItem(OVERRIDE_KEY);
  } catch {
    /* blocked */
  }
}

function detectLowPowerDevice(): boolean {
  try {
    const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
    const cores = navigator.hardwareConcurrency || 0;
    let reduced = false;
    try {
      reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch {
      /* no matchMedia */
    }
    return reduced || (typeof mem === "number" && mem > 0 && mem <= 4) || (cores > 0 && cores <= 4);
  } catch {
    return false;
  }
}

// ── live state ─────────────────────────────────────────────────────────

let pref: GpuModePref | null = null;
let localLlm: LocalLlmActivity | null = null;
let localLlmLoaded = false;
let lowPowerDevice: boolean | null = null;
let current: GpuModeState | null = null;
const listeners = new Set<(s: GpuModeState) => void>();

function compute(): GpuModeState {
  pref ??= readGpuModePref();
  if (!localLlmLoaded) {
    localLlm = readCachedLocalLlm();
    localLlmLoaded = true;
  }
  lowPowerDevice ??= detectLowPowerDevice();
  const r = resolveGpuMode({
    pref,
    localLlmActive: localLlm?.active === true,
    lowPowerDevice,
    override: readOverride(),
  });
  return { pref, localLlm, ...r };
}

export function getGpuModeState(): GpuModeState {
  current ??= compute();
  return current;
}

/** The resolved mode right now. */
export function getGpuMode(): GpuMode {
  return getGpuModeState().mode;
}

/** low or none: skip decorative GPU work. */
export function isReducedGpu(): boolean {
  return getGpuMode() !== "full";
}

/** none: no WebGL at all. */
export function isNoGpu(): boolean {
  return getGpuMode() === "none";
}

export function onGpuModeChange(fn: (s: GpuModeState) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function update(): void {
  const prev = current;
  current = compute();
  applyGpuModeToDocument(current);
  const changed =
    !prev ||
    prev.mode !== current.mode ||
    prev.pref !== current.pref ||
    prev.reason !== current.reason ||
    (prev.localLlm?.active ?? false) !== (current.localLlm?.active ?? false) ||
    describeLocalLlm(prev.localLlm) !== describeLocalLlm(current.localLlm);
  if (!changed) return;
  if (prev && prev.mode !== "none" && current.mode === "none") releaseAllWebglContexts();
  if (prev && prev.mode === "none" && current.mode !== "none") unhideReleasedCanvases();
  for (const fn of [...listeners]) {
    try {
      fn(current);
    } catch (err) {
      console.warn("[gpu-mode] listener failed:", err);
    }
  }
  try {
    window.dispatchEvent(new CustomEvent(GPU_MODE_EVENT, { detail: current }));
  } catch {
    /* no window */
  }
  reportToDesktop(current);
}

/** Owner picked a mode (Settings › Appearance, command palette, chip). */
export function setGpuModePref(next: GpuModePref): void {
  if (!isGpuModePref(next)) return;
  pref = next;
  writeGpuModePref(next);
  writeOverride(null);
  update();
}

/** Chip: "Use full effects" while a local LLM runs (auto only, until it stops). */
export function overrideAutoGpuMode(mode: GpuMode | null): void {
  writeOverride(mode);
  update();
}

/** Gateway → `localRuntimes.gpuActivity` (event or RPC result). */
export function setLocalLlmActivity(raw: unknown): void {
  const a = normalizeLocalLlmActivity(raw);
  if (!a) return;
  const wasActive = localLlm?.active === true;
  localLlm = a;
  localLlmLoaded = true;
  try {
    const ls = safeLocal();
    if (a.active) ls?.setItem(LLM_CACHE_KEY, JSON.stringify({ ...a, checkedAt: Date.now() }));
    else ls?.removeItem(LLM_CACHE_KEY);
  } catch {
    /* blocked */
  }
  // The override is per LLM session: once the model goes away, the next one
  // gets the low-VRAM default again.
  if (wasActive && !a.active) writeOverride(null);
  update();
}

/** Test seam. */
export function resetGpuModeForTest(): void {
  pref = null;
  localLlm = null;
  localLlmLoaded = false;
  lowPowerDevice = null;
  current = null;
  listeners.clear();
}

// ── document ───────────────────────────────────────────────────────────

export function applyGpuModeToDocument(s: GpuModeState = getGpuModeState()): void {
  try {
    const root = document.documentElement;
    root.dataset.gpuMode = s.mode;
    root.dataset.gpuReason = s.reason;
    // Every existing low-power gate (low-power.css, app-branding static bg,
    // review-mesh LOD, glass views' :root.low-power rules) keys off this class.
    root.classList.toggle("low-power", s.mode !== "full");
  } catch {
    /* no document */
  }
  if (s.mode !== "full") pauseDecorativeMedia();
}

// ── Electron bridge (desktop app) ──────────────────────────────────────

type DesktopGpuBridge = {
  set?: (p: { pref: GpuModePref; mode: GpuMode }) => Promise<unknown> | unknown;
};

function reportToDesktop(s: GpuModeState): void {
  try {
    const bridge = (window as unknown as { infinibotGpu?: DesktopGpuBridge }).infinibotGpu;
    void bridge?.set?.({ pref: s.pref, mode: s.mode });
  } catch {
    /* not the desktop app */
  }
}

// ── governors (WebGL / 2D canvas / rAF / media) ────────────────────────

type WebglCtx = WebGLRenderingContext | WebGL2RenderingContext;

const webglContexts = new Set<WeakRef<WebglCtx>>();
const hiddenCanvases = new Set<WeakRef<HTMLCanvasElement>>();

function unhideReleasedCanvases(): void {
  for (const ref of hiddenCanvases) {
    const el = ref.deref();
    if (el?.isConnected) el.style.visibility = "";
  }
  hiddenCanvases.clear();
}
let governorsInstalled = false;

function trackContext(ctx: WebglCtx): void {
  if (typeof WeakRef === "undefined") return;
  webglContexts.add(new WeakRef(ctx));
}

/** Live (non-lost) WebGL contexts created by this page. */
export function liveWebglContextCount(): number {
  let n = 0;
  for (const ref of webglContexts) {
    const ctx = ref.deref();
    if (!ctx) {
      webglContexts.delete(ref);
      continue;
    }
    try {
      if (!ctx.isContextLost()) n += 1;
    } catch {
      /* ignore */
    }
  }
  return n;
}

/** Drop every WebGL context's GPU resources right now (WEBGL_lose_context). */
export function releaseAllWebglContexts(): number {
  let released = 0;
  for (const ref of webglContexts) {
    const ctx = ref.deref();
    webglContexts.delete(ref);
    if (!ctx) continue;
    try {
      if (ctx.isContextLost()) continue;
      ctx.getExtension("WEBGL_lose_context")?.loseContext();
      released += 1;
      // A lost context's canvas can paint blank (white) until its owner removes
      // it; hide it now, un-hide if the page goes back to a WebGL mode.
      const el = ctx.canvas;
      if (typeof HTMLCanvasElement !== "undefined" && el instanceof HTMLCanvasElement) {
        el.style.visibility = "hidden";
        hiddenCanvases.add(new WeakRef(el));
      }
    } catch {
      /* ignore */
    }
  }
  return released;
}

const WEBGL_TYPES = new Set(["webgl", "webgl2", "experimental-webgl"]);

function installCanvasGovernor(): void {
  if (typeof HTMLCanvasElement === "undefined") return;
  const proto = HTMLCanvasElement.prototype as unknown as {
    getContext: (this: HTMLCanvasElement, type: string, attrs?: unknown) => unknown;
  };
  const orig = proto.getContext;
  proto.getContext = function patchedGetContext(this: HTMLCanvasElement, type: string, attrs?: unknown) {
    const t = String(type).toLowerCase();
    if (WEBGL_TYPES.has(t)) {
      // none: refuse new WebGL contexts outright. Callers already handle a
      // null context (no-WebGL browsers); gated views render static fallbacks.
      if (getGpuMode() === "none") return null;
      const ctx = orig.call(this, type, attrs) as WebglCtx | null;
      if (ctx) trackContext(ctx);
      return ctx;
    }
    if (t === "2d" && getGpuMode() === "none") {
      // CPU-backed (software) 2D canvas: no GPU texture backing per canvas.
      const a = attrs && typeof attrs === "object" ? (attrs as Record<string, unknown>) : {};
      return orig.call(this, type, { ...a, willReadFrequently: true });
    }
    return orig.call(this, type, attrs);
  };
}

/** rAF cap: low ≈ 20 fps, none ≈ 8 fps. One-shot callbacks still run (later). */
const RAF_INTERVAL_MS: Record<GpuMode, number> = { full: 0, low: 50, none: 125 };
const OWN_RAF_BASE = 1_000_000_000;

function installRafGovernor(): void {
  if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") return;
  const nativeRaf = window.requestAnimationFrame.bind(window);
  const nativeCaf = window.cancelAnimationFrame.bind(window);
  const queue = new Map<number, FrameRequestCallback>();
  let nextId = OWN_RAF_BASE;
  let scheduled = false;
  let lastFlush = 0;

  const flush = (ts: number) => {
    scheduled = false;
    lastFlush = performance.now();
    const batch = [...queue.values()];
    queue.clear();
    for (const cb of batch) {
      try {
        cb(ts);
      } catch (err) {
        setTimeout(() => {
          throw err;
        });
      }
    }
  };

  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    const wait = Math.max(0, lastFlush + RAF_INTERVAL_MS[getGpuMode()] - performance.now());
    if (wait <= 1) nativeRaf(flush);
    else setTimeout(() => nativeRaf(flush), wait);
  };

  window.requestAnimationFrame = (cb: FrameRequestCallback): number => {
    if (getGpuMode() === "full") return nativeRaf(cb);
    const id = nextId++;
    queue.set(id, cb);
    schedule();
    return id;
  };
  window.cancelAnimationFrame = (id: number): void => {
    if (id >= OWN_RAF_BASE) queue.delete(id);
    else nativeCaf(id);
  };
}

/** Videos the owner started by hand (click / key) keep playing. */
const userStarted = new WeakSet<HTMLMediaElement>();

function userActive(): boolean {
  try {
    return (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation?.isActive === true;
  } catch {
    return false;
  }
}

function installMediaGovernor(): void {
  if (typeof HTMLMediaElement === "undefined") return;
  const proto = HTMLMediaElement.prototype;
  const origPlay = proto.play;
  proto.play = function patchedPlay(this: HTMLMediaElement) {
    if (this instanceof HTMLVideoElement && getGpuMode() !== "full" && !userActive() && !userStarted.has(this)) {
      // Autoplay / hover-preview video in low-VRAM mode: stay on the poster frame.
      return Promise.resolve();
    }
    if (userActive()) userStarted.add(this);
    return origPlay.call(this);
  };
  // Native <video controls>: a click on the element itself counts as a user start.
  window.addEventListener(
    "pointerdown",
    (e) => {
      const t = e.composedPath()[0];
      if (t instanceof HTMLVideoElement) userStarted.add(t);
    },
    { capture: true, passive: true },
  );
  // `autoplay` attributes start without play(): sweep while reduced.
  setInterval(() => {
    if (getGpuMode() !== "full" && !document.hidden) pauseDecorativeMedia();
  }, 4000);
}

function* deepVideos(root: Document | ShadowRoot): Generator<HTMLVideoElement> {
  for (const v of root.querySelectorAll("video")) yield v;
  for (const el of root.querySelectorAll("*")) {
    const sr = (el as HTMLElement).shadowRoot;
    if (sr) yield* deepVideos(sr);
  }
}

/** Pause autoplaying/decorative videos (not ones the owner started). */
export function pauseDecorativeMedia(): number {
  if (typeof document === "undefined") return 0;
  let paused = 0;
  try {
    for (const v of deepVideos(document)) {
      if (v.paused || userStarted.has(v)) continue;
      v.pause();
      v.autoplay = false;
      paused += 1;
    }
  } catch {
    /* ignore */
  }
  return paused;
}

/**
 * Boot: resolve + apply the mode, and install the governors. Must run before
 * any module creates a WebGL context (main.ts imports this first).
 */
export function initGpuMode(): GpuModeState {
  const s = getGpuModeState();
  applyGpuModeToDocument(s);
  if (!governorsInstalled) {
    governorsInstalled = true;
    try {
      installCanvasGovernor();
      installRafGovernor();
      installMediaGovernor();
    } catch (err) {
      console.warn("[gpu-mode] governors failed to install:", err);
    }
    try {
      (window as unknown as Record<string, unknown>).infinibotGpuMode = {
        get: getGpuModeState,
        set: setGpuModePref,
        liveWebglContexts: liveWebglContextCount,
        release: releaseAllWebglContexts,
      };
    } catch {
      /* no window */
    }
  }
  reportToDesktop(s);
  return s;
}
