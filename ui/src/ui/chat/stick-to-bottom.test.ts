import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StickToBottom } from "./stick-to-bottom";

/** A layout-free scroller: scrollHeight/clientHeight are set by the test. */
class FakeScroller extends EventTarget {
  scrollHeight = 2000;
  clientHeight = 600;
  private _top = 0;
  children: Element[] = [];
  firstElementChild: Element | null = null;
  get scrollTop() {
    return this._top;
  }
  set scrollTop(v: number) {
    this._top = Math.max(0, Math.min(v, this.scrollHeight - this.clientHeight));
  }
  getBoundingClientRect() {
    return { top: 0, bottom: this.clientHeight } as DOMRect;
  }
  querySelectorAll() {
    return [] as unknown as NodeListOf<Element>;
  }
  /** The reader scrolls (finger / wheel). */
  userScrollTo(top: number) {
    this.scrollTop = top;
    this.dispatchEvent(new Event("scroll"));
  }
  /** Content grows (a streamed token / a card loading). */
  grow(px: number) {
    this.scrollHeight += px;
  }
  fromBottom() {
    return this.scrollHeight - this.scrollTop - this.clientHeight;
  }
}

function setup(opts: ConstructorParameters<typeof StickToBottom>[0] = {}) {
  const el = new FakeScroller();
  const changes: Array<{ stuck: boolean; showJump: boolean }> = [];
  const ctl = new StickToBottom({ nativeAnchoring: true, ...opts, onChange: (s) => changes.push(s) });
  ctl.attach(el as unknown as HTMLElement, null);
  return { el, ctl, changes };
}

describe("StickToBottom", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("window", new EventTarget());
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("pins new content while the reader is at the bottom", () => {
    const { el, ctl } = setup();
    expect(el.fromBottom()).toBe(0);
    el.grow(300);
    ctl.follow();
    expect(el.fromBottom()).toBe(0);
    expect(ctl.stuck).toBe(true);
  });

  it("a small upward scroll unsticks at once (no 80/200 px snap-back zone)", () => {
    const { el, ctl } = setup();
    el.userScrollTo(el.scrollTop - 30);
    expect(ctl.stuck).toBe(false);
    const top = el.scrollTop;
    el.grow(500);
    ctl.follow();
    expect(el.scrollTop).toBe(top);
  });

  it("never moves the view while a finger is down; pins after the gesture settles", () => {
    const { el, ctl } = setup();
    el.dispatchEvent(new Event("touchstart"));
    el.grow(400);
    ctl.follow();
    expect(el.fromBottom()).toBe(400);
    el.dispatchEvent(new Event("touchend"));
    vi.advanceTimersByTime(400);
    expect(el.fromBottom()).toBe(0);
  });

  it("a finger that drags up before the deferred pin cancels it", () => {
    const { el, ctl } = setup();
    el.dispatchEvent(new Event("touchstart"));
    el.grow(400);
    ctl.follow();
    el.userScrollTo(el.scrollTop - 200);
    el.dispatchEvent(new Event("touchend"));
    vi.advanceTimersByTime(1000);
    expect(ctl.stuck).toBe(false);
    expect(el.fromBottom()).toBe(600);
  });

  it("scrolling back down to the bottom re-sticks", () => {
    const { el, ctl } = setup();
    el.userScrollTo(100);
    expect(ctl.stuck).toBe(false);
    el.userScrollTo(el.scrollHeight - el.clientHeight - 10);
    expect(ctl.stuck).toBe(true);
  });

  it("content shrinking (clamped scrollTop) is not the reader scrolling up", () => {
    const { el, ctl } = setup();
    el.scrollHeight -= 300;
    el.scrollTop = el.scrollTop; // clamp
    el.dispatchEvent(new Event("scroll"));
    expect(ctl.stuck).toBe(true);
  });

  it("shows the jump pill when scrolled well up and jump() returns + re-sticks", () => {
    const { el, ctl, changes } = setup();
    el.userScrollTo(200);
    expect(ctl.showJump).toBe(true);
    expect(changes.at(-1)).toEqual({ stuck: false, showJump: true });
    el.grow(800);
    ctl.jump();
    expect(el.fromBottom()).toBe(0);
    expect(ctl.stuck).toBe(true);
    expect(ctl.showJump).toBe(false);
  });

  it("canStick=false keeps it from re-sticking at a windowed bottom", () => {
    let can = false;
    const { el, ctl } = setup({ canStick: () => can });
    el.userScrollTo(100);
    el.userScrollTo(el.scrollHeight - el.clientHeight);
    expect(ctl.stuck).toBe(false);
    can = true;
    el.userScrollTo(500);
    el.userScrollTo(el.scrollHeight - el.clientHeight - 1);
    expect(ctl.stuck).toBe(true);
  });

  it("the controller's own pin isn't mistaken for a reader scroll", () => {
    const { el, ctl } = setup();
    el.grow(250);
    ctl.follow();
    el.dispatchEvent(new Event("scroll"));
    expect(ctl.stuck).toBe(true);
  });

  it("wheel momentum keeps deferring the pin until it stops", () => {
    const { el, ctl } = setup();
    el.dispatchEvent(new Event("wheel"));
    el.grow(100);
    ctl.follow();
    expect(el.fromBottom()).toBe(100);
    vi.advanceTimersByTime(600);
    expect(el.fromBottom()).toBe(0);
  });
  // Owner bug 12-04 (Grid chat panes): a scroll on every streamed token while
  // the reader is further up, and a reply finishing, must never move the view.
  it("a long stream of token updates while scrolled up never moves the view", () => {
    const { el, ctl } = setup();
    el.userScrollTo(el.scrollTop - 700);
    const top = el.scrollTop;
    for (let i = 0; i < 200; i++) {
      el.grow(3);
      ctl.follow();
      vi.advanceTimersByTime(40);
    }
    expect(el.scrollTop).toBe(top);
    expect(ctl.stuck).toBe(false);
    expect(ctl.showJump).toBe(true);
  });

  it("follows every token while at the bottom, and stick() (send) re-pins from anywhere", () => {
    const { el, ctl } = setup();
    for (let i = 0; i < 50; i++) {
      el.grow(7);
      ctl.follow();
      expect(el.fromBottom()).toBe(0);
    }
    el.userScrollTo(100);
    el.grow(400);
    ctl.follow();
    expect(el.fromBottom()).toBeGreaterThan(400);
    ctl.stick();
    expect(el.fromBottom()).toBe(0);
    expect(ctl.stuck).toBe(true);
  });

  it("scrolling down to within the threshold resumes following", () => {
    const { el, ctl } = setup();
    el.userScrollTo(el.scrollTop - 400);
    expect(ctl.stuck).toBe(false);
    el.userScrollTo(el.scrollHeight - el.clientHeight - 10);
    expect(ctl.stuck).toBe(true);
    el.grow(200);
    ctl.follow();
    expect(el.fromBottom()).toBe(0);
  });
});
