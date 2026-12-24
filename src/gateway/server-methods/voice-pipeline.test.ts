import { afterEach, describe, expect, it } from "vitest";

import type { AuthProfileStore } from "../../agents/auth-profiles.js";
import { normalizeVoiceConfig, resolveSttApiKey, resolveTtsApiKey } from "../voice/config.js";
import { resolveSttRoute, resolveTtsRoute } from "../voice/runtime-status.js";
import { __setVoiceKeyStoreForTests, lookupVoiceKey, maskKey } from "../voice/voice-keys.js";
import { applyPipelineChoice } from "./voice-pipeline.js";

const store = (profiles: AuthProfileStore["profiles"]) =>
  ({ version: 1, profiles }) as AuthProfileStore;

afterEach(() => __setVoiceKeyStoreForTests(null));

describe("cloud voice keys from InfiniBot's API keys", () => {
  it("finds the provider key (default profile first)", () => {
    __setVoiceKeyStoreForTests(() =>
      store({
        "deepgram:work": { type: "api_key", provider: "deepgram", key: "dg-work-key-1" },
        "deepgram:default": { type: "api_key", provider: "deepgram", key: "dg-default-key" },
      }),
    );
    expect(lookupVoiceKey("deepgram")).toBe("dg-default-key");
    expect(lookupVoiceKey("cartesia")).toBeUndefined();
    expect(maskKey("dg-default-key")).toBe("••••-key");
  });

  it("voice.json key → InfiniBot API keys → env", () => {
    __setVoiceKeyStoreForTests(() =>
      store({
        "elevenlabs:default": { type: "api_key", provider: "elevenlabs", key: "el-from-infinibot" },
      }),
    );
    expect(resolveTtsApiKey({ provider: "elevenlabs" })).toBe("el-from-infinibot");
    expect(resolveTtsApiKey({ provider: "elevenlabs", apiKey: "el-in-voice-json" })).toBe(
      "el-in-voice-json",
    );
    expect(resolveSttApiKey({ provider: "native" })).toBeUndefined();
  });
});

describe("mixed local + cloud pipeline", () => {
  it("local STT + cloud TTS route per component", () => {
    __setVoiceKeyStoreForTests(() =>
      store({
        "cartesia:default": { type: "api_key", provider: "cartesia", key: "ca-key-123456" },
      }),
    );
    const cfg = applyPipelineChoice(normalizeVoiceConfig({ mode: "docker" }), {
      tts: { provider: "cartesia" },
    });
    expect(cfg.mode).toBe("docker");
    expect(resolveSttRoute(cfg).kind).toBe("docker");
    const tts = resolveTtsRoute(cfg);
    expect(tts.kind).toBe("cloud");
    expect(tts.provider).toBe("cartesia");
    expect(tts.error).toBeNull();
    expect(cfg.tts.voice).toBe("sonic-english");
  });

  it("cloud STT without a key → a clear error pointing at Setup › Voice", () => {
    __setVoiceKeyStoreForTests(() => store({}));
    const prev = process.env.GROQ_API_KEY;
    delete process.env.GROQ_API_KEY;
    const cfg = applyPipelineChoice(null, {
      stt: { provider: "groq" },
      tts: { provider: "native" },
    });
    const r = resolveSttRoute(cfg);
    expect(r.kind).toBe("cloud");
    expect(r.error).toMatch(/Setup › Voice/);
    if (prev) process.env.GROQ_API_KEY = prev;
  });

  it("all cloud → mode cloud; never writes keys into voice.json", () => {
    const cfg = applyPipelineChoice(
      normalizeVoiceConfig({
        mode: "docker",
        stt: { provider: "native" },
        tts: { provider: "native" },
      }),
      { stt: { provider: "openai" }, tts: { provider: "elevenlabs" } },
    );
    expect(cfg.mode).toBe("cloud");
    expect(cfg.stt).toMatchObject({ provider: "openai", model: "whisper-1" });
    expect(cfg.stt.apiKey).toBeUndefined();
    expect(cfg.tts.apiKey).toBeUndefined();
  });

  it("back to local keeps the local stack mode", () => {
    const cfg = applyPipelineChoice(normalizeVoiceConfig({ mode: "cloud" }), {
      stt: { provider: "native" },
    });
    expect(cfg.mode).toBe("docker");
    expect(cfg.stt.provider).toBe("native");
  });
});
