import { describe, expect, it } from "vitest";

import {
  AUDIO_KEYS,
  isRoboticVoice,
  loadFallbackVoiceURI,
  pickFallbackVoice,
  saveFallbackVoiceURI,
  type VoiceLike,
} from "./audio-output.js";

const voice = (name: string, voiceURI: string, lang = "en-US", isDefault = false): VoiceLike => ({ name, voiceURI, lang, default: isDefault });

// What Chrome lists on a stock Linux desktop: speech-dispatcher's espeak voices, default first.
const ESPEAK = voice("English (America)+espeak-ng", "espeak-ng English (America)", "en-US", true);
const ESPEAK_UK = voice("espeak-ng English (Great Britain)", "espeak-ng-en-gb", "en-GB");
const GOOGLE = voice("Google US English", "Google US English", "en-US");
const EDGE = voice("Microsoft Aria Online (Natural) - English (United States)", "Microsoft Aria Online (Natural) - English (United States)", "en-US");
const PLAIN = voice("Samantha", "com.apple.voice.compact.en-US.Samantha", "en-US");

function memoryStore() {
  const m = new Map<string, string>();
  return {
    m,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

describe("fallback voice pick (never a robotic default)", () => {
  it("flags espeak-style voices as robotic, natural ones not", () => {
    expect(isRoboticVoice(ESPEAK)).toBe(true);
    expect(isRoboticVoice(ESPEAK_UK)).toBe(true);
    expect(isRoboticVoice(voice("English (America)", "speech-dispatcher:en-us"))).toBe(true);
    expect(isRoboticVoice(GOOGLE)).toBe(false);
    expect(isRoboticVoice(EDGE)).toBe(false);
    expect(isRoboticVoice(PLAIN)).toBe(false);
  });

  it("the voice saved on this device wins over everything else", () => {
    expect(pickFallbackVoice([ESPEAK, GOOGLE, EDGE, PLAIN], PLAIN.voiceURI, "en-US")).toBe(PLAIN);
    // Even a robotic one — the user chose it by hand.
    expect(pickFallbackVoice([ESPEAK, GOOGLE, EDGE], ESPEAK.voiceURI, "en-US")).toBe(ESPEAK);
  });

  it("no saved voice → a natural (neural / cloud) voice, not the browser default", () => {
    expect(pickFallbackVoice([ESPEAK, PLAIN, EDGE], "", "en-US")).toBe(EDGE);
    expect(pickFallbackVoice([ESPEAK, GOOGLE], "", "en-US")).toBe(GOOGLE);
    expect(pickFallbackVoice([ESPEAK, PLAIN], "", "en-US")).toBe(PLAIN);
  });

  it("a saved voice that is no longer installed falls back to a natural one", () => {
    expect(pickFallbackVoice([ESPEAK, GOOGLE], "gone-voice", "en-US")).toBe(GOOGLE);
  });

  it("a robotic browser voice is never the default while natural voices exist", () => {
    for (const lang of ["en-US", "en-GB", "de-DE", null]) {
      const picked = pickFallbackVoice([ESPEAK, ESPEAK_UK, GOOGLE, EDGE], "", lang);
      expect(picked).not.toBeNull();
      expect(isRoboticVoice(picked!)).toBe(false);
    }
  });

  it("only robotic voices and nothing picked → null (stay silent, the UI shows the hint)", () => {
    expect(pickFallbackVoice([ESPEAK, ESPEAK_UK], "", "en-US")).toBeNull();
    expect(pickFallbackVoice([], "", "en-US")).toBeNull();
  });

  it("remembers the picked voice per browser; '' clears it back to auto", () => {
    const store = memoryStore();
    expect(loadFallbackVoiceURI(store)).toBe("");
    saveFallbackVoiceURI(EDGE.voiceURI, store);
    expect(store.m.get(AUDIO_KEYS.fallbackVoiceURI)).toBe(EDGE.voiceURI);
    expect(loadFallbackVoiceURI(store)).toBe(EDGE.voiceURI);
    saveFallbackVoiceURI("", store);
    expect(loadFallbackVoiceURI(store)).toBe("");
    expect(loadFallbackVoiceURI(null)).toBe("");
  });
});
