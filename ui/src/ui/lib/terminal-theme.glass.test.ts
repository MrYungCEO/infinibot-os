import { describe, expect, it } from "vitest";
import { readAppearanceGlassClarity, terminalGlassStyleVars, getTerminalBodyClarity } from "./terminal-theme";

describe("terminal glass prefs", () => {
  it("maps Appearance glassClarity 0..100 to a clamped 0..1 factor", () => {
    expect(readAppearanceGlassClarity(JSON.stringify({ glassClarity: 60 }))).toBe(0.6);
    expect(readAppearanceGlassClarity(JSON.stringify({ glassClarity: 140 }))).toBe(1);
    expect(readAppearanceGlassClarity(JSON.stringify({ glassClarity: -5 }))).toBe(0);
    expect(readAppearanceGlassClarity(JSON.stringify({}))).toBeNull();
    expect(readAppearanceGlassClarity("not json")).toBeNull();
    expect(readAppearanceGlassClarity(null)).toBeNull();
  });
  it("publishes the (optional) Appearance clarity as a CSS var", () => {
    expect(terminalGlassStyleVars(null)).toBe("");
    expect(terminalGlassStyleVars(0.6)).toBe("--tg-clarity:0.60");
  });
  it("defaults the pane body to clear glass (solid is opt-in)", () => {
    expect(getTerminalBodyClarity()).toBe("clear");
  });
});
