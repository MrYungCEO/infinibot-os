/**
 * One LOCAL voice call from the Voice page — InfiniBot's built-in voice
 * voice (local engines or provider keys set in Setup › Voice).
 *
 *   mic ─▶ Silero VAD (browser, /vad/ assets) ─▶ one WAV per utterance
 *       ─▶ POST /api/voice/stt     local Whisper (Speaches container)
 *       ─▶ POST /api/voice/turn    SSE: the gateway's voice-turn seam answers —
 *                                  direct CLI mode (the routing switch sends it
 *                                  straight to the selected Claude Code / Codex
 *                                  / OpenCode session, its reply comes back, no
 *                                  relay narration) or the selected gateway agent
 *       ─▶ POST /api/voice/tts     local Kokoro (or Speaches' Kokoro), sentence
 *                                  by sentence as the reply streams
 *   quiet line ─▶ {poll:true} every few seconds: progress / results of the
 *                 sub-agents a turn spawned are spoken on the call
 *
 * Streaming (default on, localStorage "ib.voice.streaming" = "0" turns it off):
 *   VAD frames ─▶ PartialTranscriber: the audio so far is re-transcribed every
 *                 ~600 ms while the caller talks; the words appear live (stable
 *                 ivory, tentative dimmed) and the STABLE words go to
 *       ─▶ POST /api/voice/partial  the gateway warms the model on them
 *                                  (progressive injection, voice-speculation.ts)
 *   barge-in   ─▶ the first real words heard over the agent stop it at once
 *                 (when barge-in is on) — not after the whole utterance
 *   end of speech, last partial heard every voiced frame
 *              ─▶ the turn starts on it immediately (speculative: true) while
 *                 the final transcript is made; audio is held until the final
 *                 transcript matches ({confirm}), else the turn is dropped
 *                 ({reject}) and runs again on the final words
 *
 * It drives the CallState in console-state.ts, so the
 * Voice page renders it with no UI changes: transcript, agent state
 * (listening / thinking / speaking) for the blob and live pipeline, per-turn
 * latency, tool badge, playback.
 *
 * Every dependency is injectable; the browser implementations are at the end.
 */

import { sameUtterance } from "../../../../../src/gateway/voice/voice-partial.js";
import { PartialTranscriber, type PartialTail } from "../../lib/stt/partial-transcriber.js";
import { transcribeWavOnDevice } from "../../lib/stt/stt-service.js";
import { gatewayHttpBase } from "../../gateway-http-auth.js";
import { voiceErrorText, voiceFetch, voiceNetworkText, type VoiceRetryReason } from "../../voice-http.js";
import { SILENT_ROOM, type RoomLevels } from "./call-types.js";
import { loadAudioPrefs, speakWithBrowserVoice } from "./audio-output.js";
import { callReducer, IDLE_CALL, type CallEvent, type CallState, type VoiceHealth } from "./console-state.js";
import { createGaplessPlayer, pauseAfter, type PlayOptions, type PlayResult, type SynthClip } from "./gapless-audio.js";
import { SILENT_LEVELS, sampleLevels, type AudioLevels } from "./live-state.js";
import { chunkAll, SpeechChunker } from "./speech-chunker.js";
import { ensureRunning, primeMicContext, takeMicContext, withTimeout } from "./mic-context.js";

export type LocalTurnBody = {
  message?: string;
  agentId: string;
  callKey: string;
  sessionKey?: string;
  /** The owner picked the Voice page's "CLI session" contact (the only way a call reaches the CLI route). */
  useCliRoute?: boolean;
  history?: Array<{ role: "user" | "assistant"; content: string }>;
  poll?: boolean;
  ended?: boolean;
  /** Runs on the last partial transcript; side effects wait for {confirm: turnId}. */
  speculative?: boolean;
  turnId?: string;
};

/** POST /api/voice/partial: stable words so far, or confirm / reject / cancel. */
export type LocalPartialBody = {
  callKey: string;
  agentId?: string;
  seq?: number;
  stable?: string;
  sessionKey?: string;
  useCliRoute?: boolean;
  history?: Array<{ role: "user" | "assistant"; content: string }>;
  confirm?: string;
  reject?: string;
  cancel?: boolean;
};

export type LocalTurnEvent = {
  delta?: string;
  done?: boolean;
  text?: string;
  updates?: string[];
  running?: number;
  error?: string;
  timings?: { toolCalls?: string[]; path?: string };
};

/** What the open microphone is actually delivering (drives the "can't hear you" warnings). */
export type MicHealth = {
  /** The mic AudioContext: "running" is the only state that delivers audio. */
  ctxState: string;
  /** Voice-detector frames processed since the mic opened (0 = no audio reaches it). */
  frames: number;
  /** When the last frame arrived (ms epoch; 0 = never). */
  lastFrameAt: number;
  /** When a frame last had real sound in it (ms epoch; 0 = never). */
  lastSoundAt: number;
  /** Recent peak amplitude 0..1 (decays). */
  peak: number;
  deviceId: string;
  label: string;
  /** The mic track is still live (false after unplug / another app took it). */
  trackLive: boolean;
  /** The OS / browser muted the track. */
  trackMuted: boolean;
  openedAt: number;
};

export type MicHandle = {
  pause(): void;
  resume(): void;
  destroy(): Promise<void>;
  levels(): AudioLevels;
  speaking(): boolean;
  switchDevice?(deviceId: string): Promise<void>;
  /** 16 kHz mono PCM → WAV (streaming partials need it). */
  encodeWav?(samples: Float32Array): Blob;
  health?(): MicHealth;
};

export type MicHandlers = {
  onSpeechStart: () => void;
  onSpeechEnd: (wav: Blob) => void;
  /** Every VAD frame (32 ms, 16 kHz) with its speech probability. */
  onFrame?: (frame: Float32Array, speechProb: number) => void;
  /** Speech started but was too short to be words. */
  onMisfire?: () => void;
};

/** The step a call is on, for the orb / Voice page read-out. */
export type VoiceStage = "idle" | "starting" | "listening" | "hearing" | "transcribing" | "thinking" | "speaking" | "error";

export type VoiceDiagnostics = {
  stage: VoiceStage;
  /** Fatal (call failed) or the last per-turn problem (speech-to-text / reply), cleared by the next good turn. */
  error: string | null;
  /** Utterances waiting on speech-to-text. */
  transcribing: number;
  /** When the mic came up (ms epoch; 0 = not yet). */
  listeningSince: number;
  mic: MicHealth | null;
};

export type SynthOptions = {
  /** The first piece of a reply (the gateway gives it a tight first-audio budget). */
  first?: boolean;
  /** Stick to one engine for the rest of a reply (e.g. "kokoro" after a fallback). */
  engine?: string;
  /** Correlates the gateway's per-piece log lines with this reply. */
  turnId?: string;
  seq?: number;
};

