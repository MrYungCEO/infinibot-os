/**
 * Speech-to-text preferences — one set for every mic button on this device
 * (localStorage, so each browser/phone keeps its own engine + model size).
 */
import type { SttEnginePref, WhisperSizePref } from "./stt-engines.js";

export const STT_PREFS_KEY = "infinibot.stt.prefs";
export const STT_PREFS_EVENT = "infinibot:stt-prefs";

export interface SttPrefs {
  engine: SttEnginePref;
  modelSize: WhisperSizePref;
  /** BCP-47 hint for Whisper/Web Speech; "" = detect. */
  language: string;
}

export const DEFAULT_STT_PREFS: SttPrefs = { engine: "auto", modelSize: "auto", language: "" };

type StorageLike = Pick<Storage, "getItem" | "setItem">;

const ENGINES = new Set(["auto", "whisper-local", "browser", "gateway"]);
const SIZES = new Set(["auto", "tiny", "base"]);

export function normalizeSttPrefs(raw: unknown): SttPrefs {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    engine: ENGINES.has(String(o.engine)) ? (o.engine as SttEnginePref) : DEFAULT_STT_PREFS.engine,
    modelSize: SIZES.has(String(o.modelSize)) ? (o.modelSize as WhisperSizePref) : DEFAULT_STT_PREFS.modelSize,
    language: typeof o.language === "string" && /^[a-zA-Z-]{0,12}$/.test(o.language) ? o.language : "",
  };
}

export function loadSttPrefs(storage: StorageLike | null | undefined = globalThis.localStorage): SttPrefs {
  try {
    const raw = storage?.getItem(STT_PREFS_KEY);
    return raw ? normalizeSttPrefs(JSON.parse(raw)) : { ...DEFAULT_STT_PREFS };
  } catch {
    return { ...DEFAULT_STT_PREFS };
  }
}

export function saveSttPrefs(p: SttPrefs, storage: StorageLike | null | undefined = globalThis.localStorage): void {
  try {
    storage?.setItem(STT_PREFS_KEY, JSON.stringify(normalizeSttPrefs(p)));
  } catch {
    /* private mode / quota: keep in memory only */
  }
  try {
    globalThis.dispatchEvent?.(new CustomEvent(STT_PREFS_EVENT, { detail: normalizeSttPrefs(p) }));
  } catch {
    /* no window (tests) */
  }
}
