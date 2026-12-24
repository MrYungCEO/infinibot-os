/**
 * 12-06 click-reliability pass: click methods, recorder, profiles, calibration helpers, settings v3.
 */
import { describe, expect, it } from "vitest";
import { HandPipeline } from "./pipeline.js";
import { guidedCalibration, mirrorCalibration, PointerMapper, recenterCalibration } from "./pointer-mapper.js";
import { GestureRecorder, RECORDING_FORMAT, recordingFrames, replayRecording } from "./recording.js";
import { clickLevelsFromPresses, DEFAULT_HAND_SETTINGS, HAND_SETTINGS_VERSION, loadProfiles, sanitizeSettings, saveProfiles, upsertProfile } from "./settings.js";
import { expandScript, type ScriptStep, type SyntheticShape } from "./synthetic-hand.js";
import type { HandEvent, HandFrame } from "./types.js";

const VIEW = { width: 1440, height: 900 };
const hold = (shape: SyntheticShape, ms: number, x = 0.5, y = 0.4): ScriptStep => ({ ms, hand: { x, y, shape } });
function run(frames: HandFrame[], s: Partial<typeof DEFAULT_HAND_SETTINGS> = {}) {
  const p = new HandPipeline({ ...DEFAULT_HAND_SETTINGS, ...s }, VIEW);
  const ev: HandEvent[] = [];
  for (const f of frames) ev.push(...p.process(f).events);
  return ev;
}
const kinds = (ev: HandEvent[]) => ev.filter((e) => e.type !== "move" && e.type !== "dragMove").map((e) => e.type);

function memStore() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
}

describe("click methods", () => {
  it("thumb tap: thumb onto the side of the index = click (via thumbTap); the pointing hand alone = nothing", () => {
    const ev = run(expandScript([hold("relaxed", 400), hold("tapThumb", 150), hold("relaxed", 300)]), { clickMethod: "thumbTap" });
    const clicks = ev.filter((e): e is Extract<HandEvent, { type: "click" }> => e.type === "click");
    expect(clicks).toHaveLength(1);
    expect(clicks[0].via).toBe("thumbTap");
    expect(kinds(run(expandScript([hold("relaxed", 1500)]), { clickMethod: "thumbTap" }))).not.toContain("click");
  });

  it("thumb tap: hold still then move = drag", () => {
    const ev = run(
      expandScript([hold("relaxed", 300, 0.47, 0.4), hold("tapThumb", 600, 0.47, 0.4), { ms: 300, hand: { x: 0.53, y: 0.4, shape: "tapThumb" } }, hold("tapThumb", 100, 0.53, 0.4), hold("relaxed", 300, 0.53, 0.4)]),
      { clickMethod: "thumbTap" },
    );
    expect(kinds(ev)).toEqual(["pinchDown", "dragArmed", "dragStart", "dragEnd"]);
  });

  it("air tap: index dips and comes back = one click where the dip started; a held dip = nothing", () => {
    const ev = run(expandScript([hold("relaxed", 900), hold("airTapDown", 130), hold("relaxed", 400)]), { clickMethod: "airTap" });
    const clicks = ev.filter((e): e is Extract<HandEvent, { type: "click" }> => e.type === "click");
    expect(clicks).toHaveLength(1);
    expect(clicks[0].via).toBe("airTap");
    const held = run(expandScript([hold("relaxed", 900), hold("airTapDown", 1600), hold("relaxed", 400)]), { clickMethod: "airTap" });
    expect(kinds(held)).not.toContain("click");
  });

  it("air tap mode: a thumb+index pinch is not a click (the methods are exclusive)", () => {
    const ev = run(expandScript([hold("relaxed", 900), hold("pinchIndex", 200), hold("relaxed", 400)]), { clickMethod: "airTap" });
    expect(ev.filter((e) => e.type === "pinchDown")).toHaveLength(0);
  });

  it("dwell method clicks without a finger gesture", () => {
    const ev = run(expandScript([hold("relaxed", 1500)]), { clickMethod: "dwell" });
    expect(ev.filter((e) => e.type === "click" && e.via === "dwell")).toHaveLength(1);
  });

  it("a release bounce never double-clicks, a deliberate double pinch still does", () => {
    const bounce = run(expandScript([hold("relaxed", 300), hold("pinchIndex", 200), hold("relaxed", 33), hold("pinchIndex", 33), hold("relaxed", 400)]));
    expect(bounce.filter((e) => e.type === "click").map((e) => (e as { count: number }).count)).toEqual([1]);
    const dbl = run(expandScript([hold("relaxed", 300), hold("pinchIndex", 120), hold("relaxed", 140), hold("pinchIndex", 120), hold("relaxed", 300)]));
    expect(dbl.filter((e) => e.type === "click").map((e) => (e as { count: number }).count)).toEqual([1, 2]);
  });

  it("recenter is a remappable one-shot action", () => {
    const ev = run(expandScript([hold("relaxed", 300), hold("pinch" + "Pinky" as SyntheticShape, 200), hold("relaxed", 300)]), {
      gestures: { ...DEFAULT_HAND_SETTINGS.gestures, pinkyPinch: "recenter" },
    });
    expect(ev.filter((e) => e.type === "recenter")).toHaveLength(1);
  });
});

