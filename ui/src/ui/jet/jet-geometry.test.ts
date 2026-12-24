import { describe, expect, it } from "vitest";
import {
  bubbleSpot,
  dockSpot,
  flightDuration,
  flightPath,
  flightPoint,
  follow,
  inflate,
  intersects,
  jetSize,
  landingSpot,
  onScreen,
  placeBeside,
  type Rect,
} from "./jet-geometry";

const desk = { width: 1440, height: 900 };
const phone = { width: 390, height: 844 };
const box = (left: number, top: number, width: number, height: number): Rect => ({ left, top, width, height });

describe("landing beside the target", () => {
  it("lands clear of neighbouring controls (Learn row: Start | Do it, text above)", () => {
    // Phone row: [Start][Do it] side by side at the right edge, a button row below.
    const doIt = box(200, 450, 160, 34);
    const start = box(30, 450, 160, 34);
    const below = box(30, 600, 330, 34);
    const s = landingSpot(doIt, phone, [start, below]);
    const jet = box(s.left, s.top, 56, 56);
    expect(intersects(jet, doIt)).toBe(false);
    expect(intersects(jet, start)).toBe(false);
    expect(intersects(jet, below)).toBe(false);
  });

  it("slides past a crowded Learn row instead of sitting on Start (live 1440 layout)", () => {
    // /learn/chat-models at 1440: rows of [Start][Do it with InfiniBot] 76px apart, flush right.
    const doIt = box(1273, 338, 119, 28);
    const start = box(1223, 338, 46, 28);
    const above = [box(1223, 262, 46, 28), box(1273, 262, 119, 28)];
    const below = [box(1223, 415, 46, 28), box(1273, 415, 119, 28)];
    const s = landingSpot(doIt, desk, [start, ...above, ...below]);
    const jet = box(s.left, s.top, jetSize(desk), jetSize(desk));
    for (const b of [doIt, start, ...above, ...below]) expect(intersects(jet, b)).toBe(false);
  });

  it("uses an end-aligned slot when all four sides are crowded", () => {
    const t = box(600, 400, 120, 40);
    const s0 = landingSpot(t, desk);
    const centreTop = box(600 + 60 - 60, 300, 120, 90); // blocks the centred top slot
    const leftB = box(420, 380, 170, 80);
    const rightB = box(730, 380, 170, 80);
    const bottomB = box(560, 450, 200, 100);
    const s = landingSpot(t, desk, [centreTop, leftB, rightB, bottomB]);
    const jet = box(s.left, s.top, 86, 86);
    expect(intersects(jet, t)).toBe(false);
    expect(s).not.toEqual(s0);
  });

  it("never covers the target (desktop, middle of screen)", () => {
    const t = box(600, 400, 200, 40);
    const s = landingSpot(t, desk);
    const jet = box(s.left, s.top, jetSize(desk), jetSize(desk));
    expect(intersects(jet, t)).toBe(false);
    expect(s.side).toBe("right");
  });

  it("flips to the left when the target hugs the right edge", () => {
    const t = box(1300, 300, 130, 40);
    const s = landingSpot(t, desk);
    expect(s.side).toBe("left");
    expect(intersects(box(s.left, s.top, jetSize(desk), jetSize(desk)), t)).toBe(false);
  });

  it("goes below a full-width target on a phone", () => {
    const t = box(0, 60, 390, 48);
    const s = landingSpot(t, phone);
    const jet = box(s.left, s.top, jetSize(phone), jetSize(phone));
    expect(intersects(jet, t)).toBe(false);
    expect(s.side).toBe("bottom");
  });

  it("stays inside the viewport", () => {
    for (const t of [box(0, 0, 30, 30), box(1410, 870, 30, 30), box(10, 860, 40, 30)]) {
      const s = landingSpot(t, desk);
      expect(s.left).toBeGreaterThanOrEqual(8);
      expect(s.top).toBeGreaterThanOrEqual(8);
      expect(s.left + jetSize(desk)).toBeLessThanOrEqual(1440 - 8);
      expect(s.top + jetSize(desk)).toBeLessThanOrEqual(900 - 8);
    }
  });

  it("hovers inside the top-right corner of a whole-page target", () => {
    const s = landingSpot(box(190, 0, 1250, 900), desk);
    expect(s.side).toBe("inside");
    expect(s.left + jetSize(desk)).toBeLessThanOrEqual(1440 - 8);
    expect(s.top).toBeLessThan(100);
  });

  it("respects extra avoid rects (e.g. an open dialog card)", () => {
    const t = box(600, 400, 200, 40);
    const card = box(810, 330, 300, 200); // occupies the right side
    const s = placeBeside(t, { w: 76, h: 76 }, desk, { avoid: [card] });
    expect(s.side).toBe("left");
    expect(s.overlap).toBe(0);
  });

  it("follows a target as it scrolls (landing moves with the rect)", () => {
    const a = landingSpot(box(600, 400, 200, 40), desk);
    const b = landingSpot(box(600, 250, 200, 40), desk);
    expect(a.top - b.top).toBeCloseTo(150, 5);
    expect(a.left).toBe(b.left);
  });

  it("follow() converges on the moving spot", () => {
    let p = { x: 0, y: 0 };
    for (let i = 0; i < 60; i++) p = follow(p, { x: 100, y: 50 });
    expect(p).toEqual({ x: 100, y: 50 });
  });
});

