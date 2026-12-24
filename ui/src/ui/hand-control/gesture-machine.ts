/**
 * Gesture state machine: per-frame hand features → discrete, debounced events.
 *
 * Reliability rules (each one has a unit test):
 *  - Pinches use hysteresis (start at `pinchThreshold`, release at
 *    `pinchRelease`) and must hold for ENTER_FRAMES frames to start (one frame
 *    when decisively closed) / EXIT_FRAMES to end (one when decisively open).
 *  - The index pinch wins unless another finger is clearly closer (a real
 *    pinch drags the middle finger along — that used to veto the click).
 *  - Pre-pinch drift is compensated: the press point is where the cursor was
 *    when the fingers STARTED closing, and the cursor stays frozen there.
 *  - A pinch is a CLICK on release. A drag needs a deliberate hold
 *    (`dragHoldMs`, hand still) AND a move past a generous dead zone
 *    (`dragDeadzonePx`). Wandering far before the hold arms cancels the click.
 *  - Nothing new starts when tracking confidence is low; a drag survives a
 *    short dropout (DROP_GRACE_MS) and is then ended cleanly (never left
 *    "mouse down"); a pending click is dropped, never fired.
 *  - Hold gestures (fist, open palm, thumbs up) fire once per hold.
 *  - One-shot actions have a cooldown so a jittery pinch can't double-fire.
 *  - While paused only the pause/off gestures are honoured.
 *  - 12-06 reliability pass: a pinch still FORMING survives a short confidence dip / dropout (fingers
 *    occlude each other exactly at closure); a single-frame landmark spike can't end a pinch (release
 *    needs two open frames unless the camera is slow); a drag needs a DELIBERATE move (speed, or twice
 *    the dead zone), so a slow clicker's drift never turns a click into a drag.
 *  - Click methods: pinch (default), thumb tap (thumb onto the side of the index), air tap (index
 *    dips and comes back) and dwell — selectable per user.
 */
import type { HandFeatures } from "./hand-features.js";
import type {
  GestureMap,
  ClickMethod,
  GestureTrigger,
  HandAction,
  HandEvent,
  HandPose,
  Handedness,
  MachineMode,
  MachineState,
  Point,
} from "./types.js";

export const ENTER_FRAMES = 2;
export const EXIT_FRAMES = 2;
/** Defaults for the click/drag split (settings override them). */
export const DRAG_HOLD_MS = 350;
export const DRAG_DEADZONE_PX = 48;
/** Moving this many dead zones before the drag arms = an aborted pinch (no click). */
const CANCEL_DEADZONES = 3;
/** How far back the press point may be taken from (fingers closing). */
const ONSET_LOOKBACK_MS = 320;
export const DOUBLE_MS = 450;
export const DOUBLE_PX = 36;
export const DROP_GRACE_MS = 280;
export const ONE_SHOT_COOLDOWN_MS = 700;
export const HOLD_MS: Partial<Record<GestureTrigger, number>> = { thumbsUp: 700, thumbsDown: 700, palmHold: 1100, fistHold: 900 };
const SWIPE_WINDOW_MS = 300;
const SWIPE_DIST = 0.26;
/** A swipe is a deliberate flick FROM REST: the open hand must have been roughly still just before it. */
const SWIPE_REST_MS = 300;
const SWIPE_REST_DIST = 0.06;
const HISTORY_MS = SWIPE_WINDOW_MS + SWIPE_REST_MS + 100;
const SWIPE_COOLDOWN_MS = 900;
const STILL_WINDOW_MS = 320;
const STILL_DIST = 0.035;
/** Scroll / zoom are rate-controlled like a joystick: offset from the start point → speed. */
const RATE_DEADZONE = 0.025;
const SCROLL_PX_PER_UNIT = 340;
const SCROLL_MAX_PX = 70;
const ZOOM_PER_UNIT = 1.6;
/** Dwell: the cursor must stay within this radius of the dwell's running centre (tremor-tolerant). */
const DWELL_RADIUS = 24;
/** Thumb-tap levels (thumb tip → side of index, hand sizes). */
export const TAP_ON = 0.2;
export const TAP_OFF = 0.32;
/** Air tap: the index must dip by `airTapDepth` (index length / hand size) and come back within this. */
const AIRTAP_MAX_MS = 650;
const AIRTAP_BASE_MS = 700;
const AIRTAP_COOLDOWN_MS = 260;
/** A drag starts on a deliberate move: faster than this many dead zones per second… */
const DRAG_SPEED_DZ_PER_S = 3;
/** …or further than this many dead zones from the press point. */
const DRAG_FAR_DZ = 4;
/** Drag lock needs a still hand: slower than this many dead zones per second. */
const DRAG_ARM_STILL_DZ_PER_S = 1.5;
/** After a pinch click, a re-press this soon is a release BOUNCE / landmark spike: latched until the hand opens. */
export const BOUNCE_MS = 200;
/** After a dwell click, move just past the dwell radius to arm the next one (holding still never repeats). */
const DWELL_REARM = 26;

