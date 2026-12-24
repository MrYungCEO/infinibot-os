/**
 * three-kit.ts — shared PBR materials, procedural textures and geometry helpers
 * for the preset furniture builders. Materials are cached per key so a room of
 * 40 desks shares a handful of GPU programs.
 */
import * as THREE from "three";
import { dress } from "../room-light";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { SURFACE_BY_KEY, isHexColor, type SurfaceSwatch } from "./surfaces";

const hasDom = typeof document !== "undefined";

// ── procedural textures ─────────────────────────────────────────────────────

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] | null {
  if (!hasDom) return null;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d");
  return ctx ? [c, ctx] : null;
}

function seeded(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function toTexture(c: HTMLCanvasElement, repeat = 1, srgb = true): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat, repeat);
  t.anisotropy = 4;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const texCache = new Map<string, THREE.Texture | null>();
function cachedTex(key: string, make: () => THREE.Texture | null): THREE.Texture | null {
  if (!texCache.has(key)) texCache.set(key, make());
  return texCache.get(key) ?? null;
}

export function woodTexture(base: string, grain: string, seed = 7): THREE.Texture | null {
  return cachedTex(`wood:${base}:${grain}`, () => {
    const cv = canvas(256, 256);
    if (!cv) return null;
    const [c, ctx] = cv;
    const r = seeded(seed);
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 70; i++) {
      ctx.strokeStyle = grain;
      ctx.globalAlpha = 0.08 + r() * 0.22;
      ctx.lineWidth = 0.6 + r() * 2.2;
      ctx.beginPath();
      const y = r() * 256;
      ctx.moveTo(0, y);
      for (let x = 0; x <= 256; x += 16) ctx.lineTo(x, y + Math.sin(x / 40 + i) * (2 + r() * 4));
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    return toTexture(c);
  });
}

