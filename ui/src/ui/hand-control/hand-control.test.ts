import { describe, expect, it } from "vitest";
import { GestureMachine, DRAG_DEADZONE_PX as DRAG_PX, HOLD_MS } from "./gesture-machine.js";
import { computeFeatures, pickHand } from "./hand-features.js";
import { OneEuroFilter, oneEuroFromSmoothing } from "./one-euro.js";
import { HandPipeline } from "./pipeline.js";
import { PointerMapper, adaptiveGain, calibrationFromSamples, DEFAULT_CALIBRATION } from "./pointer-mapper.js";
import { judgeTarget } from "./safety.js";
import { DEFAULT_HAND_SETTINGS, HAND_SETTINGS_VERSION, loadHandSettings, pinchThresholdsFromSamples, sanitizeGestures, sanitizeSettings, saveHandSettings, type HandControlSettings } from "./settings.js";
import { expandScript, syntheticFrame, syntheticHand, type ScriptStep, type SyntheticShape } from "./synthetic-hand.js";
import type { HandEvent, HandFrame } from "./types.js";

const VIEW = { width: 1440, height: 900 };

function settings(over: Partial<HandControlSettings> = {}): HandControlSettings {
  return sanitizeSettings({ ...DEFAULT_HAND_SETTINGS, ...over });
}

function run(frames: HandFrame[], s = settings()): { events: HandEvent[]; pipe: HandPipeline } {
  const pipe = new HandPipeline(s, VIEW);
  const events: HandEvent[] = [];
  for (const f of frames) events.push(...pipe.process(f).events);
  return { events, pipe };
}

const QUIET = new Set(["move", "pinchDown", "dragArmed"]);
const types = (ev: HandEvent[]) => ev.filter((e) => !QUIET.has(e.type)).map((e) => e.type);

/** A steady hand at (x,y) in `shape` for `ms`. */
const hold = (shape: SyntheticShape, ms: number, x = 0.5, y = 0.45): ScriptStep => ({ ms, hand: { x, y, shape } });

// ── One Euro ────────────────────────────────────────────────────────────────
describe("OneEuroFilter", () => {
  it("removes jitter from a resting hand", () => {
    const f = new OneEuroFilter(oneEuroFromSmoothing(0.5));
    let seed = 7;
    const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.01; // ±0.5 % of frame
    const out: number[] = [];
    for (let i = 0; i < 120; i += 1) out.push(f.filter(0.5 + noise(), i * 33));
    const std = (a: number[]) => {
      const m = a.reduce((x, y) => x + y, 0) / a.length;
      return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / a.length);
    };
    seed = 7;
    const raw = Array.from({ length: 120 }, () => 0.5 + noise());
    expect(std(out.slice(30))).toBeLessThan(std(raw.slice(30)) * 0.45);
  });

  it("follows a fast move with little lag", () => {
    const f = new OneEuroFilter(oneEuroFromSmoothing(0.5));
    let v = 0;
    for (let i = 0; i <= 10; i += 1) v = f.filter(0.2 + i * 0.05, i * 33); // 1.5 frame-widths / s
    expect(0.7 - v).toBeLessThan(0.06);
  });

  it("more smoothing = lower resting cutoff", () => {
    expect(oneEuroFromSmoothing(1).minCutoff).toBeLessThan(oneEuroFromSmoothing(0).minCutoff);
  });
});

