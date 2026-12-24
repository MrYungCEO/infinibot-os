/**
 * Deepgram Aura-2 TTS — POST /v1/speak?model=aura-2-<voice>-<lang>. The voice id
 * IS the model name in Aura (docs: developers.deepgram.com/docs/tts-models), so
 * one Deepgram key serves both speech-to-text (Nova) and voices.
 */

import { Readable } from "node:stream";

import type { TtsProvider, TtsSynthesizeOptions } from "../types.js";

const DEEPGRAM_SPEAK = "https://api.deepgram.com/v1/speak";
export const DEEPGRAM_DEFAULT_VOICE = "aura-2-thalia-en";

/** Accept "thalia" or a full "aura-2-thalia-en" id. */
export function deepgramModelFor(voice: string | undefined): string {
  const v = (voice || DEEPGRAM_DEFAULT_VOICE).trim();
  if (/^aura(-2)?-[a-z]+-[a-z]{2}$/.test(v)) return v;
  if (/^[a-z]+$/.test(v)) return `aura-2-${v}-en`;
  return DEEPGRAM_DEFAULT_VOICE;
}

export function createDeepgramTts(opts: { apiKey: string; voice?: string }): TtsProvider {
  return {
    name: "deepgram",
    mimeFor() {
      return "audio/mpeg";
    },
    async synthesize(text: string, synth?: TtsSynthesizeOptions): Promise<Readable> {
      const model = deepgramModelFor(synth?.voice || opts.voice);
      const res = await fetch(`${DEEPGRAM_SPEAK}?model=${encodeURIComponent(model)}&encoding=mp3`, {
        method: "POST",
        headers: { Authorization: `Token ${opts.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (!res.ok || !res.body) {
        const errText = await res.text().catch(() => "");
        throw new Error(`deepgram TTS ${res.status}: ${errText.slice(0, 300)}`);
      }
      return Readable.fromWeb(res.body as any);
    },
  };
}