export function marbleTexture(base: string, vein: string, seed = 3): THREE.Texture | null {
  return cachedTex(`marble:${base}:${vein}`, () => {
    const cv = canvas(512, 512);
    if (!cv) return null;
    const [c, ctx] = cv;
    const r = seeded(seed);
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, 512, 512);
    for (let i = 0; i < 14; i++) {
      ctx.strokeStyle = vein;
      ctx.globalAlpha = 0.15 + r() * 0.45;
      ctx.lineWidth = 0.5 + r() * 2.5;
      ctx.beginPath();
      let x = r() * 512;
      let y = 0;
      ctx.moveTo(x, y);
      while (y < 512) {
        x += (r() - 0.5) * 60;
        y += 12 + r() * 30;
        ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    return toTexture(c);
  });
}

export function patternTexture(s: SurfaceSwatch): THREE.Texture | null {
  return cachedTex(`surf:${s.key}`, () => {
    const cv = canvas(512, 512);
    if (!cv) return null;
    const [c, ctx] = cv;
    const r = seeded(s.key.length * 97);
    ctx.fillStyle = s.base;
    ctx.fillRect(0, 0, 512, 512);
    switch (s.pattern) {
      case "herringbone": {
        const pw = 128;
        const ph = 32;
        for (let y = -pw; y < 512 + pw; y += ph) {
          for (let x = -pw; x < 512 + pw; x += pw) {
            for (const dir of [1, -1]) {
              ctx.save();
              ctx.translate(x + (dir > 0 ? 0 : ph), y);
              ctx.rotate((dir * Math.PI) / 4);
              const shade = r() * 0.22;
              ctx.fillStyle = s.accent;
              ctx.globalAlpha = shade;
              ctx.fillRect(0, 0, pw * 0.7, ph * 0.9);
              ctx.globalAlpha = 0.35;
              ctx.strokeStyle = "#2a1a0e";
              ctx.strokeRect(0, 0, pw * 0.7, ph * 0.9);
              ctx.restore();
            }
          }
        }
        break;
      }
      case "planks":
      case "slats": {
        const ph = s.pattern === "slats" ? 24 : 48;
        for (let y = 0; y < 512; y += ph) {
          ctx.globalAlpha = 0.1 + r() * 0.2;
          ctx.fillStyle = s.accent;
          ctx.fillRect(0, y, 512, ph);
          ctx.globalAlpha = 0.5;
          ctx.fillStyle = "#1d120a";
          ctx.fillRect(0, y, 512, s.pattern === "slats" ? 4 : 2);
          if (s.pattern === "planks") ctx.fillRect(r() * 512, y, 2, ph);
        }
        break;
      }
      case "carpet": {
        for (let i = 0; i < 9000; i++) {
          ctx.globalAlpha = 0.12;
          ctx.fillStyle = r() > 0.5 ? s.accent : "#000";
          ctx.fillRect(r() * 512, r() * 512, 2, 2);
        }
        ctx.globalAlpha = 0.12;
        ctx.strokeStyle = "#e0b04a";
        ctx.lineWidth = 2;
        for (let y = 32; y < 512; y += 128) {
          for (let x = 32; x < 512; x += 128) {
            ctx.beginPath();
            ctx.moveTo(x, y - 14);
            ctx.lineTo(x + 14, y);
            ctx.lineTo(x, y + 14);
            ctx.lineTo(x - 14, y);
            ctx.closePath();
            ctx.stroke();
          }
        }
        break;
      }
      case "marble": {
        const m = marbleTexture(s.base, s.accent)?.image as HTMLCanvasElement | undefined;
        if (m) ctx.drawImage(m, 0, 0, 512, 512);
        ctx.globalAlpha = 0.25;
        ctx.strokeStyle = s.accent;
        for (let i = 0; i <= 512; i += 128) {
          ctx.beginPath();
          ctx.moveTo(i, 0);
          ctx.lineTo(i, 512);
          ctx.moveTo(0, i);
          ctx.lineTo(512, i);
          ctx.stroke();
        }
        break;
      }
      case "tile":
      case "stone": {
        const ts = s.pattern === "tile" ? 64 : 96;
        for (let y = 0; y < 512; y += ts) {
          for (let x = 0; x < 512; x += ts) {
            ctx.globalAlpha = 0.08 + r() * 0.18;
            ctx.fillStyle = s.accent;
            ctx.fillRect(x + 2, y + 2, ts - 4, ts - 4);
          }
        }
        ctx.globalAlpha = 0.4;
        ctx.strokeStyle = "#00000055";
        for (let i = 0; i <= 512; i += ts) {
          ctx.beginPath();
          ctx.moveTo(i, 0);
          ctx.lineTo(i, 512);
          ctx.moveTo(0, i);
          ctx.lineTo(512, i);
          ctx.stroke();
        }
        break;
      }
      case "grass": {
        for (let i = 0; i < 14000; i++) {
          ctx.globalAlpha = 0.25;
          ctx.fillStyle = r() > 0.5 ? s.accent : "#5c9a44";
          ctx.fillRect(r() * 512, r() * 512, 1.5, 4);
        }
        break;
      }
      case "water": {
        const g = ctx.createLinearGradient(0, 0, 512, 512);
        g.addColorStop(0, s.base);
        g.addColorStop(1, s.accent);
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, 512, 512);
        ctx.strokeStyle = "#ffffff";
        for (let i = 0; i < 80; i++) {
          ctx.globalAlpha = 0.06 + r() * 0.1;
          ctx.beginPath();
          const x = r() * 512;
          const y = r() * 512;
          ctx.ellipse(x, y, 20 + r() * 40, 4 + r() * 6, 0, 0, Math.PI * 2);
          ctx.stroke();
        }
        break;
      }
      case "panel": {
        for (let x = 0; x < 512; x += 128) {
          ctx.globalAlpha = 0.6;
          ctx.strokeStyle = s.accent;
          ctx.lineWidth = 3;
          ctx.strokeRect(x + 12, 16, 104, 480);
        }
        break;
      }
      default: {
        for (let i = 0; i < 4000; i++) {
          ctx.globalAlpha = 0.05;
          ctx.fillStyle = r() > 0.5 ? s.accent : "#ffffff";
          ctx.fillRect(r() * 512, r() * 512, 3, 3);
        }
      }
    }
    ctx.globalAlpha = 1;
    return toTexture(c, 1);
  });
}

/** Canvas texture with text, e.g. a ticker tape or sign. Cached per key. */
export function textTexture(
  key: string,
  w: number,
  h: number,
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
): THREE.Texture | null {
  return cachedTex(`text:${key}`, () => {
    const cv = canvas(w, h);
    if (!cv) return null;
    draw(cv[1], w, h);
    const t = toTexture(cv[0], 1);
    t.wrapT = THREE.ClampToEdgeWrapping;
    return t;
  });
}

