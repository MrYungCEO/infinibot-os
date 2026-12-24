/**
 * Glass materials — the numbers behind the tiered tokens in
 * styles/glass/tokens.css (--glass-thin / -regular / -thick / -chrome), plus
 * the WCAG maths that keeps text readable over ANY background photo.
 *
 * Tiers (visionOS-style clear glass):
 *   chrome   floating nav rail, top bar, pill command bars
 *   regular  windows / page panels / cards on the page
 *   thick    menus, popovers, modals (most opaque)
 *   thin     inner wells/rows that sit ON another glass (no own blur)
 *
 * A tier's fill alpha moves between `alphaMax` (clarity 0) and `alphaMin`
 * (clarity 1). tokens.css encodes the same numbers as
 *   rgb(r g b / calc(alphaMax - (alphaMax - alphaMin) * var(--glass-clarity)))
 * and glass-materials.test.ts asserts the two never drift apart.
 *
 * Contrast guarantee: a photo can be white (or black in light mode) right
 * behind a panel, so no fixed alpha can be both clear and AA-safe. Instead
 * the controller samples the photo once, and `requiredScrim()` raises the
 * photo scrim just enough that secondary text (--glass-fg-2) on the CLEAREST
 * text-bearing tier keeps ≥ 4.5:1. The user's dim slider is a floor, never a
 * ceiling. All maths is in sRGB with a worst-case reading of the backdrop
 * brightness() filter, so the guarantee holds on every engine.
 */

export type GlassTheme = "dark" | "light";
export type GlassTier = "chrome" | "regular" | "thick";

export interface TierSpec {
  /** Fill colour (sRGB 0-255). */
  rgb: [number, number, number];
  /** Fill alpha at clarity 0 (most frosted). */
  alphaMax: number;
  /** Fill alpha at clarity 1 (clearest). */
  alphaMin: number;
  /** backdrop-filter blur in px. */
  blur: number;
  /** backdrop-filter saturate(). */
  saturate: number;
  /** backdrop-filter brightness() (darkens/lightens what shows through). */
  brightness: number;
}

export interface ThemeMaterials {
  tiers: Record<GlassTier, TierSpec>;
  /** Primary text colour on glass. */
  fg: [number, number, number];
  /** Alpha of secondary text (--glass-fg-2). */
  fg2Alpha: number;
  /** Scrim colour laid over the photo (dim for dark, veil for light). */
  scrim: [number, number, number];
}

export const GLASS_MATERIALS: Record<GlassTheme, ThemeMaterials> = {
  dark: {
    tiers: {
      chrome: { rgb: [160, 160, 164], alphaMax: 0.3, alphaMin: 0.12, blur: 36, saturate: 1.9, brightness: 0.5 },
      regular: { rgb: [26, 26, 30], alphaMax: 0.66, alphaMin: 0.38, blur: 32, saturate: 1.7, brightness: 0.82 },
      thick: { rgb: [20, 20, 23], alphaMax: 0.88, alphaMin: 0.74, blur: 48, saturate: 1.6, brightness: 0.72 },
    },
    fg: [255, 255, 255],
    fg2Alpha: 0.78,
    scrim: [0, 0, 0],
  },
  light: {
    tiers: {
      chrome: { rgb: [250, 250, 252], alphaMax: 0.82, alphaMin: 0.6, blur: 40, saturate: 1.8, brightness: 1.06 },
      regular: { rgb: [252, 252, 253], alphaMax: 0.86, alphaMin: 0.64, blur: 32, saturate: 1.7, brightness: 1.06 },
      thick: { rgb: [253, 253, 254], alphaMax: 0.94, alphaMin: 0.86, blur: 48, saturate: 1.6, brightness: 1.04 },
    },
    fg: [23, 20, 15],
    fg2Alpha: 0.74,
    scrim: [255, 255, 255],
  },
};

/** Tiers that carry body text (thick is strictly more opaque than these). */
export const TEXT_TIERS: GlassTier[] = ["chrome", "regular"];

export function clamp01(n: number): number {
  return n < 0 ? 0 : n > 1 ? 1 : n;
}

export function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function linearToSrgb(c: number): number {
  const v = clamp01(c);
  return v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055;
}

