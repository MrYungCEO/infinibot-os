import { describe, expect, it } from "vitest";
import {
  applyDemoPayload,
  brainLogoId,
  emptyDemoState,
  focusTransform,
  layoutDemo,
  linkControl,
  quadAt,
  type DemoAgentView,
} from "./mesh-demo-model";

const agent = (id: string, over: Partial<DemoAgentView> = {}): DemoAgentView => ({
  id,
  sessionKey: `agent:demo:puppet:${id}`,
  demo: true,
  name: id,
  role: "agent",
  brain: "claude",
  state: "idle",
  progress: 0,
  log: [],
  createdAt: Number(id.replace(/\D/g, "")) || 1,
  updatedAt: 1,
  expiresAt: 9e12,
  ...over,
});

describe("mesh demo model", () => {
  it("folds spawn/update/link/remove/clear and reports what changed", () => {
    const s = emptyDemoState();
    const c1 = applyDemoPayload(s, { op: "spawn", agents: [agent("a1"), agent("a2")] });
    expect(c1.spawned).toEqual(["a1", "a2"]);
    const c2 = applyDemoPayload(s, { op: "update", agents: [agent("a1", { brain: "codex", state: "done" })] });
    expect(c2.brainChanged).toEqual(["a1"]);
    expect(c2.stateChanged).toEqual(["a1"]);
    applyDemoPayload(s, { op: "link", links: [{ id: "a1--a2", from: "a1", to: "a2" }] });
    expect(s.links.size).toBe(1);
    const c3 = applyDemoPayload(s, { op: "remove", removed: ["a2"], removedLinks: ["a1--a2"] });
    expect(c3.removed).toEqual(["a2"]);
    expect(s.links.size).toBe(0);
    applyDemoPayload(s, { op: "stage", stage: { hideReal: true } });
    expect(s.hideReal).toBe(true);
    const c4 = applyDemoPayload(s, { op: "clear", stage: { hideReal: false } });
    expect(c4.cleared).toBe(true);
    expect(s.agents.size).toBe(0);
    expect(s.hideReal).toBe(false);
  });

  it("snapshot replaces the state and diffs spawned/removed", () => {
    const s = emptyDemoState();
    applyDemoPayload(s, { op: "spawn", agents: [agent("a1")] });
    const c = applyDemoPayload(s, { op: "snapshot", agents: [agent("a2")], links: [], stage: { hideReal: false } });
    expect(c.spawned).toEqual(["a2"]);
    expect(c.removed).toEqual(["a1"]);
  });

  it("assemble sets a formation; resetCamera clears it", () => {
    const s = emptyDemoState();
    applyDemoPayload(s, { op: "spawn", agents: [agent("a1"), agent("a2"), agent("a3")] });
    applyDemoPayload(s, { op: "fx", fx: { fx: "assemble", ids: ["a2", "a3", "ghost"], at: 1 } });
    expect(s.formation).toEqual(["a2", "a3"]);
    const pos = layoutDemo(s, 1440, 900);
    expect(pos.get("a2")!.y).toBeLessThan(pos.get("a3")!.y); // lead on top
    applyDemoPayload(s, { op: "fx", fx: { fx: "resetCamera", at: 2 } });
    expect(s.formation).toBeNull();
  });

  it("assemble formation never overlaps cards (phone + desktop)", () => {
    for (const [w, h, cardW, cardH] of [
      [390, 760, 108, 120],
      [1440, 900, 150, 130],
    ]) {
      const s = emptyDemoState();
      applyDemoPayload(s, { op: "spawn", agents: [1, 2, 3, 4, 5].map((n) => agent(`a${n}`)) });
      applyDemoPayload(s, { op: "fx", fx: { fx: "assemble", ids: ["a1", "a2", "a3", "a4", "a5"], at: 1 } });
      const pts = [...layoutDemo(s, w, h).values()];
      for (let i = 0; i < pts.length; i++)
        for (let j = i + 1; j < pts.length; j++) {
          const apart = Math.abs(pts[i]!.x - pts[j]!.x) >= cardW || Math.abs(pts[i]!.y - pts[j]!.y) >= cardH;
          expect(apart, `${w}: ${JSON.stringify(pts[i])} vs ${JSON.stringify(pts[j])}`).toBe(true);
        }
      for (const p of pts) {
        expect(p.x - cardW / 2).toBeGreaterThanOrEqual(0);
        expect(p.x + cardW / 2).toBeLessThanOrEqual(w);
      }
    }
  });

  it("ring layout keeps every puppet inside the stage at desktop and phone sizes", () => {
    const s = emptyDemoState();
    applyDemoPayload(s, { op: "spawn", agents: [1, 2, 3, 4, 5].map((n) => agent(`a${n}`)) });
    for (const [w, h] of [
      [1440, 900],
      [390, 700],
    ]) {
      const pos = layoutDemo(s, w, h);
      expect(pos.size).toBe(5);
      for (const p of pos.values()) {
        expect(p.x).toBeGreaterThan(40);
        expect(p.x).toBeLessThan(w - 40);
        expect(p.y).toBeGreaterThan(40);
        expect(p.y).toBeLessThan(h - 40);
      }
      // first spawned at 12 o'clock
      expect(pos.get("a1")!.x).toBeCloseTo(w / 2, 5);
    }
  });

  it("curve math: endpoints hit, control bows away from the centre", () => {
    const a = { x: 100, y: 100 };
    const b = { x: 300, y: 100 };
    const c = linkControl(a, b, { x: 200, y: 300 });
    expect(c.y).toBeLessThan(100);
    expect(quadAt(a, c, b, 0)).toEqual(a);
    expect(quadAt(a, c, b, 1)).toEqual(b);
  });

  it("maps brains to real provider marks", () => {
    expect(brainLogoId("claude")).toBe("claude");
    expect(brainLogoId("chatgpt")).toBe("openai");
    expect(brainLogoId("codex")).toBe("codex");
    expect(brainLogoId("local")).toBe("ollama");
    expect(brainLogoId("infinibot")).toBeNull();
  });

  it("focus transform centres the target and clamps zoom", () => {
    const t = focusTransform({ x: 400, y: 300 }, 1000, 600, 9);
    expect(t.s).toBe(3);
    expect(t.tx).toBe((500 - 400) * 3);
  });
});

