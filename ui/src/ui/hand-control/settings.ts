/**
 * Hand control settings — local to this browser (camera choice and reach box
 * are per-device). The ON state is deliberately NOT persisted: hand control
 * always starts OFF after a reload.
 */
import {
  DEFAULT_ACCELERATION,
  DEFAULT_CALIBRATION,
  DEFAULT_EDGE_MARGIN,
  DEFAULT_POINTER_DEADZONE,
  DEFAULT_PRECISION,
  LEGACY_DEFAULT_CALIBRATION,
  normaliseCalibration,
  type CalibrationBox,
  type PointerMode,
} from "./pointer-mapper.js";
import { TAP_OFF, TAP_ON } from "./gesture-machine.js";
import { CLICK_METHODS, GESTURE_TRIGGERS, HAND_ACTIONS, type ClickMethod, type GestureMap, type GestureTrigger, type HandAction } from "./types.js";

export const HAND_SETTINGS_KEY = "infinibot.handControl.v1";
/**
 * Bumped when defaults change in a way saved settings must pick up
 * (2 = 12-06 solid pinch + control box; 3 = click methods, precision / dead zone, bigger snap).
 */
export const HAND_SETTINGS_VERSION = 3;
/** Named setting profiles ("Desk", "Couch", …): separate key so a reset never deletes them. */
export const HAND_PROFILES_KEY = "infinibot.handControl.profiles.v1";

export interface HandControlSettings {
  v: number;
  cameraId: string | null;
  handedness: "auto" | "left" | "right";
  /** Selfie view: moving your hand right moves the cursor right. */
  mirror: boolean;
  pointerMode: PointerMode;
  /** 0.4 … 2.5 */
  sensitivity: number;
  /** 0 … 1 (One Euro smoothing) */
  smoothing: number;
  /** 0 … 1: slow-hand gearing for small targets. */
  precision: number;
  /** 0 … 1: how quickly speed restores full gain. */
  acceleration: number;
  /** Pointer dead zone (px): tremor below this never moves a resting cursor. */
  pointerDeadzonePx: number;
  /** How a left click is made. */
  clickMethod: ClickMethod;
  /** Thumb-tap start / release (thumb → side of index, hand sizes). */
  tapThreshold: number;
  tapRelease: number;
  /** Air-tap dip depth (index length / hand size). */
  airTapDepth: number;
  /** Thumb-to-finger distance (hand sizes) that starts a pinch. */
  pinchThreshold: number;
  /** Distance that ends it (hysteresis, > threshold). */
  pinchRelease: number;
  /** Hold the pinch still this long before a move becomes a drag. */
  dragHoldMs: number;
  /** Dead zone (px) a held pinch must move past to drag. */
  dragDeadzonePx: number;
  /** Edge assist: share of the control box that pins to the screen edges. */
  edgeMargin: number;
  /** Magnetic snap: a click lands on the nearest clickable within this radius (px). 0 = off. */
  snapRadius: number;
  /** Soft tick on pinch / drag lock. */
  sound: boolean;
  /** Below this tracking confidence nothing is clicked. */
  minConfidence: number;
  /** Model processor: auto = GPU when a real GPU is present, else WASM CPU. */
  delegate: "auto" | "gpu" | "cpu";
  dwell: { enabled: boolean; ms: number };
  calibration: CalibrationBox;
  gestures: GestureMap;
  overlay: { skeleton: boolean; preview: boolean; legend: boolean; fps: boolean };
}

export const DEFAULT_GESTURES: GestureMap = {
  indexPinch: "click",
  middlePinch: "rightClick",
  ringPinch: "zoom",
  pinkyPinch: "openHud",
  twoFinger: "scroll",
  thumbsUp: "voice",
  // Pause is a deliberate thumbs-down: an open palm is how people aim, so holding it still must not pause.
  thumbsDown: "pause",
  palmHold: "none",
  fistHold: "off",
  swipeLeft: "back",
  swipeRight: "none",
};

