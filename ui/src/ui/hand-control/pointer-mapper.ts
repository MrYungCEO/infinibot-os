/**
 * Hand position (filtered, mirrored, normalised camera coords) → screen point.
 *
 * Two modes:
 *  - "absolute" (default, "control box"): a small comfortable hand region maps
 *    onto the WHOLE viewport — every corner reachable, no clutching, no drift.
 *    `sensitivity` (gain) shrinks the box around its centre; `edgeMargin`
 *    (edge assist) saturates the last few % of the box onto the screen edge so
 *    corners need no stretch; slow hand motion is damped for precision while a
 *    fast move lands at once (the cursor always converges to the hand).
 *  - "adaptive" (default): mouse-style relative motion with an acceleration
 *    curve — slow hand = precise (gain < 1), fast hand = travel (gain > 1) —
 *    plus a gentle pull toward the absolute position while moving so the
 *    cursor never drifts far from where the hand is.
 *
 * Re-acquiring the hand after it left the frame never jumps the cursor.
 */
import type { Point } from "./types.js";

export interface CalibrationBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /**
   * Natural rest position (guided calibration). When set, the box maps piecewise: rest → screen
   * centre, each side's comfortable reach → that screen edge, so an off-centre, elbow-rested hand
   * still reaches every corner with the same effort.
   */
  cx?: number;
  cy?: number;
  /** Hand the box was recorded with; the other hand uses it mirrored. */
  hand?: "left" | "right";
}

/** Comfortable default control box: centre ~50 % × 45 % of the frame, a bit high (hands rest low). */
export const DEFAULT_CALIBRATION: CalibrationBox = { x0: 0.25, y0: 0.16, x1: 0.75, y1: 0.61 };
/** The pre-12-06 default (saved settings still carrying it are upgraded). */
export const LEGACY_DEFAULT_CALIBRATION: CalibrationBox = { x0: 0.2, y0: 0.14, x1: 0.8, y1: 0.72 };
export const DEFAULT_EDGE_MARGIN = 0.07;

export type PointerMode = "adaptive" | "absolute";

export interface PointerMapperOptions {
  mode: PointerMode;
  /** User sensitivity multiplier, 0.4 … 2.5 (1 = default). */
  sensitivity: number;
  calibration: CalibrationBox;
  /** Edge assist: fraction of the box (each side) that pins to the screen edge. 0 … 0.2. */
  edgeMargin?: number;
  /** Precision 0 … 1: how much a SLOW hand is geared down (fine aiming on small targets). */
  precision?: number;
  /** Acceleration 0 … 1: how quickly speed brings the gain back to full (high = full gain at a gentle move). */
  acceleration?: number;
  /** Dead zone (px): hand tremor smaller than this never moves a resting cursor. */
  deadzonePx?: number;
  /** Hand driving the pointer (for mirroring a one-handed calibration onto the other hand). */
  hand?: "left" | "right" | null;
}

