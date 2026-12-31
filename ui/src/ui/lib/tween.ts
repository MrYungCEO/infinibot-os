/**
 * Lightweight zero-dependency MIT tween helper for PixiJS and plain objects.
 *
 * SPDX-License-Identifier: MIT
 * Copyright (c) 2026 Kingly Intelligence Systems, LLC
 *
 * Supports: to, from, fromTo, timeline, killTweensOf (whole target or
 * comma-separated property names), getTweensOf, duration, delay, repeat (-1
 * for infinite), yoyo, timeScale, onUpdate, onComplete, and standard easing
 * names (none/linear, power1/2/3.{in,out,inOut}, sine.{in,out,inOut},
 * back.{in,out,inOut}(overshoot)).
 */

export type EaseFn = (t: number) => number;

export interface TweenVars {
  duration?: number;
  delay?: number;
  repeat?: number;
  yoyo?: boolean;
  ease?: string | EaseFn;
  onUpdate?: () => void;
  onComplete?: () => void;
  [prop: string]: unknown;
}

export interface TimelineOptions {
  onComplete?: () => void;
}

export interface TweenHandle {
  kill(): void;
  timeScale(): number;
  timeScale(scale: number): this;
  isActive(): boolean;
}

export interface TweenTimeline {
  to(target: object, vars: TweenVars): this;
  timeScale(): number;
  timeScale(scale: number): this;
  kill(): void;
  isActive(): boolean;
}

const RESERVED_KEYS = new Set([
  "duration",
  "delay",
  "repeat",
  "yoyo",
  "ease",
  "onUpdate",
  "onComplete",
]);

const DEFAULT_BACK_OVERSHOOT = 1.70158;