export const DEFAULT_HAND_SETTINGS: HandControlSettings = {
  v: HAND_SETTINGS_VERSION,
  cameraId: null,
  handedness: "auto",
  mirror: true,
  pointerMode: "absolute",
  // High gain: a hand-sized wrist/finger movement (~20 % of the camera frame) crosses the whole screen.
  sensitivity: 2.2,
  smoothing: 0.5,
  precision: DEFAULT_PRECISION,
  acceleration: DEFAULT_ACCELERATION,
  pointerDeadzonePx: DEFAULT_POINTER_DEADZONE,
  clickMethod: "pinch",
  tapThreshold: TAP_ON,
  tapRelease: TAP_OFF,
  airTapDepth: 0.35,
  pinchThreshold: 0.33,
  pinchRelease: 0.52,
  dragHoldMs: 350,
  dragDeadzonePx: 48,
  edgeMargin: DEFAULT_EDGE_MARGIN,
  // Bigger effective hit targets: a press within 36 px of a button lands on it.
  snapRadius: 36,
  sound: false,
  minConfidence: 0.6,
  delegate: "auto",
  dwell: { enabled: false, ms: 900 },
  calibration: DEFAULT_CALIBRATION,
  gestures: DEFAULT_GESTURES,
  overlay: { skeleton: true, preview: true, legend: true, fps: true },
};

export const TRIGGER_LABELS: Record<GestureTrigger, string> = {
  indexPinch: "Thumb + index pinch",
  middlePinch: "Thumb + middle pinch",
  ringPinch: "Thumb + ring pinch (hold, move up/down)",
  pinkyPinch: "Thumb + pinky pinch",
  twoFinger: "Two fingers up (move up/down)",
  thumbsUp: "Thumbs up (hold)",
  thumbsDown: "Thumbs down (hold)",
  palmHold: "Open palm (hold still)",
  fistHold: "Fist (hold)",
  swipeLeft: "Open palm swipe left",
  swipeRight: "Open palm swipe right",
};

export const ACTION_LABELS: Record<HandAction, string> = {
  click: "Click · double · hold-to-drag",
  rightClick: "Right click",
  scroll: "Scroll",
  zoom: "Zoom",
  back: "Back",
  forward: "Forward",
  openHud: "Open HUD orb",
  voice: "Start voice",
  pause: "Pause / resume",
  recenter: "Re-centre control box on hand",
  off: "Turn hand control off",
  none: "Nothing",
};

function num(v: unknown, lo: number, hi: number, dflt: number): number {
  const n = typeof v === "number" && Number.isFinite(v) ? v : dflt;
  return Math.min(hi, Math.max(lo, n));
}

export function sanitizeGestures(raw: unknown): GestureMap {
  const out: GestureMap = { ...DEFAULT_GESTURES };
  if (raw && typeof raw === "object") {
    for (const t of GESTURE_TRIGGERS) {
      const a = (raw as Record<string, unknown>)[t];
      if (typeof a === "string" && (HAND_ACTIONS as readonly string[]).includes(a)) out[t] = a as HandAction;
    }
  }
  // Safety: there must always be a gesture-free way out AND at least one gesture
  // that turns it off. If a remap removed every "off", restore the fist.
  if (!GESTURE_TRIGGERS.some((t) => out[t] === "off")) out.fistHold = "off";
  return out;
}

