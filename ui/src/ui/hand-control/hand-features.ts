/**
 * Landmarks → features the gesture machine reasons about.
 *
 * Everything is scale-free: distances are divided by the palm size
 * (wrist → middle-finger knuckle), so a hand near or far from the camera
 * reads the same. x is aspect-corrected (image width/height) so a 16:9 frame
 * doesn't squash horizontal distances.
 */
import type { DetectedHand, HandPose, Landmark, Point } from "./types.js";

export const LM = {
  WRIST: 0,
  THUMB_CMC: 1,
  THUMB_MCP: 2,
  THUMB_IP: 3,
  THUMB_TIP: 4,
  INDEX_MCP: 5,
  INDEX_PIP: 6,
  INDEX_TIP: 8,
  MIDDLE_MCP: 9,
  MIDDLE_PIP: 10,
  MIDDLE_TIP: 12,
  RING_MCP: 13,
  RING_PIP: 14,
  RING_TIP: 16,
  PINKY_MCP: 17,
  PINKY_PIP: 18,
  PINKY_TIP: 20,
} as const;

/** Hand skeleton edges (for the overlay). */
export const HAND_EDGES: Array<[number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

export interface HandFeatures {
  /** Pointer anchor: palm centre in mirrored, normalised image coords. Stable while pinching. */
  anchor: Point;
  /** Palm size in aspect-corrected units (wrist → middle MCP). */
  palmSize: number;
  /** Rotation-robust hand scale (3D, max of palm length and knuckle span) used for the pinch ratios. */
  handScale: number;
  /** Thumb-tip distance to each fingertip (3D when the model gives z), / handScale. */
  pinch: { index: number; middle: number; ring: number; pinky: number };
  /** Thumb tip → side of the index finger (MCP–PIP segment), / handScale: the "thumb tap" click. */
  thumbTap: number;
  /** Index fingertip → index knuckle, / handScale (~1 extended, ~0.3 folded): the "air tap" click. */
  indexBend: number;
  extended: { thumb: boolean; index: boolean; middle: boolean; ring: boolean; pinky: boolean };
  /** Fingertip folded back into the palm (closer to the wrist than its knuckle). */
  curled: { index: boolean; middle: boolean; ring: boolean; pinky: boolean };
  pose: HandPose;
  /** Thumb tip pointing up (for thumbs-up). */
  thumbUp: boolean;
  thumbDown: boolean;
  /** Plausibility of the detection (0..1): rejects collapsed / exploded skeletons. */
  plausibility: number;
}

function d(a: Landmark, b: Landmark, aspect: number): number {
  return Math.hypot((a.x - b.x) * aspect, a.y - b.y);
}

/** 3D distance: MediaPipe's z is in roughly the same units as x (image width), so it is aspect-scaled too. */
function d3(a: Landmark, b: Landmark, aspect: number): number {
  return Math.hypot((a.x - b.x) * aspect, a.y - b.y, ((a.z ?? 0) - (b.z ?? 0)) * aspect);
}

/** Knuckle span (index MCP → pinky MCP) is ~0.77 palm lengths on a real hand. */
const SPAN_TO_PALM = 1.3;

/** Mirror for a selfie view: the user's right is the screen's right. */
export function mirrorPoint(p: Point, mirror: boolean): Point {
  return mirror ? { x: 1 - p.x, y: p.y } : p;
}

export function computeFeatures(hand: DetectedHand, frame: { width: number; height: number }, mirror = true): HandFeatures | null {
  const L = hand.landmarks;
  if (!L || L.length < 21) return null;
  const aspect = frame.height > 0 ? frame.width / frame.height : 4 / 3;
  const palmSize = d(L[LM.WRIST], L[LM.MIDDLE_MCP], aspect);
  if (!(palmSize > 1e-4)) return null;

  const ratio = (a: number, b: number) => d(L[a], L[b], aspect) / palmSize;
  // Pinch ratios use a scale that survives rotation: tilting the fingers toward the camera shortens
  // the palm LENGTH but not the knuckle SPAN; turning the hand sideways does the opposite. Taking the
  // max of both (in 3D) keeps the ratio steady at any distance, pitch or yaw.
  const handScale = Math.max(d3(L[LM.WRIST], L[LM.MIDDLE_MCP], aspect), d3(L[LM.INDEX_MCP], L[LM.PINKY_MCP], aspect) * SPAN_TO_PALM, palmSize);
  const pr = (a: number, b: number) => d3(L[a], L[b], aspect) / handScale;
  const pinch = {
    index: pr(LM.THUMB_TIP, LM.INDEX_TIP),
    middle: pr(LM.THUMB_TIP, LM.MIDDLE_TIP),
    ring: pr(LM.THUMB_TIP, LM.RING_TIP),
    pinky: pr(LM.THUMB_TIP, LM.PINKY_TIP),
  };

  // Thumb tap: thumb tip pressed onto the side of the index finger (closest point on MCP → PIP).
  const segDist = (p: Landmark, a: Landmark, b: Landmark) => {
    const ax = a.x * aspect, ay = a.y, az = (a.z ?? 0) * aspect;
    const vx = b.x * aspect - ax, vy = b.y - ay, vz = ((b.z ?? 0) - (a.z ?? 0)) * aspect;
    const wx = p.x * aspect - ax, wy = p.y - ay, wz = ((p.z ?? 0) - (a.z ?? 0)) * aspect;
    const vv = vx * vx + vy * vy + vz * vz;
    const k = vv > 0 ? Math.min(1, Math.max(0, (wx * vx + wy * vy + wz * vz) / vv)) : 0;
    return Math.hypot(wx - vx * k, wy - vy * k, wz - vz * k);
  };
  const thumbTap = segDist(L[LM.THUMB_TIP], L[LM.INDEX_MCP], L[LM.INDEX_PIP]) / handScale;
  const indexBend = pr(LM.INDEX_TIP, LM.INDEX_MCP);

  // A finger is extended when its tip is clearly further from the wrist than its PIP joint.
  const ext = (tip: number, pip: number) => d(L[tip], L[LM.WRIST], aspect) > d(L[pip], L[LM.WRIST], aspect) * 1.12;
  const thumbOut = ratio(LM.THUMB_TIP, LM.INDEX_MCP) > 0.62 && ratio(LM.THUMB_TIP, LM.PINKY_MCP) > 0.95;
  const extended = {
    thumb: thumbOut,
    index: ext(LM.INDEX_TIP, LM.INDEX_PIP),
    middle: ext(LM.MIDDLE_TIP, LM.MIDDLE_PIP),
    ring: ext(LM.RING_TIP, LM.RING_PIP),
    pinky: ext(LM.PINKY_TIP, LM.PINKY_PIP),
  };
  const tight = (tip: number, mcp: number) => d(L[tip], L[LM.WRIST], aspect) < d(L[mcp], L[LM.WRIST], aspect) * 1.05;
  const curled = {
    index: tight(LM.INDEX_TIP, LM.INDEX_MCP),
    middle: tight(LM.MIDDLE_TIP, LM.MIDDLE_MCP),
    ring: tight(LM.RING_TIP, LM.RING_MCP),
    pinky: tight(LM.PINKY_TIP, LM.PINKY_MCP),
  };
  // Thumbs up: thumb tip well above the knuckles (image y grows downward).
  const knuckleTop = Math.min(L[LM.INDEX_MCP].y, L[LM.MIDDLE_MCP].y, L[LM.RING_MCP].y, L[LM.PINKY_MCP].y);
  const thumbUp = extended.thumb && L[LM.THUMB_TIP].y < knuckleTop - palmSize * 0.35;
  const knuckleBottom = Math.max(L[LM.INDEX_MCP].y, L[LM.MIDDLE_MCP].y, L[LM.RING_MCP].y, L[LM.PINKY_MCP].y);
  const thumbDown = extended.thumb && L[LM.THUMB_TIP].y > knuckleBottom + palmSize * 0.35 && L[LM.THUMB_TIP].y > L[LM.WRIST].y;

  const fingersUp = [extended.index, extended.middle, extended.ring, extended.pinky].filter(Boolean).length;
  let pose: HandPose = "other";
  if (fingersUp === 0 && thumbUp) pose = "thumbsUp";
  else if (fingersUp === 0 && thumbDown) pose = "thumbsDown";
  else if (curled.index && curled.middle && curled.ring && curled.pinky) pose = "fist";
  else if (fingersUp === 4 && extended.thumb && pinch.index > 0.6) pose = "openPalm";
  else if (extended.index && extended.middle && !extended.ring && !extended.pinky && pinch.index > 0.5 && pinch.middle > 0.5) pose = "twoFinger";
  else if (extended.index) pose = "point";

  // Palm centre: average of wrist + four knuckles — barely moves when the fingers pinch.
  const ids: number[] = [LM.WRIST, LM.INDEX_MCP, LM.MIDDLE_MCP, LM.RING_MCP, LM.PINKY_MCP];
  const cx = ids.reduce((s, i) => s + L[i].x, 0) / ids.length;
  const cy = ids.reduce((s, i) => s + L[i].y, 0) / ids.length;
  const anchor = mirrorPoint({ x: cx, y: cy }, mirror);

  // Plausibility: a real hand's index knuckle → pinky knuckle span is ~0.5–1.3 palm sizes,
  // and the palm can't be a speck. Below ~3 % of the frame height it is too far to trust.
  const span = ratio(LM.INDEX_MCP, LM.PINKY_MCP);
  let plausibility = 1;
  if (span < 0.3 || span > 1.8) plausibility *= 0.3;
  if (palmSize < 0.03) plausibility *= 0.4;
  return { anchor, palmSize, handScale, pinch, thumbTap, indexBend, extended, curled, pose, thumbUp, thumbDown, plausibility };
}

/** Pick the hand that drives the pointer. Sticky: keeps following the same handedness once chosen. */
export function pickHand(hands: DetectedHand[], preference: "auto" | "left" | "right", sticky: "left" | "right" | null): DetectedHand | null {
  if (!hands.length) return null;
  if (preference !== "auto") return hands.find((h) => h.handedness === preference) ?? null;
  if (sticky) {
    const same = hands.find((h) => h.handedness === sticky);
    if (same) return same;
  }
  return [...hands].sort((a, b) => b.score - a.score)[0];
}
