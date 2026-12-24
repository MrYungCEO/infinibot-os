/**
 * Office 3D agent picking — pure screen-space maths (no three.js / DOM), unit-tested.
 *
 * The old picker raycast a 0.55 m sphere per avatar: tiny at overview zoom,
 * missed by a few pixels, and a moving avatar had walked out of it by the
 * time the pointer came up. This picker works in screen pixels instead:
 *
 *   - every agent is a projected CAPSULE (feet → head) whose radius is the
 *     larger of its projected world radius and a minimum touch target
 *     (44 px diameter on mouse, 56 px on touch), so far agents stay clickable;
 *   - the agent's name tag, status pill and speech bubble rects also select it;
 *   - candidates are scored by normalised distance (inside the hit volume)
 *     with a small depth tie-break, so through walls / glass the agent nearest
 *     the cursor wins, and among overlapping agents the nearer one;
 *   - callers pass BOTH the positions sampled at pointer-down and pointer-up,
 *     so an agent walking across the cursor during the click still counts.
 */

export interface Pt {
  x: number;
  y: number;
}

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface PickTarget {
  id: string;
  /** Screen position of the feet (CSS px, container space). */
  foot: Pt;
  /** Screen position of the head / tag anchor. */
  head: Pt;
  /** Camera distance in metres (tie-break: nearer wins). */
  depth: number;
  /** Projected body radius in px (≈0.45 m at this depth). */
  radiusPx: number;
  /** Name tag / status pill rects (only the visible ones) — direct hits. */
  rects?: Rect[];
  /**
   * Speech bubble rects. A bubble floats above the head and can overlap a
   * neighbour's body (it takes no pointer events), so it only wins over a
   * near-miss, never over a body hit inside another agent's radius.
   */
  bubbleRects?: Rect[];
  /**
   * Where the name tag sits even while it is hidden for a frame (crowding /
   * edge rules): a click where the user SAW the label still selects the
   * agent, ranked below direct body / visible-label hits.
   */
  softRects?: Rect[];
  /** Behind the camera / off-screen → never picked. */
  hidden?: boolean;
}

export interface PickOptions {
  /** "touch" widens the minimum target and the tolerance. */
  pointerType?: string;
  /** Extra tolerance beyond the hit volume (px) for near misses. */
  tolerance?: number;
}

/** Minimum on-screen hit target diameter (WCAG / Apple HIG). */
export const MIN_TARGET_PX = 44;
export const MIN_TARGET_TOUCH_PX = 56;

export function minRadius(pointerType?: string): number {
  return (pointerType === "touch" || pointerType === "pen" ? MIN_TARGET_TOUCH_PX : MIN_TARGET_PX) / 2;
}

/** Distance from p to the segment a–b. */
export function distToSegment(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

export function inRect(p: Pt, r: Rect, pad = 0): boolean {
  return p.x >= r.x0 - pad && p.x <= r.x1 + pad && p.y >= r.y0 - pad && p.y <= r.y1 + pad;
}

/**
 * Score one target: 0 = dead centre, 1 = edge of hit volume, up to
 * 1 + tolerance/radius for near misses; null = not hit.
 */
export function scoreTarget(p: Pt, t: PickTarget, opts: PickOptions = {}): number | null {
  if (t.hidden) return null;
  const r = Math.max(t.radiusPx, minRadius(opts.pointerType));
  const tol = opts.tolerance ?? (opts.pointerType === "touch" ? 14 : 8);
  // Labels: a click anywhere on the pill / bubble is a direct hit.
  for (const rect of t.rects ?? []) if (inRect(p, rect, 2)) return 0.05;
  const d = distToSegment(p, t.foot, t.head);
  const body = d <= r + tol ? d / r : null;
  if (body !== null && body <= 1) return body;
  for (const rect of t.bubbleRects ?? []) if (inRect(p, rect, 2)) return 1.02;
  if (body !== null) return body;
  for (const rect of t.softRects ?? []) if (inRect(p, rect, 2)) return 1.4;
  return null;
}

export interface PickHit {
  id: string;
  score: number;
}

/**
 * Best agent under `p`. `frames` are target lists sampled at different
 * moments (pointer-down, pointer-up) — the best score across them counts, so
 * a walking agent is pickable at either position.
 */
export function pickAgent(p: Pt, frames: ReadonlyArray<ReadonlyArray<PickTarget>>, opts: PickOptions = {}): PickHit | null {
  const best = new Map<string, number>();
  for (const list of frames) {
    for (const t of list) {
      const s = scoreTarget(p, t, opts);
      if (s === null) continue;
      // Depth tie-break: ≤0.15, never outweighs a clearly closer cursor hit.
      const ranked = s + Math.min(0.15, Math.max(0, t.depth) * 0.005);
      const prev = best.get(t.id);
      if (prev === undefined || ranked < prev) best.set(t.id, ranked);
    }
  }
  let hit: PickHit | null = null;
  for (const [id, score] of best) if (!hit || score < hit.score) hit = { id, score };
  return hit;
}

/** Walk-mode crosshair: the agent nearest the screen centre within the cone. */
export function crosshairAgent(center: Pt, targets: ReadonlyArray<PickTarget>, maxDepth = 9): string | null {
  const cand = targets.filter((t) => !t.hidden && t.depth <= maxDepth);
  const hit = pickAgent(center, [cand], { tolerance: 28 });
  return hit?.id ?? null;
}

// ── click vs drag ──────────────────────────────────────────────────────────

export interface PressSample {
  x: number;
  y: number;
  t: number;
  pointerType?: string;
}

export const CLICK_MOVE_PX = 6;
export const CLICK_MOVE_TOUCH_PX = 12;
export const CLICK_MAX_MS = 650;
export const CLICK_MAX_TOUCH_MS = 900;

/**
 * True when a press→release is a click/tap, not an orbit drag: it moved less
 * than the threshold (bigger for fingers) and was released quickly enough.
 * `maxTravel` is the furthest the pointer got from the press point, so a drag
 * that returns to its start is still a drag.
 */
export function isClick(down: PressSample, up: PressSample, maxTravel = 0): boolean {
  const touch = down.pointerType === "touch" || down.pointerType === "pen";
  const lim = touch ? CLICK_MOVE_TOUCH_PX : CLICK_MOVE_PX;
  const moved = Math.max(maxTravel, Math.hypot(up.x - down.x, up.y - down.y));
  if (moved > lim) return false;
  return up.t - down.t <= (touch ? CLICK_MAX_TOUCH_MS : CLICK_MAX_MS);
}

// ── keyboard cycling ───────────────────────────────────────────────────────

/** Tab / Shift+Tab through agents (wraps; starts at the first agent). */
export function cycleAgent(ids: readonly string[], current: string | null, dir: 1 | -1): string | null {
  if (!ids.length) return null;
  const i = current ? ids.indexOf(current) : -1;
  if (i < 0) return dir > 0 ? ids[0]! : ids[ids.length - 1]!;
  return ids[(i + dir + ids.length) % ids.length]!;
}