export type VoicePlayer = {
  /** Start synthesizing now (the reply streams faster than it is spoken). */
  synth(text: string, signal: AbortSignal, opts?: SynthOptions): Promise<Blob>;
  /**
   * Play one clip. Simple players resolve when it finished (or was stopped);
   * gapless players resolve once it is scheduled right after the previous
   * clip (returning where it landed) and `drain()` waits for the end.
   */
  play(audio: Blob, signal: AbortSignal, opts?: PlayOptions): Promise<void | PlayResult>;
  /** Resolves when everything scheduled has been heard (gapless players). */
  drain?(signal: AbortSignal): Promise<void>;
  stop(): void;
  level(): number;
  playing(): boolean;
  setOutput(deviceId: string, volume: number): Promise<"applied" | "fallback-default" | "unsupported">;
  /** Inside a tap: let the browser play the agent later. */
  unlock(): void;
};

export type LocalCallDeps = {
  onChange: (state: CallState) => void;
  openMic: (deviceId: string, h: MicHandlers) => Promise<MicHandle>;
  transcribe: (wav: Blob, signal: AbortSignal, onRetry?: (reason: VoiceRetryReason) => void) => Promise<string>;
  turn: (body: LocalTurnBody, onEvent: (e: LocalTurnEvent) => void, signal: AbortSignal) => Promise<void>;
  player: VoicePlayer;
  /** Fallback voice when local TTS fails (default: the browser's, if enabled). */
  speakFallback?: (text: string) => boolean;
  now?: () => number;
  newCallKey?: () => string;
  /** How often a quiet line asks for spawned-work updates (default 5 s). */
  pollMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
  /**
   * Barge-in: speech during an agent turn stops that turn. Off by default —
   * the utterance queues and runs after the current turn (nothing is dropped,
   * nothing is killed). Browser default: localStorage "ib.voice.bargeIn" = "1".
   */
  bargeIn?: () => boolean;
  /** Release a half sentence when the reply stream goes quiet this long (default 450 ms). */
  idleFlushMs?: number;
  /** Synthesis requests in flight per reply (default 2: one playing-next, one prefetch). */
  maxSynthInFlight?: number;
  /** Streaming STT + progressive injection (default: readVoiceStreaming). */
  streaming?: () => boolean;
  /** POST /api/voice/partial (fire-and-forget). */
  partial?: (body: LocalPartialBody) => Promise<void>;
  /** Re-transcription interval of partials (default 600 ms). */
  partialIntervalMs?: number;
  /** Inside the Voice tap: prepare the mic audio (browser: an AudioContext made in the gesture). */
  primeMic?: () => void;
  /** Give up opening the mic (permission prompt, detector load, busy device) after this long (default 20 s). */
  micOpenTimeoutMs?: number;
  /** Give up on one speech-to-text request after this long (default 30 s). */
  sttTimeoutMs?: number;
  /** Give up on a reply when the agent sends nothing for this long (default 120 s). */
  turnIdleTimeoutMs?: number;
};

const BARGE_IN_KEY = "ib.voice.bargeIn";
const STREAMING_KEY = "ib.voice.streaming";

/** Streaming STT for the browser call (on unless explicitly "0"). */
export function readVoiceStreaming(): boolean {
  try {
    return globalThis.localStorage?.getItem(STREAMING_KEY) !== "0";
  } catch {
    return true;
  }
}

type QueuedTurn = { text: string; speechEndAt: number; sttDoneAt: number; spec?: { turnId: string; gate: Promise<boolean> } };

/** Voice barge-in preference for the browser call (off unless explicitly on). */
export function readVoiceBargeIn(): boolean {
  try {
    return globalThis.localStorage?.getItem(BARGE_IN_KEY) === "1";
  } catch {
    return false;
  }
}

/** A transcript that only echoes what the agent just said (speaker bleed), not the user. */
export function isLikelyEcho(heard: string, spoken: ReadonlyArray<{ text: string; at: number }>, now: number, windowMs = 10_000): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
  const h = norm(heard);
  if (!h || h.split(" ").length < 2) return false;
  return spoken.some((s) => now - s.at < windowMs && norm(s.text).includes(h));
}

/** Whisper's stock hallucinations on breath / silence. */
const NOISE = /^(?:you|thank you\.?|thanks for watching!?|\.+|bye\.?|uh+|um+|hmm+)$/i;

export class LocalVoiceCallSession {
  state: CallState = IDLE_CALL;
  private mic: MicHandle | null = null;
  private turnCtl: AbortController | null = null;
  private callCtl: AbortController | null = null;
  private pollTimer: unknown = null;
  private muted = false;
  private seq = 0;
  private callKey = "";
  private agentId = "main";
  private sessionKey: string | undefined;
  private useCliRoute = false;
  private history: Array<{ role: "user" | "assistant"; content: string }> = [];
  private spoken: Array<{ text: string; at: number }> = [];
  private speechChain: Promise<void> = Promise.resolve();
  private polling = false;
  /** Agent turns in flight (a reply being generated / spoken). */
  private turnsRunning = 0;
  /** Utterances heard during a turn, waiting for it to finish (FIFO). */
  private queuedTurns: QueuedTurn[] = [];
  /** Streaming STT of the utterance in progress (null when streaming is off). */
  private partialTx: PartialTranscriber | null = null;
  /** Call-wide sequence of stable-prefix updates sent to the gateway. */
  private partialSeq = 0;
  private liveLineId: string | null = null;
  private lastPartialSent = "";
  private bargedIn = false;
  /** The detector hears speech right now. */
  private hearing = false;
  private sttPending = 0;
  private issue: string | null = null;
  private listeningSince = 0;

  constructor(private readonly deps: LocalCallDeps) {}

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private dispatch(ev: CallEvent): void {
    this.state = callReducer(this.state, ev);
    this.deps.onChange(this.state);
  }

  private live(): boolean {
    return this.state.phase === "active" || this.state.phase === "connecting";
  }

