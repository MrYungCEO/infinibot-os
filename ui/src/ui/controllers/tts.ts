/**
 * TTS Controller — speak agent replies through this gateway's
 * /api/voice/tts, on whatever Setup › Voice picked (a local engine or the
 * user's own provider key). When speech isn't set up, speaking fails with a
 * TtsUnavailableError whose message says what to do.
 *
 * Sessions are keyed by an opaque key (default: messageId) so multiple
 * panels in the same tab can play concurrently and each can be paused/
 * resumed independently.
 */

import { gatewayHttpBase } from "../gateway-http-auth";
import {
  loadSpeechPrefs,
  saveSpeechPrefs,
  speechChunks,
  LOCAL_SPEECH_CATALOG,
  speechText,
  type SpeechCatalog,
  type SpeechPrefs,
} from "../components/chat-speech-state";

/** The TTS picks (shared with the chat sidebar). */
export type TTSSettings = Pick<SpeechPrefs, "ttsProvider" | "ttsModel" | "ttsVoice">;

export type TTSState = 'loading' | 'playing' | 'paused' | 'stopped';

/** Why speaking isn't possible right now; `reason` drives the UI hint. */
export class TtsUnavailableError extends Error {
  constructor(
    message: string,
    readonly reason: "setup" | "pick-voice" | "error",
  ) {
    super(message);
    this.name = "TtsUnavailableError";
  }
}

type Catalog = SpeechCatalog;

interface PlaybackSession {
  key: string;
  audio: HTMLAudioElement | null;
  audioUrl: string | null;
  state: TTSState;
}

const sessions = new Map<string, PlaybackSession>();

type PlaybackCallback = (key: string | null, state: TTSState) => void;
const playbackCallbacks: Set<PlaybackCallback> = new Set();

/** Window event other surfaces (the Infini face) follow: `{ playing }` = any reply is being spoken. */
export const TTS_PLAYBACK_EVENT = "infinibot:tts-playback";

function notifyPlaybackChange(key: string | null, state: TTSState) {
  playbackCallbacks.forEach(cb => cb(key, state));
  try {
    if (typeof window !== "undefined")
      window.dispatchEvent(new CustomEvent(TTS_PLAYBACK_EVENT, { detail: { key, state, playing: isTTSPlaying() } }));
  } catch {
    /* non-DOM test env */
  }
}

function setState(session: PlaybackSession, state: TTSState) {
  session.state = state;
  notifyPlaybackChange(session.key, state);
}

function disposeAudio(session: PlaybackSession) {
  if (session.audio) {
    session.audio.onended = null;
    session.audio.onerror = null;
    try { session.audio.pause(); } catch {}
    session.audio.src = '';
    session.audio = null;
  }
  if (session.audioUrl) {
    try { URL.revokeObjectURL(session.audioUrl); } catch {}
    session.audioUrl = null;
  }
}

// --- settings (the shared speech prefs) -----------------------------------------

export function loadTTSSettings(): TTSSettings {
  return getTTSSettings();
}

export function getTTSSettings(): TTSSettings {
  const p = loadSpeechPrefs(globalThis.localStorage);
  return { ttsProvider: p.ttsProvider, ttsModel: p.ttsModel, ttsVoice: p.ttsVoice };
}

export function saveTTSSettings(settings: Partial<TTSSettings>): TTSSettings {
  const p = { ...loadSpeechPrefs(globalThis.localStorage), ...settings };
  saveSpeechPrefs(globalThis.localStorage, p);
  return { ttsProvider: p.ttsProvider, ttsModel: p.ttsModel, ttsVoice: p.ttsVoice };
}

/** The gateway's speech catalog (one configured voice). */
export async function getTTSCatalog(_force = false): Promise<Catalog> {
  return LOCAL_SPEECH_CATALOG;
}

export function onPlaybackChange(callback: PlaybackCallback): () => void {
  playbackCallbacks.add(callback);
  return () => { playbackCallbacks.delete(callback); };
}

// --- playback --------------------------------------------------------------------

/**
 * Stop a session (or all sessions if no key given). Stopped sessions are
 * disposed — a subsequent speakText with the same key starts fresh.
 */
export function stopTTS(key?: string) {
  if (key) {
    const session = sessions.get(key);
    if (!session) return;
    disposeAudio(session);
    sessions.delete(key);
    notifyPlaybackChange(key, 'stopped');
    return;
  }
  for (const [k, session] of sessions) {
    disposeAudio(session);
    notifyPlaybackChange(k, 'stopped');
  }
  sessions.clear();
}

/** Pause a session without disposing it. Use resumeTTS to continue. */
export function pauseTTS(key?: string) {
  const pause = (session: PlaybackSession) => {
    if (session.state !== 'playing' || !session.audio) return;
    try { session.audio.pause(); } catch {}
    setState(session, 'paused');
  };
  if (key) {
    const session = sessions.get(key);
    if (session) pause(session);
    return;
  }
  for (const session of sessions.values()) pause(session);
}

