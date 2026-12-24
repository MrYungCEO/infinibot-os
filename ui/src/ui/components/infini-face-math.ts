/**
 * infini-face-math — the geometry of the InfiniBot character, shared by the
 * web <infini-face> element. Ported line-for-line from the mobile app's
 * face-math.js (the Infini voice page) so both platforms draw the same face;
 * infini-face-math.test.ts checks the two stay identical.
 *
 * Coordinates: a 200 x 200 viewBox centred on (100, 100).
 */

export type FaceState = "idle" | "listening" | "thinking" | "speaking" | "error" | "connecting";
export const FACE_STATES: FaceState[] = ["idle", "listening", "thinking", "speaking", "error", "connecting"];

export const FACE_COLORS = {
  goldHi: "#fbe6a2",
  gold: "#e9b949",
  goldMid: "#c98f2a",
  goldDeep: "#7a4f12",
  visor: "#0b0906",
  feature: "#f6d27a",
  featureHot: "#fff1c4",
  sad: "#9fb6d9",
};

export type FaceWeights = { idle: number; listen: number; think: number; speak: number; error: number; connect: number };
export type FaceFrame = ReturnType<typeof faceFrame>;

const TAU = 6.283185307179586;
function clamp01(v: number) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
function r1(n: number) {
  return Math.round(n * 10) / 10;
}

export function blinkAmount(t: number): number {
  const period = 4.2;
  const phase = t % period;
  const one = (p: number) => (p >= 0 && p < 0.16 ? Math.sin((Math.PI * p) / 0.16) : 0);
  const cycle = Math.floor(t / period);
  const double = cycle % 3 === 2 ? one(phase - 0.26) : 0;
  return Math.max(one(phase), double);
}

export function blobPath(t: number, { radius = 74, wobble = 0.35, energy = 0, points = 9, cx = 100, cy = 100 } = {}) {
  const pts: number[][] = [];
  for (let i = 0; i < points; i++) {
    const a = (i / points) * TAU;
    const w =
      Math.sin(t * 1.3 + i * 1.7) * 0.55 +
      Math.sin(t * 0.7 + i * 2.9) * 0.3 +
      Math.sin(t * 2.3 + i * 0.6) * 0.15 * (1 + energy);
    const r = radius * (1 + w * 0.045 * wobble);
    pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  let d = `M${r1(pts[0][0])} ${r1(pts[0][1])}`;
  for (let i = 0; i < points; i++) {
    const p0 = pts[(i - 1 + points) % points];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % points];
    const p3 = pts[(i + 2) % points];
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += ` C${r1(c1[0])} ${r1(c1[1])} ${r1(c2[0])} ${r1(c2[1])} ${r1(p2[0])} ${r1(p2[1])}`;
  }
  return `${d} Z`;
}

export function infinityEyes({ cx = 100, cy = 92, a = 44, height = 1.35, squash = 0, steps = 48 } = {}) {
  const k = height * (1 - 0.92 * clamp01(squash));
  let d = '';
  for (let i = 0; i <= steps; i++) {
    const s = (i / steps) * TAU;
    const den = 1 + Math.sin(s) ** 2;
    const x = cx + (a * Math.cos(s)) / den;
    const y = cy + ((a * Math.sin(s) * Math.cos(s)) / den) * k;
    d += `${i === 0 ? 'M' : ' L'}${r1(x)} ${r1(y)}`;
  }
  return { d: `${d} Z`, left: { x: cx - a * 0.62, y: cy }, right: { x: cx + a * 0.62, y: cy }, openness: k / height };
}

export function envelopeStep(prev: number, target: number, dtMs: number, attackMs = 40, releaseMs = 180) {
  const tau = target > prev ? attackMs : releaseMs;
  if (!(dtMs > 0)) return prev;
  const k = 1 - Math.exp(-dtMs / Math.max(1, tau));
  return prev + (target - prev) * k;
}

export function isPeak(prevEnv: number, env: number, msSinceLastRipple: number, { min = 0.32, rise = 0.012, refractoryMs = 240 } = {}) {
  return env >= min && env - prevEnv >= rise && msSinceLastRipple >= refractoryMs;
}

export function lookAround(t: number) {
  const HOLD = 2.6;
  const seg = Math.floor(t / HOLD);
  const target = (n: number) => {
    // cheap hash → [-1, 1]
    const h = Math.sin(n * 12.9898 + 78.233) * 43758.5453;
    const h2 = Math.sin(n * 39.3468 + 11.135) * 24634.6345;
    return [(h - Math.floor(h)) * 2 - 1, (h2 - Math.floor(h2)) * 2 - 1];
  };
  const a = target(seg - 1);
  const b = target(seg);
  const p = Math.min(1, (t - seg * HOLD) / 0.22);
  const e = p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
  return { dx: (a[0] + (b[0] - a[0]) * e) * 4.5, dy: (a[1] + (b[1] - a[1]) * e) * 2.4 };
}

