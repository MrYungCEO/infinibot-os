/**
 * Office 3D material library — procedural PBR surfaces, no image downloads.
 *
 * Every floor / wall key from the shared contract ("herringbone-oak",
 * "red-carpet", "marble", "teak", "concrete", …) resolves to a cached
 * MeshStandard/MeshPhysical material whose colour + bump (and for some,
 * roughness) maps are painted once on a canvas. Geometry UVs are authored in
 * METRES (scene-builder scales them), so one texture serves every room and the
 * pattern density is constant across room sizes.
 *
 * Runs headless too (vitest/node): without `document` the maps are skipped and
 * plain colours are used, so the scene builder stays unit-testable.
 */
import * as THREE from "three";
import { disposePatterns, surfaceTexture } from "./native/patterns";
import { dress } from "./room-light";

const hasCanvas = (): boolean => typeof document !== "undefined" && typeof document.createElement === "function";

/** Deterministic PRNG (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

type Paint = (ctx: CanvasRenderingContext2D, size: number, bump: CanvasRenderingContext2D) => void;

interface SurfaceSpec {
  /** Metres covered by one texture tile. */
  tile: number;
  color: string;
  roughness: number;
  metalness?: number;
  bumpScale?: number;
  clearcoat?: number;
  sheen?: number;
  paint?: Paint;
  size?: number;
  /** Rotate the pattern 45° (herringbone laid diagonally to the walls). */
  rotate?: boolean;
}

function shade(hex: string, f: number): string {
  const c = new THREE.Color(hex);
  c.multiplyScalar(f);
  return `#${c.getHexString()}`;
}

const rattan = (seed: number): Paint => (ctx, S, bump) => {
  const r = rng(seed);
  ctx.fillStyle = "#b08a52";
  ctx.fillRect(0, 0, S, S);
  bump.fillStyle = "#808080";
  bump.fillRect(0, 0, S, S);
  const n = 16;
  const t = S / n;
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      const horiz = (i + j) % 2 === 0;
      ctx.fillStyle = shade("#c49a5c", 0.85 + r() * 0.25);
      if (horiz) ctx.fillRect(i * t, j * t + t * 0.15, t, t * 0.7);
      else ctx.fillRect(i * t + t * 0.15, j * t, t * 0.7, t);
      bump.fillStyle = "#c0c0c0";
      if (horiz) bump.fillRect(i * t, j * t + t * 0.15, t, t * 0.7);
      else bump.fillRect(i * t + t * 0.15, j * t, t * 0.7, t);
    }
};

/** Every named surface. Unknown keys fall back to a hex colour (if valid) or oak. */
export const SURFACES: Record<string, SurfaceSpec> = {
  "herringbone-oak": { tile: 3.2, rotate: true, color: "#b07a4a", roughness: 0.48, bumpScale: 1.2, clearcoat: 0.25 },
  "herringbone-walnut": { tile: 3.2, rotate: true, color: "#6b4228", roughness: 0.42, bumpScale: 1.2, clearcoat: 0.3 },
  oak: { tile: 3, color: "#b9874f", roughness: 0.5, bumpScale: 1 },
  "light-oak": { tile: 3, color: "#d2aa77", roughness: 0.5, bumpScale: 1 },
  walnut: { tile: 3, color: "#5c3a24", roughness: 0.4, bumpScale: 1, clearcoat: 0.35 },
  mahogany: { tile: 3, color: "#5a2318", roughness: 0.35, bumpScale: 1, clearcoat: 0.5 },
  teak: { tile: 3.2, color: "#9a6a3c", roughness: 0.55, bumpScale: 1.4 },
  "red-carpet": { tile: 2, color: "#56181b", roughness: 1, bumpScale: 0.6, sheen: 0.35 },
  "blue-carpet": { tile: 2, color: "#22324f", roughness: 1, bumpScale: 0.6, sheen: 0.4 },
  "grey-carpet": { tile: 2, color: "#4a4a50", roughness: 1, bumpScale: 0.6, sheen: 0.35 },
  "green-carpet": { tile: 2, color: "#1f4a33", roughness: 1, bumpScale: 0.6, sheen: 0.35 },
  marble: { tile: 3, color: "#d9d4cc", roughness: 0.18, bumpScale: 0.4, clearcoat: 0.6 },
  "black-marble": { tile: 3, color: "#18181a", roughness: 0.1, bumpScale: 0.4, clearcoat: 0.9 },
  concrete: { tile: 4, color: "#8b8986", roughness: 0.85, bumpScale: 0.6 },
  "polished-concrete": { tile: 4, color: "#6f6d6a", roughness: 0.3, bumpScale: 0.4, clearcoat: 0.4 },
  tile: { tile: 2.4, color: "#e8e4dc", roughness: 0.25, bumpScale: 0.8 },
  "checker-tile": { tile: 2.4, color: "#ddd", roughness: 0.25, bumpScale: 0.8 },
  "pool-tile": { tile: 1.6, color: "#2aa7c9", roughness: 0.2, bumpScale: 0.8 },
  stone: { tile: 3, color: "#a59c8c", roughness: 0.8, bumpScale: 1.2 },
  grass: { tile: 7, color: "#36502a", roughness: 0.95, bumpScale: 1.2 },
  plaster: { tile: 3, color: "#ddd6c8", roughness: 0.9, bumpScale: 0.3 },
  "warm-plaster": { tile: 3, color: "#c9b296", roughness: 0.9, bumpScale: 0.3 },
  "dark-plaster": { tile: 3, color: "#2b2b30", roughness: 0.85, bumpScale: 0.3 },
  "wood-panel": { tile: 2.4, color: "#6b4528", roughness: 0.5, bumpScale: 1 },
  "mahogany-panel": { tile: 2.4, color: "#4d1d14", roughness: 0.4, bumpScale: 1, clearcoat: 0.4 },
  brick: { tile: 3, color: "#8a4a32", roughness: 0.9, bumpScale: 1.5 },
  rattan: { tile: 1, color: "#b08a52", roughness: 0.8, bumpScale: 1.2, paint: rattan(93) },
};

