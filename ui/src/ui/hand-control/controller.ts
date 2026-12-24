/**
 * Hand control controller — one per page. Owns the source, the pipeline and
 * the input bridge; the overlay (<hand-control-layer>) subscribes to it.
 *
 * Ways to turn it OFF, always available: Esc, the toggle button, the overlay's
 * Off button, the fist hold (remappable but never removable), Ctrl+Alt+H, and
 * the orb's Hand button (BroadcastChannel). Turning off stops the camera.
 */
import { HAND_CHANNEL } from "./channel.js";
import { calibrationFromSamples, guidedCalibration, mirrorCalibration, recenterCalibration, type CalibrationBox } from "./pointer-mapper.js";
import { clickLevelsFromPresses, loadProfiles, saveProfiles, upsertProfile, type HandProfile } from "./settings.js";
import { GestureRecorder, type HandRecording } from "./recording.js";
import type { HandFeatures } from "./hand-features.js";
import { DomInputBridge, type BridgeResult, type HandInputBridge } from "./input-bridge.js";
import { CameraLandmarkSource, ScriptedLandmarkSource, type LandmarkSource, type SourceStats } from "./landmark-source.js";
import { HandPipeline } from "./pipeline.js";
import { loadHandSettings, saveHandSettings, type HandControlSettings } from "./settings.js";
import { expandScript, type ScriptStep } from "./synthetic-hand.js";
import type { ClickMethod, DetectedHand, HandEvent, HandFrame, MachineState, Point } from "./types.js";

export type Feedback =
  | { kind: "ripple"; id: number; x: number; y: number; variant: "click" | "double" | "right" | "dwell" }
  | { kind: "blocked"; id: number; x: number; y: number; reason: string; label: string }
  | { kind: "toast"; id: number; text: string };

/** Feedback without its id (distributive over the union). */
type FeedbackInput = Feedback extends infer F ? (F extends Feedback ? Omit<F, "id"> : never) : never;

export interface HandSnapshot {
  enabled: boolean;
  starting: boolean;
  paused: boolean;
  error: string | null;
  source: "camera" | "scripted" | null;
  state: MachineState | null;
  hand: DetectedHand | null;
  frameAspect: number;
  stats: SourceStats;
  settings: HandControlSettings;
  /** Guided reach calibration: hold a relaxed REST pose, then trace your EASY reach. */
  calibrating: { phase: "rest" | "reach"; until: number; samples: number; still: number } | null;
  /** Click-gesture calibration wizard (per user, per click method). */
  clickCalibrating: ClickCalibState | null;
  lastAction: string | null;
  /** Filtered, mirrored palm anchor (camera-frame coords) — positioning guide. */
  anchor: Point | null;
  /** The control box the hand is mapped through (camera-frame coords), with its rest point. */
  box: CalibrationBox | null;
  /** The clickable a press would land on now (viewport px) — the "will click this" highlight. */
  target: { x: number; y: number; w: number; h: number } | null;
  /** Camera frame → events latency (ms) and frame age. */
  latencyMs: number;
  /** Gesture recording in progress (opt-in, landmarks only). */
  recording: { frames: number; seconds: number; marks: number; truncated: boolean } | null;
  /** A finished recording is ready to download. */
  recordingReady: boolean;
  profiles: HandProfile[];
}

export interface ClickCalibState {
  method: ClickMethod;
  phase: "open" | "press";
  until: number;
  presses: number;
  needed: number;
  /** Live reading + provisional press level, for the wizard's meter. */
  value: number;
  level: number;
  pressing: boolean;
}

export { HAND_CHANNEL };
type Listener = (s: HandSnapshot) => void;
type FeedbackListener = (f: Feedback) => void;

export interface HandHostHooks {
  /** Open the desktop HUD orb (desktopOrb.open). Returns false when unavailable. */
  openHud?: () => Promise<boolean>;
  startVoice?: () => Promise<boolean>;
}

let feedbackSeq = 1;