describe("3D depth spacing", () => {
  it("spreads formation rows further apart in 3D", () => {
    const s = emptyDemoState();
    applyDemoPayload(s, { op: "spawn", agents: [1, 2, 3].map((n) => agent(`a${n}`)) });
    applyDemoPayload(s, { op: "fx", fx: { fx: "assemble", ids: ["a1", "a2", "a3"], at: 1 } });
    const flat = layoutDemo(s, 1600, 1100, 1, 1);
    const deep = layoutDemo(s, 1600, 1100, 1, 1.7);
    const gap = (m: Map<string, { y: number }>) => m.get("a2")!.y - m.get("a1")!.y;
    expect(gap(deep)).toBeGreaterThan(gap(flat) * 1.5);
  });
});

describe("formation fits small stages", () => {
  it("keeps a 5-agent 3D formation inside a 476x268 preview", () => {
    const s = emptyDemoState();
    applyDemoPayload(s, { op: "spawn", agents: [1, 2, 3, 4, 5].map((n) => agent(`a${n}`)) });
    applyDemoPayload(s, { op: "fx", fx: { fx: "assemble", ids: ["a1", "a2", "a3", "a4", "a5"], at: 1 } });
    for (const p of layoutDemo(s, 476, 268, 1, 1.7).values()) {
      expect(p.y).toBeGreaterThan(268 * 0.08);
      expect(p.y).toBeLessThan(268 * 0.95);
    }
  });
});
