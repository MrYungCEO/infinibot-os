// camera-control.js — the 2D mesh map's camera, as pure maths.
//
// One plain state object `S` holds the camera (screen = world·k + (x, y)) and
// whatever is moving it: fingers, momentum, a flight or a follow. Every
// function is a worklet that mutates `S`, so useWorldCamera runs all of it on
// the UI thread and the unit tests run the very same code in node.
//
//   touch   the world point under the fingers stays under the fingers. Every
//           time a finger lands or lifts the gesture is re-based on the camera
//           as it is, so going from one finger to two (or back) cannot jump.
//   edges   past the pan / zoom limits the map follows at a falling rate and
//           springs back on release.
//   coast   friction in closed form: same path at 30, 60 or 120 Hz.
//   flight  cubic Hermite in centre + log-zoom that starts at the camera's
//           current speed, so replacing a flight half-way does not stop it.
//   track   critically damped chase of a moving point (follow, auto-director).

export const MODE = { IDLE: 0, TOUCH: 1, COAST: 2, FLY: 3, TRACK: 4 };

/** Finger travel before a one-finger touch becomes a pan. */
export const SLOP_PX = 4;
/** Hold an agent this long before moving to pick it up (drag-to-assign). */
export const PICKUP_MS = 220;
/** A finger that rested this long before lifting has no throw in it. */
const STALE_MS = 60;
const VEL_WINDOW_MS = 90;
const FLING_MIN = 60; // px/s
const FLING_MAX = 5200;
const PAN_FRICTION = 3.0; // 1/s: a throw travels v / 3
const ZOOM_FRICTION = 11;
const ZOOM_FLING_MAX = 4; // log-zoom / s
const EDGE_OMEGA = 13;
const TRACK_OMEGA = 5.5;
const RUBBER = 0.55;
/** Fraction of the view the map's edge may be dragged past the view centre. */
const EDGE_SLACK = 0.3;
/** Follow resumes this long after the last finger lifts. */
export const FOLLOW_RESUME_MS = 2500;

export function createCamera() {
  return {
    ready: false,
    k: 1, x: 0, y: 0,
    w: 0, h: 0, minK: 0.05, maxK: 4,
    bounds: null, // { minX, minY, maxX, maxY } world box
    mode: 0,
    reduce: false,
    // fingers
    fingers: 0, panning: false, moved: false, caught: false, downAt: 0, touchedAt: -1e9,
    down: { x: 0, y: 0 },
    base: { k: 1, shownK: 1, x: 0, y: 0, fx: 0, fy: 0, d: 0 },
    samples: [],
    zoomV: 0, zoomVAt: -1e9, zoomFx: 0, zoomFy: 0,
    // coast (px/s, log-zoom/s about a focal point)
    vx: 0, vy: 0, vz: 0, fx: 0, fy: 0,
    // flight / track, in world centre + log zoom
    fly: null,
    goal: null,
    vel: { cx: 0, cy: 0, lk: 0 },
    follow: null, // { lk }; the caller passes where the agent is to stepCamera
  };
}

function clampNum(v, a, b) {
  'worklet';
  return v < a ? a : v > b ? b : v;
}

// ── Limits + soft edges ─────────────────────────────────────────────────────

/** iOS-style resistance: `over` px of pull shows as fewer px, never more than `dim`. */
export function rubber(over, dim) {
  'worklet';
  if (over === 0 || dim <= 0) return 0;
  const a = Math.abs(over);
  return Math.sign(over) * dim * (1 - 1 / ((a * RUBBER) / dim + 1));
}

/** Inverse of rubber(): the pull that shows as `shown`. */
export function unrubber(shown, dim) {
  'worklet';
  if (shown === 0 || dim <= 0) return 0;
  const a = Math.min(Math.abs(shown), dim * 0.98);
  return (Math.sign(shown) * dim * (1 / (1 - a / dim) - 1)) / RUBBER;
}

/** Allowed camera offsets at zoom k: the view centre stays over the map (+ slack). */
export function panLimits(S, k) {
  'worklet';
  const b = S.bounds;
  if (!b) return { x0: -Infinity, x1: Infinity, y0: -Infinity, y1: Infinity };
  const sx = S.w * EDGE_SLACK;
  const sy = S.h * EDGE_SLACK;
  return {
    x0: S.w / 2 - sx - b.maxX * k,
    x1: S.w / 2 + sx - b.minX * k,
    y0: S.h / 2 - sy - b.maxY * k,
    y1: S.h / 2 + sy - b.minY * k,
  };
}