// ── materials ───────────────────────────────────────────────────────────────

const matCache = new Map<string, THREE.Material>();
function cachedMat<T extends THREE.Material>(key: string, make: () => T): T {
  let m = matCache.get(key) as T | undefined;
  if (!m) {
    m = make();
    matCache.set(key, m);
  }
  return m;
}

/** The name says which grain to lay over the colour. */
function named<T extends THREE.Material>(m: T, key: string): T {
  m.name = `kit:${key}`;
  return dress(m);
}

export function std(
  key: string,
  p: THREE.MeshStandardMaterialParameters,
): THREE.MeshStandardMaterial {
  return cachedMat(`std:${key}`, () => named(new THREE.MeshStandardMaterial(p), key));
}

export function phys(key: string, p: THREE.MeshPhysicalMaterialParameters): THREE.MeshPhysicalMaterial {
  return cachedMat(`phys:${key}`, () => named(new THREE.MeshPhysicalMaterial(p), key));
}

/** Textured when a canvas exists, else the texture's base colour (tests, native bundle). */
const mapped = (map: THREE.Texture | null, base: string) => ({ color: map ? "#ffffff" : base, map });

export const M = {
  mahogany: () => std("mahogany", { ...mapped(woodTexture("#5c2414", "#2c0d05"), "#5c2414"), roughness: 0.38, metalness: 0.02 }),
  walnut: () => std("walnut", { ...mapped(woodTexture("#4a3020", "#22140a"), "#4a3020"), roughness: 0.45 }),
  oak: () => std("oak", { ...mapped(woodTexture("#b08458", "#7a5532"), "#b08458"), roughness: 0.55 }),
  teak: () => std("teak", { ...mapped(woodTexture("#9a6634", "#5e3a17"), "#9a6634"), roughness: 0.6 }),
  ebony: () => std("ebony", { color: "#16110e", roughness: 0.3, metalness: 0.05 }),
  brass: () => std("brass", { color: "#c9a24a", roughness: 0.28, metalness: 1 }),
  gold: () => std("gold", { color: "#d8b25a", roughness: 0.18, metalness: 1 }),
  bronze: () => std("bronze", { color: "#6e4a26", roughness: 0.35, metalness: 0.9 }),
  chrome: () => std("chrome", { color: "#d9dde2", roughness: 0.12, metalness: 1 }),
  blackMetal: () => std("blackMetal", { color: "#1a1a1d", roughness: 0.4, metalness: 0.8 }),
  graphite: () => std("graphite", { color: "#2b2c30", roughness: 0.55, metalness: 0.3 }),
  whiteLacquer: () => std("whiteLacquer", { color: "#f1ede6", roughness: 0.25 }),
  oxblood: () => std("oxblood", { color: "#4a1210", roughness: 0.42, metalness: 0.05 }),
  blackLeather: () => std("blackLeather", { color: "#131315", roughness: 0.45 }),
  tanLeather: () => std("tanLeather", { color: "#8a5530", roughness: 0.5 }),
  greenFelt: () => std("greenFelt", { color: "#1f6b3a", roughness: 0.95 }),
  marble: () => std("marble", { ...mapped(marbleTexture("#ece7df", "#a69e90"), "#ece7df"), roughness: 0.15 }),
  blackMarble: () => std("blackMarble", { ...mapped(marbleTexture("#141416", "#9b8a62"), "#141416"), roughness: 0.12 }),
  travertine: () => std("travertine", { color: "#d9c8a8", roughness: 0.6 }),
  rattan: () => std("rattan", { color: "#c49a5c", roughness: 0.8 }),
  linen: () => std("linen", { color: "#efe7d6", roughness: 0.95 }),
  cushionTeal: () => std("cushionTeal", { color: "#2f6f6a", roughness: 0.95 }),
  cushionSaffron: () => std("cushionSaffron", { color: "#d08a2c", roughness: 0.95 }),
  velvetNavy: () => std("velvetNavy", { color: "#1c2340", roughness: 0.85 }),
  velvetRed: () => std("velvetRed", { color: "#6a0f14", roughness: 0.85 }),
  boucle: () => std("boucle", { color: "#e9e2d4", roughness: 1 }),
  fabricGrey: () => std("fabricGrey", { color: "#55585e", roughness: 0.95 }),
  leaf: () => std("leaf", { color: "#24592a", roughness: 0.55, side: THREE.DoubleSide }),
  leafLight: () => std("leafLight", { color: "#3f7f35", roughness: 0.55, side: THREE.DoubleSide }),
  palmTrunk: () => std("palmTrunk", { color: "#7a6146", roughness: 0.95 }),
  terracotta: () => std("terracotta", { color: "#a85a3a", roughness: 0.85 }),
  ceramicWhite: () => std("ceramicWhite", { color: "#f3f1ec", roughness: 0.3 }),
  soil: () => std("soil", { color: "#3b2a1c", roughness: 1 }),
  stone: () => std("stone", { color: "#8f8a80", roughness: 0.85 }),
  hedge: () => std("hedge", { color: "#2c5a28", roughness: 0.95 }),
  screenOff: () => std("screenOff", { color: "#07090c", roughness: 0.15, metalness: 0.4 }),
  water: () =>
    phys("water", {
      color: "#2bb3cf",
      roughness: 0.05,
      metalness: 0.1,
      transparent: true,
      opacity: 0.82,
      clearcoat: 1,
      clearcoatRoughness: 0.05,
    }),
  poolTile: () => std("poolTile", { color: "#3fa7c4", roughness: 0.3 }),
  glass: () =>
    phys("glass", {
      color: "#cfe6f2",
      roughness: 0.05,
      metalness: 0,
      transparent: true,
      opacity: 0.22,
      clearcoat: 1,
      depthWrite: false,
    }),
  crystal: () =>
    phys("crystal", {
      color: "#fff7e6",
      roughness: 0.02,
      transparent: true,
      opacity: 0.7,
      emissive: "#ffe2a8",
      emissiveIntensity: 0.6,
    }),
  warmGlow: () => std("warmGlow", { color: "#ffe2a8", emissive: "#ffcf73", emissiveIntensity: 2.2 }),
  greenGlass: () =>
    std("greenGlass", { color: "#1f7a3c", emissive: "#2fa84f", emissiveIntensity: 0.9, roughness: 0.2, transparent: true, opacity: 0.92 }),
  fire: () => std("fire", { color: "#ff9a3c", emissive: "#ff6a14", emissiveIntensity: 3, transparent: true, opacity: 0.9 }),
  roofTile: () => std("roofTile", { color: "#7a3524", roughness: 0.75 }),
  paper: () => std("paper", { color: "#f7ecd2", emissive: "#ffb85c", emissiveIntensity: 1.4, roughness: 0.9 }),
  frangipani: () => std("frangipani", { color: "#fff8ec", emissive: "#fff1c9", emissiveIntensity: 0.15, roughness: 0.7 }),
  pink: () => std("pink", { color: "#f2a3b8", roughness: 0.7 }),
};

