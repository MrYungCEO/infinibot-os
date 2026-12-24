/**
 * "Record my gestures" diagnostic — OPT-IN, LOCAL ONLY, LANDMARKS ONLY.
 *
 * While recording, each tracked frame keeps only the 21 hand landmarks (rounded), handedness and
 * score — never camera pixels — plus the events the pipeline produced and the user's own
 * "that one missed" marks. Nothing is uploaded: the user downloads a JSON file and can hand it to
 * whoever tunes the thresholds; `replayRecording()` runs it back through the pipeline (tests,
 * scripts/hand-control/replay-recording) to see exactly what each setting would have done.
 */
import { HandPipeline } from "./pipeline.js";
import { sanitizeSettings, type HandControlSettings } from "./settings.js";
import type { HandEvent, HandFrame } from "./types.js";

export const RECORDING_FORMAT = "infinibot.handControl.recording.v1";
/** Hard cap: 3 minutes at 30 fps. */
export const RECORDING_MAX_FRAMES = 5400;

export interface RecordedFrame {
  /** ms since the recording started */
  t: number;
  w: number;
  h: number;
  hands: Array<{ h: "left" | "right"; s: number; lm: number[] }>;
}

export interface RecordedEvent {
  t: number;
  type: HandEvent["type"];
  x?: number;
  y?: number;
  count?: number;
  via?: string;
}

export interface HandRecording {
  format: typeof RECORDING_FORMAT;
  createdAt: string;
  /** Settings in force while recording (so a replay starts from the same tuning). */
  settings: HandControlSettings;
  viewport: { width: number; height: number };
  frames: RecordedFrame[];
  events: RecordedEvent[];
  /** User marks: "miss" = I tried to click and nothing happened / it went wrong; "ok" = that worked. */
  marks: Array<{ t: number; kind: "miss" | "ok"; note?: string }>;
  truncated: boolean;
}

const r4 = (v: number) => Math.round(v * 10000) / 10000;

export class GestureRecorder {
  private rec: HandRecording | null = null;
  private t0 = 0;

  get active(): boolean {
    return !!this.rec;
  }

  start(settings: HandControlSettings, viewport: { width: number; height: number }, now: number): void {
    this.t0 = now;
    this.rec = { format: RECORDING_FORMAT, createdAt: new Date().toISOString(), settings, viewport, frames: [], events: [], marks: [], truncated: false };
  }

  frame(f: HandFrame): void {
    const r = this.rec;
    if (!r) return;
    if (r.frames.length >= RECORDING_MAX_FRAMES) {
      r.truncated = true;
      return;
    }
    r.frames.push({
      t: Math.round(f.t - this.t0),
      w: f.width,
      h: f.height,
      hands: f.hands.map((h) => ({ h: h.handedness, s: r4(h.score), lm: h.landmarks.flatMap((p) => [r4(p.x), r4(p.y), r4(p.z ?? 0)]) })),
    });
  }

  event(e: HandEvent, now: number): void {
    const r = this.rec;
    if (!r || e.type === "move" || e.type === "dragMove" || r.events.length > 20000) return;
    const o: RecordedEvent = { t: Math.round(now - this.t0), type: e.type };
    if ("x" in e) {
      o.x = Math.round(e.x);
      o.y = Math.round(e.y);
    }
    if (e.type === "click") {
      o.count = e.count;
      o.via = e.via;
    }
    r.events.push(o);
  }

  mark(kind: "miss" | "ok", now: number, note?: string): void {
    this.rec?.marks.push({ t: Math.round(now - this.t0), kind, note });
  }

  stats(): { frames: number; seconds: number; marks: number; truncated: boolean } | null {
    const r = this.rec;
    if (!r) return null;
    const last = r.frames[r.frames.length - 1];
    return { frames: r.frames.length, seconds: last ? last.t / 1000 : 0, marks: r.marks.length, truncated: r.truncated };
  }

  stop(): HandRecording | null {
    const r = this.rec;
    this.rec = null;
    return r;
  }
}

export function recordingFrames(rec: HandRecording): HandFrame[] {
  return rec.frames.map((f) => ({
    t: f.t,
    width: f.w,
    height: f.h,
    hands: f.hands.map((h) => {
      const landmarks = [];
      for (let i = 0; i + 2 < h.lm.length; i += 3) landmarks.push({ x: h.lm[i], y: h.lm[i + 1], z: h.lm[i + 2] });
      return { handedness: h.h, score: h.s, landmarks };
    }),
  }));
}

export interface ReplaySummary {
  frames: number;
  seconds: number;
  clicks: number;
  doubleClicks: number;
  drags: number;
  cancelled: number;
  rightClicks: number;
  marksMiss: number;
  /** For each "miss" mark: the closest the click gesture got (ratio) in the 1.5 s before it. */
  missDetail: Array<{ t: number; minIndexPinch: number; minThumbTap: number; clickNearby: boolean }>;
}

/** Replay a recording through the pipeline with (possibly different) settings. */
export function replayRecording(rec: HandRecording, override: Partial<HandControlSettings> = {}): ReplaySummary {
  if (rec.format !== RECORDING_FORMAT) throw new Error(`not a hand-control recording (${String((rec as { format?: unknown }).format)})`);
  const settings = sanitizeSettings({ ...rec.settings, ...override });
  const pipe = new HandPipeline(settings, rec.viewport);
  const frames = recordingFrames(rec);
  const events: Array<{ t: number; e: HandEvent }> = [];
  const ratios: Array<{ t: number; p: number; tap: number }> = [];
  for (const f of frames) {
    const o = pipe.process(f);
    for (const e of o.events) events.push({ t: f.t, e });
    if (o.features) ratios.push({ t: f.t, p: o.features.pinch.index, tap: o.features.thumbTap });
  }
  const count = (ty: HandEvent["type"]) => events.filter((x) => x.e.type === ty).length;
  const misses = rec.marks.filter((m) => m.kind === "miss");
  return {
    frames: frames.length,
    seconds: frames.length ? frames[frames.length - 1].t / 1000 : 0,
    clicks: count("click"),
    doubleClicks: events.filter((x) => x.e.type === "click" && x.e.count === 2).length,
    drags: count("dragStart"),
    cancelled: count("clickCancelled"),
    rightClicks: count("rightClick"),
    marksMiss: misses.length,
    missDetail: misses.map((m) => {
      const win = ratios.filter((r) => r.t <= m.t && r.t >= m.t - 1500);
      return {
        t: m.t,
        minIndexPinch: win.length ? Math.round(Math.min(...win.map((r) => r.p)) * 100) / 100 : NaN,
        minThumbTap: win.length ? Math.round(Math.min(...win.map((r) => r.tap)) * 100) / 100 : NaN,
        clickNearby: events.some((x) => x.e.type === "click" && x.t <= m.t && x.t >= m.t - 1500),
      };
    }),
  };
}
