/**
 * Gateway heap monitor: one cheap sample a minute (process.memoryUsage +
 * v8.getHeapStatistics, no heap walk, no pause) appended to
 * `<stateDir>/diagnostics/heap.jsonl`, plus an early warning in the gateway
 * log when the old-space heap crosses 75% / 90% of the V8 limit.
 *
 * Why: the live gateway used to climb to the ~4 GB V8 limit and die with
 * "Reached heap limit", and there was no way to see the curve without an
 * inspector (SIGUSR1 is the in-process restart signal here). The file is
 * bounded — it is trimmed to the newest MAX_LINES samples (~5 days).
 *
 * INFINIBOT_SKIP_HEAP_MONITOR=1 disables it.
 */
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import v8 from "node:v8";

import { resolveStateDir } from "../config/paths.js";

export const HEAP_MONITOR_INTERVAL_MS = 60_000;
const MAX_LINES = 7200;
const TRIM_CHECK_BYTES = 2 * 1024 * 1024;
const WARN_RATIO = 0.75;
const CRITICAL_RATIO = 0.9;

export interface HeapSample {
  ts: string;
  rssMb: number;
  heapUsedMb: number;
  heapTotalMb: number;
  heapLimitMb: number;
  externalMb: number;
  arrayBuffersMb: number;
  usedRatio: number;
}

const mb = (n: number) => Math.round(n / 1048576);

export function sampleHeap(): HeapSample {
  const m = process.memoryUsage();
  const h = v8.getHeapStatistics();
  return {
    ts: new Date().toISOString(),
    rssMb: mb(m.rss),
    heapUsedMb: mb(m.heapUsed),
    heapTotalMb: mb(m.heapTotal),
    heapLimitMb: mb(h.heap_size_limit),
    externalMb: mb(m.external),
    arrayBuffersMb: mb(m.arrayBuffers),
    usedRatio: Math.round((h.used_heap_size / h.heap_size_limit) * 1000) / 1000,
  };
}

export function heapMonitorFile(stateDir = resolveStateDir()): string {
  return path.join(stateDir, "diagnostics", "heap.jsonl");
}

/** Keep only the newest `maxLines` samples. */
export function trimHeapFile(file: string, maxLines = MAX_LINES): void {
  try {
    const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
    if (lines.length <= maxLines) return;
    writeFileSync(file, `${lines.slice(-maxLines).join("\n")}\n`);
  } catch {
    /* best effort */
  }
}

export type HeapLevel = "ok" | "warn" | "critical";

export function heapLevel(ratio: number): HeapLevel {
  if (ratio >= CRITICAL_RATIO) return "critical";
  if (ratio >= WARN_RATIO) return "warn";
  return "ok";
}

export function startHeapMonitor(opts?: {
  intervalMs?: number;
  file?: string;
  log?: (level: HeapLevel, msg: string) => void;
}): () => void {
  if (process.env.INFINIBOT_SKIP_HEAP_MONITOR === "1") return () => {};
  const file = opts?.file ?? heapMonitorFile();
  const log =
    opts?.log ??
    ((level: HeapLevel, msg: string) => (level === "ok" ? console.log(msg) : console.warn(msg)));
  let lastLevel: HeapLevel = "ok";
  const tick = () => {
    try {
      const s = sampleHeap();
      mkdirSync(path.dirname(file), { recursive: true });
      appendFileSync(file, `${JSON.stringify(s)}\n`);
      if (statSync(file).size > TRIM_CHECK_BYTES) trimHeapFile(file);
      const level = heapLevel(s.usedRatio);
      if (level !== lastLevel) {
        log(
          level,
          `[heap-monitor] heap ${s.heapUsedMb}/${s.heapLimitMb} MB (${Math.round(s.usedRatio * 100)}%) rss ${s.rssMb} MB — ${level === "ok" ? "back to normal" : level === "warn" ? "high; the gateway may start stalling" : "critical; near the V8 heap limit"}`,
        );
        lastLevel = level;
      }
    } catch {
      /* never let diagnostics hurt the gateway */
    }
  };
  tick();
  const timer = setInterval(tick, opts?.intervalMs ?? HEAP_MONITOR_INTERVAL_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}
