/**
 * The browser's own speech service (Web Speech API). Instant and free, but the
 * browser vendor processes the audio — the UI says so wherever it is used.
 */

interface RecognitionResultList {
  length: number;
  [i: number]: { isFinal: boolean; 0: { transcript: string } };
}
interface Recognizer {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: { resultIndex: number; results: RecognitionResultList }) => void) | null;
  onerror: ((e: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type RecognizerCtor = new () => Recognizer;

export function speechRecognitionCtor(): RecognizerCtor | null {
  const w = globalThis as { SpeechRecognition?: RecognizerCtor; webkitSpeechRecognition?: RecognizerCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export interface BrowserListen {
  /** Stop listening; resolves with the final text ("" when nothing was heard). */
  stop(): Promise<string>;
  abort(): void;
  /** Last recognition error, e.g. "not-allowed", "network". */
  readonly error: string | null;
}

/** Start listening. onPartial gets the running transcript (finals + interim). */
export function listenWithBrowser(opts: { lang?: string; onPartial?: (text: string) => void; ctor?: RecognizerCtor | null }): BrowserListen | null {
  const Ctor = opts.ctor === undefined ? speechRecognitionCtor() : opts.ctor;
  if (!Ctor) return null;
  const rec = new Ctor();
  rec.lang = opts.lang || globalThis.navigator?.language || "en-US";
  rec.continuous = true;
  rec.interimResults = true;
  let finals = "";
  let interim = "";
  let error: string | null = null;
  let ended = false;
  let endWaiters: Array<() => void> = [];
  rec.onresult = (e) => {
    interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i]!;
      if (r.isFinal) finals = `${finals} ${r[0].transcript}`.trim();
      else interim = `${interim} ${r[0].transcript}`.trim();
    }
    opts.onPartial?.(`${finals} ${interim}`.trim());
  };
  rec.onerror = (e) => {
    error = e.error ?? "error";
  };
  rec.onend = () => {
    ended = true;
    for (const w of endWaiters.splice(0)) w();
  };
  try {
    rec.start();
  } catch {
    return null;
  }
  return {
    get error() {
      return error;
    },
    stop() {
      return new Promise<string>((resolve) => {
        const done = () => resolve(`${finals} ${interim}`.trim());
        if (ended) return done();
        endWaiters.push(done);
        try {
          rec.stop();
        } catch {
          /* already stopped */
        }
        // Some browsers never fire onend after stop(): don't hang the mic.
        setTimeout(() => {
          endWaiters = endWaiters.filter((w) => w !== done);
          done();
        }, 1500);
      });
    },
    abort() {
      try {
        rec.abort();
      } catch {
        /* noop */
      }
    },
  };
}
