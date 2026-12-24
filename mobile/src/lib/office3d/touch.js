/**
 * Touch rules of the 3D office. Pure (no React Native), unit-tested.
 *
 *   stickVector / stickBase   the floating joystick (also run as worklets, so
 *                             the knob follows the thumb on the UI thread)
 *   createLookRouter          every finger that is not on the joystick:
 *     orbit   one finger turns, flick coasts, two fingers zoom + pan,
 *             tap selects, double tap zooms to what is there
 *     walk    one finger looks around, tap walks / interacts
 */

export const STICK_RADIUS = 54;
export const STICK_DEAD = 0.14;
/** Pushing the knob past this much of its travel runs. */
export const RUN_AT = 0.93;

/**
 * Thumb offset (pt) → { x, y } in −1..1 (dead zone removed), knob offset and run.
 *
 * A worklet must never use an outer name in a DEFAULT PARAMETER: on the UI
 * thread outer names are unpacked in the first line of the body, after the
 * defaults are evaluated. `radius = STICK_RADIUS` threw "STICK_RADIUS doesn't
 * exist" there and closed the whole iPhone app on the first joystick move.
 */
export function stickVector(dx, dy, r) {
  'worklet';
  const radius = r === undefined ? STICK_RADIUS : r;
  const d = Math.sqrt(dx * dx + dy * dy);
  const k = d > radius ? radius / d : 1;
  const kx = dx * k;
  const ky = dy * k;
  const m = Math.min(1, d / radius);
  if (m < STICK_DEAD) return { x: 0, y: 0, kx, ky, run: false };
  // Remap so movement starts at zero right outside the dead zone.
  const out = (m - STICK_DEAD) / (1 - STICK_DEAD);
  return { x: (dx / d) * out, y: (dy / d) * out, kx, ky, run: d > radius * (1 + (1 - RUN_AT)) };
}

/**
 * Is (x, y) a joystick touch? The zone is the lower left: 46% of the width in
 * landscape, 55% in portrait, and only the bottom part of the screen.
 */
export function inStickZone(x, y, w, h) {
  'worklet';
  return w > h ? x < w * 0.46 && y > h * 0.3 : x < w * 0.55 && y > h * 0.55;
}

/** Where the base appears for a touch: under the thumb, kept fully on screen. */
export function stickBase(x, y, w, h, pad) {
  'worklet';
  const r = STICK_RADIUS + 6;
  return {
    x: Math.max((pad?.left || 0) + r, Math.min(w - r, x)),
    y: Math.max((pad?.top || 0) + r, Math.min(h - (pad?.bottom || 0) - r, y)),
  };
}

export const TAP_SLOP = 10;
export const TAP_MS = 350;
export const DOUBLE_MS = 280;
export const DOUBLE_SLOP = 32;

/**
 * target: { mode(), size(), orbitBy, lookBy, zoomBy, panBy, fling, grab, tap(x, y), doubleTap(x, y) }
 */
export function createLookRouter(target, { now = () => Date.now() } = {}) {
  const pts = new Map(); // id → { x, y }
  let start = null; // { x, y, t }
  let moved = false;
  let multi = false;
  let vel = { x: 0, y: 0, t: 0 };
  let lastTap = null;

  const pair = () => {
    const [a, b] = [...pts.values()];
    return { d: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  };

  return {
    get fingers() { return pts.size; },
    down(id, x, y) {
      if (!pts.size) {
        start = { x, y, t: now() };
        moved = false;
        multi = false;
        vel = { x: 0, y: 0, t: start.t };
        target.grab();
      } else multi = true;
      if (pts.size < 2) pts.set(id, { x, y });
    },
    move(id, x, y) {
      const p = pts.get(id);
      if (!p) return;
      if (pts.size === 2) {
        const a = pair();
        p.x = x;
        p.y = y;
        if (target.mode() === 'walk') return;
        const b = pair();
        if (a.d > 8 && b.d > 8) target.zoomBy(b.d / a.d);
        target.panBy(b.x - a.x, b.y - a.y, target.size().h);
        return;
      }
      const dx = x - p.x;
      const dy = y - p.y;
      if (!moved) {
        // The first few points decide tap or drag; swallow them so nothing jumps.
        if (Math.hypot(x - start.x, y - start.y) < TAP_SLOP) return;
        moved = true;
        p.x = x;
        p.y = y;
        return;
      }
      p.x = x;
      p.y = y;
      const t = now();
      const dt = Math.max(1, t - vel.t);
      const k = Math.min(1, dt / 40);
      vel = { x: vel.x + ((dx / dt) * 1000 - vel.x) * k, y: vel.y + ((dy / dt) * 1000 - vel.y) * k, t };
      if (target.mode() === 'walk') target.lookBy(dx, dy);
      else target.orbitBy(dx, dy);
    },
    up(id, x, y) {
      if (!pts.delete(id)) return;
      if (pts.size) {
        moved = true; // the finger left over must not become a tap
        return;
      }
      const t = now();
      if (!moved && !multi && t - start.t < TAP_MS) {
        const dbl = lastTap && t - lastTap.t < DOUBLE_MS && Math.hypot(x - lastTap.x, y - lastTap.y) < DOUBLE_SLOP;
        lastTap = dbl ? null : { x, y, t };
        if (dbl) target.doubleTap(x, y);
        else target.tap(x, y);
      } else if (moved && !multi && t - vel.t < 60) target.fling(vel.x, vel.y);
    },
    cancel() {
      pts.clear();
    },
  };
}
