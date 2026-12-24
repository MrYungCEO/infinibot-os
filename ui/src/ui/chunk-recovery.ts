/**
 * Recover from lazy route-chunk load failures.
 *
 * Every page of the control UI is a lazy chunk (lazy-views.ts). When the fetch
 * of one of those chunks, or of a shared chunk they import, fails even once
 * (ERR_NETWORK_CHANGED from docker veth churn, a gateway blip, a dist swap that
 * removed the old hashed files), Chromium records the failure in the
 * document's module map. Every later import() that needs that URL rejects
 * immediately, even with a cache-busting query on the top-level chunk. The
 * page stays on "Loading …" (or empty) until a full browser refresh. That is
 * the "navigation doesn't load the page until I refresh" bug.
 *
 * The only thing that clears a poisoned module map is a new document, so
 * recovery is: wait until the network can reach the gateway again (probe the
 * failed URL with no-store), then reload the page the user navigated to. Guards:
 *  - a loop guard in sessionStorage (RELOAD_BUDGET per failed asset and
 *    RELOAD_MAX_TOTAL overall per RELOAD_WINDOW_MS, RELOAD_GAP_MS apart), so
 *    a truly broken asset can never cause a reload loop; a failure blocked by
 *    the guard is retried on a later navigation;
 *  - a failure in a background import that is not tied to a navigation does not
 *    reload under the user. It is remembered, and the next in-app navigation
 *    becomes the reload (a full load of the page they asked for);
 *  - when automatic recovery is not allowed, the page shows a "Reload" card
 *    instead of an endless "Loading …" (lazy-views.ts).
 */

const CHUNK_ERROR_RE =
  /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|unable to preload css|loading (css )?chunk [^ ]+ failed/i;

export const RECOVERY_STORAGE_KEY = "infinibot.chunkRecovery.v1";
/** Minimum gap between two automatic reloads. */
export const RELOAD_GAP_MS = 5_000;
/**
 * Loop guard, per RELOAD_WINDOW_MS: at most RELOAD_BUDGET automatic reloads
 * for the same failed asset (a loop can only come from one asset failing over
 * and over) and RELOAD_MAX_TOTAL overall (separate network blips).
 */
export const RELOAD_BUDGET = 3;
export const RELOAD_MAX_TOTAL = 8;
export const RELOAD_WINDOW_MS = 120_000;
/** A failure this soon after a navigation (or page boot) belongs to it. */
export const NAV_WINDOW_MS = 15_000;
/** How long to wait for the gateway to become reachable again. */
export const PROBE_BUDGET_MS = 20_000;
/** Two good probes this far apart = the network is stable enough to reload. */
export const STABLE_MS = 750;

export interface ChunkRecoveryEnv {
  now(): number;
  storage: Pick<Storage, "getItem" | "setItem"> | null;
  reload(): void;
  /** True when `url` can be fetched from the network right now. */
  probe(url: string): Promise<boolean>;
  sleep(ms: number): Promise<void>;
  currentUrl(): string;
  log(msg: string, detail?: unknown): void;
}

function defaultEnv(): ChunkRecoveryEnv {
  return {
    now: () => Date.now(),
    storage: (() => {
      try {
        return globalThis.sessionStorage ?? null;
      } catch {
        return null;
      }
    })(),
    reload: () => globalThis.location?.reload(),
    probe: async (url) => {
      try {
        const res = await fetch(url, { cache: "no-store", credentials: "same-origin" });
        return res.ok;
      } catch {
        return false;
      }
    },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    currentUrl: () => globalThis.location?.href ?? "/",
    log: (msg, detail) => console.warn(`[chunk-recovery] ${msg}`, detail ?? ""),
  };
}

let env: ChunkRecoveryEnv | null = null;
const E = (): ChunkRecoveryEnv => (env ??= defaultEnv());

let bootAt = Date.now();
let lastNavAt = 0;
/** A chunk failed outside a navigation: recover on the next one. */
let pendingFailure: string | null = null;
let recovering: Promise<boolean> | null = null;

export function isChunkLoadError(err: unknown): boolean {
  if (!err) return false;
  const e = err as { message?: unknown; name?: unknown };
  if (e.name === "ChunkLoadError") return true;
  const msg = typeof err === "string" ? err : String(e.message ?? "");
  return CHUNK_ERROR_RE.test(msg);
}

