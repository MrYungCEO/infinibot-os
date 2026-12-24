/**
 * No-progress timeout for local runs. A fixed wall clock kills a healthy
 * 40-minute Qwen job and is far too patient with a dead one; instead every
 * token / tool event pushes the deadline out, and the run is aborted only
 * after `idleMs` with nothing happening. A hard ceiling still applies.
 */
export type ProgressWatchdog = {
  /** Something happened (token delta, tool start/end, status). */
  touch: (what?: string) => void;
  /** Pause while the run is legitimately waiting (queued, child agent running). */
  pause: () => void;
  resume: () => void;
  stop: () => void;
  readonly lastProgressAt: number;
  readonly events: number;
};

export function startProgressWatchdog(params: {
  idleMs: number;
  /** Absolute ceiling (ms) from start; 0/undefined = none. */
  hardMs?: number;
  onTimeout: (reason: { kind: "no-progress" | "hard"; idleMs: number; last?: string }) => void;
  now?: () => number;
  /** Check interval; default min(idleMs/4, 5s). */
  tickMs?: number;
}): ProgressWatchdog {
  const now = params.now ?? Date.now;
  const startedAt = now();
  let last = startedAt;
  let lastWhat: string | undefined;
  let paused = 0;
  let events = 0;
  let done = false;
  const tick = Math.max(10, params.tickMs ?? Math.min(Math.floor(params.idleMs / 4), 5000));
  const timer = setInterval(() => {
    if (done) return;
    const t = now();
    if (params.hardMs && t - startedAt >= params.hardMs) {
      done = true;
      clearInterval(timer);
      params.onTimeout({ kind: "hard", idleMs: t - last, last: lastWhat });
      return;
    }
    if (paused > 0) return;
    if (t - last >= params.idleMs) {
      done = true;
      clearInterval(timer);
      params.onTimeout({ kind: "no-progress", idleMs: t - last, last: lastWhat });
    }
  }, tick);
  (timer as { unref?: () => void }).unref?.();
  return {
    touch(what) {
      last = now();
      lastWhat = what;
      events += 1;
    },
    pause() {
      paused += 1;
    },
    resume() {
      paused = Math.max(0, paused - 1);
      last = now();
    },
    stop() {
      done = true;
      clearInterval(timer);
    },
    get lastProgressAt() {
      return last;
    },
    get events() {
      return events;
    },
  };
}
