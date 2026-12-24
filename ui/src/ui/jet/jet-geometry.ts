/**
 * Jet geometry — pure functions (unit tested): where Jet lands beside a
 * target without covering it, where its bubble goes, the curved flight path
 * and the bank angle along it, and the idle dock spot.
 */

export type Rect = { left: number; top: number; width: number; height: number };
export type Pt = { x: number; y: number };
export type Side = "right" | "left" | "bottom" | "top" | "inside";
export type Viewport = { width: number; height: number };

export const MOBILE_BP = 640;
export const JET_SIZE = { desktop: 86, mobile: 56 } as const;
const MARGIN = 8;

export const right = (r: Rect) => r.left + r.width;
export const bottom = (r: Rect) => r.top + r.height;

export function inflate(r: Rect, by: number): Rect {
  return { left: r.left - by, top: r.top - by, width: r.width + by * 2, height: r.height + by * 2 };
}

export function intersects(a: Rect, b: Rect): boolean {
  return a.left < right(b) && right(a) > b.left && a.top < bottom(b) && bottom(a) > b.top;
}

export function overlapArea(a: Rect, b: Rect): number {
  const w = Math.min(right(a), right(b)) - Math.max(a.left, b.left);
  const h = Math.min(bottom(a), bottom(b)) - Math.max(a.top, b.top);
  return w > 0 && h > 0 ? w * h : 0;
}

export function union(a: Rect, b: Rect): Rect {
  const l = Math.min(a.left, b.left);
  const t = Math.min(a.top, b.top);
  return { left: l, top: t, width: Math.max(right(a), right(b)) - l, height: Math.max(bottom(a), bottom(b)) - t };
}

function clamp(v: number, lo: number, hi: number): number {
  return hi < lo ? lo : Math.max(lo, Math.min(hi, v));
}

export function isMobile(vp: Viewport): boolean {
  return vp.width <= MOBILE_BP;
}

export function jetSize(vp: Viewport): number {
  return isMobile(vp) ? JET_SIZE.mobile : JET_SIZE.desktop;
}

/**
 * Place a `w × h` box beside `target`: tries right, left, below, above (gap
 * away from the padded target), clamps into the viewport, and keeps the
 * candidate that overlaps the target + `avoid` rects the least (0 = clean).
 * The result NEVER sits on the target when any clean side exists.
 */