  async begin(agentId: string, opts: { sessionKey?: string | null; useCliRoute?: boolean } = {}): Promise<void> {
    const sessionKey = opts.sessionKey?.trim() || undefined;
    this.dispatch({ type: "start", agentId, sessionKey: sessionKey ?? null });
    if (this.state.phase !== "starting") return;
    this.agentId = agentId;
    setCallTtsAgent(agentId);
    this.sessionKey = sessionKey;
    this.useCliRoute = !sessionKey && opts.useCliRoute === true;
    this.history = [];
    this.spoken = [];
    this.muted = false;
    this.callKey = (this.deps.newCallKey ?? defaultCallKey)();
    this.callCtl = new AbortController();
    const startedAt = new Date(this.now()).toISOString();
    this.dispatch({ type: "started", room: this.callKey, mode: "device", startedAt });
    this.dispatch({ type: "media", media: "connecting" });
    this.hearing = false;
    this.sttPending = 0;
    this.issue = null;
    this.listeningSince = 0;
    const opening = this.deps.openMic(loadAudioPrefs().micDeviceId, {
      onSpeechStart: () => {
        this.hearing = true;
        this.onSpeechStart();
      },
      onMisfire: () => {
        this.hearing = false;
      },
      onSpeechEnd: (wav) => {
        this.hearing = false;
        void this.onSpeechEnd(wav);
      },
      onFrame: (frame, prob) => this.partialTx?.push(frame, prob),
    });
    const openMs = this.deps.micOpenTimeoutMs ?? 20_000;
    try {
      this.mic = await withTimeout(opening, openMs, `the microphone did not start within ${Math.round(openMs / 1000)} s (a permission prompt, a busy device, or the voice detector failed to load)`);
    } catch (err) {
      // A mic that opens after we gave up must not stay on.
      void opening.then((m) => m.destroy()).catch(() => undefined);
      this.dispatch({ type: "fail", error: micErrorText(err) });
      this.callCtl = null;
      return;
    }
    if (!this.live()) {
      // Ended while the mic was opening.
      await this.mic.destroy().catch(() => undefined);
      this.mic = null;
      return;
    }
    this.listeningSince = this.now();
    const mic = this.mic;
    if ((this.deps.streaming ?? readVoiceStreaming)() && mic.encodeWav) {
      this.partialTx = new PartialTranscriber({
        transcribe: (wav, signal) => this.deps.transcribe(wav, signal),
        encodeWav: (pcm) => mic.encodeWav!(pcm),
        onPartial: (u) => this.onPartial(u),
        isNoise: (t) => NOISE.test(t),
        ...(this.deps.partialIntervalMs ? { intervalMs: this.deps.partialIntervalMs } : {}),
      });
    }
    this.dispatch({ type: "media", media: "connected" });
    this.dispatch({ type: "status", live: true, participants: 1 });
    this.dispatch({ type: "agent-state", state: "listening" });
    this.schedulePoll();
  }

  // ── streaming STT ─────────────────────────────────────────────────────

  /** VAD: speech started (exposed for tests). */
  onSpeechStart(): void {
    if (this.muted || !this.live()) return;
    this.bargedIn = false;
    this.lastPartialSent = "";
    this.liveLineId = null;
    this.partialTx?.start();
  }

  /** VAD: speech ended (exposed for tests). */
  async onSpeechEnd(wav: Blob): Promise<void> {
    const tail = this.partialTx?.isActive ? this.partialTx.stop() : null;
    await this.onUtterance(wav, tail);
  }

  private postPartial(body: Omit<LocalPartialBody, "callKey" | "agentId">): void {
    if (!this.callKey || !this.deps.partial) return;
    void this.deps.partial({ callKey: this.callKey, agentId: this.agentId, ...body }).catch(() => undefined);
  }

  /** One hypothesis of the utterance in progress (exposed for tests). */
  onPartial(u: { text: string; stable: string; unstable: string; grew: boolean; corrected: boolean }): void {
    if (this.muted || !this.live()) return;
    // The agent's own voice picked up by the mic is never the caller.
    if (isLikelyEcho(u.text, this.spoken, this.now())) return;
    this.liveLineId ??= `u-live-${this.seq++}`;
    this.dispatch({ type: "transcript", line: { id: this.liveLineId, who: "you", text: u.text, stable: u.stable, final: false, at: this.now() } });
    // Barge-in on the first real words, not after the whole utterance.
    if (!this.bargedIn && (this.turnCtl || this.deps.player.playing()) && (this.deps.bargeIn ?? (() => false))()) {
      this.bargedIn = true;
      this.queuedTurns = [];
      this.cancelTurn();
      this.postPartial({ cancel: true });
      this.dispatch({ type: "agent-state", state: "listening" });
    }
    // Progressive injection: the gateway warms the model on the stable words.
    if (u.stable && u.stable !== this.lastPartialSent && (u.grew || u.corrected) && !this.useCliRoute) {
      this.lastPartialSent = u.stable;
      this.postPartial({
        seq: ++this.partialSeq,
        stable: u.stable,
        ...(this.sessionKey ? { sessionKey: this.sessionKey } : {}),
        ...(this.history.length ? { history: this.history.slice(-12) } : {}),
      });
    }
  }

  /** Which step the call is on, plus what the mic is delivering (polled by the orb each frame). */
  diagnostics(): VoiceDiagnostics {
    const phase = this.state.phase;
    const mic = this.mic?.health?.() ?? null;
    let stage: VoiceStage;
    if (phase === "failed") stage = "error";
    else if (phase === "idle" || phase === "ended" || phase === "ending") stage = "idle";
    else if (phase === "starting" || phase === "connecting") stage = "starting";
    else if (this.state.agentState === "speaking" || this.deps.player.playing()) stage = "speaking";
    else if (this.sttPending > 0) stage = "transcribing";
    else if (this.state.agentState === "thinking") stage = "thinking";
    else if (this.hearing && !this.muted) stage = "hearing";
    else stage = "listening";
    return {
      stage,
      error: phase === "failed" ? this.state.error : this.issue,
      transcribing: this.sttPending,
      listeningSince: this.listeningSince,
      mic,
    };
  }