export function sanitizeSettings(raw: unknown): HandControlSettings {
  const r = (raw && typeof raw === "object" ? { ...(raw as object) } : {}) as Partial<HandControlSettings> & Record<string, unknown>;
  const d = DEFAULT_HAND_SETTINGS;
  const dwell = (r.dwell ?? {}) as Partial<HandControlSettings["dwell"]>;
  const ov = (r.overlay ?? {}) as Partial<HandControlSettings["overlay"]>;
  let cal = r.calibration as CalibrationBox | undefined;
  const calOk = cal && [cal.x0, cal.y0, cal.x1, cal.y1].every((v) => typeof v === "number" && Number.isFinite(v));
  // Saved before v2: pick up the new pointer / pinch defaults (the old ones are what failed in real-hand
  // tests). A box the user calibrated themselves is kept; the old default box is upgraded.
  // v2 → v3: the old default snap radius grows to the new default (a user-chosen value is kept).
  if (r.v === 2 && r.snapRadius === 28) delete r.snapRadius;
  const legacy = r.v !== HAND_SETTINGS_VERSION && r.v !== 2;
  if (legacy) {
    for (const k of ["pointerMode", "sensitivity", "pinchThreshold", "pinchRelease", "minConfidence", "dragHoldMs", "dragDeadzonePx"] as const) delete r[k];
    const L = LEGACY_DEFAULT_CALIBRATION;
    if (calOk && cal && Math.abs(cal.x0 - L.x0) + Math.abs(cal.y0 - L.y0) + Math.abs(cal.x1 - L.x1) + Math.abs(cal.y1 - L.y1) < 0.02) cal = undefined;
  }
  const pinchThreshold = num(r.pinchThreshold, 0.15, 0.6, d.pinchThreshold);
  return {
    v: HAND_SETTINGS_VERSION,
    cameraId: typeof r.cameraId === "string" && r.cameraId ? r.cameraId : null,
    handedness: r.handedness === "left" || r.handedness === "right" ? r.handedness : "auto",
    mirror: typeof r.mirror === "boolean" ? r.mirror : d.mirror,
    pointerMode: r.pointerMode === "adaptive" ? "adaptive" : "absolute",
    sensitivity: num(r.sensitivity, 0.4, 2.5, d.sensitivity),
    smoothing: num(r.smoothing, 0, 1, d.smoothing),
    precision: num(r.precision, 0, 1, d.precision),
    acceleration: num(r.acceleration, 0, 1, d.acceleration),
    pointerDeadzonePx: num(r.pointerDeadzonePx, 0, 20, d.pointerDeadzonePx),
    clickMethod: (CLICK_METHODS as readonly string[]).includes(r.clickMethod as string) ? (r.clickMethod as ClickMethod) : d.clickMethod,
    tapThreshold: num(r.tapThreshold, 0.08, 0.5, d.tapThreshold),
    tapRelease: Math.max(num(r.tapThreshold, 0.08, 0.5, d.tapThreshold) + 0.05, num(r.tapRelease, 0.12, 0.8, d.tapRelease)),
    airTapDepth: num(r.airTapDepth, 0.15, 0.7, d.airTapDepth),
    pinchThreshold,
    pinchRelease: Math.max(pinchThreshold + 0.06, num(r.pinchRelease, 0.2, 0.9, Math.max(d.pinchRelease, pinchThreshold * 1.5))),
    dragHoldMs: num(r.dragHoldMs, 150, 1200, d.dragHoldMs),
    dragDeadzonePx: num(r.dragDeadzonePx, 12, 160, d.dragDeadzonePx),
    edgeMargin: num(r.edgeMargin, 0, 0.2, d.edgeMargin),
    snapRadius: num(r.snapRadius, 0, 80, d.snapRadius),
    sound: r.sound === true,
    minConfidence: num(r.minConfidence, 0.5, 0.95, d.minConfidence),
    delegate: r.delegate === "gpu" || r.delegate === "cpu" ? r.delegate : "auto",
    dwell: { enabled: dwell.enabled === true, ms: num(dwell.ms, 400, 2500, d.dwell.ms) },
    calibration: cal && calOk ? normaliseCalibration(cal) : d.calibration,
    gestures: sanitizeGestures(r.gestures),
    overlay: {
      skeleton: ov.skeleton !== false,
      preview: ov.preview !== false,
      legend: ov.legend !== false,
      fps: ov.fps !== false,
    },
  };
}

export function loadHandSettings(storage: Pick<Storage, "getItem"> | null = typeof localStorage === "undefined" ? null : localStorage): HandControlSettings {
  try {
    const raw = storage?.getItem(HAND_SETTINGS_KEY);
    return sanitizeSettings(raw ? JSON.parse(raw) : null);
  } catch {
    return sanitizeSettings(null);
  }
}

export function saveHandSettings(s: HandControlSettings, storage: Pick<Storage, "setItem"> | null = typeof localStorage === "undefined" ? null : localStorage): void {
  try {
    storage?.setItem(HAND_SETTINGS_KEY, JSON.stringify(sanitizeSettings(s)));
  } catch {
    /* private mode / quota — settings just don't persist */
  }
}

