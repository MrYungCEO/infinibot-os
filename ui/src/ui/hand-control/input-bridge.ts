/**
 * Input bridge — the ONE seam between "what the hand means" and "what gets
 * driven". Today: DomInputBridge drives the InfiniBot UI in this page.
 * Later: a DesktopInputBridge implements the same interface and forwards to
 * an OS-level injector (see docs/hand-control/INPUT_BRIDGE.md). Nothing here
 * touches the OS.
 *
 * Coordinates are CSS pixels in this window's viewport. A desktop bridge maps
 * them to a monitor itself (it owns the screen geometry).
 */
import { composedClosest, composedParent, judgeElement, type SafetyVerdict } from "./safety.js";
import type { Point } from "./types.js";

export interface BridgeResult {
  ok: boolean;
  /** Set when the safety guard refused the action. */
  blocked?: SafetyVerdict & { label: string };
  /** Short description of what was hit (overlay ripple caption / logs). */
  target?: string;
  note?: string;
}

export interface HandInputBridge {
  readonly kind: "dom" | "desktop";
  readonly label: string;
  attach(): void;
  detach(): void;
  move(p: Point): void;
  click(p: Point, count: 1 | 2): BridgeResult;
  rightClick(p: Point): BridgeResult;
  dragStart(p: Point): BridgeResult;
  dragMove(p: Point): void;
  dragEnd(p: Point, cancelled: boolean): void;
  scroll(p: Point, dx: number, dy: number): BridgeResult;
  zoom(p: Point, factor: number): BridgeResult;
  back(): void;
  forward(): void;
  /** Magnetic snap: nearest clickable point within `radius` px (p itself when already on one). */
  snap?(p: Point, radius: number): Point;
  /** The clickable a press at p would land on (after snap), for the target highlight. */
  target?(p: Point, radius: number): { x: number; y: number; w: number; h: number } | null;
}

const CLICKABLE = "button, a[href], [role=button], [role=tab], [role=menuitem], [role=option], [role=checkbox], [role=switch], [role=link], input, select, textarea, summary, label[for], [onclick], [tabindex]:not([tabindex='-1'])";

/**
 * Magnetic snap target. Probes rings around p (shadow DOM / iframes aware), and if p is not
 * already on a clickable, moves it to the nearest point just inside the closest clickable's box.
 */
export function snapToClickable(p: Point, radius: number, doc: Document = document): Point {
  return snapTarget(p, radius, doc).point;
}

/** Same as snapToClickable, plus the box of the clickable it lands on (for the "will click this" highlight). */
export function snapTarget(p: Point, radius: number, doc: Document = document): { point: Point; rect: { x: number; y: number; w: number; h: number } | null } {
  const boxOf = (el: Element | null) => {
    if (!el || el.ownerDocument !== doc) return null;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 ? { x: r.left, y: r.top, w: r.width, h: r.height } : null;
  };
  if (!(radius > 0)) {
    const h = deepElementAt(p.x, p.y, doc);
    return { point: p, rect: boxOf(h.el ? composedClosest(h.el, CLICKABLE) : null) };
  }
  const clickableAt = (x: number, y: number): Element | null => {
    const h = deepElementAt(x, y, doc);
    return h.el ? composedClosest(h.el, CLICKABLE) : null;
  };
  const here = clickableAt(p.x, p.y);
  if (here) return { point: p, rect: boxOf(here) };
  let best: { d: number; q: Point; el: Element } | null = null;
  const seen = new Set<Element>();
  // Dense near rings first: a tiny (≈10 px) target a few px away must not slip between the probes.
  for (const r of [Math.min(6, radius * 0.2), radius * 0.25, radius * 0.4, radius * 0.55, radius * 0.7, radius * 0.85, radius]) {
    const n = r < 12 ? 10 : 16;
    for (let k = 0; k < n; k += 1) {
      const a = (k / n) * Math.PI * 2;
      const x = p.x + Math.cos(a) * r;
      const y = p.y + Math.sin(a) * r;
      const el = clickableAt(x, y);
      if (!el || seen.has(el)) continue;
      seen.add(el);
      // Element boxes are in their own frame; use the probe point when the rect is not ours.
      const rect = el.ownerDocument === doc ? el.getBoundingClientRect() : null;
      const inset = 3;
      let q = rect && rect.width > inset * 2 && rect.height > inset * 2
        ? { x: Math.min(rect.right - inset, Math.max(rect.left + inset, p.x)), y: Math.min(rect.bottom - inset, Math.max(rect.top + inset, p.y)) }
        : { x, y };
      // The box clamp can land outside a ROUND (border-radius) button — hit-testing honours the rounding,
      // so the click would fall through. Walk toward the element's centre until the point really hits it.
      if (rect) {
        const c = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        for (const k of [0.35, 0.65, 1]) {
          if (clickableAt(q.x, q.y) === el) break;
          q = { x: q.x + (c.x - q.x) * k, y: q.y + (c.y - q.y) * k };
        }
      }
      const d = Math.hypot(q.x - p.x, q.y - p.y);
      if (d <= radius && (!best || d < best.d)) best = { d, q, el };
    }
    if (best) break;
  }
  return best ? { point: best.q, rect: boxOf(best.el) } : { point: p, rect: null };
}

