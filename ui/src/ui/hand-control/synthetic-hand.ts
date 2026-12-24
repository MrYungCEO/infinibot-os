/**
 * Synthetic hand landmarks — a geometric hand model that produces the same 21
 * points MediaPipe does, in RAW camera coordinates (not mirrored). Used by the
 * unit tests and by the scripted landmark source the e2e harness drives
 * (window.__ibHandControl.feed / play) so the whole pipeline — features,
 * filter, mapper, gesture machine, DOM bridge, overlay — runs without a camera.
 */
import type { DetectedHand, Handedness, HandFrame, Landmark } from "./types.js";

export type SyntheticShape =
  | "open"        // open palm, all fingers + thumb out
  | "point"       // index out, others curled, thumb relaxed
  | "relaxed"     // all fingers loosely out, slightly bent, thumb out (neutral aiming hand)
  | "fist"
  | "twoFinger"   // index + middle up (scroll)
  | "thumbsUp"
  | "thumbsDown"
  | "pinchIndex"
  | "pinchMiddle"
  | "pinchRing"
  | "pinchPinky"
  | "tapThumb"    // relaxed hand, thumb tip pressed onto the side of the index (thumb-tap click)
  | "airTapDown"; // relaxed hand with the index dipped forward (air-tap click, bottom of the tap)

export interface SyntheticHandSpec {
  /** Palm centre in MIRRORED (user-view) normalised coords — what the user sees. */
  x: number;
  y: number;
  shape: SyntheticShape;
  /** Palm size (wrist → middle knuckle) as a fraction of frame height. Default 0.16. */
  size?: number;
  handedness?: Handedness;
  score?: number;
  /** Image aspect (w/h), default 4/3. */
  aspect?: number;
}

/**
 * Builds the hand in an aspect-corrected local frame (u = x·aspect, v = y),
 * fingers pointing up (−v), then converts to raw normalised image coords.
 */