const PINCH_TRIGGERS: GestureTrigger[] = ["indexPinch", "middlePinch", "ringPinch", "pinkyPinch"];
const HOLD_TRIGGERS: GestureTrigger[] = ["thumbsUp", "thumbsDown", "palmHold", "fistHold"];
const CONTINUOUS: HandAction[] = ["click", "scroll", "zoom"];

export interface MachineConfig {
  gestures: GestureMap;
  /** Pinch ratio that starts a pinch. */
  pinchThreshold: number;
  /** Pinch ratio that ends it (hysteresis). Default threshold × 1.6. */
  pinchRelease?: number;
  minConfidence: number;
  dwell: { enabled: boolean; ms: number };
  dragHoldMs?: number;
  dragDeadzonePx?: number;
  /** Left-click method (default pinch). */
  clickMethod?: ClickMethod;
  /** Thumb-tap start / release levels. */
  tapThreshold?: number;
  tapRelease?: number;
  /** Air-tap dip depth (index length / hand size). */
  airTapDepth?: number;
}

export interface FrameInput {
  t: number;
  /** null = no hand in frame. */
  features: HandFeatures | null;
  /** Tracking confidence 0..1 (handedness score × plausibility). */
  confidence: number;
  handedness: Handedness | null;
  /** Mapped screen point (already smoothed). null when no hand. */
  cursor: Point | null;
  /**
   * Where the hand points WITHOUT precision gearing / dead zone (absolute mapping). Drag and cancel
   * decisions use it, so display-side gearing (offsets, edge glides) can never fake a fast move.
   */
  intent?: Point | null;
}

