/**
 * Chat transcript "stick to bottom" scroll controller (shared by /webchat,
 * the chat dock <agent-chat-modal> and group chats).
 *
 * Rules (owner bug 11-14 "scrolling is glitchy on phones"):
 * - Follows new content ONLY while the reader is at the bottom. Any upward
 *   scroll the page itself didn't make (finger, wheel, keys, scrollbar)
 *   unsticks at once — no "within 80/200 px still counts as bottom" yank.
 * - Never moves the view while a finger is down or a fling is still coasting
 *   (a programmatic scrollTop write cancels iOS momentum and fights the
 *   finger). A pin that was due runs as soon as the gesture ends.
 * - Content that grows after a render (images, cards, late layout, the
 *   keyboard resizing the viewport) is caught by a ResizeObserver, so the
 *   bottom stays pinned without a scroll on every render.
 * - Scrolled up: what's on screen stays put while content above changes
 *   height. Browsers with CSS scroll anchoring do that natively; where it's
 *   missing (iOS Safari) the first visible item is re-aligned by hand.
 * - Reports `showJump` (scrolled up past ~1/3 screen) for a "Jump to latest"
 *   pill; `jump()` scrolls down and re-sticks.
 */

export type StickState = { stuck: boolean; showJump: boolean };

export type StickOptions = {
  /** Distance (px) from the bottom that counts as "at the bottom". */
  threshold?: number;
  /** Items used as scroll anchors (direct children of the content element by default). */
  anchorSelector?: string;
  /** May the view stick right now? (e.g. false while a windowed list isn't showing its newest slice). */
  canStick?: () => boolean;
  onChange?: (state: StickState) => void;
  /** Override native scroll-anchoring detection (tests). */
  nativeAnchoring?: boolean;
};

const MOMENTUM_GRACE_MS = 140;
const WHEEL_GRACE_MS = 220;

export function supportsNativeScrollAnchoring(): boolean {
  try {
    return typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("overflow-anchor", "auto");
  } catch {
    return false;
  }
}

export class StickToBottom {
  private el: HTMLElement | null = null;
  private content: HTMLElement | null = null;
  private ro: ResizeObserver | null = null;
  /** Items observed one by one when the scroller has no inner content column. */
  private observed = new Set<Element>();
  private _stuck = true;
  private _showJump = false;
  private touching = false;
  private pointerDown = false;
  private userUntil = 0;
  private lastTop = 0;
  private lastHeight = 0;
  private expectTop: number | null = null;
  private pendingPin = false;
  private pinTimer: ReturnType<typeof setTimeout> | null = null;
  private anchor: { node: Element; top: number } | null = null;
  private readonly threshold: number;
  private readonly native: boolean;

  constructor(private readonly opts: StickOptions = {}) {
    this.threshold = opts.threshold ?? 24;
    this.native = opts.nativeAnchoring ?? supportsNativeScrollAnchoring();
  }

  get stuck(): boolean {
    return this._stuck;
  }

  get showJump(): boolean {
    return this._showJump;
  }

  get element(): HTMLElement | null {
    return this.el;
  }

  /** True while a finger / wheel / fling / scrollbar drag is moving the view. */
  get userScrolling(): boolean {
    return this.touching || this.pointerDown || Date.now() < this.userUntil;
  }

  /** Bind to the scroller (+ its content column). Idempotent; rebinds when either node changes. */
  attach(el: HTMLElement | null | undefined, content?: HTMLElement | null): void {
    // No inner column? The scroller's own children are observed (see sync()).
    const c = content === undefined ? ((el?.firstElementChild as HTMLElement | null) ?? null) : content;
    if (el === this.el && c === this.content) return;
    this.detach();
    if (!el) return;
    this.el = el;
    this.content = c;
    el.addEventListener("scroll", this.onScroll, { passive: true });
    el.addEventListener("touchstart", this.onTouchStart, { passive: true });
    el.addEventListener("touchend", this.onTouchEnd, { passive: true });
    el.addEventListener("touchcancel", this.onTouchEnd, { passive: true });
    el.addEventListener("wheel", this.onWheel, { passive: true });
    el.addEventListener("pointerdown", this.onPointerDown, { passive: true });
    el.addEventListener("keydown", this.onWheel, { passive: true });
    window.addEventListener("pointerup", this.onPointerUp, { passive: true });
    window.addEventListener("pointercancel", this.onPointerUp, { passive: true });
    this.lastTop = el.scrollTop;
    this.lastHeight = el.scrollHeight;
    if (typeof ResizeObserver !== "undefined") {
      this.ro = new ResizeObserver(() => this.onResize());
      this.ro.observe(el);
      if (c && c !== el) this.ro.observe(c);
      else this.sync();
    }
    if (this._stuck) this.follow();
  }

