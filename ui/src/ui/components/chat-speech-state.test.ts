import { describe, expect, it } from "vitest";

import {
  EMPTY_PREFS,
  LOCAL_SPEECH_CATALOG,
  SPEECH_PREFS_KEY,
  loadSpeechPrefs,
  reconcilePrefs,
  saveSpeechPrefs,
  speechChunks,
  speechGate,
  speechText,
  sttReady,
  ttsReady,
  type SpeechCatalog,
} from "./chat-speech-state";

// Test fixture only — a catalog with a model-listing provider.
const catalog = (over: Partial<SpeechCatalog> = {}): SpeechCatalog => ({
  tts: [
    {
      id: "elevenlabs",
      label: "ElevenLabs",
      local: false,
      models: [
        { id: "eleven_turbo_v2_5", name: "Turbo v2.5" },
        { id: "eleven_v3", name: "v3" },
      ],
      voices: [{ id: "v-1", name: "Rachel" }],
    },
    { id: "kokoro", label: "Kokoro", local: true, models: [], voices: [{ id: "af_x", name: "af_x" }] },
  ],
  ttsUnavailable: [],
  stt: [{ id: "groq", label: "Groq", models: [{ id: "whisper-large-v3-turbo", name: "whisper" }] }],
  limits: { ttsMaxChars: 2000, sttMaxSeconds: 300 },
  ...over,
});

function memStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
}

describe("speech gating", () => {
  it("hidden until loaded, then ready — no account, link or wallet", () => {
    expect(speechGate({ loaded: false, catalog: null }).kind).toBe("hidden");
    expect(speechGate({ loaded: true, catalog: LOCAL_SPEECH_CATALOG }).kind).toBe("ready");
  });
  it("the gateway catalog is usable on its own", () => {
    const p = reconcilePrefs(
      { ...EMPTY_PREFS, ttsProvider: "local", ttsVoice: "configured", sttProvider: "local", sttModel: "whisper" },
      LOCAL_SPEECH_CATALOG,
    );
    expect(ttsReady(p, LOCAL_SPEECH_CATALOG)).toBe(true);
    expect(sttReady(p, LOCAL_SPEECH_CATALOG)).toBe(true);
  });
});

describe("speech picks", () => {
  it("start empty — no provider, model or voice is chosen for the user", () => {
    expect(loadSpeechPrefs(memStorage())).toEqual(EMPTY_PREFS);
    expect(ttsReady(EMPTY_PREFS, catalog())).toBe(false);
    expect(sttReady(EMPTY_PREFS, catalog())).toBe(false);
  });
  it("Transcribe is off when nothing was saved; a saved value wins", () => {
    expect(loadSpeechPrefs(memStorage()).transcribe).toBe(false);
    const legacy = memStorage();
    legacy.m.set(SPEECH_PREFS_KEY, JSON.stringify({ autoSend: true, sttProvider: "local" }));
    expect(loadSpeechPrefs(legacy).transcribe).toBe(false);
    expect(loadSpeechPrefs(legacy).autoSend).toBe(true);
    const on = memStorage();
    saveSpeechPrefs(on, { ...EMPTY_PREFS, transcribe: true });
    expect(loadSpeechPrefs(on).transcribe).toBe(true);
    const off = memStorage();
    saveSpeechPrefs(off, { ...EMPTY_PREFS, transcribe: false });
    expect(loadSpeechPrefs(off).transcribe).toBe(false);
  });
  it("persist and round-trip", () => {
    const st = memStorage();
    const p = { ...EMPTY_PREFS, readAloud: true, ttsProvider: "kokoro", ttsVoice: "af_x", autoSend: true };
    saveSpeechPrefs(st, p);
    expect(JSON.parse(st.m.get(SPEECH_PREFS_KEY)!)).toMatchObject({ ttsProvider: "kokoro" });
    expect(loadSpeechPrefs(st)).toEqual(p);
  });
  it("drop picks that left the catalog (and turn read-aloud off without a voice)", () => {
    const p = { ...EMPTY_PREFS, readAloud: true, ttsProvider: "elevenlabs", ttsModel: "gone", ttsVoice: "gone", sttProvider: "x", sttModel: "y" };
    const r = reconcilePrefs(p, catalog());
    expect(r).toMatchObject({ ttsProvider: "elevenlabs", ttsModel: null, ttsVoice: null, sttProvider: null, sttModel: null, readAloud: false });
  });
  it("ready needs voice (+ model when the provider lists models)", () => {
    const c = catalog();
    expect(ttsReady({ ...EMPTY_PREFS, ttsProvider: "kokoro", ttsVoice: "af_x" }, c)).toBe(true);
    expect(ttsReady({ ...EMPTY_PREFS, ttsProvider: "elevenlabs", ttsVoice: "v-1" }, c)).toBe(false);
    expect(ttsReady({ ...EMPTY_PREFS, ttsProvider: "elevenlabs", ttsVoice: "v-1", ttsModel: "eleven_turbo_v2_5" }, c)).toBe(true);
    expect(sttReady({ ...EMPTY_PREFS, sttProvider: "groq", sttModel: "whisper-large-v3-turbo" }, c)).toBe(true);
  });
});

describe("what gets spoken", () => {
  it("strips markdown, code and links", () => {
    const t = speechText("## Plan\n**Bold** move — see [docs](https://x.y).\n```js\nconst a=1\n```\n- one\n- two `x`");
    expect(t).toBe("Plan\nBold move — see docs.\none\ntwo x");
  });
  it("chunks at sentence boundaries within the per-request limit", () => {
    const text = Array.from({ length: 30 }, (_, i) => `Sentence number ${i} is here.`).join(" ");
    const chunks = speechChunks(text, 200);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.length <= 200)).toBe(true);
    expect(chunks.join(" ").replace(/\s+/g, " ")).toBe(text);
    expect(speechChunks("x".repeat(450), 200).every((c) => c.length <= 200)).toBe(true);
    expect(speechChunks("", 200)).toEqual([]);
  });
});
