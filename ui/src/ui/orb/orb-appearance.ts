/**
 * The orb's glass material, driven by the SAME per-user appearance preference
 * the main app uses (Appearance → Background; contract in
 * see ui-appearance.ts):
 *
 *   ui.appearance.get / ui.appearance.set {patch} / ui.appearance.photo.get
 *   event "ui.appearance.changed" (no payload settings → re-fetch)
 *   first paint: localStorage "infinibot.appearance.v1" (+ ".photo.v1" for a custom upload)
 *
 * Kept free of the main-app controller on purpose (the orb is a tiny separate
 * build); this file only parses the shared record and turns it into the
 * orb's material numbers.
 *
 * The orb floats over the REAL desktop in a transparent window, where
 * backdrop-filter cannot see the wallpaper (it only blurs the page's own
 * layers). So over the desktop the glass is a tinted surface whose opacity
 * has a floor computed from WCAG: white text must stay ≥ 4.5:1 even over a
 * pure-white wallpaper. With an orb backdrop photo (dimmed, blurred once in
 * the panel) the floor is computed against that dimmed photo instead, so the
 * glass can be much clearer there.
 */

export const APPEARANCE_CACHE_KEY = "infinibot.appearance.v1";
export const APPEARANCE_PHOTO_CACHE_KEY = "infinibot.appearance.photo.v1";
export const APPEARANCE_CHANGED_EVENT = "ui.appearance.changed";

export interface OrbAppearance {
  backgroundPhoto: string | null;
  backgroundBlur: number; // 0..40 px
  backgroundDim: number; // 0..80 %
  glassClarity: number; // 0..100 (100 = clearest)
  orbPhoto: string | null; // null | "inherit" = backgroundPhoto; "none" = no photo; else same encoding
  photoId: string | null;
  updatedAt: number;
}

export const APPEARANCE_DEFAULTS: OrbAppearance = {
  backgroundPhoto: null,
  backgroundBlur: 12,
  backgroundDim: 25,
  glassClarity: 60,
  orbPhoto: null,
  photoId: null,
  updatedAt: 0,
};

const clamp = (v: unknown, lo: number, hi: number, d: number): number => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** Tolerant: accepts the record, `{ appearance: record }`, or garbage (→ defaults). */
export function parseAppearance(raw: unknown): OrbAppearance {
  const src = (raw && typeof raw === "object" && "appearance" in raw ? (raw as { appearance: unknown }).appearance : raw) as Record<string, unknown> | null;
  const r = src && typeof src === "object" ? src : {};
  const d = APPEARANCE_DEFAULTS;
  return {
    backgroundPhoto: str(r.backgroundPhoto),
    backgroundBlur: clamp(r.backgroundBlur, 0, 40, d.backgroundBlur),
    backgroundDim: clamp(r.backgroundDim, 0, 80, d.backgroundDim),
    glassClarity: clamp(r.glassClarity, 0, 100, d.glassClarity),
    orbPhoto: str(r.orbPhoto),
    photoId: str(r.photoId),
    updatedAt: clamp(r.updatedAt, 0, Number.MAX_SAFE_INTEGER, 0),
  };
}

export function readCachedAppearance(): OrbAppearance {
  try {
    const raw = globalThis.localStorage?.getItem(APPEARANCE_CACHE_KEY);
    return parseAppearance(raw ? JSON.parse(raw) : null);
  } catch {
    return { ...APPEARANCE_DEFAULTS };
  }
}

export function writeCachedAppearance(a: OrbAppearance): void {
  try {
    globalThis.localStorage?.setItem(APPEARANCE_CACHE_KEY, JSON.stringify(a));
  } catch {
    /* quota / private mode — the server copy is the source of truth */
  }
}

