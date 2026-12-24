/**
 * Voice page state — pure logic for the Voice page (<voice-robovoice-console>,
 * the folder name is historical). No DOM, no gateway: tested in node.
 *
 * Calls run on InfiniBot's own voice (local-call-session.ts: local engines or
 * provider keys set in Setup › Voice) through callReducer.
 */

import type { AgentVoiceState, ToolStatus, TurnLanguage } from "./live-state.js";

// ── Calls ───────────────────────────────────────────────────────────────────

export type CallPhase = "idle" | "starting" | "connecting" | "active" | "ending" | "ended" | "failed";

export type TranscriptLine = {
  id: string;
  who: "you" | "agent";
  text: string;
  final: boolean;
  at: number;
  /** Live partial of the caller (streaming STT): the words that are already stable. */
  stable?: string;
};
/**
 * One turn's timing: end of speech → first audio, STT → LLM first token,
 * LLM → TTS first byte.
 */
export type LatencySample = { at: number; totalMs: number; sttToLlmMs: number | null; llmToTtsMs: number | null };

/** How one spoken reply sounded: which engine spoke, first audio, underruns, the longest gap. */
export type VoiceHealth = {
  at: number;
  /** "chatterbox", "kokoro", "kokoro-fallback", or several joined with "+". */
  engine: string;
  /** Pieces the reply was synthesized in. */
  pieces: number;
  /** End of the caller's speech → the first audio (null for spoken updates). */
  firstAudioMs: number | null;
  /** Synthesis time of the first piece (request → audio received). */
  firstSynthMs: number | null;
  /** Times the next piece wasn't ready when the previous one ended. */
  underruns: number;
  /** Longest silence between two pieces (includes the natural pause). */
  maxGapMs: number;
  /** Pieces the gateway spoke with Kokoro because Chatterbox missed its budget / was down. */
  fallbacks: number;
  /** Pieces that produced no audio at all. */
  failures: number;
};

export type CallState = {
  phase: CallPhase;
  agentId: string | null;
  /** Chat session the call is bound to (turns + transcript land there); null = the agent's main session. */
  sessionKey: string | null;
  /** Call key the session uses on the gateway. */
  room: string | null;
  /** device = InfiniBot's own voice (the only engine). */
  mode: "device" | null;
  startedAt: string | null;
  /** Browser audio (microphone) state. */
  media: "none" | "connecting" | "connected" | "unavailable";
  mediaError: string | null;
  live: boolean;
  participants: number | null;
  transcript: TranscriptLine[];
  latency: LatencySample[];
  error: string | null;
  /** The agent's live state; null until it reports. */
  agentState: AgentVoiceState | null;
  /** Tool use reported for the current turn (data topic "tool_status"). */
  tool: ToolStatus | null;
  /** Language the agent decided for the latest turn. */
  language: TurnLanguage | null;
  /** Whether this browser is playing the agent's audio; "blocked" = autoplay refused, a tap unlocks it. */
  playback: "playing" | "blocked" | null;
  /** Agent voice audio has arrived in this browser at least once this call. */
  audioIn: boolean;
  /** Speaker the agent's voice is routed to (null until its track is attached). */
  output: { deviceId: string; routed: "applied" | "fallback-default" | "unsupported" } | null;
  /** Replies that arrived as text with no voice audio (the speech step failed upstream). */
  silentReplies: number;
  /** The latest such reply; `fallback` = this browser spoke it with its own voice instead. */
  ttsFault: { at: number; text: string; fallback: boolean } | null;
  /** Utterances whose speech-to-text produced nothing usable (never silent: the system log shows each). */
  sttNotes: number;
  /** The latest one: `empty` = no words, `noise` = filtered as breath/echo, `retry` = a dropped request was resent. */
  sttNote: { at: number; kind: "empty" | "noise" | "retry"; text: string } | null;
  /** The latest reply's voice health. */
  voiceHealth: VoiceHealth | null;
  /** Underruns over the whole call. */
  underrunsTotal: number;
};

export const IDLE_CALL: CallState = {
  phase: "idle",
  agentId: null,
  sessionKey: null,
  room: null,
  mode: null,
  startedAt: null,
  media: "none",
  mediaError: null,
  live: false,
  participants: null,
  transcript: [],
  latency: [],
  error: null,
  agentState: null,
  tool: null,
  language: null,
  playback: null,
  audioIn: false,
  output: null,
  silentReplies: 0,
  ttsFault: null,
  sttNotes: 0,
  sttNote: null,
  voiceHealth: null,
  underrunsTotal: 0,
};

