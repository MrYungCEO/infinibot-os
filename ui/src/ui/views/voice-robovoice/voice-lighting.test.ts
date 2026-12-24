import { describe, expect, it } from "vitest";
import { approach, lightChanged, lightTarget, orbOffsetIn, staticLight, stepLight } from "./voice-lighting.js";

describe("voice lighting", () => {
  it("idle is dim and cool, speaking warm and brightest", () => {
    const idle = lightTarget("idle", 1);
    const listen = lightTarget("listening", 0);
    const think = lightTarget("thinking", 0);
    const speak = lightTarget("speaking", 0);
    expect(idle.warm).toBe(0);
    expect(idle.i).toBeLessThan(listen.i);
    expect(listen.warm).toBeLessThan(think.warm);
    expect(think.warm).toBeLessThan(speak.warm);
    expect(speak.warm).toBe(1);
  });

  it("speaking and listening follow the level; idle and thinking ignore it", () => {
    expect(lightTarget("speaking", 1).i).toBeGreaterThan(lightTarget("speaking", 0).i);
    expect(lightTarget("listening", 1).i).toBeGreaterThan(lightTarget("listening", 0).i);
    expect(lightTarget("idle", 1)).toEqual(lightTarget("idle", 0));
    expect(lightTarget("thinking", 1)).toEqual(lightTarget("thinking", 0));
  });

  it("clamps junk levels into 0..1", () => {
    for (const l of [-5, 7, Number.NaN, Infinity]) {
      const t = lightTarget("speaking", l);
      expect(t.i).toBeGreaterThanOrEqual(0);
      expect(t.i).toBeLessThanOrEqual(1);
    }
  });

  it("static light (reduced motion / low power) keeps the per-state tint", () => {
    expect(staticLight("speaking").warm).toBe(1);
    expect(staticLight("idle").warm).toBe(0);
    expect(staticLight("listening").i).toBe(lightTarget("listening", 0).i);
  });

  it("smoothing is frame-rate independent and converges", () => {
    const a = approach(0, 1, 16, 100);
    const twoSteps = approach(approach(0, 1, 8, 100), 1, 8, 100);
    expect(a).toBeCloseTo(twoSteps, 6);
    expect(approach(0, 1, 0, 100)).toBe(1);
    let cur = lightTarget("idle", 0);
    const target = lightTarget("speaking", 1);
    for (let i = 0; i < 300; i++) cur = stepLight(cur, target, 16);
    expect(lightChanged(cur, target)).toBe(false);
  });

  it("attack is faster than release", () => {
    const lo = { i: 0.2, warm: 1 };
    const hi = { i: 1, warm: 1 };
    const up = stepLight(lo, hi, 50).i - lo.i;
    const down = hi.i - stepLight(hi, lo, 50).i;
    expect(up).toBeGreaterThan(down);
  });

  it("skips writes for invisible changes", () => {
    expect(lightChanged({ i: 0.5, warm: 0.5 }, { i: 0.502, warm: 0.5 })).toBe(false);
    expect(lightChanged({ i: 0.5, warm: 0.5 }, { i: 0.52, warm: 0.5 })).toBe(true);
  });

  it("aims at the orb centre in the panel's own CSS px (page zoom cancels)", () => {
    const orb = { left: 700, top: 300, width: 200, height: 200 };
    const panel = { left: 100, top: 100, width: 300, height: 600 };
    expect(orbOffsetIn(orb, panel, 300)).toEqual({ x: 700, y: 300 });
    // body zoom 0.7: the panel is 300 screen px but 428.57 layout px wide
    const z = orbOffsetIn(orb, panel, 300 / 0.7);
    expect(z.x).toBeCloseTo(1000, 3);
    expect(z.y).toBeCloseTo(300 / 0.7, 3);
  });
});