/** Custom upload cached by the main app ({photoId, dataUrl}); null when absent or stale. */
export function readCachedCustomPhoto(photoId: string | null): string | null {
  try {
    const raw = globalThis.localStorage?.getItem(APPEARANCE_PHOTO_CACHE_KEY);
    const p = raw ? (JSON.parse(raw) as { photoId?: string; dataUrl?: string }) : null;
    if (!p?.dataUrl || !/^data:image\//.test(p.dataUrl)) return null;
    return !photoId || p.photoId === photoId ? p.dataUrl : null;
  } catch {
    return null;
  }
}

/** The photo the orb panel shows: its own choice, else the app background. */
export function orbPhotoRef(a: OrbAppearance): string | null {
  const own = a.orbPhoto;
  if (own === "none") return null;
  if (!own || own === "inherit") return a.backgroundPhoto;
  return own;
}

/**
 * Photo reference → URL. "builtin:<id>" → `${base}/backgrounds/<id>.jpg`,
 * "custom" → the uploaded data URL (cache or ui.appearance.photo.get).
 * Anything else (unknown scheme, remote host) → null: never a third-party URL.
 */
export function resolvePhotoUrl(ref: string | null, base: string, customDataUrl: string | null): string | null {
  if (!ref) return null;
  const m = /^builtin:([a-z0-9][a-z0-9_-]{0,63})$/i.exec(ref);
  if (m) return `${base.replace(/\/+$/, "")}/backgrounds/${m[1]}.jpg`;
  if (ref === "custom") return customDataUrl && /^data:image\//.test(customDataUrl) ? customDataUrl : null;
  return null;
}

// ── WCAG maths ────────────────────────────────────────────────────────────
const lin = (c: number): number => {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
export function luminance([r, g, b]: readonly [number, number, number]): number {
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}
export function contrast(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
const mix = (fg: readonly number[], bg: readonly number[], a: number) => fg.map((c, i) => c * a + bg[i] * (1 - a)) as [number, number, number];

/** The neutral graphite the glass is tinted with (visionOS-style, not gold). */
export const GLASS_TINT: readonly [number, number, number] = [22, 22, 26];
const WHITE: readonly [number, number, number] = [255, 255, 255];
/** Secondary text is 78 % white; it must clear AA too, so it sets the floor. */
const SECONDARY_TEXT_ALPHA = 0.78;
const AA = 4.5;

/**
 * Smallest tint opacity at which white-ish text stays ≥ AA over the WORST
 * backdrop pixel (`worstBg`, white for an arbitrary desktop).
 */
export function minFillAlpha(worstBg: readonly [number, number, number] = WHITE, tint = GLASS_TINT): number {
  for (let a = 0; a <= 1.0001; a += 0.01) {
    const surface = mix(tint, worstBg, a);
    const text = mix(WHITE, surface, SECONDARY_TEXT_ALPHA);
    if (contrast(text, surface) >= AA) return Math.round(a * 100) / 100;
  }
  return 1;
}

export type OrbBackdrop = "desktop" | "photo";

export interface OrbMaterial {
  /** Tint opacity of the main panel tier. */
  fill: number;
  /** Thinner tier (pills, chips over the panel / desktop). */
  thin: number;
  /** In-page backdrop blur in px (real backdrop-filter over the orb's own layers / photo). */
  blur: number;
  /** Photo dim 0..1 (black scrim over the panel photo). */
  dim: number;
}

/**
 * Clarity 100 → the AA floor (clearest legal glass); clarity 0 → near-solid.
 * Over the desktop the floor assumes a white wallpaper; over the panel photo
 * the worst pixel is the photo's brightest region (measured with
 * brightestRegion(), white when unknown) dimmed by backgroundDim.
 */
export function orbMaterial(a: OrbAppearance, backdrop: OrbBackdrop, photoBrightest: readonly [number, number, number] = WHITE): OrbMaterial {
  const dim = a.backgroundDim / 100;
  const worst = backdrop === "photo" ? (photoBrightest.map((c) => c * (1 - dim)) as unknown as [number, number, number]) : WHITE;
  const floor = minFillAlpha(worst);
  const solid = 0.92;
  const t = a.glassClarity / 100;
  const fill = Math.max(floor, solid - (solid - floor) * t);
  // pills sit on the desktop too, so they keep the desktop floor
  const thinFloor = minFillAlpha(WHITE);
  const thin = Math.max(thinFloor, fill - 0.04);
  return { fill: round2(fill), thin: round2(thin), blur: Math.round(a.backgroundBlur), dim: round2(dim) };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** CSS custom properties for the orb host element. */
export function materialVars(m: OrbMaterial): Record<string, string> {
  return {
    "--og-fill-a": String(m.fill),
    "--og-thin-a": String(m.thin),
    "--og-blur": `${m.blur}px`,
    "--og-dim": String(m.dim),
  };
}

/**
 * The brightest region of a photo, from a small downscale (each cell ≈ the
 * panel's blur footprint): the worst backdrop the panel text can land on.
 * `data` is RGBA (canvas getImageData). Empty → white (safe).
 */
export function brightestRegion(data: ArrayLike<number>): [number, number, number] {
  let best: [number, number, number] | null = null;
  let bestL = -1;
  for (let i = 0; i + 3 < data.length; i += 4) {
    const px: [number, number, number] = [data[i], data[i + 1], data[i + 2]];
    const l = luminance(px);
    if (l > bestL) {
      bestL = l;
      best = px;
    }
  }
  return best ?? [255, 255, 255];
}

/** Grid size of the photo probe: cells of ~1/16 the photo ≈ a heavy blur. */
export const PHOTO_PROBE_GRID = 16;
