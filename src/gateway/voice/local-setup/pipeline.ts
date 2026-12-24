/**
 * Local voice pipeline control: one "Start" for the whole local voice stack,
 * live per-component status, Start / Stop / Restart per component, a
 * speak-then-transcribe self-test and the GPU-busy way out.
 *
 *   components   stt (speech-to-text) + tts (the voice). Each is served by
 *                the built-in engine, a Docker container (Speaches / Kokoro;
 *                Speaches can serve both) or a cloud provider with a key.
 *   status       deriveComponentStatus() — a pure state machine over probed
 *                facts: not-installed → downloading x% → starting → warming
 *                model → ready, or stopped / error (with a plain-English fix).
 *   start        nothing installed → the one-click setup job (download
 *                progress streams from it); otherwise start what is stopped,
 *                wait for it to answer, then warm the model with a tiny real
 *                request so a full GPU shows up now, not on the first word.
 *
 * Only containers this install owns are ever started or stopped (the setup
 * record's containers and the infinibot-* names) — never anything else, and
 * never robovoice-* containers.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { realExec, type Exec } from "./detect.js";
import {
  SMALLER_STT_MODEL,
  checkGpu,
  checkRam,
  explainGpuBusy,
  isGpuOutOfMemory,
  realGpuCheckDeps,
  type GpuFix,
  type GpuReport,
  type RamReport,
} from "./gpu-check.js";
import { DEFAULT_PROJECT, LEGACY_CONTAINERS, friendlyError, type FriendlyError } from "./plan.js";
import {
  getLocalVoiceSetup,
  readSetupState,
  setupStatePath,
  type SetupOptions,
  type SetupPhase,
  type SetupState,
} from "./runner.js";
import { wordErrorRate } from "../native-engine/wer.js";
import type { EngineStatus } from "../native-engine/supervisor.js";

export type ComponentId = "stt" | "tts";
export type ComponentPhase =
  | "not-installed"
  | "stopped"
  | "downloading"
  | "starting"
  | "warming"
  | "ready"
  | "error";
export type ComponentBackend = "engine" | "docker" | "cloud" | "none";
export type ComponentAction = "start" | "stop" | "restart";

export const COMPONENT_LABELS: Record<ComponentId, string> = {
  stt: "Speech-to-text",
  tts: "Voice (text-to-speech)",
};

/** Spoken by the self-test; speech-to-text must hear these words back. */
export const SELF_TEST_PHRASE = "Hello! Your voice is ready.";

export interface ComponentError extends FriendlyError {
  /** Ways out the UI offers as buttons (GPU full → processor / smaller model). */
  fixes?: GpuFix[];
}

export interface ComponentStatus {
  id: ComponentId;
  label: string;
  phase: ComponentPhase;
  /** Download percent while phase = downloading. */
  percent: number | null;
  /** One plain line under the status ("Running on your graphics card"). */
  detail: string;
  error: ComponentError | null;
  backend: ComponentBackend;
  /** speaches / kokoro / built-in / openai / elevenlabs / … */
  provider: string;
  model?: string;
  url?: string;
  container?: string | null;
  actions: ComponentAction[];
}

/** Everything the state machine looks at for one component. */
export interface ComponentFacts {
  id: ComponentId;
  backend: ComponentBackend;
  provider: string;
  model?: string;
  url?: string;
  container?: string | null;
  /** Cloud only: a key is set (InfiniBot API keys, voice.json or env). */
  hasKey?: boolean;
  /** Engine models on disk / container exists. */
  installed: boolean;
  /** The one-click setup job, when one ran. */
  job?: {
    running: boolean;
    phase: SetupPhase;
    percent: number | null;
    error: FriendlyError | null;
  } | null;
  containerStatus?: string | null;
  engineStatus?: EngineStatus | null;
  /** The service answers HTTP health. */
  answers: boolean;
  /** A start / warm-up for this component is in flight. */
  starting?: boolean;
  warming?: boolean;
  /** Last raw error from a start, warm-up, self-test or real request. */
  lastError?: string | null;
  /** Filled in when lastError is the GPU running out of memory. */
  gpuBusy?: { message: string; fixes: GpuFix[] } | null;
  /** A server error from GPU speech-to-text while the GPU is nearly full. */
  gpuSuspect?: boolean;
  /** Speech-to-text runs on the graphics card. */
  onGpu?: boolean;
}

const PROVIDER_NAMES: Record<string, string> = {
  openai: "OpenAI",
  groq: "Groq",
  deepgram: "Deepgram",
  elevenlabs: "ElevenLabs",
  cartesia: "Cartesia",
  speaches: "Speaches",
  kokoro: "Kokoro",
  engine: "built-in engine",
};

export function providerName(id: string): string {
  return PROVIDER_NAMES[id] ?? id;
}

const SETUP_STARTING = new Set<SetupPhase>(["checking", "starting-docker", "starting", "wiring"]);
const SETUP_WARMING = new Set<SetupPhase>(["model", "testing"]);
const SETUP_WAITING = new Set<SetupPhase>(["needs-docker", "needs-permission", "needs-sudo"]);