const cache = new Map<string, THREE.Material>();
const texCache = new Map<string, { map: THREE.Texture; bump: THREE.Texture } | null>();

function paintTextures(key: string, spec: SurfaceSpec, anisotropy: number): { map: THREE.Texture; bump: THREE.Texture } | null {
  if (texCache.has(key)) return texCache.get(key)!;
  if (!spec.paint || !hasCanvas()) {
    texCache.set(key, null);
    return null;
  }
  const S = spec.size ?? 512;
  const c = document.createElement("canvas");
  c.width = c.height = S;
  const b = document.createElement("canvas");
  b.width = b.height = S;
  const ctx = c.getContext("2d");
  const bctx = b.getContext("2d");
  if (!ctx || !bctx) {
    texCache.set(key, null);
    return null;
  }
  ctx.fillStyle = spec.color;
  ctx.fillRect(0, 0, S, S);
  spec.paint(ctx, S, bctx);
  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  const bump = new THREE.CanvasTexture(b);
  for (const t of [map, bump]) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = anisotropy;
    t.repeat.set(1 / spec.tile, 1 / spec.tile);
    if (spec.rotate) t.rotation = Math.PI / 4;
    t.needsUpdate = true;
  }
  const out = { map, bump };
  texCache.set(key, out);
  return out;
}

/** Floors and walls painted by the GPU (same painter as the phone); woven rattan keeps its canvas. */
function surfaceMaps(key: string, spec: SurfaceSpec, anisotropy: number): { map: THREE.Texture; bump: THREE.Texture } | null {
  if (!hasCanvas() || key === "rattan") return paintTextures(key, spec, anisotropy);
  const map = surfaceTexture(key, true).tex;
  map.repeat.set(1 / spec.tile, 1 / spec.tile);
  if (spec.rotate) map.rotation = Math.PI / 4;
  map.anisotropy = anisotropy;
  return { map, bump: map };
}

let maxAniso = 8;
export function setMaxAnisotropy(n: number): void {
  maxAniso = Math.max(1, Math.min(16, n));
}

export function isHexColor(s: string | undefined | null): s is string {
  return !!s && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(s.trim());
}

/** Resolve a floor/wall surface key (or hex) to a shared PBR material. UVs must be in metres. */
export function surfaceMaterial(key: string | undefined, fallback = "herringbone-oak"): THREE.Material {
  const k = (key ?? "").trim() || fallback;
  const hit = cache.get(k);
  if (hit) return hit;
  let mat: THREE.Material;
  if (isHexColor(k)) {
    mat = new THREE.MeshStandardMaterial({ color: k, roughness: 0.75, metalness: 0 });
  } else {
    const spec = SURFACES[k] ?? SURFACES[fallback]!;
    const tex = surfaceMaps(k in SURFACES ? k : fallback, spec, maxAniso);
    const usePhysical = (spec.clearcoat ?? 0) > 0 || (spec.sheen ?? 0) > 0;
    const params: THREE.MeshPhysicalMaterialParameters = {
      color: tex ? 0xffffff : spec.color,
      roughness: spec.roughness,
      metalness: spec.metalness ?? 0,
      map: tex?.map ?? null,
      bumpMap: tex?.bump ?? null,
      bumpScale: (spec.bumpScale ?? 1) * (tex?.map === tex?.bump ? 0.55 : 1),
    };
    if (usePhysical) {
      mat = new THREE.MeshPhysicalMaterial({
        ...params,
        clearcoat: spec.clearcoat ?? 0,
        clearcoatRoughness: 0.25,
        sheen: spec.sheen ?? 0,
        sheenRoughness: 0.8,
        sheenColor: new THREE.Color(spec.color).multiplyScalar(1.4),
      });
    } else mat = new THREE.MeshStandardMaterial(params);
  }
  mat.name = `surface:${k}`;
  dress(mat);
  cache.set(k, mat);
  return mat;
}

