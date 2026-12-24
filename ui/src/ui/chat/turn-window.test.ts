import { describe, expect, it } from "vitest";
import { FOLLOW_NEWEST, resolveTurnWindow, slideNewer, slideOlder } from "./turn-window";

const ids = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `t${from + i}`);

describe("turn window", () => {
  it("follows the newest turns by default and caps the DOM size", () => {
    expect(resolveTurnWindow(ids(1000), FOLLOW_NEWEST, 240)).toEqual({ start: 760, end: 1000 });
    expect(resolveTurnWindow(ids(10), FOLLOW_NEWEST, 240)).toEqual({ start: 0, end: 10 });
  });

  it("slides older then newer back to following, never exceeding the size and never skipping a turn", () => {
    const all = ids(1000);
    let win = FOLLOW_NEWEST;
    let prev = resolveTurnWindow(all, win, 240);
    const seen = new Set<number>();
    for (let i = prev.start; i < prev.end; i++) seen.add(i);
    for (;;) {
      const next = slideOlder(all, win, 240, 80);
      if (!next) break;
      win = next;
      const r = resolveTurnWindow(all, win, 240);
      expect(r.end - r.start).toBeLessThanOrEqual(240);
      expect(r.end).toBeGreaterThan(prev.start); // overlaps: nothing skipped
      for (let i = r.start; i < r.end; i++) seen.add(i);
      prev = r;
    }
    expect(prev.start).toBe(0);
    expect(seen.size).toBe(1000);
    let guard = 0;
    for (;;) {
      const next = slideNewer(all, win, 240, 80);
      if (!next || guard++ > 50) break;
      win = next;
    }
    expect(win).toEqual(FOLLOW_NEWEST);
  });

  it("is anchored by ids: an older page prepended or a live reply appended does not move the window", () => {
    const all = ids(500, 100);
    const win = slideOlder(all, FOLLOW_NEWEST, 240, 80)!;
    const before = resolveTurnWindow(all, win, 240);
    const grown = [...ids(100, 0), ...all, "live-1"];
    const after = resolveTurnWindow(grown, win, 240);
    expect(grown.slice(after.start, after.end)).toEqual(all.slice(before.start, before.end));
  });
});
