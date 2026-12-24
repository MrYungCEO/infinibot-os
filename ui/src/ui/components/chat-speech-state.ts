/**
 * Pure state for the chat sidebar's speech (read-aloud + talk): gating,
 * persisted picks and the text that gets spoken. Speech runs through this
 * gateway (/api/voice/tts and /api/voice/stt) on whatever Setup › Voice chose:
 * local engines or the user's own provider keys.
 */

export type SpeechOption = { id: string; name: string; note?: string };

export type SpeechCatalog = {
  tts: Array<{ id: string; label: string; local: boolean; models: SpeechOption[]; voices: SpeechOption[] }>;
  ttsUnavailable: Array<{ id: string; label: string; reason: string }>;
  stt: Array<{ id: string; label: string; models: SpeechOption[] }>;
  limits: { ttsMaxChars: number; sttMaxSeconds: number };
};

/**
 * What the sidebar shows:
 *   hidden     — not loaded yet (nothing rendered)
 *   ready      — controls live
 */
export type SpeechGate = { kind: "hidden" } | { kind: "ready"; catalog: SpeechCatalog };

export function speechGate(input: { loaded: boolean; catalog: SpeechCatalog | null }): SpeechGate {
  if (!input.loaded || !input.catalog) return { kind: "hidden" };
  return { kind: "ready", catalog: input.catalog };
}

// --- persisted picks -------------------------------------------------------------

export const SPEECH_PREFS_KEY = "infinibot.chatSpeech.prefs";

export type SpeechPrefs = {
  /** Read assistant replies aloud as they arrive. */
  readAloud: boolean;
  ttsProvider: string | null;
  ttsModel: string | null;
  ttsVoice: string | null;
  sttProvider: string | null;
  sttModel: string | null;
  /** Send the transcript as soon as it lands (else it waits in the composer). */
  autoSend: boolean;
  /**
   * Composer "Transcribe" toggle. Off = the mic never records or sends audio.
   * Off when nothing was saved; a saved value always wins.
   */
  transcribe: boolean;
};

export const EMPTY_PREFS: SpeechPrefs = {
  readAloud: false,
  ttsProvider: null,
  ttsModel: null,
  ttsVoice: null,
  sttProvider: null,
  sttModel: null,
  autoSend: false,
  transcribe: false,
};

type StorageLike = Pick<Storage, "getItem" | "setItem">;
const s = (v: unknown) => (typeof v === "string" && v ? v : null);

export function loadSpeechPrefs(storage: StorageLike | null | undefined): SpeechPrefs {
  try {
    const raw = JSON.parse(storage?.getItem(SPEECH_PREFS_KEY) ?? "null") as Record<string, unknown> | null;
    if (!raw || typeof raw !== "object") return { ...EMPTY_PREFS };
    return {
      readAloud: raw.readAloud === true,
      ttsProvider: s(raw.ttsProvider),
      ttsModel: s(raw.ttsModel),
      ttsVoice: s(raw.ttsVoice),
      sttProvider: s(raw.sttProvider),
      sttModel: s(raw.sttModel),
      autoSend: raw.autoSend === true,
      transcribe: raw.transcribe === true,
    };
  } catch {
    return { ...EMPTY_PREFS };
  }
}

/** Window event: speech prefs changed in one composer — others re-read them. */
export const SPEECH_PREFS_EVENT = "infinibot:chat-speech-prefs";

export function saveSpeechPrefs(storage: StorageLike | null | undefined, p: SpeechPrefs): void {
  try {
    storage?.setItem(SPEECH_PREFS_KEY, JSON.stringify(p));
  } catch {
    /* storage blocked */
  }
}

/**
 * Keep only picks that still exist in the catalog (a removed voice must not
 * linger). Nothing is filled in: an unset pick stays unset
 * until the user chooses.
 */
export function reconcilePrefs(p: SpeechPrefs, c: SpeechCatalog): SpeechPrefs {
  const out = { ...p };
  const tts = c.tts.find((t) => t.id === p.ttsProvider);
  if (!tts) {
    out.ttsProvider = null;
    out.ttsModel = null;
    out.ttsVoice = null;
  } else {
    if (out.ttsModel && !tts.models.some((m) => m.id === out.ttsModel)) out.ttsModel = null;
    if (out.ttsVoice && !tts.voices.some((v) => v.id === out.ttsVoice)) out.ttsVoice = null;
  }
  const stt = c.stt.find((t) => t.id === p.sttProvider);
  if (!stt) {
    out.sttProvider = null;
    out.sttModel = null;
  } else if (out.sttModel && !stt.models.some((m) => m.id === out.sttModel)) out.sttModel = null;
  if (!out.ttsVoice) out.readAloud = false;
  return out;
}

/** A TTS request needs a provider + voice (+ a model when the provider lists models). */
export function ttsReady(p: SpeechPrefs, c: SpeechCatalog | null): boolean {
  if (!c || !p.ttsProvider || !p.ttsVoice) return false;
  const t = c.tts.find((x) => x.id === p.ttsProvider);
  if (!t || !t.voices.some((v) => v.id === p.ttsVoice)) return false;
  return !t.models.length || Boolean(p.ttsModel && t.models.some((m) => m.id === p.ttsModel));
}

export function sttReady(p: SpeechPrefs, c: SpeechCatalog | null): boolean {
  if (!c || !p.sttProvider || !p.sttModel) return false;
  return Boolean(c.stt.find((x) => x.id === p.sttProvider)?.models.some((m) => m.id === p.sttModel));
}

// --- what gets spoken ------------------------------------------------------------

/** Markdown → speakable plain text: code blocks, URLs, tables and markup dropped. */
export function speechText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/^\s*\|.*\|\s*$/gm, " ")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/[*_~]{1,3}([^*_~]+)[*_~]{1,3}/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

/** Split into ≤ max-char pieces at sentence / line boundaries (each piece is one request). */
export function speechChunks(text: string, max: number): string[] {
  const clean = text.trim();
  if (!clean || !(max > 0)) return [];
  if (clean.length <= max) return [clean];
  const sentences = clean.match(/[^.!?\n]+[.!?]*[\s\n]*|\n+/g) ?? [clean];
  const out: string[] = [];
  let cur = "";
  for (const raw of sentences) {
    let s = raw;
    while (s.length > max) {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
      const cut = s.lastIndexOf(" ", max) > max / 2 ? s.lastIndexOf(" ", max) : max;
      out.push(s.slice(0, cut).trim());
      s = s.slice(cut);
    }
    if ((cur + s).length > max) {
      if (cur.trim()) out.push(cur.trim());
      cur = s;
    } else cur += s;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.filter(Boolean);
}

/**
 * The gateway's speech catalog: one configured voice and one speech-to-text,
 * whichever engines Setup › Voice picked (local or a provider key).
 */
export const LOCAL_SPEECH_CATALOG: SpeechCatalog = {
  tts: [
    {
      id: "local",
      label: "InfiniBot voice",
      local: true,
      models: [],
      voices: [{ id: "configured", name: "Configured voice", note: "Setup › Voice" }],
    },
  ],
  ttsUnavailable: [],
  stt: [{ id: "local", label: "InfiniBot speech-to-text", models: [{ id: "whisper", name: "Configured speech-to-text" }] }],
  limits: { ttsMaxChars: 1500, sttMaxSeconds: 300 },
};