const ZOOM_GIVE = 0.45; // log-zoom the rubber band can show past a limit

function softZoom(S, k) {
  'worklet';
  if (k > S.maxK) return S.maxK * Math.exp(rubber(Math.log(k / S.maxK), ZOOM_GIVE));
  if (k < S.minK) return S.minK * Math.exp(rubber(Math.log(k / S.minK), ZOOM_GIVE));
  return k;
}

function hardZoom(S, k) {
  'worklet';
  if (k > S.maxK) return S.maxK * Math.exp(unrubber(Math.log(k / S.maxK), ZOOM_GIVE));
  if (k < S.minK) return S.minK * Math.exp(unrubber(Math.log(k / S.minK), ZOOM_GIVE));
  return k;
}

function softAxis(v, lo, hi, dim) {
  'worklet';
  if (v < lo) return lo + rubber(v - lo, dim);
  if (v > hi) return hi + rubber(v - hi, dim);
  return v;
}

function hardAxis(v, lo, hi, dim) {
  'worklet';
  if (v < lo) return lo + unrubber(v - lo, dim);
  if (v > hi) return hi + unrubber(v - hi, dim);
  return v;
}

// ── Fingers ─────────────────────────────────────────────────────────────────

/** Centroid + mean distance from it (the pinch spread) of the fingers down. */
export function fingerFrame(touches) {
  'worklet';
  const n = touches.length;
  let fx = 0;
  let fy = 0;
  for (let i = 0; i < n; i++) { fx += touches[i].x; fy += touches[i].y; }
  fx /= n || 1;
  fy /= n || 1;
  let d = 0;
  for (let i = 0; i < n; i++) d += Math.hypot(touches[i].x - fx, touches[i].y - fy);
  return { fx, fy, d: n > 1 ? Math.max(d / n, 6) : 0 };
}

function rebase(S, touches) {
  'worklet';
  const f = fingerFrame(touches);
  // Un-stretch the soft edges, so a finger landing mid-spring does not jump.
  const lim = panLimits(S, S.k);
  const x = hardAxis(S.x, lim.x0, lim.x1, S.w);
  const y = hardAxis(S.y, lim.y0, lim.y1, S.h);
  S.base = { k: hardZoom(S, S.k), shownK: S.k, x, y, fx: f.fx, fy: f.fy, d: f.d };
  S.samples = [];
}

/** Fingers landed. `touches` = every finger now on the glass. */
export function touchDown(S, touches, now) {
  'worklet';
  if (S.fingers === 0) {
    // Caught a throw: this touch only stops the map, it is not a tap.
    S.caught = S.mode === 2 && Math.hypot(S.vx, S.vy) > 40;
    S.moved = false;
    S.panning = false;
    S.downAt = now;
    S.down = { x: touches[0].x, y: touches[0].y };
    S.zoomVAt = -1e9;
  }
  S.fingers = touches.length;
  S.mode = 1;
  S.fly = null;
  S.goal = null;
  S.vx = 0; S.vy = 0; S.vz = 0;
  S.vel = { cx: 0, cy: 0, lk: 0 };
  S.touchedAt = now;
  if (touches.length > 1) { S.panning = true; S.moved = true; }
  rebase(S, touches);
}

/**
 * Fingers moved. Returns true on the move that starts the gesture (the slop
 * was crossed); the caller may then take the touch over for a drag / lasso
 * by leaving S.panning false.
 */
export function touchMove(S, touches, now) {
  'worklet';
  if (S.mode !== 1 || !touches.length) return false;
  S.touchedAt = now;
  let began = false;
  if (!S.panning) {
    if (S.moved) return false; // taken over by a drag / lasso
    if (Math.hypot(touches[0].x - S.down.x, touches[0].y - S.down.y) < SLOP_PX) return false;
    S.moved = true;
    S.panning = true;
    began = true;
    rebase(S, touches); // start from here: the slop is not replayed as a jump
  }
  const f = fingerFrame(touches);
  const b = S.base;
  const rawK = b.d > 0 && f.d > 0 ? (b.k * f.d) / b.d : b.k;
  const k = b.d > 0 ? softZoom(S, rawK) : S.k;
  const r = k / b.shownK;
  const lim = panLimits(S, k);
  S.k = k;
  S.x = softAxis(f.fx - (b.fx - b.x) * r, lim.x0, lim.x1, S.w);
  S.y = softAxis(f.fy - (b.fy - b.y) * r, lim.y0, lim.y1, S.h);
  const s = S.samples;
  s.push({ t: now, x: f.fx, y: f.fy, z: Math.log(k) });
  while (s.length > 2 && now - s[0].t > VEL_WINDOW_MS) s.shift();
  return began;
}

