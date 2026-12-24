/**
 * Live follow for UI Forge runs. While at least one connection is subscribed to
 * a run, poll its cheap runSignature() every ~1.5 s; on change rebuild the
 * snapshot and push a 'workspace.forge.update' event to the subscribed
 * connections only. Polling stops as soon as nobody is subscribed.
 *
 * The action log is sorted by time and its tail can be rewritten (the trailing
 * "Phase: …" line moves, judge lines land with score-file timestamps), so the
 * delta is "keep the first `base` lines, then append `lines`" rather than a
 * pure append cursor. A client whose log is shorter than `base` refetches.
 */
import {
  cleanLines,
  getTimeline,
  mapSnapshot,
  type ForgeLine,
  type TimelineModule,
} from "./ui-forge.js";

export const FORGE_UPDATE_EVENT = "workspace.forge.update";
export const FORGE_POLL_MS = 1_500;

type Broadcast = (
  event: string,
  payload: unknown,
  opts?: { dropIfSlow?: boolean; connIds?: ReadonlySet<string> },
) => void;

type Watch = {
  runId: string;
  conns: Set<string>;
  signature: string | null;
  lines: ForgeLine[];
  timer: ReturnType<typeof setInterval> | null;
  broadcast: Broadcast;
  busy: boolean;
};

const watches = new Map<string, Watch>();

const lineKey = (l: ForgeLine) =>
  `${l.at ?? ""}\u0000${l.role ?? ""}\u0000${l.text}\u0000${l.detail ?? ""}`;

/** Length of the common prefix of two logs. */
export function commonPrefix(a: ForgeLine[], b: ForgeLine[]): number {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && lineKey(a[i]!) === lineKey(b[i]!)) i++;
  return i;
}

export function buildForgeUpdate(
  runId: string,
  prevLines: ForgeLine[],
  snap: ReturnType<TimelineModule["runSnapshot"]>,
) {
  const { lines, ...head } = mapSnapshot(snap);
  const base = commonPrefix(prevLines, lines);
  return {
    runId,
    signature: snap.signature,
    base,
    lines: lines.slice(base),
    total: lines.length,
    head,
  };
}

async function tick(w: Watch, timeline?: TimelineModule): Promise<void> {
  if (w.busy) return;
  w.busy = true;
  try {
    const tl = timeline ?? (await getTimeline());
    const sig = tl.runSignature(w.runId);
    if (sig === w.signature) return;
    const snap = tl.runSnapshot(w.runId);
    const update = buildForgeUpdate(w.runId, w.lines, snap);
    w.signature = sig;
    w.lines = cleanLines(snap.lines);
    if (w.conns.size)
      w.broadcast(FORGE_UPDATE_EVENT, update, { connIds: w.conns, dropIfSlow: true });
  } catch {
    // run deleted / ui-forge gone mid-run: keep polling quietly, the client shows the last state
  } finally {
    w.busy = false;
  }
}

/**
 * Subscribe a connection. `snapshotLines` / `signature` seed the watch with
 * what the caller just sent the client, so the first push is a true delta.
 */
export async function subscribeForgeRun(
  runId: string,
  connId: string,
  broadcast: Broadcast,
  opts: { pollMs?: number } = {},
): Promise<{ runId: string; subscribers: number; signature: string | null }> {
  let w = watches.get(runId);
  if (!w) {
    const tl = await getTimeline();
    const snap = tl.runSnapshot(runId);
    w = {
      runId,
      conns: new Set(),
      signature: snap.signature,
      lines: cleanLines(snap.lines),
      timer: null,
      broadcast,
      busy: false,
    };
    watches.set(runId, w);
  }
  w.broadcast = broadcast;
  w.conns.add(connId);
  if (!w.timer) {
    const watch = w;
    w.timer = setInterval(() => void tick(watch), opts.pollMs ?? FORGE_POLL_MS);
    (w.timer as { unref?: () => void }).unref?.();
  }
  return { runId, subscribers: w.conns.size, signature: w.signature };
}

function stopIfIdle(w: Watch): void {
  if (w.conns.size) return;
  if (w.timer) clearInterval(w.timer);
  w.timer = null;
  watches.delete(w.runId);
}

/** Unsubscribe one connection from one run (or from every run when runId is omitted). */
export function unsubscribeForgeRun(connId: string, runId?: string): number {
  let removed = 0;
  for (const w of [...watches.values()]) {
    if (runId && w.runId !== runId) continue;
    if (w.conns.delete(connId)) removed++;
    stopIfIdle(w);
  }
  return removed;
}

/** The gateway connection went away. */
export function forgeConnectionClosed(connId: string): void {
  unsubscribeForgeRun(connId);
}

export function forgeWatchStats(): Array<{ runId: string; subscribers: number; polling: boolean }> {
  return [...watches.values()].map((w) => ({
    runId: w.runId,
    subscribers: w.conns.size,
    polling: Boolean(w.timer),
  }));
}

/** Tests: run one poll cycle now. */
export async function __tickForgeWatchForTest(
  runId: string,
  timeline?: TimelineModule,
): Promise<void> {
  const w = watches.get(runId);
  if (w) await tick(w, timeline);
}

export function __resetForgeWatchesForTest(): void {
  for (const w of watches.values()) if (w.timer) clearInterval(w.timer);
  watches.clear();
}
