import { describe, expect, it } from "vitest";
import { resolveAuthProfileOrder } from "./auth-profiles.js";

// A key saved in Setup › AI brain lands as `<provider>:default` in the store.
// A pinned order/profile list that has nothing usable must not hide it.
describe("resolveAuthProfileOrder: saved key behind a stale pinned list", () => {
  const savedKey = {
    "openrouter:default": { type: "api_key" as const, provider: "openrouter", key: "sk-or-member" },
  };

  it("uses the saved key when auth.order pins a profile that is missing", () => {
    const order = resolveAuthProfileOrder({
      cfg: { auth: { order: { openrouter: ["openrouter:operator"] } } },
      store: { version: 1, profiles: savedKey },
      provider: "openrouter",
    });
    expect(order).toEqual(["openrouter:default"]);
  });

  it("uses the saved key when auth.profiles names only a CLI/OAuth profile with no credential", () => {
    const order = resolveAuthProfileOrder({
      cfg: {
        auth: { profiles: { "anthropic:claude-cli": { provider: "anthropic", mode: "oauth" } } },
      },
      store: {
        version: 1,
        profiles: {
          "anthropic:default": { type: "api_key", provider: "anthropic", key: "sk-ant-member" },
        },
      },
      provider: "anthropic",
    });
    expect(order).toEqual(["anthropic:default"]);
  });

  it("still respects a pinned list when it has a usable profile", () => {
    const order = resolveAuthProfileOrder({
      cfg: { auth: { order: { openrouter: ["openrouter:work"] } } },
      store: {
        version: 1,
        profiles: {
          ...savedKey,
          "openrouter:work": { type: "api_key", provider: "openrouter", key: "sk-or-work" },
        },
      },
      provider: "openrouter",
    });
    expect(order).toEqual(["openrouter:work"]);
  });

  it("returns nothing when the store has no usable key either", () => {
    const order = resolveAuthProfileOrder({
      cfg: { auth: { order: { openrouter: ["openrouter:operator"] } } },
      store: {
        version: 1,
        profiles: { "openrouter:default": { type: "api_key", provider: "openrouter", key: "  " } },
      },
      provider: "openrouter",
    });
    expect(order).toEqual([]);
  });
});