/** Pure: the user-facing status of one component. */
export function deriveComponentStatus(f: ComponentFacts): ComponentStatus {
  const base = {
    id: f.id,
    label: COMPONENT_LABELS[f.id],
    backend: f.backend,
    provider: f.provider,
    ...(f.model ? { model: f.model } : {}),
    ...(f.url ? { url: f.url } : {}),
    ...(f.container !== undefined ? { container: f.container } : {}),
    percent: null as number | null,
    error: null as ComponentError | null,
  };
  const out = (
    phase: ComponentPhase,
    detail: string,
    actions: ComponentAction[],
    extra: Partial<ComponentStatus> = {},
  ): ComponentStatus => ({ ...base, phase, detail, actions, ...extra });

  // Cloud: ready as soon as a key is set — nothing to start.
  if (f.backend === "cloud") {
    const name = providerName(f.provider);
    if (f.hasKey) return out("ready", `${name} (cloud, your key)`, []);
    return out("error", `${name} needs an API key`, [], {
      error: {
        code: "no-key",
        title: `Add your ${name} key`,
        message: `${COMPONENT_LABELS[f.id]} is set to ${name}, but no ${name} API key is saved in InfiniBot.`,
        action: `Paste your ${name} key under Cloud voices and press Test & save, or switch this to Local.`,
      },
    });
  }

  // The one-click setup job owns the status while it runs.
  if (f.job?.running) {
    if (f.job.phase === "downloading")
      return out(
        "downloading",
        `Downloading${f.job.percent != null ? ` ${f.job.percent}%` : ""}`,
        ["stop"],
        {
          percent: f.job.percent,
        },
      );
    if (SETUP_WARMING.has(f.job.phase)) return out("warming", "Loading the speech model", ["stop"]);
    if (SETUP_STARTING.has(f.job.phase)) return out("starting", "Starting", ["stop"]);
  }
  if (f.job && !f.job.running && SETUP_WAITING.has(f.job.phase) && !f.answers) {
    return out("error", "Docker needs your attention", ["start"], {
      error: {
        code: f.job.phase,
        title: "Docker needs your attention",
        message: "The Docker voice engine can't start until Docker is ready on this computer.",
        action: "Follow the steps in the setup panel, then press Start again.",
      },
    });
  }

  // A full graphics card: say who holds it and offer the ways out.
  if (f.gpuBusy && (isGpuOutOfMemory(f.lastError) || f.gpuSuspect)) {
    return out("error", "Graphics card is full", ["start", "restart"], {
      error: {
        code: "gpu-busy",
        title: "Your graphics card is full",
        message: isGpuOutOfMemory(f.lastError)
          ? f.gpuBusy.message
          : `Speech-to-text failed while your graphics card is nearly full, so it most likely ran out of memory. ${f.gpuBusy.message.replace(/^Your graphics card ran out of memory for speech-to-text\.\s*/, "")}`.trim(),
        action: "Use the processor instead, switch to a smaller speech model, or try again later.",
        fixes: f.gpuBusy.fixes,
      },
    });
  }

  if (f.backend === "none" || !f.installed) {
    if (f.job && !f.job.running && f.job.phase === "failed" && f.job.error) {
      return out("error", f.job.error.title, ["start"], { error: f.job.error });
    }
    return out("not-installed", "Not set up on this computer yet", ["start"]);
  }

  if (f.answers) {
    if (f.warming) return out("warming", "Loading the speech model", ["stop"]);
    if (f.lastError) {
      const e = runtimeError(f.id, f.lastError);
      return out("error", e.title, ["restart", "stop"], { error: e });
    }
    const where =
      f.backend === "engine"
        ? "Built-in engine"
        : f.container
          ? `Docker · ${f.container}`
          : `Docker · ${f.url ?? ""}`.trim();
    const hw = f.id === "stt" && f.onGpu ? " · graphics card" : "";
    return out("ready", `${where}${hw}`, ["stop", "restart"]);
  }

  // Not answering.
  if (f.starting || f.engineStatus === "starting") return out("starting", "Starting", ["stop"]);
  if (f.engineStatus === "crashed") {
    const e = runtimeError(f.id, f.lastError ?? "voice engine stopped");
    return out("error", "The voice engine keeps stopping", ["restart"], {
      error: { ...e, title: "The voice engine keeps stopping" },
    });
  }
  if (f.containerStatus === "running") {
    // Up but not answering yet (still booting) — unless a start already failed.
    if (f.lastError) {
      const e = runtimeError(f.id, f.lastError);
      return out("error", e.title, ["restart", "stop"], { error: e });
    }
    return out("starting", "Starting", ["stop", "restart"]);
  }
  if (f.job && !f.job.running && f.job.phase === "failed" && f.job.error) {
    return out("error", f.job.error.title, ["start"], { error: f.job.error });
  }
  if (f.lastError) {
    const e = runtimeError(f.id, f.lastError);
    return out("error", e.title, ["start"], { error: e });
  }
  return out("stopped", "Stopped", ["start"]);
}

// ── topology: where each local component lives ─────────────────────────────