/**
 * Pinch calibration: the user's relaxed (open) and pinched index-pinch ratios → threshold / release.
 * Uses robust percentiles (closed p80, open p20); null when the two don't separate.
 */
export function pinchThresholdsFromSamples(open: number[], pinch: number[]): { threshold: number; release: number } | null {
  if (open.length < 8 || pinch.length < 8) return null;
  const q = (arr: number[], f: number) => {
    const a = [...arr].sort((x, y) => x - y);
    return a[Math.min(a.length - 1, Math.max(0, Math.round(f * (a.length - 1))))];
  };
  const closed = q(pinch, 0.8);
  const relaxed = q(open, 0.2);
  const gap = relaxed - closed;
  if (!(gap > 0.12)) return null;
  const threshold = Math.min(0.6, Math.max(0.15, closed + gap * 0.35));
  const release = Math.min(0.9, Math.max(threshold + 0.06, closed + gap * 0.65));
  return { threshold: Math.round(threshold * 100) / 100, release: Math.round(release * 100) / 100 };
}

/**
 * Click-gesture calibration from the guided wizard: the user's relaxed readings and the per-press
 * MINIMUM of each deliberate press (5 presses). Start = 40 % of the way from the weakest press to the
 * relaxed level, release = 70 % — so even the user's weakest press clears the start level with margin.
 */
export function clickLevelsFromPresses(open: number[], pressMins: number[], bounds: { lo: number; hi: number } = { lo: 0.12, hi: 0.6 }): { threshold: number; release: number } | null {
  if (open.length < 8 || pressMins.length < 3) return null;
  const q = (arr: number[], f: number) => {
    const a = [...arr].sort((x, y) => x - y);
    return a[Math.min(a.length - 1, Math.max(0, Math.round(f * (a.length - 1))))];
  };
  const weakest = Math.max(...pressMins);
  const relaxed = q(open, 0.15);
  const gap = relaxed - weakest;
  if (!(gap > 0.1)) return null;
  const threshold = Math.min(bounds.hi, Math.max(bounds.lo, weakest + gap * 0.4));
  const release = Math.min(0.9, Math.max(threshold + 0.06, weakest + gap * 0.7));
  return { threshold: Math.round(threshold * 100) / 100, release: Math.round(release * 100) / 100 };
}

/** Setting profiles: everything except the camera choice, saved under a name. */
export interface HandProfile {
  name: string;
  savedAt: number;
  settings: Omit<HandControlSettings, "cameraId">;
}

export function loadProfiles(storage: Pick<Storage, "getItem"> | null = typeof localStorage === "undefined" ? null : localStorage): HandProfile[] {
  try {
    const raw = JSON.parse(storage?.getItem(HAND_PROFILES_KEY) ?? "[]") as unknown;
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((p): p is HandProfile => !!p && typeof (p as HandProfile).name === "string" && !!(p as HandProfile).settings)
      .slice(0, 12)
      .map((p) => {
        const { cameraId: _c, ...rest } = sanitizeSettings(p.settings);
        void _c;
        return { name: p.name.slice(0, 40), savedAt: Number(p.savedAt) || 0, settings: rest };
      });
  } catch {
    return [];
  }
}

export function saveProfiles(list: HandProfile[], storage: Pick<Storage, "setItem"> | null = typeof localStorage === "undefined" ? null : localStorage): void {
  try {
    storage?.setItem(HAND_PROFILES_KEY, JSON.stringify(list.slice(0, 12)));
  } catch {
    /* quota */
  }
}

/** Upsert a profile by name (case-insensitive). */
export function upsertProfile(list: HandProfile[], name: string, s: HandControlSettings, now = Date.now()): HandProfile[] {
  const clean = name.trim().slice(0, 40) || "Profile";
  const { cameraId: _c, ...rest } = sanitizeSettings(s);
  void _c;
  const p: HandProfile = { name: clean, savedAt: now, settings: rest };
  const i = list.findIndex((x) => x.name.toLowerCase() === clean.toLowerCase());
  return i >= 0 ? list.map((x, j) => (j === i ? p : x)) : [...list, p].slice(-12);
}