/** Pointer id for synthetic hand events (the primary mouse id, so libs treat it as a mouse). */
export const HAND_POINTER_ID = 1;
const FOCUSABLE = "a[href], button, input, select, textarea, [tabindex]:not([tabindex='-1']), [contenteditable=''], [contenteditable=true]";

/** elementFromPoint that descends into open shadow roots and same-origin iframes. */
export function deepElementAt(x: number, y: number, doc: Document = document): { el: Element | null; x: number; y: number; win: Window } {
  let el: Element | null = doc.elementFromPoint(x, y);
  let win: Window = doc.defaultView ?? window;
  let lx = x;
  let ly = y;
  for (let guard = 0; el && guard < 32; guard += 1) {
    const sr = (el as HTMLElement).shadowRoot;
    if (sr) {
      const inner = sr.elementFromPoint(lx, ly);
      if (inner && inner !== el) {
        el = inner;
        continue;
      }
    }
    if (el.tagName === "IFRAME") {
      try {
        const frame = el as HTMLIFrameElement;
        const idoc = frame.contentDocument;
        if (idoc && frame.contentWindow) {
          const r = frame.getBoundingClientRect();
          lx -= r.left + frame.clientLeft;
          ly -= r.top + frame.clientTop;
          const inner = idoc.elementFromPoint(lx, ly);
          if (inner) {
            el = inner;
            win = frame.contentWindow;
            continue;
          }
        }
      } catch {
        /* cross-origin frame: stop at the frame */
      }
    }
    break;
  }
  return { el, x: lx, y: ly, win };
}

function describe(el: Element | null): string {
  if (!el) return "nothing";
  const a = composedClosest(el, "button, a, [role=button], input, select, textarea, canvas, [role=tab], [role=menuitem]") ?? el;
  const label = (a.getAttribute("aria-label") || a.getAttribute("title") || (a as HTMLElement).innerText || "").replace(/\s+/g, " ").trim().slice(0, 40);
  return label ? `${a.tagName.toLowerCase()} "${label}"` : a.tagName.toLowerCase();
}

function composedChain(el: Element | null): Element[] {
  const out: Element[] = [];
  for (let c = el; c; c = composedParent(c)) out.push(c);
  return out;
}

function canScroll(el: Element, dx: number, dy: number): boolean {
  const cs = getComputedStyle(el);
  const isRoot = el === el.ownerDocument.scrollingElement;
  if (dy) {
    const oy = cs.overflowY;
    if ((isRoot || oy === "auto" || oy === "scroll" || oy === "overlay") && el.scrollHeight > el.clientHeight + 1) {
      if (dy > 0 ? el.scrollTop + el.clientHeight < el.scrollHeight - 1 : el.scrollTop > 0) return true;
    }
  }
  if (dx) {
    const ox = cs.overflowX;
    if ((isRoot || ox === "auto" || ox === "scroll" || ox === "overlay") && el.scrollWidth > el.clientWidth + 1) {
      if (dx > 0 ? el.scrollLeft + el.clientWidth < el.scrollWidth - 1 : el.scrollLeft > 0) return true;
    }
  }
  return false;
}

type Captured = { el: Element; id: number };

export class DomInputBridge implements HandInputBridge {
  readonly kind = "dom" as const;
  readonly label = "InfiniBot UI";
  private hoverEl: Element | null = null;
  private capture: Captured | null = null;
  private dragSource: Element | null = null;
  private dnd: { source: Element; dt: DataTransfer; over: Element | null; accepted: boolean } | null = null;
  private range: HTMLInputElement | null = null;
  private origSet: typeof Element.prototype.setPointerCapture | null = null;
  private origRelease: typeof Element.prototype.releasePointerCapture | null = null;
  private origHas: typeof Element.prototype.hasPointerCapture | null = null;
  /** Elements to ignore when hit-testing (the overlay's own decorations). */
  constructor(private readonly ignore: (el: Element) => boolean = () => false) {}