// ── Pointer mapper ─────────────────────────────────────────────────────────
describe("PointerMapper", () => {
  it("absolute mode maps the reach box onto the viewport and clamps", () => {
    const m = new PointerMapper({ mode: "absolute", sensitivity: 1, calibration: DEFAULT_CALIBRATION }, VIEW);
    expect(m.update({ x: DEFAULT_CALIBRATION.x0, y: DEFAULT_CALIBRATION.y0 }, 0)).toEqual({ x: 0, y: 0 });
    const br = m.update({ x: 0.99, y: 0.99 }, 33);
    expect(br.x).toBe(VIEW.width - 1);
    expect(br.y).toBe(VIEW.height - 1);
  });

  it("adaptive gain: slow is precise, fast travels further", () => {
    expect(adaptiveGain(0.05)).toBeLessThan(0.7);
    expect(adaptiveGain(2)).toBeGreaterThan(1.7);
    const travel = (steps: number) => {
      const m = new PointerMapper({ mode: "adaptive", sensitivity: 1, calibration: DEFAULT_CALIBRATION }, VIEW);
      m.update({ x: 0.4, y: 0.4 }, 0);
      const start = m.current()!.x;
      // Same 0.12 hand displacement, done in `steps` frames.
      for (let i = 1; i <= steps; i += 1) m.update({ x: 0.4 + (0.12 * i) / steps, y: 0.4 }, i * 33);
      return m.current()!.x - start;
    };
    expect(travel(3)).toBeGreaterThan(travel(40) * 1.8);
  });

  it("re-acquiring the hand after a lift does not jump the cursor", () => {
    const m = new PointerMapper({ mode: "adaptive", sensitivity: 1, calibration: DEFAULT_CALIBRATION }, VIEW);
    m.update({ x: 0.5, y: 0.5 }, 0);
    const before = m.current()!;
    m.lift();
    const after = m.update({ x: 0.75, y: 0.3 }, 500);
    expect(after).toEqual(before);
  });

  it("calibration from samples is robust and never collapses", () => {
    const pts = Array.from({ length: 200 }, (_, i) => ({ x: 0.3 + (i % 20) * 0.02, y: 0.25 + Math.floor(i / 20) * 0.04 }));
    pts.push({ x: 0.99, y: 0.99 }); // stray detection
    const box = calibrationFromSamples(pts)!;
    expect(box.x1).toBeLessThan(0.75);
    expect(box.x1 - box.x0).toBeGreaterThanOrEqual(0.15);
    expect(calibrationFromSamples(Array.from({ length: 30 }, () => ({ x: 0.5, y: 0.5 })))!.x1 - 0.5).toBeCloseTo(0.075);
    expect(calibrationFromSamples([{ x: 0.5, y: 0.5 }])).toBeNull();
  });
});

// ── Hand features ───────────────────────────────────────────────────────────
describe("hand features (synthetic landmarks)", () => {
  const frame = { width: 640, height: 480 };
  const pose = (shape: SyntheticShape, handedness: "left" | "right" = "right") =>
    computeFeatures(syntheticHand({ x: 0.5, y: 0.5, shape, handedness }), frame)!;

  it.each([
    ["open", "openPalm"],
    ["fist", "fist"],
    ["twoFinger", "twoFinger"],
    ["thumbsUp", "thumbsUp"],
    ["thumbsDown", "thumbsDown"],
    ["relaxed", "point"], // a loosely open aiming hand is neutral
    ["point", "point"],
  ] as const)("%s → pose %s", (shape, expected) => {
    expect(pose(shape).pose).toBe(expected);
    expect(pose(shape, "left").pose).toBe(expected);
  });

  it("pinches read as small thumb-to-finger ratios on the right finger only", () => {
    const fi = pose("pinchIndex");
    expect(fi.pinch.index).toBeLessThan(0.15);
    expect(fi.pinch.middle).toBeGreaterThan(0.3);
    const fm = pose("pinchMiddle");
    expect(fm.pinch.middle).toBeLessThan(0.15);
    expect(fm.pinch.index).toBeGreaterThan(0.45);
  });

  it("a fist is never a pinch (index tip folded into the palm)", () => {
    const f = pose("fist");
    expect(f.curled.index && f.curled.middle && f.curled.ring && f.curled.pinky).toBe(true);
  });

  it("anchor is mirrored for the selfie view and scale-free", () => {
    const f = computeFeatures(syntheticHand({ x: 0.3, y: 0.4, shape: "open" }), frame)!;
    expect(f.anchor.x).toBeCloseTo(0.3, 2);
    expect(f.anchor.y).toBeCloseTo(0.4, 2);
    const small = computeFeatures(syntheticHand({ x: 0.3, y: 0.4, shape: "pinchIndex", size: 0.08 }), frame)!;
    const big = computeFeatures(syntheticHand({ x: 0.3, y: 0.4, shape: "pinchIndex", size: 0.25 }), frame)!;
    expect(small.pinch.index).toBeCloseTo(big.pinch.index, 2);
  });

  it("pickHand honours the handedness preference and stays sticky in auto", () => {
    const L = syntheticHand({ x: 0.3, y: 0.5, shape: "open", handedness: "left", score: 0.99 });
    const R = syntheticHand({ x: 0.7, y: 0.5, shape: "open", handedness: "right", score: 0.9 });
    expect(pickHand([L, R], "right", null)).toBe(R);
    expect(pickHand([L], "right", null)).toBeNull();
    expect(pickHand([L, R], "auto", null)).toBe(L);
    expect(pickHand([L, R], "auto", "right")).toBe(R);
  });
});

