import { describe, expect, it } from "vitest";
import { isLocalRef } from "./model-filter";

describe("brain picker / workspace / editor / voice: isLocalRef", () => {
  it("treats Basalt and Strata hub providers as local", () => {
    expect(isLocalRef("basalt-qwen4/qwen4-35b-a3b-nvfp4")).toBe(true);
    expect(isLocalRef("basalt/qwen4")).toBe(true);
    expect(isLocalRef("strata-qwen4/qwen4-35b-a3b-ud-q4_k_xl")).toBe(true);
    expect(isLocalRef("llamacpp-qwen4-dealign/qwen4")).toBe(true);
  });
  it("keeps hosted and CLI refs non-local", () => {
    expect(isLocalRef("ollama-cloud/qwen4")).toBe(false);
    expect(isLocalRef("grok-cli/default")).toBe(false);
    expect(isLocalRef("openrouter/qwen/qwen4")).toBe(false);
  });
});