  detach(): void {
    const el = this.el;
    if (el) {
      el.removeEventListener("scroll", this.onScroll);
      el.removeEventListener("touchstart", this.onTouchStart);
      el.removeEventListener("touchend", this.onTouchEnd);
      el.removeEventListener("touchcancel", this.onTouchEnd);
      el.removeEventListener("wheel", this.onWheel);
      el.removeEventListener("pointerdown", this.onPointerDown);
      el.removeEventListener("keydown", this.onWheel);
    }
    window.removeEventListener("pointerup", this.onPointerUp);
    window.removeEventListener("pointercancel", this.onPointerUp);
    this.ro?.disconnect();
    this.ro = null;
    this.observed.clear();
    if (this.pinTimer) clearTimeout(this.pinTimer);
    this.pinTimer = null;
    this.el = null;
    this.content = null;
    this.anchor = null;
  }

  /** Scroller without an inner column: (re)observe its current children. */
  sync(): void {
    const el = this.el;
    if (!el || !this.ro || (this.content && this.content !== el)) return;
    const now = new Set<Element>(el.children);
    for (const n of this.observed) if (!now.has(n)) this.ro.unobserve(n);
    for (const n of now) if (!this.observed.has(n)) this.ro.observe(n);
    this.observed = now;
  }

  /** Content changed: keep the newest in view if the reader is at the bottom. */
  follow(): void {
    this.sync();
    if (!this._stuck) return;
    this.pin();
  }

  /** The reader asked for the newest (sent a message, opened a chat, tapped the pill). */
  stick(): void {
    this._stuck = true;
    this.pin();
    this.emit();
  }

  /** Scroll down now and follow again (the "Jump to latest" pill). */
  jump(): void {
    this.touching = false;
    this.userUntil = 0;
    this.stick();
  }

  /** Stop following (e.g. jumping to an old message or loading older history). */
  unstick(): void {
    if (!this._stuck) return;
    this._stuck = false;
    this.emit();
  }