  /** One finished utterance from the VAD (exposed for tests). */
  async onUtterance(wav: Blob, tail: PartialTail | null = null): Promise<void> {
    if (this.muted || !this.live()) return;
    const ctl = this.callCtl;
    if (!ctl) return;
    const speechEndAt = this.now();
    // Speculative turn: the last partial heard every voiced frame, so start
    // answering it now and let the final transcript confirm it.
    let spec: { turnId: string; text: string; settle: (ok: boolean) => void; done: Promise<void> } | null = null;
    if (
      tail?.complete &&
      !this.useCliRoute &&
      this.turnsRunning === 0 &&
      !NOISE.test(tail.text) &&
      !isLikelyEcho(tail.text, this.spoken, this.now())
    ) {
      let settle!: (ok: boolean) => void;
      const gate = new Promise<boolean>((r) => (settle = r));
      const turnId = `spec-${this.now().toString(36)}-${this.seq++}`;
      // Only a spoken update can be playing here (no turn is running): the caller comes first.
      this.cancelTurn();
      const done = this.runTurns({ text: tail.text, speechEndAt, sttDoneAt: speechEndAt, spec: { turnId, gate } });
      spec = { turnId, text: tail.text, settle, done };
    }
    let text = "";
    const onRetry = (reason: VoiceRetryReason) =>
      this.dispatch({
        type: "stt-note",
        kind: "retry",
        text: reason === "network" ? "Speech-to-text request was dropped — resending your words" : "Gateway proxy dropped the speech-to-text request — resending",
        at: this.now(),
      });
    const sttMs = this.deps.sttTimeoutMs ?? 30_000;
    const sttCtl = new AbortController();
    const abortStt = () => sttCtl.abort();
    ctl.signal.addEventListener("abort", abortStt);
    const sttTimer = setTimeout(() => sttCtl.abort(), sttMs);
    this.sttPending++;
    try {
      text = (await this.deps.transcribe(wav, sttCtl.signal, onRetry)).trim();
    } catch (err) {
      if (spec) {
        // The final transcript failed, but the partial heard every word: keep it.
        this.confirmSpec(spec, spec.text);
        return;
      }
      if (!ctl.signal.aborted) {
        const why = sttCtl.signal.aborted ? `no answer in ${Math.round(sttMs / 1000)} s` : voiceNetworkText(err);
        this.issue = `Speech-to-text failed (${why}).`;
        this.dispatch({ type: "transcript", line: { id: `e-${this.seq++}`, who: "agent", text: `I couldn't hear that: speech-to-text failed (${why}).`, final: true, at: this.now() } });
      }
      return;
    } finally {
      clearTimeout(sttTimer);
      ctl.signal.removeEventListener("abort", abortStt);
      this.sttPending = Math.max(0, this.sttPending - 1);
    }
    if (!this.live()) {
      spec?.settle(false);
      return;
    }
    if (spec) {
      if (text && sameUtterance(text, spec.text)) {
        this.confirmSpec(spec, text);
        return;
      }
      // The final words differ: drop the speculative turn (it never acted) and answer the real ones.
      this.postPartial({ reject: spec.turnId });
      spec.settle(false);
      await spec.done;
    }
    // Never drop an utterance silently: say why in the system log.
    if (!text) {
      this.dispatch({ type: "stt-note", kind: "empty", text: "Heard speech, but speech-to-text returned no words — try again closer to the mic", at: this.now() });
      return;
    }
    if (NOISE.test(text)) {
      this.dispatch({ type: "stt-note", kind: "noise", text: `Ignored "${text}" — sounds like breath or background noise`, at: this.now() });
      return;
    }
    if (isLikelyEcho(text, this.spoken, this.now())) {
      this.dispatch({ type: "stt-note", kind: "noise", text: `Ignored "${text}" — the mic picked up the agent's own voice`, at: this.now() });
      return;
    }
    const sttDoneAt = this.now();
    this.issue = null;
    this.dispatch({ type: "transcript", line: { id: this.takeLiveLineId(), who: "you", text, final: true, at: sttDoneAt } });
    if (this.turnsRunning > 0 && !(this.deps.bargeIn ?? (() => false))()) {
      // Mid-turn and barge-in is off: queue it — the current turn keeps
      // running and this one is answered right after, in order.
      this.queuedTurns.push({ text, speechEndAt, sttDoneAt });
      return;
    }
    // Barge-in (explicitly on, or only an update was being spoken): the new
    // utterance replaces whatever the agent was still saying.
    this.cancelTurn();
    await this.runTurns({ text, speechEndAt, sttDoneAt });
  }

  /** The live partial line becomes the final line (same id: no flicker). */
  private takeLiveLineId(): string {
    const id = this.liveLineId ?? `u-${this.seq++}`;
    this.liveLineId = null;
    return id;
  }

  private confirmSpec(spec: { turnId: string; text: string; settle: (ok: boolean) => void }, finalText: string): void {
    this.postPartial({ confirm: spec.turnId });
    this.dispatch({ type: "transcript", line: { id: this.takeLiveLineId(), who: "you", text: finalText, final: true, at: this.now() } });
    spec.settle(true);
  }

  /** Run a turn, then every utterance queued behind it, in order. */
  private async runTurns(first: QueuedTurn): Promise<void> {
    let next: QueuedTurn | undefined = first;
    while (next && this.live()) {
      this.turnsRunning++;
      try {
        await this.runTurn(next.text, next.speechEndAt, next.sttDoneAt, next.spec);
      } finally {
        this.turnsRunning--;
      }
      next = this.turnsRunning === 0 ? this.queuedTurns.shift() : undefined;
    }
  }

  /** Utterances waiting for the current turn (exposed for tests / UI). */
  queuedUtterances(): string[] {
    return this.queuedTurns.map((q) => q.text);
  }

  private cancelTurn(): void {
    this.turnCtl?.abort();
    this.turnCtl = null;
    this.deps.player.stop();
    this.speechChain = Promise.resolve();
  }

  /** Speak a whole text (updates, failures, a non-streamed reply): chunked like a streamed one. */
  private say(text: string, signal: AbortSignal, onFirstAudio?: (at: number) => void, voice?: TurnVoice): void {
    const tv = voice ?? this.newTurnVoice(signal, onFirstAudio);
    for (const piece of chunkAll(text)) this.speakPiece(piece, tv);
  }

  private newTurnVoice(signal: AbortSignal, onFirstAudio?: (at: number) => void): TurnVoice {
    return new TurnVoice(signal, this.deps.maxSynthInFlight ?? 2, onFirstAudio);
  }

  /** One piece: synthesis starts now (bounded prefetch); playback lines up behind earlier pieces. */
  private speakPiece(text: string, tv: TurnVoice): void {
    const t = text.trim();
    if (!t) return;
    const signal = tv.signal;
    this.spoken = [...this.spoken, { text: t, at: this.now() }].slice(-20);
    const seq = tv.pieces++;
    const first = seq === 0;
    const pauseS = pauseAfter(tv.prevText);
    tv.prevText = t;
    const requestedAt = this.now();
    // The engine option is read when the request actually starts, and the
    // slot is released only after the clip's engine is noted, so a fallback
    // on one piece pins every later piece to the same voice.
    const audio = tv
      .limit(async () => {
        const clip = await this.deps.player.synth(t, signal, { first, seq, turnId: tv.id, ...(tv.engine ? { engine: tv.engine } : {}) });
        tv.noteClip(clip as SynthClip, this.now() - requestedAt, first);
        return clip;
      })
      .catch((err: unknown) => err as Error);
    this.speechChain = this.speechChain.then(async () => {
      if (signal.aborted) return;
      const clip = await audio;
      if (signal.aborted) return;
      if (clip instanceof Blob) {
        this.dispatch({ type: "agent-state", state: "speaking" });
        const placed = await this.deps.player.play(clip, signal, { first, pauseS });
        if (signal.aborted) return;
        tv.notePlayed(placed || null, first);
        if (first) tv.onFirstAudio?.(this.now() + (placed ? placed.startInMs : 0));
        return;
      }
      // Local TTS failed: the UI shows the fault; the browser voice may cover it.
      tv.failures++;
      const fallback = (this.deps.speakFallback ?? defaultSpeakFallback)(t);
      this.dispatch({ type: "silent-reply", text: t, at: this.now(), fallback });
    });
  }

