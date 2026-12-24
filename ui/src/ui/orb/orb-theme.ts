/**
 * The orb's colours come from the user's InfiniBot appearance settings — the
 * same palette + token overrides the Control UI applies (Appearance page →
 * branding.get / branding.set), never a one-off orb palette.
 *
 *   1. first paint: the branding payload the Control UI caches in
 *      localStorage (same origin), else the repo default (InfiniBot Gold)
 *   2. after connect: branding.get, and live "branding.update" events
 *
 * applyThemeOverrides() writes --g-primary / --g-accent / --g-gradient-accent /
 * --g-gradient-ink … onto :root; custom properties inherit into the orb's
 * shadow root, where the HUD maps them onto its own --hud-* names.
 *
 * Deliberately does NOT import controllers/app-branding.ts at runtime: that
 * module carries the animated-background registry, which would drag every
 * background effect chunk into the small orb build.
 */
import type { AppBrandingPayload } from "../controllers/app-branding.js";
import { BUILT_IN_PALETTES, applyThemeOverrides, clearThemeOverrides, setThemeMode, type ThemeTokens } from "../theme-glass.js";

/** Must equal CACHE_KEY in controllers/app-branding.ts (asserted in orb-theme.test.ts). */
export const BRANDING_CACHE_KEY = "infinibot.branding.cache.v4";
const DEFAULT_PALETTE_ID = "infinibot-gold";

type BrandingLike = Pick<AppBrandingPayload, "theme"> & { palettes?: AppBrandingPayload["palettes"] };

/** Palette tokens + the user's token overrides (same rule as resolveEffectiveTokens). */
export function orbThemeTokens(payload: BrandingLike | null | undefined): ThemeTokens {
  const palettes = payload?.palettes?.length ? payload.palettes : BUILT_IN_PALETTES;
  const id = payload?.theme?.paletteId || DEFAULT_PALETTE_ID;
  const palette = palettes.find((p) => p.id === id) ?? BUILT_IN_PALETTES.find((p) => p.id === DEFAULT_PALETTE_ID);
  return { ...(palette?.tokens ?? {}), ...(payload?.theme?.tokens ?? {}) };
}

export function applyOrbBranding(payload: BrandingLike | null | undefined): void {
  if (typeof document === "undefined") return;
  const mode = payload?.theme?.mode ?? "dark";
  // The orb is always a dark HUD over the desktop; a light palette still
  // drives the accent colours, but the glass stays dark.
  setThemeMode(mode === "light" ? "dark" : mode);
  document.documentElement.dataset.palette = payload?.theme?.paletteId || DEFAULT_PALETTE_ID;
  clearThemeOverrides();
  applyThemeOverrides(orbThemeTokens(payload));
}

export function readCachedOrbBranding(): BrandingLike | null {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(BRANDING_CACHE_KEY);
    const parsed = raw ? (JSON.parse(raw) as BrandingLike) : null;
    return parsed?.theme ? parsed : null;
  } catch {
    return null;
  }
}

/** First paint, before the gateway answers. */
export function applyCachedOrbBranding(): void {
  applyOrbBranding(readCachedOrbBranding());
}
