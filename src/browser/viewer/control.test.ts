/**
 * Live-panel control handoff: the user takes over, the agent's browser actions
 * wait, and resume on Give back / panel close / idle.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  agentBrowserGate,
  getBrowserControl,
  isUserInControl,
  noteUserInput,
  onBrowserControlChange,
  releaseBrowserControl,
  releaseControlForConnection,
  resetBrowserControlForTests,
  setControlClock,
  sweepIdleControl,
  takeBrowserControl,
  USER_CONTROL_IDLE_MS,
  USER_IN_CONTROL_TEXT,
  waitForAgentTurn,
} from "./control.js";

describe("browser control handoff", () => {
  let now = 1_000_000;
  beforeEach(() => {
    resetBrowserControlForTests();
    vi.useFakeTimers();
    now = 1_000_000;
    setControlClock(() => now);
  });
  afterEach(() => {
    resetBrowserControlForTests();
    vi.useRealTimers();
  });

  it("the agent has control by default; take / release flip it and emit changes", () => {
    const seen: string[] = [];
    onBrowserControlChange((s) => seen.push(`${s.profile}:${s.by}`));
    expect(getBrowserControl("default").by).toBe("agent");
    takeBrowserControl("default", "c1");
    expect(isUserInControl("default")).toBe(true);
    // Per profile: the user's Chrome is untouched.
    expect(isUserInControl("chrome")).toBe(false);
    expect(releaseBrowserControl("default")).toBe(true);
    expect(isUserInControl("default")).toBe(false);
    expect(seen).toEqual(["default:user", "default:agent"]);
  });

  it("hover doesn't take control; a click or key does", () => {
    noteUserInput("default", "c1", false);
    expect(isUserInControl("default")).toBe(false);
    noteUserInput("default", "c1", true);
    expect(getBrowserControl("default")).toMatchObject({ by: "user", connId: "c1" });
  });

  it("only the holder's connection releases it when scoped; closing the panel releases", () => {
    takeBrowserControl("default", "c1");
    expect(releaseBrowserControl("default", "c2")).toBe(false);
    expect(isUserInControl("default")).toBe(true);
    releaseControlForConnection("c1");
    expect(isUserInControl("default")).toBe(false);
  });

  it("an idle user hands control back after the idle window", () => {
    takeBrowserControl("default", "c1");
    now += USER_CONTROL_IDLE_MS - 1000;
    sweepIdleControl();
    expect(isUserInControl("default")).toBe(true);
    noteUserInput("default", "c1", false); // still typing → fresh
    now += USER_CONTROL_IDLE_MS - 1000;
    sweepIdleControl();
    expect(isUserInControl("default")).toBe(true);
    now += 2000;
    sweepIdleControl();
    expect(isUserInControl("default")).toBe(false);
  });

  it("agent actions wait while the user is in control and resume on Give back", async () => {
    expect(await waitForAgentTurn("default")).toEqual({ waitedMs: 0, timedOut: false });
    takeBrowserControl("default", "c1");
    let done = false;
    const p = waitForAgentTurn("default").then((r) => {
      done = true;
      return r;
    });
    await vi.advanceTimersByTimeAsync(5000);
    expect(done).toBe(false);
    now += 7000;
    releaseBrowserControl("default");
    const res = await p;
    expect(res).toEqual({ waitedMs: 7000, timedOut: false });
  });

  it("the gate tells the agent to re-read after a takeover, and blocks on timeout", async () => {
    expect(await agentBrowserGate("default")).toEqual({ blocked: null, note: "" });
    takeBrowserControl("default", "c1");
    const resumed = agentBrowserGate("default");
    now += 12_000;
    releaseBrowserControl("default");
    const r = await resumed;
    expect(r.blocked).toBeNull();
    expect(r.note).toMatch(/user had control of the browser for 12 s/);
    takeBrowserControl("default", "c1");
    const blocked = agentBrowserGate("default", { maxMs: 1000 });
    await vi.advanceTimersByTimeAsync(1001);
    expect((await blocked).blocked).toBe(USER_IN_CONTROL_TEXT);
  });
});
