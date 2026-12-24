/**
 * Pure frame pipeline: HandFrame → features → One Euro → PointerMapper →
 * GestureMachine → HandEvent[]. No DOM, no camera — the controller feeds it
 * live frames, the tests feed it synthetic / recorded ones.
 */
import { GestureMachine } from "./gesture-machine.js";
import { computeFeatures, pickHand, type HandFeatures } from "./hand-features.js";
import { OneEuroFilter2D, oneEuroFromSmoothing } from "./one-euro.js";
import { PointerMapper } from "./pointer-mapper.js";
import type { HandControlSettings } from "./settings.js";
import type { DetectedHand, Handedness, HandEvent, HandFrame, MachineState, Point } from "./types.js";

/**
 * The drag dead zone is about HAND movement: with a high pointer gain the same physical tremor
 * covers more pixels, so the pixel dead zone grows with the gain (absolute mode).
 */
export function gainDeadzone(s: HandControlSettings): number {
  return s.pointerMode === "absolute" ? s.dragDeadzonePx * Math.max(1, s.sensitivity / 1.2) : s.dragDeadzonePx;
}

function mapperOptions(s: HandControlSettings) {
  return {
    mode: s.pointerMode,
    sensitivity: s.sensitivity,
    calibration: s.calibration,
    edgeMargin: s.edgeMargin,
    precision: s.precision,
    acceleration: s.acceleration,
    deadzonePx: s.pointerDeadzonePx,
  };
}

/** Relative mode clutch: a palm this close to the camera frame's edge lifts the "mouse" (re-anchors on return). */
export const CLUTCH_EDGE = 0.035;

export interface PipelineOutput {
  events: HandEvent[];
  state: MachineState;
  hand: DetectedHand | null;
  features: HandFeatures | null;
  /** Filtered anchor in mirrored normalised coords (calibration recorder input). */
  anchor: Point | null;
}

export class HandPipeline {
  readonly machine: GestureMachine;
  private filter: OneEuroFilter2D;
  private mapper: PointerMapper;
  private sticky: Handedness | null = null;
  private lastHandT = 0;

  constructor(private settings: HandControlSettings, viewport: { width: number; height: number }) {
    this.filter = new OneEuroFilter2D(oneEuroFromSmoothing(settings.smoothing));
    this.mapper = new PointerMapper(
      mapperOptions(settings),
      viewport,
    );
    this.machine = new GestureMachine({
      gestures: settings.gestures,
      pinchThreshold: settings.pinchThreshold,
      pinchRelease: settings.pinchRelease,
      minConfidence: settings.minConfidence,
      dwell: settings.dwell,
      dragHoldMs: settings.dragHoldMs,
      dragDeadzonePx: gainDeadzone(settings),
      clickMethod: settings.clickMethod,
      tapThreshold: settings.tapThreshold,
      tapRelease: settings.tapRelease,
      airTapDepth: settings.airTapDepth,
    });
  }

  configure(settings: HandControlSettings): void {
    this.settings = settings;
    this.filter.setParams(oneEuroFromSmoothing(settings.smoothing));
    this.mapper.setOptions(mapperOptions(settings));
    this.machine.configure({
      gestures: settings.gestures,
      pinchThreshold: settings.pinchThreshold,
      pinchRelease: settings.pinchRelease,
      minConfidence: settings.minConfidence,
      dwell: settings.dwell,
      dragHoldMs: settings.dragHoldMs,
      dragDeadzonePx: gainDeadzone(settings),
      clickMethod: settings.clickMethod,
      tapThreshold: settings.tapThreshold,
      tapRelease: settings.tapRelease,
      airTapDepth: settings.airTapDepth,
    });
    if (settings.handedness !== "auto") this.sticky = null;
  }

  /** The mapper (positioning guide + recentre read its box). */
  pointer(): PointerMapper {
    return this.mapper;
  }

  setViewport(v: { width: number; height: number }): void {
    this.mapper.setViewport(v);
  }

  process(frame: HandFrame): PipelineOutput {
    const hand = pickHand(frame.hands, this.settings.handedness, this.sticky);
    if (!hand) {
      // Hand gone for >300 ms: forget which hand we were following and lift the "mouse".
      if (frame.t - this.lastHandT > 300) {
        this.sticky = null;
        this.mapper.lift();
        this.filter.reset();
      }
      const events = this.machine.update({ t: frame.t, features: null, confidence: 0, handedness: null, cursor: null });
      return { events, state: this.machine.state(), hand: null, features: null, anchor: null };
    }
    if (this.settings.handedness === "auto") this.sticky = hand.handedness;
    this.lastHandT = frame.t;
    const features = computeFeatures(hand, frame, this.settings.mirror);
    if (!features) {
      const events = this.machine.update({ t: frame.t, features: null, confidence: 0, handedness: hand.handedness, cursor: null });
      return { events, state: this.machine.state(), hand, features: null, anchor: null };
    }
    const anchor = this.filter.filter(features.anchor, frame.t);
    this.mapper.setOptions({ hand: hand.handedness });
    // Relative mode clutch: hand at the very edge of the camera frame = lifted (cursor holds, re-anchors).
    const atFrameEdge = features.anchor.x < CLUTCH_EDGE || features.anchor.x > 1 - CLUTCH_EDGE || features.anchor.y < CLUTCH_EDGE || features.anchor.y > 1 - CLUTCH_EDGE;
    if (this.settings.pointerMode === "adaptive" && atFrameEdge) this.mapper.lift();
    const cursor = this.settings.pointerMode === "adaptive" && atFrameEdge ? (this.mapper.current() ?? this.mapper.update(anchor, frame.t)) : this.mapper.update(anchor, frame.t);
    const confidence = hand.score * features.plausibility;
    const events = this.machine.update({
      t: frame.t,
      features: { ...features, anchor },
      confidence,
      handedness: hand.handedness,
      cursor,
      intent: this.settings.pointerMode === "absolute" ? this.mapper.intent() : cursor,
    });
    return { events, state: this.machine.state(), hand, features, anchor };
  }
}