/**
 * The model ships in the UI's public dir (dist/control-ui/hand-control/). Resolve it from the bundle's own URL
 * (…/assets/x.js → …/hand-control/), which is right under "/" (desktop) and "/app/" (cloud) and on nested routes
 * like /settings/x where document.baseURI would be wrong. Built from parts so Vite leaves it alone.
 */
function modelUrl(): string {
  const rel = ["hand-control", "hand_landmarker.task"].join("/");
  if (import.meta.env?.DEV) return `/${rel}`;
  return new URL(["..", rel].join("/"), import.meta.url).href;
}

export class HandController {
  private settings: HandControlSettings = loadHandSettings();
  private source: LandmarkSource | null = null;
  private pipeline: HandPipeline | null = null;
  private bridge: HandInputBridge;
  private listeners = new Set<Listener>();
  private fbListeners = new Set<FeedbackListener>();
  private snap: HandSnapshot;
  private hooks: HandHostHooks = {};
  private channel: BroadcastChannel | null = null;
  private calib: { phase: "rest" | "reach"; until: number; rest: Point[]; samples: Point[]; stillSince: number } | null = null;
  private clickCalib: {
    method: ClickMethod;
    phase: "open" | "press";
    until: number;
    open: number[];
    mins: number[];
    pressing: boolean;
    cur: number;
    relaxed: number;
  } | null = null;
  private recorder = new GestureRecorder();
  private lastRecording: HandRecording | null = null;
  private eventListeners = new Set<(e: HandEvent) => void>();
  private lastAnchor: Point | null = null;
  private targetTick = 0;
  private audio: AudioContext | null = null;
  private emitQueued = false;

  constructor(bridge?: HandInputBridge) {
    // The overlay's decorations are pointer-events:none, so hit-testing never lands on them;
    // its real buttons (Pause / Off / Settings) stay pressable by hand on purpose.
    this.bridge = bridge ?? new DomInputBridge();
    this.snap = this.blankSnap();
    if (typeof window !== "undefined") {
      window.addEventListener("keydown", this.onKey, true);
      window.addEventListener("resize", this.onResize);
      try {
        this.channel = new BroadcastChannel(HAND_CHANNEL);
        this.channel.onmessage = (e: MessageEvent) => this.onChannel(e.data);
      } catch {
        this.channel = null;
      }
    }
  }

  setHooks(h: HandHostHooks): void {
    this.hooks = { ...this.hooks, ...h };
  }

  private blankSnap(): HandSnapshot {
    return {
      enabled: false,
      starting: false,
      paused: false,
      error: null,
      source: null,
      state: null,
      hand: null,
      frameAspect: 4 / 3,
      stats: { fps: 0, inferMs: 0, delegate: null, cameraLabel: null },
      settings: this.settings,
      calibrating: null,
      clickCalibrating: null,
      lastAction: null,
      anchor: null,
      box: null,
      target: null,
      latencyMs: 0,
      recording: null,
      recordingReady: !!this.lastRecording,
      profiles: loadProfiles(),
    };
  }

