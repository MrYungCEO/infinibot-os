import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { heapLevel, sampleHeap, startHeapMonitor, trimHeapFile } from "./heap-monitor.js";

let dir: string | null = null;
afterEach(() => {
  vi.useRealTimers();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = null;
});

describe("heap monitor", () => {
  it("samples real numbers against the V8 limit", () => {
    const s = sampleHeap();
    expect(s.heapLimitMb).toBeGreaterThan(0);
    expect(s.heapUsedMb).toBeGreaterThan(0);
    expect(s.usedRatio).toBeGreaterThan(0);
    expect(s.usedRatio).toBeLessThan(1);
  });

  it("classifies warn/critical thresholds", () => {
    expect(heapLevel(0.5)).toBe("ok");
    expect(heapLevel(0.8)).toBe("warn");
    expect(heapLevel(0.95)).toBe("critical");
  });

  it("appends a sample per tick and the file stays bounded", () => {
    dir = mkdtempSync(path.join(os.tmpdir(), "ib-heapmon-"));
    const file = path.join(dir, "diagnostics", "heap.jsonl");
    vi.useFakeTimers();
    const stop = startHeapMonitor({ file, intervalMs: 1000, log: () => {} });
    vi.advanceTimersByTime(3000);
    stop();
    const lines = readFileSync(file, "utf8").trim().split("\n");
    expect(lines.length).toBe(4);
    expect(JSON.parse(lines[0]).heapLimitMb).toBeGreaterThan(0);

    writeFileSync(file, `${Array.from({ length: 10_000 }, (_, i) => `{"i":${i}}`).join("\n")}\n`);
    trimHeapFile(file, 100);
    const kept = readFileSync(file, "utf8").trim().split("\n");
    expect(kept).toHaveLength(100);
    expect(kept[99]).toBe('{"i":9999}');
  });
});