  attach(): void {
    if (this.origSet || typeof Element === "undefined") return;
    // Libraries call setPointerCapture(e.pointerId) on pointerdown. For our
    // synthetic pointer the browser may throw ("no active pointer") — emulate
    // capture instead so drags on canvases / sliders / 3D views keep working.
    const self = this;
    const proto = Element.prototype;
    this.origSet = proto.setPointerCapture;
    this.origRelease = proto.releasePointerCapture;
    this.origHas = proto.hasPointerCapture;
    const origSet = this.origSet;
    const origRelease = this.origRelease;
    const origHas = this.origHas;
    proto.setPointerCapture = function (this: Element, id: number) {
      if (self.dragSource && id === HAND_POINTER_ID) {
        self.capture = { el: this, id };
        try {
          origSet.call(this, id);
        } catch {
          /* emulated */
        }
        return;
      }
      return origSet.call(this, id);
    };
    proto.releasePointerCapture = function (this: Element, id: number) {
      if (self.capture && self.capture.el === this && id === HAND_POINTER_ID) self.capture = null;
      try {
        return origRelease.call(this, id);
      } catch {
        return undefined;
      }
    };
    proto.hasPointerCapture = function (this: Element, id: number) {
      if (self.capture && self.capture.el === this && id === HAND_POINTER_ID) return true;
      return origHas.call(this, id);
    };
  }

  detach(): void {
    if (this.dragSource || this.dnd) this.dragEnd(this.lastPoint ?? { x: 0, y: 0 }, true);
    this.setHover(null, { x: 0, y: 0 });
    if (this.origSet) {
      Element.prototype.setPointerCapture = this.origSet;
      Element.prototype.releasePointerCapture = this.origRelease!;
      Element.prototype.hasPointerCapture = this.origHas!;
      this.origSet = this.origRelease = this.origHas = null;
    }
  }

  private lastPoint: Point | null = null;

  private hit(p: Point): { el: Element | null; x: number; y: number; win: Window } {
    const h = deepElementAt(p.x, p.y);
    if (h.el && this.ignore(h.el)) return { ...h, el: null };
    return h;
  }

  private pointerInit(x: number, y: number, win: Window, button: number, buttons: number): PointerEventInit {
    return {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX: x,
      clientY: y,
      screenX: x + (win.screenX ?? 0),
      screenY: y + (win.screenY ?? 0),
      button,
      buttons,
      pointerId: HAND_POINTER_ID,
      pointerType: "mouse",
      isPrimary: true,
      width: 1,
      height: 1,
      pressure: buttons ? 0.5 : 0,
      view: win,
    };
  }

  private fire(el: Element, type: string, init: PointerEventInit, win: Window): boolean {
    const W = win as unknown as typeof globalThis;
    let ev: Event;
    if (type.startsWith("pointer")) ev = new W.PointerEvent(type, init);
    else if (type === "wheel") ev = new W.WheelEvent(type, init as WheelEventInit);
    else ev = new W.MouseEvent(type, init);
    return el.dispatchEvent(ev);
  }

  private setHover(next: Element | null, p: Point, win: Window = window): void {
    const prev = this.hoverEl;
    if (prev === next) return;
    const init = this.pointerInit(p.x, p.y, win, 0, 0);
    const prevChain = composedChain(prev);
    const nextChain = composedChain(next);
    if (prev && prev.isConnected) {
      this.fire(prev, "pointerout", { ...init, relatedTarget: next } as PointerEventInit, win);
      this.fire(prev, "mouseout", { ...init, relatedTarget: next } as PointerEventInit, win);
      for (const el of prevChain) if (!nextChain.includes(el)) {
        this.fire(el, "pointerleave", { ...init, bubbles: false }, win);
        this.fire(el, "mouseleave", { ...init, bubbles: false }, win);
      }
    }
    if (next) {
      this.fire(next, "pointerover", { ...init, relatedTarget: prev } as PointerEventInit, win);
      this.fire(next, "mouseover", { ...init, relatedTarget: prev } as PointerEventInit, win);
      for (const el of [...nextChain].reverse()) if (!prevChain.includes(el)) {
        this.fire(el, "pointerenter", { ...init, bubbles: false }, win);
        this.fire(el, "mouseenter", { ...init, bubbles: false }, win);
      }
    }
    this.hoverEl = next;
  }

  move(p: Point): void {
    this.lastPoint = p;
    const h = this.hit(p);
    this.setHover(h.el, { x: h.x, y: h.y }, h.win);
    if (!h.el) return;
    const init = this.pointerInit(h.x, h.y, h.win, -1, 0);
    this.fire(h.el, "pointermove", init, h.win);
    this.fire(h.el, "mousemove", { ...init, button: 0 }, h.win);
  }