  /** Every pipeline event (test pad, diagnostics). */
  onEvent(l: (e: HandEvent) => void): () => void {
    this.eventListeners.add(l);
    return () => this.eventListeners.delete(l);
  }

  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    l(this.snap);
    return () => this.listeners.delete(l);
  }
  onFeedback(l: FeedbackListener): () => void {
    this.fbListeners.add(l);
    return () => this.fbListeners.delete(l);
  }
  snapshot(): HandSnapshot {
    return this.snap;
  }
  cameraVideo(): HTMLVideoElement | null {
    return this.source?.video() ?? null;
  }

  private set(patch: Partial<HandSnapshot>): void {
    this.snap = { ...this.snap, ...patch };
    // Coalesce to one notify per animation frame (camera can outpace paint).
    if (this.emitQueued) return;
    this.emitQueued = true;
    const flush = () => {
      this.emitQueued = false;
      for (const l of this.listeners) l(this.snap);
    };
    if (typeof requestAnimationFrame === "function" && !document.hidden) requestAnimationFrame(flush);
    else queueMicrotask(flush);
  }

  private feedback(f: FeedbackInput): void {
    const full = { ...f, id: feedbackSeq++ } as Feedback;
    for (const l of this.fbListeners) l(full);
  }

  // ── on / off ───────────────────────────────────────────────────────────
  async enable(kind: "camera" | "scripted" = "camera"): Promise<void> {
    if (this.snap.enabled || this.snap.starting) return;
    this.set({ starting: true, error: null, source: kind });
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    this.pipeline = new HandPipeline(this.settings, viewport);
    const source: LandmarkSource =
      kind === "scripted"
        ? new ScriptedLandmarkSource()
        : new CameraLandmarkSource({ cameraId: this.settings.cameraId, modelUrl: modelUrl(), delegate: this.settings.delegate });
    source.onFrame((f) => this.onFrame(f));
    source.onError((m, fatal) => {
      if (fatal) void this.disable("error", m);
    });
    this.source = source;
    try {
      await source.start();
    } catch (err) {
      this.source = null;
      this.pipeline = null;
      const name = (err as DOMException)?.name;
      const msg =
        name === "NotAllowedError"
          ? "Camera permission was denied. Allow the camera for this site and try again."
          : name === "NotFoundError"
            ? "No camera found."
            : String((err as Error)?.message ?? err);
      this.set({ starting: false, enabled: false, error: msg, source: null });
      return;
    }
    if (this.source !== source) return; // turned off while starting
    this.bridge.attach();
    document.documentElement.dataset.handControl = "on";
    this.set({ starting: false, enabled: true, paused: false, error: null });
    this.broadcast();
  }

  async disable(reason: "key" | "button" | "gesture" | "error" | "orb" = "button", error?: string): Promise<void> {
    const ev = this.pipeline?.machine.reset() ?? [];
    for (const e of ev) this.apply(e);
    this.bridge.detach();
    this.source?.stop();
    this.source = null;
    this.pipeline = null;
    this.calib = null;
    this.clickCalib = null;
    if (this.recorder.active) this.stopRecording();
    delete document.documentElement.dataset.handControl;
    const wasOn = this.snap.enabled || this.snap.starting;
    this.set({ ...this.blankSnap(), settings: this.settings, error: error ?? null });
    if (wasOn && reason !== "error") this.feedback({ kind: "toast", text: reason === "gesture" ? "Hand control off (fist)" : "Hand control off — camera released" });
    this.broadcast();
  }

  toggle(): void {
    if (this.snap.enabled || this.snap.starting) void this.disable("button");
    else void this.enable("camera");
  }

  setPaused(p: boolean): void {
    if (!this.pipeline) return;
    for (const e of this.pipeline.machine.setPaused(p)) this.apply(e);
  }

  updateSettings(patch: Partial<HandControlSettings>): void {
    const prev = this.settings;
    this.settings = { ...this.settings, ...patch };
    saveHandSettings(this.settings);
    this.settings = loadHandSettings(); // sanitised copy
    this.pipeline?.configure(this.settings);
    this.set({ settings: this.settings });
    // A different camera or processor needs a fresh camera + worker.
    if (this.snap.enabled && this.snap.source === "camera" && (prev.cameraId !== this.settings.cameraId || prev.delegate !== this.settings.delegate)) {
      void this.disable("error").then(() => this.enable("camera"));
    }
  }

  /**
   * Guided reach calibration. Step 1: hold your hand in a relaxed, comfortable REST pose (elbow rested,
   * any palm angle) — that becomes the screen centre. Step 2: trace your EASY reach (no stretching) —
   * each side of that reach becomes the matching screen edge.
   */
  startCalibration(reachMs = 5000): void {
    if (!this.snap.enabled) return;
    this.clickCalib = null;
    const now = performance.now();
    this.calib = { phase: "rest", until: now + 12000, rest: [], samples: [], stillSince: 0 };
    this.reachMs = reachMs;
    this.setPaused(true);
    this.set({ calibrating: { phase: "rest", until: this.calib.until, samples: 0, still: 0 }, clickCalibrating: null });
  }
  private reachMs = 5000;

  cancelCalibration(): void {
    if (this.calib) {
      this.calib = null;
      this.set({ calibrating: null });
      this.setPaused(false);
    }
    if (this.clickCalib) {
      this.clickCalib = null;
      this.set({ clickCalibrating: null });
      this.setPaused(false);
    }
  }

  private tickCalibration(anchor: Point | null): void {
    const c = this.calib;
    if (!c) return;
    const now = performance.now();
    if (c.phase === "rest") {
      if (anchor) {
        // Needs ~1.2 s of a STILL hand; moving restarts the rest sample.
        const first = c.rest[0];
        if (first && Math.hypot(anchor.x - first.x, anchor.y - first.y) > 0.035) c.rest = [];
        if (!c.rest.length) c.stillSince = now;
        c.rest.push(anchor);
      }
      const still = c.rest.length ? Math.min(1, (now - c.stillSince) / 1200) : 0;
      if (still >= 1 && c.rest.length >= 8) {
        c.phase = "reach";
        c.until = now + this.reachMs;
        this.tick("lock");
        this.set({ calibrating: { phase: "reach", until: c.until, samples: 0, still: 1 } });
        return;
      }
      if (now >= c.until) {
        this.calib = null;
        this.set({ calibrating: null });
        this.setPaused(false);
        this.feedback({ kind: "toast", text: "Calibration needs a still, relaxed hand in view — try again" });
        return;
      }
      this.set({ calibrating: { phase: "rest", until: c.until, samples: c.rest.length, still } });
      return;
    }
    if (anchor) c.samples.push(anchor);
    if (now >= c.until) this.finishCalibration();
    else this.set({ calibrating: { phase: "reach", until: c.until, samples: c.samples.length, still: 1 } });
  }

  private finishCalibration(): void {
    const c = this.calib;
    this.calib = null;
    const hand = this.snap.state?.handedness ?? null;
    const box = c ? (guidedCalibration(c.rest, c.samples, hand) ?? calibrationFromSamples(c.samples)) : null;
    if (box) {
      this.updateSettings({ calibration: box });
      this.feedback({ kind: "toast", text: "Calibrated — your rest pose is the screen centre, your easy reach is the edges" });
    } else {
      this.feedback({ kind: "toast", text: "Calibration needs your hand in view — try again" });
    }
    this.set({ calibrating: null });
    this.setPaused(false);
  }

  /** One-gesture recentre: the control box (same size) moves so it is centred on the hand right now. */
  recenter(): void {
    const a = this.lastAnchor;
    if (!a) {
      this.feedback({ kind: "toast", text: "Show your hand to re-centre" });
      return;
    }
    const hand = this.snap.state?.handedness ?? null;
    let b = this.settings.calibration;
    if (b.hand && hand && b.hand !== hand) b = mirrorCalibration(b);
    this.updateSettings({ calibration: recenterCalibration(b, a) });
    this.feedback({ kind: "toast", text: "Re-centred on your hand" });
  }

  /** Back-compat alias (old settings button). */
  startPinchCalibration(): void {
    this.startClickCalibration();
  }

  /**
   * Click calibration wizard for the selected click method: 1.6 s relaxed, then 5 deliberate clicks
   * (as you naturally do them). The start level sits safely above your WEAKEST click, the release
   * level well below your relaxed hand.
   */
  startClickCalibration(): void {
    if (!this.snap.enabled) return;
    const method = this.settings.clickMethod === "dwell" ? "pinch" : this.settings.clickMethod;
    this.calib = null;
    this.clickCalib = { method, phase: "open", until: performance.now() + 1600, open: [], mins: [], pressing: false, cur: Infinity, relaxed: 0 };
    this.setPaused(true);
    this.set({ calibrating: null, clickCalibrating: { method, phase: "open", until: this.clickCalib.until, presses: 0, needed: 5, value: 0, level: 0, pressing: false } });
  }

  private clickValue(f: HandFeatures | null, method: ClickMethod): number | null {
    if (!f) return null;
    return method === "thumbTap" ? f.thumbTap : method === "airTap" ? f.indexBend : f.pinch.index;
  }

  private tickClickCalibration(f: HandFeatures | null): void {
    const c = this.clickCalib;
    if (!c) return;
    const now = performance.now();
    const v = this.clickValue(f, c.method);
    const air = c.method === "airTap";
    if (c.phase === "open") {
      if (v !== null && Number.isFinite(v)) c.open.push(v);
      if (now >= c.until) {
        if (c.open.length < 8) {
          c.until = now + 1600; // no hand yet: keep waiting
          c.open = [];
        } else {
          const sorted = [...c.open].sort((a, b) => a - b);
          c.relaxed = air ? sorted[Math.floor(sorted.length * 0.85)] : sorted[Math.floor(sorted.length * 0.15)];
          c.phase = "press";
          c.until = now + 20000;
          this.tick("lock");
        }
      }
    } else if (v !== null && Number.isFinite(v)) {
      // Provisional press detection relative to the user's own relaxed level.
      const startLv = air ? c.relaxed - 0.15 : c.relaxed * 0.68;
      const endLv = air ? c.relaxed - 0.07 : c.relaxed * 0.82;
      const deeper = air ? v < startLv : v < startLv;
      if (!c.pressing && deeper) {
        c.pressing = true;
        c.cur = v;
      } else if (c.pressing) {
        c.cur = Math.min(c.cur, v);
        const open = air ? v > endLv : v > endLv;
        if (open) {
          c.pressing = false;
          c.mins.push(c.cur);
          this.tick("press");
        }
      }
    }
    const level = c.phase === "press" ? (air ? c.relaxed - 0.15 : c.relaxed * 0.68) : 0;
    if (c.mins.length >= 5 || (c.phase === "press" && now >= c.until)) {
      this.finishClickCalibration();
      return;
    }
    this.set({
      clickCalibrating: { method: c.method, phase: c.phase, until: c.until, presses: c.mins.length, needed: 5, value: v ?? 0, level, pressing: c.pressing },
    });
  }

  private finishClickCalibration(): void {
    const c = this.clickCalib;
    this.clickCalib = null;
    this.set({ clickCalibrating: null });
    this.setPaused(false);
    if (!c || c.mins.length < 3) {
      this.feedback({ kind: "toast", text: "Click calibration needs at least 3 clicks — try again" });
      return;
    }
    if (c.method === "airTap") {
      const depths = c.mins.map((m) => c.relaxed - m).sort((a, b) => a - b);
      const weakest = depths[0];
      const depth = Math.round(Math.min(0.7, Math.max(0.15, weakest * 0.65)) * 100) / 100;
      this.updateSettings({ airTapDepth: depth });
      this.feedback({ kind: "toast", text: `Air tap calibrated (dip ${depth.toFixed(2)})` });
      return;
    }
    const lv = clickLevelsFromPresses(c.open, c.mins, c.method === "thumbTap" ? { lo: 0.08, hi: 0.5 } : { lo: 0.15, hi: 0.6 });
    if (!lv) {
      this.feedback({ kind: "toast", text: "Your clicks and relaxed hand looked too alike — try bigger clicks" });
      return;
    }
    if (c.method === "thumbTap") this.updateSettings({ tapThreshold: lv.threshold, tapRelease: lv.release });
    else this.updateSettings({ pinchThreshold: lv.threshold, pinchRelease: lv.release });
    this.feedback({ kind: "toast", text: `Click calibrated to your hand (${lv.threshold.toFixed(2)} / ${lv.release.toFixed(2)})` });
  }

  // ── gesture recording (opt-in diagnostics, landmarks only, local) ─────
  startRecording(): void {
    if (!this.snap.enabled || this.recorder.active) return;
    this.recorder.start(this.settings, { width: window.innerWidth, height: window.innerHeight }, performance.now());
    this.set({ recording: this.recorder.stats() });
  }

  markRecording(kind: "miss" | "ok"): void {
    if (!this.recorder.active) return;
    this.recorder.mark(kind, performance.now());
    this.set({ recording: this.recorder.stats() });
    this.feedback({ kind: "toast", text: kind === "miss" ? "Marked: that one missed" : "Marked: that worked" });
  }

  stopRecording(): HandRecording | null {
    const r = this.recorder.stop();
    if (r) this.lastRecording = r;
    this.set({ recording: null, recordingReady: !!this.lastRecording });
    return r;
  }

  recording(): HandRecording | null {
    return this.lastRecording;
  }

  /** Save the last recording as a local JSON file (nothing is uploaded). */
  downloadRecording(): boolean {
    const r = this.lastRecording;
    if (!r) return false;
    try {
      const blob = new Blob([JSON.stringify(r)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `hand-gestures-${r.createdAt.replace(/[:.]/g, "-")}.json`;
      a.dataset.handOverlay = "";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      return true;
    } catch {
      return false;
    }
  }

  discardRecording(): void {
    this.lastRecording = null;
    this.set({ recordingReady: false });
  }

  // ── profiles ───────────────────────────────────────────────────────────
  saveProfile(name: string): void {
    const list = upsertProfile(loadProfiles(), name, this.settings);
    saveProfiles(list);
    this.set({ profiles: loadProfiles() });
    this.feedback({ kind: "toast", text: `Profile “${name.trim() || "Profile"}” saved` });
  }

  loadProfile(name: string): void {
    const p = loadProfiles().find((x) => x.name === name);
    if (!p) return;
    this.updateSettings({ ...p.settings });
    this.feedback({ kind: "toast", text: `Profile “${p.name}” loaded` });
  }

  deleteProfile(name: string): void {
    saveProfiles(loadProfiles().filter((x) => x.name !== name));
    this.set({ profiles: loadProfiles() });
  }

  private tick(kind: "press" | "lock"): void {
    if (!this.settings.sound) return;
    try {
      const Ctx = (window as unknown as { AudioContext?: typeof AudioContext }).AudioContext;
      if (!Ctx) return;
      this.audio ??= new Ctx();
      const a = this.audio;
      const o = a.createOscillator();
      const g = a.createGain();
      o.frequency.value = kind === "press" ? 880 : 520;
      g.gain.setValueAtTime(0.0001, a.currentTime);
      g.gain.exponentialRampToValueAtTime(0.06, a.currentTime + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + (kind === "press" ? 0.06 : 0.14));
      o.connect(g).connect(a.destination);
      o.start();
      o.stop(a.currentTime + 0.16);
    } catch {
      /* no audio */
    }
  }

  // ── frames ─────────────────────────────────────────────────────────────
  private onFrame(f: HandFrame): void {
    if (!this.pipeline) return;
    const out = this.pipeline.process(f);
    if (this.recorder.active) this.recorder.frame(f);
    if (out.anchor) this.lastAnchor = out.anchor;
    if (this.calib) this.tickCalibration(out.anchor);
    if (this.clickCalib) this.tickClickCalibration(out.features);
    for (const e of out.events) {
      this.apply(e);
      if (this.recorder.active) this.recorder.event(e, performance.now());
      for (const l of this.eventListeners) l(e);
    }
    // An "off" gesture inside this frame tears the session down: nothing more to update.
    if (!this.pipeline) return;
    // "Will click this" highlight: the clickable a press would land on (every 3rd frame; DOM probes).
    let target = this.snap.target;
    const st = out.state;
    if (this.bridge.target && st.cursor && (st.mode === "tracking" || st.mode === "pressed") && !this.calib && !this.clickCalib) {
      if (this.targetTick++ % 3 === 0) target = this.bridge.target(st.cursor, this.settings.snapRadius);
    } else target = null;
    const mapper = this.pipeline.pointer();
    this.set({
      state: out.state,
      hand: out.hand,
      frameAspect: f.height ? f.width / f.height : 4 / 3,
      stats: this.source?.stats() ?? this.snap.stats,
      paused: this.pipeline?.machine.isPaused() ?? false,
      anchor: out.anchor,
      box: mapper.controlBox(),
      target,
      latencyMs: Math.max(0, Math.round(performance.now() - f.t + (f.inferMs ?? 0))),
      recording: this.recorder.active ? this.recorder.stats() : null,
    });
  }

  private apply(e: HandEvent): void {
    const b = this.bridge;
    const blocked = (r: BridgeResult, x: number, y: number) => {
      if (r.blocked) this.feedback({ kind: "blocked", x, y, reason: r.blocked.reason ?? "Sensitive action", label: r.blocked.label });
    };
    switch (e.type) {
      case "move":
        b.move(e);
        return;
      case "pinchDown": {
        // Magnetic snap: freeze the press on the nearest clickable so a near-miss still lands.
        const p = this.settings.snapRadius > 0 && b.snap ? b.snap(e, this.settings.snapRadius) : e;
        if (p.x !== e.x || p.y !== e.y) {
          this.pipeline?.machine.snapPress(p);
          b.move(p);
        }
        this.tick("press");
        return;
      }
      case "dragArmed":
        this.tick("lock");
        this.set({ lastAction: "drag ready" });
        return;
      case "clickCancelled":
        this.set({ lastAction: "pinch cancelled" });
        return;
      case "click": {
        // Pinch / thumb-tap presses were already snapped at pinchDown; dwell and air-tap clicks snap here.
        const snapHere = (e.via === "dwell" || e.via === "airTap") && this.settings.snapRadius > 0 && b.snap;
        const r = b.click(snapHere ? { ...e, ...b.snap!(e, this.settings.snapRadius) } : e, e.count);
        if (r.blocked) blocked(r, e.x, e.y);
        else this.feedback({ kind: "ripple", x: e.x, y: e.y, variant: e.via === "dwell" ? "dwell" : e.count === 2 ? "double" : "click" });
        this.set({ lastAction: r.blocked ? "blocked" : e.count === 2 ? "double click" : "click" });
        return;
      }
      case "rightClick":
        b.rightClick(e);
        this.feedback({ kind: "ripple", x: e.x, y: e.y, variant: "right" });
        this.set({ lastAction: "right click" });
        return;
      case "dragStart": {
        const r = b.dragStart(e);
        if (r.blocked) {
          blocked(r, e.x, e.y);
          this.pipeline?.machine.reset();
        }
        this.set({ lastAction: r.blocked ? "blocked" : "drag" });
        return;
      }
      case "dragMove":
        b.dragMove(e);
        return;
      case "dragEnd":
        b.dragEnd(e, e.cancelled);
        this.set({ lastAction: e.cancelled ? "drag cancelled" : "drop" });
        return;
      case "scroll": {
        const r = b.scroll(e, e.dx, e.dy);
        this.set({ lastAction: r.ok ? "scroll" : (r.note ?? "scroll") });
        return;
      }
      case "zoom": {
        const r = b.zoom(e, e.factor);
        this.set({ lastAction: r.ok ? (e.factor > 1 ? "zoom in" : "zoom out") : (r.note ?? "zoom") });
        return;
      }
      case "back":
        b.back();
        this.feedback({ kind: "toast", text: "Back" });
        return;
      case "forward":
        b.forward();
        this.feedback({ kind: "toast", text: "Forward" });
        return;
      case "openHud":
        void (this.hooks.openHud?.() ?? Promise.resolve(false)).then((ok) =>
          this.feedback({ kind: "toast", text: ok ? "HUD orb opened" : "The HUD orb runs in the desktop app" }),
        );
        return;
      case "voice":
        void (this.hooks.startVoice?.() ?? Promise.resolve(false)).then((ok) => this.feedback({ kind: "toast", text: ok ? "Voice started" : "Voice is not available here" }));
        return;
      case "pause": {
        this.set({ paused: e.paused, lastAction: e.paused ? "paused" : "resumed" });
        const how = Object.entries(this.settings.gestures).find(([, a]) => a === "pause")?.[0];
        const gesture = how === "thumbsDown" ? "thumbs down" : how === "thumbsUp" ? "thumbs up" : how === "palmHold" ? "an open palm" : how === "fistHold" ? "a fist" : null;
        this.feedback({ kind: "toast", text: e.paused ? `Paused — ${gesture ? `hold ${gesture}, ` : ""}press Ctrl+Alt+P or tap Resume` : "Resumed" });
        return;
      }
      case "recenter":
        this.recenter();
        return;
      case "off":
        void this.disable(e.reason === "gesture" ? "gesture" : "button");
        return;
    }
  }

  // ── keys / resize / channel ────────────────────────────────────────────
  private onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape" && (this.snap.enabled || this.snap.starting)) {
      void this.disable("key");
      return;
    }
    const chord = e.ctrlKey && e.altKey && !e.shiftKey && !e.metaKey;
    if ((e.key === "h" || e.key === "H") && chord) {
      e.preventDefault();
      this.toggle();
      return;
    }
    // Easy pause: Ctrl+Alt+P (or the Pause key) freezes the cursor without turning the camera off.
    if (this.snap.enabled && ((chord && (e.key === "p" || e.key === "P")) || e.key === "Pause")) {
      e.preventDefault();
      this.setPaused(!this.snap.paused);
      return;
    }
    if (this.snap.enabled && chord && (e.key === "c" || e.key === "C")) {
      e.preventDefault();
      this.recenter();
    }
  };

  private onResize = (): void => {
    this.pipeline?.setViewport({ width: window.innerWidth, height: window.innerHeight });
  };

  private onChannel(m: unknown): void {
    const msg = m as { type?: string };
    if (msg?.type === "toggle") this.toggle();
    else if (msg?.type === "off") void this.disable("orb");
    else if (msg?.type === "on") void this.enable("camera");
  }

  private broadcast(): void {
    try {
      this.channel?.postMessage({ type: "state", enabled: this.snap.enabled });
    } catch {
      /* closed */
    }
  }

  // ── test / automation hooks ────────────────────────────────────────────
  /** Push one frame into a scripted session. */
  feed(frame: HandFrame): void {
    if (this.source instanceof ScriptedLandmarkSource) this.source.push(frame);
  }
  /** Play a synthetic gesture script in real time (scripted source only). */
  play(steps: ScriptStep[], fps = 30): Promise<void> {
    if (!(this.source instanceof ScriptedLandmarkSource)) return Promise.resolve();
    return this.source.play(expandScript(steps, fps));
  }
}

let singleton: HandController | null = null;
export function handController(): HandController {
  if (!singleton) {
    singleton = new HandController();
    (window as unknown as { __ibHandControl?: unknown }).__ibHandControl = {
      enable: (kind?: "camera" | "scripted") => singleton!.enable(kind),
      disable: () => singleton!.disable("button"),
      toggle: () => singleton!.toggle(),
      play: (steps: ScriptStep[], fps?: number) => singleton!.play(steps, fps),
      feed: (f: HandFrame) => singleton!.feed(f),
      snapshot: () => singleton!.snapshot(),
      settings: (p?: Partial<HandControlSettings>) => (p ? singleton!.updateSettings(p) : singleton!.snapshot().settings),
      recenter: () => singleton!.recenter(),
      /** Subscribe to pipeline events (automation / diagnostics). Returns an unsubscribe function. */
      onEvent: (cb: (e: HandEvent) => void) => singleton!.onEvent(cb),
      startRecording: () => singleton!.startRecording(),
      stopRecording: () => singleton!.stopRecording(),
      recording: () => singleton!.recording(),
    };
  }
  return singleton;
}