/** WCAG relative luminance of an sRGB colour given as 0-1 channels. */
export function luminance(rgb: [number, number, number]): number {
  const [r, g, b] = rgb.map(srgbToLinear) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: [number, number, number], b: [number, number, number]): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

export function tierAlpha(spec: TierSpec, clarity: number): number {
  return spec.alphaMax - (spec.alphaMax - spec.alphaMin) * clamp01(clarity);
}

/**
 * Grey level (0-1) after `brightness(b)`. Chromium (browser + Electron)
 * applies CSS filter functions in sRGB: measured white x brightness(0.5) =
 * 128/255, for `filter` and `backdrop-filter` alike. So the backdrop dim
 * under a panel is a real local scrim.
 */
function afterBrightness(v: number, b: number): number {
  return clamp01(v * b);
}

/**
 * Grey level of the glass surface over a backdrop grey `backdrop` (0-1),
 * per channel, as rendered (backdrop filter → fill composited in sRGB).
 */
export function surfaceColor(
  theme: GlassTheme,
  tier: GlassTier,
  clarity: number,
  backdrop: number,
): [number, number, number] {
  const spec = GLASS_MATERIALS[theme].tiers[tier];
  const a = tierAlpha(spec, clarity);
  const v = afterBrightness(backdrop, spec.brightness);
  return spec.rgb.map((c) => a * (c / 255) + (1 - a) * v) as [number, number, number];
}

/** Contrast of secondary text (fg at fg2Alpha) on a tier over a backdrop grey. */
export function secondaryTextContrast(
  theme: GlassTheme,
  tier: GlassTier,
  clarity: number,
  backdrop: number,
): number {
  const m = GLASS_MATERIALS[theme];
  const surface = surfaceColor(theme, tier, clarity, backdrop);
  const text = m.fg.map((c, i) => m.fg2Alpha * (c / 255) + (1 - m.fg2Alpha) * surface[i]!) as [number, number, number];
  return contrastRatio(text, surface);
}

/** Backdrop grey after the photo scrim. */
export function scrimmed(theme: GlassTheme, photoExtreme: number, scrim: number): number {
  const s = clamp01(scrim);
  const p = clamp01(photoExtreme);
  return theme === "dark" ? p * (1 - s) : p + (1 - p) * s;
}

export const AA = 4.5;
export const MAX_SCRIM = 0.92;

/**
 * Smallest scrim ≥ userDim that keeps secondary text ≥ 4.5:1 on every
 * text-bearing tier at this clarity, for a photo whose worst region is
 * `photoExtreme` (dark theme: brightest grey; light theme: darkest grey).
 */
export function requiredScrim(
  theme: GlassTheme,
  photoExtreme: number,
  clarity: number,
  userDim: number,
): number {
  const passes = (s: number) =>
    TEXT_TIERS.every((t) => secondaryTextContrast(theme, t, clarity, scrimmed(theme, photoExtreme, s)) >= AA);
  const floor = clamp01(userDim);
  if (passes(floor)) return floor;
  let lo = floor;
  let hi = MAX_SCRIM;
  if (!passes(hi)) return hi;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (passes(mid)) hi = mid;
    else lo = mid;
  }
  return Math.min(MAX_SCRIM, hi + 0.005);
}

/**
 * Photo statistics from a small RGBA sample (canvas getImageData): the 98th
 * percentile of each pixel's max channel (bright extreme) and the 2nd
 * percentile of its min channel (dark extreme), both 0-1.
 */
export function photoExtremes(rgba: ArrayLike<number>): { bright: number; dark: number; mean: number } {
  const hi: number[] = [];
  const lo: number[] = [];
  let sum = 0;
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    const r = rgba[i]!;
    const g = rgba[i + 1]!;
    const b = rgba[i + 2]!;
    hi.push(Math.max(r, g, b));
    lo.push(Math.min(r, g, b));
    sum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  if (!hi.length) return { bright: 1, dark: 0, mean: 0.5 };
  hi.sort((a, b) => a - b);
  lo.sort((a, b) => a - b);
  const pick = (arr: number[], q: number) => arr[Math.min(arr.length - 1, Math.floor(q * arr.length))]! / 255;
  return { bright: pick(hi, 0.98), dark: pick(lo, 0.02), mean: sum / hi.length / 255 };
}
