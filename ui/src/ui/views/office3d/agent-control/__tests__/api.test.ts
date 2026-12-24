import { afterEach, describe, expect, it } from "vitest";
import { isAgentControlOpen, openAgentControl, registerAgentControlHost, type AgentControlHost } from "../api";

function fakeHost(cross: string | null = null) {
  const calls: Array<[string, string | undefined]> = [];
  let open: string | null = null;
  const h: AgentControlHost = {
    openAgentControl: (id, tab) => {
      calls.push([id, tab]);
      open = id;
      return true;
    },
    closeAgentControl: () => (open = null),
    crosshairAgent: () => cross,
    openAgentId: () => open,
  };
  return { h, calls };
}

let unreg: (() => void) | null = null;
afterEach(() => {
  unreg?.();
  unreg = null;
});

describe("openAgentControl API", () => {
  it("routes to the mounted office with a normalised tab", () => {
    const { h, calls } = fakeHost();
    unreg = registerAgentControlHost(h);
    expect(openAgentControl("main", "activity")).toBe(true);
    expect(openAgentControl("ops")).toBe(true);
    expect(calls).toEqual([["main", "run"], ["ops", "chat"]]);
    expect(isAgentControlOpen()).toBe(true);
  });
  it("no id → the walk-mode crosshair target; nothing targeted → no-op", () => {
    const a = fakeHost("coder");
    unreg = registerAgentControlHost(a.h);
    expect(openAgentControl(undefined, "control")).toBe(true);
    expect(a.calls).toEqual([["coder", "control"]]);
    unreg();
    const b = fakeHost(null);
    unreg = registerAgentControlHost(b.h);
    expect(openAgentControl()).toBe(false);
    expect(b.calls).toEqual([]);
  });
  it("unregistering only removes the same host", () => {
    const a = fakeHost();
    const b = fakeHost();
    const ua = registerAgentControlHost(a.h);
    unreg = registerAgentControlHost(b.h);
    ua(); // stale unregister must not drop b
    openAgentControl("x");
    expect(b.calls).toEqual([["x", "chat"]]);
    expect(a.calls).toEqual([]);
  });
  it("without a mounted office and without a window it returns false", () => {
    expect(openAgentControl("main")).toBe(false);
  });
});