// ── Shared "prop" materials used by furniture builders ──────────────────────

export type PropMaterialKey =
  | "wood" | "dark-wood" | "light-wood" | "mahogany" | "teak"
  | "metal" | "chrome" | "brass" | "gold" | "black-metal"
  | "plastic-black" | "plastic-white" | "fabric-grey" | "fabric-red" | "fabric-cream" | "fabric-blue" | "leather-black" | "leather-brown" | "velvet-green"
  | "felt-green" | "felt-blue" | "glass" | "screen" | "screen-off" | "ceramic" | "marble" | "black-marble" | "stone"
  | "leaf" | "leaf-dark" | "soil" | "pot" | "paper" | "cork" | "rubber" | "water" | "sand" | "rattan" | "emissive-warm" | "emissive-cool";

const PROPS: Record<PropMaterialKey, () => THREE.Material> = {
  wood: () => new THREE.MeshStandardMaterial({ color: 0x8a5a33, roughness: 0.55 }),
  "dark-wood": () => new THREE.MeshPhysicalMaterial({ color: 0x3e2617, roughness: 0.4, clearcoat: 0.4, clearcoatRoughness: 0.3 }),
  "light-wood": () => new THREE.MeshStandardMaterial({ color: 0xc9a06b, roughness: 0.55 }),
  mahogany: () => new THREE.MeshPhysicalMaterial({ color: 0x5a1f14, roughness: 0.35, clearcoat: 0.6, clearcoatRoughness: 0.2 }),
  teak: () => new THREE.MeshStandardMaterial({ color: 0x96643a, roughness: 0.6 }),
  metal: () => new THREE.MeshStandardMaterial({ color: 0x9a9da3, roughness: 0.35, metalness: 0.85 }),
  chrome: () => new THREE.MeshStandardMaterial({ color: 0xe6e8ec, roughness: 0.08, metalness: 1 }),
  brass: () => new THREE.MeshStandardMaterial({ color: 0xc9a24f, roughness: 0.25, metalness: 1 }),
  gold: () => new THREE.MeshStandardMaterial({ color: 0xe0b84a, roughness: 0.18, metalness: 1 }),
  "black-metal": () => new THREE.MeshStandardMaterial({ color: 0x1b1c1f, roughness: 0.45, metalness: 0.7 }),
  "plastic-black": () => new THREE.MeshStandardMaterial({ color: 0x141416, roughness: 0.4 }),
  "plastic-white": () => new THREE.MeshStandardMaterial({ color: 0xe9e9ea, roughness: 0.35 }),
  "fabric-grey": () => new THREE.MeshPhysicalMaterial({ color: 0x5b5e66, roughness: 0.95, sheen: 0.6, sheenRoughness: 0.7, sheenColor: 0x9a9ea8 }),
  "fabric-red": () => new THREE.MeshPhysicalMaterial({ color: 0x8b1e22, roughness: 0.95, sheen: 0.6, sheenRoughness: 0.7, sheenColor: 0xd05050 }),
  "fabric-cream": () => new THREE.MeshPhysicalMaterial({ color: 0xd9cdb4, roughness: 0.95, sheen: 0.5, sheenRoughness: 0.7, sheenColor: 0xffffff }),
  "fabric-blue": () => new THREE.MeshPhysicalMaterial({ color: 0x27406b, roughness: 0.95, sheen: 0.6, sheenRoughness: 0.7, sheenColor: 0x6a8ad0 }),
  "leather-black": () => new THREE.MeshPhysicalMaterial({ color: 0x18171a, roughness: 0.45, clearcoat: 0.3, clearcoatRoughness: 0.5 }),
  "leather-brown": () => new THREE.MeshPhysicalMaterial({ color: 0x6a3a1e, roughness: 0.45, clearcoat: 0.3, clearcoatRoughness: 0.5 }),
  "velvet-green": () => new THREE.MeshPhysicalMaterial({ color: 0x1d4d3a, roughness: 0.9, sheen: 1, sheenRoughness: 0.5, sheenColor: 0x5fbf90 }),
  "felt-green": () => new THREE.MeshPhysicalMaterial({ color: 0x1f7a3e, roughness: 1, sheen: 0.4, sheenColor: 0x4fc070 }),
  "felt-blue": () => new THREE.MeshPhysicalMaterial({ color: 0x1f4f8a, roughness: 1, sheen: 0.4, sheenColor: 0x4f80c0 }),
  glass: () => new THREE.MeshPhysicalMaterial({ color: 0xcfe6ee, roughness: 0.04, metalness: 0, transparent: true, opacity: 0.16, envMapIntensity: 1.5, depthWrite: false, side: THREE.DoubleSide }),
  screen: () => new THREE.MeshStandardMaterial({ color: 0x0b0d12, emissive: 0x4aa3ff, emissiveIntensity: 1.2, roughness: 0.2 }),
  "screen-off": () => new THREE.MeshStandardMaterial({ color: 0x050507, roughness: 0.15, metalness: 0.3 }),
  ceramic: () => new THREE.MeshPhysicalMaterial({ color: 0xf4f1ea, roughness: 0.2, clearcoat: 0.6 }),
  marble: () => surfaceMaterial("marble"),
  "black-marble": () => surfaceMaterial("black-marble"),
  stone: () => new THREE.MeshStandardMaterial({ color: 0x8f877a, roughness: 0.85 }),
  leaf: () => new THREE.MeshStandardMaterial({ color: 0x3f8a3a, roughness: 0.6, side: THREE.DoubleSide }),
  "leaf-dark": () => new THREE.MeshStandardMaterial({ color: 0x255e2a, roughness: 0.65, side: THREE.DoubleSide }),
  soil: () => new THREE.MeshStandardMaterial({ color: 0x2b1d12, roughness: 1 }),
  pot: () => new THREE.MeshPhysicalMaterial({ color: 0x1d1d20, roughness: 0.35, clearcoat: 0.5 }),
  paper: () => new THREE.MeshStandardMaterial({ color: 0xf1ede4, roughness: 0.9 }),
  cork: () => new THREE.MeshStandardMaterial({ color: 0xa87b4f, roughness: 1 }),
  rubber: () => new THREE.MeshStandardMaterial({ color: 0x101010, roughness: 0.9 }),
  water: () => new THREE.MeshPhysicalMaterial({ color: 0x1aa0c8, roughness: 0.05, metalness: 0, transmission: 0, transparent: true, opacity: 0.78, clearcoat: 1, clearcoatRoughness: 0.05, envMapIntensity: 2 }),
  sand: () => new THREE.MeshStandardMaterial({ color: 0xdcc8a0, roughness: 1 }),
  rattan: () => surfaceMaterial("rattan"),
  "emissive-warm": () => new THREE.MeshStandardMaterial({ color: 0xffe2b0, emissive: 0xffc070, emissiveIntensity: 1.8, roughness: 0.5 }),
  "emissive-cool": () => new THREE.MeshStandardMaterial({ color: 0xd8ecff, emissive: 0xdcecff, emissiveIntensity: 0.45, roughness: 0.5 }),
};

