/**
 * Landmark sources.
 *  - CameraLandmarkSource: webcam → (downscaled ImageBitmap) → worker → HandFrame.
 *    The worker is a CLASSIC worker served from <base>/hand-control/ (see
 *    public/hand-control/hand-landmarker.worker.js); if it cannot start, the
 *    landmarker runs on the main thread instead (throttled) with a status note.
 *    One frame in flight at a time (no queue build-up), paused while the tab
 *    is hidden, and stop() releases the camera (tracks stopped, light off).
 *  - ScriptedLandmarkSource: frames pushed by code (tests, e2e harness,
 *    recorded sessions). Same interface, no camera.
 */
import { MainThreadLandmarker } from "./main-thread-landmarker.js";
import type { DetectedHand, HandFrame } from "./types.js";

export interface SourceStats {
  fps: number;
  inferMs: number;
  delegate: string | null;
  cameraLabel: string | null;
  /** One-line status shown in the HUD (e.g. main-thread fallback). */
  note?: string | null;
}

export interface LandmarkSource {
  readonly kind: "camera" | "scripted";
  start(): Promise<void>;
  stop(): void;
  onFrame(cb: (f: HandFrame) => void): void;
  onError(cb: (message: string, fatal: boolean) => void): void;
  stats(): SourceStats;
  /** Camera preview element (camera source only). */
  video(): HTMLVideoElement | null;
}

export async function listCameras(): Promise<Array<{ id: string; label: string }>> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter((d) => d.kind === "videoinput")
    .map((d, i) => ({ id: d.deviceId, label: d.label || `Camera ${i + 1}` }));
}

class LoadTimeout extends Error {}

class FpsMeter {
  private times: number[] = [];
  private infer: number[] = [];
  tick(t: number, inferMs: number): void {
    this.times.push(t);
    this.infer.push(inferMs);
    while (this.times.length && t - this.times[0] > 1000) {
      this.times.shift();
      this.infer.shift();
    }
  }
  fps(): number {
    return this.times.length;
  }
  inferMs(): number {
    return this.infer.length ? this.infer.reduce((a, b) => a + b, 0) / this.infer.length : 0;
  }
}

/** Longest side sent to the model; the landmarker resizes to 192–224 px internally anyway. */
const SEND_MAX = 480;

export class CameraLandmarkSource implements LandmarkSource {
  readonly kind = "camera" as const;
  private stream: MediaStream | null = null;
  private el: HTMLVideoElement | null = null;
  private worker: Worker | null = null;
  private main: MainThreadLandmarker | null = null;
  private note: string | null = null;
  private lastMainAt = 0;
  private modelUrlAbs = "";
  private wasmBase = "";
  /** Frame errors before the first good result (worker / main thread). */
  private frameErrors = 0;
  private gotResult = false;
  private switching = false;
  private stopped = false;
  private inFlight = false;
  private running = false;
  private frameCb: (f: HandFrame) => void = () => {};
  private errCb: (m: string, fatal: boolean) => void = () => {};
  private meter = new FpsMeter();
  private delegate: string | null = null;
  private label: string | null = null;
  private rafId = 0;
  private vfcId = 0;

  constructor(private readonly opts: { cameraId: string | null; modelUrl: string; delegate?: "auto" | "gpu" | "cpu" }) {}

  onFrame(cb: (f: HandFrame) => void): void {
    this.frameCb = cb;
  }
  onError(cb: (m: string, fatal: boolean) => void): void {
    this.errCb = cb;
  }
  video(): HTMLVideoElement | null {
    return this.el;
  }
  stats(): SourceStats {
    return { fps: this.meter.fps(), inferMs: this.meter.inferMs(), delegate: this.delegate, cameraLabel: this.label, note: this.note };
  }

