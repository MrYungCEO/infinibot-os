import { describe, expect, it } from "vitest";
import { growTailWindow, shouldGrowTail, tailWindowStart, TAIL_WINDOW_INITIAL, TAIL_WINDOW_STEP } from "./tail-window";

describe("tail window", () => {
  it("renders everything for short chats", () => {
    expect(tailWindowStart(10, TAIL_WINDOW_INITIAL)).toBe(0);
    expect(shouldGrowTail(0, 10, TAIL_WINDOW_INITIAL)).toBe(false);
  });

  it("renders the newest slice of long chats", () => {
    expect(tailWindowStart(300, 60)).toBe(240);
  });

  it("new messages keep the window anchored to the tail (always includes the newest)", () => {
    const size = 60;
    for (const total of [100, 101, 150]) {
      const start = tailWindowStart(total, size);
      expect(total - start).toBe(size);
    }
  });

  it("grows upward only near the top, never past the total", () => {
    expect(shouldGrowTail(5000, 300, 60)).toBe(false);
    expect(shouldGrowTail(100, 300, 60)).toBe(true);
    expect(growTailWindow(300, 60)).toBe(60 + TAIL_WINDOW_STEP);
    expect(growTailWindow(70, 60)).toBe(70);
    expect(growTailWindow(70, 70)).toBe(70);
    expect(shouldGrowTail(0, 70, 70)).toBe(false);
  });

  it("treats a bogus size as at least one item", () => {
    expect(tailWindowStart(5, 0)).toBe(4);
  });
});