  /** Wait until the reply has been heard, then report its voice health. */
  private async finishVoice(tv: TurnVoice): Promise<void> {
    await this.speechChain;
    if (!tv.signal.aborted) await this.deps.player.drain?.(tv.signal);
    if (tv.signal.aborted || tv.pieces === 0) return;
    const health = tv.health(this.now());
    this.dispatch({ type: "voice-health", health });
    console.info(
      `[voice] turn=${tv.id} engine=${health.engine} pieces=${health.pieces} firstAudioMs=${health.firstAudioMs ?? "-"} firstSynthMs=${health.firstSynthMs ?? "-"} underruns=${health.underruns} maxGapMs=${health.maxGapMs} fallbacks=${health.fallbacks} failures=${health.failures}`,
    );
  }

  private async runTurn(message: string, speechEndAt: number, sttDoneAt: number, spec?: QueuedTurn["spec"]): Promise<void> {
    const ctl = new AbortController();
    this.turnCtl = ctl;
    this.dispatch({ type: "agent-state", state: "thinking" });
    // Speculative: nothing is heard or shown until the final transcript confirms it.
    let confirmed = !spec;
    if (spec) {
      // Registered first: runs before this turn's own `await spec.gate` continues.
      const held = spec.gate.then((ok) => {
        confirmed = ok;
        if (!ok) ctl.abort();
        else if (reply && !ctl.signal.aborted) this.dispatch({ type: "transcript", line: { id: lineId, who: "agent", text: reply.trim(), final: false, at: this.now() } });
      });
      this.speechChain = this.speechChain.then(() => held);
    }
    const lineId = `a-${this.seq++}`;
    let reply = "";
    let firstDeltaAt: number | null = null;
    let firstAudioAt: number | null = null;
    // True until the reply's text stream has ended: first audio while this is
    // still true means the call spoke the first sentence before the rest of
    // the reply existed (what makes a call feel live).
    let replyStreaming = true;
    const onFirstAudio = (at: number) => {
      if (firstAudioAt !== null) return;
      firstAudioAt = at;
      console.info(
        `[voice] first-audio at=${new Date(Date.now() + Math.max(0, at - this.now())).toISOString()} afterFirstDeltaMs=${firstDeltaAt !== null ? Math.round(at - firstDeltaAt) : "-"} replyStillStreaming=${replyStreaming} replyCharsSoFar=${reply.length}`,
      );
      this.dispatch({ type: "audio-in" });
      this.dispatch({ type: "playback", playback: "playing" });
      this.dispatch({
        type: "latency",
        sample: {
          at: firstAudioAt,
          totalMs: firstAudioAt - speechEndAt,
          sttToLlmMs: firstDeltaAt !== null ? firstDeltaAt - sttDoneAt : null,
          llmToTtsMs: firstDeltaAt !== null ? firstAudioAt - firstDeltaAt : null,
        },
      });
    };
    let failed: string | null = null;
    let done: LocalTurnEvent | null = null;
    const tv = this.newTurnVoice(ctl.signal, onFirstAudio);
    tv.speechEndAt = speechEndAt;
    const chunker = new SpeechChunker();
    // The model paused mid-sentence (e.g. before a tool call): say what we have.
    let idle: unknown = null;
    // Real timers on purpose: setTimer/clearTimer drive the update poll.
    const setT = (fn: () => void, ms: number): unknown => setTimeout(fn, ms);
    const clearT = (t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>);
    // No word from the agent for this long: stop waiting and say so.
    const idleMs = this.deps.turnIdleTimeoutMs ?? 120_000;
    let timedOut = false;
    let stall: unknown = null;
    const armStall = () => {
      if (stall !== null) clearT(stall);
      stall = setT(() => {
        timedOut = true;
        ctl.abort();
      }, idleMs);
    };
    armStall();
    const armIdle = () => {
      if (idle !== null) clearT(idle);
      idle = setT(() => {
        idle = null;
        if (!ctl.signal.aborted) for (const p of chunker.flush()) this.speakPiece(p, tv);
      }, this.deps.idleFlushMs ?? 450);
    };
    try {
      await this.deps.turn(
        {
          message,
          agentId: this.agentId,
          callKey: this.callKey,
          ...(this.sessionKey ? { sessionKey: this.sessionKey } : {}),
          ...(this.useCliRoute ? { useCliRoute: true } : {}),
          ...(this.history.length ? { history: this.history.slice(-12) } : {}),
          ...(spec ? { speculative: true, turnId: spec.turnId } : {}),
        },
        (e) => {
          if (ctl.signal.aborted) return;
          armStall();
          if (e.delta) {
            firstDeltaAt ??= this.now();
            reply += e.delta;
            if (confirmed) this.dispatch({ type: "transcript", line: { id: lineId, who: "agent", text: reply.trim(), final: false, at: this.now() } });
            for (const p of chunker.push(e.delta)) this.speakPiece(p, tv);
            if (chunker.pending.trim()) armIdle();
          } else if (e.done) {
            done = e;
          } else if (e.error) {
            failed = e.error;
          }
        },
        ctl.signal,
      );
    } catch (err) {
      if (!ctl.signal.aborted) failed = errText(err);
    }
    if (stall !== null) clearT(stall);
    replyStreaming = false;
    if (timedOut && this.turnCtl === ctl && this.live()) {
      const said = `No reply from the agent in ${Math.round(idleMs / 1000)} s — try again.`;
      this.issue = said;
      this.dispatch({ type: "transcript", line: { id: lineId, who: "agent", text: reply.trim() ? `${reply.trim()} … (${said})` : said, final: true, at: this.now() } });
      this.deps.player.stop();
      this.turnCtl = null;
      this.dispatch({ type: "agent-state", state: "listening" });
      return;
    }
    if (idle !== null) clearT(idle);
    idle = null;
    // A speculative reply that finished before its confirmation waits for it.
    if (spec && !ctl.signal.aborted) {
      await spec.gate;
      if (!confirmed) ctl.abort();
    }
    if (ctl.signal.aborted) {
      if (this.turnCtl === ctl) this.turnCtl = null;
      return;
    }
    for (const p of chunker.flush()) this.speakPiece(p, tv);
    const finalDone = done as LocalTurnEvent | null;
    if (finalDone?.timings?.toolCalls?.length) this.dispatch({ type: "tool", tool: { used: true, names: finalDone.timings.toolCalls } });
    const text = (reply || finalDone?.text || "").trim();
    if (failed && !text) {
      const said = `Sorry, that turn failed: ${failed}`;
      this.issue = said;
      this.dispatch({ type: "transcript", line: { id: lineId, who: "agent", text: said, final: true, at: this.now() } });
      this.say("Sorry, that didn't work.", ctl.signal, onFirstAudio, tv);
    } else if (text) {
      this.dispatch({ type: "transcript", line: { id: lineId, who: "agent", text, final: true, at: this.now() } });
      if (!reply) this.say(text, ctl.signal, onFirstAudio, tv);
      this.history = [...this.history, { role: "user" as const, content: message }, { role: "assistant" as const, content: text }].slice(-24);
    }
    await this.finishVoice(tv);
    if (this.turnCtl === ctl) {
      this.turnCtl = null;
      if (this.live()) this.dispatch({ type: "agent-state", state: "listening" });
    }
  }