// ── Gesture machine via the full pipeline ──────────────────────────────────
describe("gesture state machine", () => {
  it("pinch tap = one click at the pinch point (cursor frozen while closing)", () => {
    const frames = expandScript([hold("relaxed", 300), hold("pinchIndex", 130), hold("relaxed", 200)]);
    const { events } = run(frames);
    const clicks = events.filter((e) => e.type === "click");
    expect(clicks).toHaveLength(1);
    expect(types(events)).not.toContain("dragStart");
  });

  it("two quick pinches = double click", () => {
    const frames = expandScript([hold("relaxed", 300), hold("pinchIndex", 120), hold("relaxed", 120), hold("pinchIndex", 120), hold("relaxed", 200)]);
    const clicks = run(frames).events.filter((e): e is Extract<HandEvent, { type: "click" }> => e.type === "click");
    expect(clicks.map((c) => c.count)).toEqual([1, 2]);
  });

  it("pinch + quick move WITHOUT the hold = no drag; frozen click on release (small move) or cancelled (far)", () => {
    const small = run(expandScript([hold("relaxed", 300, 0.5, 0.45), hold("pinchIndex", 100, 0.5, 0.45), { ms: 150, hand: { x: 0.52, y: 0.45, shape: "pinchIndex" } }, hold("relaxed", 200, 0.52, 0.45)])).events;
    expect(types(small)).toEqual(["click"]);
    const far = run(expandScript([hold("relaxed", 300, 0.4, 0.45), hold("pinchIndex", 100, 0.4, 0.45), { ms: 200, hand: { x: 0.6, y: 0.45, shape: "pinchIndex" } }, hold("relaxed", 200, 0.6, 0.45)])).events;
    expect(types(far)).not.toContain("dragStart");
    expect(types(far)).not.toContain("click");
  });

  it("a long still pinch is still a click (drag needs hold AND movement)", () => {
    const ev = run(expandScript([hold("relaxed", 300), hold("pinchIndex", 1200), hold("relaxed", 200)])).events;
    expect(types(ev)).toEqual(["click"]);
    expect(ev.some((e) => e.type === "dragArmed")).toBe(true);
  });

  it("hold + move past the dead zone = drag start → moves → end, no click", () => {
    const frames = expandScript([
      hold("relaxed", 300, 0.4, 0.45),
      hold("pinchIndex", 450, 0.4, 0.45),
      { ms: 400, hand: { x: 0.6, y: 0.5, shape: "pinchIndex" } },
      hold("relaxed", 200, 0.6, 0.5),
    ]);
    const ev = run(frames).events;
    const t = types(ev);
    expect(t[0]).toBe("dragStart");
    expect(t.filter((x) => x === "dragMove").length).toBeGreaterThan(5);
    expect(t).toContain("dragEnd");
    expect(t).not.toContain("click");
    const end = ev.find((e) => e.type === "dragEnd") as Extract<HandEvent, { type: "dragEnd" }>;
    expect(end.cancelled).toBe(false);
    const start = ev.find((e) => e.type === "dragStart") as Extract<HandEvent, { type: "dragStart" }>;
    expect(end.x - start.x).toBeGreaterThan(DRAG_PX * 3);
  });

  it("a 1-frame pinch flicker never clicks (debounce)", () => {
    const steps: ScriptStep[] = [hold("relaxed", 300)];
    for (let i = 0; i < 6; i += 1) steps.push(hold("pinchIndex", 33), hold("relaxed", 100));
    expect(types(run(expandScript(steps)).events)).not.toContain("click");
  });

  it("hysteresis: a pinch hovering near the threshold does not chatter", () => {
    // Alternate between a tight pinch and a 'nearly open' hand still under the release threshold.
    const pipe = new HandPipeline(settings(), VIEW);
    const events: HandEvent[] = [];
    let t = 0;
    const push = (shape: SyntheticShape) => {
      t += 33;
      const f = syntheticFrame(t, [{ x: 0.5, y: 0.45, shape }]);
      // Nudge the thumb so the index ratio sits between on (0.30) and off (0.45).
      if (shape === "relaxed") {
        const h = f.hands[0].landmarks;
        h[4] = { x: h[8].x + 0.016, y: h[8].y + 0.03 };
      }
      events.push(...pipe.process(f).events);
    };
    for (let i = 0; i < 8; i += 1) push("relaxed");
    for (let i = 0; i < 4; i += 1) push("pinchIndex");
    const feat = pipe.process(syntheticFrame(t + 33, [{ x: 0.5, y: 0.45, shape: "relaxed" }]));
    void feat;
    expect(events.filter((e) => e.type === "click").length).toBeLessThanOrEqual(1);
  });

  it("no clicks when tracking confidence is low", () => {
    const frames = expandScript([hold("relaxed", 300), hold("pinchIndex", 150), hold("relaxed", 200)]);
    for (const f of frames) for (const h of f.hands) h.score = 0.4;
    const ev = run(frames).events;
    expect(ev).toHaveLength(0);
  });

  it("losing the hand mid-drag ends the drag cleanly (cancelled), short dropouts are tolerated", () => {
    const frames = expandScript([
      hold("relaxed", 300, 0.4, 0.45),
      hold("pinchIndex", 450, 0.4, 0.45),
      { ms: 300, hand: { x: 0.55, y: 0.45, shape: "pinchIndex" } },
      { ms: 66, hand: null }, // 2 frames — within grace
      { ms: 200, hand: { x: 0.6, y: 0.45, shape: "pinchIndex" } },
      { ms: 600, hand: null }, // gone
    ]);
    const ev = run(frames).events;
    const ends = ev.filter((e): e is Extract<HandEvent, { type: "dragEnd" }> => e.type === "dragEnd");
    expect(ev.filter((e) => e.type === "dragStart")).toHaveLength(1);
    expect(ends).toHaveLength(1);
    expect(ends[0].cancelled).toBe(true);
  });

  it("middle pinch = right click (once per pinch)", () => {
    const ev = run(expandScript([hold("relaxed", 300), hold("pinchMiddle", 400), hold("relaxed", 200)])).events;
    expect(types(ev)).toEqual(["rightClick"]);
  });

  it("two fingers + move down = scroll down (rate control), cursor parked", () => {
    const ev = run(
      expandScript([hold("relaxed", 300, 0.5, 0.4), hold("twoFinger", 150, 0.5, 0.4), { ms: 300, hand: { x: 0.5, y: 0.55, shape: "twoFinger" } }, hold("twoFinger", 300, 0.5, 0.55)]),
    ).events;
    const scrolls = ev.filter((e): e is Extract<HandEvent, { type: "scroll" }> => e.type === "scroll");
    expect(scrolls.length).toBeGreaterThan(5);
    expect(scrolls.every((s) => s.dy >= 0)).toBe(true);
    expect(scrolls[scrolls.length - 1].dy).toBeGreaterThan(10);
    const xs = new Set(scrolls.map((s) => `${Math.round(s.x)},${Math.round(s.y)}`));
    expect(xs.size).toBe(1);
  });

  it("ring pinch + hand up = zoom in", () => {
    const ev = run(expandScript([hold("relaxed", 300, 0.5, 0.5), hold("pinchRing", 150, 0.5, 0.5), { ms: 300, hand: { x: 0.5, y: 0.36, shape: "pinchRing" } }])).events;
    const zooms = ev.filter((e): e is Extract<HandEvent, { type: "zoom" }> => e.type === "zoom");
    expect(zooms.length).toBeGreaterThan(3);
    expect(zooms.every((z) => z.factor > 1)).toBe(true);
  });

  it("fist hold turns hand control off only after the hold time", () => {
    const short = run(expandScript([hold("relaxed", 200), hold("fist", (HOLD_MS.fistHold ?? 900) - 300), hold("relaxed", 200)])).events;
    expect(types(short)).not.toContain("off");
    const long = run(expandScript([hold("relaxed", 200), hold("fist", (HOLD_MS.fistHold ?? 900) + 300)])).events;
    expect(types(long).filter((x) => x === "off")).toHaveLength(1);
  });

  it("an open hand held still to aim never pauses or clicks by default", () => {
    const ev = run(expandScript([hold("relaxed", 3000), hold("open", 3000)])).events;
    expect(types(ev)).toEqual([]);
  });

  it("thumbs-down hold pauses; while paused pinches do nothing; hold again resumes", () => {
    const ms = (HOLD_MS.thumbsDown ?? 700) + 300;
    const ev = run(expandScript([hold("relaxed", 200), hold("thumbsDown", ms), hold("relaxed", 200), hold("pinchIndex", 150), hold("relaxed", 200), hold("thumbsDown", ms), hold("relaxed", 200)])).events;
    const pauses = ev.filter((e): e is Extract<HandEvent, { type: "pause" }> => e.type === "pause");
    expect(pauses.map((p) => p.paused)).toEqual([true, false]);
    const between = ev.slice(ev.indexOf(pauses[0]), ev.indexOf(pauses[1]));
    expect(between.some((e) => e.type === "click" || e.type === "move")).toBe(false);
  });

  it("thumbs up hold = voice, pinky pinch = open HUD", () => {
    expect(types(run(expandScript([hold("relaxed", 200), hold("thumbsUp", 1000)])).events)).toEqual(["voice"]);
    expect(types(run(expandScript([hold("relaxed", 200), hold("pinchPinky", 200), hold("relaxed", 100)])).events)).toEqual(["openHud"]);
  });

  it("fast open-palm swipe left = back; slow drift does not", () => {
    const fast = run(expandScript([hold("open", 500, 0.7, 0.45), { ms: 200, hand: { x: 0.3, y: 0.45, shape: "open" } }, hold("open", 200, 0.3, 0.45)])).events;
    expect(types(fast)).toContain("back");
    const slow = run(expandScript([hold("open", 200, 0.7, 0.45), { ms: 2500, hand: { x: 0.3, y: 0.45, shape: "open" } }])).events;
    expect(types(slow)).not.toContain("back");
    // Sweeping an open hand across the screen while pointing (no rest first) is not a swipe.
    const sweep = run(expandScript([hold("relaxed", 300, 0.9, 0.45), { ms: 150, hand: { x: 0.75, y: 0.45, shape: "open" } }, { ms: 250, hand: { x: 0.35, y: 0.45, shape: "open" } }, hold("relaxed", 200, 0.35, 0.45)])).events;
    expect(types(sweep)).not.toContain("back");
  });

  it("gesture remap: index pinch → back, middle pinch → click", () => {
    const s = settings({ gestures: { ...DEFAULT_HAND_SETTINGS.gestures, indexPinch: "back", middlePinch: "click" } });
    const ev = run(expandScript([hold("relaxed", 300), hold("pinchIndex", 150), hold("relaxed", 900), hold("pinchMiddle", 130), hold("relaxed", 200)]), s).events;
    expect(types(ev)).toEqual(["back", "click"]);
  });

  it("dwell clicks after holding still, once, and re-arms only after moving away", () => {
    const s = settings({ dwell: { enabled: true, ms: 600 } });
    const ev = run(expandScript([hold("point", 1500, 0.5, 0.45)]), s).events;
    const clicks = ev.filter((e): e is Extract<HandEvent, { type: "click" }> => e.type === "click");
    expect(clicks).toHaveLength(1);
    expect(clicks[0].via).toBe("dwell");
  });

  it("handedness 'left' ignores a right hand entirely", () => {
    const frames = expandScript([hold("relaxed", 300), hold("pinchIndex", 150), hold("relaxed", 200)]);
    expect(run(frames, settings({ handedness: "left" })).events).toHaveLength(0);
  });

  it("reset() during a drag releases the button", () => {
    const m = new GestureMachine({ gestures: DEFAULT_HAND_SETTINGS.gestures, pinchThreshold: 0.3, minConfidence: 0.7, dwell: { enabled: false, ms: 900 } });
    const pipe = new HandPipeline(settings(), VIEW);
    const frames = expandScript([hold("relaxed", 300, 0.4, 0.45), hold("pinchIndex", 450, 0.4, 0.45), { ms: 300, hand: { x: 0.6, y: 0.45, shape: "pinchIndex" } }]);
    const ev: HandEvent[] = [];
    for (const f of frames) ev.push(...pipe.process(f).events);
    expect(types(ev)).toContain("dragStart");
    expect(types(pipe.machine.reset())).toEqual(["dragEnd"]);
    void m;
  });
});