export function placeBeside(
  target: Rect,
  size: { w: number; h: number },
  vp: Viewport,
  opts: { gap?: number; avoid?: Rect[]; prefer?: Side[] } = {},
): { left: number; top: number; side: Side; overlap: number } {
  const gap = opts.gap ?? 14;
  const pad = inflate(target, 6);
  const { w, h } = size;
  const cy = target.top + target.height / 2 - h / 2;
  const cx = target.left + target.width / 2 - w / 2;
  const fit = (left: number, top: number) => ({
    left: clamp(left, MARGIN, vp.width - w - MARGIN),
    top: clamp(top, MARGIN, vp.height - h - MARGIN),
  });
  const cands: Record<Exclude<Side, "inside">, { left: number; top: number }> = {
    right: fit(right(pad) + gap, cy),
    left: fit(pad.left - gap - w, cy),
    bottom: fit(cx, bottom(pad) + gap),
    top: fit(cx, pad.top - gap - h),
  };
  const order: Exclude<Side, "inside">[] = (opts.prefer?.filter((s) => s !== "inside") as Exclude<Side, "inside">[] | undefined)?.length
    ? [...new Set([...(opts.prefer as Exclude<Side, "inside">[]), "right", "left", "bottom", "top"])] as Exclude<Side, "inside">[]
    : ["right", "left", "bottom", "top"];
  // Fallbacks when every side is crowded: above/below, aligned to either end of the target.
  const extra: { side: Side; left: number; top: number }[] = [
    { side: "top", ...fit(right(pad) - w, pad.top - gap - h) },
    { side: "top", ...fit(pad.left, pad.top - gap - h) },
    { side: "bottom", ...fit(right(pad) - w, bottom(pad) + gap) },
    { side: "bottom", ...fit(pad.left, bottom(pad) + gap) },
  ];
  // Crowded rows (e.g. [Start][Do it] button pairs): slide along the row past the
  // neighbouring controls instead of sitting on one of them.
  const slide = (dir: -1 | 1) => {
    let left = dir < 0 ? pad.left - gap - w : right(pad) + gap;
    for (let i = 0; i < 6; i++) {
      const box = { left, top: cy, width: w, height: h };
      const hit = (opts.avoid ?? []).find((b) => overlapArea(box, b) > 0);
      if (!hit) break;
      left = dir < 0 ? hit.left - gap - w : right(hit) + gap;
    }
    return { side: (dir < 0 ? "left" : "right") as Side, ...fit(left, cy) };
  };
  if (opts.avoid?.length) extra.push(slide(-1), slide(1));
  const all = [...order.map((side) => ({ side: side as Side, ...cands[side] })), ...extra];
  const blockers = [pad, ...(opts.avoid ?? [])];
  let best: { left: number; top: number; side: Side; overlap: number } | null = null;
  for (const c of all) {
    const box = { left: c.left, top: c.top, width: w, height: h };
    const overlap = blockers.reduce((sum, b) => sum + overlapArea(box, b) * (b === pad ? 4 : 1), 0);
    if (!best || overlap < best.overlap) best = { left: c.left, top: c.top, side: c.side, overlap };
    if (overlap === 0) break;
  }
  return best!;
}

/** Where Jet itself lands next to a target (top-left of its box). */
export function landingSpot(target: Rect, vp: Viewport, avoid: Rect[] = []): { left: number; top: number; side: Side } {
  const s = jetSize(vp);
  // A whole page/panel: there is no "beside" — hover just inside its top-right corner.
  const visW = Math.min(right(target), vp.width) - Math.max(target.left, 0);
  const visH = Math.min(bottom(target), vp.height) - Math.max(target.top, 0);
  if (visW > vp.width * 0.55 && visH > vp.height * 0.5) {
    return {
      left: clamp(Math.min(right(target), vp.width) - s - 24, MARGIN, vp.width - s - MARGIN),
      top: clamp(Math.max(target.top, 0) + 24, MARGIN, vp.height - s - MARGIN),
      side: "inside",
    };
  }
  const r = placeBeside(target, { w: s, h: s }, vp, { gap: isMobile(vp) ? 8 : 12, avoid });
  return { left: r.left, top: r.top, side: r.side };
}

/** Idle dock: bottom-right corner (above phone tab bars / the chat composer on mobile). */
export function dockSpot(vp: Viewport): Pt {
  const s = jetSize(vp);
  // Phones: clear of bottom tab bars, toasts and the chat composer.
  return isMobile(vp) ? { x: vp.width - s - 10, y: vp.height - s - 150 } : { x: vp.width - s - 28, y: vp.height - s - 110 };
}

/**
 * Bubble placement: desktop → beside Jet (not on the target); phones → a
 * sheet pinned to the opposite half of the screen from the target.
 */
export function bubbleSpot(
  jet: Rect,
  target: Rect | null,
  size: { w: number; h: number },
  vp: Viewport,
  /** Space taken at the bottom by a mobile tab bar — the sheet sits above it. */
  bottomInset = 0,
): { left: number; top: number; side: Side; sheet: boolean } {
  if (isMobile(vp)) {
    // Sheet sits at the bottom (Jet perches on it) unless the target is down there.
    const low = target ? target.top + target.height / 2 > vp.height * 0.5 : false;
    const w = Math.min(size.w, vp.width - 16);
    return { left: (vp.width - w) / 2, top: low ? 12 : Math.max(12, vp.height - bottomInset - size.h - 12), side: low ? "top" : "bottom", sheet: true };
  }
  const prefer: Side[] = jet.left + jet.width / 2 > vp.width / 2 ? ["left", "top", "bottom", "right"] : ["right", "top", "bottom", "left"];
  const r = placeBeside(jet, size, vp, { gap: 10, avoid: target ? [inflate(target, 6)] : [], prefer });
  return { left: r.left, top: r.top, side: r.side, sheet: false };
}

