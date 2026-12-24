// walk.js — where a walking agent or a flying packet is at a given time, in
// closed form. The screen (UI thread), hit-testing and the camera directors
// (JS) all ask the same functions, so nobody has to tick a position around.
import { arcLift } from './web-mesh.generated';
import { PACKET_MS, WALK_PX_PER_S, phaseOf } from './motion';

const TELEPORT_PX = 900;
const WORKING = new Set(['working', 'starting', 'finishing', 'running']);

/** A walk from (x0, y0) to (x1, y1) starting at t0 (ms). ms = 0: already there. */
export function segAt(seg, now) {
  'worklet';
  const t = seg.ms > 0 ? (now - seg.t0) / seg.ms : 1;
  if (t >= 1) return { x: seg.x1, y: seg.y1 };
  const u = t < 0 ? 0 : t;
  return { x: seg.x0 + (seg.x1 - seg.x0) * u, y: seg.y0 + (seg.y1 - seg.y0) * u };
}

export function walkSeg(from, to, now, { jump = false } = {}) {
  const d = from ? Math.hypot(to.x - from.x, to.y - from.y) : 0;
  const still = jump || !from || d > TELEPORT_PX || d < 0.5;
  return { x0: still ? to.x : from.x, y0: still ? to.y : from.y, x1: to.x, y1: to.y, t0: now, ms: still ? 0 : (d / WALK_PX_PER_S) * 1000 };
}

/**
 * Walks for every agent's current desk / bed. An agent whose spot did not move
 * keeps its walk object (same identity, so its view does not re-render); one
 * that moved sets off from wherever it is now; a new one enters at `spawnAt`.
 */
export function planWalks(prev, targets, now, { spawnAt = null, jump = false } = {}) {
  const out = new Map();
  for (const [key, t] of targets) {
    const old = prev.get(key);
    if (old && old.x1 === t.x && old.y1 === t.y && !(jump && old.ms > 0)) { out.set(key, old); continue; }
    out.set(key, walkSeg(old ? segAt(old, now) : spawnAt, t, now, { jump }));
  }
  return out;
}

/** How an agent moves on its spot (iso/layout-engine.ts): orbit, bob or still. */
export function idleMotion(a, where) {
  if (WORKING.has(a.status) && !a.resting) return 'orbit';
  if ((a.status === 'idle' || !a.status) && !a.resting && where !== 'bed') return 'bob';
  return null;
}

export const ORBIT_MS = 4000;
export const BOB_MS = 1000 / 0.35;

/** Fraction (0..1) of its cycle an agent starts at, so a crowd is not in step. */
export function motionPhase(key) {
  return phaseOf(key) / (Math.PI * 2) % 1;
}

/** 32 points of the 8 × 4.4 px orbit: chords stay within 0.04 px of the ellipse. */
export function orbitFrames(steps = 32) {
  const out = {};
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    out[`${(i / steps) * 100}%`] = { transform: [{ translateX: 8 * Math.cos(a) }, { translateY: 8 * 0.55 * Math.sin(a) }] };
  }
  return out;
}

/** A packet's flight with everything the UI thread needs (packetHead's arc). */
export function packetFlight(pk, worker, auditor) {
  if (!worker || !auditor) return null;
  const [a, b] = pk.toReviewer ? [worker, auditor] : [auditor, worker];
  return { id: pk.id, color: pk.color, born: pk.born, ms: PACKET_MS, ax: a.x, ay: a.y - 40, bx: b.x, by: b.y - 40, lift: arcLift(a.x, a.y - 40, b.x, b.y - 40) };
}

export function flightAt(f, now) {
  'worklet';
  const t = (now - f.born) / f.ms;
  if (t < 0 || t > 1) return null;
  const e = t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) * (-2 * t + 2)) / 2;
  const u = 1 - e;
  const cx = (f.ax + f.bx) / 2;
  const cy = (f.ay + f.by) / 2 - f.lift;
  return { x: u * u * f.ax + 2 * u * e * cx + e * e * f.bx, y: u * u * f.ay + 2 * u * e * cy + e * e * f.by };
}