/** The asset URL named in a chunk-load error message, if any. */
export function chunkUrlFromError(err: unknown): string | null {
  const msg = typeof err === "string" ? err : String((err as { message?: unknown })?.message ?? "");
  const m = /(https?:\/\/[^\s'"]+?\.(?:m?js|css))(?:[?#][^\s'"]*)?/i.exec(msg);
  return m ? m[1]! : null;
}

type ReloadEntry = { t: number; u: string };

/** Recent automatic reloads (shared with the index.html boot guard). */
function recentReloads(): ReloadEntry[] {
  try {
    const raw = E().storage?.getItem(RECOVERY_STORAGE_KEY);
    const rec = raw ? (JSON.parse(raw) as { log?: unknown }) : null;
    const now = E().now();
    return (Array.isArray(rec?.log) ? (rec.log as ReloadEntry[]) : []).filter(
      (e) => e && Number.isFinite(e.t) && now - e.t < RELOAD_WINDOW_MS,
    );
  } catch {
    return [];
  }
}

/** May we reload automatically right now for this failed asset (loop guard)? */
export function canAutoReload(url = ""): boolean {
  const log = recentReloads();
  const last = log.length ? Math.max(...log.map((e) => e.t)) : Number.NEGATIVE_INFINITY;
  const same = log.filter((e) => e.u === url).length;
  return (
    log.length < RELOAD_MAX_TOTAL && same < RELOAD_BUDGET && E().now() - last >= RELOAD_GAP_MS
  );
}

/**
 * Wait for the network, then reload in place. Resolves true when a reload was
 * started, false when it was not allowed or the gateway stayed unreachable
 * (the failure is then retried on the next navigation).
 */
export function recoverFromChunkFailure(err: unknown): Promise<boolean> {
  if (recovering) return recovering;
  const url = chunkUrlFromError(err) ?? E().currentUrl();
  if (!canAutoReload(url)) {
    // Remember it: the next navigation (once the guard allows) recovers.
    pendingFailure = url;
    E().log("automatic reload budget used up; showing the reload card", url);
    return Promise.resolve(false);
  }
  recovering = (async () => {
    const e = E();
    const deadline = e.now() + PROBE_BUDGET_MS;
    let delay = 250;
    for (;;) {
      // Network changes come in bursts (docker veth churn): reloading in the
      // middle of one lands on the browser's error page. Require the asset
      // and the page itself to answer twice, STABLE_MS apart, before reloading.
      if ((await e.probe(url)) && (await e.sleep(STABLE_MS), await e.probe(url)) && (await e.probe(e.currentUrl()))) {
        pendingFailure = null;
        try {
          const log = [...recentReloads(), { t: e.now(), u: url }];
          e.storage?.setItem(RECOVERY_STORAGE_KEY, JSON.stringify({ at: e.now(), log, url }));
        } catch {
          /* storage full or private: the gap guard degrades to "no guard" for one reload */
        }
        e.log("route chunk failed to load; network is back, reloading this page", url);
        e.reload();
        return true;
      }
      if (e.now() >= deadline) break;
      await e.sleep(delay);
      delay = Math.min(delay * 2, 4000);
    }
    pendingFailure = url;
    e.log("gateway unreachable; will recover on the next navigation", url);
    return false;
  })().finally(() => {
    recovering = null;
  });
  return recovering;
}

/**
 * A chunk-load error surfaced somewhere (lazy view, unhandled rejection,
 * vite:preloadError). Recover now when it belongs to a navigation or to page
 * boot, else remember it for the next navigation.
 */
export function reportChunkFailure(err: unknown): void {
  if (!isChunkLoadError(err)) return;
  const now = E().now();
  const sinceNav = now - Math.max(lastNavAt, bootAt);
  if (sinceNav <= NAV_WINDOW_MS) {
    void recoverFromChunkFailure(err);
  } else {
    pendingFailure = chunkUrlFromError(err) ?? E().currentUrl();
  }
}

/** Called on every in-app navigation (app-settings setTab / popstate). */
export function noteNavigation(): void {
  lastNavAt = E().now();
  if (pendingFailure) void recoverFromChunkFailure(pendingFailure);
}

let installed = false;
/** Global listeners for chunk failures that no lazy view caught. */
export function installChunkRecovery(target: Window = window): void {
  if (installed) return;
  installed = true;
  // The inline boot guard in index.html stands down: the app handles it now.
  (target as Window & { __ibChunkRecoveryBooted?: boolean }).__ibChunkRecoveryBooted = true;
  // Vite dispatches this when a dynamic import's preload (modulepreload/CSS) fails.
  target.addEventListener("vite:preloadError", (ev) => {
    reportChunkFailure((ev as Event & { payload?: unknown }).payload);
  });
  target.addEventListener("unhandledrejection", (ev) => {
    reportChunkFailure((ev as PromiseRejectionEvent).reason);
  });
}

/** Test hook. */
export function __setChunkRecoveryEnvForTests(next: Partial<ChunkRecoveryEnv> | null): void {
  env = next ? { ...defaultEnv(), ...next } : null;
  bootAt = Number.NEGATIVE_INFINITY; // tests drive the navigation window explicitly
  lastNavAt = Number.NEGATIVE_INFINITY;
  pendingFailure = null;
  recovering = null;
}

/** Test hook. */
export function __pendingChunkFailure(): string | null {
  return pendingFailure;
}
