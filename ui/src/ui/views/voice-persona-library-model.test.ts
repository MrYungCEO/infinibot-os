import { describe, expect, it } from "vitest";

import { SLIDERS, entryMatches, sliderValue, withSlider, type LibEntry, type Style } from "./voice-persona-library-model";

const style: Style = { casual: 80, humor: 40, chatty: 30, slang: 60, pacing: "quick", sentenceLength: "short", warmth: 75, energy: 65 };
const entry = (over: Partial<LibEntry> = {}): LibEntry => ({
  id: "street",
  kind: "builtin",
  blurb: "Laid-back, real-talk, neighborhood vernacular.",
  sample: "Yo.",
  activeFor: [],
  channels: [],
  isDefault: false,
  persona: {
    id: "street",
    name: "Street",
    card: "A sharp, loyal homie.",
    prompt: "Grew up on the block.",
    speakingStyle: "Bay Area slang",
    style,
    rules: [],
    catchphrases: ["Say less."],
    avoid: [],
    tone: "street",
  },
  ...over,
});

describe("persona library model", () => {
  it("search matches name, card, personality, speaking style, catchphrases and owner", () => {
    for (const q of ["street", "HOMIE", "block", "bay area", "say less"]) expect(entryMatches(entry(), q, "all")).toBe(true);
    expect(entryMatches(entry({ kind: "agent", ownerAgentName: "Acme CEO" }), "acme", "all")).toBe(true);
    expect(entryMatches(entry(), "butler", "all")).toBe(false);
    expect(entryMatches(entry(), "", "all")).toBe(true);
  });

  it("filters by kind", () => {
    expect(entryMatches(entry(), "", "builtin")).toBe(true);
    expect(entryMatches(entry(), "", "custom")).toBe(false);
    expect(entryMatches(entry({ kind: "custom" }), "", "custom")).toBe(true);
  });

  it("shows the five tone sliders plus vernacular; formality and brevity invert casual / chatty", () => {
    expect(SLIDERS.map((s) => s.key)).toEqual(["warmth", "energy", "formality", "humor", "brevity", "slang"]);
    expect(sliderValue(style, "formality")).toBe(20);
    expect(sliderValue(style, "brevity")).toBe(70);
    expect(sliderValue(style, "warmth")).toBe(75);
    expect(sliderValue({ ...style, warmth: undefined }, "warmth")).toBe(50);
    expect(withSlider(style, "formality", 90).casual).toBe(10);
    expect(withSlider(style, "brevity", 100).chatty).toBe(0);
    expect(withSlider(style, "energy", 5).energy).toBe(5);
    // Round trip for every slider.
    for (const s of SLIDERS) expect(sliderValue(withSlider(style, s.key, 35), s.key)).toBe(35);
  });
});

import { activeTonePreset, applyTonePreset, TONE_PRESETS, type LibPersona } from "./voice-persona-library-model";

describe("tone presets", () => {
  const p: LibPersona = { id: "x", name: "X", card: "", style: { casual: 80, humor: 40, chatty: 30, slang: 60, pacing: "steady", sentenceLength: "medium" }, rules: [], catchphrases: [], avoid: [], tone: "street" };
  it("Energy: loud sets max energy, quick short lines, 1.2x and loud delivery", () => {
    expect(TONE_PRESETS.map((t) => t.label)).toContain("Energy: loud");
    const loud = applyTonePreset(p, "loud");
    expect(loud.style).toMatchObject({ energy: 100, pacing: "quick", sentenceLength: "short", chatty: 20, casual: 80, slang: 60 });
    expect(loud.speechSpeed).toBe(1.2);
    expect(loud.delivery).toBe("loud");
    expect(activeTonePreset(loud)).toBe("loud");
    const mellow = applyTonePreset(loud, "mellow");
    expect(mellow.delivery).toBeUndefined();
    expect(activeTonePreset(mellow)).toBe("mellow");
    expect(activeTonePreset(p)).toBeNull();
  });
});