  private schedulePoll(): void {
    this.stopPoll();
    if (!this.live()) return;
    const set = this.deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.pollTimer = set(() => void this.poll(), this.deps.pollMs ?? 5_000);
  }

  private stopPoll(): void {
    if (this.pollTimer !== null) (this.deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>)))(this.pollTimer);
    this.pollTimer = null;
  }

  /** Speak what background work (spawned sub-agents) reported since the last turn (exposed for tests). */
  async poll(): Promise<void> {
    this.pollTimer = null;
    const ctl = this.callCtl;
    if (!ctl || !this.live()) return;
    // Only on a quiet line: never talk over a turn in flight.
    if (!this.turnCtl && !this.polling && !this.deps.player.playing()) {
      this.polling = true;
      const updates: string[] = [];
      try {
        await this.deps.turn(
          { agentId: this.agentId, callKey: this.callKey, poll: true, ...(this.sessionKey ? { sessionKey: this.sessionKey } : {}), ...(this.useCliRoute ? { useCliRoute: true } : {}) },
          (e) => {
            if (e.done && e.updates?.length) updates.push(...e.updates);
          },
          ctl.signal,
        );
      } catch {
        /* transient — next poll */
      } finally {
        this.polling = false;
      }
      if (updates.length && this.live() && !this.turnCtl) {
        const speak = new AbortController();
        this.turnCtl = speak;
        const tv = this.newTurnVoice(speak.signal);
        for (const u of updates) {
          this.dispatch({ type: "transcript", line: { id: `p-${this.seq++}`, who: "agent", text: u, final: true, at: this.now() } });
          this.say(u, speak.signal, undefined, tv);
        }
        await this.finishVoice(tv);
        if (this.turnCtl === speak) {
          this.turnCtl = null;
          if (this.live()) this.dispatch({ type: "agent-state", state: "listening" });
        }
      }
    }
    this.schedulePoll();
  }

  async setMuted(muted: boolean): Promise<void> {
    this.muted = muted;
    if (muted) this.mic?.pause();
    else this.mic?.resume();
  }

  async setOutput(deviceId: string, volume: number): Promise<void> {
    const routed = await this.deps.player.setOutput(deviceId, volume);
    if (this.live()) this.dispatch({ type: "output", output: { deviceId: routed === "applied" ? deviceId : "", routed } });
  }

  async setMicDevice(deviceId: string): Promise<void> {
    await this.mic?.switchDevice?.(deviceId);
  }

  startAudio(): Promise<void> {
    this.deps.primeMic?.();
    this.deps.player.unlock();
    return Promise.resolve();
  }

  levels(): RoomLevels {
    if (!this.mic) return SILENT_ROOM;
    const agentSpeaking = this.deps.player.playing();
    return {
      mic: this.muted ? SILENT_LEVELS : this.mic.levels(),
      agentLevel: agentSpeaking ? Math.max(this.deps.player.level(), 8) : 0,
      userSpeaking: !this.muted && this.mic.speaking(),
      agentSpeaking,
    };
  }

  async end(): Promise<void> {
    if (!this.live() && this.state.phase !== "starting") return;
    this.queuedTurns = [];
    if (this.partialTx?.isActive) this.partialTx.stop();
    this.partialTx = null;
    this.postPartial({ cancel: true });
    this.dispatch({ type: "end" });
    this.stopPoll();
    this.cancelTurn();
    const callKey = this.callKey;
    this.callCtl?.abort();
    this.callCtl = null;
    const mic = this.mic;
    this.mic = null;
    await Promise.allSettled([
      mic ? mic.destroy() : Promise.resolve(),
      // Background results of this call now go to the chat only.
      callKey ? this.deps.turn({ agentId: this.agentId, callKey, ended: true, ...(this.sessionKey ? { sessionKey: this.sessionKey } : {}), ...(this.useCliRoute ? { useCliRoute: true } : {}) }, () => undefined, new AbortController().signal) : Promise.resolve(),
    ]);
    this.dispatch({ type: "ended" });
  }

  reset(): void {
    this.stopPoll();
    this.dispatch({ type: "reset" });
  }

  dispose(): void {
    if (this.partialTx?.isActive) this.partialTx.stop();
    this.partialTx = null;
    this.stopPoll();
    this.cancelTurn();
    this.callCtl?.abort();
    void this.mic?.destroy();
    this.mic = null;
  }
}

let turnSeq = 0;

/**
 * Voice bookkeeping for one reply: bounded synthesis prefetch, the engine the
 * reply sticks to, and the health numbers the call shows / logs per turn.
 */
class TurnVoice {
  readonly id = `t${Date.now().toString(36)}${(turnSeq++).toString(36)}`;
  pieces = 0;
  prevText: string | undefined;
  engine: string | undefined;
  speechEndAt: number | null = null;
  failures = 0;
  private inFlight = 0;
  private readonly waiting: Array<() => void> = [];
  private engines = new Set<string>();
  private fallbacks = 0;
  private firstSynthMs: number | null = null;
  private firstAudioAt: number | null = null;
  private underruns = 0;
  private maxGapMs = 0;

  constructor(
    readonly signal: AbortSignal,
    private readonly maxInFlight: number,
    private readonly firstAudioCb?: (at: number) => void,
  ) {}

  onFirstAudio = (at: number): void => {
    this.firstAudioAt ??= at;
    this.firstAudioCb?.(at);
  };

  /** Run `fn` when fewer than `maxInFlight` syntheses are pending (FIFO). */
  async limit<T>(fn: () => Promise<T>): Promise<T> {
    if (this.inFlight >= this.maxInFlight) await new Promise<void>((r) => this.waiting.push(r));
    this.inFlight++;
    try {
      return await fn();
    } finally {
      this.inFlight--;
      this.waiting.shift()?.();
    }
  }

