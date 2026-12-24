/**
 * One Euro filter (Casiez, Roussel, Vogel — CHI 2012): a low-pass filter whose
 * cutoff rises with speed. Slow hand = heavy smoothing (no jitter on a held
 * cursor); fast hand = light smoothing (little lag on a flick).
 *
 * Units here: values are normalised image coordinates (0..1), time in ms.
 */

function alpha(cutoffHz: number, dtSec: number): number {
  const tau = 1 / (2 * Math.PI * cutoffHz);
  return 1 / (1 + tau / dtSec);
}

export interface OneEuroParams {
  /** Hz. Lower = smoother at rest. */
  minCutoff: number;
  /** Speed coefficient. Higher = less lag when moving fast. */
  beta: number;
  /** Hz, cutoff for the derivative. */
  dCutoff: number;
}

export const DEFAULT_ONE_EURO: OneEuroParams = { minCutoff: 1.1, beta: 9, dCutoff: 1.0 };

export class OneEuroFilter {
  private x: number | null = null;
  private dx = 0;
  private lastT: number | null = null;
  constructor(public params: OneEuroParams = DEFAULT_ONE_EURO) {}

  reset(): void {
    this.x = null;
    this.dx = 0;
    this.lastT = null;
  }

  filter(value: number, tMs: number): number {
    if (this.x === null || this.lastT === null) {
      this.x = value;
      this.lastT = tMs;
      return value;
    }
    // Guard against duplicate / out-of-order timestamps (scripted sources).
    const dt = Math.max((tMs - this.lastT) / 1000, 1 / 240);
    this.lastT = tMs;
    const rawDx = (value - this.x) / dt;
    const aD = alpha(this.params.dCutoff, dt);
    this.dx = aD * rawDx + (1 - aD) * this.dx;
    const cutoff = this.params.minCutoff + this.params.beta * Math.abs(this.dx);
    const a = alpha(cutoff, dt);
    this.x = a * value + (1 - a) * this.x;
    return this.x;
  }
}

export class OneEuroFilter2D {
  private fx: OneEuroFilter;
  private fy: OneEuroFilter;
  constructor(params: OneEuroParams = DEFAULT_ONE_EURO) {
    this.fx = new OneEuroFilter({ ...params });
    this.fy = new OneEuroFilter({ ...params });
  }
  setParams(params: OneEuroParams): void {
    this.fx.params = { ...params };
    this.fy.params = { ...params };
  }
  reset(): void {
    this.fx.reset();
    this.fy.reset();
  }
  filter(p: { x: number; y: number }, tMs: number): { x: number; y: number } {
    return { x: this.fx.filter(p.x, tMs), y: this.fy.filter(p.y, tMs) };
  }
}

/** Smoothing setting 0..1 (UI slider) → filter params. 0.5 = defaults. */
export function oneEuroFromSmoothing(smoothing: number): OneEuroParams {
  const s = Math.min(1, Math.max(0, smoothing));
  // More smoothing → lower resting cutoff, slightly lower beta.
  const minCutoff = 2.6 * Math.pow(0.18, s); // 2.6 Hz (s=0) … 1.1 Hz (s=.5) … 0.47 Hz (s=1)
  const beta = 14 - 10 * s;
  return { minCutoff, beta, dCutoff: 1.0 };
}