/** Colour override material (furniture `color`). */
export function tinted(base: THREE.MeshStandardMaterial, color: string | undefined): THREE.MeshStandardMaterial {
  if (!color || !isHexColor(color)) return base;
  return cachedMat(`tint:${base.uuid}:${color}`, () => {
    const m = base.clone();
    m.map = null;
    m.color = new THREE.Color(color);
    return m;
  });
}

export function surfaceMaterial(value: string, repeat = 1): THREE.MeshStandardMaterial {
  if (isHexColor(value)) return std(`hex:${value}`, { color: value, roughness: 0.7 });
  const s = SURFACE_BY_KEY.get(value);
  if (!s) return std("surf:unknown", { color: "#888888", roughness: 0.8 });
  return cachedMat(`surface:${s.key}:${repeat}`, () => {
    const tex = patternTexture(s);
    let map: THREE.Texture | null = null;
    if (tex) {
      map = tex.clone();
      map.needsUpdate = true;
      map.repeat.set(repeat, repeat);
    }
    return new THREE.MeshStandardMaterial({
      color: map ? "#ffffff" : s.base,
      map,
      roughness: s.roughness,
      metalness: s.metalness ?? 0,
    });
  });
}

// ── geometry helpers ────────────────────────────────────────────────────────

export function rbox(w: number, h: number, d: number, m: THREE.Material, r = 0.02): THREE.Mesh {
  const radius = Math.min(r, w / 2 - 0.001, h / 2 - 0.001, d / 2 - 0.001);
  const g = radius > 0.004 ? new RoundedBoxGeometry(w, h, d, 2, radius) : new THREE.BoxGeometry(w, h, d);
  return new THREE.Mesh(g, m);
}

