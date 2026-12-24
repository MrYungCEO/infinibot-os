import { describe, expect, it, vi } from "vitest";

import type { RevealPlan } from "../../../../src/ui-targets/types.js";
import { GuideController, type GuideEnv, type SessionInfo } from "./runner";
import { evaluateClientCheck, waitingLabel, type CheckEnv } from "./session-checks";

type FakeEl = { sel: string; isConnected: boolean; value?: string; text?: string };

function page(init: { route?: string; els?: FakeEl[] } = {}) {
  let route = init.route ?? "/";
  const els = new Map((init.els ?? []).map((e) => [e.sel, e]));
  const env: GuideEnv = {
    currentRoute: () => route,
    navigate: (r) => {
      route = r;
    },
    query: (sels) => {
      for (const s of sels) if (els.has(s)) return els.get(s) as unknown as Element;
      return null;
    },
    wait: async (sels) => env.query(sels),
    click: () => undefined,
    fire: () => undefined,
    dispatchBus: async () => ({ ok: true }),
    open: async () => undefined,
    revealSidebar: async () => undefined,
    reveal: () => undefined,
    isPageAllowed: () => true,
    sleep: async () => undefined,
  };
  const checkEnv: CheckEnv = {
    query: env.query,
    currentRoute: env.currentRoute,
    valueOf: (el) => ((el as unknown as FakeEl).value ?? null),
    textOf: (el) => (el as unknown as FakeEl).text ?? "",
  };
  return { env, checkEnv, els, setRoute: (r: string) => (route = r) };
}

const plan = (sel: string, route = "/apikeys"): RevealPlan => ({ targetId: "control:x", title: "X", kind: "control", route, reveal: [], selectors: [sel] });

const session = (over: Partial<SessionInfo> = {}): SessionInfo => ({
  sessionId: "g1",
  guideId: "ai-brain",
  guideTitle: "AI brain",
  index: 1,
  total: 4,
  stepId: "paste",
  check: { kind: "manual" },
  optional: false,
  sensitive: false,
  status: "running",
  ...over,
});

describe("evaluateClientCheck", () => {
  it("filled / visible / gone / route / text", () => {
    const p = page({ route: "/apikeys", els: [{ sel: "#key", isConnected: true, value: "sk-123456789" }, { sel: ".chip", isConnected: true, text: "Telegram · connected" }] });
    const key = p.els.get("#key") as unknown as Element;
    expect(evaluateClientCheck({ kind: "filled", minLength: 8 }, key, p.checkEnv)).toBe(true);
    expect(evaluateClientCheck({ kind: "filled", minLength: 40 }, key, p.checkEnv)).toBe(false);
    expect(evaluateClientCheck({ kind: "visible", selector: ".chip" }, null, p.checkEnv)).toBe(true);
    expect(evaluateClientCheck({ kind: "text", match: "connected", selector: ".chip" }, null, p.checkEnv)).toBe(true);
    expect(evaluateClientCheck({ kind: "route", route: "/apikeys" }, null, p.checkEnv)).toBe(true);
    const memo = {};
    expect(evaluateClientCheck({ kind: "gone", selector: ".chip" }, null, p.checkEnv, memo)).toBe(false);
    p.els.delete(".chip");
    expect(evaluateClientCheck({ kind: "gone", selector: ".chip" }, null, p.checkEnv, memo)).toBe(true);
    expect(evaluateClientCheck({ kind: "click" }, key, p.checkEnv)).toBeNull();
    expect(evaluateClientCheck({ kind: "manual" }, key, p.checkEnv)).toBeNull();
  });

  it("labels what the callout waits for", () => {
    expect(waitingLabel({ kind: "manual" })).toBeNull();
    expect(waitingLabel({ kind: "click" })).toContain("Click");
    expect(waitingLabel({ kind: "state", probe: { kind: "model-ready" } })).toContain("InfiniBot sees");
  });
});

