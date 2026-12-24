import { describe, expect, it } from "vitest";
import {
  clampInto,
  displayForRect,
  dockPlacement,
  glideAt,
  glideDuration,
  inflate,
  intersects,
  ringRectOnDisplay,
  sanitizeRect,
  TARGET_PAD,
  type DisplayLite,
} from "../src/orb-dock";

const A: DisplayLite = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
const B: DisplayLite = { id: 2, bounds: { x: 1920, y: 0, width: 2560, height: 1440 }, workArea: { x: 1920, y: 32, width: 2560, height: 1408 } };
const ORB = { width: 360, height: 150 };
const orbRect = (p: { x: number; y: number }) => ({ x: p.x, y: p.y, width: ORB.width, height: ORB.height });
const inside = (r: { x: number; y: number; width: number; height: number }, wa: DisplayLite["workArea"]) =>
  r.x >= wa.x && r.y >= wa.y && r.x + r.width <= wa.x + wa.width && r.y + r.height <= wa.y + wa.height;

describe("clampInto", () => {
  it("keeps a rect fully inside the area", () => {
    expect(clampInto(-50, -50, 100, 100, A.workArea)).toEqual({ x: 0, y: 0 });
    expect(clampInto(1900, 1030, 100, 100, A.workArea)).toEqual({ x: 1820, y: 940 });
    expect(clampInto(500, 400, 100, 100, A.workArea)).toEqual({ x: 500, y: 400 });
  });
  it("larger than the area: pinned to its top-left", () => {
    expect(clampInto(300, 300, 3000, 3000, A.workArea)).toEqual({ x: 0, y: 0 });
  });
});

describe("displayForRect", () => {
  it("picks the display holding most of the target", () => {
    expect(displayForRect({ x: 2000, y: 100, width: 50, height: 50 }, [A, B]).id).toBe(2);
    expect(displayForRect({ x: 1900, y: 100, width: 100, height: 50 }, [A, B]).id).toBe(2); // 80 px on B vs 20 on A
  });
  it("off every display: nearest one", () => {
    expect(displayForRect({ x: -400, y: 100, width: 50, height: 50 }, [A, B]).id).toBe(1);
    expect(displayForRect({ x: 9000, y: 100, width: 50, height: 50 }, [A, B]).id).toBe(2);
  });
});

describe("dockPlacement", () => {
  it("docks to the right of a target with room, vertically centred", () => {
    const t = { x: 400, y: 400, width: 200, height: 100 };
    const r = dockPlacement({ target: t, orb: ORB, displays: [A, B] });
    expect(r.side).toBe("right");
    expect(r.x).toBe(400 + 200 + 18);
    expect(r.y).toBe(450 - 75);
    expect(r.displayId).toBe(1);
  });
  it("flips left when the target hugs the right edge", () => {
    const t = { x: 1700, y: 500, width: 200, height: 60 };
    const r = dockPlacement({ target: t, orb: ORB, displays: [A] });
    expect(r.side).toBe("left");
    expect(intersects(orbRect(r), inflate(t, TARGET_PAD))).toBe(false);
  });
  it("goes below a full-width bar at the top", () => {
    const t = { x: 0, y: 0, width: 1920, height: 60 };
    const r = dockPlacement({ target: t, orb: ORB, displays: [A] });
    expect(r.side).toBe("below");
    expect(r.y).toBeGreaterThanOrEqual(60 + TARGET_PAD);
  });
  it("goes above a full-width bar at the bottom", () => {
    const t = { x: 0, y: 960, width: 1920, height: 80 };
    const r = dockPlacement({ target: t, orb: ORB, displays: [A] });
    expect(r.side).toBe("above");
    expect(r.y + ORB.height).toBeLessThanOrEqual(960 - TARGET_PAD);
  });
  it("never covers the target and stays in the work area (sweep)", () => {
    for (let x = 0; x < 1900; x += 137) {
      for (let y = 0; y < 1000; y += 113) {
        const t = { x, y, width: 120, height: 48 };
        const r = dockPlacement({ target: t, orb: ORB, displays: [A, B] });
        expect(inside(orbRect(r), A.workArea)).toBe(true);
        expect(intersects(orbRect(r), inflate(t, TARGET_PAD))).toBe(false);
      }
    }
  });
  it("multi-monitor: docks on the target's display, inside its work area (below its top bar)", () => {
    const t = { x: 1940, y: 40, width: 300, height: 40 };
    const r = dockPlacement({ target: t, orb: ORB, displays: [A, B] });
    expect(r.displayId).toBe(2);
    expect(inside(orbRect(r), B.workArea)).toBe(true);
    expect(intersects(orbRect(r), inflate(t, TARGET_PAD))).toBe(false);
  });
  it("target fills the screen: corner covering the least", () => {
    const t = { x: 0, y: 0, width: 1920, height: 1040 };
    const r = dockPlacement({ target: t, orb: ORB, displays: [A] });
    expect(r.side).toBe("corner");
    expect(inside(orbRect(r), A.workArea)).toBe(true);
  });
});

describe("ringRectOnDisplay", () => {
  it("converts to display-local coordinates", () => {
    expect(ringRectOnDisplay({ x: 2000, y: 100, width: 50, height: 40 }, B)).toEqual({ x: 80, y: 100, width: 50, height: 40 });
  });
  it("clips at the display edge; null when off it", () => {
    expect(ringRectOnDisplay({ x: 1900, y: 10, width: 100, height: 20 }, A)).toEqual({ x: 1900, y: 10, width: 20, height: 20 });
    expect(ringRectOnDisplay({ x: 5000, y: 10, width: 100, height: 20 }, A)).toBeNull();
  });
});

describe("glide", () => {
  it("starts at from, ends at to, eases out", () => {
    const from = { x: 0, y: 0 };
    const to = { x: 100, y: 200 };
    expect(glideAt(from, to, 0, 300)).toEqual(from);
    expect(glideAt(from, to, 300, 300)).toEqual(to);
    expect(glideAt(from, to, 999, 300)).toEqual(to);
    expect(glideAt(from, to, 150, 300).x).toBeGreaterThan(50); // ease-out: past halfway at half time
    expect(glideAt(from, to, 10, 0)).toEqual(to);
  });
  it("duration grows with distance, bounded", () => {
    expect(glideDuration({ x: 0, y: 0 }, { x: 0, y: 0 })).toBe(220);
    expect(glideDuration({ x: 0, y: 0 }, { x: 5000, y: 0 })).toBe(420);
  });
});

describe("sanitizeRect", () => {
  it("accepts finite rects, rejects junk", () => {
    expect(sanitizeRect({ x: 1.4, y: 2.6, width: 10, height: 10 })).toEqual({ x: 1, y: 3, width: 10, height: 10 });
    expect(sanitizeRect({ x: "1", y: 2, width: 10, height: 10 })).toBeNull();
    expect(sanitizeRect({ x: 1, y: 2, width: -1, height: 10 })).toBeNull();
    expect(sanitizeRect({ x: 1e9, y: 2, width: 1, height: 10 })).toBeNull();
    expect(sanitizeRect(null)).toBeNull();
  });
});