  /** The reader opened something here (a tool stack): show it, don't scroll it away. */
  readerExpanded(): void {
    if (!this._stuck) return;
    this._stuck = false;
    this.pendingPin = false;
    // It fits without scrolling: still at the bottom, keep following.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const el = this.el;
      if (el && !this._stuck && !this.userScrolling && this.distance(el) <= this.threshold && this.canStick()) this._stuck = true;
      if (el) this.update(el);
    }));
  }

  private canStick(): boolean {
    return this.opts.canStick ? this.opts.canStick() : true;
  }

  private distance(el: HTMLElement): number {
    return el.scrollHeight - el.scrollTop - el.clientHeight;
  }

  private pin(): void {
    const el = this.el;
    if (!el) return;
    if (this.userScrolling) {
      // Don't fight the finger / kill the fling: pin once it settles.
      this.pendingPin = true;
      this.schedulePin();
      return;
    }
    this.pendingPin = false;
    const target = el.scrollHeight - el.clientHeight;
    if (target - el.scrollTop > 0.5) {
      el.scrollTop = target;
      this.expectTop = el.scrollTop;
    }
    this.lastTop = el.scrollTop;
    this.lastHeight = el.scrollHeight;
    this.update(el);
  }

  private schedulePin(): void {
    if (this.pinTimer) return;
    const wait = Math.max(30, this.userUntil - Date.now() + 10);
    this.pinTimer = setTimeout(() => {
      this.pinTimer = null;
      if (!this.pendingPin) return;
      if (this.userScrolling) return this.schedulePin();
      if (this._stuck) this.pin();
      else this.pendingPin = false;
    }, wait);
  }

  private onTouchStart = (): void => {
    this.touching = true;
  };

  private onTouchEnd = (): void => {
    this.touching = false;
    // The fling keeps scrolling after the finger lifts; scroll events extend this.
    this.userUntil = Date.now() + MOMENTUM_GRACE_MS;
    if (this.pendingPin) this.schedulePin();
  };

  private onWheel = (): void => {
    this.userUntil = Date.now() + WHEEL_GRACE_MS;
  };

  private onPointerDown = (e: PointerEvent): void => {
    // Mouse on the scrollbar (touch pointers are handled by touch events).
    if (e.pointerType === "mouse") this.pointerDown = true;
  };

  private onPointerUp = (): void => {
    if (!this.pointerDown) return;
    this.pointerDown = false;
    this.userUntil = Date.now() + MOMENTUM_GRACE_MS;
    if (this.pendingPin) this.schedulePin();
  };

  private onScroll = (): void => {
    const el = this.el;
    if (!el) return;
    const top = el.scrollTop;
    const height = el.scrollHeight;
    const ours = this.expectTop !== null && Math.abs(top - this.expectTop) <= 1;
    this.expectTop = null;
    if (!ours) {
      // Still coasting from a fling / wheel: keep treating it as the reader's scroll.
      if (!this.touching && Date.now() < this.userUntil + MOMENTUM_GRACE_MS) this.userUntil = Date.now() + MOMENTUM_GRACE_MS;
      const movedUp = top < this.lastTop - 0.5;
      // Content shrinking clamps scrollTop upward on its own; that isn't the reader.
      const clamped = height < this.lastHeight - 0.5;
      if (movedUp && !clamped) {
        if (this._stuck) this._stuck = false;
        this.pendingPin = false;
      } else if (this.distance(el) <= this.threshold && this.canStick()) {
        this._stuck = true;
      }
    }
    this.lastTop = top;
    this.lastHeight = height;
    this.captureAnchor();
    this.update(el);
  };

  private onResize(): void {
    const el = this.el;
    if (!el) return;
    if (this._stuck && this.canStick()) {
      this.pin();
      return;
    }
    if (!this.native) this.restoreAnchor();
    this.lastHeight = el.scrollHeight;
    this.update(el);
  }

  private anchorItems(): Element[] {
    const c = this.content ?? this.el;
    if (!c) return [];
    return this.opts.anchorSelector ? [...c.querySelectorAll(this.opts.anchorSelector)] : [...c.children];
  }

  /** First item whose bottom is inside the viewport. */
  private captureAnchor(): void {
    if (this.native || this._stuck) {
      this.anchor = null;
      return;
    }
    const el = this.el;
    if (!el) return;
    const viewTop = el.getBoundingClientRect().top;
    const node = this.anchorItems().find((n) => n.getBoundingClientRect().bottom > viewTop + 1);
    this.anchor = node ? { node, top: node.getBoundingClientRect().top } : null;
  }

  private restoreAnchor(): void {
    const el = this.el;
    const a = this.anchor;
    if (!el || !a || !a.node.isConnected) {
      this.captureAnchor();
      return;
    }
    const delta = a.node.getBoundingClientRect().top - a.top;
    if (Math.abs(delta) > 0.5) {
      el.scrollTop += delta;
      this.expectTop = el.scrollTop;
      this.lastTop = el.scrollTop;
    }
  }

  private update(el: HTMLElement): void {
    const showJump = !this._stuck && this.distance(el) > Math.max(160, el.clientHeight / 3);
    if (showJump !== this._showJump) {
      this._showJump = showJump;
      this.emit();
    } else this.emitIfStuckChanged();
  }

  private lastEmittedStuck = true;
  private emitIfStuckChanged(): void {
    if (this.lastEmittedStuck !== this._stuck) this.emit();
  }

  private emit(): void {
    this.lastEmittedStuck = this._stuck;
    this.opts.onChange?.({ stuck: this._stuck, showJump: this._showJump });
  }
}
