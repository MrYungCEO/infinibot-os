/**
 * Jet's voice vs the lesson video (jet-live-actions-1222). Jet never talks over
 * a playing lesson video: voice is OFF while any lesson video plays, whatever
 * the saved "speak replies" preference. Turning it on by hand while the video
 * plays is respected for the rest of the session. Pure state + a tiny watcher.
 */

export const VIDEO_STATE_EVENT = "ib:lesson-video-state";

const playing = new Set<unknown>();
/** The user's explicit choice this session (null = never touched it). */
let choice: boolean | null = null;

function emit(): void {
  try {
    window.dispatchEvent(new CustomEvent(VIDEO_STATE_EVENT, { detail: { playing: playing.size > 0 } }));
  } catch {
    /* no window (tests) */
  }
}

/** A lesson video (or embedded player) started / stopped. `key` identifies it (the element). */
export function noteVideoState(key: unknown, isPlaying: boolean): void {
  const before = playing.size > 0;
  if (isPlaying) playing.add(key);
  else playing.delete(key);
  if (before !== playing.size > 0) emit();
}

export function lessonVideoPlaying(): boolean {
  return playing.size > 0;
}

export function setVoiceChoice(v: boolean | null): void {
  choice = v;
}

export function voiceChoice(): boolean | null {
  return choice;
}

/** Should Jet speak right now? The user's own choice wins; otherwise the saved preference, silenced while a video plays. */
export function effectiveVoice(pref: boolean, userChoice: boolean | null = choice, videoPlaying: boolean = lessonVideoPlaying()): boolean {
  if (userChoice !== null) return userChoice;
  return pref && !videoPlaying;
}

let watching = false;

/** Track every <video> on the page (light DOM; the Build Companion reports its own shadow-DOM video itself). */
export function installVideoWatch(doc: Document = document): void {
  if (watching) return;
  watching = true;
  const on = (isPlaying: boolean) => (e: Event) => {
    if (e.target instanceof HTMLVideoElement) noteVideoState(e.target, isPlaying && !e.target.paused && !e.target.ended);
  };
  doc.addEventListener("play", on(true), true);
  doc.addEventListener("playing", on(true), true);
  doc.addEventListener("pause", on(false), true);
  doc.addEventListener("ended", on(false), true);
  doc.addEventListener("emptied", on(false), true);
}

/** Test helper. */
export function resetVoiceState(): void {
  playing.clear();
  choice = null;
}