const propCache = new Map<string, THREE.Material>();

/** Shared prop material (or a tinted variant when `color` is a hex override). */
export function propMaterial(key: PropMaterialKey, color?: string): THREE.Material {
  const ck = color && isHexColor(color) ? `${key}|${color.toLowerCase()}` : key;
  const hit = propCache.get(ck);
  if (hit) return hit;
  let m = PROPS[key]();
  if (ck !== key) {
    m = m.clone();
    (m as THREE.MeshStandardMaterial).color?.set(color!);
    (m as THREE.MeshStandardMaterial).map = null;
  }
  m.name = `prop:${ck}`;
  dress(m);
  propCache.set(ck, m);
  return m;
}

/** Ad-hoc colour material (cached by hex + roughness/metal). */
export function colorMaterial(hex: string | number, roughness = 0.6, metalness = 0, emissive?: number, emissiveIntensity = 1): THREE.MeshStandardMaterial {
  const k = `c|${hex}|${roughness}|${metalness}|${emissive ?? ""}|${emissiveIntensity}`;
  const hit = propCache.get(k);
  if (hit) return hit as THREE.MeshStandardMaterial;
  const m = new THREE.MeshStandardMaterial({ color: hex, roughness, metalness });
  if (emissive != null) {
    m.emissive.set(emissive);
    m.emissiveIntensity = emissiveIntensity;
  }
  m.name = `color:${hex}`;
  dress(m);
  propCache.set(k, m);
  return m;
}

/** Dispose every cached material + texture (scene unmount). */
export function disposeMaterialLibrary(): void {
  for (const m of [...cache.values(), ...propCache.values()]) m.dispose();
  disposePatterns();
  for (const t of texCache.values()) {
    t?.map.dispose();
    t?.bump.dispose();
  }
  cache.clear();
  propCache.clear();
  texCache.clear();
}