export function syntheticHand(spec: SyntheticHandSpec): DetectedHand {
  const s = spec.size ?? 0.16;
  const aspect = spec.aspect ?? 4 / 3;
  const handedness = spec.handedness ?? "right";
  // Raw (unmirrored) palm centre.
  const rawX = 1 - spec.x;
  const cu = rawX * aspect;
  const palmV = spec.y;
  // Palm centre is the mean of wrist + 4 MCPs: wrist at +0.8s, MCPs at −0.2s → mean 0.
  const wristV = palmV + 0.8 * s;
  const mcpV = palmV - 0.2 * s;
  // Thumb side in raw image u (any consistent choice works; features are distance-based).
  const side = handedness === "right" ? -1 : 1;
  // Finger i's knuckle u: index (i=0) on the thumb side … pinky (i=3) on the far side.
  const fu = (i: number) => cu + side * (0.33 - i * 0.22) * s;

  const pts: Array<[number, number]> = new Array(21);
  pts[0] = [cu, wristV];
  const shape = spec.shape;
  const ext = (i: number) => {
    const u = fu(i);
    return [
      [u, mcpV],
      [u, mcpV - 0.45 * s],
      [u, mcpV - 0.75 * s],
      [u, mcpV - 1.0 * s],
    ] as Array<[number, number]>;
  };
  const curl = (i: number) => {
    const u = fu(i);
    return [
      [u, mcpV],
      [u, mcpV - 0.3 * s],
      [u, mcpV - 0.05 * s],
      [u, mcpV + 0.25 * s],
    ] as Array<[number, number]>;
  };
  // Half-bent toward the thumb, ending at (tu, tv): used for pinches.
  const bendTo = (i: number, tu: number, tv: number) => {
    const u = fu(i);
    return [
      [u, mcpV],
      [u + (tu - u) * 0.35, mcpV - 0.42 * s],
      [u + (tu - u) * 0.7, (mcpV - 0.42 * s + tv) / 2],
      [tu, tv],
    ] as Array<[number, number]>;
  };

  const fingersUp: Record<SyntheticShape, boolean[]> = {
    open: [true, true, true, true],
    point: [true, false, false, false],
    relaxed: [true, true, true, true],
    fist: [false, false, false, false],
    twoFinger: [true, true, false, false],
    thumbsUp: [false, false, false, false],
    thumbsDown: [false, false, false, false],
    pinchIndex: [false, true, true, true],
    pinchMiddle: [true, false, true, true],
    pinchRing: [true, true, false, true],
    pinchPinky: [true, true, true, false],
    tapThumb: [true, true, true, true],
    airTapDown: [true, true, true, true],
  };
  const pinchFinger: Partial<Record<SyntheticShape, number>> = { pinchIndex: 0, pinchMiddle: 1, pinchRing: 2, pinchPinky: 3 };

  // Pinch meeting point: forward of the index/middle knuckles on the thumb side.
  const pf = pinchFinger[shape];
  const meetU = pf !== undefined ? fu(0) + side * 0.25 * s : 0;
  const meetV = mcpV - 0.55 * s;

  for (let i = 0; i < 4; i += 1) {
    const base = 5 + i * 4;
    let chain: Array<[number, number]>;
    if (pf === i) chain = bendTo(i, meetU, meetV);
    else if (shape === "airTapDown" && i === 0) {
      const u = fu(0);
      chain = [
        [u, mcpV],
        [u, mcpV - 0.4 * s],
        [u + side * 0.02 * s, mcpV - 0.42 * s],
        [u + side * 0.03 * s, mcpV - 0.28 * s],
      ];
    } else if (shape === "relaxed" || shape === "tapThumb" || shape === "airTapDown") chain = ext(i).map(([u, v], j) => [u, v + j * 0.06 * s] as [number, number]);
    else chain = fingersUp[shape][i] ? ext(i) : curl(i);
    for (let j = 0; j < 4; j += 1) pts[base + j] = chain[j];
  }

  // Thumb chain 1..4.
  const thumbBaseU = cu + side * 0.3 * s;
  let tip: [number, number];
  if (pf !== undefined) tip = [meetU + side * 0.04 * s, meetV + 0.03 * s];
  else if (shape === "thumbsUp") tip = [fu(0) + side * 0.12 * s, mcpV - 0.75 * s];
  else if (shape === "thumbsDown") tip = [fu(0) + side * 0.3 * s, wristV + 0.5 * s];
  else if (shape === "relaxed" || shape === "airTapDown") tip = [cu + side * 0.8 * s, mcpV + 0.25 * s];
  else if (shape === "tapThumb") tip = [fu(0) + side * 0.07 * s, mcpV - 0.2 * s];
  else if (shape === "fist" || shape === "point" || shape === "twoFinger") tip = [cu - side * 0.05 * s, mcpV + 0.55 * s];
  else tip = [cu + side * 0.95 * s, mcpV + 0.35 * s]; // open / relaxed: thumb out to the side
  pts[1] = [thumbBaseU, wristV - 0.2 * s];
  pts[2] = [(thumbBaseU * 2 + tip[0]) / 3, (wristV - 0.2 * s) * 0.66 + tip[1] * 0.34];
  pts[3] = [(thumbBaseU + tip[0] * 2) / 3, (wristV - 0.2 * s) * 0.33 + tip[1] * 0.67];
  pts[4] = tip;

  const landmarks: Landmark[] = pts.map(([u, v]) => ({ x: u / aspect, y: v, z: 0 }));
  return { landmarks, handedness, score: spec.score ?? 0.97 };
}

export function syntheticFrame(t: number, hands: SyntheticHandSpec[], width = 640, height = 480): HandFrame {
  return { t, width, height, hands: hands.map((h) => syntheticHand({ ...h, aspect: width / height })) };
}

/** A timed script step for the scripted source (e2e) and tests. */
export interface ScriptStep {
  /** Duration of this step, ms. Position interpolates from the previous step's end over this time. */
  ms: number;
  /** null = hand out of frame. */
  hand: Omit<SyntheticHandSpec, "aspect"> | null;
}

/** Expands a script into frames at the given fps (positions linearly interpolated). */
export function expandScript(steps: ScriptStep[], fps = 30, t0 = 0): HandFrame[] {
  const frames: HandFrame[] = [];
  const dt = 1000 / fps;
  let t = t0;
  let prev: { x: number; y: number } | null = null;
  for (const step of steps) {
    const n = Math.max(1, Math.round(step.ms / dt));
    for (let k = 1; k <= n; k += 1) {
      t += dt;
      if (!step.hand) {
        frames.push({ t, width: 640, height: 480, hands: [] });
        continue;
      }
      const from = prev ?? { x: step.hand.x, y: step.hand.y };
      const f = k / n;
      const x = from.x + (step.hand.x - from.x) * f;
      const y = from.y + (step.hand.y - from.y) * f;
      frames.push(syntheticFrame(t, [{ ...step.hand, x, y }]));
    }
    prev = step.hand ? { x: step.hand.x, y: step.hand.y } : prev;
  }
  return frames;
}