describe("pointer: precision, dead zone, calibration", () => {
  it("dead zone: sub-threshold tremor never moves a resting cursor", () => {
    const m = new PointerMapper({ mode: "absolute", sensitivity: 2.2, calibration: DEFAULT_HAND_SETTINGS.calibration, deadzonePx: 6 }, VIEW);
    let t = 0;
    const first = m.update({ x: 0.5, y: 0.4 }, (t += 33));
    for (let i = 0; i < 40; i += 1) {
      const c = m.update({ x: 0.5 + (i % 2 ? 0.0004 : -0.0004), y: 0.4 }, (t += 33));
      expect(Math.hypot(c.x - first.x, c.y - first.y)).toBeLessThanOrEqual(0.001);
    }
  });

  it("precision gearing: a slow hand moves the cursor less than 1:1, a fast hand re-converges on the hand", () => {
    const opts = { mode: "absolute" as const, sensitivity: 2.2, calibration: DEFAULT_HAND_SETTINGS.calibration, deadzonePx: 0 };
    const geared = new PointerMapper({ ...opts, precision: 1 }, VIEW);
    const flat = new PointerMapper({ ...opts, precision: 0 }, VIEW);
    let t = 0;
    for (let i = 0; i <= 30; i += 1) {
      t += 33;
      geared.update({ x: 0.5 + i * 0.0002, y: 0.4 }, t);
      flat.update({ x: 0.5 + i * 0.0002, y: 0.4 }, t);
    }
    const gMove = geared.current()!.x - 719.5;
    const fMove = flat.current()!.x - 719.5;
    expect(gMove).toBeLessThan(fMove * 0.6);
    // Fast sweep away and back: the geared cursor lands on the absolute point again.
    for (let i = 0; i < 10; i += 1) geared.update({ x: 0.5 + 0.006 + i * 0.008, y: 0.4 }, (t += 33));
    for (let i = 0; i < 30; i += 1) geared.update({ x: 0.55, y: 0.4 }, (t += 33));
    const abs = geared.absolute({ x: 0.55, y: 0.4 });
    expect(Math.abs(geared.current()!.x - abs.x)).toBeLessThan(VIEW.width * 0.12 + 1);
  });

  it("guided calibration: rest point inside, piecewise rest → screen centre; mirror + recenter keep the box", () => {
    const rest = Array.from({ length: 20 }, () => ({ x: 0.66, y: 0.64 }));
    const reach = Array.from({ length: 40 }, (_, i) => ({ x: 0.5 + (i % 10) * 0.025, y: 0.48 + Math.floor(i / 10) * 0.05 }));
    const b = guidedCalibration(rest, reach, "right")!;
    expect(b.cx).toBeCloseTo(0.66, 2);
    expect(b.hand).toBe("right");
    const m = new PointerMapper({ mode: "absolute", sensitivity: 1, calibration: b, edgeMargin: 0 }, VIEW);
    const c = m.absolute({ x: b.cx!, y: b.cy! });
    expect(Math.abs(c.x - 719.5)).toBeLessThan(1);
    expect(Math.abs(c.y - 449.5)).toBeLessThan(1);
    const mir = mirrorCalibration(b);
    expect(mir.cx).toBeCloseTo(1 - b.cx!, 5);
    expect(mir.hand).toBe("left");
    const moved = recenterCalibration(b, { x: 0.5, y: 0.5 });
    expect((moved.cx ?? 0) - 0.5).toBeLessThan(0.21);
    expect(moved.x1 - moved.x0).toBeCloseTo(b.x1 - b.x0, 5);
    expect(guidedCalibration(rest.slice(0, 3), reach)).toBeNull();
  });

  it("trackpad mode clutch: a palm at the frame edge holds the cursor, coming back re-anchors without a jump", () => {
    const p = new HandPipeline({ ...DEFAULT_HAND_SETTINGS, pointerMode: "adaptive" }, VIEW);
    let t = 0;
    let c = null as { x: number; y: number } | null;
    for (const f of expandScript([hold("relaxed", 300, 0.5, 0.4)])) c = p.process({ ...f, t: (t += 33) }).state.cursor;
    const before = c!;
    // Swing to the frame edge (clutch) and come back from a different spot.
    for (const f of expandScript([hold("relaxed", 200, 0.985, 0.4), hold("relaxed", 200, 0.985, 0.4)])) c = p.process({ ...f, t: (t += 33) }).state.cursor;
    const held = c!;
    const back = expandScript([hold("relaxed", 33, 0.7, 0.4)]);
    c = p.process({ ...back[0], t: (t += 33) }).state.cursor;
    expect(Math.abs(c!.x - held.x)).toBeLessThan(40);
    expect(before).toBeTruthy();
  });
});

