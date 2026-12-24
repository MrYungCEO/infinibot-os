/**
 * Hand control — shared types.
 *
 * Pipeline (all on-device, nothing leaves the machine):
 *
 *   LandmarkSource (camera → worker → MediaPipe Hand Landmarker, or a scripted/recorded source in tests)
 *     → HandFrame (21 landmarks per hand, normalised image coords)
 *     → hand-features (pose + pinch ratios, mirrored to the user's view)
 *     → One Euro filter + PointerMapper (adaptive gain) → screen point
 *     → GestureMachine (debounce / hysteresis / holds / confidence gate) → HandEvent[]
 *     → HandInputBridge (DOM today; desktop/OS later) + overlay
 */

/** One landmark, normalised to the camera image: x,y in [0,1], z relative depth. */
export interface Landmark {
  x: number;
  y: number;
  z?: number;
}

export type Handedness = "left" | "right";

export interface DetectedHand {
  /** 21 MediaPipe hand landmarks (wrist = 0, thumb 1-4, index 5-8, middle 9-12, ring 13-16, pinky 17-20). */
  landmarks: Landmark[];
  /** The person's hand (already corrected for MediaPipe's selfie-label convention). */
  handedness: Handedness;
  /** Handedness classifier score — used as the tracking confidence (0..1). */
  score: number;
}

export interface HandFrame {
  /** ms timestamp (performance.now() clock). */
  t: number;
  /** Source image size (used for aspect-correct distances). */
  width: number;
  height: number;
  hands: DetectedHand[];
  /** Model inference time for this frame, ms (0 for scripted sources). */
  inferMs?: number;
}

/** Discrete hand shapes the classifier recognises. */
export type HandPose = "point" | "openPalm" | "fist" | "twoFinger" | "thumbsUp" | "thumbsDown" | "other";

/** Things the user can do with a hand; each is remappable to an action. */
export const GESTURE_TRIGGERS = [
  "indexPinch",
  "middlePinch",
  "ringPinch",
  "pinkyPinch",
  "twoFinger",
  "thumbsUp",
  "thumbsDown",
  "palmHold",
  "fistHold",
  "swipeLeft",
  "swipeRight",
] as const;
export type GestureTrigger = (typeof GESTURE_TRIGGERS)[number];

export const HAND_ACTIONS = [
  "click",
  "rightClick",
  "scroll",
  "zoom",
  "back",
  "forward",
  "openHud",
  "voice",
  "pause",
  "recenter",
  "off",
  "none",
] as const;
export type HandAction = (typeof HAND_ACTIONS)[number];

export type GestureMap = Record<GestureTrigger, HandAction>;

/**
 * How a left click is made (user-selectable):
 *  - pinch: thumb + index tips touch, release = click, hold still then move = drag
 *  - thumbTap: thumb presses the SIDE of the index finger (index keeps pointing, hand barely moves)
 *  - airTap: index finger dips forward and back up (like tapping a glass pane); no drag
 *  - dwell: hold the cursor still on a target (pinch still works too)
 */
export const CLICK_METHODS = ["pinch", "thumbTap", "airTap", "dwell"] as const;
export type ClickMethod = (typeof CLICK_METHODS)[number];

export interface Point {
  x: number;
  y: number;
}

/** What the gesture machine asks the bridge / app to do. */
export type HandEvent =
  | { type: "move"; x: number; y: number }
  | { type: "click"; x: number; y: number; count: 1 | 2; via: "pinch" | "dwell" | "thumbTap" | "airTap" }
  /** A click pinch was confirmed: the cursor is frozen at (x, y) (host may snap it to a nearby target). */
  | { type: "pinchDown"; x: number; y: number }
  /** The pinch was held still long enough: the next move past the dead zone starts a drag. */
  | { type: "dragArmed"; x: number; y: number }
  /** The pinch wandered far before arming a drag: no click on release. */
  | { type: "clickCancelled"; x: number; y: number }
  | { type: "rightClick"; x: number; y: number }
  | { type: "dragStart"; x: number; y: number }
  | { type: "dragMove"; x: number; y: number }
  | { type: "dragEnd"; x: number; y: number; cancelled: boolean }
  | { type: "scroll"; x: number; y: number; dx: number; dy: number }
  | { type: "zoom"; x: number; y: number; factor: number }
  | { type: "back" }
  | { type: "forward" }
  | { type: "openHud" }
  | { type: "voice" }
  | { type: "pause"; paused: boolean }
  /** One-gesture recentre: move the control box so it is centred on the hand's current position. */
  | { type: "recenter" }
  | { type: "off"; reason: "gesture" | "key" | "button" };

/** Overlay-facing state, recomputed every frame. */
export type MachineMode =
  | "noHand"
  | "lowConfidence"
  | "tracking"
  | "pressed"
  | "dragReady"
  | "dragging"
  | "scrolling"
  | "zooming"
  | "paused";

export interface MachineState {
  mode: MachineMode;
  cursor: Point | null;
  pose: HandPose | null;
  /** Active trigger (pinch / hold) if any. */
  trigger: GestureTrigger | null;
  /** 0..1 progress of a hold gesture or dwell click. */
  holdProgress: number;
  holdLabel: string | null;
  dwellProgress: number;
  confidence: number;
  handedness: Handedness | null;
  /** Live click-gesture reading for the test pad: the ratio and its start / release levels. */
  click: { method: ClickMethod; ratio: number; on: number; off: number } | null;
}