export interface Topology {
  stt: ComponentFacts;
  tts: ComponentFacts;
}

export interface PipelineStatus {
  supported: true;
  components: ComponentStatus[];
  /** Everything chosen is ready. */
  ready: boolean;
  /** Any component runs locally (Start applies). */
  hasLocal: boolean;
  gpu: GpuReport | null;
  ram: RamReport;
  /** Shown before Start when the GPU is nearly full / memory is low. */
  warnings: string[];
  autoStart: boolean;
  selfTest: SelfTestResult | null;
  busy: boolean;
  updatedAt: number;
}

export interface SelfTestResult {
  ok: boolean;
  phrase: string;
  heard: string | null;
  tts: { ok: boolean; provider: string; ms: number; bytes?: number; error?: string };
  stt: { ok: boolean; provider: string; ms: number; error?: string };
  at: number;
  /** Plain sentence for the UI. */
  summary: string;
}

/** Container names this install may start/stop. Never anything else. */
export function ownedContainer(name: string | null | undefined, setup: SetupState | null): boolean {
  if (!name) return false;
  if (/^robovoice/i.test(name)) return false;
  const fromSetup = Object.values(setup?.services ?? {}).some((s) => s?.container === name);
  return (
    fromSetup ||
    Object.values(LEGACY_CONTAINERS).includes(name) ||
    name.startsWith(`${DEFAULT_PROJECT}-`)
  );
}

export interface PipelineDeps {
  exec: Exec;
  fetch: typeof fetch;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  dockerCli: string;
  gpu: () => Promise<GpuReport>;
  ram: () => RamReport;
  setupState: () => SetupState | null;
  runner: () => {
    start(o?: SetupOptions): SetupState;
    status(): SetupState;
    isRunning(): boolean;
    cancel(): SetupState;
    onChange(fn: (s: SetupState) => void): () => void;
  };
  engine: () => {
    state: {
      status: EngineStatus;
      url: string | null;
      lastError: string | null;
      sttDevice: string | null;
    };
    isRunning(): boolean;
    start(cfg: import("../native-engine/supervisor.js").EngineConfig): void;
    stop(): void;
    waitReady(ms: number): Promise<boolean>;
  };
  /** voice.json view: which components are local, their models, autoStart. */
  voice: () => import("../config.js").VoiceConfig | null;
  saveVoice: (cfg: import("../config.js").VoiceConfig) => void;
  urls: () => { kokoro: string; speaches: string };
  hasCloudKey: (id: ComponentId, provider: string) => boolean;
  localSttModel: () => string;
  /** Synthesize / transcribe through a CLOUD provider (self-test only). */
  cloudTts: (text: string) => Promise<Buffer>;
  cloudStt: (wav: Buffer) => Promise<string>;
  healthTimeoutMs: number;
  /** Remembered across restarts: Speaches (not a Kokoro container) serves the voice. */
  speachesServesTts: { get(): boolean; set(v: boolean): void };
}

const SPEACHES_KOKORO = /kokoro/i;

/** A second of silence (16 kHz mono PCM WAV): warms Whisper without speech. */
export function silentWav(ms = 600, rate = 16000): Buffer {
  const samples = Math.round((rate * ms) / 1000);
  const b = Buffer.alloc(44 + samples * 2);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + samples * 2, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(samples * 2, 40);
  return b;
}

export class LocalVoicePipeline {
  private lastError: Partial<Record<ComponentId, string | null>> = {};
  private warming: Partial<Record<ComponentId, boolean>> = {};
  private starting: Partial<Record<ComponentId, boolean>> = {};
  private gpuReport: GpuReport | null = null;
  private gpuAt = 0;
  private selfTestResult: SelfTestResult | null = null;
  private listeners = new Set<(s: PipelineStatus) => void>();
  private actionChain: Promise<unknown> = Promise.resolve();
  private inFlight = 0;
  private lastStatus: PipelineStatus | null = null;

  constructor(private deps: PipelineDeps) {}

