/**
 * Skydive dock math for the desktop orb (pure — no Electron imports, unit-tested).
 *
 * When the agent acts on a screen region the orb glides next to it:
 *   - on the display that holds the target (multi-monitor aware)
 *   - beside it (right, left, below, above — first that fits), never covering it
 *   - fully inside that display's work area (taskbar / dock excluded)
 * and the ring is drawn on that display in display-local coordinates.
 */

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DisplayLite {
  id: number;
  bounds: Rect;
  workArea: Rect;
}

export type DockSide = "right" | "left" | "below" | "above" | "corner";

export interface DockResult {
  x: number;
  y: number;
  side: DockSide;
  displayId: number;
}

export const DOCK_GAP = 18;
/** Room kept around the target so the ring's glow is never under the orb. */
export const TARGET_PAD = 10;

export function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

export function inflate(r: Rect, by: number): Rect {
  return { x: r.x - by, y: r.y - by, width: r.width + by * 2, height: r.height + by * 2 };
}

/** Move `size` at (x,y) fully inside `area` (top-left wins if it cannot fit). */
export function clampInto(x: number, y: number, w: number, h: number, area: Rect): { x: number; y: number } {
  const cx = Math.min(Math.max(x, area.x), area.x + Math.max(0, area.width - w));
  const cy = Math.min(Math.max(y, area.y), area.y + Math.max(0, area.height - h));
  return { x: Math.round(cx), y: Math.round(cy) };
}

function area(r: Rect): number {
  return Math.max(0, r.width) * Math.max(0, r.height);
}

function overlapArea(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/** The display that holds most of `r` (ties / none: nearest to its centre). */
export function displayForRect(r: Rect, displays: DisplayLite[]): DisplayLite {
  if (!displays.length) throw new Error("no displays");
  let best = displays[0];
  let bestOverlap = -1;
  for (const d of displays) {
    const o = overlapArea(r, d.bounds);
    if (o > bestOverlap) {
      best = d;
      bestOverlap = o;
    }
  }
  if (bestOverlap > 0) return best;
  const cx = r.x + r.width / 2;
  const cy = r.y + r.height / 2;
  let nearest = displays[0];
  let nd = Infinity;
  for (const d of displays) {
    const dx = Math.max(d.bounds.x - cx, 0, cx - (d.bounds.x + d.bounds.width));
    const dy = Math.max(d.bounds.y - cy, 0, cy - (d.bounds.y + d.bounds.height));
    const dist = dx * dx + dy * dy;
    if (dist < nd) {
      nd = dist;
      nearest = d;
    }
  }
  return nearest;
}

/**
 * Where the orb (w×h) docks for `target`. Tries the four sides (vertically /
 * horizontally centred on the target, then clamped to the work area) and
 * takes the first that does not touch the padded target; otherwise the
 * work-area corner farthest from it.
 */
export function dockPlacement(opts: { target: Rect; orb: { width: number; height: number }; displays: DisplayLite[]; gap?: number }): DockResult {
  const { target, orb } = opts;
  const gap = opts.gap ?? DOCK_GAP;
  const d = displayForRect(target, opts.displays);
  const wa = d.workArea;
  const keepOut = inflate(target, TARGET_PAD);
  const midY = target.y + target.height / 2 - orb.height / 2;
  const midX = target.x + target.width / 2 - orb.width / 2;
  const tries: Array<{ side: DockSide; x: number; y: number }> = [
    { side: "right", x: target.x + target.width + gap, y: midY },
    { side: "left", x: target.x - gap - orb.width, y: midY },
    { side: "below", x: midX, y: target.y + target.height + gap },
    { side: "above", x: midX, y: target.y - gap - orb.height },
  ];
  for (const t of tries) {
    const p = clampInto(t.x, t.y, orb.width, orb.height, wa);
    // A side "fits" only if clamping did not slide the orb onto the target.
    if (!intersects({ x: p.x, y: p.y, width: orb.width, height: orb.height }, keepOut)) return { ...p, side: t.side, displayId: d.id };
  }
  // Target fills the display: the corner that covers the least of it.
  const corners = [
    { x: wa.x, y: wa.y },
    { x: wa.x + wa.width - orb.width, y: wa.y },
    { x: wa.x, y: wa.y + wa.height - orb.height },
    { x: wa.x + wa.width - orb.width, y: wa.y + wa.height - orb.height },
  ].map((c) => clampInto(c.x, c.y, orb.width, orb.height, wa));
  let best = corners[0];
  let bestCover = Infinity;
  for (const c of corners) {
    const cover = overlapArea({ x: c.x, y: c.y, width: orb.width, height: orb.height }, keepOut);
    if (cover < bestCover) {
      bestCover = cover;
      best = c;
    }
  }
  return { ...best, side: "corner", displayId: d.id };
}

/** Target in the display's local coordinates, clipped to it (for the ring window). */
export function ringRectOnDisplay(target: Rect, display: DisplayLite): Rect | null {
  const b = display.bounds;
  const x0 = Math.max(target.x, b.x);
  const y0 = Math.max(target.y, b.y);
  const x1 = Math.min(target.x + target.width, b.x + b.width);
  const y1 = Math.min(target.y + target.height, b.y + b.height);
  if (x1 <= x0 || y1 <= y0) return null;
  return { x: x0 - b.x, y: y0 - b.y, width: x1 - x0, height: y1 - y0 };
}

/** easeOutCubic: fast start, soft landing. */
export function easeOutCubic(t: number): number {
  const c = Math.min(1, Math.max(0, t));
  return 1 - (1 - c) ** 3;
}

/** Position of a glide at time `t` ms of `duration` ms (rounded to whole px). */
export function glideAt(from: { x: number; y: number }, to: { x: number; y: number }, t: number, duration: number): { x: number; y: number } {
  const k = duration <= 0 ? 1 : easeOutCubic(t / duration);
  return { x: Math.round(from.x + (to.x - from.x) * k), y: Math.round(from.y + (to.y - from.y) * k) };
}

/** Glide length grows a little with distance (220–420 ms). */
export function glideDuration(from: { x: number; y: number }, to: { x: number; y: number }): number {
  const dist = Math.hypot(to.x - from.x, to.y - from.y);
  return Math.round(Math.min(420, 220 + dist * 0.12));
}

/** Validates a rect from the page (untrusted IPC). */
export function sanitizeRect(v: unknown): Rect | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const n = (k: string) => (typeof o[k] === "number" && Number.isFinite(o[k]) ? (o[k] as number) : NaN);
  const r = { x: n("x"), y: n("y"), width: n("width"), height: n("height") };
  if ([r.x, r.y, r.width, r.height].some((x) => Number.isNaN(x)) || r.width <= 0 || r.height <= 0) return null;
  if (Math.abs(r.x) > 1e5 || Math.abs(r.y) > 1e5 || r.width > 1e5 || r.height > 1e5) return null;
  return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
}

export { area as rectArea };