/** Finger speed over the last ~90 ms (px/s and log-zoom/s); zero once it rested. */
export function releaseVelocity(samples, now) {
  'worklet';
  const n = samples.length;
  if (n < 2 || now - samples[n - 1].t > STALE_MS) return { vx: 0, vy: 0, vz: 0 };
  const a = samples[0];
  const b = samples[n - 1];
  const dt = Math.max(b.t - a.t, 8) / 1000;
  let vx = (b.x - a.x) / dt;
  let vy = (b.y - a.y) / dt;
  const v = Math.hypot(vx, vy);
  if (v < FLING_MIN) { vx = 0; vy = 0; } else if (v > FLING_MAX) { vx *= FLING_MAX / v; vy *= FLING_MAX / v; }
  return { vx, vy, vz: clampNum((b.z - a.z) / dt, -ZOOM_FLING_MAX, ZOOM_FLING_MAX) };
}

/** Fingers lifted. `touches` = the fingers still down. */
export function touchUp(S, touches, now) {
  'worklet';
  if (S.mode !== 1) { S.fingers = touches.length; return; }
  S.touchedAt = now;
  const v = S.panning ? releaseVelocity(S.samples, now) : { vx: 0, vy: 0, vz: 0 };
  const last = S.samples[S.samples.length - 1];
  if (S.fingers > 1) {
    // The fingers of a pinch never lift together: keep its speed for a moment.
    S.zoomV = v.vz;
    S.zoomVAt = now;
    S.zoomFx = last ? last.x : S.w / 2;
    S.zoomFy = last ? last.y : S.h / 2;
  }
  S.fingers = touches.length;
  if (touches.length) { rebase(S, touches); return; }
  const pinchJustEnded = now - S.zoomVAt < 120;
  S.vx = pinchJustEnded ? 0 : v.vx;
  S.vy = pinchJustEnded ? 0 : v.vy;
  S.vz = pinchJustEnded && Math.abs(S.zoomV) > 0.25 ? S.zoomV : 0;
  S.fx = S.zoomFx;
  S.fy = S.zoomFy;
  S.mode = 2; // settles on the next frame when there is nothing left to do
  if (S.follow && S.panning) S.follow = { ...S.follow, lk: Math.log(clampNum(S.k, S.minK, S.maxK)) };
}

// ── Motion ──────────────────────────────────────────────────────────────────

/** Exact critically damped step (any dt). Returns [offset from target, velocity]. */
export function springStep(d, v, omega, dt) {
  'worklet';
  const j = v + omega * d;
  const e = Math.exp(-omega * dt);
  return [(d + j * dt) * e, (v - omega * j * dt) * e];
}

function coastAxis(p, v, lo, hi, dt) {
  'worklet';
  if (p < lo || p > hi) {
    const t = p < lo ? lo : hi;
    const r = springStep(p - t, v, EDGE_OMEGA, dt);
    return [t + r[0], r[1], Math.abs(r[0]) < 0.3 && Math.abs(r[1]) < 12 ? t : null];
  }
  const e = Math.exp(-PAN_FRICTION * dt);
  return [p + (v * (1 - e)) / PAN_FRICTION, v * e, null];
}

function stepCoast(S, dt) {
  'worklet';
  // Zoom first (about its focal point), then pan inside the new limits.
  const lk0 = Math.log(S.k);
  let lk = lk0;
  const lo = Math.log(S.minK);
  const hi = Math.log(S.maxK);
  let zooming = false;
  if (lk < lo - 1e-6 || lk > hi + 1e-6) {
    const t = lk < lo ? lo : hi;
    const r = springStep(lk - t, S.vz, EDGE_OMEGA, dt);
    lk = t + r[0];
    S.vz = r[1];
    if (Math.abs(r[0]) < 0.0008 && Math.abs(r[1]) < 0.02) { lk = t; S.vz = 0; } else zooming = true;
  } else if (S.vz !== 0) {
    const e = Math.exp(-ZOOM_FRICTION * dt);
    lk += (S.vz * (1 - e)) / ZOOM_FRICTION;
    S.vz *= e;
    if (Math.abs(S.vz) < 0.02) S.vz = 0; else zooming = true;
  }
  // A throw leaves the zoom exactly as it was: exp(log(k)) drifts by a rounding
  // bit, which would wake every label that listens to the zoom.
  const k = lk === lk0 ? S.k : Math.exp(lk);
  const r = k / S.k;
  S.k = k;
  S.x = S.fx - (S.fx - S.x) * r;
  S.y = S.fy - (S.fy - S.y) * r;
  const lim = panLimits(S, k);
  const ax = coastAxis(S.x, S.vx, lim.x0, lim.x1, dt);
  const ay = coastAxis(S.y, S.vy, lim.y0, lim.y1, dt);
  S.x = ax[0]; S.vx = ax[1];
  S.y = ay[0]; S.vy = ay[1];
  if (ax[2] !== null) { S.x = ax[2]; S.vx = 0; }
  if (ay[2] !== null) { S.y = ay[2]; S.vy = 0; }
  const outside = S.x < lim.x0 || S.x > lim.x1 || S.y < lim.y0 || S.y > lim.y1;
  if (!zooming && !outside && Math.hypot(S.vx, S.vy) < 8) {
    S.vx = 0; S.vy = 0;
    S.mode = 0;
  }
}