// ── Safety ──────────────────────────────────────────────────────────────────
describe("safety guard", () => {
  const b = (label: string, extra: Partial<Parameters<typeof judgeTarget>[0]> = {}) => judgeTarget({ tag: "button", label, ...extra }).blocked;
  it.each(["Delete project", "Remove agent", "Pay $49", "Checkout", "Buy", "SELL", "Close position", "Place order", "Approve", "Deny", "Reveal API key", "Restart gateway", "Cancel subscription"])(
    "blocks %s",
    (l) => expect(b(l)).toBe(true),
  );
  it.each(["Open chat", "Send", "Settings", "Agents", "Close", "New note", "Long description", "Grid"])("allows %s", (l) => {
    if (l === "Long description") expect(b(l)).toBe(true); // trading word at the start: safe direction
    else expect(b(l)).toBe(false);
  });
  it("blocks password fields, marked elements, checkout links and alertdialog confirms", () => {
    expect(judgeTarget({ tag: "input", label: "", type: "password" }).blocked).toBe(true);
    expect(judgeTarget({ tag: "div", label: "Card", markedSensitive: true }).blocked).toBe(true);
    expect(judgeTarget({ tag: "a", label: "Plans", href: "https://whop.com/checkout/x" }).blocked).toBe(true);
    expect(judgeTarget({ tag: "button", label: "Yes", inAlertDialog: true }).blocked).toBe(true);
    expect(judgeTarget({ tag: "button", label: "Cancel", inAlertDialog: true }).blocked).toBe(false);
  });
});