  onChange(fn: (s: PipelineStatus) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Record a real request's failure (the STT route calls this on a GPU OOM). */
  noteError(id: ComponentId, raw: string | null): void {
    this.lastError[id] = raw;
    void this.emit();
  }

  lastKnownStatus(): PipelineStatus | null {
    return this.lastStatus;
  }

  // ── facts ────────────────────────────────────────────────────────────────

  private async gpu(force = false): Promise<GpuReport> {
    if (!force && this.gpuReport && this.deps.now() - this.gpuAt < 15_000) return this.gpuReport;
    try {
      this.gpuReport = await this.deps.gpu();
    } catch {
      this.gpuReport = { available: false, processes: [], busy: false };
    }
    this.gpuAt = this.deps.now();
    return this.gpuReport;
  }

  private async get(url: string, ms = 2500): Promise<Response | null> {
    try {
      return await this.deps.fetch(url, { signal: AbortSignal.timeout(ms) });
    } catch {
      return null;
    }
  }

  private async inspect(name: string): Promise<string | null> {
    const r = await this.deps.exec(
      this.deps.dockerCli,
      ["container", "inspect", name, "--format", "{{.State.Status}}"],
      { timeoutMs: 6000 },
    );
    return r.ok ? r.stdout.trim() || null : null;
  }

  private async models(url: string): Promise<string[] | null> {
    const r = await this.get(`${url}/v1/models`);
    if (!r?.ok) return null;
    try {
      const j = (await r.json()) as { data?: Array<{ id?: string }> };
      return (j.data ?? []).map((m) => m.id ?? "").filter(Boolean);
    } catch {
      return null;
    }
  }

  /** Probe where each component runs and what state it is in. */
  async topology(): Promise<Topology> {
    const voice = this.deps.voice();
    const setup = this.deps.setupState();
    const runner = this.deps.runner();
    const job =
      runner.isRunning() || setup ? jobFacts(runner.isRunning() ? runner.status() : setup) : null;
    const engine = this.deps.engine();
    const urls = this.deps.urls();

    const sttLocal = !voice || voice.stt.provider === "native";
    const ttsLocal = !voice || voice.tts.provider === "native";
    const facts = (
      id: ComponentId,
      f: Omit<ComponentFacts, "id" | "lastError" | "warming" | "starting">,
    ): ComponentFacts => ({
      id,
      ...f,
      lastError: this.lastError[id] ?? null,
      warming: this.warming[id] ?? false,
      starting: this.starting[id] ?? false,
    });
    const cloud = (id: ComponentId): ComponentFacts => {
      const provider = id === "stt" ? voice!.stt.provider : voice!.tts.provider;
      return facts(id, {
        backend: "cloud",
        provider,
        model: id === "stt" ? voice!.stt.model : voice!.tts.voice,
        hasKey: this.deps.hasCloudKey(id, provider),
        installed: true,
        answers: true,
      });
    };

    // Built-in engine serves both.
    const engineCfg = setup?.engine === "native" ? setup.nativeEngine : null;
    if (engineCfg && (sttLocal || ttsLocal)) {
      const url = engine.state.url ?? `http://127.0.0.1:${engineCfg.port}`;
      const answers = (await this.get(`${url}/health`))?.ok ?? false;
      const onGpu =
        engine.state.sttDevice === "cuda" || !!engine.state.sttDevice?.startsWith("dml");
      const local = (id: ComponentId): ComponentFacts =>
        facts(id, {
          backend: "engine",
          provider: "engine",
          model: id === "stt" ? engineCfg.sttRepo : "Kokoro-82M",
          url,
          container: null,
          installed: true,
          job,
          engineStatus: engine.state.status,
          answers,
          onGpu,
          gpuBusy: null,
        });
      if (engine.state.lastError && !answers && !this.lastError.stt)
        this.lastError.stt = engine.state.lastError;
      return {
        stt: sttLocal ? local("stt") : cloud("stt"),
        tts: ttsLocal ? local("tts") : cloud("tts"),
      };
    }

    // Docker (one-click containers or an existing Speaches/Kokoro).
    const sttName = await this.firstContainer([
      setup?.services.speaches?.container,
      `${DEFAULT_PROJECT}-speaches`,
      LEGACY_CONTAINERS.speaches,
    ]);
    const ttsName = await this.firstContainer([
      setup?.services.kokoro?.container,
      `${DEFAULT_PROJECT}-kokoro`,
      LEGACY_CONTAINERS.kokoro,
    ]);
    const sttAnswers = (await this.get(`${urls.speaches}/health`))?.ok ?? false;
    const sttModels = sttAnswers ? await this.models(urls.speaches) : null;
    const kokoroAnswers = (await this.get(`${urls.kokoro}/v1/audio/voices`))?.ok ?? false;
    // Speaches serves the voice too when it has a Kokoro model and the Kokoro container doesn't answer.
    const hint = this.deps.speachesServesTts;
    if (sttModels?.some((m) => SPEACHES_KOKORO.test(m))) {
      if (!kokoroAnswers && !hint.get()) hint.set(true);
    } else if (kokoroAnswers && hint.get()) hint.set(false);
    // While Speaches is down we remember it served the voice, so Start brings
    // up Speaches instead of a broken old Kokoro container.
    const ttsViaSpeaches =
      !kokoroAnswers &&
      (!!sttModels?.some((m) => SPEACHES_KOKORO.test(m)) ||
        (!sttAnswers && !!sttName && hint.get()));
    const anyDocker = !!(sttName || ttsName || sttAnswers || kokoroAnswers);
    const gpu = this.gpuReport;
    const ownStt = sttName?.name ?? null;
    const sttOnGpu = !!gpu?.processes.some((p) => p.container && p.container === ownStt);
    const sttErr = this.lastError.stt ?? null;
    const gpuSuspect =
      !isGpuOutOfMemory(sttErr) &&
      !!sttErr &&
      /HTTP 5\d\d/.test(sttErr) &&
      !!gpu?.available &&
      gpu.busy;
    const gpuBusy =
      (isGpuOutOfMemory(sttErr) || gpuSuspect) && gpu
        ? (({ message, fixes }) => ({ message, fixes }))(explainGpuBusy(gpu, ownStt))
        : null;

    const stt = sttLocal
      ? facts("stt", {
          backend: anyDocker ? "docker" : "none",
          provider: "speaches",
          model: this.deps.localSttModel(),
          url: urls.speaches,
          container: ownStt,
          installed: !!sttName || sttAnswers,
          job,
          containerStatus: sttName?.status ?? null,
          answers: sttAnswers,
          onGpu: sttOnGpu,
          gpuBusy,
          gpuSuspect,
        })
      : cloud("stt");
    const tts = ttsLocal
      ? ttsViaSpeaches
        ? facts("tts", {
            backend: "docker",
            provider: "speaches",
            model: sttModels?.find((m) => SPEACHES_KOKORO.test(m)),
            url: urls.speaches,
            container: ownStt,
            installed: true,
            job,
            containerStatus: sttName?.status ?? null,
            answers: sttAnswers,
          })
        : facts("tts", {
            backend: anyDocker ? "docker" : "none",
            provider: "kokoro",
            model: "Kokoro-82M",
            url: urls.kokoro,
            container: ttsName?.name ?? null,
            installed: !!ttsName || kokoroAnswers,
            job,
            containerStatus: ttsName?.status ?? null,
            answers: kokoroAnswers,
          })
      : cloud("tts");
    return { stt, tts };
  }

  private async firstContainer(
    names: Array<string | null | undefined>,
  ): Promise<{ name: string; status: string } | null> {
    const setup = this.deps.setupState();
    for (const n of names) {
      if (!n || !ownedContainer(n, setup)) continue;
      const status = await this.inspect(n);
      if (status) return { name: n, status };
    }
    return null;
  }

  async status(opts: { gpu?: boolean } = {}): Promise<PipelineStatus> {
    const gpu = opts.gpu === false ? this.gpuReport : await this.gpu();
    const topo = await this.topology();
    const components = [deriveComponentStatus(topo.stt), deriveComponentStatus(topo.tts)];
    const ram = this.deps.ram();
    const hasLocal = topo.stt.backend !== "cloud" || topo.tts.backend !== "cloud";
    const warnings: string[] = [];
    if (hasLocal && gpu?.available && gpu.busy && topo.stt.backend === "docker") {
      const top = gpu.processes[0];
      warnings.push(
        `Your graphics card is nearly full (${Math.round(gpu.freeMb ?? 0)} MB free)${top ? `, mostly used by ${top.label}` : ""}. Speech-to-text may need the processor or a smaller model.`,
      );
    }
    if (hasLocal && ram.low)
      warnings.push(
        `This computer has only ${ram.freeGb} GB of memory free. Close a few apps if voice is slow.`,
      );
    const status: PipelineStatus = {
      supported: true,
      components,
      ready: components.every((c) => c.phase === "ready"),
      hasLocal,
      gpu,
      ram,
      warnings,
      autoStart: this.deps.voice()?.autoStart !== false,
      selfTest: this.selfTestResult,
      busy: this.inFlight > 0 || this.deps.runner().isRunning(),
      updatedAt: this.deps.now(),
    };
    this.lastStatus = status;
    return status;
  }

  private async emit(): Promise<void> {
    if (this.listeners.size === 0) return;
    try {
      const s = await this.status({ gpu: false });
      for (const fn of this.listeners) {
        try {
          fn(s);
        } catch {
          /* a listener never breaks an action */
        }
      }
    } catch {
      /* best effort */
    }
  }

  /** Serialise actions so two clicks never race each other. */
  private queue<T>(fn: () => Promise<T>): Promise<T> {
    this.inFlight++;
    const run = this.actionChain.then(fn, fn);
    this.actionChain = run.catch(() => undefined);
    return run.finally(() => {
      this.inFlight--;
      void this.emit();
    });
  }

  // ── actions ──────────────────────────────────────────────────────────────

  /**
   * Bring up `which` (default: everything local). Nothing installed → the
   * one-click setup job. `boot` = gateway start: never installs or downloads,
   * only starts what this install already has.
   */
  start(which: ComponentId | "all" = "all", opts: { boot?: boolean; setup?: SetupOptions } = {}) {
    return this.queue(async () => {
      let topo = await this.topology();
      const ids = (which === "all" ? (["stt", "tts"] as const) : [which]).filter(
        (id) => topo[id].backend !== "cloud",
      );
      if (ids.length === 0) return this.status();
      for (const id of ids) this.lastError[id] = null;
      // Bring up what is installed first: once Speaches answers it may turn
      // out to serve the voice too, so nothing is "missing" after all.
      const isMissing = (t: Topology, id: ComponentId) =>
        t[id].backend === "none" || !t[id].installed;
      if (ids.some((id) => isMissing(topo, id)) && ids.some((id) => !isMissing(topo, id))) {
        for (const id of ids) if (!isMissing(topo, id)) await this.bringUp(id, topo);
        topo = await this.topology();
      }
      const missing = ids.some((id) => isMissing(topo, id));
      if (missing) {
        if (opts.boot) return this.status();
        // First run: the full setup (Docker or built-in engine) with live download progress.
        this.deps.runner().start(opts.setup ?? {});
        return this.status();
      }
      // Re-probe before each: once Speaches is up it may turn out to serve the voice too.
      for (const id of ids) await this.bringUp(id, await this.topology());
      for (const id of ids) await this.warm(id);
      return this.status({});
    });
  }

  stop(which: ComponentId | "all" = "all") {
    return this.queue(async () => {
      const runner = this.deps.runner();
      if (runner.isRunning()) runner.cancel();
      const topo = await this.topology();
      const ids = which === "all" ? (["stt", "tts"] as const) : [which];
      const done = new Set<string>();
      for (const id of ids) {
        const f = topo[id];
        this.lastError[id] = null;
        if (f.backend === "engine") {
          if (!done.has("engine")) this.deps.engine().stop();
          done.add("engine");
        } else if (f.backend === "docker" && f.container && !done.has(f.container)) {
          done.add(f.container);
          if (ownedContainer(f.container, this.deps.setupState()))
            await this.deps.exec(this.deps.dockerCli, ["stop", f.container], { timeoutMs: 60_000 });
        }
      }
      return this.status();
    });
  }

  async restart(which: ComponentId | "all" = "all") {
    await this.stop(which);
    return this.start(which);
  }

  private async bringUp(id: ComponentId, topo: Topology): Promise<void> {
    const f = topo[id];
    if (f.answers) return;
    this.starting[id] = true;
    void this.emit();
    try {
      if (f.backend === "engine") {
        const cfg = this.deps.setupState()?.nativeEngine;
        const engine = this.deps.engine();
        if (cfg && !engine.isRunning()) engine.start(cfg);
        const ok = await engine.waitReady(this.deps.healthTimeoutMs);
        if (!ok)
          throw new Error(
            engine.state.lastError ?? "voice engine did not answer (health timed out)",
          );
        return;
      }
      if (f.backend === "docker" && f.container) {
        if (f.containerStatus !== "running") {
          if (!ownedContainer(f.container, this.deps.setupState()))
            throw new Error(`container ${f.container} is not managed by InfiniBot`);
          const r = await this.deps.exec(this.deps.dockerCli, ["start", f.container], {
            timeoutMs: 120_000,
          });
          if (!r.ok)
            throw new Error((r.stderr || r.stdout).trim() || `could not start ${f.container}`);
        }
        const probe = f.provider === "kokoro" ? `${f.url}/v1/audio/voices` : `${f.url}/health`;
        const deadline = this.deps.now() + this.deps.healthTimeoutMs;
        while (this.deps.now() < deadline) {
          if ((await this.get(probe))?.ok) return;
          await this.deps.sleep(1500);
        }
        throw new Error(`${COMPONENT_LABELS[id]} did not answer at ${f.url} (health timed out)`);
      }
      throw new Error(`${COMPONENT_LABELS[id]} is not running and has no container to start`);
    } catch (err) {
      this.lastError[id] = err instanceof Error ? err.message : String(err);
    } finally {
      this.starting[id] = false;
    }
  }

  /** Load the model with a tiny real request so a full GPU shows up now. */
  private async warm(id: ComponentId): Promise<void> {
    if (this.lastError[id]) return;
    this.warming[id] = true;
    void this.emit();
    try {
      const topo = await this.topology();
      const f = topo[id];
      if (f.backend === "cloud" || !f.url) return;
      if (id === "stt") {
        const r = await this.transcribeLocal(f.url, silentWav());
        if (!r.ok) this.lastError.stt = r.error;
      } else {
        const r = await this.synthLocal(f, "Ready.");
        if (!r.ok) this.lastError.tts = r.error;
      }
      if (this.lastError.stt) await this.gpu(true);
    } finally {
      this.warming[id] = false;
    }
  }

  private async transcribeLocal(
    url: string,
    wav: Buffer,
  ): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
    try {
      const fd = new FormData();
      fd.append("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "audio.wav");
      fd.append("model", this.deps.localSttModel());
      fd.append("response_format", "json");
      fd.append("vad_filter", "false");
      const r = await this.deps.fetch(`${url}/v1/audio/transcriptions`, {
        method: "POST",
        body: fd,
        signal: AbortSignal.timeout(180_000),
      });
      const body = await r.text();
      if (!r.ok)
        return { ok: false, error: `speech-to-text HTTP ${r.status}: ${body.slice(0, 300)}` };
      let text = body;
      try {
        text = (JSON.parse(body) as { text?: string }).text ?? "";
      } catch {
        /* plain text */
      }
      return { ok: true, text: text.trim() };
    } catch (err) {
      return {
        ok: false,
        error: `speech-to-text: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  private async synthLocal(
    f: ComponentFacts,
    text: string,
  ): Promise<{ ok: true; wav: Buffer } | { ok: false; error: string }> {
    const voice = this.deps.voice()?.tts.voice;
    try {
      const r = await this.deps.fetch(`${f.url}/v1/audio/speech`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: f.provider === "speaches" ? f.model : "kokoro",
          input: text,
          voice: voice && /^[a-z]{2}_[a-z]+$/.test(voice) ? voice : "af_heart",
          response_format: "wav",
        }),
        signal: AbortSignal.timeout(90_000),
      });
      if (!r.ok)
        return { ok: false, error: `voice HTTP ${r.status}: ${(await r.text()).slice(0, 300)}` };
      const wav = Buffer.from(await r.arrayBuffer());
      if (wav.byteLength < 2000) return { ok: false, error: "the voice engine returned no audio" };
      return { ok: true, wav };
    } catch (err) {
      return { ok: false, error: `voice: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  /** Speak a phrase with the chosen voice, transcribe it with the chosen speech-to-text. */
  selfTest(): Promise<SelfTestResult> {
    return this.queue(async () => {
      const topo = await this.topology();
      const t0 = this.deps.now();
      let wav: Buffer | null = null;
      let ttsError: string | undefined;
      if (topo.tts.backend === "cloud") {
        try {
          wav = await this.deps.cloudTts(SELF_TEST_PHRASE);
        } catch (err) {
          ttsError = err instanceof Error ? err.message : String(err);
        }
      } else if (topo.tts.answers && topo.tts.url) {
        const r = await this.synthLocal(topo.tts, SELF_TEST_PHRASE);
        if (r.ok) wav = r.wav;
        else ttsError = r.error;
      } else ttsError = "The voice isn't running. Press Start first.";
      const t1 = this.deps.now();
      let heard: string | null = null;
      let sttError: string | undefined;
      if (wav) {
        if (topo.stt.backend === "cloud") {
          try {
            heard = (await this.deps.cloudStt(wav)).trim();
          } catch (err) {
            sttError = err instanceof Error ? err.message : String(err);
          }
        } else if (topo.stt.answers && topo.stt.url) {
          const r = await this.transcribeLocal(topo.stt.url, wav);
          if (r.ok) heard = r.text;
          else sttError = r.error;
        } else sttError = "Speech-to-text isn't running. Press Start first.";
      }
      const t2 = this.deps.now();
      if (topo.stt.backend !== "cloud") this.lastError.stt = sttError ?? null;
      if (topo.tts.backend !== "cloud") this.lastError.tts = ttsError ?? null;
      if (sttError) await this.gpu(true);
      const sttOk = !!heard && wordErrorRate(SELF_TEST_PHRASE, heard).wer <= 0.5;
      const result: SelfTestResult = {
        ok: !!wav && sttOk,
        phrase: SELF_TEST_PHRASE,
        heard,
        tts: {
          ok: !!wav,
          provider: topo.tts.provider,
          ms: t1 - t0,
          ...(wav ? { bytes: wav.byteLength } : {}),
          ...(ttsError ? { error: plainError(ttsError) } : {}),
        },
        stt: {
          ok: sttOk,
          provider: topo.stt.provider,
          ms: t2 - t1,
          ...(sttError ? { error: plainError(sttError) } : {}),
        },
        at: this.deps.now(),
        summary: !wav
          ? `The voice didn't speak: ${plainError(ttsError ?? "no audio")}`
          : sttOk
            ? `Heard “${heard}” — your voice pipeline works.`
            : heard
              ? `Speech-to-text heard “${heard}” instead of “${SELF_TEST_PHRASE}”.`
              : sttError &&
                  !isGpuOutOfMemory(sttError) &&
                  /HTTP 5\d\d/.test(sttError) &&
                  this.gpuReport?.busy
                ? "Speech-to-text failed while your graphics card is nearly full — see the fix above."
                : `Speech-to-text didn't answer: ${plainError(sttError ?? "no text")}`,
      };
      this.selfTestResult = result;
      return result;
    });
  }

  /** The GPU-busy ways out. */
  applyGpuFix(fix: GpuFix["id"]) {
    if (fix === "retry") {
      this.lastError.stt = null;
      return this.start("stt");
    }
    if (fix === "smaller-model") {
      return this.queue(async () => {
        const cfg = this.deps.voice();
        if (cfg)
          this.deps.saveVoice({ ...cfg, stt: { ...cfg.stt, localModel: SMALLER_STT_MODEL } });
        this.lastError.stt = null;
        const topo = await this.topology();
        if (topo.stt.url && topo.stt.backend === "docker") {
          // Speaches downloads the model on demand; this can take a minute.
          this.warming.stt = true;
          void this.emit();
          try {
            const have = await this.models(topo.stt.url);
            if (!have?.includes(SMALLER_STT_MODEL)) {
              const r = await this.deps
                .fetch(`${topo.stt.url}/v1/models/${SMALLER_STT_MODEL}`, {
                  method: "POST",
                  signal: AbortSignal.timeout(30 * 60_000),
                })
                .catch(
                  (e: unknown) =>
                    ({ ok: false, status: 0, text: async () => String(e) }) as Response,
                );
              if (!r.ok)
                this.lastError.stt = `speech model download failed: ${(await r.text()).slice(0, 200)}`;
            }
          } finally {
            this.warming.stt = false;
          }
        }
        await this.warm("stt");
        return this.status();
      });
    }
    // Processor: the built-in engine on the CPU (downloads its models with live progress).
    return this.queue(async () => {
      this.lastError.stt = null;
      this.deps.runner().start({ engine: "native", cpuOnly: true });
      return this.status();
    });
  }

  setAutoStart(on: boolean): void {
    const cfg = this.deps.voice();
    if (cfg) this.deps.saveVoice({ ...cfg, autoStart: on });
  }
}

function jobFacts(s: SetupState | null): ComponentFacts["job"] {
  if (!s) return null;
  return {
    running: s.running,
    phase: s.phase,
    percent: s.download?.percent ?? null,
    error: s.error
      ? {
          code: s.error.code,
          title: s.error.title,
          message: s.error.message,
          action: s.error.action,
        }
      : null,
  };
}

/** A start/runtime failure in plain words (never the setup-job wording). */
export function runtimeError(id: ComponentId, raw: string): ComponentError {
  const e = friendlyError(raw);
  if (e.code !== "unknown") return e;
  const detail = raw.replace(/\s+/g, " ").trim().slice(0, 200);
  return {
    code: "unknown",
    title: `${COMPONENT_LABELS[id]} isn't working`,
    message: detail ? `It answered with an error: ${detail}` : "It stopped answering.",
    action: "Press Restart. If it keeps failing, open “Show setup details” for the log.",
  };
}

/** Error text for the UI: GPU OOM in plain words, everything else trimmed. */
function plainError(raw: string): string {
  if (isGpuOutOfMemory(raw)) return "the graphics card is out of memory";
  const e = friendlyError(raw);
  return e.code === "unknown" ? raw.slice(0, 160) : e.message;
}

function hintFile(): PipelineDeps["speachesServesTts"] {
  const file = () => path.join(path.dirname(setupStatePath()), "pipeline-hints.json");
  return {
    get: () => {
      try {
        return (
          (JSON.parse(fs.readFileSync(file(), "utf8")) as { speachesServesTts?: boolean })
            .speachesServesTts === true
        );
      } catch {
        return false;
      }
    },
    set: (v) => {
      try {
        fs.mkdirSync(path.dirname(file()), { recursive: true });
        fs.writeFileSync(file(), JSON.stringify({ speachesServesTts: v }) + "\n");
      } catch {
        /* best effort */
      }
    },
  };
}

// ── process singleton ──────────────────────────────────────────────────────

let singleton: LocalVoicePipeline | null = null;

export async function realPipelineDeps(): Promise<PipelineDeps> {
  const cfgMod = await import("../config.js");
  const urlsMod = await import("../../server-voice-urls.js");
  const reg = await import("../providers/registry.js");
  const { transcribeBuffer } = await import("../types.js");
  const { getVoiceEngine } = await import("../native-engine/supervisor.js");
  const { localSttModel } = await import("./wire.js");
  return {
    exec: realExec,
    fetch: globalThis.fetch.bind(globalThis),
    now: () => Date.now(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    dockerCli: "docker",
    gpu: () => checkGpu(realGpuCheckDeps(realExec)),
    ram: () => checkRam(realGpuCheckDeps(realExec)),
    setupState: () => readSetupState(setupStatePath()),
    runner: getLocalVoiceSetup,
    engine: getVoiceEngine,
    voice: () => cfgMod.loadVoiceConfig(),
    saveVoice: (c) => cfgMod.saveVoiceConfig(c),
    urls: () => urlsMod.resolveVoiceUrls(),
    hasCloudKey: (id, provider) => {
      const cfg = cfgMod.loadVoiceConfig();
      return id === "stt"
        ? Boolean(cfgMod.resolveSttApiKey({ ...cfg?.stt, provider } as never))
        : Boolean(cfgMod.resolveTtsApiKey({ ...cfg?.tts, provider } as never));
    },
    localSttModel,
    cloudTts: async (text) => {
      const cfg = cfgMod.loadVoiceConfig();
      if (!cfg) throw new Error("voice is not set up");
      const stream = await reg.createTtsProvider(cfg.tts).synthesize(text, { format: "wav" });
      const chunks: Buffer[] = [];
      for await (const c of stream) chunks.push(Buffer.from(c as Buffer));
      return Buffer.concat(chunks);
    },
    cloudStt: async (wav) => {
      const cfg = cfgMod.loadVoiceConfig();
      if (!cfg) throw new Error("voice is not set up");
      return transcribeBuffer(reg.createSttProvider(cfg.stt), wav, { encoding: "wav" });
    },
    healthTimeoutMs: 120_000,
    speachesServesTts: hintFile(),
  };
}

export async function getLocalVoicePipeline(): Promise<LocalVoicePipeline> {
  singleton ??= new LocalVoicePipeline(await realPipelineDeps());
  return singleton;
}

/** Sync access for hot paths (the STT route) — null until first use. */
export function peekLocalVoicePipeline(): LocalVoicePipeline | null {
  return singleton;
}

export function __setLocalVoicePipelineForTests(p: LocalVoicePipeline | null): void {
  singleton = p;
}

export { SMALLER_STT_MODEL };
