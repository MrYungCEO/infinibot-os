/**
 * The Whisper model InfiniBot asks a local Speaches server for when nothing
 * more specific is configured (notes, captions, video analysis, voice STT).
 *
 * Speech-to-text runs on the CPU so the GPU stays free for the LLM. The
 * default is the fastest model that still transcribes cleanly on a CPU at
 * int8 (benchmarked 2026-11-04 on an i9-14900K against large-v3-turbo,
 * distil-large-v3/v3.5, medium and small). Set SPEACHES_STT_MODEL to use a
 * different model, e.g. "deepdml/faster-whisper-large-v3-turbo-ct2" on a GPU.
 */
export const DEFAULT_SPEACHES_STT_MODEL = "Systran/faster-whisper-small";

export function speachesSttModel(env: NodeJS.ProcessEnv = process.env): string {
  return env.SPEACHES_STT_MODEL?.trim() || DEFAULT_SPEACHES_STT_MODEL;
}

/**
 * Optional spoken-language hint for Speaches (ISO code such as "en"), from
 * SPEACHES_STT_LANGUAGE. Unset by default so any language works; setting it
 * skips Whisper's language detection, which costs ~1 s per clip on a CPU.
 */
export function speachesSttLanguage(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.SPEACHES_STT_LANGUAGE?.trim() || undefined;
}
