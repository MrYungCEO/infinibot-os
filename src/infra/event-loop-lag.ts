/**
 * Gateway event-loop lag monitor (perf_hooks.monitorEventLoopDelay).
 *
 * A blocked event loop is what makes every RPC — WS handshakes included —
 * slow "under load". This keeps a rolling histogram, logs a warning when a
 * one-minute window had a long stall, and exposes a snapshot for diagnostics
 * (e.g. the "coder spawn accepted / timings" log lines).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { monitorEventLoopDelay, type IntervalHistogram } from "node:perf_hooks";
import { createSubsystemLogger } from "../logging/subsystem.js";

const log = createSubsystemLogger("event-loop");

const WINDOW_MS = 60_000;
/** Log the window when its worst stall reaches this. */
const WARN_MAX_MS = 1_000;

let histogram: IntervalHistogram | null = null;
let windowTimer: ReturnType<typeof setInterval> | null = null;
let lastWindow: EventLoopLagSnapshot | null = null;

export interface EventLoopLagSnapshot {
  p50Ms: number;
  p99Ms: number;
  maxMs: number;
  meanMs: number;
  /** Length of the sampled window in ms. */
  windowMs: number;
}

const ms = (ns: number) => Math.round((ns / 1e6) * 10) / 10;

function read(h: IntervalHistogram, windowMs: number): EventLoopLagSnapshot {
  return {
    p50Ms: ms(h.percentile(50)),
    p99Ms: ms(h.percentile(99)),
    maxMs: ms(h.max),
    meanMs: ms(Number.isFinite(h.mean) ? h.mean : 0),
    windowMs,
  };
}

let windowStartedAt = 0;

export function startEventLoopLagMonitor(): void {
  if (histogram || process.env.INFINIBOT_SKIP_EVENT_LOOP_MONITOR === "1") return;
  histogram = monitorEventLoopDelay({ resolution: 20 });
  histogram.enable();
  windowStartedAt = Date.now();
  windowTimer = setInterval(() => {
    if (!histogram) return;
    const snap = read(histogram, Date.now() - windowStartedAt);
    lastWindow = snap;
    histogram.reset();
    windowStartedAt = Date.now();
    if (snap.maxMs >= WARN_MAX_MS) {
      log.warn("event loop stalled", { ...snap });
    }
  }, WINDOW_MS);
  windowTimer.unref?.();
  startProfileRequestWatcher();
}

/**
 * On-demand CPU profile without signals or an inspector port (SIGUSR1 restarts
 * the gateway): touch ~/.infinibot/diag/cpu-profile.request and the gateway
 * records an in-process CPU profile (default 30 s; the file may hold a number of
 * seconds, max 120) to ~/.infinibot/diag/gateway-<ts>.cpuprofile.
 */
let profileBusy = false;
function startProfileRequestWatcher(): void {
  const dir = path.join(os.homedir(), ".infinibot", "diag");
  const req = path.join(dir, "cpu-profile.request");
  const timer = setInterval(() => {
    if (profileBusy || !fs.existsSync(req)) return;
    let secs = 30;
    try {
      const n = Number(fs.readFileSync(req, "utf8").trim());
      if (Number.isFinite(n) && n > 0) secs = Math.min(120, n);
      fs.rmSync(req, { force: true });
    } catch {
      return;
    }
    profileBusy = true;
    void (async () => {
      const { Session } = await import("node:inspector");
      const session = new Session();
      session.connect();
      const post = (method: string, params?: object) =>
        new Promise<unknown>((resolve, reject) =>
          session.post(method, params ?? {}, (err, res) => (err ? reject(err) : resolve(res))),
        );
      try {
        await post("Profiler.enable");
        await post("Profiler.setSamplingInterval", { interval: 1000 });
        await post("Profiler.start");
        await new Promise((r) => setTimeout(r, secs * 1000));
        const res = (await post("Profiler.stop")) as { profile: unknown };
        const out = path.join(dir, `gateway-${Date.now()}.cpuprofile`);
        fs.writeFileSync(out, JSON.stringify(res.profile));
        log.warn("cpu profile written", { file: out, secs });
      } catch (err) {
        log.warn("cpu profile failed", { error: String(err) });
      } finally {
        session.disconnect();
        profileBusy = false;
      }
    })();
  }, 5000);
  timer.unref?.();
}

/** Current (partial) window, or the last full one when the current is empty. */
export function eventLoopLagSnapshot(): EventLoopLagSnapshot | null {
  if (!histogram) return lastWindow;
  if (histogram.count === 0) return lastWindow;
  return read(histogram, Date.now() - windowStartedAt);
}

export function lastEventLoopLagWindow(): EventLoopLagSnapshot | null {
  return lastWindow;
}

/** Test hook. */
export function stopEventLoopLagMonitor(): void {
  histogram?.disable();
  histogram = null;
  if (windowTimer) clearInterval(windowTimer);
  windowTimer = null;
  lastWindow = null;
}
