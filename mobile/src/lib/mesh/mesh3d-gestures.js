/**
 * Touch router for the native 3D Agent Mesh (the web MeshWorldScene on expo-gl).
 *
 *   one finger drag  → orbit (sideways) + tilt (up / down), flicks keep coasting
 *   tap              → scene.tapAt (agent, else the building under it)
 *   double tap       → zoom in (scene.zoomBy, eased)
 *   two fingers      → pinch = zoom, drag = pan across the ground (coasts too),
 *                      twist = rotate the world with the fingers
 *
 * Pure (no React): the view feeds `start / move / end` with touch lists in
 * stage px, so the rules are unit-tested with a fake scene. Inertia runs on
 * `opts.raf` (requestAnimationFrame) and stops the moment a finger lands.
 */

export const TAP_SLOP = 8;
export const TAP_MS = 450;
/** Two taps closer than this (ms / px) are a double tap. */
export const DOUBLE_TAP_MS = 300;
export const DOUBLE_TAP_SLOP = 30;
/** Zoom factor of a double tap (< 1 = closer). */
export const DOUBLE_TAP_ZOOM = 0.55;
/** Radians of orbit / tilt per px of finger travel. */
export const ORBIT_PER_PX = 0.008;
export const TILT_PER_PX = 0.005;
/** Ground pan per px of two-finger travel (scene.panBy units). */
export const PAN_PER_PX = 0.025;
/** Ignore twists smaller than this per move (radians) — pinches are rarely perfectly straight. */
export const TWIST_MIN = 0.004;
/** Release speed (px/ms) that starts a coast; coast velocity decays by FRICTION per 16 ms. */
export const FLING_MIN = 0.25;
export const FRICTION = 0.92;
const STOP_SPEED = 0.02;
const MAX_SPEED = 3;