function dist(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export class GestureMachine {
  private cfg: MachineConfig;
  private mode: MachineMode = "noHand";
  private paused = false;

  private candidate: GestureTrigger | null = null;
  private candidateFrames = 0;
  private active: GestureTrigger | null = null;
  private releaseFrames = 0;

  private pressPos: Point | null = null;
  private pressT = 0;
  private dragging = false;
  private dragArmed = false;
  private pressCancelled = false;
  private onsetHist: Array<{ t: number; p: Point; r: Record<string, number> }> = [];
  private pressHist: Array<{ t: number; p: Point }> = [];
  private pressIntent: Point | null = null;
  private bendHist: Array<{ t: number; b: number; p: Point }> = [];
  private airDip: { t0: number; base: number; at: Point } | null = null;
  private airUntil = 0;
  private lastFeatures: HandFeatures | null = null;
  private refractUntil = 0;
  private bounceLatched = false;
  /** Frames the click gesture has read open since the last click release (bounce = very few). */
  private openSinceRelease = 0;
  private dwellSum = { x: 0, y: 0, n: 0 };
  private lastClick: { t: number; p: Point } | null = null;

  private rateRef: Point | null = null;
  private holdStart = 0;
  private holdFired = false;

  private lastCursor: Point | null = null;
  private lastEmitted: Point | null = null;
  private lastSeenT = 0;
  private lastPose: HandPose | null = null;
  private lastConfidence = 0;
  private lastHandedness: Handedness | null = null;

  private cooldown = new Map<string, number>();
  private anchorHist: Array<{ t: number; x: number; y: number; pose: HandPose }> = [];
  private swipeUntil = 0;

  private candidateOnset: Point | null = null;
  private prevFrameT = 0;
  private dwellAnchor: Point | null = null;
  private dwellStart = 0;
  private dwellArmed = true;
  /** Where the last dwell click happened: the next dwell arms once the cursor leaves it (never cleared). */
  private dwellRearmFrom: Point | null = null;
  private dwellProgress = 0;

  constructor(cfg: MachineConfig) {
    this.cfg = cfg;
  }

  configure(cfg: Partial<MachineConfig>): void {
    this.cfg = { ...this.cfg, ...cfg };
  }

  isPaused(): boolean {
    return this.paused;
  }

  /** External pause toggle (overlay button / key). */
  setPaused(paused: boolean): HandEvent[] {
    if (this.paused === paused) return [];
    this.paused = paused;
    const out: HandEvent[] = [];
    if (paused) this.abortActive(out, true);
    out.push({ type: "pause", paused });
    return out;
  }

  /** Clean shutdown: never leave a button held down. */
  reset(): HandEvent[] {
    const out: HandEvent[] = [];
    this.abortActive(out, true);
    this.mode = "noHand";
    this.paused = false;
    this.anchorHist = [];
    this.lastCursor = null;
    this.lastEmitted = null;
    return out;
  }

  state(): MachineState {
    let holdProgress = 0;
    let holdLabel: string | null = null;
    if (this.active && HOLD_TRIGGERS.includes(this.active) && !this.holdFired && this.lastSeenT) {
      const ms = HOLD_MS[this.active] ?? 900;
      holdProgress = Math.min(1, Math.max(0, (this.lastSeenT - this.holdStart) / ms));
      holdLabel = this.cfg.gestures[this.active];
    }
    return {
      mode: this.paused && this.mode !== "noHand" ? "paused" : this.mode,
      cursor: this.displayCursor(),
      pose: this.lastPose,
      trigger: this.active,
      holdProgress,
      holdLabel,
      dwellProgress: this.dwellProgress,
      confidence: this.lastConfidence,
      handedness: this.lastHandedness,
      click: this.clickReading(),
    };
  }

  private method(): ClickMethod {
    return this.cfg.clickMethod ?? "pinch";
  }

  /** The live click-gesture value + its levels (test pad / HUD meter). */
  private clickReading(): MachineState["click"] {
    const f = this.lastFeatures;
    if (!f) return null;
    const m = this.method();
    if (m === "airTap") {
      const depth = this.cfg.airTapDepth ?? 0.35;
      const base = this.bendBase(this.lastSeenT);
      return { method: m, ratio: base > 0 ? Math.max(0, base - f.indexBend) : 0, on: depth, off: depth * 0.45 };
    }
    return { method: m, ratio: this.ratioOf(f, "indexPinch"), on: this.onFor("indexPinch"), off: this.releaseFor("indexPinch") };
  }

  private displayCursor(): Point | null {
    if (this.active && this.cfg.gestures[this.active] === "click" && !this.dragging && this.pressPos) return this.pressPos;
    // While a pinch is still being confirmed the cursor already holds at the onset point.
    if (!this.active && this.candidate && PINCH_TRIGGERS.includes(this.candidate) && this.candidateOnset) return this.candidateOnset;
    if (this.rateRef && this.pressPos) return this.pressPos; // scroll / zoom keep the cursor parked
    if (this.airDip) return this.airDip.at; // air tap in progress: frozen where the dip started
    return this.lastCursor;
  }

  update(input: FrameInput): HandEvent[] {
    const out: HandEvent[] = [];
    const { t, features } = input;
    // Fingers occluding each other during a pinch lower the model's confidence: an ACTIVE
    // gesture only needs a reduced bar; nothing NEW starts below the full one.
    // Closing fingers occlude each other and the model's confidence dips exactly then: a pinch that is
    // forming (candidate, or the click gesture already below its release level) only needs the reduced bar.
    const closing = !!features && this.ratios(features).indexPinch < this.releaseFor("indexPinch");
    const dipping = !!features && this.method() === "airTap" && (!!this.airDip || features.indexBend < this.bendBase(t) - (this.cfg.airTapDepth ?? 0.35) * 0.5);
    const forming = (!!this.candidate && PINCH_TRIGGERS.includes(this.candidate)) || closing || dipping;
    const bar = this.active || forming ? Math.min(this.cfg.minConfidence, 0.45) : this.cfg.minConfidence;
    const confident = !!features && !!input.cursor && input.confidence >= bar;

    if (!confident) {
      this.lastConfidence = features ? input.confidence : 0;
      this.lastPose = features?.pose ?? null;
      this.dwellAnchor = null;
      this.dwellProgress = 0;
      // Short dropouts during a press/drag are tolerated; longer ones end it cleanly.
      // A pinch that is still FORMING survives too (the fingers occlude each other right at closure).
      if ((this.active || forming) && t - this.lastSeenT <= DROP_GRACE_MS) return out;
      this.abortActive(out, true);
      if (t - this.lastSeenT > DROP_GRACE_MS) {
        this.airDip = null;
        this.bendHist = [];
      }
      this.mode = features ? "lowConfidence" : "noHand";
      // A brief dip keeps the history (the click point is where the fingers STARTED closing).
      if (t - this.lastSeenT > DROP_GRACE_MS) {
        this.anchorHist = [];
        this.onsetHist = [];
      }
      this.candidateOnset = null;
      return out;
    }

    const f = features!;
    const cursor = input.cursor!;
    this.lastSeenT = t;
    this.lastPose = f.pose;
    this.lastConfidence = input.confidence;
    this.lastHandedness = input.handedness;
    this.lastCursor = cursor;
    this.lastFeatures = f;

    // Anchor history (swipe + stillness).
    this.anchorHist.push({ t, x: f.anchor.x, y: f.anchor.y, pose: f.pose });
    while (this.anchorHist.length && t - this.anchorHist[0].t > Math.max(HISTORY_MS, STILL_WINDOW_MS)) this.anchorHist.shift();

    // ── swipes (events, not held triggers) ──
    if ((!this.active || (this.active === "palmHold" && !this.holdFired)) && t >= this.swipeUntil) {
      const sw = this.detectSwipe(t);
      if (sw) {
        this.swipeUntil = t + SWIPE_COOLDOWN_MS;
        if (this.active) this.clearActive();
        this.fireOneShot(sw, cursor, t, out);
      }
    }

    // Onset history: cursor + pinch ratios, for pre-pinch drift compensation.
    this.onsetHist.push({ t, p: cursor, r: this.ratios(f) });
    while (this.onsetHist.length && t - this.onsetHist[0].t > ONSET_LOOKBACK_MS + 100) this.onsetHist.shift();

    // ── debounced trigger tracking ──
    const raw = this.rawTrigger(f, t);
    if (this.active) {
      if (raw === this.active) {
        this.releaseFrames = 0;
      } else {
        this.releaseFrames += 1;
        // A decisively open hand releases at once on a SLOW camera (≥ 60 ms per frame would add 100+ ms);
        // at normal rates one wide frame is often a landmark spike, so it needs EXIT_FRAMES like any release.
        const slow = this.prevFrameT > 0 && t - this.prevFrameT >= 60;
        const decisive = slow && PINCH_TRIGGERS.includes(this.active) && this.ratioOf(f, this.active) > this.releaseFor(this.active) * 1.25;
        if (this.releaseFrames >= EXIT_FRAMES || decisive) this.endTrigger(cursor, t, out);
      }
    }
    if (!this.active) {
      if (raw && raw === this.candidate) this.candidateFrames += 1;
      else {
        this.candidate = raw;
        this.candidateFrames = raw ? 1 : 0;
        this.candidateOnset = raw && PINCH_TRIGGERS.includes(raw) ? this.onsetPoint(raw, t, cursor) : null;
      }
      // Low-fps cameras (≥ 60 ms per frame): a decisively closed pinch confirms in one frame.
      const lowFps = this.prevFrameT > 0 && t - this.prevFrameT >= 60;
      // Only the click gesture gets this shortcut — secondary pinches (right click…) always need two frames.
      const deep =
        lowFps &&
        !!this.candidate &&
        PINCH_TRIGGERS.includes(this.candidate) &&
        this.ratioOf(f, this.candidate) < this.onFor(this.candidate) * (this.candidate === "indexPinch" ? 0.85 : 0.7);
      // Bounce latch: a click pinch re-closing right after its click is the same press (release bounce or a
      // one-frame landmark spike on a slow camera) — ignore it until the fingers really open.
      const openNow = this.ratios(f).indexPinch > this.releaseFor("indexPinch");
      if (openNow) this.openSinceRelease += 1;
      if (this.bounceLatched && (openNow || t > this.refractUntil + 1500)) this.bounceLatched = false;
      // A deliberate double click opens the fingers for several frames; a bounce / spike for one or two.
      const bounce = t < this.refractUntil && this.openSinceRelease <= 2;
      if (this.candidate === "indexPinch" && this.cfg.gestures.indexPinch === "click" && (this.bounceLatched || (bounce && this.candidateFrames >= 1))) {
        if (bounce) this.bounceLatched = true;
        this.candidate = null;
        this.candidateFrames = 0;
        this.candidateOnset = null;
      }
      if (this.candidate && (this.candidateFrames >= ENTER_FRAMES || deep)) {
        const trig = this.candidate;
        const onset = this.candidateOnset;
        this.candidate = null;
        this.candidateFrames = 0;
        this.candidateOnset = null;
        this.startTrigger(trig, onset ?? cursor, t, out);
      }
    }

    this.prevFrameT = t;

    // ── per-frame work for the active trigger ──
    if (this.active) this.tickActive(f, cursor, t, out, input.intent ?? cursor);

    // ── pointer motion + dwell ──
    if (!this.paused) {
      const shown = this.displayCursor();
      if (shown && !this.dragging && (!this.lastEmitted || dist(shown, this.lastEmitted) > 0.5)) {
        out.push({ type: "move", x: shown.x, y: shown.y });
        this.lastEmitted = shown;
      }
      this.tickDwell(f, cursor, t, out);
      this.tickAirTap(f, cursor, t, out);
    } else {
      this.dwellProgress = 0;
    }

    if (!this.active) this.mode = "tracking";
    return out;
  }

  // ───────────────────────────────────────────────────────────────────────
  /**
   * Per-trigger "closedness" ratios. The index slot carries the selected click gesture: the thumb tap
   * reading in thumb-tap mode, nothing (1) in air-tap mode (the air tap has its own detector).
   */
  private ratios(f: HandFeatures): Record<string, number> {
    const m = this.method();
    return {
      indexPinch: m === "thumbTap" ? Math.min(f.thumbTap, f.pinch.index * (TAP_ON / Math.max(0.05, this.cfg.pinchThreshold))) : m === "airTap" ? 1 : f.pinch.index,
      middlePinch: f.pinch.middle,
      ringPinch: f.pinch.ring,
      pinkyPinch: f.pinch.pinky,
    };
  }

  private onFor(trig: GestureTrigger): number {
    if (trig === "indexPinch" && this.method() === "thumbTap") return this.cfg.tapThreshold ?? TAP_ON;
    return this.cfg.pinchThreshold;
  }

  private releaseFor(trig: GestureTrigger): number {
    if (trig === "indexPinch" && this.method() === "thumbTap") {
      const on = this.cfg.tapThreshold ?? TAP_ON;
      return Math.max(this.cfg.tapRelease ?? TAP_OFF, on + 0.04);
    }
    return this.releaseAt();
  }

  private rawTrigger(f: HandFeatures, t: number): GestureTrigger | null {
    const on = this.cfg.pinchThreshold;
    // Pinches first (they are the precise ones). Keep the current pinch until it opens past its release level.
    const ratios = this.ratios(f);
    const curledFor: Record<string, boolean> = {
      indexPinch: f.curled.index,
      middlePinch: f.curled.middle,
      ringPinch: f.curled.ring,
      pinkyPinch: f.curled.pinky,
    };
    if (this.active && PINCH_TRIGGERS.includes(this.active) && ratios[this.active] < this.releaseFor(this.active)) return this.active;
    // A closed fist (all four fingertips folded into the palm) is never a pinch.
    const fist = f.pose === "fist" || (curledFor.indexPinch && curledFor.middlePinch && curledFor.ringPinch && curledFor.pinkyPinch);
    if (!fist) {
      // The index pinch (click) wins unless another finger is CLEARLY closer: in a real pinch the
      // middle finger curls along and its tip sits next to the thumb too — that must not veto the click.
      const others = PINCH_TRIGGERS.filter((p) => p !== "indexPinch");
      const minOther = Math.min(...others.map((p) => ratios[p]));
      const onI = this.onFor("indexPinch");
      // Thumb tap: the thumb sits on the index's side, so the other tips are never in contention.
      if (ratios.indexPinch < onI && (this.method() === "thumbTap" || ratios.indexPinch <= minOther + 0.06)) return "indexPinch";
      let best: GestureTrigger | null = null;
      let bestR = on;
      for (const p of others) {
        if (curledFor[p]) continue;
        if (ratios[p] < bestR) {
          best = p;
          bestR = ratios[p];
        }
      }
      if (best) {
        // Ambiguity guard for the secondary pinches: the thumb between two fingertips is not decisive.
        const second = Math.min(...PINCH_TRIGGERS.filter((p) => p !== best).map((p) => ratios[p]));
        if (second - bestR < 0.08 && !this.active) return null;
        return best;
      }
      if (ratios.indexPinch < onI) return null; // index closed but another finger equally close: wait
    }
    if (f.pose === "twoFinger") return "twoFinger";
    if (f.pose === "thumbsUp") return "thumbsUp";
    if (f.pose === "thumbsDown") return "thumbsDown";
    if (f.pose === "fist") return "fistHold";
    if (f.pose === "openPalm" && this.cfg.gestures.palmHold !== "none") {
      // Palm hold needs a still hand (a moving open palm is pointing or swiping).
      return this.isStill(t) ? "palmHold" : null;
    }
    return null;
  }

  private releaseAt(): number {
    const on = this.cfg.pinchThreshold;
    const off = this.cfg.pinchRelease ?? on * 1.6;
    return Math.max(off, on + 0.04);
  }

  private ratioOf(f: HandFeatures, trig: GestureTrigger): number {
    switch (trig) {
      case "indexPinch":
        return this.ratios(f).indexPinch;
      case "middlePinch":
        return f.pinch.middle;
      case "ringPinch":
        return f.pinch.ring;
      case "pinkyPinch":
        return f.pinch.pinky;
      default:
        return 1;
    }
  }

  /**
   * Pre-pinch drift compensation: closing the fingers nudges the palm, so the cursor creeps while
   * the pinch forms. The press point is where the cursor was when the fingers were still OPEN
   * (ratio above the release level), walking back at most ONSET_LOOKBACK_MS.
   */
  private onsetPoint(trig: GestureTrigger, t: number, now: Point): Point {
    const off = this.releaseFor(trig);
    let pick: Point = now;
    for (let i = this.onsetHist.length - 1; i >= 0; i -= 1) {
      const h = this.onsetHist[i];
      if (t - h.t > ONSET_LOOKBACK_MS) break;
      pick = h.p;
      if ((h.r[trig] ?? 1) >= off) break;
    }
    return pick;
  }

  /** Host-side magnetic snap: move the frozen press point onto a nearby clickable target. */
  snapPress(p: Point): void {
    if (this.active && this.pressPos && !this.dragging) this.pressPos = p;
  }

  private isStill(t: number): boolean {
    const recent = this.anchorHist.filter((h) => t - h.t <= STILL_WINDOW_MS);
    if (recent.length < 3) return false;
    const xs = recent.map((h) => h.x);
    const ys = recent.map((h) => h.y);
    return Math.max(...xs) - Math.min(...xs) < STILL_DIST && Math.max(...ys) - Math.min(...ys) < STILL_DIST;
  }

  private detectSwipe(t: number): GestureTrigger | null {
    const win = this.anchorHist.filter((h) => t - h.t <= SWIPE_WINDOW_MS);
    if (win.length < 4) return null;
    if (!win.every((h) => h.pose === "openPalm")) return null;
    const dx = win[win.length - 1].x - win[0].x;
    const dy = win[win.length - 1].y - win[0].y;
    if (Math.abs(dx) < SWIPE_DIST || Math.abs(dy) > Math.abs(dx) * 0.5) return null;
    const rest = this.anchorHist.filter((h) => t - h.t > SWIPE_WINDOW_MS && t - h.t <= SWIPE_WINDOW_MS + SWIPE_REST_MS);
    if (rest.length < 3 || !rest.every((h) => h.pose === "openPalm")) return null;
    const rx = rest.map((h) => h.x);
    const ry = rest.map((h) => h.y);
    if (Math.max(...rx) - Math.min(...rx) > SWIPE_REST_DIST || Math.max(...ry) - Math.min(...ry) > SWIPE_REST_DIST) return null;
    const trig: GestureTrigger = dx < 0 ? "swipeLeft" : "swipeRight";
    return this.cfg.gestures[trig] === "none" ? null : trig;
  }

  private allowedWhilePaused(action: HandAction): boolean {
    return action === "pause" || action === "off";
  }

  private startTrigger(trig: GestureTrigger, cursor: Point, t: number, out: HandEvent[]): void {
    const action = this.cfg.gestures[trig];
    if (action === "none") return;
    if (this.paused && !this.allowedWhilePaused(action)) return;
    this.active = trig;
    this.releaseFrames = 0;
    this.dwellAnchor = null;
    this.dwellProgress = 0;
    if (HOLD_TRIGGERS.includes(trig)) {
      this.holdStart = t;
      this.holdFired = false;
      this.mode = "pressed";
      return;
    }
    switch (action) {
      case "click":
        this.pressPos = cursor;
        this.pressT = t;
        this.dragging = false;
        this.dragArmed = false;
        this.pressCancelled = false;
        this.pressHist = [];
        this.pressIntent = null;
        this.mode = "pressed";
        out.push({ type: "pinchDown", x: cursor.x, y: cursor.y });
        this.lastEmitted = null;
        return;
      case "scroll":
        this.rateRef = { ...this.anchorNow() };
        this.pressPos = cursor;
        this.mode = "scrolling";
        return;
      case "zoom":
        this.rateRef = { ...this.anchorNow() };
        this.pressPos = cursor;
        this.mode = "zooming";
        return;
      default:
        this.mode = "pressed";
        this.fireOneShot(trig, cursor, t, out);
    }
  }

  private anchorNow(): Point {
    const h = this.anchorHist[this.anchorHist.length - 1];
    return { x: h?.x ?? 0.5, y: h?.y ?? 0.5 };
  }

  private tickActive(f: HandFeatures, cursor: Point, t: number, out: HandEvent[], intent: Point = cursor): void {
    const trig = this.active!;
    const action = this.cfg.gestures[trig];
    if (HOLD_TRIGGERS.includes(trig)) {
      if (!this.holdFired && t - this.holdStart >= (HOLD_MS[trig] ?? 900)) {
        this.holdFired = true;
        this.fireOneShot(trig, cursor, t, out, true);
      }
      return;
    }
    if (action === "click" && this.pressPos) {
      const dz = this.cfg.dragDeadzonePx ?? DRAG_DEADZONE_PX;
      const holdMs = this.cfg.dragHoldMs ?? DRAG_HOLD_MS;
      // Movement is measured on the hand's intent point (relative to where it was at the press).
      if (!this.pressIntent) this.pressIntent = intent;
      const moved = dist(intent, this.pressIntent);
      this.pressHist.push({ t, p: intent });
      while (this.pressHist.length > 3 && t - this.pressHist[0].t > 240) this.pressHist.shift();
      const h0 = this.pressHist[0];
      const speed = t > h0.t ? dist(intent, h0.p) / ((t - h0.t) / 1000) : 0;
      if (!this.dragging && !this.dragArmed && !this.pressCancelled) {
        // Cancel only a FAST early wander (pinched, then swept away before any hold). A slow clicker's
        // drift is not a cancel: releasing it still clicks where it was pressed.
        if (moved > dz * CANCEL_DEADZONES && t - this.pressT < holdMs * 1.5) {
          // Wandered far without the deliberate hold: neither a click nor a drag.
          this.pressCancelled = true;
          out.push({ type: "clickCancelled", x: this.pressPos.x, y: this.pressPos.y });
        } else if (t - this.pressT >= holdMs && moved <= dz && speed < dz * DRAG_ARM_STILL_DZ_PER_S) {
          // "Hold still, then move": the hand must actually be still to lock a drag.
          this.dragArmed = true;
          this.mode = "dragReady";
          out.push({ type: "dragArmed", x: this.pressPos.x, y: this.pressPos.y });
        }
      }
      // A drag is a DELIBERATE move: past the dead zone AND (moving briskly, or well past it).
      // A slow clicker's drift creeps past the dead zone slowly — that stays a click.
      if (!this.dragging && this.dragArmed && moved > dz && (speed > dz * DRAG_SPEED_DZ_PER_S || moved > dz * DRAG_FAR_DZ)) {
        this.dragging = true;
        this.mode = "dragging";
        out.push({ type: "dragStart", x: this.pressPos.x, y: this.pressPos.y });
        if (dist(cursor, this.pressPos) > 0.5) out.push({ type: "dragMove", x: cursor.x, y: cursor.y });
        this.lastEmitted = cursor;
      } else if (this.dragging && (!this.lastEmitted || dist(cursor, this.lastEmitted) > 0.5)) {
        out.push({ type: "dragMove", x: cursor.x, y: cursor.y });
        this.lastEmitted = cursor;
      }
      return;
    }
    if ((action === "scroll" || action === "zoom") && this.rateRef && this.pressPos) {
      const a = f.anchor;
      const rate = (v: number) => (Math.abs(v) <= RATE_DEADZONE ? 0 : (Math.abs(v) - RATE_DEADZONE) * Math.sign(v));
      const oy = rate(a.y - this.rateRef.y);
      const ox = rate(a.x - this.rateRef.x);
      if (action === "scroll" && (oy || ox)) {
        const clampPx = (v: number) => Math.max(-SCROLL_MAX_PX, Math.min(SCROLL_MAX_PX, v * SCROLL_PX_PER_UNIT));
        out.push({ type: "scroll", x: this.pressPos.x, y: this.pressPos.y, dx: clampPx(ox), dy: clampPx(oy) });
      } else if (action === "zoom" && oy) {
        // Hand up (negative y) = zoom in.
        out.push({ type: "zoom", x: this.pressPos.x, y: this.pressPos.y, factor: Math.exp(-oy * ZOOM_PER_UNIT * 0.25) });
      }
    }
  }

  private endTrigger(cursor: Point, t: number, out: HandEvent[]): void {
    const trig = this.active!;
    const action = this.cfg.gestures[trig];
    if (!HOLD_TRIGGERS.includes(trig) && action === "click" && this.pressPos) {
      // Any release of the click pinch (click, drop or cancel) arms the bounce latch.
      this.refractUntil = t + BOUNCE_MS;
      this.openSinceRelease = 0;
      if (this.dragging) {
        out.push({ type: "dragEnd", x: cursor.x, y: cursor.y, cancelled: false });
      } else if (this.pressCancelled) {
        /* aborted pinch: nothing */
      } else {
        const p = this.pressPos;
        const dbl = this.lastClick && t - this.lastClick.t <= DOUBLE_MS && dist(this.lastClick.p, p) <= DOUBLE_PX;
        out.push({ type: "click", x: p.x, y: p.y, count: dbl ? 2 : 1, via: trig === "indexPinch" && this.method() === "thumbTap" ? "thumbTap" : "pinch" });
        this.lastClick = dbl ? null : { t, p };
        this.refractUntil = t + BOUNCE_MS;
      }
    }
    this.clearActive();
    this.mode = "tracking";
  }

  private abortActive(out: HandEvent[], cancelled: boolean): void {
    if (this.active && this.dragging && this.lastCursor) {
      out.push({ type: "dragEnd", x: this.lastCursor.x, y: this.lastCursor.y, cancelled });
    }
    this.clearActive();
    this.candidate = null;
    this.candidateOnset = null;
    this.candidateFrames = 0;
  }

  private clearActive(): void {
    this.active = null;
    this.releaseFrames = 0;
    this.pressPos = null;
    this.dragging = false;
    this.dragArmed = false;
    this.pressCancelled = false;
    this.rateRef = null;
    this.holdFired = false;
  }

  private fireOneShot(trig: GestureTrigger, cursor: Point, t: number, out: HandEvent[], fromHold = false): void {
    const action = this.cfg.gestures[trig];
    if (action === "none") return;
    if (this.paused && !this.allowedWhilePaused(action)) return;
    const until = this.cooldown.get(action) ?? 0;
    if (t < until) return;
    this.cooldown.set(action, t + ONE_SHOT_COOLDOWN_MS);
    switch (action) {
      case "click":
        out.push({ type: "click", x: cursor.x, y: cursor.y, count: 1, via: "pinch" });
        return;
      case "rightClick":
        out.push({ type: "rightClick", x: cursor.x, y: cursor.y });
        return;
      case "back":
      case "forward":
      case "openHud":
      case "voice":
        out.push({ type: action });
        return;
      case "recenter":
        out.push({ type: "recenter" });
        return;
      case "pause":
        this.paused = !this.paused;
        out.push({ type: "pause", paused: this.paused });
        return;
      case "off":
        out.push({ type: "off", reason: "gesture" });
        return;
      default:
        // Continuous actions (scroll / zoom) mapped onto a hold or swipe: nothing to do once.
        void CONTINUOUS;
        void fromHold;
    }
  }

  private tickDwell(f: HandFeatures, cursor: Point, t: number, out: HandEvent[]): void {
    this.dwellProgress = 0;
    // An open palm is how many people aim, so it only blocks dwell when the palm-hold gesture is in use.
    if (!(this.cfg.dwell.enabled || this.method() === "dwell") || this.active || f.pose === "fist" || (f.pose === "openPalm" && this.cfg.gestures.palmHold !== "none")) {
      this.dwellAnchor = null;
      return;
    }
    if (!this.dwellArmed) {
      // (The anchor itself may be cleared by a dropout or another gesture — the re-arm point never is.)
      if (!this.dwellRearmFrom || dist(cursor, this.dwellRearmFrom) > DWELL_REARM) {
        this.dwellArmed = true;
        this.dwellAnchor = null;
      }
      return;
    }
    if (!this.dwellAnchor || dist(cursor, this.dwellAnchor) > DWELL_RADIUS) {
      this.dwellAnchor = cursor;
      this.dwellStart = t;
      this.dwellSum = { x: cursor.x, y: cursor.y, n: 1 };
      return;
    }
    // The anchor is the running centre of the dwell, so tremor around a point never restarts it.
    this.dwellSum = { x: this.dwellSum.x + cursor.x, y: this.dwellSum.y + cursor.y, n: this.dwellSum.n + 1 };
    this.dwellAnchor = { x: this.dwellSum.x / this.dwellSum.n, y: this.dwellSum.y / this.dwellSum.n };
    this.dwellProgress = Math.min(1, (t - this.dwellStart) / this.cfg.dwell.ms);
    if (this.dwellProgress >= 1) {
      out.push({ type: "click", x: this.dwellAnchor.x, y: this.dwellAnchor.y, count: 1, via: "dwell" });
      this.dwellArmed = false;
      this.dwellRearmFrom = { ...this.dwellAnchor };
      this.dwellProgress = 0;
    }
  }

  /** Highest recent index extension (the finger's resting "up" level), excluding the dip itself. */
  private bendBase(t: number): number {
    let base = 0;
    for (const h of this.bendHist) if (t - h.t <= AIRTAP_BASE_MS && (!this.airDip || h.t < this.airDip.t0)) base = Math.max(base, h.b);
    return base;
  }

  /**
   * Air tap: the index finger dips (tip toward the palm) by `airTapDepth` and comes back up within
   * AIRTAP_MAX_MS → one click where the dip STARTED (the cursor is frozen there meanwhile). The palm
   * anchor doesn't move when only the index bends, so the click lands where you aimed.
   */
  private tickAirTap(f: HandFeatures, cursor: Point, t: number, out: HandEvent[]): void {
    if (this.method() !== "airTap" || this.paused || this.active || f.pose === "fist") {
      this.airDip = null;
      this.bendHist = [];
      return;
    }
    const depth = this.cfg.airTapDepth ?? 0.35;
    this.bendHist.push({ t, b: f.indexBend, p: cursor });
    while (this.bendHist.length && t - this.bendHist[0].t > AIRTAP_BASE_MS + AIRTAP_MAX_MS) this.bendHist.shift();
    if (!this.airDip) {
      const base = this.bendBase(t);
      // Only from a pointing / extended index, and not while another finger is pinching.
      if (base >= 0.62 && f.indexBend <= base - depth && t >= this.airUntil) {
        // Click where the finger STARTED to dip: walk back while it was still near the base.
        let at = cursor;
        for (let i = this.bendHist.length - 1; i >= 0; i -= 1) {
          const h = this.bendHist[i];
          at = h.p;
          if (h.b >= base - depth * 0.3 || t - h.t > 250) break;
        }
        this.airDip = { t0: t, base, at };
      }
      return;
    }
    const dip = this.airDip;
    if (f.indexBend >= dip.base - depth * 0.45) {
      if (t - dip.t0 <= AIRTAP_MAX_MS) {
        out.push({ type: "click", x: dip.at.x, y: dip.at.y, count: 1, via: "airTap" });
        this.airUntil = t + AIRTAP_COOLDOWN_MS;
      }
      this.airDip = null;
    } else if (t - dip.t0 > AIRTAP_MAX_MS * 1.5) {
      // Held bent: not a tap (the user is curling the finger to rest).
      this.airDip = null;
      this.airUntil = t + AIRTAP_COOLDOWN_MS;
    }
  }
}
