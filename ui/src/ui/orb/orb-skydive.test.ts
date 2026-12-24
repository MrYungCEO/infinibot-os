import { describe, expect, it } from "vitest";
import { ActionTracker, actionIsOurs, detectBargeIn, hostActMessage, livePartial, parseOrbAction, type LiveLine } from "./orb-skydive.js";

const you = (text: string, stable?: string, final = false): LiveLine => ({ who: "you", text, final, ...(stable !== undefined ? { stable } : {}) });

describe("livePartial", () => {
  it("splits stable words from the tentative tail", () => {
    expect(livePartial([you("open chrome and go", "open chrome")])).toEqual({ stable: "open chrome", tentative: "and go" });
  });
  it("no stable prefix → all tentative", () => {
    expect(livePartial([you("open")])).toEqual({ stable: "", tentative: "open" });
  });
  it("final lines and agent lines are not partials", () => {
    expect(livePartial([you("done", "done", true)])).toBeNull();
    expect(livePartial([you("x"), { who: "agent", text: "hi", final: false }])).toBeNull();
    expect(livePartial([])).toBeNull();
  });
});

describe("detectBargeIn", () => {
  it("speaking → listening with a live partial = interrupted", () => {
    expect(detectBargeIn("speaking", "listening", [{ who: "agent", text: "Sure, I", final: false }, you("wait stop")])).toBe(true);
    expect(detectBargeIn("thinking", "listening", [you("no")])).toBe(true);
  });
  it("normal end of a reply is not a barge-in", () => {
    expect(detectBargeIn("speaking", "listening", [{ who: "agent", text: "Done.", final: true }])).toBe(false);
    expect(detectBargeIn("listening", "listening", [you("hi")])).toBe(false);
    expect(detectBargeIn("speaking", "thinking", [you("hi")])).toBe(false);
  });
});

describe("ActionTracker", () => {
  it("shows the newest open action, holds it briefly after it ends", () => {
    const t = new ActionTracker(900);
    t.apply({ phase: "start", toolCallId: "a", label: "Opening Chrome…" }, 0);
    expect(t.label(10)).toBe("Opening Chrome…");
    t.apply({ phase: "start", toolCallId: "b", label: "Clicking on screen…" }, 100);
    expect(t.label(120)).toBe("Clicking on screen…");
    t.apply({ phase: "end", toolCallId: "b" }, 200);
    expect(t.label(210)).toBe("Opening Chrome…");
    t.apply({ phase: "end", toolCallId: "a" }, 300);
    expect(t.label(400)).toBe("Clicking on screen…"); // minimum display time of the last shown line
    expect(t.nextChangeAt()).toBe(1000);
    expect(t.label(1001)).toBe("");
    t.reset();
    expect(t.label(0)).toBe("");
  });
});

describe("action routing", () => {
  it("parses only well-formed events", () => {
    expect(parseOrbAction({ phase: "start", toolCallId: "x", label: "a" })).not.toBeNull();
    expect(parseOrbAction({ phase: "update", toolCallId: "x" })).toBeNull();
    expect(parseOrbAction(null)).toBeNull();
  });
  it("screen actions always show; label-only ones only for the call's agent", () => {
    expect(actionIsOurs({ phase: "start", toolCallId: "1", target: { x: 0, y: 0, width: 5, height: 5 } }, null)).toBe(true);
    expect(actionIsOurs({ phase: "start", toolCallId: "1", agentId: "main" }, "main")).toBe(true);
    expect(actionIsOurs({ phase: "start", toolCallId: "1", agentId: "cmo" }, "main")).toBe(false);
    expect(actionIsOurs({ phase: "start", toolCallId: "1", agentId: "main" }, null)).toBe(false);
  });
  it("host act message: starts need a target; ends always go (to clear)", () => {
    expect(hostActMessage({ phase: "start", toolCallId: "1", label: "x" }, false)).toBeNull();
    expect(hostActMessage({ phase: "start", toolCallId: "1", label: "Clicking…", point: true, target: { x: 1, y: 2, width: 3, height: 4 } }, true)).toEqual({
      phase: "start",
      id: "1",
      label: "Clicking…",
      target: { x: 1, y: 2, width: 3, height: 4 },
      point: true,
      reducedMotion: true,
    });
    expect(hostActMessage({ phase: "end", toolCallId: "1", holdMs: 8000 }, false)).toMatchObject({ phase: "end", id: "1", holdMs: 8000 });
  });
});
