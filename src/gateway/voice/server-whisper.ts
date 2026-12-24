/**
 * Server-side speech-to-text for audio that ARRIVES at the gateway — Telegram /
 * WhatsApp / Discord voice notes, uploaded audio, and /api/voice/stt when no
 * other engine is set up. whisper.cpp `tiny` baked into the cloud tenant image
 * (Dockerfile.fleet-gateway), or any whisper-cli + model on a desktop.
 *
 * Live mic dictation does NOT come here by default: the browser runs Whisper on
 * the user's own device (ui/src/ui/lib/stt). A tenant Machine is shared-cpu-2x
 * with 2 GB RAM, so this runs ONE job at a time behind a small bounded queue
 * (nice'd, 2 threads) and refuses work beyond it instead of starving the
 * gateway.
 *
 *   WHISPER_CPP_BIN    whisper-cli path (default: found on PATH)
 *   WHISPER_CPP_MODEL  ggml model file (e.g. /opt/whisper/ggml-tiny-q5_1.bin)
 *   WHISPER_CPP_THREADS (default 2) · SERVER_WHISPER_MAX_QUEUE (default 6)
 */
import { execFile } from "node:child_process";
import { existsSync, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

import { planChunks, trimSilence, type TrimStats } from "../../shared/stt/silence-trim.js";
import { decodeWav, encodeWav, finishTranscript, resampleTo16k } from "./stt-guard.js";

export class ServerWhisperBusyError extends Error {
  constructor(readonly queued: number) {
    super(`speech-to-text is busy (${queued} clips waiting) — try again in a moment`);
  }
}

export class ServerWhisperUnavailableError extends Error {}

/** FIFO queue with a concurrency cap and a hard limit on waiting jobs. */
export class BoundedQueue {
  private running = 0;
  private waiting: Array<() => void> = [];
  processed = 0;
  rejected = 0;

  constructor(
    readonly concurrency = 1,
    readonly maxQueued = 6,
  ) {}

  get depth(): { running: number; queued: number } {
    return { running: this.running, queued: this.waiting.length };
  }

  async run<T>(job: () => Promise<T>): Promise<T> {
    if (this.running >= this.concurrency) {
      if (this.waiting.length >= this.maxQueued) {
        this.rejected++;
        throw new ServerWhisperBusyError(this.waiting.length);
      }
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    this.running++;
    try {
      return await job();
    } finally {
      this.running--;
      this.processed++;
      this.waiting.shift()?.();
    }
  }
}

export interface ServerWhisperConfig {
  binary: string;
  model: string;
  ffmpeg: string | null;
  threads: number;
  nice: string | null;
}

function onPath(name: string): string | null {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const p = path.join(dir, name);
    if (existsSync(p)) return p;
  }
  return null;
}

let cachedCfg: { at: number; cfg: ServerWhisperConfig | null } | null = null;

/** The whisper.cpp install this gateway can use, or null. Re-checked at most every 30 s. */
export function serverWhisperConfig(
  env: NodeJS.ProcessEnv = process.env,
): ServerWhisperConfig | null {
  if (env === process.env && cachedCfg && Date.now() - cachedCfg.at < 30_000) return cachedCfg.cfg;
  const model = env.WHISPER_CPP_MODEL?.trim();
  const binary = env.WHISPER_CPP_BIN?.trim() || onPath("whisper-cli");
  const cfg =
    model && binary && existsSync(model) && existsSync(binary)
      ? {
          binary,
          model,
          ffmpeg: env.FFMPEG_BIN?.trim() || onPath("ffmpeg"),
          threads: Math.max(1, Math.min(8, Number(env.WHISPER_CPP_THREADS) || 2)),
          nice: onPath("nice"),
        }
      : null;
  if (env === process.env) cachedCfg = { at: Date.now(), cfg };
  return cfg;
}

export function __resetServerWhisperForTests(): void {
  cachedCfg = null;
  queue = new BoundedQueue(1, Number(process.env.SERVER_WHISPER_MAX_QUEUE) || 6);
  stats = { lastMs: null, lastAudioSec: null, lastAt: null, lastError: null };
}

let queue = new BoundedQueue(1, Number(process.env.SERVER_WHISPER_MAX_QUEUE) || 6);
let stats: {
  lastMs: number | null;
  lastAudioSec: number | null;
  lastAt: number | null;
  lastError: string | null;
} = {
  lastMs: null,
  lastAudioSec: null,
  lastAt: null,
  lastError: null,
};

export function serverWhisperQueue(): BoundedQueue {
  return queue;
}

type Exec = (
  file: string,
  args: string[],
  opts: { timeout: number; maxBuffer: number },
) => Promise<{ stdout: string; stderr: string }>;

const realExec: Exec = (file, args, opts) =>
  new Promise((resolve, reject) => {
    execFile(file, args, opts, (err, stdout, stderr) =>
      err
        ? reject(Object.assign(err, { stderr }))
        : resolve({ stdout: String(stdout), stderr: String(stderr) }),
    );
  });

/** True when the file is already a 16 kHz mono 16-bit WAV (no ffmpeg needed). */
export function isWhisperReadyWav(buf: Buffer): boolean {
  if (
    buf.length < 44 ||
    buf.toString("ascii", 0, 4) !== "RIFF" ||
    buf.toString("ascii", 8, 12) !== "WAVE"
  )
    return false;
  const channels = buf.readUInt16LE(22);
  const rate = buf.readUInt32LE(24);
  const bits = buf.readUInt16LE(34);
  return channels === 1 && rate === 16000 && bits === 16;
}

/**
 * whisper.cpp argv: one or more 16 kHz WAVs → "<outBase>.txt" each.
 *
 * Anti-loop decoding (the same safeguards openai-whisper / faster-whisper use):
 *   -mc 0     no text context carried between 30 s windows (condition_on_previous_text=false)
 *   -et 2.4   entropy threshold ≈ compression_ratio_threshold → decoder "failed", retry hotter
 *   -lpt -1   avg log-prob threshold → retry hotter
 *   -tpi 0.2  temperature fallback 0, 0.2, 0.4 … (fallback stays ON)
 *   -nth 0.6  no-speech threshold: a silent window yields nothing
 *   -sns      suppress non-speech tokens (♪, [Music], (sighs) …)
 */
export function whisperArgs(
  cfg: ServerWhisperConfig,
  wav: string | string[],
  outBase: string | string[],
  language?: string,
): string[] {
  const wavs = Array.isArray(wav) ? wav : [wav];
  const outs = Array.isArray(outBase) ? outBase : [outBase];
  return [
    "-m",
    cfg.model,
    ...wavs.flatMap((w) => ["-f", w]),
    "-t",
    String(cfg.threads),
    "-nt",
    "-np",
    "-mc",
    "0",
    "-et",
    "2.4",
    "-lpt",
    "-1.0",
    "-tpi",
    "0.2",
    "-nth",
    "0.6",
    "-sns",
    "-otxt",
    ...outs.flatMap((o) => ["-of", o]),
    "-l",
    language || "auto",
  ];
}

/** Largest WAV we decode in memory for the silence trim (≈ 30 min of 16 kHz audio). */
const MAX_TRIM_BYTES = 64 * 1024 * 1024;

/**
 * Lenient silence trim + ≤ 28 s chunks cut at pauses, written as WAVs next to
 * the input. Falls back to the input untouched when it can't be decoded.
 */
async function prepareWhisperInputs(
  wav: string,
  dir: string,
): Promise<{ files: string[]; nearSilent: boolean; trim?: TrimStats }> {
  const st = await fs.stat(wav).catch(() => null);
  if (!st || st.size > MAX_TRIM_BYTES) return { files: [wav], nearSilent: false };
  const decoded = decodeWav(await fs.readFile(wav));
  if (!decoded || decoded.samples.length === 0) return { files: [wav], nearSilent: false };
  const samples = resampleTo16k(decoded.samples, decoded.rate);
  const trimmed = trimSilence(samples, 16000);
  const spans = planChunks(trimmed.samples, 16000, { maxSec: 28 });
  if (!trimmed.changed && spans.length === 1)
    return { files: [wav], nearSilent: trimmed.nearSilent, trim: trimmed.stats };
  const files: string[] = [];
  for (const [i, [s, e]] of spans.entries()) {
    const f = path.join(dir, `chunk${i}.wav`);
    await fs.writeFile(f, encodeWav(trimmed.samples.subarray(s, e)));
    files.push(f);
  }
  return { files, nearSilent: trimmed.nearSilent, trim: trimmed.stats };
}

/**
 * Transcribe one audio file (any format ffmpeg reads — OGG/Opus voice notes,
 * MP3, M4A, WebM, WAV). Queued: at most one whisper.cpp process at a time.
 */
export async function transcribeFileOnServer(
  file: string,
  opts: {
    language?: string;
    timeoutMs?: number;
    exec?: Exec;
    cfg?: ServerWhisperConfig | null;
  } = {},
): Promise<string> {
  const cfg = opts.cfg === undefined ? serverWhisperConfig() : opts.cfg;
  if (!cfg)
    throw new ServerWhisperUnavailableError(
      "server speech-to-text is not installed on this machine",
    );
  const exec = opts.exec ?? realExec;
  const timeout = opts.timeoutMs ?? 120_000;
  return queue.run(async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ib-whisper-"));
    const started = Date.now();
    try {
      const head = await fs
        .readFile(file)
        .then((b) => b.subarray(0, 64))
        .catch(() => Buffer.alloc(0));
      let wav = file;
      if (!isWhisperReadyWav(head)) {
        if (!cfg.ffmpeg)
          throw new ServerWhisperUnavailableError("ffmpeg is needed to read this audio format");
        wav = path.join(dir, "in.wav");
        await exec(
          cfg.ffmpeg,
          [
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            file,
            "-ar",
            "16000",
            "-ac",
            "1",
            "-c:a",
            "pcm_s16le",
            "-y",
            wav,
          ],
          {
            timeout,
            maxBuffer: 4 * 1024 * 1024,
          },
        );
      }
      const inputs = await prepareWhisperInputs(wav, dir);
      // Digital silence: nothing to transcribe — whisper.cpp would only invent "you" / "[BLANK_AUDIO]".
      if (inputs.trim?.kept === "near-silent") return "";
      const outBases = inputs.files.map((_, i) => path.join(dir, i === 0 ? "out" : `out${i}`));
      const args = whisperArgs(cfg, inputs.files, outBases, opts.language);
      const [bin, argv] = cfg.nice
        ? [cfg.nice, ["-n", "10", cfg.binary, ...args]]
        : [cfg.binary, args];
      const { stdout } = await exec(bin, argv, { timeout, maxBuffer: 16 * 1024 * 1024 });
      const parts = await Promise.all(
        outBases.map((b) => fs.readFile(`${b}.txt`, "utf8").catch(() => null)),
      );
      const text = parts.every((p) => p === null) ? stdout : parts.filter(Boolean).join(" ");
      const wavStat = await fs.stat(wav).catch(() => null);
      stats = {
        lastMs: Date.now() - started,
        lastAudioSec: wavStat ? Math.max(0, (wavStat.size - 44) / 32000) : null,
        lastAt: Date.now(),
        lastError: null,
      };
      return finishTranscript(text.replace(/\s+/g, " ").trim(), {
        where: "server-whisper",
        nearSilent: inputs.nearSilent,
        extra: { trim: inputs.trim, chunks: inputs.files.length },
      });
    } catch (err) {
      stats = {
        ...stats,
        lastError: String((err as Error)?.message ?? err).slice(0, 300),
        lastAt: Date.now(),
      };
      throw err;
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  });
}

/** Same, for bytes already in memory (the /api/voice/stt upload). */
export async function transcribeBufferOnServer(
  bytes: Buffer,
  ext = "wav",
  opts: { language?: string } = {},
): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ib-whisper-up-"));
  const file = path.join(dir, `upload.${ext.replace(/[^a-z0-9]/gi, "") || "bin"}`);
  try {
    await fs.writeFile(file, bytes);
    return await transcribeFileOnServer(file, opts);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** For voice.stt.server.status and the proof: what's installed + queue + last run. */
export function serverWhisperStatus() {
  const cfg = serverWhisperConfig();
  const mem = process.memoryUsage();
  return {
    available: Boolean(cfg),
    model: cfg ? path.basename(cfg.model) : null,
    ffmpeg: Boolean(cfg?.ffmpeg),
    threads: cfg?.threads ?? null,
    concurrency: queue.concurrency,
    maxQueued: queue.maxQueued,
    ...queue.depth,
    processed: queue.processed,
    rejected: queue.rejected,
    ...stats,
    gatewayRssMb: Math.round(mem.rss / 1024 / 1024),
    hostFreeMb: Math.round(os.freemem() / 1024 / 1024),
    hostTotalMb: Math.round(os.totalmem() / 1024 / 1024),
    loadavg: os.loadavg().map((n) => Math.round(n * 100) / 100),
  };
}
