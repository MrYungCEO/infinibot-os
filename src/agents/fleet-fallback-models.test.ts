import { describe, expect, it } from "vitest";
import { fleetFallbackModels } from "./fleet-fallback-models.js";

describe("fleetFallbackModels", () => {
  it("is empty off the fleet even when the env is set", () => {
    expect(fleetFallbackModels({ FLEET_FALLBACK_MODELS: "openai/gpt-4.1-mini" })).toEqual([]);
  });
  it("parses, de-duplicates, drops malformed refs and caps at 4", () => {
    expect(
      fleetFallbackModels({
        FLEET_TENANT_ID: "t1",
        FLEET_FALLBACK_MODELS:
          " openai/gpt-4.1-mini, bad ref ,openai/gpt-4.1-mini,openrouter/meta/llama-3,a/b,c/d,e/f",
      }),
    ).toEqual(["openai/gpt-4.1-mini", "openrouter/meta/llama-3", "a/b", "c/d"]);
  });
});
