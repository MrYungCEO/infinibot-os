/**
 * Voice page dynamic lighting.
 *
 * The orb is the light source. Its live state and audio level drive a few
 * CSS custom properties that the glass sheet (voice-glass-styles.ts) turns
 * into light:
 *
 *   --vl-i      0..1   light intensity (idle dim … speaking loud = bright)
 *   --vl-warm   0..1   cool white-blue (idle/listening) → warm gold (speaking)
 *   --vl-px/py  -1..1  pointer parallax for the ambient layer (transform only)
 *   --vl-x/y    px     orb centre relative to each lit panel (on resize only)
 *
 * Cost model (4K at 60 fps):
 *   - one rAF loop, but CSS writes are throttled to ~30 Hz and skipped when
 *     the value moved less than a visible step;
 *   - per-frame writes only reach the handful of light layers (not an
 *     ancestor), and those layers only change opacity/transform, which the
 *     compositor applies without repainting;
 *   - gradient positions (--vl-x/y) change on resize, never per frame;
 *   - the loop sleeps when the tab is hidden and when the light has settled
 *     with no call live.
 *
 * prefers-reduced-motion and the app's low-power mode get static per-state
 * lighting: the tint still says idle / listening / thinking / speaking, but
 * nothing follows the audio, pulses or moves.
 */

export type LightState = "idle" | "listening" | "thinking" | "speaking";

export interface LightTarget {
  /** Intensity 0..1. */
  i: number;
  /** Warmth 0 (cool) .. 1 (warm gold). */
  warm: number;
}

export interface LightSample {
  state: LightState;
  /** The level that drives the light for this state, 0..1. */
  level: number;
  /** A call is live (keep sampling even when the light looks settled). */
  live: boolean;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : Number.isFinite(v) ? v : 0);

/** Where the light wants to be for a state + level (pure). */
export function lightTarget(state: LightState, level: number): LightTarget {
  const l = clamp01(level);
  switch (state) {
    case "speaking":
      return { i: clamp01(0.58 + 0.42 * l), warm: 1 };
    case "thinking":
      return { i: 0.5, warm: 0.55 };
    case "listening":
      return { i: clamp01(0.52 + 0.3 * l), warm: 0.12 };
    default:
      return { i: 0.2, warm: 0 };
  }
}

/** Static lighting (reduced motion / low power): the state's rest level, no audio. */
export function staticLight(state: LightState): LightTarget {
  return lightTarget(state, state === "speaking" ? 0.35 : 0);
}

/** Frame-rate independent ease towards a target (exponential smoothing). */
export function approach(current: number, target: number, dtMs: number, tauMs: number): number {
  if (dtMs <= 0 || tauMs <= 0) return target;
  return current + (target - current) * (1 - Math.exp(-dtMs / tauMs));
}

/** One smoothing step: fast attack, slower release, warmth glides. */
export function stepLight(cur: LightTarget, target: LightTarget, dtMs: number): LightTarget {
  const tau = target.i > cur.i ? 70 : 240;
  return { i: approach(cur.i, target.i, dtMs, tau), warm: approach(cur.warm, target.warm, dtMs, 420) };
}

/** Light layers only need a write when the change would be visible. */
export function lightChanged(a: LightTarget, b: LightTarget, eps = 0.004): boolean {
  return Math.abs(a.i - b.i) > eps || Math.abs(a.warm - b.warm) > eps;
}

/** Orb centre in a panel's own CSS px (gBCR → layout px, so page zoom cancels out). */
export function orbOffsetIn(
  orb: { left: number; top: number; width: number; height: number },
  panel: { left: number; top: number; width: number; height: number },
  panelLayoutWidth: number,
): { x: number; y: number } {
  const scale = panel.width > 0 && panelLayoutWidth > 0 ? panelLayoutWidth / panel.width : 1;
  return {
    x: (orb.left + orb.width / 2 - panel.left) * scale,
    y: (orb.top + orb.height / 2 - panel.top) * scale,
  };
}

const WRITE_EVERY_MS = 33;

function prefersReducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function lowPower(): boolean {
  if (typeof document === "undefined") return false;
  const root = document.documentElement;
  return root.classList.contains("low-power") || root.classList.contains("perf-mode");
}

