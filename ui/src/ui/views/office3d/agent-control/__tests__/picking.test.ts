import { describe, expect, it } from "vitest";
import { CLICK_MOVE_PX, crosshairAgent, cycleAgent, distToSegment, isClick, pickAgent, scoreTarget, type PickTarget } from "../picking";

/** An agent standing at screen x, feet at y=400, head at y=340 (60 px tall, far away). */
const agent = (id: string, x: number, depth = 30, extra: Partial<PickTarget> = {}): PickTarget => ({
  id,
  foot: { x, y: 400 },
  head: { x, y: 340 },
  depth,
  radiusPx: 6, // tiny projected body — the min target must take over
  ...extra,
});

describe("office picking — hit volumes", () => {
  it("distToSegment measures to the capsule spine", () => {
    expect(distToSegment({ x: 10, y: 370 }, { x: 0, y: 400 }, { x: 0, y: 340 })).toBeCloseTo(10);
    expect(distToSegment({ x: 0, y: 450 }, { x: 0, y: 400 }, { x: 0, y: 340 })).toBeCloseTo(50);
  });

  it("a far agent with a 6 px body still has a ≥44 px target (22 px radius)", () => {
    expect(pickAgent({ x: 120, y: 370 }, [[agent("a", 100)]])?.id).toBe("a"); // 20 px off-axis
    expect(scoreTarget({ x: 100 + 22, y: 370 }, agent("a", 100))).not.toBeNull();
    expect(pickAgent({ x: 100 + 40, y: 370 }, [[agent("a", 100)]])).toBeNull(); // clearly outside
  });

  it("touch widens the target to 56 px plus tolerance", () => {
    const p = { x: 100 + 36, y: 370 };
    expect(pickAgent(p, [[agent("a", 100)]], { pointerType: "mouse" })).toBeNull();
    expect(pickAgent(p, [[agent("a", 100)]], { pointerType: "touch" })?.id).toBe("a");
  });

  it("name tag / status pill / speech bubble rects select the agent even far from the body", () => {
    const withTag = agent("a", 100, 30, {
      rects: [{ x0: 50, y0: 280, x1: 230, y1: 302 }], // name pill + status
      bubbleRects: [{ x0: 40, y0: 220, x1: 260, y1: 270 }], // speech bubble
    });
    expect(pickAgent({ x: 220, y: 290 }, [[withTag]])?.id).toBe("a"); // right edge of the pill
    expect(pickAgent({ x: 250, y: 240 }, [[withTag]])?.id).toBe("a"); // bubble corner
    expect(pickAgent({ x: 250, y: 320 }, [[withTag]])).toBeNull();
  });

  it("a label hit beats a nearby body hit of another agent", () => {
    const a = agent("a", 100, 20, { rects: [{ x0: 110, y0: 360, x1: 200, y1: 380 }] });
    const b = agent("b", 130, 10);
    expect(pickAgent({ x: 125, y: 370 }, [[a, b]])?.id).toBe("a");
  });

  it("the agent nearest the cursor wins; depth only breaks ties", () => {
    const near = agent("near", 100, 5);
    const far = agent("far", 110, 40);
    expect(pickAgent({ x: 112, y: 370 }, [[near, far]])?.id).toBe("far");
    // Same screen spot (one behind the other, e.g. through glass): the nearer agent wins.
    expect(pickAgent({ x: 100, y: 370 }, [[agent("far", 100, 40), near]])?.id).toBe("near");
  });

  it("hidden agents (behind camera) are never picked", () => {
    expect(pickAgent({ x: 100, y: 370 }, [[agent("a", 100, 10, { hidden: true })]])).toBeNull();
  });

  it("moving target: a walker hit at pointer-down still counts after it moved away by pointer-up", () => {
    const atDown = [agent("walker", 100)];
    const atUp = [agent("walker", 160)]; // walked 60 px during the click
    const p = { x: 101, y: 370 };
    expect(pickAgent(p, [atUp])).toBeNull();
    expect(pickAgent(p, [atUp, atDown])?.id).toBe("walker");
  });
});

describe("office picking — click vs drag", () => {
  const down = { x: 100, y: 100, t: 0, pointerType: "mouse" };
  it("a short still press is a click", () => {
    expect(isClick(down, { x: 103, y: 102, t: 180 })).toBe(true);
  });
  it("moving past the threshold is an orbit drag", () => {
    expect(isClick(down, { x: 100 + CLICK_MOVE_PX + 2, y: 100, t: 120 })).toBe(false);
  });
  it("a drag that returns to its start is still a drag (max travel)", () => {
    expect(isClick(down, { x: 100, y: 100, t: 300 }, 40)).toBe(false);
  });
  it("a long hold is not a click", () => {
    expect(isClick(down, { x: 100, y: 100, t: 1200 })).toBe(false);
  });
  it("touch tolerates a 10 px finger wobble and a slower tap", () => {
    const t = { ...down, pointerType: "touch" };
    expect(isClick(t, { x: 110, y: 100, t: 800 })).toBe(true);
    expect(isClick(down, { x: 110, y: 100, t: 200 })).toBe(false);
  });
});

describe("office picking — keyboard + walk crosshair", () => {
  it("Tab / Shift+Tab cycles and wraps", () => {
    const ids = ["a", "b", "c"];
    expect(cycleAgent(ids, null, 1)).toBe("a");
    expect(cycleAgent(ids, null, -1)).toBe("c");
    expect(cycleAgent(ids, "c", 1)).toBe("a");
    expect(cycleAgent(ids, "a", -1)).toBe("c");
    expect(cycleAgent([], null, 1)).toBeNull();
  });
  it("crosshair picks a nearby agent under the centre but ignores far ones", () => {
    const c = { x: 100, y: 370 };
    expect(crosshairAgent(c, [agent("close", 130, 4, { radiusPx: 30 })])).toBe("close");
    expect(crosshairAgent(c, [agent("far", 100, 25)])).toBeNull();
  });
});

describe("office picking — hidden label zone", () => {
  it("a click where a (momentarily hidden) name tag sits still selects the agent", () => {
    const t = agent("a", 100, 30, { softRects: [{ x0: 50, y0: 300, x1: 150, y1: 322 }] });
    expect(pickAgent({ x: 140, y: 310 }, [[t]])?.id).toBe("a");
  });
  it("a soft label zone never beats a direct body hit on another agent", () => {
    const a = agent("a", 100, 10, { softRects: [{ x0: 100, y0: 360, x1: 200, y1: 380 }] });
    const b = agent("b", 160, 30);
    expect(pickAgent({ x: 165, y: 370 }, [[a, b]])?.id).toBe("b");
  });
});

describe("office picking — bubbles vs bodies", () => {
  it("another agent's speech bubble over a body never steals the body click", () => {
    const behind = agent("behind", 100, 40, { bubbleRects: [{ x0: 120, y0: 340, x1: 260, y1: 400 }] });
    const front = agent("front", 150, 38);
    expect(pickAgent({ x: 152, y: 372 }, [[behind, front]])?.id).toBe("front");
  });
  it("a bubble selects its agent when no body is within reach", () => {
    const a = agent("a", 100, 30, { bubbleRects: [{ x0: 140, y0: 300, x1: 240, y1: 330 }] });
    const b = agent("b", 214, 30); // ~33 px from the click → out of reach
    expect(pickAgent({ x: 188, y: 320 }, [[a, b]])?.id).toBe("a");
  });
});