/** Resume a paused session. */
export async function resumeTTS(key: string): Promise<void> {
  const session = sessions.get(key);
  if (!session || session.state !== 'paused' || !session.audio) return;
  try {
    await session.audio.play();
    setState(session, 'playing');
  } catch (err) {
    console.warn('[TTS] Resume failed:', err);
  }
}

/**
 * Play one chunk. `onStart` fires once the browser actually starts playing;
 * the promise settles when the chunk ends.
 */
function playChunk(session: PlaybackSession, clip: Blob, onStart: () => void): Promise<void> {
  disposeAudio(session);
  session.audioUrl = URL.createObjectURL(clip);
  const audio = new Audio(session.audioUrl);
  session.audio = audio;
  return new Promise((resolve, reject) => {
    audio.onended = () => resolve();
    audio.onerror = () => reject(new Error('This browser could not play the audio.'));
    audio.play().then(() => {
      if (sessions.get(session.key) === session) setState(session, 'playing');
      onStart();
    }, reject);
  });
}

/**
 * Speak text through the gateway. Resolves once playback has started (so
 * callers can offer pause right away) and rejects if it can't start; the
 * rest of a long reply keeps playing in the background. The session key
 * defaults to messageId — pass the same key later to pause/resume/stop.
 * Calling speakText with a key that already has a session replaces it.
 */
export function speakText(text: string, messageId?: string): Promise<void> {
  const key = messageId || 'default';

  const prior = sessions.get(key);
  if (prior) {
    disposeAudio(prior);
    sessions.delete(key);
  }

  const clean = speechText(text);
  if (!clean.trim()) return Promise.reject(new Error('No text to speak'));

  const session: PlaybackSession = { key, audio: null, audioUrl: null, state: 'loading' };
  sessions.set(key, session);
  notifyPlaybackChange(key, 'loading');
  const live = () => sessions.get(key) === session;
  const finish = () => {
    if (!live()) return;
    disposeAudio(session);
    sessions.delete(key);
    notifyPlaybackChange(key, 'stopped');
  };

  let started = false;
  let startResolve!: () => void;
  let startReject!: (e: unknown) => void;
  const startedP = new Promise<void>((res, rej) => { startResolve = res; startReject = rej; });
  const onStart = () => {
    if (started) return;
    started = true;
    startResolve();
  };

  void (async () => {
    // One sentence-sized piece synthesized ahead of playback so long replies don't pause.
    const synth = async (chunk: string): Promise<Blob> => {
      const res = await fetch(`${gatewayHttpBase()}/api/voice/tts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ input: chunk, response_format: "mp3" }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        const msg = data?.error ?? `HTTP ${res.status}`;
        throw new TtsUnavailableError(`Text-to-speech: ${msg}`, res.status === 503 || /not (set up|configured)|api key/i.test(msg) ? "setup" : "error");
      }
      return res.blob();
    };
    const chunks = speechChunks(clean, LOCAL_SPEECH_CATALOG.limits.ttsMaxChars);
    let next: Promise<Blob> | null = synth(chunks[0]);
    for (let i = 0; i < chunks.length && next; i++) {
      const clip: Blob = await next;
      if (!live()) return;
      next = i + 1 < chunks.length ? synth(chunks[i + 1]) : null;
      next?.catch(() => undefined);
      await playChunk(session, clip, onStart);
      if (!live()) return;
    }
  })()
    .then(() => {
      finish();
      onStart();
    })
    .catch((e) => {
      finish();
      const err = e;
      if (started) console.warn('[TTS] read-aloud stopped:', err);
      else {
        started = true;
        startReject(err);
      }
    });

  return startedP;
}

/**
 * Cycle through play → pause → resume for a message key. If nothing is
 * playing under that key, starts a new speak.
 */
export async function toggleTTS(text: string, messageId: string): Promise<void> {
  const session = sessions.get(messageId);
  if (session?.state === 'playing') {
    pauseTTS(messageId);
    return;
  }
  if (session?.state === 'paused') {
    await resumeTTS(messageId);
    return;
  }
  await speakText(text, messageId);
}

export function getMessageState(messageId: string): TTSState {
  return sessions.get(messageId)?.state ?? 'stopped';
}

export function isMessagePlaying(messageId: string): boolean {
  return sessions.get(messageId)?.state === 'playing';
}

export function isMessagePaused(messageId: string): boolean {
  return sessions.get(messageId)?.state === 'paused';
}

export function isTTSPlaying(): boolean {
  for (const session of sessions.values()) {
    if (session.state === 'playing') return true;
  }
  return false;
}