export function syntheticSpeechLevel(t: number) {
  const syll = Math.max(0, Math.sin(t * 2 * Math.PI * 4.3));
  const phrase = 0.55 + 0.45 * Math.sin(t * 1.7) * Math.sin(t * 0.6 + 1);
  return clamp01(syll * (0.45 + 0.55 * Math.abs(phrase)));
}

export function mouthShape({ width = 30, curve = 7, open = 0 } = {}, { cx = 100, cy = 130 } = {}) {
  const half = width / 2;
  const x0 = r1(cx - half);
  const x1 = r1(cx + half);
  const y = r1(cy - curve * 0.25);
  const o = open < 0 ? 0 : open;
  const upper = r1(y + curve - Math.min(o, 4) * 0.35 * (curve > 0 ? 1 : 0));
  const lower = r1(y + curve + o);
  return `M${x0} ${y} Q${r1(cx)} ${upper} ${x1} ${y} Q${r1(cx)} ${lower} ${x0} ${y} Z`;
}

export function faceFrame(w: FaceWeights, t: number, env: number, motion = 1, press = 0, perk = 0) {
  const e = clamp01(env);
  const breathe = Math.sin(t * 1.6) * 0.5 + 0.5;
  const audio = w.listen + w.speak;
  const scale =
    1 +
    0.022 * breathe * motion +
    w.listen * (0.025 + 0.1 * e) +
    w.speak * (0.012 + 0.06 * e) -
    w.error * 0.015 +
    perk * 0.09 -
    press * 0.04;
  const stretch = (w.listen * 0.07 + w.speak * 0.05) * e * motion + perk * 0.05;
  const sy = scale * (1 + stretch - press * 0.07);
  const sx = scale * (1 - stretch * 0.55 + press * 0.06);
  const floatY = motion * (Math.sin(t * 1.1) * 2.2 * (1 - w.error * 0.5)) - perk * 4;
  let wobble = 0.3 + w.listen * (0.2 + 0.7 * e) + w.think * 0.2 + w.speak * (0.1 + 0.45 * e) - w.error * 0.15;
  wobble = Math.min(1.1, Math.max(0, wobble)) * motion;

  const blink = blinkAmount(t) * motion * (1 - perk);
  const eyeH = 1.35 + w.listen * (0.1 + 0.6 * e) + perk * 0.45 - w.speak * 0.12 * e - w.error * 0.12;
  const eyeA = 44 + w.listen * 3.5 * e + perk * 2.5;

  const look = motion ? lookAround(t) : { dx: 0, dy: 0 };
  const spin = t * (w.think > w.connect ? 2.4 : 1.4);
  const idleish = w.idle;
  const pdx = idleish * look.dx + w.listen * look.dx * 0.35 + (w.think + w.connect) * Math.cos(spin) * 4.2 * motion + w.speak * look.dx * 0.4;
  const pdy = idleish * look.dy + w.listen * -2.6 + (w.think + w.connect) * Math.sin(spin) * 3.2 * motion + w.speak * 0.5 + w.error * 3 - perk * 2;

  const mouth = {
    width: 30 * idleish + w.listen * (22 - 6 * e) + (w.think + w.connect) * 18 + w.speak * (28 + 6 * e) + w.error * 22,
    curve: 7 * idleish + 4 * w.listen + (w.think + w.connect) * Math.sin(t * 2.2) * 2 * motion + 8 * w.speak - 6 * w.error,
    open: w.listen * (2 + 9 * e) + w.speak * (0.6 + 18 * e) + perk * 7,
  };

  const glow =
    0.26 + 0.08 * breathe * motion + w.listen * (0.25 + 0.55 * e) + (w.think + w.connect * 0.6) * 0.2 + w.speak * (0.18 + 0.55 * e) - w.error * 0.12 + perk * 0.5;
  const ring = {
    r: 74 * (1.03 + 0.1 * e * audio + perk * 0.06),
    opacity: Math.min(0.8, audio * (0.14 + 0.6 * e) + perk * 0.7),
    width: 1 + 1.8 * e * audio,
  };
  return {
    sx,
    sy,
    floatY,
    wobble,
    blink,
    eyeH,
    eyeA,
    pupil: { dx: pdx, dy: pdy, grow: 1 + w.listen * 0.35 * e + perk * 0.25 },
    mouth,
    glow: Math.min(1, Math.max(0, glow)),
    ring,
    tint: w.error * 0.22,
    brows: w.error,
    swirl: Math.min(1, w.think + w.connect * 0.55),
  };
}

// ── web element helpers ──────────────────────────────────────────────────

/** Normalise any incoming state string (unknown → idle). */
export function normalizeFaceState(v: unknown): FaceState {
  const s = String(v ?? "").toLowerCase();
  return ((FACE_STATES as string[]).includes(s) ? s : "idle") as FaceState;
}

/** Redraw interval (ms) for a face of `px` pixels: small faces need far fewer frames. */
export function faceFrameInterval(px: number): number {
  if (px < 48) return 50; // 20 fps
  if (px < 96) return 33; // 30 fps
  return 0; // every frame
}