  private guard(el: Element | null): BridgeResult | null {
    const v = judgeElement(el);
    return v.blocked ? { ok: false, blocked: v, target: describe(el) } : null;
  }

  snap(p: Point, radius: number): Point {
    try {
      return snapToClickable(p, radius);
    } catch {
      return p;
    }
  }

  target(p: Point, radius: number): { x: number; y: number; w: number; h: number } | null {
    try {
      return snapTarget(p, radius).rect;
    } catch {
      return null;
    }
  }

  click(p: Point, count: 1 | 2): BridgeResult {
    const h = this.hit(p);
    if (!h.el) return { ok: false, note: "Nothing under the cursor" };
    const blocked = this.guard(h.el);
    if (blocked) return blocked;
    const el = h.el;
    const down = this.pointerInit(h.x, h.y, h.win, 0, 1);
    const up = this.pointerInit(h.x, h.y, h.win, 0, 0);
    this.setHover(el, { x: h.x, y: h.y }, h.win);
    const pd = this.fire(el, "pointerdown", down, h.win);
    if (pd) this.fire(el, "mousedown", { ...down, detail: count } as PointerEventInit, h.win);
    const focusable = composedClosest(el, FOCUSABLE) as HTMLElement | null;
    try {
      focusable?.focus({ preventScroll: true });
    } catch {
      /* not focusable */
    }
    this.fire(el, "pointerup", up, h.win);
    if (pd) this.fire(el, "mouseup", { ...up, detail: count } as PointerEventInit, h.win);
    // Synthetic click events DO run activation behaviour (links, checkboxes, labels, submit).
    this.fire(el, "click", { ...up, detail: count } as PointerEventInit, h.win);
    if (count === 2) this.fire(el, "dblclick", { ...up, detail: 2 } as PointerEventInit, h.win);
    const sel = composedClosest(el, "select") as HTMLSelectElement | null;
    if (sel) {
      try {
        sel.showPicker?.();
      } catch {
        return { ok: true, target: describe(el), note: "Dropdown focused — move with the arrow keys" };
      }
    }
    return { ok: true, target: describe(el) };
  }

  rightClick(p: Point): BridgeResult {
    const h = this.hit(p);
    if (!h.el) return { ok: false, note: "Nothing under the cursor" };
    const down = this.pointerInit(h.x, h.y, h.win, 2, 2);
    const up = this.pointerInit(h.x, h.y, h.win, 2, 0);
    this.fire(h.el, "pointerdown", down, h.win);
    this.fire(h.el, "mousedown", down, h.win);
    this.fire(h.el, "pointerup", up, h.win);
    this.fire(h.el, "mouseup", up, h.win);
    this.fire(h.el, "contextmenu", up, h.win);
    return { ok: true, target: describe(h.el) };
  }