const MIN_GAIN = 0.55;
const MAX_GAIN = 1.9;
/** Hand speed (reach-box widths per second) where gain starts / stops rising. */
const V_SLOW = 0.12;
const V_FAST = 1.3;
/** Per-frame pull toward the absolute target while the hand is moving (relative mode auto-recentre). */
const DRIFT_PULL = 0.035;
/** Absolute mode: the precision offset never strays further than this share of the screen from the hand. */
const MAX_OFFSET = 0.06;
/** Glide speed (px/s) that brings a geared cursor onto a screen edge the hand is pinned at. */
const EDGE_GLIDE_PX_S = 900;
export const DEFAULT_PRECISION = 0.4;
export const DEFAULT_ACCELERATION = 0.5;
export const DEFAULT_POINTER_DEADZONE = 3;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(e0: number, e1: number, v: number): number {
  const t = clamp((v - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Acceleration curve: speed (box widths / s) → gain. Exported for tests + the settings preview. */
export function adaptiveGain(speed: number, sensitivity = 1, acceleration = DEFAULT_ACCELERATION): number {
  // acceleration 0.5 = the original curve; 0 = flat (no acceleration); 1 = steep.
  const a = clamp(acceleration, 0, 1) * 2;
  const lo = Math.max(0.2, 1 - (1 - MIN_GAIN) * a);
  const hi = 1 + (MAX_GAIN - 1) * a;
  return sensitivity * (lo + (hi - lo) * smoothstep(V_SLOW, V_FAST, speed));
}

/**
 * Precision gearing for the control box: speed (box widths / s) → share of the hand's motion the
 * cursor follows. A slow hand is geared down to (1 − 0.7·precision); acceleration sets how fast the
 * gearing returns to 1:1 (and the cursor re-converges on the hand).
 */
export function precisionGain(speed: number, precision = DEFAULT_PRECISION, acceleration = DEFAULT_ACCELERATION): number {
  const minG = 1 - 0.7 * clamp(precision, 0, 1);
  // Full 1:1 gain from this hand speed (box widths / s): only genuinely SLOW, fine moves are geared down.
  const vHi = 0.8 - 0.6 * clamp(acceleration, 0, 1);
  return minG + (1 - minG) * smoothstep(vHi * 0.12, vHi, speed);
}

export function normaliseCalibration(box: CalibrationBox): CalibrationBox {
  let { x0, y0, x1, y1 } = box;
  if (x1 < x0) [x0, x1] = [x1, x0];
  if (y1 < y0) [y0, y1] = [y1, y0];
  // Never let a bad calibration collapse the box (div-by-zero / hyper gain).
  if (x1 - x0 < 0.15) {
    const c = (x0 + x1) / 2;
    x0 = c - 0.075;
    x1 = c + 0.075;
  }
  if (y1 - y0 < 0.15) {
    const c = (y0 + y1) / 2;
    y0 = c - 0.075;
    y1 = c + 0.075;
  }
  const out: CalibrationBox = { x0: clamp(x0, 0, 1), y0: clamp(y0, 0, 1), x1: clamp(x1, 0, 1), y1: clamp(y1, 0, 1) };
  // The rest point must sit well inside the box (each side keeps ≥ 20 % of the span), else ignore it.
  if (typeof box.cx === "number" && typeof box.cy === "number" && Number.isFinite(box.cx) && Number.isFinite(box.cy)) {
    const w = out.x1 - out.x0;
    const h = out.y1 - out.y0;
    out.cx = clamp(box.cx, out.x0 + w * 0.2, out.x1 - w * 0.2);
    out.cy = clamp(box.cy, out.y0 + h * 0.2, out.y1 - h * 0.2);
  }
  if (box.hand === "left" || box.hand === "right") out.hand = box.hand;
  return out;
}

/** The same box for the other hand: mirrored around the frame's vertical centre line. */
export function mirrorCalibration(b: CalibrationBox): CalibrationBox {
  return { ...b, x0: 1 - b.x1, x1: 1 - b.x0, cx: b.cx !== undefined ? 1 - b.cx : undefined, hand: b.hand === "left" ? "right" : b.hand === "right" ? "left" : undefined };
}

export class PointerMapper {
  private cursor: Point | null = null;
  /** Unclamped geared cursor (absolute mode) — the dead zone shows `cursor`, which trails it. */
  private raw: Point | null = null;
  private prevHand: Point | null = null;
  private prevTarget: Point | null = null;
  private prevT = 0;
  private opts: PointerMapperOptions;
  private lastSpeed = 0;

  constructor(opts: PointerMapperOptions, private viewport: { width: number; height: number }) {
    this.opts = { ...opts, calibration: normaliseCalibration(opts.calibration) };
  }

  setOptions(opts: Partial<PointerMapperOptions>): void {
    this.opts = { ...this.opts, ...opts };
    if (opts.calibration) this.opts.calibration = normaliseCalibration(opts.calibration);
  }

  setViewport(v: { width: number; height: number }): void {
    this.viewport = v;
    if (this.cursor) this.cursor = this.clampToViewport(this.cursor);
  }

  /** Hand left the frame (or the clutch): keep the cursor where it is; next sample re-anchors without a jump. */
  lift(): void {
    this.prevHand = null;
    this.prevTarget = null;
  }

  current(): Point | null {
    return this.cursor;
  }

  /** Hand speed in control-box widths per second (last frame). */
  speed(): number {
    return this.lastSpeed;
  }

  /** The calibration for the hand currently driving (a one-handed calibration is mirrored for the other hand). */
  calibrationForHand(): CalibrationBox {
    const b = this.opts.calibration;
    if (b.hand && this.opts.hand && b.hand !== this.opts.hand) return mirrorCalibration(b);
    return b;
  }

  /** The effective control box: the calibrated box shrunk by the gain (absolute mode) around its rest point. */
  controlBox(): CalibrationBox {
    const b = this.calibrationForHand();
    if (this.opts.mode !== "absolute") return b;
    const g = clamp(this.opts.sensitivity, 0.4, 2.5);
    const cx = b.cx ?? (b.x0 + b.x1) / 2;
    const cy = b.cy ?? (b.y0 + b.y1) / 2;
    return {
      x0: cx - (cx - b.x0) / g,
      x1: cx + (b.x1 - cx) / g,
      y0: cy - (cy - b.y0) / g,
      y1: cy + (b.y1 - cy) / g,
      cx: b.cx !== undefined ? cx : undefined,
      cy: b.cy !== undefined ? cy : undefined,
    };
  }

  /** Box position (0..1 each axis, piecewise through the rest point when calibrated). */
  boxPosition(hand: Point): Point {
    const b = this.controlBox();
    const axis = (v: number, lo: number, hi: number, c: number | undefined) => {
      if (c === undefined) return (v - lo) / (hi - lo);
      return v < c ? 0.5 * (v - lo) / (c - lo) : 0.5 + 0.5 * (v - c) / (hi - c);
    };
    return { x: axis(hand.x, b.x0, b.x1, b.cx), y: axis(hand.y, b.y0, b.y1, b.cy) };
  }

  /** Absolute mapping of a hand point through the control box with edge assist (clamped to the viewport). */
  absolute(hand: Point): Point {
    const m = clamp(this.opts.edgeMargin ?? 0, 0, 0.2);
    const edge = (v: number) => clamp((v - m) / (1 - 2 * m), 0, 1);
    const bp = this.boxPosition(hand);
    return { x: edge(bp.x) * (this.viewport.width - 1), y: edge(bp.y) * (this.viewport.height - 1) };
  }

  /** Pure absolute mapping of the last hand sample (no gearing / dead zone): the "intent" point. */
  intent(): Point | null {
    return this.prevTarget;
  }

  update(hand: Point, tMs: number): Point {
    const target = this.absolute(hand);
    if (!this.cursor) {
      this.cursor = target;
      this.raw = target;
      this.prevHand = hand;
      this.prevTarget = target;
      this.prevT = tMs;
      return this.cursor;
    }
    const b = this.controlBox();
    const dt = Math.max((tMs - this.prevT) / 1000, 1 / 240);
    if (this.opts.mode === "absolute") {
      // Precision gearing: a slow hand moves the cursor LESS than the hand (fine aiming); speed brings
      // the gain back to 1:1 and the cursor re-converges on the hand. Always anchored (bounded offset),
      // never drifts, no clutching. Re-acquired after a lift: re-anchor on the hand, no jump.
      const speed = this.prevHand ? Math.hypot((hand.x - this.prevHand.x) / (b.x1 - b.x0), (hand.y - this.prevHand.y) / (b.y1 - b.y0)) / dt : 0;
      this.lastSpeed = speed;
      const prevTarget = this.prevTarget ?? target;
      const g = precisionGain(speed, this.opts.precision ?? DEFAULT_PRECISION, this.opts.acceleration ?? DEFAULT_ACCELERATION);
      let raw = this.prevHand ? (this.raw ?? this.cursor) : target;
      raw = { x: raw.x + (target.x - prevTarget.x) * g, y: raw.y + (target.y - prevTarget.y) * g };
      // Converge on the hand while it moves (fast = quickly); a resting hand keeps its fine offset.
      const minG = 1 - 0.7 * clamp(this.opts.precision ?? DEFAULT_PRECISION, 0, 1);
      const moving = minG >= 1 ? 1 : (g - minG) / (1 - minG);
      const conv = 0.3 * smoothstep(0.1, 0.9, moving);
      // Re-convergence is rate-limited (never faster than ~60 % of the hand's own motion, plus a gentle
      // glide at the screen edges) so the cursor never JUMPS onto the hand.
      const W = this.viewport.width - 1;
      const H = this.viewport.height - 1;
      const handStep = Math.hypot(target.x - prevTarget.x, target.y - prevTarget.y);
      const edge = target.x <= 0 || target.x >= W || target.y <= 0 || target.y >= H;
      const maxCorr = handStep * 0.6 + (edge ? EDGE_GLIDE_PX_S * dt : 0);
      let cx = (target.x - raw.x) * (edge ? Math.max(conv, 0.35) : conv);
      let cy = (target.y - raw.y) * (edge ? Math.max(conv, 0.35) : conv);
      const cl = Math.hypot(cx, cy);
      if (cl > maxCorr && cl > 0) {
        cx *= maxCorr / cl;
        cy *= maxCorr / cl;
      }
      raw = { x: raw.x + cx, y: raw.y + cy };
      const maxOx = this.viewport.width * MAX_OFFSET;
      const maxOy = this.viewport.height * MAX_OFFSET;
      raw = { x: target.x + clamp(raw.x - target.x, -maxOx, maxOx), y: target.y + clamp(raw.y - target.y, -maxOy, maxOy) };
      // Edge assist: within a pixel of a screen edge the cursor lands exactly on it (corners are exact).
      if ((target.x <= 0 || target.x >= W) && Math.abs(raw.x - target.x) < 1.5) raw.x = target.x;
      if ((target.y <= 0 || target.y >= H) && Math.abs(raw.y - target.y) < 1.5) raw.y = target.y;
      this.raw = raw;
      // No dead zone while pinned to a screen edge (corners must land exactly).
      this.cursor = this.deadzone(this.clampToViewport(raw), edge ? 0 : 1);
      this.prevHand = hand;
      this.prevTarget = target;
      this.prevT = tMs;
      return this.cursor;
    }
    if (!this.prevHand) {
      // Re-acquired after a lift (clutch): re-anchor, no jump.
      this.prevHand = hand;
      this.prevTarget = target;
      this.prevT = tMs;
      return this.cursor;
    }
    const dxBox = (hand.x - this.prevHand.x) / (b.x1 - b.x0);
    const dyBox = (hand.y - this.prevHand.y) / (b.y1 - b.y0);
    const speed = Math.hypot(dxBox, dyBox) / dt;
    this.lastSpeed = speed;
    const gain = adaptiveGain(speed, this.opts.sensitivity, this.opts.acceleration ?? DEFAULT_ACCELERATION);
    let x = this.cursor.x + dxBox * this.viewport.width * gain;
    let y = this.cursor.y + dyBox * this.viewport.height * gain;
    if (speed > V_SLOW) {
      // Auto-recentre: while moving, a gentle pull keeps the cursor near where the hand points.
      x += (target.x - x) * DRIFT_PULL;
      y += (target.y - y) * DRIFT_PULL;
    }
    this.cursor = this.deadzone(this.clampToViewport({ x, y }), 1);
    this.prevHand = hand;
    this.prevTarget = target;
    this.prevT = tMs;
    return this.cursor;
  }

  /** Soft dead zone: the shown cursor trails the computed one by at most `deadzonePx` (tremor never moves it). */
  private deadzone(next: Point, scale: number): Point {
    const dz = clamp(this.opts.deadzonePx ?? DEFAULT_POINTER_DEADZONE, 0, 40) * scale;
    const cur = this.cursor;
    if (!cur || dz <= 0) return next;
    const dx = next.x - cur.x;
    const dy = next.y - cur.y;
    const d = Math.hypot(dx, dy);
    if (d <= dz) return cur;
    const k = (d - dz) / d;
    return { x: cur.x + dx * k, y: cur.y + dy * k };
  }

  private clampToViewport(p: Point): Point {
    return { x: clamp(p.x, 0, this.viewport.width - 1), y: clamp(p.y, 0, this.viewport.height - 1) };
  }
}

/**
 * Calibration recorder: the user sweeps the hand around the area they want to
 * use; the reach box is the 5th–95th percentile of the samples (robust to a
 * stray detection) plus a small margin.
 */
export function calibrationFromSamples(samples: Point[]): CalibrationBox | null {
  if (samples.length < 20) return null;
  const xs = samples.map((p) => p.x).sort((a, b) => a - b);
  const ys = samples.map((p) => p.y).sort((a, b) => a - b);
  const q = (arr: number[], f: number) => arr[Math.min(arr.length - 1, Math.max(0, Math.round(f * (arr.length - 1))))];
  const margin = 0.02;
  return normaliseCalibration({
    x0: q(xs, 0.05) + margin,
    x1: q(xs, 0.95) - margin,
    y0: q(ys, 0.05) + margin,
    y1: q(ys, 0.95) - margin,
  });
}

/**
 * Guided calibration: a relaxed REST pose (elbow rested, any palm angle) plus a trace of the user's
 * EASY reach. The box spans the traced reach (robust 5th–95th percentiles) and is centred on the rest
 * point, so rest = screen centre and each side's easy reach = that screen edge.
 */
export function guidedCalibration(rest: Point[], reach: Point[], hand?: "left" | "right" | null): CalibrationBox | null {
  if (rest.length < 8 || reach.length < 20) return null;
  const med = (a: number[]) => {
    const s = [...a].sort((x, y) => x - y);
    return s[Math.floor(s.length / 2)];
  };
  const cx = med(rest.map((p) => p.x));
  const cy = med(rest.map((p) => p.y));
  const xs = reach.map((p) => p.x).sort((a, b) => a - b);
  const ys = reach.map((p) => p.y).sort((a, b) => a - b);
  const q = (arr: number[], f: number) => arr[Math.min(arr.length - 1, Math.max(0, Math.round(f * (arr.length - 1))))];
  const m = 0.015;
  // Each side reaches at least 0.06 of the frame from rest (a tiny trace must not create hyper gain).
  const x0 = Math.min(q(xs, 0.05) + m, cx - 0.06);
  const x1 = Math.max(q(xs, 0.95) - m, cx + 0.06);
  const y0 = Math.min(q(ys, 0.05) + m, cy - 0.06);
  const y1 = Math.max(q(ys, 0.95) - m, cy + 0.06);
  return normaliseCalibration({ x0, x1, y0, y1, cx, cy, hand: hand ?? undefined });
}

/** One-gesture recentre: move the box (same size and shape) so its rest point sits at `hand`. */
export function recenterCalibration(b: CalibrationBox, hand: Point): CalibrationBox {
  const cx = b.cx ?? (b.x0 + b.x1) / 2;
  const cy = b.cy ?? (b.y0 + b.y1) / 2;
  let dx = hand.x - cx;
  let dy = hand.y - cy;
  // Keep the whole box inside the camera frame.
  dx = clamp(dx, -b.x0, 1 - b.x1);
  dy = clamp(dy, -b.y0, 1 - b.y1);
  return normaliseCalibration({ ...b, x0: b.x0 + dx, x1: b.x1 + dx, y0: b.y0 + dy, y1: b.y1 + dy, cx: b.cx !== undefined ? b.cx + dx : undefined, cy: b.cy !== undefined ? b.cy + dy : undefined });
}
