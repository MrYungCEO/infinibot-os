/**
 * "Browser voice" as the default text-to-speech on THIS device: the
 * built-in speechSynthesis voices (free, instant, no key). When enabled, chat
 * read-aloud speaks locally instead of calling /api/voice/tts.
 */
export const BROWSER_TTS_KEY = "infinibot.tts.browser";

export interface BrowserTtsPref {
  enabled: boolean;
  /** SpeechSynthesisVoice.voiceURI, or null = the system default voice. */
  voice: string | null;
}

type StorageLike = Pick<Storage, "getItem" | "setItem">;

export function loadBrowserTts(storage: StorageLike | null | undefined = globalThis.localStorage): BrowserTtsPref {
  try {
    const raw = JSON.parse(storage?.getItem(BROWSER_TTS_KEY) ?? "null") as Partial<BrowserTtsPref> | null;
    return { enabled: raw?.enabled === true, voice: typeof raw?.voice === "string" ? raw.voice : null };
  } catch {
    return { enabled: false, voice: null };
  }
}

export function saveBrowserTts(p: BrowserTtsPref, storage: StorageLike | null | undefined = globalThis.localStorage): void {
  try {
    storage?.setItem(BROWSER_TTS_KEY, JSON.stringify({ enabled: p.enabled === true, voice: p.voice ?? null }));
  } catch {
    /* private mode */
  }
}

/** Speak with the device's own voice; resolves when done (or immediately if unsupported). */
export function speakInBrowser(text: string, voiceURI: string | null, signal?: { cancelled: boolean }): Promise<void> {
  const synth = globalThis.speechSynthesis;
  if (!synth || typeof SpeechSynthesisUtterance === "undefined") return Promise.reject(new Error("This browser has no built-in voices."));
  return new Promise((resolve, reject) => {
    const u = new SpeechSynthesisUtterance(text);
    const v = voiceURI ? synth.getVoices().find((x) => x.voiceURI === voiceURI) : undefined;
    if (v) u.voice = v;
    u.onend = () => resolve();
    u.onerror = (e) => ((e as SpeechSynthesisErrorEvent).error === "interrupted" || signal?.cancelled ? resolve() : reject(new Error("The browser voice failed.")));
    synth.speak(u);
  });
}