export function centreOf(S) {
  'worklet';
  return { cx: (S.w / 2 - S.x) / S.k, cy: (S.h / 2 - S.y) / S.k, lk: Math.log(S.k) };
}

function setCentre(S, cx, cy, lk) {
  'worklet';
  S.k = Math.exp(lk);
  S.x = S.w / 2 - cx * S.k;
  S.y = S.h / 2 - cy * S.k;
}

function hermite(p0, m0, p1, t) {
  'worklet';
  const t2 = t * t;
  const t3 = t2 * t;
  // Never let a leftover speed throw the flight past its target.
  const lim = 2.5 * Math.abs(p1 - p0);
  const m = clampNum(m0, -lim, lim);
  return p0 * (2 * t3 - 3 * t2 + 1) + m * (t3 - 2 * t2 + t) + p1 * (3 * t2 - 2 * t3);
}

function stepFly(S, now) {
  'worklet';
  const f = S.fly;
  const t = f.ms <= 0 ? 1 : clampNum((now - f.t0) / f.ms, 0, 1);
  const lk = t >= 1 ? f.b.lk : hermite(f.a.lk, f.v.lk * (f.ms / 1000), f.b.lk, t);
  if (f.anchor) {
    // Zoom about a screen point: that point does not move.
    const k = Math.exp(lk);
    const r = k / f.k0;
    S.k = k;
    S.x = f.anchor.x - (f.anchor.x - f.x0) * r;
    S.y = f.anchor.y - (f.anchor.y - f.y0) * r;
  } else {
    setCentre(S,
      t >= 1 ? f.b.cx : hermite(f.a.cx, f.v.cx * (f.ms / 1000), f.b.cx, t),
      t >= 1 ? f.b.cy : hermite(f.a.cy, f.v.cy * (f.ms / 1000), f.b.cy, t),
      lk);
  }
  if (t >= 1) {
    S.fly = null;
    S.fx = S.w / 2; S.fy = S.h / 2;
    S.mode = 2; // lands through the coast, which springs back inside the limits
  }
}

function stepTrack(S, dt) {
  'worklet';
  const g = S.goal;
  const c = centreOf(S);
  const x = springStep(c.cx - g.cx, S.vel.cx, TRACK_OMEGA, dt);
  const y = springStep(c.cy - g.cy, S.vel.cy, TRACK_OMEGA, dt);
  const z = springStep(c.lk - g.lk, S.vel.lk, TRACK_OMEGA, dt);
  const still = Math.hypot(x[0], y[0]) * S.k < 0.25 && Math.hypot(x[1], y[1]) * S.k < 3 && Math.abs(z[0]) < 0.0004 && Math.abs(z[1]) < 0.004;
  if (still) {
    setCentre(S, g.cx, g.cy, g.lk);
    S.vel = { cx: 0, cy: 0, lk: 0 };
    S.goal = null;
    S.mode = 0;
    return;
  }
  setCentre(S, g.cx + x[0], g.cy + y[0], g.lk + z[0]);
  S.vel = { cx: x[1], cy: y[1], lk: z[1] };
}

/**
 * One frame. `followAt` is where the followed agent is now (or null).
 * Returns 0 nothing moved, 1 moved, 2 moved and came to rest.
 */
