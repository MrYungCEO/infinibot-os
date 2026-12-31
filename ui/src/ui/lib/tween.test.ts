import { afterEach, describe, expect, it, vi } from "vitest";
import tween, {
  __resetTweensForTests,
  __tickTweensForTests,
  resolveEase,
} from "./tween";

afterEach(() => {
  __resetTweensForTests();
});

describe("MIT tween helper", () => {
  it("tweens plain object properties with to() and fires onUpdate / onComplete", () => {
    const obj = { alpha: 0, x: 10 };
    let updates = 0;
    let completed = 0;

    const handle = tween.to(obj, {
      alpha: 1,
      x: 110,
      duration: 0.5,
      ease: "none",
      onUpdate: () => {
        updates += 1;
      },
      onComplete: () => {
        completed += 1;
      },
    });

    expect(handle.isActive()).toBe(true);
    __tickTweensForTests(250);
    expect(obj.alpha).toBeCloseTo(0.5, 5);
    expect(obj.x).toBeCloseTo(60, 5);
    expect(updates).toBe(1);
    expect(completed).toBe(0);

    __tickTweensForTests(250);
    expect(obj.alpha).toBeCloseTo(1, 5);
    expect(obj.x).toBeCloseTo(110, 5);
    expect(completed).toBe(1);
    expect(handle.isActive()).toBe(false);
  });

  it("supports from() and fromTo() immediately setting starting values", () => {
    const sprite = { alpha: 1, y: 100 };
    tween.from(sprite, { alpha: 0, y: 130, duration: 0.4, ease: "none" });
    expect(sprite.alpha).toBe(0);
    expect(sprite.y).toBe(130);
    __tickTweensForTests(200);
    expect(sprite.alpha).toBeCloseTo(0.5, 5);
    expect(sprite.y).toBeCloseTo(115, 5);
    __tickTweensForTests(200);
    expect(sprite.alpha).toBeCloseTo(1, 5);
    expect(sprite.y).toBeCloseTo(100, 5);

    const highlight = { alpha: 0 };
    tween.fromTo(highlight, { alpha: 0.3 }, { alpha: 0.1, duration: 0.2, ease: "none" });
    expect(highlight.alpha).toBe(0.3);
    __tickTweensForTests(100);
    expect(highlight.alpha).toBeCloseTo(0.2, 5);
    __tickTweensForTests(100);
    expect(highlight.alpha).toBeCloseTo(0.1, 5);
  });

  it("respects delay before starting interpolation", () => {
    const obj = { alpha: 0 };
    tween.to(obj, { alpha: 1, duration: 0.2, delay: 0.3, ease: "none" });
    __tickTweensForTests(250);
    expect(obj.alpha).toBe(0);
    __tickTweensForTests(100); // 350ms total => 50ms into 200ms duration => 0.25
    expect(obj.alpha).toBeCloseTo(0.25, 5);
    __tickTweensForTests(150);
    expect(obj.alpha).toBeCloseTo(1, 5);
  });

  it("supports finite repeat, infinite repeat (-1), and yoyo alternation", () => {
    const scale = { x: 1, y: 1 };
    const done = vi.fn();
    tween.to(scale, { x: 2, y: 2, duration: 0.1, repeat: 1, yoyo: true, ease: "none", onComplete: done });
    __tickTweensForTests(50);
    expect(scale.x).toBeCloseTo(1.5, 5);
    __tickTweensForTests(100); // 50ms into reverse cycle => back to 1.5
    expect(scale.x).toBeCloseTo(1.5, 5);
    __tickTweensForTests(50); // finished cycle 2 (reverse) => back to 1
    expect(scale.x).toBeCloseTo(1, 5);
    expect(done).toHaveBeenCalledTimes(1);

    const ring = { rotation: 0 };
    const loop = tween.to(ring, { rotation: Math.PI * 2, duration: 1, repeat: -1, ease: "none" });
    __tickTweensForTests(1250);
    expect(loop.isActive()).toBe(true);
    expect(ring.rotation).toBeCloseTo(Math.PI * 0.5, 5);
    loop.kill();
    expect(loop.isActive()).toBe(false);
  });

  it("supports killTweensOf (whole target and property-scoped) and getTweensOf + timeScale", () => {
    const sign = { x: 0, y: 0, alpha: 0 };
    tween.to(sign, { x: 100, y: 50, alpha: 1, duration: 1, ease: "none" });
    expect(tween.getTweensOf(sign)).toHaveLength(1);

    // Kill only x,y — alpha tween must survive.
    tween.killTweensOf(sign, "x,y");
    expect(tween.getTweensOf(sign)).toHaveLength(1);
    tween.getTweensOf(sign)[0].timeScale(2);

    __tickTweensForTests(250); // at 2x scale => 500ms progress
    expect(sign.x).toBe(0);
    expect(sign.y).toBe(0);
    expect(sign.alpha).toBeCloseTo(0.5, 5);

    tween.killTweensOf(sign);
    expect(tween.getTweensOf(sign)).toHaveLength(0);
  });

  it("chains sequential steps in timeline() and supports timeScale + onComplete", () => {
    const flash = { alpha: 0 };
    const done = vi.fn();
    const tl = tween.timeline({ onComplete: done });
    tl.to(flash, { alpha: 0.6, duration: 0.1, ease: "none" });
    tl.to(flash, { alpha: 0, duration: 0.1, ease: "none" });
    tl.timeScale(2);

    __tickTweensForTests(50); // 100ms scaled => step 1 finishes
    expect(flash.alpha).toBeCloseTo(0.6, 5);
    expect(done).not.toHaveBeenCalled();

    __tickTweensForTests(50); // 100ms scaled => step 2 finishes
    expect(flash.alpha).toBeCloseTo(0, 5);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("evaluates standard easing curves including parameterized back.out(s)", () => {
    expect(resolveEase("none")(0.5)).toBeCloseTo(0.5, 5);
    expect(resolveEase("power2.out")(0)).toBeCloseTo(0, 5);
    expect(resolveEase("power2.out")(1)).toBeCloseTo(1, 5);
    expect(resolveEase("power2.in")(0.5)).toBeCloseTo(0.125, 5);
    expect(resolveEase("power2.inOut")(0.5)).toBeCloseTo(0.5, 5);
    expect(resolveEase("sine.inOut")(0.5)).toBeCloseTo(0.5, 5);
    // back.out overshoots > 1 before settling at 1
    const back = resolveEase("back.out(1.5)");
    expect(back(0)).toBeCloseTo(0, 5);
    expect(back(0.6)).toBeGreaterThan(1);
    expect(back(1)).toBeCloseTo(1, 5);
  });
});