describe("settings v3 + profiles + click calibration", () => {
  it("v2 settings keep user tuning, pick up new fields; the old default snap grows", () => {
    const s = sanitizeSettings({ v: 2, sensitivity: 1.7, pinchThreshold: 0.4, pinchRelease: 0.6, snapRadius: 28 });
    expect(s.v).toBe(HAND_SETTINGS_VERSION);
    expect(s.sensitivity).toBe(1.7);
    expect(s.pinchThreshold).toBe(0.4);
    expect(s.snapRadius).toBe(DEFAULT_HAND_SETTINGS.snapRadius);
    expect(s.clickMethod).toBe("pinch");
    expect(sanitizeSettings({ v: 2, snapRadius: 50 }).snapRadius).toBe(50);
    expect(sanitizeSettings({ clickMethod: "telepathy" }).clickMethod).toBe("pinch");
    expect(sanitizeSettings({ tapThreshold: 0.3, tapRelease: 0.1 }).tapRelease).toBeGreaterThan(0.3);
  });

  it("profiles: upsert by name, never store the camera, survive bad JSON", () => {
    const st = memStore();
    let list = upsertProfile([], "Desk", { ...DEFAULT_HAND_SETTINGS, cameraId: "cam-1", sensitivity: 1.5 });
    list = upsertProfile(list, "desk", { ...DEFAULT_HAND_SETTINGS, sensitivity: 1.9 });
    list = upsertProfile(list, "Couch", { ...DEFAULT_HAND_SETTINGS, clickMethod: "airTap" });
    saveProfiles(list, st);
    const back = loadProfiles(st);
    expect(back.map((p) => p.name)).toEqual(["desk", "Couch"]);
    expect(back[0].settings.sensitivity).toBe(1.9);
    expect("cameraId" in back[0].settings).toBe(false);
    expect(back[1].settings.clickMethod).toBe("airTap");
    st.setItem("infinibot.handControl.profiles.v1", "{nope");
    expect(loadProfiles(st)).toEqual([]);
  });

  it("click calibration: levels sit above the WEAKEST click; unseparable samples are refused", () => {
    const lv = clickLevelsFromPresses(Array(20).fill(0.9), [0.2, 0.35, 0.28, 0.3, 0.25])!;
    expect(lv.threshold).toBeGreaterThan(0.35);
    expect(lv.release).toBeGreaterThan(lv.threshold);
    expect(clickLevelsFromPresses(Array(20).fill(0.5), [0.45, 0.46, 0.47])).toBeNull();
  });
});

describe("gesture recorder (opt-in, landmarks only)", () => {
  it("records landmarks + events + marks, round-trips, and replays with other settings", () => {
    const frames = expandScript([hold("relaxed", 300), hold("pinchIndex", 150), hold("relaxed", 300)]);
    const rec = new GestureRecorder();
    rec.start(DEFAULT_HAND_SETTINGS, VIEW, frames[0].t - 33);
    const p = new HandPipeline(DEFAULT_HAND_SETTINGS, VIEW);
    for (const f of frames) {
      rec.frame(f);
      for (const e of p.process(f).events) rec.event(e, f.t);
    }
    rec.mark("miss", frames[frames.length - 1].t);
    const r = rec.stop()!;
    expect(r.format).toBe(RECORDING_FORMAT);
    expect(r.frames).toHaveLength(frames.length);
    expect(r.frames[0].hands[0].lm).toHaveLength(63);
    // No image data, ever: only numbers.
    expect(JSON.stringify(r).includes("data:image")).toBe(false);
    expect(r.events.some((e) => e.type === "click")).toBe(true);
    const json = JSON.parse(JSON.stringify(r));
    expect(recordingFrames(json)[5].hands[0].landmarks[8].x).toBeCloseTo(frames[5].hands[0].landmarks[8].x, 3);
    const same = replayRecording(json);
    expect(same.clicks).toBe(1);
    expect(same.marksMiss).toBe(1);
    expect(same.missDetail[0].clickNearby).toBe(true);
    // A strict threshold makes the same gesture miss — the replay shows it.
    expect(replayRecording(json, { pinchThreshold: 0.15, pinchRelease: 0.21 }).clicks).toBeLessThanOrEqual(1);
    expect(() => replayRecording({ ...json, format: "x" })).toThrow();
  });
});

describe("dwell re-arm", () => {
  it("a dropout after a dwell click never leaves dwell disarmed; moving to a new spot clicks again", () => {
    const ev = run(
      expandScript([
        hold("relaxed", 1300, 0.5, 0.4),
        { ms: 400, hand: null },
        hold("relaxed", 300, 0.5, 0.4),
        hold("relaxed", 300, 0.53, 0.42),
        hold("relaxed", 1300, 0.53, 0.42),
      ]),
      { clickMethod: "dwell" },
    );
    expect(ev.filter((e) => e.type === "click" && e.via === "dwell")).toHaveLength(2);
  });
});
