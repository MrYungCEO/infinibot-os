/**
 * surfaces.ts — floor / wall material keys used by presets + the editor swatches.
 * Pure data. `base` is the hex fallback an engine can use when it does not
 * know a key; `pattern` tells a procedural texture generator what to draw.
 */
export type SurfacePattern =
  | "herringbone"
  | "planks"
  | "carpet"
  | "marble"
  | "concrete"
  | "tile"
  | "grass"
  | "water"
  | "stone"
  | "plaster"
  | "panel"
  | "slats";

export interface SurfaceSwatch {
  key: string;
  label: string;
  base: string;
  accent: string;
  pattern: SurfacePattern;
  use: "floor" | "wall" | "both";
  roughness: number;
  metalness?: number;
}

export const SURFACES: readonly SurfaceSwatch[] = [
  // Keys mirror the engine's material library (branch A materials.ts) so every
  // value renders natively there; `base`/`pattern` drive B's preview renderer.
  { key: "herringbone-oak", label: "Herringbone oak", base: "#b07a46", accent: "#8a5a30", pattern: "herringbone", use: "floor", roughness: 0.5 },
  { key: "herringbone-walnut", label: "Herringbone walnut", base: "#6b4228", accent: "#4a2c18", pattern: "herringbone", use: "floor", roughness: 0.45 },
  { key: "oak", label: "Oak planks", base: "#b9874f", accent: "#8a6034", pattern: "planks", use: "both", roughness: 0.5 },
  { key: "light-oak", label: "Light oak", base: "#d2aa77", accent: "#b08a58", pattern: "planks", use: "both", roughness: 0.5 },
  { key: "walnut", label: "Walnut", base: "#5c3a24", accent: "#3e2616", pattern: "planks", use: "both", roughness: 0.4 },
  { key: "mahogany", label: "Mahogany", base: "#5a2318", accent: "#3e150c", pattern: "planks", use: "both", roughness: 0.35 },
  { key: "teak", label: "Teak", base: "#9a6a3c", accent: "#6e4520", pattern: "planks", use: "both", roughness: 0.55 },
  { key: "red-carpet", label: "Red carpet", base: "#681b1d", accent: "#5c0d10", pattern: "carpet", use: "floor", roughness: 1 },
  { key: "blue-carpet", label: "Navy carpet", base: "#22324f", accent: "#121a30", pattern: "carpet", use: "floor", roughness: 1 },
  { key: "grey-carpet", label: "Charcoal carpet", base: "#4a4a50", accent: "#333338", pattern: "carpet", use: "floor", roughness: 1 },
  { key: "green-carpet", label: "Green carpet", base: "#1f4a33", accent: "#143322", pattern: "carpet", use: "floor", roughness: 1 },
  { key: "marble", label: "White marble", base: "#e9e6e1", accent: "#a69e90", pattern: "marble", use: "both", roughness: 0.12 },
  { key: "black-marble", label: "Nero marquina", base: "#18181a", accent: "#c9a75a", pattern: "marble", use: "both", roughness: 0.1 },
  { key: "concrete", label: "Concrete", base: "#8b8986", accent: "#76756f", pattern: "concrete", use: "both", roughness: 0.85 },
  { key: "polished-concrete", label: "Polished concrete", base: "#6f6d6a", accent: "#5a5855", pattern: "concrete", use: "both", roughness: 0.3 },
  { key: "tile", label: "Limestone tile", base: "#e8e4dc", accent: "#c9c2b4", pattern: "tile", use: "both", roughness: 0.25 },
  { key: "checker-tile", label: "Checker tile", base: "#dddddd", accent: "#2a2a2c", pattern: "tile", use: "floor", roughness: 0.25 },
  { key: "pool-tile", label: "Pool tile", base: "#2aa7c9", accent: "#7fd3e6", pattern: "tile", use: "both", roughness: 0.2 },
  { key: "stone", label: "Travertine stone", base: "#a59c8c", accent: "#857c6c", pattern: "stone", use: "both", roughness: 0.8 },
  { key: "grass", label: "Lawn", base: "#44512f", accent: "#333f24", pattern: "grass", use: "floor", roughness: 0.95 },
  { key: "plaster", label: "White plaster", base: "#ddd6c8", accent: "#cdc5b5", pattern: "plaster", use: "wall", roughness: 0.9 },
  { key: "warm-plaster", label: "Warm plaster", base: "#c9b296", accent: "#b49d80", pattern: "plaster", use: "wall", roughness: 0.9 },
  { key: "dark-plaster", label: "Dark plaster", base: "#2b2b30", accent: "#1f1f23", pattern: "plaster", use: "wall", roughness: 0.85 },
  { key: "wood-panel", label: "Wood panelling", base: "#6b4528", accent: "#4a2e18", pattern: "panel", use: "wall", roughness: 0.5 },
  { key: "mahogany-panel", label: "Mahogany panelling", base: "#4d1d14", accent: "#341009", pattern: "panel", use: "wall", roughness: 0.4 },
  { key: "brick", label: "Exposed brick", base: "#8a4a32", accent: "#6a3526", pattern: "tile", use: "wall", roughness: 0.9 },
  { key: "rattan", label: "Rattan weave", base: "#b08a52", accent: "#8a6334", pattern: "slats", use: "both", roughness: 0.8 },
];

export const SURFACE_BY_KEY: ReadonlyMap<string, SurfaceSwatch> = new Map(SURFACES.map((s) => [s.key, s]));

export function isHexColor(v: string): boolean {
  return /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v);
}

/** A surface value is valid when it is a known key or a hex colour. */
export function isValidSurface(v: string): boolean {
  return SURFACE_BY_KEY.has(v) || isHexColor(v);
}

export function surfaceBaseColor(v: string): string {
  if (isHexColor(v)) return v;
  return SURFACE_BY_KEY.get(v)?.base ?? "#888888";
}