export class VoiceLighting {
  private raf = 0;
  private lastT = 0;
  private lastWrite = 0;
  private cur: LightTarget = lightTarget("idle", 0);
  private written: LightTarget = { i: -1, warm: -1 };
  private writtenState: LightState | null = null;
  private pointer = { x: 0, y: 0, dirty: false };
  private lights: HTMLElement[] = [];
  private running = false;
  private readonly onVisibility = () => {
    if (document.hidden) this.stopLoop();
    else this.poke();
  };
  private readonly onPointer = (e: PointerEvent) => {
    const w = window.innerWidth || 1;
    const h = window.innerHeight || 1;
    this.pointer.x = clamp01(e.clientX / w) * 2 - 1;
    this.pointer.y = clamp01(e.clientY / h) * 2 - 1;
    this.pointer.dirty = true;
    if (!this.raf && this.motionAllowed()) this.startLoop();
  };

  constructor(
    private readonly host: HTMLElement,
    private readonly sample: () => LightSample,
  ) {}

  connect(): void {
    if (this.running) return;
    this.running = true;
    document.addEventListener("visibilitychange", this.onVisibility);
    this.host.addEventListener("pointermove", this.onPointer, { passive: true });
    this.poke();
  }

  disconnect(): void {
    this.running = false;
    this.stopLoop();
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.host.removeEventListener("pointermove", this.onPointer);
  }

  /** The layers that receive the per-frame properties. */
  setLights(lights: HTMLElement[]): void {
    const same = lights.length === this.lights.length && lights.every((el, i) => el === this.lights[i]);
    if (same) return;
    this.lights = lights;
    this.written = { i: -1, warm: -1 };
    this.writtenState = null;
    this.poke();
  }

  /** Re-aim every panel's light at the orb (call on resize / layout change). */
  measure(orb: Element | null, panels: HTMLElement[]): void {
    if (!orb) return;
    const o = orb.getBoundingClientRect();
    if (o.width === 0 && o.height === 0) return;
    for (const p of panels) {
      const r = p.getBoundingClientRect();
      if (r.width === 0) continue;
      const { x, y } = orbOffsetIn(o, r, p.offsetWidth);
      p.style.setProperty("--vl-x", `${Math.round(x)}px`);
      p.style.setProperty("--vl-y", `${Math.round(y)}px`);
    }
  }

  /** Something changed (call state, layout): wake the loop or apply the static light. */
  poke(): void {
    if (!this.running) return;
    if (!this.motionAllowed()) {
      this.stopLoop();
      const s = this.sample();
      this.write(staticLight(s.state), s.state, true);
      return;
    }
    if (!this.raf && !(typeof document !== "undefined" && document.hidden)) this.startLoop();
  }

  private motionAllowed(): boolean {
    return !prefersReducedMotion() && !lowPower();
  }

  private startLoop(): void {
    this.lastT = 0;
    const tick = (t: number) => {
      this.raf = 0;
      if (!this.running) return;
      const dt = this.lastT ? Math.min(100, t - this.lastT) : 16;
      this.lastT = t;
      const s = this.sample();
      this.cur = stepLight(this.cur, lightTarget(s.state, s.level), dt);
      if (t - this.lastWrite >= WRITE_EVERY_MS) {
        this.lastWrite = t;
        this.write(this.cur, s.state, false);
      }
      const settled = !lightChanged(this.cur, lightTarget(s.state, s.level), 0.002);
      if (s.live || !settled || this.pointer.dirty) this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  private stopLoop(): void {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private write(v: LightTarget, state: LightState, force: boolean): void {
    if (state !== this.writtenState) {
      this.host.dataset.vlState = state;
      this.writtenState = state;
    }
    const lit = force || lightChanged(v, this.written);
    const ptr = this.pointer.dirty;
    if (!lit && !ptr) return;
    const i = v.i.toFixed(3);
    const warm = v.warm.toFixed(3);
    for (const el of this.lights) {
      if (lit) {
        el.style.setProperty("--vl-i", i);
        el.style.setProperty("--vl-warm", warm);
      }
      if (ptr && el.dataset.vlParallax !== undefined) {
        el.style.setProperty("--vl-px", this.pointer.x.toFixed(3));
        el.style.setProperty("--vl-py", this.pointer.y.toFixed(3));
      }
    }
    if (lit) this.written = { ...v };
    this.pointer.dirty = false;
  }
}
