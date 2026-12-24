/**
 * Main-thread fallback for hand tracking. Used only when the classic worker
 * (public/hand-control/hand-landmarker.worker.js) cannot start, so Hand control
 * still works instead of bricking the overlay. On the main thread MediaPipe
 * loads its WASM glue with a <script> tag, which sets window.ModuleFactory.
 * Costs ~20–30 ms of main-thread time per frame, so the caller throttles it.
 */
import type { DetectedHand } from "./types.js";

type Category = { categoryName?: string; score?: number };
export type RawLandmarkerResult = {
  landmarks?: Array<Array<{ x: number; y: number; z: number }>>;
  handedness?: Category[][];
  handednesses?: Category[][];
};

/** MediaPipe result → our hands. Its labels assume a mirrored (selfie) image; our frames are raw → flip. */
export function toHands(r: RawLandmarkerResult): DetectedHand[] {
  return (r.landmarks ?? []).map((lms, i) => {
    const cat = r.handedness?.[i]?.[0] ?? r.handednesses?.[i]?.[0];
    const label = cat?.categoryName === "Left" ? "right" : "left";
    return { landmarks: lms.map((p) => ({ x: p.x, y: p.y, z: p.z })), handedness: label, score: cat?.score ?? 0 } as DetectedHand;
  });
}

type Landmarker = { detectForVideo(src: ImageBitmap | HTMLVideoElement, ts: number): RawLandmarkerResult; close(): void };

export class MainThreadLandmarker {
  private lastTs = 0;
  private constructor(
    private lm: Landmarker,
    readonly delegate: "GPU" | "CPU",
  ) {}

  /** wasmBase: directory holding vision_wasm_internal.{js,wasm} (no trailing slash needed). */
  static async create(modelUrl: string, wasmBase: string, delegate: "auto" | "gpu" | "cpu"): Promise<MainThreadLandmarker> {
    // MediaPipe logs routine INFO/W lines ("Created TensorFlow Lite XNNPACK delegate…") via console.error
    // while it starts; demote just those, just for this call, so the app console stays clean.
    const rawError = console.error;
    console.error = (...args: unknown[]) => {
      if (/^(INFO:|I\d{4} |W\d{4} |WARNING: )/.test(String(args[0] ?? ""))) console.debug(...args);
      else rawError.apply(console, args);
    };
    try {
      return await MainThreadLandmarker.load(modelUrl, wasmBase, delegate);
    } finally {
      console.error = rawError;
    }
  }

  private static async load(modelUrl: string, wasmBase: string, delegate: "auto" | "gpu" | "cpu"): Promise<MainThreadLandmarker> {
    const { FilesetResolver, HandLandmarker } = await import("ib-mediapipe-vision/vision_bundle.mjs");
    const fileset = await FilesetResolver.forVisionTasks(wasmBase.replace(/\/$/, ""));
    const opts = (d: "GPU" | "CPU") => ({
      baseOptions: { modelAssetPath: modelUrl, delegate: d },
      runningMode: "VIDEO" as const,
      numHands: 2,
      minHandDetectionConfidence: 0.6,
      minHandPresenceConfidence: 0.6,
      minTrackingConfidence: 0.55,
    });
    // The fallback favours "it works": CPU unless the user explicitly chose GPU.
    if (delegate === "gpu") {
      try {
        return new MainThreadLandmarker((await HandLandmarker.createFromOptions(fileset, opts("GPU"))) as unknown as Landmarker, "GPU");
      } catch {
        /* fall through to CPU — createFromOptions reloads the glue each time */
      }
    }
    return new MainThreadLandmarker((await HandLandmarker.createFromOptions(fileset, opts("CPU"))) as unknown as Landmarker, "CPU");
  }

  detect(src: ImageBitmap, t: number): { hands: DetectedHand[]; inferMs: number } {
    const ts = Math.max(t, this.lastTs + 1); // VIDEO mode needs strictly increasing timestamps
    this.lastTs = ts;
    const t0 = performance.now();
    const r = this.lm.detectForVideo(src, ts);
    return { hands: toHands(r), inferMs: performance.now() - t0 };
  }

  close(): void {
    try {
      this.lm.close();
    } catch {
      /* already closed */
    }
  }
}
