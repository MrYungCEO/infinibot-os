import { describe, expect, it } from "vitest";
import { agentBars, micBarsScale, smoothLevel, voiceOrbStateOf, writeMeterBars } from "./orb-voice-visual.js";

describe("voice orb state", () => {
  it.each([
    ["listening", "listening", "listening"],
    ["hearing", "listening", "hearing"],
    ["transcribing", "listening", "thinking"],
    ["thinking", "thinking", "thinking"],
    ["speaking", "speaking", "speaking"],
    ["listening", "speaking", "speaking"],
    ["starting", null, "starting"],
    ["error", "speaking", "error"],
    ["idle", null, "idle"],
  ])("stage %s + agent %s → %s", (stage, agent, want) => {
    expect(voiceOrbStateOf(stage, agent)).toBe(want);
  });
});

describe("level smoothing", () => {
  it("attacks fast and releases slowly", () => {
    const up = smoothLevel(0, 1);
    const down = smoothLevel(1, 0);
    expect(up).toBeGreaterThan(0.5);
    expect(down).toBeGreaterThan(0.8);
  });
  it("clamps junk and settles to exactly 0", () => {
    expect(smoothLevel(Number.NaN, 5)).toBeLessThanOrEqual(1);
    let v = 0.5;
    for (let i = 0; i < 200; i++) v = smoothLevel(v, 0);
    expect(v).toBe(0);
  });
});

describe("meter bars", () => {
  it("scales mic bars to 0..1 with a visible floor", () => {
    expect(micBarsScale([4, 20, 36, 80])).toEqual([0.08, 0.5, 1, 1]);
    expect(micBarsScale([], 3)).toEqual([0.08, 0.08, 0.08]);
  });
  it("reply bars follow the real level (silent reply → floor)", () => {
    expect(agentBars(0, 123).every((b) => b === 0.08)).toBe(true);
    const loud = agentBars(1, 0);
    expect(Math.max(...loud)).toBeGreaterThan(0.6);
    expect(loud).toHaveLength(12);
  });
  it("writes --h onto each bar", () => {
    const set: string[] = [];
    const bars = [0, 1].map(() => ({ style: { setProperty: (_k: string, v: string) => set.push(v) } }));
    writeMeterBars({ querySelectorAll: () => bars } as unknown as ParentNode, [0.5]);
    expect(set).toEqual(["0.500", "0.080"]);
  });
});
