import { describe, expect, it } from "vitest";
import { CACHE_KEY } from "../controllers/app-branding.js";
import { BRANDING_CACHE_KEY, orbThemeTokens } from "./orb-theme.js";

describe("orb theme", () => {
  it("reads the same branding cache the Control UI writes", () => {
    expect(BRANDING_CACHE_KEY).toBe(CACHE_KEY);
  });
  it("uses the selected palette plus the user's token overrides", () => {
    const t = orbThemeTokens({ theme: { mode: "dark", paletteId: "noir", tokens: { primary: "#123456" } } as never });
    expect(t.primary).toBe("#123456");
    expect(t.accent).toBe("#3b82f6"); // noir accent
  });
  it("falls back to InfiniBot Gold", () => {
    expect(orbThemeTokens(null).primary).toBe("#fbbf24");
    expect(orbThemeTokens({ theme: { mode: "dark", paletteId: "gone" } } as never).primary).toBe("#fbbf24");
  });
});
