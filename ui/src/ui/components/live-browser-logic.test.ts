import { afterEach, describe, expect, it } from "vitest";

import {
  enterView,
  framePoint,
  leaveView,
  pointerZoomFactorFrom,
  takesControl,
  visiblePanels,
} from "./live-browser-logic";

describe("live browser panel: pointer mapping", () => {
  const vp = { width: 1280, height: 800 };
  it("maps the frame corners and centre to 0..1", () => {
    const rect = { left: 100, top: 50, width: 640, height: 400 };
    expect(framePoint({ clientX: 100, clientY: 50 }, rect, vp)).toEqual({ x: 0, y: 0 });
    expect(framePoint({ clientX: 420, clientY: 250 }, rect, vp)).toEqual({ x: 0.5, y: 0.5 });
    expect(framePoint({ clientX: 740, clientY: 450 }, rect, vp)).toEqual({ x: 1, y: 1 });
  });
  it("accounts for letterboxing (object-fit: contain) and clamps outside clicks", () => {
    // 1000×400 box, 16:10 frame → 640 px wide, centred (180 px bars each side).
    const rect = { left: 0, top: 0, width: 1000, height: 400 };
    expect(framePoint({ clientX: 180, clientY: 0 }, rect, vp)).toEqual({ x: 0, y: 0 });
    expect(framePoint({ clientX: 500, clientY: 200 }, rect, vp)).toEqual({ x: 0.5, y: 0.5 });
    expect(framePoint({ clientX: 10, clientY: 200 }, rect, vp).x).toBe(0);
  });
  it("is independent of device pixel ratio (CSS px in, fractions out)", () => {
    const rect = { left: 0, top: 0, width: 390, height: 243.75 };
    expect(framePoint({ clientX: 195, clientY: 121.875 }, rect, vp)).toEqual({ x: 0.5, y: 0.5 });
  });
  it("desktop app body zoom 0.7: legacy unzoomed rects are scaled into pointer space", () => {
    // Pointer space (zoomed): frame at 70..518 × 35..315. Legacy rect is unzoomed (÷0.7).
    const legacyRect = { left: 100, top: 50, width: 640, height: 400 };
    expect(framePoint({ clientX: 294, clientY: 175 }, legacyRect, vp, 0.7)).toEqual({ x: 0.5, y: 0.5 });
  });
  it("zoom factor: 1 when rects and pointers share a space, the zoom on legacy engines", () => {
    expect(pointerZoomFactorFrom(1, 1440, 1440)).toBe(1);
    expect(pointerZoomFactorFrom(0.7, 1440, 1440)).toBe(1); // Chromium ≥ 128 / Electron 35
    expect(pointerZoomFactorFrom(0.7, 1440 / 0.7, 1440)).toBe(0.7); // legacy
    expect(pointerZoomFactorFrom(Number.NaN, 1, 1)).toBe(1);
  });
});

describe("live browser panel: control + visibility", () => {
  afterEach(() => visiblePanels.clear());
  it("clicks, keys, text and wheel take control; hover and mouse-up don't", () => {
    expect(takesControl({ kind: "mouse", type: "down" })).toBe(true);
    expect(takesControl({ kind: "mouse", type: "move" })).toBe(false);
    expect(takesControl({ kind: "mouse", type: "up" })).toBe(false);
    expect(takesControl({ kind: "key", type: "down" })).toBe(true);
    expect(takesControl({ kind: "text", text: "a" })).toBe(true);
    expect(takesControl({ kind: "wheel" })).toBe(true);
  });
  it("the stream closes only when the LAST visible panel leaves (card + modal share one)", () => {
    const card = {};
    const modal = {};
    enterView(card);
    enterView(modal);
    expect(leaveView(modal)).toBe(false); // modal closed, card still visible
    expect(leaveView(card)).toBe(true); // card scrolled away → close the stream
    expect(leaveView(card)).toBe(false); // idempotent
  });
});