export function stepCamera(S, now, dtMs, followAt) {
  'worklet';
  if (!S.ready) return 0;
  const dt = clampNum(dtMs, 1, 100) / 1000;
  if (S.follow && followAt && S.mode !== 1 && S.mode !== 2 && now - S.touchedAt > FOLLOW_RESUME_MS) {
    const c = centreOf(S);
    if (S.reduce) {
      if (Math.hypot(c.cx - followAt.x, c.cy - followAt.y) * S.k > 0.5 || Math.abs(c.lk - S.follow.lk) > 0.001) {
        setCentre(S, followAt.x, followAt.y, S.follow.lk);
        S.mode = 0;
        return 2;
      }
    } else if (S.mode === 4 || Math.hypot(c.cx - followAt.x, c.cy - followAt.y) * S.k > 1.5 || Math.abs(c.lk - S.follow.lk) > 0.004) {
      S.fly = null;
      S.goal = { cx: followAt.x, cy: followAt.y, lk: S.follow.lk };
      S.mode = 4;
    }
  }
  if (S.mode === 0 || S.mode === 1) return 0;
  const before = centreOf(S);
  if (S.mode === 2) stepCoast(S, dt);
  else if (S.mode === 3) {
    stepFly(S, now);
    const c = centreOf(S);
    S.vel = { cx: (c.cx - before.cx) / dt, cy: (c.cy - before.cy) / dt, lk: (c.lk - before.lk) / dt };
  } else stepTrack(S, dt);
  if (S.mode === 0) { S.vel = { cx: 0, cy: 0, lk: 0 }; return 2; }
  return 1;
}

// ── Commands ────────────────────────────────────────────────────────────────

/** Put the camera somewhere now. */
export function placeCamera(S, k, x, y) {
  'worklet';
  S.k = k; S.x = x; S.y = y;
  S.fly = null; S.goal = null;
  S.vx = 0; S.vy = 0; S.vz = 0;
  S.vel = { cx: 0, cy: 0, lk: 0 };
  S.ready = true;
  if (S.mode !== 1) S.mode = 0;
}

/**
 * Fly the view centre to world (wx, wy) at zoom k. Ignored while fingers are
 * down, a throw is running or an agent is followed, unless the user asked for
 * it (`force`): a touch always wins. Short hops (the
 * auto-director sends one every ~150 ms) become a moving goal, so a chain of
 * them is one continuous move instead of a row of starts and stops.
 */
export function flyCamera(S, wx, wy, k, ms, now, { hop = false, force = false } = {}) {
  'worklet';
  if (!S.ready || S.mode === 1 || (!force && (S.mode === 2 || S.follow))) return false;
  const lk = Math.log(clampNum(k, S.minK, S.maxK));
  if (force) S.touchedAt = now; // the user's own flight: a follow waits for it
  if (S.reduce) {
    placeCamera(S, Math.exp(lk), S.w / 2 - wx * Math.exp(lk), S.h / 2 - wy * Math.exp(lk));
    return true;
  }
  if (hop) {
    S.fly = null;
    S.goal = { cx: wx, cy: wy, lk };
    S.mode = 4;
    return true;
  }
  S.goal = null;
  S.fly = { a: centreOf(S), v: { ...S.vel }, b: { cx: wx, cy: wy, lk }, t0: now, ms: Math.max(1, ms), anchor: null };
  S.mode = 3;
  return true;
}

/** Zoom by `factor` about screen point (px, py); quick presses add up. */
export function zoomCamera(S, factor, px, py, ms, now) {
  'worklet';
  if (!S.ready || S.mode === 1) return false;
  const from = S.mode === 3 && S.fly && S.fly.anchor ? S.fly.b.lk : Math.log(S.k);
  const lk = Math.log(clampNum(Math.exp(from) * factor, S.minK, S.maxK));
  if (S.follow) S.follow = { ...S.follow, lk };
  if (S.reduce || ms <= 0) {
    const k = Math.exp(lk);
    const r = k / S.k;
    placeCamera(S, k, px - (px - S.x) * r, py - (py - S.y) * r);
    S.fx = px; S.fy = py;
    S.mode = 2;
    return true;
  }
  S.goal = null;
  S.fly = { a: centreOf(S), v: { cx: 0, cy: 0, lk: S.vel.lk }, b: { cx: 0, cy: 0, lk }, t0: now, ms, anchor: { x: px, y: py }, k0: S.k, x0: S.x, y0: S.y };
  S.mode = 3;
  return true;
}

export function screenToWorld(cam, sx, sy) {
  'worklet';
  return { x: (sx - cam.x) / cam.k, y: (sy - cam.y) / cam.k };
}

/** World radius a finger can hit an agent in: ≥ 28 screen px at any zoom. */
export function tapRadius(k) {
  'worklet';
  return Math.max(28 / k, 44);
}