describe("bubble", () => {
  it("desktop bubble avoids the target", () => {
    const t = box(600, 400, 200, 40);
    const s = landingSpot(t, desk);
    const jet = box(s.left, s.top, jetSize(desk), jetSize(desk));
    const b = bubbleSpot(jet, t, { w: 340, h: 220 }, desk);
    expect(b.sheet).toBe(false);
    expect(intersects(box(b.left, b.top, 340, 220), inflate(t, 6))).toBe(false);
  });

  it("phone bubble is a sheet on the opposite half from the target", () => {
    expect(bubbleSpot(box(300, 700, 54, 54), box(0, 760, 390, 50), { w: 380, h: 260 }, phone)).toMatchObject({ sheet: true, side: "top" });
    expect(bubbleSpot(box(300, 100, 54, 54), box(0, 60, 390, 50), { w: 380, h: 260 }, phone)).toMatchObject({ sheet: true, side: "bottom" });
    // No target: bottom sheet (Jet perches on top of it).
    expect(bubbleSpot(box(300, 640, 54, 54), null, { w: 380, h: 260 }, phone)).toMatchObject({ sheet: true, side: "bottom", top: 844 - 260 - 12 });
    // A mobile tab bar pushes the sheet up so the tabs stay tappable.
    expect(bubbleSpot(box(300, 640, 54, 54), null, { w: 380, h: 260 }, phone, 64).top).toBe(844 - 64 - 260 - 12);
  });
});

describe("flight", () => {
  it("is curved (control point off the straight line) and arcs upward", () => {
    const p = flightPath({ x: 100, y: 500 }, { x: 900, y: 500 });
    expect(p.c.y).toBeLessThan(500);
    const mid = flightPoint(p, 0.5);
    expect(mid.y).toBeLessThan(500);
  });

  it("starts and ends exactly at the endpoints", () => {
    const p = flightPath({ x: 10, y: 20 }, { x: 400, y: 300 });
    expect(flightPoint(p, 0)).toMatchObject({ x: 10, y: 20 });
    const end = flightPoint(p, 1);
    expect(end.x).toBeCloseTo(400);
    expect(end.y).toBeCloseTo(300);
  });

  it("banks into the direction of travel, within limits, level at rest", () => {
    const rightward = flightPath({ x: 0, y: 400 }, { x: 1000, y: 400 });
    const leftward = flightPath({ x: 1000, y: 400 }, { x: 0, y: 400 });
    expect(flightPoint(rightward, 0.5).bank).toBeGreaterThan(0);
    expect(flightPoint(leftward, 0.5).bank).toBeLessThan(0);
    for (let t = 0; t <= 1; t += 0.05) expect(Math.abs(flightPoint(rightward, t).bank)).toBeLessThanOrEqual(28);
    expect(Math.abs(flightPoint(rightward, 0).bank)).toBeLessThan(0.001);
  });

  it("boosts thrust on take-off", () => {
    const p = flightPath({ x: 0, y: 0 }, { x: 500, y: 0 });
    expect(flightPoint(p, 0.05).thrust).toBe(1);
    expect(flightPoint(p, 0.5).thrust).toBeLessThan(1);
  });

  it("duration scales with distance within bounds", () => {
    expect(flightDuration(0)).toBe(520);
    expect(flightDuration(400)).toBeGreaterThan(flightDuration(100));
    expect(flightDuration(5000)).toBe(1500);
  });
});

describe("dock + visibility", () => {
  it("docks bottom-right, smaller on phones", () => {
    expect(jetSize(phone)).toBeLessThan(jetSize(desk));
    const d = dockSpot(phone);
    expect(d.x + jetSize(phone)).toBeLessThanOrEqual(390);
    expect(d.y).toBeGreaterThan(844 / 2);
  });

  it("onScreen rejects collapsed / off-screen rects", () => {
    expect(onScreen(box(10, 10, 100, 20), desk)).toBe(true);
    expect(onScreen(box(10, -50, 100, 20), desk)).toBe(false);
    expect(onScreen(box(10, 10, 0, 20), desk)).toBe(false);
    expect(onScreen(null, desk)).toBe(false);
  });
});