export type CallEvent =
  | { type: "start"; agentId: string; sessionKey?: string | null }
  | {
      type: "started";
      room: string;
      mode: "device";
      startedAt: string;
    }
  | { type: "media"; media: CallState["media"]; error?: string | null; room?: string }
  | {
      type: "status";
      live: boolean;
      participants: number | null;
    }
  | { type: "transcript"; line: TranscriptLine }
  | { type: "latency"; sample: LatencySample }
  | { type: "voice-health"; health: VoiceHealth }
  | { type: "agent-state"; state: AgentVoiceState | null }
  | { type: "tool"; tool: ToolStatus }
  | { type: "language"; language: TurnLanguage }
  | { type: "playback"; playback: "playing" | "blocked" }
  | { type: "audio-in" }
  | { type: "output"; output: NonNullable<CallState["output"]> }
  | { type: "silent-reply"; text: string; at: number; fallback: boolean }
  | { type: "stt-note"; kind: "empty" | "noise" | "retry"; text: string; at: number }
  | { type: "end" }
  | { type: "ended" }
  | { type: "fail"; error: string }
  | { type: "reset" };

const MAX_TRANSCRIPT = 200;
const REPEAT_LINE_MS = 5000;
const MAX_LATENCY = 50;

export function callReducer(state: CallState, ev: CallEvent): CallState {
  switch (ev.type) {
    case "start":
      if (state.phase !== "idle" && state.phase !== "ended" && state.phase !== "failed") return state;
      return { ...IDLE_CALL, phase: "starting", agentId: ev.agentId, sessionKey: ev.sessionKey ?? null };
    case "started":
      if (state.phase !== "starting") return state;
      return {
        ...state,
        phase: "connecting",
        room: ev.room,
        mode: ev.mode,
        startedAt: ev.startedAt,
      };
    case "media": {
      if (state.phase === "idle" || state.phase === "ended" || state.phase === "failed") return state;
      const next = { ...state, media: ev.media, mediaError: ev.error ?? null, room: ev.room ?? state.room };
      // Our own audio is up: the call is active.
      if (ev.media === "connected" && next.phase === "connecting") next.phase = "active";
      return next;
    }
    case "status": {
      if (state.phase === "idle" || state.phase === "ended" || state.phase === "failed") return state;
      const next: CallState = {
        ...state,
        live: ev.live,
        participants: ev.participants,
      };
      if (ev.live && next.phase === "connecting") next.phase = "active";
      // The session went away after it was live, and we hold no audio: it ended remotely.
      if (!ev.live && state.live && state.media !== "connected" && next.phase === "active") next.phase = "ended";
      return next;
    }
    case "transcript": {
      if (state.phase === "idle") return state;
      // One utterance can reach the page twice: LiveKit's native transcription
      // and the agent's own "lk-chat-topic" line (or the agent publishing its
      // committed line again). Same speaker, same words, moments apart = one line.
      const twin = state.transcript.findIndex(
        (l, j) =>
          j >= state.transcript.length - 3 &&
          l.id !== ev.line.id &&
          l.who === ev.line.who &&
          l.text === ev.line.text &&
          Math.abs(ev.line.at - l.at) < REPEAT_LINE_MS,
      );
      if (twin >= 0) {
        if (state.transcript[twin].final || !ev.line.final) return state;
        return { ...state, transcript: state.transcript.map((l, j) => (j === twin ? { ...l, final: true } : l)) };
      }
      const i = state.transcript.findIndex((l) => l.id === ev.line.id);
      const transcript =
        i >= 0
          ? state.transcript.map((l, j) => (j === i ? ev.line : l))
          : [...state.transcript, ev.line].slice(-MAX_TRANSCRIPT);
      return { ...state, transcript };
    }
    case "latency":
      if (state.phase === "idle") return state;
      return { ...state, latency: [...state.latency, ev.sample].slice(-MAX_LATENCY) };
    case "voice-health":
      if (state.phase !== "connecting" && state.phase !== "active") return state;
      return { ...state, voiceHealth: ev.health, underrunsTotal: state.underrunsTotal + ev.health.underruns };
    case "agent-state":
      if (state.phase !== "connecting" && state.phase !== "active") return state;
      // A new turn starts when the agent goes back to listening: the last turn's tool badge is done.
      return { ...state, agentState: ev.state, tool: ev.state === "listening" ? null : state.tool };
    case "tool":
      if (state.phase !== "connecting" && state.phase !== "active") return state;
      return { ...state, tool: ev.tool };
    case "language":
      if (state.phase !== "connecting" && state.phase !== "active") return state;
      return { ...state, language: ev.language };
    case "playback":
      if (state.phase !== "connecting" && state.phase !== "active") return state;
      return { ...state, playback: ev.playback };
    case "audio-in":
      if (state.phase !== "connecting" && state.phase !== "active") return state;
      // Real audio again: the fault notice is history.
      return { ...state, audioIn: true, ttsFault: null };
    case "output":
      if (state.phase !== "connecting" && state.phase !== "active") return state;
      return { ...state, output: ev.output };
    case "silent-reply":
      if (state.phase !== "connecting" && state.phase !== "active") return state;
      return { ...state, silentReplies: state.silentReplies + 1, ttsFault: { at: ev.at, text: ev.text, fallback: ev.fallback } };
    case "stt-note":
      if (state.phase !== "connecting" && state.phase !== "active") return state;
      return { ...state, sttNotes: state.sttNotes + 1, sttNote: { at: ev.at, kind: ev.kind, text: ev.text } };
    case "end":
      if (state.phase === "idle" || state.phase === "ended" || state.phase === "failed") return state;
      return { ...state, phase: "ending", agentState: null, tool: null, playback: null };
    case "ended":
      if (state.phase === "idle") return state;
      return { ...state, phase: "ended", live: false, media: "none", agentState: null, tool: null, playback: null };
    case "fail":
      return { ...state, phase: "failed", error: ev.error, media: state.media === "connected" ? "none" : state.media, agentState: null, tool: null, playback: null };
    case "reset":
      return IDLE_CALL;
  }
}