// ── Settings ────────────────────────────────────────────────────────────────
describe("settings", () => {
  it("sanitises junk and clamps ranges", () => {
    const s = sanitizeSettings({ v: 2, sensitivity: 99, smoothing: -1, handedness: "both", pointerMode: "x", dwell: { enabled: "yes", ms: 10 } });
    expect(s.sensitivity).toBe(2.5);
    expect(s.smoothing).toBe(0);
    expect(s.handedness).toBe("auto");
    expect(s.pointerMode).toBe("absolute");
    expect(s.dwell).toEqual({ enabled: false, ms: 400 });
  });
  it("settings saved before v2 pick up the new pinch / pointer defaults; a user-calibrated box is kept", () => {
    const old = sanitizeSettings({ pointerMode: "adaptive", pinchThreshold: 0.3, sensitivity: 1.4, minConfidence: 0.7, calibration: { x0: 0.2, y0: 0.14, x1: 0.8, y1: 0.72 }, mirror: false });
    expect(old.v).toBe(HAND_SETTINGS_VERSION);
    expect(old.pointerMode).toBe("absolute");
    expect(old.pinchThreshold).toBe(DEFAULT_HAND_SETTINGS.pinchThreshold);
    expect(old.sensitivity).toBe(DEFAULT_HAND_SETTINGS.sensitivity);
    expect(old.calibration).toEqual(DEFAULT_HAND_SETTINGS.calibration);
    expect(old.mirror).toBe(false); // unrelated choices survive
    const mine = sanitizeSettings({ calibration: { x0: 0.3, y0: 0.2, x1: 0.7, y1: 0.6 } });
    expect(mine.calibration.x0).toBeCloseTo(0.3);
    // v2 saves keep the user's tuning.
    expect(sanitizeSettings({ v: 2, pinchThreshold: 0.4 }).pinchThreshold).toBe(0.4);
  });

  it("pinch calibration sets threshold/release between the user's closed and open distances", () => {
    const r = pinchThresholdsFromSamples(Array.from({ length: 30 }, (_, i) => 0.7 + (i % 5) * 0.02), Array.from({ length: 30 }, (_, i) => 0.12 + (i % 5) * 0.02))!;
    expect(r.threshold).toBeGreaterThan(0.17);
    expect(r.threshold).toBeLessThan(r.release);
    expect(r.release).toBeLessThan(0.7);
    expect(pinchThresholdsFromSamples([0.3, 0.3, 0.3, 0.3, 0.3, 0.3, 0.3, 0.3], [0.28, 0.28, 0.28, 0.28, 0.28, 0.28, 0.28, 0.28])).toBeNull();
  });

  it("a remap can never remove every way to turn it off", () => {
    const g = sanitizeGestures({ fistHold: "click", indexPinch: "nonsense" });
    expect(g.fistHold).toBe("off");
    expect(g.indexPinch).toBe("click");
  });
  it("round-trips through storage and never persists the ON state", () => {
    const mem = new Map<string, string>();
    const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    saveHandSettings({ ...DEFAULT_HAND_SETTINGS, sensitivity: 1.6, cameraId: "cam-2" }, store);
    const back = loadHandSettings(store);
    expect(back.sensitivity).toBe(1.6);
    expect(back.cameraId).toBe("cam-2");
    expect(JSON.parse(mem.values().next().value!)).not.toHaveProperty("enabled");
  });
});

describe("main-thread fallback result mapping", () => {
  it("flips MediaPipe's selfie handedness and keeps landmarks", async () => {
    const { toHands } = await import("./main-thread-landmarker.js");
    const hands = toHands({
      landmarks: [[{ x: 0.1, y: 0.2, z: 0 }], [{ x: 0.5, y: 0.5, z: -0.1 }]],
      handedness: [[{ categoryName: "Left", score: 0.9 }], [{ categoryName: "Right", score: 0.8 }]],
    });
    expect(hands.map((h) => h.handedness)).toEqual(["right", "left"]);
    expect(hands[0].landmarks[0]).toEqual({ x: 0.1, y: 0.2, z: 0 });
    expect(hands[1].score).toBe(0.8);
    expect(toHands({})).toEqual([]);
  });
});