function pair(a, b) {
  return { dist: Math.hypot(b.x - a.x, b.y - a.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, ang: Math.atan2(b.y - a.y, b.x - a.x) };
}

const clampV = (v) => Math.max(-MAX_SPEED, Math.min(MAX_SPEED, v));

export function createMesh3DTouchRouter(scene, opts = {}) {
  const now = opts.now || (() => Date.now());
  const raf = opts.raf || ((f) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(f) : setTimeout(() => f(now()), 16)));
  const caf = opts.caf || ((id) => (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame(id) : clearTimeout(id)));
  const onMotion = opts.onMotion || null; // (moving: boolean) → host (e.g. faster label refresh)
  let mode = 'idle'; // idle | one | two | drain
  let start = null;
  let last = null;
  let moved = false;
  let two = null;
  // Release velocity (px/ms, exponential average of recent moves).
  let vel = { x: 0, y: 0, t: 0 };
  let lastTap = null; // { x, y, t }
  let coast = null; // { kind: 'orbit'|'pan', vx, vy, raf, at }
  let motion = false;

  const setMotion = (on) => {
    if (on === motion) return;
    motion = on;
    onMotion?.(on);
  };

  const noteVel = (dx, dy) => {
    const t = now();
    const dt = t - vel.t;
    if (vel.t && dt > 0 && dt < 100) {
      const a = 0.6;
      vel.x = clampV(a * (dx / dt) + (1 - a) * vel.x);
      vel.y = clampV(a * (dy / dt) + (1 - a) * vel.y);
    } else if (dt >= 100) {
      vel.x = 0;
      vel.y = 0;
    }
    vel.t = t;
  };
  const resetVel = () => { vel = { x: 0, y: 0, t: now() }; };

  const applyOrbit = (dx, dy) => {
    if (dx) scene.orbitBy(-dx * ORBIT_PER_PX);
    if (dy) scene.tiltBy(-dy * TILT_PER_PX);
  };
  const applyPan = (dx, dy) => {
    if (dx || dy) scene.panBy(-dx * PAN_PER_PX, -dy * PAN_PER_PX);
  };

  const stopCoast = () => {
    if (coast?.raf != null) caf(coast.raf);
    coast = null;
  };

  const startCoast = (kind) => {
    stopCoast();
    // A release long after the last move is a hold, not a flick.
    if (now() - vel.t > 80) return false;
    if (Math.hypot(vel.x, vel.y) < FLING_MIN) return false;
    const c = { kind, vx: vel.x, vy: vel.y, raf: null, at: now() };
    coast = c;
    const step = () => {
      if (coast !== c) return;
      const t = now();
      const dt = Math.min(48, Math.max(1, t - c.at));
      c.at = t;
      const dx = c.vx * dt;
      const dy = c.vy * dt;
      if (c.kind === 'orbit') applyOrbit(dx, dy);
      else applyPan(dx, dy);
      const f = Math.pow(FRICTION, dt / 16);
      c.vx *= f;
      c.vy *= f;
      if (Math.hypot(c.vx, c.vy) < STOP_SPEED) {
        coast = null;
        setMotion(false);
        return;
      }
      c.raf = raf(step);
    };
    c.raf = raf(step);
    return true;
  };

  return {
    get mode() {
      return mode;
    },
    get coasting() {
      return !!coast;
    },

    start(touches) {
      if (!scene) return;
      // A finger landing stops any coast (like catching a flicked list).
      stopCoast();
      setMotion(true);
      if (touches.length >= 2) {
        mode = 'two';
        two = pair(touches[0], touches[1]);
        resetVel();
        return;
      }
      if (mode !== 'idle' || touches.length !== 1) return;
      mode = 'one';
      start = { x: touches[0].x, y: touches[0].y, t: now() };
      last = { x: start.x, y: start.y };
      moved = false;
      resetVel();
    },

    move(touches) {
      if (!scene) return;
      if (mode === 'one' && touches.length === 1) {
        const p = touches[0];
        if (!moved && Math.hypot(p.x - start.x, p.y - start.y) > TAP_SLOP) moved = true;
        if (moved) {
          const dx = p.x - last.x;
          const dy = p.y - last.y;
          applyOrbit(dx, dy);
          noteVel(dx, dy);
        }
        last = { x: p.x, y: p.y };
        return;
      }
      if (mode === 'two' && touches.length >= 2) {
        const cur = pair(touches[0], touches[1]);
        if (two && two.dist > 0 && cur.dist > 0 && cur.dist !== two.dist) scene.zoomBy(two.dist / cur.dist, 0);
        if (two) {
          const dx = cur.mx - two.mx;
          const dy = cur.my - two.my;
          applyPan(dx, dy);
          noteVel(dx, dy);
          // Twist: turning the fingers clockwise turns the world clockwise.
          let da = cur.ang - two.ang;
          if (da > Math.PI) da -= Math.PI * 2;
          if (da < -Math.PI) da += Math.PI * 2;
          if (Math.abs(da) >= TWIST_MIN) scene.orbitBy(-da);
        }
        two = cur;
      }
    },

    /** `remaining` = touches still down; `at` = where the lifted finger left. */
    end(remaining, at) {
      if (!scene) return;
      if (mode === 'one') {
        const p = at || last || start;
        mode = 'idle';
        const t = now();
        if (!moved && t - start.t <= TAP_MS) {
          if (lastTap && t - lastTap.t <= DOUBLE_TAP_MS && Math.hypot(p.x - lastTap.x, p.y - lastTap.y) <= DOUBLE_TAP_SLOP) {
            lastTap = null;
            scene.zoomBy(DOUBLE_TAP_ZOOM);
          } else {
            lastTap = { x: p.x, y: p.y, t };
            scene.tapAt(p.x, p.y, true);
          }
        } else lastTap = null;
        if (!(moved && startCoast('orbit'))) setMotion(false);
        return;
      }
      if (mode === 'two') {
        two = null;
        lastTap = null;
        mode = remaining.length ? 'drain' : 'idle';
        if (!remaining.length && !startCoast('pan')) setMotion(false);
        return;
      }
      if (mode === 'drain' && !remaining.length) {
        mode = 'idle';
        setMotion(false);
      }
    },

    cancel() {
      mode = 'idle';
      two = null;
      stopCoast();
      setMotion(false);
    },

    /** Stop coasting (host unmount / view hidden). */
    dispose() {
      stopCoast();
    },
  };
}