export function callInProgress(c: CallState): boolean {
  return c.phase === "starting" || c.phase === "connecting" || c.phase === "active" || c.phase === "ending";
}

/** Median of one latency field over the samples (null when none). */
export function latencyP50(samples: LatencySample[], key: "totalMs" | "sttToLlmMs" | "llmToTtsMs" = "totalMs"): number | null {
  const xs = samples
    .map((s) => s[key])
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v))
    .sort((a, b) => a - b);
  if (!xs.length) return null;
  const mid = Math.floor(xs.length / 2);
  return Math.round(xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2);
}

// ── Voice intents (wake word, call buttons elsewhere in the app) ────────────

export const VOICE_INTENT_KEY = "infinibot.voice.intent";
export const VOICE_INTENT_EVENT = "infinibot:voice-intent";

export type VoiceIntent = { kind: "call"; agentId?: string; sessionKey?: string; source: string; at: number };

/**
 * Everything that used to open local voice (wake word, voice buttons) routes
 * here: remember a one-shot "call" intent and navigate to /voice. The console
 * consumes it and starts the call.
 */
export function requestVoiceCall(
  opts: { agentId?: string; sessionKey?: string; source: string },
  storage: Pick<Storage, "setItem"> | null = safeSession(),
): VoiceIntent {
  const intent: VoiceIntent = { kind: "call", agentId: opts.agentId, source: opts.source, at: Date.now() };
  if (opts.sessionKey) intent.sessionKey = opts.sessionKey;
  try {
    storage?.setItem(VOICE_INTENT_KEY, JSON.stringify(intent));
  } catch {
    /* private mode */
  }
  return intent;
}

/** One-shot read (stale after 60 s, so a reload later doesn't dial). */
export function takeVoiceIntent(storage: Pick<Storage, "getItem" | "removeItem"> | null = safeSession(), now = Date.now()): VoiceIntent | null {
  try {
    const raw = storage?.getItem(VOICE_INTENT_KEY);
    if (!raw) return null;
    storage?.removeItem(VOICE_INTENT_KEY);
    const v = JSON.parse(raw) as VoiceIntent;
    if (v?.kind !== "call" || typeof v.at !== "number" || now - v.at > 60_000) return null;
    return v;
  } catch {
    return null;
  }
}

function safeSession(): Storage | null {
  try {
    return typeof sessionStorage !== "undefined" ? sessionStorage : null;
  } catch {
    return null;
  }
}

/** Window event any voice button dispatches; app-render starts the call. */
export const VOICE_CALL_REQUEST_EVENT = "infinibot:voice-call";

/** `sessionKey` binds the call to the chat it was started from (agentId is derived from it when absent). */
export type VoiceCallRequest = { agentId?: string; sessionKey?: string; source: string; stay?: boolean };

/**
 * A voice button anywhere in the app (Grid mic, a panel's phone button, the
 * Grid voice panel): start a voice call — with `stay`, on the current page.
 */
export function startVoiceCall(req: VoiceCallRequest): void {
  try {
    window.dispatchEvent(new CustomEvent<VoiceCallRequest>(VOICE_CALL_REQUEST_EVENT, { detail: { stay: true, ...req } }));
  } catch {
    /* no window (tests) */
  }
}
