/**
 * One on-device Whisper per tab, shared by every mic button: the worker and the
 * loaded model survive between utterances, and every button sees the same
 * download progress. Subscribers get {phase, fraction, device, size}.
 */
import { DownloadProgress } from "./whisper-model-cache.js";
import type { WhisperDevice, WhisperSize } from "./stt-engines.js";

export type WhisperPhase = "idle" | "downloading" | "loading" | "ready" | "error";

export interface WhisperState {
  phase: WhisperPhase;
  size: WhisperSize | null;
  device: WhisperDevice | null;
  /** 0..1 while downloading (null = size not known yet). */
  fraction: number | null;
  loadedMb: number;
  totalMb: number;
  error: string | null;
  /** Load time of the last ready model (ms). */
  loadMs: number | null;
}

type Listener = (s: WhisperState) => void;
type WorkerLike = Pick<Worker, "postMessage" | "terminate"> & { onmessage: ((e: MessageEvent) => void) | null; onerror: ((e: ErrorEvent) => void) | null };

const MB = 1024 * 1024;

export class WhisperClient {
  state: WhisperState = { phase: "idle", size: null, device: null, fraction: null, loadedMb: 0, totalMb: 0, error: null, loadMs: null };
  private worker: WorkerLike | null = null;
  private listeners = new Set<Listener>();
  private progress = new DownloadProgress();
  private readyWaiters: Array<{ resolve: () => void; reject: (e: Error) => void }> = [];
  private pending = new Map<number, { resolve: (t: string) => void; reject: (e: Error) => void }>();
  private seq = 0;

  constructor(private readonly makeWorker: () => WorkerLike = defaultWorker) {}

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    fn(this.state);
    return () => this.listeners.delete(fn);
  }

  private set(patch: Partial<WhisperState>) {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l(this.state);
  }

  get ready(): boolean {
    return this.state.phase === "ready";
  }

  /** Start (or reuse) loading this size. Resolves when the model is ready. */
  load(size: WhisperSize, device: WhisperDevice): Promise<void> {
    if (this.state.phase === "ready" && this.state.size === size) return Promise.resolve();
    const p = new Promise<void>((resolve, reject) => this.readyWaiters.push({ resolve, reject }));
    if ((this.state.phase === "downloading" || this.state.phase === "loading") && this.state.size === size) return p;
    if (this.worker && this.state.size !== size) this.reset();
    this.progress = new DownloadProgress();
    this.set({ phase: "downloading", size, device, fraction: null, loadedMb: 0, totalMb: 0, error: null });
    const w = this.ensureWorker();
    w.postMessage({ type: "load", size, device });
    return p;
  }

  transcribe(audio: Float32Array, opts: { language?: string; partial?: boolean } = {}): Promise<string> {
    const w = this.ensureWorker();
    const id = ++this.seq;
    return new Promise<string>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      // Copy: the caller keeps recording into its own buffer.
      const copy = audio.slice();
      w.postMessage({ type: "transcribe", id, audio: copy, language: opts.language || undefined, partial: opts.partial }, [copy.buffer]);
    });
  }

  /** Drop the worker (and its GPU memory). Next load starts fresh. */
  reset(): void {
    this.worker?.terminate();
    this.worker = null;
    for (const p of this.pending.values()) p.reject(new Error("speech model was unloaded"));
    this.pending.clear();
    this.set({ phase: "idle", fraction: null, error: null });
  }

  private ensureWorker(): WorkerLike {
    if (this.worker) return this.worker;
    const w = this.makeWorker();
    w.onmessage = (e) => this.onMessage(e.data as Record<string, unknown>);
    w.onerror = (e) => this.fail(e.message || "the speech worker crashed");
    this.worker = w;
    return w;
  }

  private fail(message: string) {
    this.set({ phase: "error", error: message });
    for (const w of this.readyWaiters.splice(0)) w.reject(new Error(message));
    for (const p of this.pending.values()) p.reject(new Error(message));
    this.pending.clear();
  }

  /** Exposed for tests. */
  onMessage(msg: Record<string, unknown>): void {
    switch (msg.type) {
      case "progress": {
        const ev = (msg.ev ?? {}) as { status?: string; file?: string; loaded?: number; total?: number };
        if (ev.status === "fallback") {
          this.set({ device: "wasm" });
          return;
        }
        this.progress.update(ev);
        const f = this.progress.fraction;
        this.set({
          phase: f !== null && f >= 1 ? "loading" : this.state.phase === "ready" ? "ready" : "downloading",
          fraction: f,
          loadedMb: Math.round(this.progress.loadedBytes / MB),
          totalMb: Math.round(this.progress.totalBytes / MB),
        });
        return;
      }
      case "ready":
        this.set({ phase: "ready", fraction: 1, device: (msg.device as WhisperDevice) ?? this.state.device, loadMs: Number(msg.ms) || null, error: null });
        for (const w of this.readyWaiters.splice(0)) w.resolve();
        return;
      case "result": {
        const p = this.pending.get(Number(msg.id));
        this.pending.delete(Number(msg.id));
        p?.resolve(String(msg.text ?? ""));
        return;
      }
      case "error": {
        const message = String(msg.message ?? "speech model error");
        if (typeof msg.id === "number") {
          const p = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          p?.reject(new Error(message));
        } else this.fail(message);
        return;
      }
    }
  }
}

function defaultWorker(): WorkerLike {
  return new Worker(new URL("./whisper.worker.ts", import.meta.url), { type: "module", name: "infinibot-whisper" }) as WorkerLike;
}

let shared: WhisperClient | null = null;
/** The tab-wide instance every mic button uses. */
export function whisperClient(): WhisperClient {
  shared ??= new WhisperClient();
  return shared;
}
