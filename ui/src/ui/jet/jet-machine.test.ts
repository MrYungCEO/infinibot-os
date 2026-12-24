import { describe, expect, it } from "vitest";
import { currentStep, initialJetState, isLastStep, jetReduce, type JetState } from "./jet-machine";

const T = { key: "nav.settings", title: "Settings" };
const U = { key: "nav.learn", title: "Learn" };
const steps = [
  { title: "Open", text: "Open settings", target: "nav.settings" },
  { title: "Pick", text: "Pick a model" },
  { title: "Save", text: "Save it" },
];

function run(s: JetState, ...evs: Parameters<typeof jetReduce>[1][]): JetState {
  return evs.reduce((acc, e) => jetReduce(acc, { at: 1, ...e }), s);
}

describe("jet state machine", () => {
  it("starts hidden or idle", () => {
    expect(initialJetState().status).toBe("hidden");
    expect(initialJetState(true).status).toBe("idle");
  });

  it("idle → flying → landed", () => {
    let s = run(initialJetState(true), { type: "flyTo", target: T });
    expect(s.status).toBe("flying");
    expect(s.target).toEqual(T);
    s = run(s, { type: "arrive" });
    expect(s.status).toBe("landed");
  });

  it("flyTo while hidden auto-summons", () => {
    const s = run(initialJetState(false), { type: "flyTo", target: T });
    expect(s.status).toBe("flying");
  });

  it("other events are ignored while hidden", () => {
    const s0 = initialJetState(false);
    expect(run(s0, { type: "arrive" })).toBe(s0);
    expect(run(s0, { type: "next" })).toBe(s0);
  });

  it("explain + fly lands in explaining; Next/Back walk and clamp", () => {
    let s = run(initialJetState(true), { type: "explain", steps }, { type: "flyTo", target: T });
    expect(s.status).toBe("flying");
    s = run(s, { type: "arrive" });
    expect(s.status).toBe("explaining");
    expect(currentStep(s)?.title).toBe("Open");
    s = run(s, { type: "back" });
    expect(s.index).toBe(0);
    s = run(s, { type: "next" }, { type: "next" }, { type: "next" });
    expect(s.index).toBe(2);
    expect(isLastStep(s)).toBe(true);
    s = run(s, { type: "back" });
    expect(currentStep(s)?.title).toBe("Pick");
  });

  it("explain without a target goes straight to explaining", () => {
    const s = run(initialJetState(true), { type: "explain", steps });
    expect(s.status).toBe("explaining");
  });

  it("empty explain is a no-op", () => {
    const s0 = initialJetState(true);
    expect(run(s0, { type: "explain", steps: [] })).toBe(s0);
  });

  it("re-targeting mid-flight keeps flying to the new target", () => {
    const s = run(initialJetState(true), { type: "flyTo", target: T }, { type: "flyTo", target: U });
    expect(s.status).toBe("flying");
    expect(s.target?.key).toBe("nav.learn");
  });

  it("flyTo the same target when landed does not re-fly", () => {
    const s = run(initialJetState(true), { type: "flyTo", target: T }, { type: "arrive" }, { type: "flyTo", target: T });
    expect(s.status).toBe("landed");
  });

  it("targetLost: flying/landed → idle, explaining keeps the steps", () => {
    expect(run(initialJetState(true), { type: "flyTo", target: T }, { type: "targetLost" }).status).toBe("idle");
    const s = run(initialJetState(true), { type: "explain", steps }, { type: "flyTo", target: T }, { type: "arrive" }, { type: "targetLost" });
    expect(s.status).toBe("explaining");
    expect(s.target).toBeNull();
    expect(s.steps).toHaveLength(3);
  });

  it("home resets to idle; dismiss hides from any state", () => {
    const s = run(initialJetState(true), { type: "explain", steps }, { type: "home" });
    expect(s.status).toBe("idle");
    expect(s.steps).toHaveLength(0);
    for (const ev of [{ type: "summon" }, { type: "flyTo", target: T }] as const) {
      expect(run(initialJetState(true), ev, { type: "dismiss" }).status).toBe("hidden");
    }
  });
});
