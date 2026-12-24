import { describe, expect, it } from "vitest";
import { resolveSttConfig } from "./video-analysis/transcribe.js";
import {
  DEFAULT_SPEACHES_STT_MODEL,
  speachesSttLanguage,
  speachesSttModel,
} from "./speaches-stt-model.js";

describe("speachesSttModel", () => {
  it("defaults to the CPU-friendly model, not large-v3-turbo", () => {
    expect(speachesSttModel({})).toBe(DEFAULT_SPEACHES_STT_MODEL);
    expect(DEFAULT_SPEACHES_STT_MODEL).not.toMatch(/large-v3-turbo/);
  });

  it("SPEACHES_STT_MODEL overrides the default (blank is ignored)", () => {
    expect(
      speachesSttModel({ SPEACHES_STT_MODEL: " deepdml/faster-whisper-large-v3-turbo-ct2 " }),
    ).toBe("deepdml/faster-whisper-large-v3-turbo-ct2");
    expect(speachesSttModel({ SPEACHES_STT_MODEL: "  " })).toBe(DEFAULT_SPEACHES_STT_MODEL);
  });

  it("video analysis uses it unless INFINIBOT_VIDEO_STT_MODEL is set", () => {
    expect(resolveSttConfig({}).model).toBe(DEFAULT_SPEACHES_STT_MODEL);
    expect(resolveSttConfig({ SPEACHES_STT_MODEL: "x/y" }).model).toBe("x/y");
    expect(
      resolveSttConfig({ SPEACHES_STT_MODEL: "x/y", INFINIBOT_VIDEO_STT_MODEL: "a/b" }).model,
    ).toBe("a/b");
  });
});

describe("speachesSttLanguage", () => {
  it("is unset by default and reads SPEACHES_STT_LANGUAGE", () => {
    expect(speachesSttLanguage({})).toBeUndefined();
    expect(speachesSttLanguage({ SPEACHES_STT_LANGUAGE: " " })).toBeUndefined();
    expect(speachesSttLanguage({ SPEACHES_STT_LANGUAGE: " en " })).toBe("en");
  });
});
