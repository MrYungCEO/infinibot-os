/**
 * The one voice call of this browser tab. Module-level so a call survives
 * navigation: the Voice page console subscribes while mounted, the app shell
 * shows a "call live" pill elsewhere, and wake words start calls from any tab.
 *
 * Calls run on InfiniBot's own voice (local-call-session.ts: VAD → speech-to-
 * text → voice turn → text-to-speech through this gateway). Which engines do
 * the speech steps (on this machine or a provider key set in Setup › Voice) is
 * the gateway's choice; the browser side is the same either way.
 */

import { SILENT_ROOM, type RoomLevels } from "./call-types.js";
import { resolveCallTarget } from "./call-target.js";
import { LocalVoiceCallSession, browserLocalCallDeps, type VoiceDiagnostics } from "./local-call-session.js";
import { IDLE_CALL, callInProgress, type CallState } from "./console-state.js";

type Listener = (state: CallState) => void;

const listeners = new Set<Listener>();
let current: CallState = IDLE_CALL;
let session: LocalVoiceCallSession | null = null;

/** Window event with the tab's call phase (chat call buttons follow it). */
export const VOICE_CALL_STATE_EVENT = "infinibot:voice-call-state";

function emit(state: CallState): void {
  current = state;
  for (const l of listeners) l(state);
  try {
    window.dispatchEvent(
      new CustomEvent(VOICE_CALL_STATE_EVENT, {
        detail: {
          phase: state.phase,
          agentId: state.agentId,
          sessionKey: state.sessionKey,
          error: state.error,
        },
      }),
    );
  } catch {
    /* non-browser */
  }
}

function ensureSession(): LocalVoiceCallSession {
  session ??= new LocalVoiceCallSession(browserLocalCallDeps(emit));
  return session;
}

export const voiceCall = {
  get state(): CallState {
    return current;
  },
  subscribe(l: Listener): () => void {
    listeners.add(l);
    l(current);
    return () => listeners.delete(l);
  },
  /** `opts.sessionKey` binds the call to a chat session (its turns + transcript land there). */
  begin(agentId: string, opts: { sessionKey?: string | null; useCliRoute?: boolean } = {}): Promise<void> {
    return ensureSession().begin(agentId, opts);
  },
  /** Fetch the voice-activity detector before the Connect tap (the Voice page does this on open). */
  preload(): void {
    void import("@ricky0123/vad-web").catch(() => undefined);
  },
  /** Call synchronously in the Connect tap, before begin(): lets the browser play the agent. */
  primeAudio(): void {
    void ensureSession().startAudio();
  },
  /** "Tap to enable audio" — call synchronously in that tap. */
  enableAudio(): Promise<void> {
    return session?.startAudio() ?? Promise.resolve();
  },
  end(): Promise<void> {
    return session?.end() ?? Promise.resolve();
  },
  setMuted(muted: boolean): Promise<void> {
    return session?.setMuted(muted) ?? Promise.resolve();
  },
  /** Speaker ("" = system default) + volume (0..1) for the agent's voice, applied live. */
  setOutput(deviceId: string, volume: number): Promise<void> {
    return session?.setOutput(deviceId, volume) ?? Promise.resolve();
  },
  setMicDevice(deviceId: string): Promise<void> {
    return session?.setMicDevice(deviceId) ?? Promise.resolve();
  },
  /** The call's current step + what the mic is delivering (null before the first call). */
  diagnostics(): VoiceDiagnostics | null {
    return session?.diagnostics() ?? null;
  },
  /** Live mic / agent audio levels (silent when no call audio is joined). */
  levels(): RoomLevels {
    return session?.levels() ?? SILENT_ROOM;
  },
  reset(): void {
    session?.reset();
  },
  inProgress(): boolean {
    return callInProgress(current);
  },
};

/** Wake words / voice buttons: start a call now ("calling") or say one is already running. */
export function startVoiceCallFromIntent(agentId?: string, sessionKey?: string): "calling" | "in-call" {
  if (voiceCall.inProgress()) return "in-call";
  const target = resolveCallTarget({ agentId, sessionKey });
  void voiceCall.begin(target.agentId, { sessionKey: target.sessionKey });
  return "calling";
}