  noteClip(clip: SynthClip, ms: number, first: boolean): void {
    const engine = clip?.ttsEngine;
    if (first) this.firstSynthMs = Math.round(ms);
    if (!engine) return;
    this.engines.add(engine);
    // The gateway fell back (Chatterbox missed its budget / is down): keep the
    // rest of this reply on the same voice instead of switching mid-reply.
    if (/fallback/.test(engine)) {
      this.fallbacks++;
      this.engine = "kokoro";
    }
  }

  notePlayed(p: PlayResult | null, first: boolean): void {
    if (!p || first) return;
    if (p.underrun) this.underruns++;
    this.maxGapMs = Math.max(this.maxGapMs, Math.round(p.gapS * 1000));
  }

  health(now: number): VoiceHealth {
    const engines = [...this.engines];
    return {
      at: now,
      engine: engines.length ? engines.join("+") : "unknown",
      pieces: this.pieces,
      firstAudioMs: this.firstAudioAt !== null && this.speechEndAt !== null ? Math.round(this.firstAudioAt - this.speechEndAt) : null,
      firstSynthMs: this.firstSynthMs,
      underruns: this.underruns,
      maxGapMs: this.maxGapMs,
      fallbacks: this.fallbacks,
      failures: this.failures,
    };
  }
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function defaultCallKey(): string {
  const id = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `local-${id}`;
}

function defaultSpeakFallback(text: string): boolean {
  const prefs = loadAudioPrefs();
  return prefs.fallbackVoice ? speakWithBrowserVoice(text, { volume: prefs.volume }) : false;
}

// ── Browser implementations ─────────────────────────────────────────────────

/** Readable reason a microphone did not open. */
export function micErrorText(err: unknown): string {
  const e = err as { name?: string; message?: string } | null;
  const name = e?.name ?? "";
  const msg = errText(err);
  if (/NotAllowed|Security|denied/i.test(`${name} ${msg}`)) return "Microphone access was blocked — allow it for this page and try again.";
  if (/NotFound|DevicesNotFound|Overconstrained/i.test(`${name} ${msg}`)) return "No microphone found — plug one in or pick another in the mic list.";
  if (/NotReadable|TrackStart|Abort/i.test(`${name} ${msg}`)) return "The microphone is busy or failed to start — close other apps using it and retry.";
  return `Microphone unavailable: ${msg}`;
}

/** Amplitude above this counts as sound (≈ -46 dBFS; room hiss sits below it). */
const SOUND_PEAK = 0.005;

/**
 * Silero VAD on the picked microphone; one WAV per utterance. The detector and
 * the level meter share ONE AudioContext — made in the Voice tap when primed
 * (mic-context.ts) — which is resumed now and whenever the engine suspends it.
 */
export async function openBrowserMic(deviceId: string, h: MicHandlers): Promise<MicHandle> {
  const { MicVAD, utils } = await import("@ricky0123/vad-web");
  let stream: MediaStream | null = null;
  const first = takeMicContext();
  if (!first) throw new Error("this browser has no Web Audio");
  const ctx: AudioContext = first;
  let analyser: AnalyserNode | null = null;
  let buf: Uint8Array<ArrayBuffer> | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  let speaking = false;
  let wantedDevice = deviceId;
  let closed = false;
  const health: MicHealth = { ctxState: ctx.state, frames: 0, lastFrameAt: 0, lastSoundAt: 0, peak: 0, deviceId: "", label: "", trackLive: false, trackMuted: false, openedAt: Date.now() };
  // The engine may suspend the context (another app took the audio device, the
  // window went to the background): start it again.
  const onState = () => {
    health.ctxState = ctx.state;
    if (!closed && ctx.state !== "running" && ctx.state !== "closed") void ensureRunning(ctx).catch(() => undefined);
  };
  ctx.addEventListener("statechange", onState);
  const tap = (s: MediaStream) => {
    try {
      source?.disconnect();
      analyser = ctx.createAnalyser();
      analyser.fftSize = 64;
      analyser.smoothingTimeConstant = 0.4;
      source = ctx.createMediaStreamSource(s);
      source.connect(analyser);
      buf = new Uint8Array(analyser.frequencyBinCount);
    } catch {
      analyser = null;
      buf = null;
    }
    const track = s.getAudioTracks()[0];
    health.trackLive = track?.readyState === "live";
    health.trackMuted = Boolean(track?.muted);
    health.label = track?.label ?? "";
    health.deviceId = (track?.getSettings?.().deviceId as string | undefined) ?? "";
    if (track) {
      track.addEventListener("ended", () => (health.trackLive = false));
      track.addEventListener("mute", () => (health.trackMuted = true));
      track.addEventListener("unmute", () => (health.trackMuted = false));
    }
  };
  const gum = (audio: MediaTrackConstraints) =>
    withTimeout(navigator.mediaDevices.getUserMedia({ audio }), 15_000, "the microphone did not answer within 15 s (permission prompt or busy device)");
  const getStream = async () => {
    const audio: MediaTrackConstraints = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    if (wantedDevice) audio.deviceId = { exact: wantedDevice };
    try {
      stream = await gum(audio);
    } catch (err) {
      if (!wantedDevice) throw err;
      // The saved mic is gone: use the default one.
      stream = await gum({ echoCancellation: true, noiseSuppression: true, autoGainControl: true });
    }
    tap(stream);
    return stream;
  };
  const make = () =>
    MicVAD.new({
      baseAssetPath: "/vad/",
      onnxWASMBasePath: "/vad/",
      model: "v5",
      audioContext: ctx,
      getStream,
      onFrameProcessed: (probs: { isSpeech: number }, frame: Float32Array) => {
        h.onFrame?.(frame, probs.isSpeech);
        const now = Date.now();
        health.frames++;
        health.lastFrameAt = now;
        let p = 0;
        for (let i = 0; i < frame.length; i += 4) {
          const v = Math.abs(frame[i]);
          if (v > p) p = v;
        }
        health.peak = Math.max(p, health.peak * 0.85);
        if (p > SOUND_PEAK) health.lastSoundAt = now;
      },
      onSpeechStart: () => {
        speaking = true;
        h.onSpeechStart();
      },
      onVADMisfire: () => {
        speaking = false;
        h.onMisfire?.();
      },
      onSpeechEnd: (audio: Float32Array) => {
        speaking = false;
        h.onSpeechEnd(new Blob([utils.encodeWAV(audio)], { type: "audio/wav" }));
      },
    } as Parameters<typeof MicVAD.new>[0]);
  const stopStream = () => {
    for (const t of stream?.getTracks() ?? []) t.stop();
    stream = null;
  };
  let vad: Awaited<ReturnType<typeof make>>;
  try {
    vad = await make();
    await vad.start();
    await ensureRunning(ctx);
    health.ctxState = ctx.state;
    // The "no audio" / "silent" clocks start now, not before the detector loaded.
    health.openedAt = Date.now();
  } catch (err) {
    closed = true;
    stopStream();
    await ctx.close().catch(() => undefined);
    throw err;
  }
  // Watchdog: WebKitGTK only starts an AudioContext inside a user gesture, so
  // one made after the tap can stay "suspended" for good (no frame ever
  // reaches the detector). Keep asking; a tap anywhere in the orb, or Retry,
  // resumes it (resumeMicContexts), and the call shows the warning meanwhile.
  let paused = false;
  const watchdog = setInterval(() => {
    if (closed || paused || ctx.state === "running") return;
    void ensureRunning(ctx, 1_000);
  }, 1_500);
  return {
    pause: () => {
      paused = true;
      void vad.pause();
    },
    resume: () => {
      paused = false;
      void vad.start();
      void ensureRunning(ctx);
    },
    speaking: () => speaking,
    encodeWav: (pcm: Float32Array) => new Blob([utils.encodeWAV(pcm)], { type: "audio/wav" }),
    health: () => ({ ...health, ctxState: ctx.state }),
    levels: () => {
      if (!analyser || !buf) return SILENT_LEVELS;
      analyser.getByteFrequencyData(buf);
      return sampleLevels(buf);
    },
    switchDevice: async (id: string) => {
      wantedDevice = id;
      await vad.destroy();
      stopStream();
      vad = await make();
      await vad.start();
      await ensureRunning(ctx);
    },
    destroy: async () => {
      closed = true;
      clearInterval(watchdog);
      ctx.removeEventListener("statechange", onState);
      await vad.destroy().catch(() => undefined);
      stopStream();
      source?.disconnect();
      await ctx.close().catch(() => undefined);
    },
  };
}

/** Inside the Voice tap: an AudioContext for the mic, made in the gesture. */
export function primeBrowserMic(): void {
  primeMicContext();
}

/** Local Whisper through the gateway (Speaches container). */
export async function transcribeLocal(wav: Blob, signal: AbortSignal, onRetry?: (reason: VoiceRetryReason) => void): Promise<string> {
  // Shared speech-to-text: free on-device Whisper first when its model is loaded
  // (lib/stt), this InfiniBot's /api/voice/stt otherwise.
  const onDevice = await transcribeWavOnDevice(wav);
  if (onDevice !== null) return onDevice;
  if (signal.aborted) throw new DOMException("aborted", "AbortError");
  const res = await voiceFetch(
    `${gatewayHttpBase()}/api/voice/stt`,
    () => {
      // A fresh form per try (the utterance blob is reused as-is).
      const form = new FormData();
      form.append("file", wav, "utterance.wav");
      form.append("response_format", "json");
      return { method: "POST", body: form };
    },
    { signal, onRetry: (reason) => onRetry?.(reason) },
  );
  const data = (await res.json().catch(() => null)) as { text?: unknown } | null;
  if (!res.ok) throw new Error(voiceErrorText(data, `speech-to-text HTTP ${res.status}`));
  return typeof data?.text === "string" ? data.text : "";
}

/** POST /api/voice/partial (streaming STT → progressive injection; best effort). */
export async function postLocalPartial(body: LocalPartialBody): Promise<void> {
  await fetch(`${gatewayHttpBase()}/api/voice/partial`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    keepalive: true,
  });
}