  async start(): Promise<void> {
    this.stopped = false;
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("This browser has no camera access (needs HTTPS or localhost).");
    const video: MediaTrackConstraints = { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30, max: 30 } };
    if (this.opts.cameraId) video.deviceId = { exact: this.opts.cameraId };
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
    } catch (err) {
      if (this.opts.cameraId && (err as DOMException)?.name === "OverconstrainedError") {
        delete video.deviceId; // saved camera unplugged → any camera
        this.stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
      } else throw err;
    }
    this.label = this.stream.getVideoTracks()[0]?.label || "Camera";
    const el = document.createElement("video");
    el.muted = true;
    el.playsInline = true;
    el.autoplay = true;
    el.srcObject = this.stream;
    this.el = el;
    await el.play().catch(() => {});

    const modelUrl = new URL(this.opts.modelUrl, location.href).href;
    const workerUrl = new URL("hand-landmarker.worker.js", modelUrl).href;
    this.modelUrlAbs = modelUrl;
    this.wasmBase = new URL("wasm/", modelUrl).href;
    // Diagnostics / e2e: localStorage "infinibot.handControl.mainThread" = "1" skips the worker.
    let forceMain = false;
    try {
      forceMain = localStorage.getItem("infinibot.handControl.mainThread") === "1";
    } catch {
      /* storage blocked */
    }
    try {
      if (forceMain) throw new Error("main thread forced");
      await this.startWorker(workerUrl, modelUrl);
    } catch (err) {
      if (err instanceof LoadTimeout) {
        this.stop();
        throw err;
      }
      // Worker could not run MediaPipe here (e.g. "ModuleFactory not set." on WebKit/Electron):
      // run it on the main thread so Hand control still works.
      console.warn("[hand-control] worker unavailable, using main thread:", err);
      try {
        await this.useMainThread();
      } catch (err2) {
        this.stop();
        throw err2;
      }
    }
    this.running = true;
    this.schedule();
  }

  /** Swap the worker for a main-thread landmarker (keeps the camera running). */
  private async useMainThread(): Promise<void> {
    this.worker?.terminate();
    this.worker = null;
    this.inFlight = false;
    this.frameErrors = 0;
    this.gotResult = false;
    const main = await MainThreadLandmarker.create(this.modelUrlAbs, this.wasmBase, this.opts.delegate ?? "auto");
    if (this.stopped) {
      main.close(); // turned off while loading
      return;
    }
    this.main = main;
    this.delegate = `${this.main.delegate} · main thread`;
    this.note = "Main-thread tracking · worker unavailable";
  }

  /**
   * A frame failed. The landmarker can load but still fail every frame (MediaPipe uploads images through
   * WebGL even on the CPU delegate; some WebViews have no WebGL in workers). Before the first good frame:
   * worker → switch to the main thread; main thread → fatal with the reason instead of a silent 0 fps.
   */
  private frameFailed(message: string): void {
    if (this.gotResult || this.switching || !this.running) return;
    this.frameErrors += 1;
    if (this.worker && this.frameErrors >= 8) {
      this.switching = true;
      console.warn("[hand-control] worker frames failing, switching to main thread:", message);
      this.useMainThread()
        .catch((err) => this.errCb(`Hand tracking could not start: ${String((err as Error)?.message ?? err)}`, true))
        .finally(() => {
          this.switching = false;
          // pump() stopped rescheduling while switching (early return) → restart the single frame loop.
          if (this.running) this.schedule();
        });
    } else if (this.main && this.frameErrors >= 20) {
      this.running = false;
      this.errCb(`Hand tracking can't run in this window: ${message}`, true);
    }
  }

  private startWorker(workerUrl: string, modelUrl: string): Promise<void> {
    // Classic worker on purpose (no { type: "module" }): MediaPipe needs native importScripts.
    const worker = new Worker(workerUrl, { name: "hand-landmarker" });
    this.worker = worker;
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new LoadTimeout("Hand tracking model took too long to load")), 30000);
      worker.onmessage = (e: MessageEvent) => {
        const m = e.data as { type: string; delegate?: string; message?: string; fatal?: boolean; renderer?: string; gpuError?: string };
        if (m.type === "ready") {
          clearTimeout(timer);
          this.delegate = m.delegate ? `${m.delegate}${m.delegate === "GPU" && m.renderer ? ` · ${m.renderer}` : ""}` : null;
          if (m.gpuError) console.info("[hand-control] GPU delegate failed, using CPU:", m.gpuError);
          worker.onmessage = (ev: MessageEvent) => this.onWorker(ev.data);
          resolve();
        } else if (m.type === "error" && m.fatal) {
          clearTimeout(timer);
          reject(new Error(m.message));
        }
      };
      worker.onerror = (e) => {
        clearTimeout(timer);
        e.preventDefault?.();
        reject(new Error(e.message || "Hand tracking worker failed to start"));
      };
      worker.postMessage({ type: "init", modelUrl, delegate: this.opts.delegate ?? "auto", numHands: 2 });
    });
  }

  private onWorker(m: { type: string; t?: number; width?: number; height?: number; hands?: DetectedHand[]; inferMs?: number; message?: string; fatal?: boolean }): void {
    if (m.type === "result") {
      this.inFlight = false;
      this.gotResult = true;
      this.meter.tick(performance.now(), m.inferMs ?? 0);
      this.frameCb({ t: m.t!, width: m.width!, height: m.height!, hands: m.hands ?? [], inferMs: m.inferMs });
    } else if (m.type === "error") {
      this.inFlight = false;
      if (!m.fatal) this.frameFailed(m.message ?? "Hand tracking error");
      this.errCb(m.message ?? "Hand tracking error", !!m.fatal);
    }
  }

  private schedule(): void {
    if (!this.running || !this.el) return;
    const el = this.el as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number };
    if (el.requestVideoFrameCallback) this.vfcId = el.requestVideoFrameCallback(() => this.pump());
    else this.rafId = requestAnimationFrame(() => this.pump());
  }

  private async pump(): Promise<void> {
    if (!this.running || !this.el || this.switching || (!this.worker && !this.main)) return;
    try {
      // Main-thread fallback: cap at ~15 fps so the UI keeps its frame budget.
      if (this.main && performance.now() - this.lastMainAt < 66) return;
      if (!this.inFlight && !document.hidden && this.el.readyState >= 2 && this.el.videoWidth) {
        const w = this.el.videoWidth;
        const h = this.el.videoHeight;
        const k = Math.min(1, SEND_MAX / Math.max(w, h));
        const bitmap = await createImageBitmap(this.el, { resizeWidth: Math.round(w * k), resizeHeight: Math.round(h * k), resizeQuality: "low" });
        if (this.main) {
          this.lastMainAt = performance.now();
          const t = performance.now();
          try {
            const { hands, inferMs } = this.main.detect(bitmap, t);
            this.gotResult = true;
            this.meter.tick(performance.now(), inferMs);
            this.frameCb({ t, width: bitmap.width, height: bitmap.height, hands, inferMs });
          } catch (err) {
            this.frameFailed(String((err as Error)?.message ?? err));
          } finally {
            bitmap.close();
          }
          return;
        }
        if (!this.running || !this.worker) {
          bitmap.close();
          return;
        }
        this.inFlight = true;
        this.worker.postMessage({ type: "frame", bitmap, t: performance.now() }, [bitmap]);
      }
    } catch (err) {
      this.inFlight = false;
      this.errCb(String((err as Error)?.message ?? err), false);
    } finally {
      this.schedule();
    }
  }

  stop(): void {
    this.stopped = true;
    this.running = false;
    cancelAnimationFrame(this.rafId);
    const el = this.el as (HTMLVideoElement & { cancelVideoFrameCallback?: (id: number) => void }) | null;
    if (el?.cancelVideoFrameCallback && this.vfcId) el.cancelVideoFrameCallback(this.vfcId);
    try {
      this.worker?.postMessage({ type: "close" });
    } catch {
      /* already gone */
    }
    this.worker?.terminate();
    this.worker = null;
    this.main?.close();
    this.main = null;
    // Release the camera: stop every track so the OS camera light goes off.
    for (const tr of this.stream?.getTracks() ?? []) tr.stop();
    this.stream = null;
    if (this.el) {
      this.el.pause();
      this.el.srcObject = null;
      this.el = null;
    }
    this.inFlight = false;
  }

  /** True while the camera stream is live (for the indicator + tests). */
  cameraLive(): boolean {
    return !!this.stream?.getVideoTracks().some((t) => t.readyState === "live");
  }
}