// ── flight ──────────────────────────────────────────────────────────────────

export type FlightPath = { p0: Pt; c: Pt; p1: Pt; dist: number };

/** Curved (quadratic Bézier) path that arcs up and to the side — never a straight line. */
export function flightPath(p0: Pt, p1: Pt): FlightPath {
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const dist = Math.hypot(dx, dy);
  const mid = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 };
  if (dist < 1) return { p0, c: mid, p1, dist };
  // Perpendicular, oriented so the arc bulges upward (screen y up = negative).
  let nx = -dy / dist;
  let ny = dx / dist;
  if (ny > 0) {
    nx = -nx;
    ny = -ny;
  }
  const lift = Math.min(220, Math.max(40, dist * 0.35));
  return { p0, c: { x: mid.x + nx * lift, y: mid.y + ny * lift }, p1, dist };
}

/** Flight time scales with distance (snappy short hops, never sluggish). */
export function flightDuration(dist: number): number {
  return Math.round(Math.min(1500, Math.max(520, 420 + dist * 0.9)));
}

export function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function bez(a: number, c: number, b: number, t: number): number {
  const u = 1 - t;
  return u * u * a + 2 * u * t * c + t * t * b;
}

function bezD(a: number, c: number, b: number, t: number): number {
  return 2 * (1 - t) * (c - a) + 2 * t * (b - c);
}

/**
 * Point on the path at progress `t` (0..1, eased), with the bank angle
 * (degrees, banks INTO the turn, ±28 max) and the thrust level (boost on
 * take-off, ease on landing).
 */
export function flightPoint(p: FlightPath, t: number): Pt & { bank: number; thrust: number; heading: number } {
  const tt = clamp(t, 0, 1);
  const e = easeInOutCubic(tt);
  const x = bez(p.p0.x, p.c.x, p.p1.x, e);
  const y = bez(p.p0.y, p.c.y, p.p1.y, e);
  const vx = bezD(p.p0.x, p.c.x, p.p1.x, e);
  const vy = bezD(p.p0.y, p.c.y, p.p1.y, e);
  const speed = Math.hypot(vx, vy) || 1;
  // Curvature sign: cross product of velocity and acceleration.
  const ax = 2 * (p.p1.x - 2 * p.c.x + p.p0.x);
  const ay = 2 * (p.p1.y - 2 * p.c.y + p.p0.y);
  const turn = (vx * ay - vy * ax) / (speed * speed);
  const lean = (vx / speed) * 18 + turn * 10;
  const bank = clamp(lean * Math.sin(Math.PI * tt), -28, 28);
  const thrust = tt < 0.18 ? 1 : tt > 0.85 ? 0.35 + (1 - tt) * 2 : 0.7;
  return { x, y, bank, thrust: clamp(thrust, 0, 1), heading: Math.atan2(vy, vx) };
}

/** Smoothly chase a moving landing spot (scroll / resize follow). */
export function follow(cur: Pt, want: Pt, k = 0.25): Pt {
  const dx = want.x - cur.x;
  const dy = want.y - cur.y;
  if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return want;
  return { x: cur.x + dx * k, y: cur.y + dy * k };
}

/** Is a target rect usable (on screen, not collapsed)? */
export function onScreen(r: Rect | null | undefined, vp: Viewport): r is Rect {
  return !!r && r.width >= 2 && r.height >= 2 && bottom(r) > 0 && right(r) > 0 && r.top < vp.height && r.left < vp.width;
}