/** POST /api/voice/turn and feed each SSE event to `onEvent`. */
export async function runLocalTurn(body: LocalTurnBody, onEvent: (e: LocalTurnEvent) => void, signal: AbortSignal): Promise<void> {
  const res = await fetch(`${gatewayHttpBase()}/api/voice/turn`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) {
    const data = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(data?.error || `voice turn HTTP ${res.status}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    pending += decoder.decode(value, { stream: true });
    let cut: number;
    while ((cut = pending.indexOf("\n\n")) >= 0) {
      const block = pending.slice(0, cut);
      pending = pending.slice(cut + 2);
      for (const line of block.split("\n")) {
        if (!line.startsWith("data: ")) continue;
        try {
          onEvent(JSON.parse(line.slice(6)) as LocalTurnEvent);
        } catch {
          /* partial / foreign line */
        }
      }
    }
  }
}

/** Agent of the live local call (its persona voice binding is applied server-side). */
let callTtsAgentId: string | null = null;
export function setCallTtsAgent(agentId: string | null): void {
  callTtsAgentId = agentId;
}

/** POST /api/voice/tts for one piece; WAV (exact decode, no MP3 padding), engine from X-TTS-Engine. */
export async function synthLocal(text: string, signal: AbortSignal, opts: SynthOptions = {}): Promise<SynthClip> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (opts.turnId) headers["X-Voice-Turn"] = opts.turnId;
  if (typeof opts.seq === "number") headers["X-Voice-Seq"] = String(opts.seq);
  const res = await voiceFetch(
    `${gatewayHttpBase()}/api/voice/tts`,
    () => ({
      method: "POST",
      headers,
      // The agent on the call: the gateway speaks with its voice persona's voice.
      body: JSON.stringify({
        input: text,
        response_format: "wav",
        ...(opts.first ? { first: true } : {}),
        ...(opts.engine ? { engine: opts.engine } : {}),
        ...(callTtsAgentId ? { agentId: callTtsAgentId } : {}),
      }),
    }),
    { signal },
  );
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as unknown;
    throw new Error(voiceErrorText(data, `text-to-speech HTTP ${res.status}`));
  }
  const clip = (await res.blob()) as SynthClip;
  clip.ttsEngine = res.headers.get("X-TTS-Engine") ?? undefined;
  const ms = Number(res.headers.get("X-TTS-First-Audio-Ms"));
  if (Number.isFinite(ms) && ms > 0) clip.ttsMs = ms;
  return clip;
}

/** Local TTS (/api/voice/tts → Chatterbox / Kokoro) played gaplessly on the picked speaker, with a level meter. */
export function createBrowserPlayer(): VoicePlayer {
  return createGaplessPlayer({ synth: synthLocal });
}

/** The browser wiring of a local call. */
export function browserLocalCallDeps(onChange: LocalCallDeps["onChange"]): LocalCallDeps {
  return { onChange, openMic: openBrowserMic, transcribe: transcribeLocal, turn: runLocalTurn, player: createBrowserPlayer(), bargeIn: readVoiceBargeIn, streaming: readVoiceStreaming, partial: postLocalPartial, primeMic: primeBrowserMic };
}