  dragStart(p: Point): BridgeResult {
    const h = this.hit(p);
    if (!h.el) return { ok: false, note: "Nothing under the cursor" };
    const blocked = this.guard(h.el);
    if (blocked) return blocked;
    this.lastPoint = p;
    // Native range inputs ignore synthetic pointers: drive their value directly.
    const range = composedClosest(h.el, "input[type=range]") as HTMLInputElement | null;
    if (range) {
      this.range = range;
      this.setRange(p);
      return { ok: true, target: describe(range) };
    }
    // HTML5 drag-and-drop (draggable=true) needs DragEvents, not pointer events.
    const draggable = composedClosest(h.el, "[draggable=true]");
    if (draggable && typeof DataTransfer !== "undefined") {
      const dt = new DataTransfer();
      const ok = draggable.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, composed: true, clientX: h.x, clientY: h.y, dataTransfer: dt }));
      if (ok) {
        this.dnd = { source: draggable, dt, over: null, accepted: false };
        this.dragSource = draggable;
        return { ok: true, target: describe(draggable) };
      }
    }
    // Set before pointerdown: the setPointerCapture shim checks it.
    this.dragSource = h.el;
    const down = this.pointerInit(h.x, h.y, h.win, 0, 1);
    this.setHover(h.el, { x: h.x, y: h.y }, h.win);
    const pd = this.fire(h.el, "pointerdown", down, h.win);
    if (pd) this.fire(h.el, "mousedown", down, h.win);
    return { ok: true, target: describe(h.el) };
  }

  private setRange(p: Point): void {
    const r = this.range!;
    const rect = r.getBoundingClientRect();
    const min = Number(r.min || 0);
    const max = Number(r.max || 100);
    const step = Number(r.step || 1) || 1;
    const f = Math.min(1, Math.max(0, (p.x - rect.left) / Math.max(1, rect.width)));
    const v = Math.round((min + f * (max - min)) / step) * step;
    if (String(v) !== r.value) {
      r.value = String(v);
      r.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    }
  }

  dragMove(p: Point): void {
    this.lastPoint = p;
    if (this.range) {
      this.setRange(p);
      return;
    }
    if (this.dnd) {
      const h = this.hit(p);
      const d = this.dnd;
      const init = { bubbles: true, cancelable: true, composed: true, clientX: h.x, clientY: h.y, dataTransfer: d.dt };
      if (h.el !== d.over) {
        d.over?.dispatchEvent(new DragEvent("dragleave", init));
        h.el?.dispatchEvent(new DragEvent("dragenter", init));
        d.over = h.el;
      }
      d.source.dispatchEvent(new DragEvent("drag", init));
      // A drop target accepts by calling preventDefault() on dragover.
      d.accepted = h.el ? !h.el.dispatchEvent(new DragEvent("dragover", init)) : false;
      return;
    }
    if (!this.dragSource) return;
    const h = this.hit(p);
    const target = this.capture?.el ?? h.el ?? this.dragSource;
    const init = this.pointerInit(h.x, h.y, h.win, -1, 1);
    if (!this.capture) this.setHover(h.el, { x: h.x, y: h.y }, h.win);
    this.fire(target, "pointermove", init, h.win);
    this.fire(target, "mousemove", { ...init, button: 0 }, h.win);
  }

  dragEnd(p: Point, cancelled: boolean): void {
    if (this.range) {
      if (!cancelled) this.range.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
      this.range = null;
      return;
    }
    if (this.dnd) {
      const d = this.dnd;
      const h = this.hit(p);
      const init = { bubbles: true, cancelable: true, composed: true, clientX: h.x, clientY: h.y, dataTransfer: d.dt };
      if (!cancelled && d.accepted && d.over) d.over.dispatchEvent(new DragEvent("drop", init));
      else d.over?.dispatchEvent(new DragEvent("dragleave", init));
      d.source.dispatchEvent(new DragEvent("dragend", init));
      this.dnd = null;
      this.dragSource = null;
      return;
    }
    if (!this.dragSource) return;
    const h = this.hit(p);
    const target = this.capture?.el ?? h.el ?? this.dragSource;
    const up = this.pointerInit(h.x, h.y, h.win, 0, 0);
    this.fire(target, cancelled ? "pointercancel" : "pointerup", up, h.win);
    this.fire(target, "mouseup", up, h.win);
    if (this.capture) {
      this.fire(this.capture.el, "lostpointercapture", up, h.win);
      this.capture = null;
    }
    this.dragSource = null;
  }

  scroll(p: Point, dx: number, dy: number): BridgeResult {
    const h = this.hit(p);
    const el = h.el ?? document.scrollingElement ?? document.documentElement;
    const wheel = { ...this.pointerInit(h.x, h.y, h.win, 0, 0), deltaX: dx, deltaY: dy, deltaMode: 0 } as WheelEventInit;
    // Let the page handle the wheel itself first (maps, canvases, custom scrollers).
    if (!el.dispatchEvent(new WheelEvent("wheel", wheel))) return { ok: true, target: describe(el) };
    for (let c: Element | null = el; c; c = composedParent(c)) {
      if (canScroll(c, dx, dy)) {
        c.scrollBy({ left: dx, top: dy, behavior: "instant" as ScrollBehavior });
        return { ok: true, target: describe(c) };
      }
    }
    const root = document.scrollingElement;
    if (root && canScroll(root, dx, dy)) {
      root.scrollBy({ left: dx, top: dy, behavior: "instant" as ScrollBehavior });
      return { ok: true, target: "page" };
    }
    return { ok: false, note: "Nothing to scroll here" };
  }

  zoom(p: Point, factor: number): BridgeResult {
    const h = this.hit(p);
    if (!h.el) return { ok: false, note: "Nothing to zoom here" };
    // Browsers report trackpad pinch as ctrl+wheel; maps, charts and 3D views handle it.
    const deltaY = -Math.log(factor) * 100;
    const wheel = { ...this.pointerInit(h.x, h.y, h.win, 0, 0), deltaY, deltaMode: 0, ctrlKey: true } as WheelEventInit;
    const handled = !h.el.dispatchEvent(new WheelEvent("wheel", wheel));
    return handled ? { ok: true, target: describe(h.el) } : { ok: false, note: "Nothing to zoom here" };
  }

  back(): void {
    history.back();
  }

  forward(): void {
    history.forward();
  }
}