describe("GuideController session steps", () => {
  it("routes Next / Back / Skip / Exit to the gateway instead of the local guide", async () => {
    const p = page({ els: [{ sel: "#add", isConnected: true }] });
    const c = new GuideController(p.env);
    const events: Array<[string, string, Record<string, unknown> | undefined]> = [];
    c.setSessionHandler((id, ev, extra) => events.push([id, ev, extra]), p.checkEnv);
    const o = await c.showSession({ plan: plan("#add"), text: "Click + Add Key", style: "spotlight", session: session() }, { name: "Ash" });
    expect(o.ok).toBe(true);
    expect(c.state.highlight?.session?.stepId).toBe("paste");
    c.next();
    c.back();
    c.sessionEvent("skip");
    c.sessionEvent("exit");
    expect(events.map((e) => e[1])).toEqual(["next", "back", "skip", "exit"]);
    expect(events[0]![2]).toMatchObject({ index: 1 });
    // Session steps never auto-dismiss.
    expect(c.snapshot().session).toMatchObject({ id: "g1", step: 2, total: 4 });
    c.clearSession("other");
    expect(c.state.highlight).not.toBeNull();
    c.clearSession("g1");
    expect(c.state.highlight).toBeNull();
  });

  it("reports completion once when the browser sees the check pass", async () => {
    vi.useFakeTimers();
    try {
      const p = page({ route: "/apikeys", els: [{ sel: "#key", isConnected: true, value: "" }] });
      const c = new GuideController(p.env);
      const events: string[] = [];
      c.setSessionHandler((_id, ev) => events.push(ev), p.checkEnv);
      await c.showSession({ plan: plan("#key"), text: "Paste", style: "spotlight", session: session({ check: { kind: "filled", minLength: 4 } }) }, { name: "Ash" });
      vi.advanceTimersByTime(900);
      expect(events).toEqual([]);
      (p.els.get("#key") as FakeEl).value = "sk-abcdef";
      vi.advanceTimersByTime(900);
      vi.advanceTimersByTime(900);
      expect(events).toEqual(["complete"]);
      expect(c.state.highlight?.satisfied).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("click steps complete when the highlighted control is clicked; blocked steps don't", async () => {
    vi.useFakeTimers();
    try {
      const p = page({ route: "/apikeys", els: [{ sel: "#add", isConnected: true }] });
      const c = new GuideController(p.env);
      const events: string[] = [];
      c.setSessionHandler((_id, ev) => events.push(ev), p.checkEnv);
      await c.showSession({ plan: plan("#add"), text: "", style: "pulse", session: session({ check: { kind: "click" }, status: "blocked" }) }, { name: "Ash" });
      const el = p.els.get("#add") as unknown as Element;
      c.noteUserClick([el]);
      vi.advanceTimersByTime(600);
      expect(events).toEqual([]);
      await c.showSession({ plan: plan("#add"), text: "", style: "pulse", session: session({ check: { kind: "click" } }) }, { name: "Ash" });
      c.noteUserClick([el]);
      vi.advanceTimersByTime(600);
      expect(events).toEqual(["complete"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("an element that appears later (a dialog) is picked up", async () => {
    vi.useFakeTimers();
    try {
      const p = page({ route: "/apikeys" });
      const c = new GuideController(p.env);
      c.setSessionHandler(() => undefined, p.checkEnv);
      await c.showSession({ plan: plan("#dlg"), text: "", style: "pulse", session: session() }, { name: "Ash" });
      expect(c.state.highlight?.missing).toBe(true);
      p.els.set("#dlg", { sel: "#dlg", isConnected: true });
      vi.advanceTimersByTime(450);
      expect(c.state.highlight?.missing).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("reveal clicks on phones", () => {
  it("a click step whose target is scrolled out of a strip is revealed and clicked", async () => {
    const { executePlan } = await import("./runner");
    const p = page({ route: "/x" });
    const clicked: string[] = [];
    const revealed: string[] = [];
    const tab = { sel: ".tab5", isConnected: true } as unknown as Element;
    p.env.queryAny = (sels) => (sels.includes(".tab5") ? tab : null);
    p.env.reveal = (el) => void revealed.push((el as unknown as FakeEl).sel);
    p.env.click = (el) => void clicked.push((el as unknown as FakeEl).sel);
    p.env.wait = async () => null;
    const plan: RevealPlan = { targetId: "control:t", title: "T", kind: "control", route: "/x", reveal: [{ kind: "click", selectors: [".tab5"] }], selectors: [] };
    await executePlan(plan, p.env);
    expect(revealed).toEqual([".tab5"]);
    expect(clicked).toEqual([".tab5"]);
  });
});
