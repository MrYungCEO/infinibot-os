import { describe, expect, it } from "vitest";
import { placePopover } from "./popover-placement";

const vp = { width: 1440, height: 900 };
const base = { width: 420, maxHeight: 720 };
const anchor = (top: number, left = 100, h = 30, w = 120) => ({ top, bottom: top + h, left, right: left + w });

describe("placePopover", () => {
  it("opens below a trigger near the top, capped to the room below", () => {
    const p = placePopover(anchor(60), vp, base);
    expect(p.mode).toBe("below");
    expect(p.top).toBe(96);
    // 900 - 90 - 6 - 8 = 796 room, capped at maxHeight
    expect(p.maxHeight).toBe(720);
  });

  it("caps max-height to the space left below so the last row stays on screen", () => {
    const p = placePopover(anchor(300), vp, base);
    expect(p.mode).toBe("below");
    expect(p.top! + p.maxHeight).toBeLessThanOrEqual(vp.height - 8);
    expect(p.maxHeight).toBe(900 - 330 - 6 - 8);
  });

  it("flips above a trigger near the bottom (composer pickers)", () => {
    const p = placePopover(anchor(800), vp, base);
    expect(p.mode).toBe("above");
    expect(p.top).toBeUndefined();
    // grows upward from 6px above the trigger
    expect(p.bottom).toBe(900 - 800 + 6);
    expect(p.maxHeight).toBe(720);
    // never past the viewport top
    expect(vp.height - p.bottom! - p.maxHeight).toBeGreaterThanOrEqual(8);
  });

  it("stays below when the content fits there even if above is roomier", () => {
    const p = placePopover(anchor(500), vp, { ...base, contentHeight: 300 });
    expect(p.mode).toBe("below");
    expect(p.maxHeight).toBe(900 - 530 - 6 - 8);
  });

  it("flips up when the content does not fit below and above has more room", () => {
    const p = placePopover(anchor(500), vp, { ...base, contentHeight: 600 });
    expect(p.mode).toBe("above");
    expect(p.maxHeight).toBe(500 - 6 - 8);
  });

  it("never returns a negative height on a cramped viewport", () => {
    const p = placePopover(anchor(0, 0, 200), { width: 800, height: 200 }, base);
    expect(p.maxHeight).toBeGreaterThanOrEqual(0);
  });

  it("aligns the right edge with align=end and clamps inside the viewport", () => {
    const end = placePopover(anchor(60, 1000, 30, 200), vp, { ...base, align: "end" });
    expect(end.left).toBe(1200 - 420);
    const offRight = placePopover(anchor(60, 1380), vp, base);
    expect(offRight.left + offRight.width).toBeLessThanOrEqual(vp.width - 8);
    const offLeft = placePopover(anchor(60, 10, 30, 40), vp, { ...base, align: "end" });
    expect(offLeft.left).toBe(8);
  });

  it("shrinks the width to the viewport on narrow screens", () => {
    const p = placePopover(anchor(60, 200), { width: 400, height: 800 }, base);
    expect(p.width).toBe(384);
    expect(p.left).toBe(8);
  });

  it("is a bottom sheet below the sheet breakpoint", () => {
    const p = placePopover(anchor(700, 20), { width: 390, height: 844 }, { ...base, sheetBelow: 640 });
    expect(p.mode).toBe("sheet");
    expect(p.left).toBe(0);
    expect(p.width).toBe(390);
    expect(p.bottom).toBe(0);
    expect(p.maxHeight).toBe(Math.floor(844 * 0.86));
  });
});
