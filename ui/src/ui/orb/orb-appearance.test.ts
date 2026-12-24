import { describe, expect, it } from "vitest";
import {
  APPEARANCE_CACHE_KEY,
  APPEARANCE_CHANGED_EVENT,
  APPEARANCE_DEFAULTS,
  GLASS_TINT,
  brightestRegion,
  contrast,
  materialVars,
  minFillAlpha,
  orbMaterial,
  orbPhotoRef,
  parseAppearance,
  resolvePhotoUrl,
} from "./orb-appearance.js";

const mix = (fg: readonly number[], bg: readonly number[], a: number) => fg.map((c, i) => c * a + bg[i] * (1 - a)) as [number, number, number];
const WHITE = [255, 255, 255] as const;

describe("orb appearance — shared pref contract", () => {
  it("uses the main app's keys and event", () => {
    expect(APPEARANCE_CACHE_KEY).toBe("infinibot.appearance.v1");
    expect(APPEARANCE_CHANGED_EVENT).toBe("ui.appearance.changed");
    expect(APPEARANCE_DEFAULTS).toMatchObject({ backgroundPhoto: null, backgroundBlur: 12, backgroundDim: 25, glassClarity: 60, orbPhoto: null });
  });

  it("parses a flat record, a wrapped one, and garbage", () => {
    expect(parseAppearance({ backgroundBlur: 30, glassClarity: 90 }).backgroundBlur).toBe(30);
    expect(parseAppearance({ appearance: { backgroundDim: 40 } }).backgroundDim).toBe(40);
    expect(parseAppearance("nope")).toEqual(APPEARANCE_DEFAULTS);
    expect(parseAppearance(null)).toEqual(APPEARANCE_DEFAULTS);
  });

  it("clamps every range like the server does", () => {
    const a = parseAppearance({ backgroundBlur: 99, backgroundDim: -5, glassClarity: 400, updatedAt: "x" });
    expect(a).toMatchObject({ backgroundBlur: 40, backgroundDim: 0, glassClarity: 100, updatedAt: 0 });
    expect(parseAppearance({ backgroundBlur: "18" }).backgroundBlur).toBe(18);
  });

  it("orb photo: inherit / none / own choice", () => {
    const base = parseAppearance({ backgroundPhoto: "builtin:dunes" });
    expect(orbPhotoRef(base)).toBe("builtin:dunes");
    expect(orbPhotoRef({ ...base, orbPhoto: "inherit" })).toBe("builtin:dunes");
    expect(orbPhotoRef({ ...base, orbPhoto: "none" })).toBeNull();
    expect(orbPhotoRef({ ...base, orbPhoto: "builtin:night" })).toBe("builtin:night");
  });

  it("resolves only local photos — never a third-party URL", () => {
    expect(resolvePhotoUrl("builtin:dunes", "", null)).toBe("/backgrounds/dunes.jpg");
    expect(resolvePhotoUrl("builtin:dunes", "/ui/", null)).toBe("/ui/backgrounds/dunes.jpg");
    expect(resolvePhotoUrl("custom", "", "data:image/jpeg;base64,AAAA")).toBe("data:image/jpeg;base64,AAAA");
    expect(resolvePhotoUrl("custom", "", null)).toBeNull();
    expect(resolvePhotoUrl("https://evil.example/x.jpg", "", null)).toBeNull();
    expect(resolvePhotoUrl("builtin:../../etc", "", null)).toBeNull();
    expect(resolvePhotoUrl(null, "", null)).toBeNull();
  });
});

describe("orb glass material — legibility over any wallpaper", () => {
  it("the desktop floor keeps 78 % white text ≥ AA over a pure-white wallpaper", () => {
    const a = minFillAlpha();
    const surface = mix(GLASS_TINT, WHITE, a);
    expect(contrast(mix(WHITE, surface, 0.78), surface)).toBeGreaterThanOrEqual(4.5);
    expect(a).toBeGreaterThan(0.5);
    expect(a).toBeLessThan(0.8);
  });

  it("clarity 100 is the clearest LEGAL glass; clarity 0 is near-solid", () => {
    const floor = minFillAlpha();
    expect(orbMaterial({ ...APPEARANCE_DEFAULTS, glassClarity: 100 }, "desktop").fill).toBeCloseTo(floor, 2);
    expect(orbMaterial({ ...APPEARANCE_DEFAULTS, glassClarity: 0 }, "desktop").fill).toBeCloseTo(0.92, 2);
    for (const c of [0, 25, 50, 75, 100]) {
      const m = orbMaterial({ ...APPEARANCE_DEFAULTS, glassClarity: c }, "desktop");
      expect(m.fill).toBeGreaterThanOrEqual(floor);
      expect(m.thin).toBeGreaterThanOrEqual(floor);
    }
  });

  it("over the dimmed panel photo the glass may be clearer, still AA", () => {
    const appearance = { ...APPEARANCE_DEFAULTS, backgroundDim: 40, glassClarity: 100 };
    const photo = orbMaterial(appearance, "photo");
    expect(photo.fill).toBeLessThan(orbMaterial(appearance, "desktop").fill);
    const worst = WHITE.map((c) => c * 0.6);
    const surface = mix(GLASS_TINT, worst, photo.fill);
    expect(contrast(mix(WHITE, surface, 0.78), surface)).toBeGreaterThanOrEqual(4.5);
  });

  it("a measured dark photo allows much clearer glass than the white-worst case", () => {
    const a = { ...APPEARANCE_DEFAULTS, backgroundDim: 20, glassClarity: 100 };
    const dark = orbMaterial(a, "photo", [40, 60, 50]);
    expect(dark.fill).toBeLessThan(orbMaterial(a, "photo").fill);
    const surface = mix(GLASS_TINT, [32, 48, 40], dark.fill);
    expect(contrast(mix(WHITE, surface, 0.78), surface)).toBeGreaterThanOrEqual(4.5);
  });

  it("brightestRegion picks the brightest cell (white when empty)", () => {
    expect(brightestRegion([10, 10, 10, 255, 200, 220, 240, 255, 50, 50, 50, 255])).toEqual([200, 220, 240]);
    expect(brightestRegion([])).toEqual([255, 255, 255]);
  });

  it("blur and dim pass through to CSS vars", () => {
    const vars = materialVars(orbMaterial({ ...APPEARANCE_DEFAULTS, backgroundBlur: 30, backgroundDim: 50 }, "desktop"));
    expect(vars["--og-blur"]).toBe("30px");
    expect(vars["--og-dim"]).toBe("0.5");
    expect(Number(vars["--og-fill-a"])).toBeGreaterThan(0);
  });
});