export class ScriptedLandmarkSource implements LandmarkSource {
  readonly kind = "scripted" as const;
  private cb: (f: HandFrame) => void = () => {};
  private meter = new FpsMeter();
  private running = false;
  private timer: ReturnType<typeof setTimeout> | null = null;

  onFrame(cb: (f: HandFrame) => void): void {
    this.cb = cb;
  }
  onError(): void {}
  video(): HTMLVideoElement | null {
    return null;
  }
  stats(): SourceStats {
    return { fps: this.meter.fps(), inferMs: 0, delegate: "scripted", cameraLabel: null };
  }
  async start(): Promise<void> {
    this.running = true;
  }
  stop(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  push(frame: HandFrame): void {
    if (!this.running) return;
    this.meter.tick(performance.now(), 0);
    this.cb({ ...frame, t: performance.now() });
  }

  /** Plays frames in real time (frame.t deltas), resolving when done. */
  play(frames: HandFrame[]): Promise<void> {
    return new Promise((resolve) => {
      let i = 0;
      const step = () => {
        if (!this.running || i >= frames.length) {
          resolve();
          return;
        }
        const f = frames[i];
        this.push(f);
        const next = frames[i + 1];
        i += 1;
        this.timer = setTimeout(step, next ? Math.max(0, next.t - f.t) : 0);
      };
      step();
    });
  }
}