export function resolveEase(ease?: string | EaseFn): EaseFn {
  if (typeof ease === "function") return ease;
  const raw = (ease ?? "power1.out").trim();
  const normalized = raw.toLowerCase();

  if (normalized === "none" || normalized === "linear") {
    return (t) => t;
  }

  // back.out / back.out(1.5) / back.in(1.7) / back.inOut(1.5)
  const backMatch = /^back\.(in|out|inout)(?:\(([-+]?[0-9]*\.?[0-9]+)\))?$/.exec(normalized);
  if (backMatch) {
    const dir = backMatch[1];
    const parsed = backMatch[2] !== undefined ? Number(backMatch[2]) : DEFAULT_BACK_OVERSHOOT;
    const s = Number.isFinite(parsed) ? parsed : DEFAULT_BACK_OVERSHOOT;
    if (dir === "out") {
      return (t) => {
        const u = t - 1;
        return 1 + u * u * ((s + 1) * u + s);
      };
    }
    if (dir === "in") {
      return (t) => t * t * ((s + 1) * t - s);
    }
    const s2 = s * 1.525;
    return (t) => {
      const p = t * 2;
      if (p < 1) return 0.5 * (p * p * ((s2 + 1) * p - s2));
      const u = p - 2;
      return 0.5 * (u * u * ((s2 + 1) * u + s2) + 2);
    };
  }

  switch (normalized) {
    case "power1.in":
    case "quad.in":
      return (t) => t * t;
    case "power1.out":
    case "quad.out":
      return (t) => 1 - (1 - t) * (1 - t);
    case "power1.inout":
    case "quad.inout":
      return (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);

    case "power2.in":
    case "cubic.in":
      return (t) => t * t * t;
    case "power2.out":
    case "cubic.out":
      return (t) => 1 - Math.pow(1 - t, 3);
    case "power2.inout":
    case "cubic.inout":
      return (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

    case "power3.in":
    case "quart.in":
      return (t) => t * t * t * t;
    case "power3.out":
    case "quart.out":
      return (t) => 1 - Math.pow(1 - t, 4);
    case "power3.inout":
    case "quart.inout":
      return (t) => (t < 0.5 ? 8 * t * t * t * t : 1 - Math.pow(-2 * t + 2, 4) / 2);

    case "sine.in":
      return (t) => 1 - Math.cos((t * Math.PI) / 2);
    case "sine.out":
      return (t) => Math.sin((t * Math.PI) / 2);
    case "sine.inout":
      return (t) => -(Math.cos(Math.PI * t) - 1) / 2;

    default:
      return (t) => 1 - (1 - t) * (1 - t);
  }
}

interface PropTrack {
  key: string;
  start: number;
  end: number;
}

class ActiveTween implements TweenHandle {
  readonly target: Record<string, unknown>;
  readonly durationMs: number;
  readonly delayMs: number;
  readonly repeat: number;
  readonly yoyo: boolean;
  readonly ease: EaseFn;
  readonly onUpdate?: () => void;
  readonly onComplete?: () => void;

  private readonly pendingProps: Map<string, number>;
  private readonly explicitStart: Map<string, number> | null;
  private tracks: PropTrack[] | null = null;
  private elapsedMs = 0;
  private _timeScale = 1;
  private _killed = false;
  private _completed = false;

  constructor(
    target: object,
    vars: TweenVars,
    explicitStart: Record<string, number> | null = null,
  ) {
    this.target = target as Record<string, unknown>;
    const dur = typeof vars.duration === "number" && Number.isFinite(vars.duration) ? vars.duration : 0.5;
    const del = typeof vars.delay === "number" && Number.isFinite(vars.delay) ? vars.delay : 0;
    this.durationMs = Math.max(0, dur * 1000);
    this.delayMs = Math.max(0, del * 1000);
    this.repeat = typeof vars.repeat === "number" && Number.isFinite(vars.repeat) ? Math.trunc(vars.repeat) : 0;
    this.yoyo = Boolean(vars.yoyo);
    this.ease = resolveEase(vars.ease);
    this.onUpdate = vars.onUpdate;
    this.onComplete = vars.onComplete;

    this.pendingProps = new Map<string, number>();
    for (const [k, v] of Object.entries(vars)) {
      if (RESERVED_KEYS.has(k)) continue;
      if (typeof v === "number" && Number.isFinite(v)) {
        this.pendingProps.set(k, v);
      }
    }
    this.explicitStart = explicitStart ? new Map(Object.entries(explicitStart)) : null;

    if (this.delayMs === 0) {
      this.initTracks();
      if (this.durationMs === 0) {
        this.applyProgress(1, false);
        this.finish();
        return;
      }
    }

    registerTween(this);
  }

  private initTracks(): void {
    if (this.tracks !== null) return;
    const built: PropTrack[] = [];
    for (const [key, end] of this.pendingProps.entries()) {
      let start: number;
      if (this.explicitStart && this.explicitStart.has(key)) {
        start = this.explicitStart.get(key)!;
      } else {
        try {
          const cur = this.target[key];
          start = typeof cur === "number" && Number.isFinite(cur) ? cur : 0;
        } catch {
          this.kill();
          return;
        }
      }
      built.push({ key, start, end });
    }
    this.tracks = built;
  }

  private applyProgress(rawT: number, reverse: boolean): boolean {
    if (!this.tracks) return false;
    const clamped = rawT < 0 ? 0 : rawT > 1 ? 1 : rawT;
    const progress = reverse ? 1 - clamped : clamped;
    const eased = this.ease(progress);
    try {
      for (const track of this.tracks) {
        this.target[track.key] = track.start + (track.end - track.start) * eased;
      }
    } catch {
      this.kill();
      return false;
    }
    if (this.onUpdate) {
      try {
        this.onUpdate();
      } catch {
        // Keep the shared animation loop healthy even if a caller's onUpdate throws.
      }
    }
    return !this._killed;
  }

  private finish(): void {
    if (this._killed || this._completed) return;
    this._completed = true;
    unregisterTween(this);
    if (this.onComplete) {
      try {
        this.onComplete();
      } catch {
        // Keep the shared animation loop healthy even if a caller's onComplete throws.
      }
    }
  }

  step(dtMs: number): void {
    if (this._killed || this._completed) return;
    if (dtMs < 0) return;
    this.elapsedMs += dtMs * this._timeScale;

    if (this.elapsedMs < this.delayMs) {
      return;
    }

    if (this.tracks === null) {
      this.initTracks();
      if (this._killed) return;
    }

    const activeElapsed = this.elapsedMs - this.delayMs;
    if (this.durationMs === 0) {
      if (this.applyProgress(1, false)) {
        this.finish();
      }
      return;
    }

    const totalCycles = this.repeat < 0 ? Infinity : 1 + this.repeat;
    const rawCycle = activeElapsed / this.durationMs;

    if (rawCycle >= totalCycles) {
      const lastCycleIndex = Math.max(0, totalCycles - 1);
      const reverse = this.yoyo && lastCycleIndex % 2 === 1;
      if (this.applyProgress(1, reverse)) {
        this.finish();
      }
      return;
    }

    const cycleIndex = Math.floor(rawCycle);
    const cycleT = rawCycle - cycleIndex;
    const reverse = this.yoyo && cycleIndex % 2 === 1;
    this.applyProgress(cycleT, reverse);
  }

  removeProps(props: ReadonlySet<string>): void {
    for (const p of props) {
      this.pendingProps.delete(p);
    }
    if (this.tracks) {
      this.tracks = this.tracks.filter((t) => !props.has(t.key));
      if (this.tracks.length === 0) {
        this.kill();
      }
    } else if (this.pendingProps.size === 0) {
      this.kill();
    }
  }

  kill(): void {
    if (this._killed) return;
    this._killed = true;
    unregisterTween(this);
  }

  timeScale(): number;
  timeScale(scale: number): this;
  timeScale(scale?: number): number | this {
    if (scale === undefined) return this._timeScale;
    if (Number.isFinite(scale) && scale >= 0) {
      this._timeScale = scale;
    }
    return this;
  }

  isActive(): boolean {
    return !this._killed && !this._completed;
  }
}

interface TimelineStep {
  target: object;
  vars: TweenVars;
}

class SequentialTimeline implements TweenTimeline {
  private readonly steps: TimelineStep[] = [];
  private readonly onComplete?: () => void;
  private cursor = 0;
  private current: TweenHandle | null = null;
  private _timeScale = 1;
  private _killed = false;
  private _completed = false;
  private started = false;

  constructor(opts?: TimelineOptions) {
    this.onComplete = opts?.onComplete;
  }

  to(target: object, vars: TweenVars): this {
    if (this._killed) return this;
    this.steps.push({ target, vars });
    if (!this.started) {
      this.started = true;
      this.runNext();
    }
    return this;
  }

  private runNext(): void {
    if (this._killed) return;
    if (this.cursor >= this.steps.length) {
      this.current = null;
      this._completed = true;
      if (this.onComplete) {
        try {
          this.onComplete();
        } catch {
          // ignore
        }
      }
      return;
    }
    const step = this.steps[this.cursor++];
    const userOnComplete = step.vars.onComplete;
    const tw = new ActiveTween(step.target, {
      ...step.vars,
      onComplete: () => {
        if (userOnComplete) {
          try {
            userOnComplete();
          } catch {
            // ignore
          }
        }
        this.runNext();
      },
    });
    if (this._timeScale !== 1) {
      tw.timeScale(this._timeScale);
    }
    this.current = tw;
  }

  timeScale(): number;
  timeScale(scale: number): this;
  timeScale(scale?: number): number | this {
    if (scale === undefined) return this._timeScale;
    if (Number.isFinite(scale) && scale >= 0) {
      this._timeScale = scale;
      if (this.current) {
        this.current.timeScale(scale);
      }
    }
    return this;
  }

  kill(): void {
    if (this._killed) return;
    this._killed = true;
    this.current?.kill();
    this.current = null;
  }

  isActive(): boolean {
    return !this._killed && !this._completed;
  }
}

// ── Shared Ticker ──────────────────────────────────────────────────────────

const activeTweens = new Set<ActiveTween>();
let tickerHandle: number | ReturnType<typeof setTimeout> | null = null;
let tickerKind: "raf" | "timeout" | null = null;
let lastTickMs: number | null = null;

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function scheduleNextFrame(): void {
  if (tickerHandle !== null || activeTweens.size === 0) return;
  if (typeof globalThis.requestAnimationFrame === "function") {
    tickerKind = "raf";
    tickerHandle = globalThis.requestAnimationFrame(onFrame);
  } else {
    tickerKind = "timeout";
    tickerHandle = setTimeout(() => onFrame(nowMs()), 16);
  }
}

function stopTickerIfIdle(): void {
  if (activeTweens.size > 0 || tickerHandle === null) return;
  if (tickerKind === "raf" && typeof globalThis.cancelAnimationFrame === "function") {
    globalThis.cancelAnimationFrame(tickerHandle as number);
  } else if (tickerKind === "timeout") {
    clearTimeout(tickerHandle as ReturnType<typeof setTimeout>);
  }
  tickerHandle = null;
  tickerKind = null;
  lastTickMs = null;
}

function onFrame(_ts?: number): void {
  tickerHandle = null;
  tickerKind = null;
  const current = nowMs();
  const dt = lastTickMs === null ? 0 : Math.max(0, current - lastTickMs);
  lastTickMs = current;
  stepAll(dt);
  scheduleNextFrame();
}

function stepAll(dtMs: number): void {
  if (activeTweens.size === 0) return;
  // Snapshot because step() may kill or spawn tweens via onComplete.
  const snapshot = Array.from(activeTweens);
  for (const tw of snapshot) {
    tw.step(dtMs);
  }
  stopTickerIfIdle();
}

function registerTween(tw: ActiveTween): void {
  if (activeTweens.size === 0) {
    lastTickMs = nowMs();
  }
  activeTweens.add(tw);
  scheduleNextFrame();
}

function unregisterTween(tw: ActiveTween): void {
  activeTweens.delete(tw);
  stopTickerIfIdle();
}

// ── Public API ─────────────────────────────────────────────────────────────

export function to(target: object, vars: TweenVars): TweenHandle {
  return new ActiveTween(target, vars);
}

export function from(target: object, vars: TweenVars): TweenHandle {
  const rec = target as Record<string, unknown>;
  const endVars: TweenVars = { ...vars };
  const startMap: Record<string, number> = {};
  for (const [key, val] of Object.entries(vars)) {
    if (RESERVED_KEYS.has(key)) continue;
    if (typeof val === "number" && Number.isFinite(val)) {
      let currentEnd = 0;
      try {
        const cur = rec[key];
        currentEnd = typeof cur === "number" && Number.isFinite(cur) ? cur : 0;
        rec[key] = val;
      } catch {
        // ignore destroyed target
      }
      startMap[key] = val;
      endVars[key] = currentEnd;
    }
  }
  return new ActiveTween(target, endVars, startMap);
}

export function fromTo(target: object, fromVars: TweenVars, toVars: TweenVars): TweenHandle {
  const rec = target as Record<string, unknown>;
  const startMap: Record<string, number> = {};
  for (const [key, val] of Object.entries(fromVars)) {
    if (RESERVED_KEYS.has(key)) continue;
    if (typeof val === "number" && Number.isFinite(val)) {
      startMap[key] = val;
      try {
        rec[key] = val;
      } catch {
        // ignore destroyed target
      }
    }
  }
  return new ActiveTween(target, toVars, startMap);
}

export function timeline(opts?: TimelineOptions): TweenTimeline {
  return new SequentialTimeline(opts);
}

export function killTweensOf(target: object, props?: string): void {
  const propFilter = props
    ? new Set(
        props
          .split(",")
          .map((p) => p.trim())
          .filter(Boolean),
      )
    : null;
  for (const tw of Array.from(activeTweens)) {
    if (tw.target !== (target as Record<string, unknown>)) continue;
    if (propFilter && propFilter.size > 0) {
      tw.removeProps(propFilter);
    } else {
      tw.kill();
    }
  }
}

export function getTweensOf(target: object): TweenHandle[] {
  const out: TweenHandle[] = [];
  for (const tw of activeTweens) {
    if (tw.target === (target as Record<string, unknown>)) {
      out.push(tw);
    }
  }
  return out;
}

/** Deterministic frame advance helper for unit tests. */
export function __tickTweensForTests(dtMs: number): void {
  stepAll(dtMs);
}

/** Cancel all active tweens and reset scheduler state (unit tests only). */
export function __resetTweensForTests(): void {
  for (const tw of Array.from(activeTweens)) {
    tw.kill();
  }
  stopTickerIfIdle();
}

export const tween = {
  to,
  from,
  fromTo,
  timeline,
  killTweensOf,
  getTweensOf,
  resolveEase,
};

export default tween;
