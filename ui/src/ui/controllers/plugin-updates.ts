/**
 * Plugin updates, app-wide: one cached read of `plugins.updates.status` (the
 * gateway's cached registry check — never a network call) shared by every
 * surface that shows "an update is out": the Simple sidebar pill, the sticky
 * banner on a plugin's own page, and the Plugins page.
 *
 * Re-read on `plugins.updates.changed` and when an update finishes
 * (`plugins.update.progress` done/failed), so every surface shows the new
 * version without a page refresh.
 */

type Client = {
  request: <T = unknown>(method: string, params?: unknown) => Promise<T>;
  subscribe?: (fn: (evt: { event?: string; payload?: unknown }) => void) => () => void;
};

export type PluginUpdateEntry = {
  id: string;
  currentVersion?: string;
  latestVersion?: string;
  updateAvailable: boolean;
  paid?: boolean;
  lastFailure?: string;
  changelog?: Array<{ version: string; notes?: string }>;
};

export type PluginUpdateProgress = { stage: string; pct: number | null; version: string | null };

type Snapshot = {
  available: number;
  plugins: Record<string, PluginUpdateEntry>;
  progress: Record<string, PluginUpdateProgress>;
};

let client: Client | null = null;
let unsub: (() => void) | null = null;
let snapshot: Snapshot = { available: 0, plugins: {}, progress: {} };
const listeners = new Set<(s: Snapshot) => void>();
let inflight: Promise<void> | null = null;

function emit(): void {
  for (const fn of listeners) {
    try {
      fn(snapshot);
    } catch {
      /* a listener's error never breaks the others */
    }
  }
}

export function pluginUpdatesSnapshot(): Snapshot {
  return snapshot;
}

/** Re-read the cached update state (cheap: the gateway answers from disk). */
export function refreshPluginUpdates(): Promise<void> {
  if (!client) return Promise.resolve();
  if (inflight) return inflight;
  const c = client;
  inflight = (async () => {
    try {
      const res = await c.request<{ plugins?: Record<string, PluginUpdateEntry> }>(
        "plugins.updates.status",
        {},
      );
      const plugins = res?.plugins ?? {};
      snapshot = {
        ...snapshot,
        plugins,
        available: Object.values(plugins).filter((p) => p?.updateAvailable).length,
      };
      emit();
    } catch {
      /* older gateway / not an admin: no banner, no pill */
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

/** Bind to a gateway client (idempotent). */
export function bindPluginUpdates(next: Client | null): void {
  if (!next || next === client) return;
  unsub?.();
  client = next;
  unsub =
    next.subscribe?.((evt) => {
      if (evt.event === "plugins.updates.changed") void refreshPluginUpdates();
      if (evt.event === "plugins.update.progress") {
        const p = (evt.payload ?? {}) as {
          id?: string;
          stage?: string;
          pct?: number | null;
          version?: string | null;
        };
        if (!p.id || !p.stage) return;
        const progress = { ...snapshot.progress };
        if (p.stage === "done" || p.stage === "failed" || p.stage === "needs-review") {
          delete progress[p.id];
          snapshot = { ...snapshot, progress };
          emit();
          void refreshPluginUpdates();
        } else {
          progress[p.id] = { stage: p.stage, pct: p.pct ?? null, version: p.version ?? null };
          snapshot = { ...snapshot, progress };
          emit();
        }
      }
    }) ?? null;
  void refreshPluginUpdates();
}

export function onPluginUpdates(fn: (s: Snapshot) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Start an update from any surface (the gateway streams progress to all of them). */
export async function startPluginUpdate(
  id: string,
  version?: string,
): Promise<{ status: string; version?: string; restartRequired?: boolean; reloaded?: string }> {
  if (!client) throw new Error("Not connected to the gateway.");
  const res = await client.request<{
    status: string;
    version?: string;
    restartRequired?: boolean;
    reloaded?: string;
  }>("plugins.update", version ? { id, version } : { id });
  void refreshPluginUpdates();
  return res;
}

/** Test seam. */
export function resetPluginUpdatesForTests(): void {
  unsub?.();
  unsub = null;
  client = null;
  snapshot = { available: 0, plugins: {}, progress: {} };
  listeners.clear();
}