export function cyl(rt: number, rb: number, h: number, m: THREE.Material, seg = 24): THREE.Mesh {
  return new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), m);
}

export function sphere(r: number, m: THREE.Material, seg = 20): THREE.Mesh {
  return new THREE.Mesh(new THREE.SphereGeometry(r, seg, Math.max(8, seg * 0.6)), m);
}

export function torus(r: number, tube: number, m: THREE.Material, arc = Math.PI * 2): THREE.Mesh {
  return new THREE.Mesh(new THREE.TorusGeometry(r, tube, 10, 32, arc), m);
}

/** Revolve a profile [[radius, y], …] around Y. */
export function lathe(profile: Array<[number, number]>, m: THREE.Material, seg = 32): THREE.Mesh {
  return new THREE.Mesh(new THREE.LatheGeometry(profile.map(([x, y]) => new THREE.Vector2(x, y)), seg), m);
}

export function plane(w: number, h: number, m: THREE.Material): THREE.Mesh {
  return new THREE.Mesh(new THREE.PlaneGeometry(w, h), m);
}

export function at<T extends THREE.Object3D>(o: T, x: number, y: number, z: number, ry = 0, rx = 0, rz = 0): T {
  o.position.set(x, y, z);
  o.rotation.set(rx, ry, rz);
  return o;
}

export function grp(...children: THREE.Object3D[]): THREE.Group {
  const g = new THREE.Group();
  for (const c of children) g.add(c);
  return g;
}

/** Turn on shadows for every mesh except glass / emissive light cards. */
export function finish(o: THREE.Object3D, name?: string): THREE.Object3D {
  o.traverse((c) => {
    const mesh = c as THREE.Mesh;
    if (!mesh.isMesh) return;
    const mat = mesh.material as THREE.Material & { transparent?: boolean };
    mesh.castShadow = !mat.transparent;
    mesh.receiveShadow = true;
  });
  if (name) o.name = name;
  return o;
}

/** A tapered leg set at the four corners of a w x d top. */
export function legs4(
  w: number,
  d: number,
  h: number,
  m: THREE.Material,
  inset = 0.06,
  rTop = 0.03,
  rBot = 0.02,
): THREE.Group {
  const g = new THREE.Group();
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      g.add(at(cyl(rTop, rBot, h, m, 12), sx * (w / 2 - inset), h / 2, sz * (d / 2 - inset)));
    }
  }
  return g;
}

/** Leaf blade: pointed, folded along the midrib, arching over under its own weight. */
export function leafBlade(len: number, width: number, m: THREE.Material, droop = 0.35): THREE.Mesh {
  const g = new THREE.PlaneGeometry(1, 1, 2, 6);
  const pos = g.attributes.position as THREE.BufferAttribute;
  const bend = 0.7 + droop * 1.9;
  for (let i = 0; i < pos.count; i++) {
    const t = pos.getY(i) + 0.5;
    const side = pos.getX(i) * 2;
    const half = width * 0.62 * Math.pow(Math.sin(Math.PI * Math.min(1, 0.06 + t * 0.94)), 0.75);
    const a = t * bend;
    // Along an arc of the leaf's length; the blade edges lift a little.
    const y = (Math.sin(a) / bend) * len;
    const z = -((1 - Math.cos(a)) / bend) * len;
    const lift = Math.abs(side) * half * 0.38;
    pos.setXYZ(i, side * half, y + lift * Math.sin(a), z + lift * Math.cos(a));
  }
  g.computeVertexNormals();
  return new THREE.Mesh(g, m);
}

export function pointGlow(color: string, intensity: number, distance: number): THREE.PointLight {
  const l = new THREE.PointLight(color, intensity, distance, 2);
  l.castShadow = false;
  return l;
}

/** True when this placement should add real lights (expensive) — night/sunset only. */
export function wantsLights(lighting: string): boolean {
  return lighting !== "day";
}
