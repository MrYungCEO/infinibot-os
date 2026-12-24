/**
 * Holographic HUD — its own deliberate gestures, read from the hand-control
 * snapshot stream (pose + cursor per frame). Pure; no DOM.
 *
 * The page picker must be hard to trigger by accident, so the default is the
 * BLOOM: close the hand into a fist briefly, then spring it open (fist →
 * open palm within a short window, hand roughly still). Aiming with an open
 * hand, pinching, scrolling or a held fist (= hand control off) never matches.
 *
 * Remappable: "bloom" (default), "palmHold" (open palm held still for 2 s),
 * or "none" (button / voice only).
 */
import type { HandPose, Point } from "../hand-control/types.js";

export type PickerGesture = "bloom" | "palmHold" | "none";
export const PICKER_GESTURES: PickerGesture[] = ["bloom", "palmHold", "none"];
export const PICKER_GESTURE_LABELS: Record<PickerGesture, string> = {
  bloom: "Bloom: quick fist, then open hand",
  palmHold: "Open palm held still 2 s",
  none: "Off (button or voice only)",
};

export interface GestureSample {
  t: number;
  pose: HandPose | null;
  cursor: Point | null;
}

export class HoloGestureDetector {
  /** Fist must be seen at least this long (ms)… */
  static FIST_MIN = 160;
  /** …but shorter than this (a long fist is "hand control off"). */
  static FIST_MAX = 650;
  /** Open palm must follow the fist within this window (ms). */
  static OPEN_WINDOW = 650;
  /** Open palm must then stay for this long (ms). */
  static OPEN_CONFIRM = 120;
  static MAX_TRAVEL = 90;
  static PALM_HOLD = 2000;
  static PALM_STILL = 28;
  static COOLDOWN = 1500;

  mode: PickerGesture;
  private fistStart: number | null = null;
  private fistEnd: number | null = null;
  private fistAt: Point | null = null;
  private openStart: number | null = null;
  private palmStart: number | null = null;
  private palmAt: Point | null = null;
  private lastFire = -Infinity;

  constructor(mode: PickerGesture = "bloom") {
    this.mode = mode;
  }

  reset(): void {
    this.fistStart = this.fistEnd = this.openStart = this.palmStart = null;
    this.fistAt = this.palmAt = null;
  }

  /** Returns true on the frame the picker gesture completes. */
  feed(s: GestureSample): boolean {
    if (this.mode === "none") return false;
    if (s.t - this.lastFire < HoloGestureDetector.COOLDOWN) return false;
    return this.mode === "bloom" ? this.bloom(s) : this.palmHold(s);
  }

  private fire(t: number): boolean {
    this.lastFire = t;
    this.reset();
    return true;
  }

  private bloom(s: GestureSample): boolean {
    const D = HoloGestureDetector;
    if (s.pose === "fist") {
      if (this.fistStart === null) {
        this.fistStart = s.t;
        this.fistAt = s.cursor;
      }
      this.fistEnd = s.t;
      this.openStart = null;
      return false;
    }
    if (this.fistStart === null || this.fistEnd === null) return false;
    // Fist length runs to the first non-fist frame (robust when frames arrive slowly).
    if (this.openStart === null && s.pose === "openPalm") this.fistEnd = Math.max(this.fistEnd, Math.min(s.t, this.fistEnd + 400));
    const fistLen = this.fistEnd - this.fistStart;
    const since = s.t - this.fistEnd;
    if (fistLen > D.FIST_MAX || since > D.OPEN_WINDOW) {
      this.reset();
      return false;
    }
    if (s.pose === "openPalm") {
      if (fistLen < D.FIST_MIN) {
        this.reset();
        return false;
      }
      if (this.fistAt && s.cursor && Math.hypot(s.cursor.x - this.fistAt.x, s.cursor.y - this.fistAt.y) > D.MAX_TRAVEL) {
        this.reset();
        return false;
      }
      if (this.openStart === null) this.openStart = s.t;
      if (s.t - this.openStart >= D.OPEN_CONFIRM) return this.fire(s.t);
      return false;
    }
    // Any other pose in between (pinch, point, two fingers…) cancels; null/other frames are tolerated.
    if (s.pose && s.pose !== "other") this.reset();
    return false;
  }

  private palmHold(s: GestureSample): boolean {
    const D = HoloGestureDetector;
    if (s.pose !== "openPalm" || !s.cursor) {
      this.palmStart = null;
      this.palmAt = null;
      return false;
    }
    if (this.palmStart === null || !this.palmAt || Math.hypot(s.cursor.x - this.palmAt.x, s.cursor.y - this.palmAt.y) > D.PALM_STILL) {
      this.palmStart = s.t;
      this.palmAt = s.cursor;
      return false;
    }
    return s.t - this.palmStart >= D.PALM_HOLD ? this.fire(s.t) : false;
  }
}
