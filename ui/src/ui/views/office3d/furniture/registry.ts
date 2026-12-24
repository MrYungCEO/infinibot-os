/**
 * Furniture registry — `type` string → builder.
 *
 * Conventions (shared with branch B's editor/scene-port.ts):
 *   - a builder returns a fresh Object3D for ONE placement, centred on its own
 *     origin, sitting on y = 0, "front" facing +z at rot = 0;
 *   - the engine positions it at (room.x + item.x, 0, room.z + item.z),
 *     rotation.y = item.rot, uniform scale = item.scale ?? 1;
 *   - `item.color` is an optional hex override the builder should honour for
 *     its main surface.
 *
 * Optional userData flags builders may set on any descendant:
 *   - `dynamic: true`   — keep as its own mesh (animated / swapped at runtime);
 *                         everything else is merged into per-material batches.
 *   - `light: {color,intensity,distance,y}` on the root — ask the engine for a
 *                         real point light here (budgeted per room).
 *   - `seat: {x,z,rot}` on the root — where an avatar sits (local coords).
 *   - `blocks: false`   on the root — walkable (rugs, floor decals).
 */
import * as THREE from "three";
import type { LightingMode, OfficeFurniture, OfficeRoom } from "../types";

export interface FurnitureBuildContext {
  item: OfficeFurniture;
  room?: OfficeRoom;
  lighting: LightingMode;
}

export type FurnitureBuilder = (ctx: FurnitureBuildContext) => THREE.Object3D;

export interface FurnitureLightRequest {
  color: number;
  intensity: number;
  distance: number;
  y: number;
}

const registry = new Map<string, FurnitureBuilder>();
const aliases = new Map<string, string>();

/** Register (or replace) a builder. Branch B adds preset-specific pieces through this. */
export function registerFurniture(type: string, builder: FurnitureBuilder): void {
  registry.set(type.trim().toLowerCase(), builder);
}

/** Alias one type name to another ("screen" → "wall-screen"). */
export function aliasFurniture(alias: string, target: string): void {
  aliases.set(alias.trim().toLowerCase(), target.trim().toLowerCase());
}

export function hasFurniture(type: string): boolean {
  const t = type.trim().toLowerCase();
  return registry.has(t) || (aliases.has(t) && registry.has(aliases.get(t)!));
}

export function furnitureTypes(): string[] {
  return [...registry.keys()].sort();
}

export function getFurnitureBuilder(type: string): FurnitureBuilder | undefined {
  const t = type.trim().toLowerCase();
  return registry.get(t) ?? registry.get(aliases.get(t) ?? "");
}

/** Unknown types render as a labelled crate so a typo never breaks the scene. */
function placeholder(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  const m = new THREE.Mesh(box(0.6, 0.6, 0.6), new THREE.MeshStandardMaterial({ color: ctx.item.color ?? 0x8a7a66, roughness: 0.8 }));
  m.position.y = 0.3;
  g.add(m);
  g.userData.placeholder = true;
  return g;
}

/** Build one placement (unpositioned). Never throws. */
export function buildFurniture(ctx: FurnitureBuildContext): THREE.Object3D {
  const b = getFurnitureBuilder(ctx.item.type);
  let obj: THREE.Object3D;
  try {
    obj = b ? b(ctx) : placeholder(ctx);
  } catch (err) {
    console.warn("[office3d] furniture builder failed", ctx.item.type, err);
    obj = placeholder(ctx);
  }
  obj.name = `furniture:${ctx.item.id}`;
  obj.userData.furnitureId = ctx.item.id;
  obj.userData.furnitureType = ctx.item.type;
  return obj;
}

// ── Geometry helpers (cached; builders share geometry across placements) ────

const geoCache = new Map<string, THREE.BufferGeometry>();
function cached<T extends THREE.BufferGeometry>(key: string, make: () => T): T {
  let g = geoCache.get(key) as T | undefined;
  if (!g) {
    g = make();
    g.userData.shared = true;
    geoCache.set(key, g);
  }
  return g;
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;

export function box(w: number, h: number, d: number): THREE.BufferGeometry {
  return cached(`box|${r3(w)}|${r3(h)}|${r3(d)}`, () => new THREE.BoxGeometry(w, h, d));
}

/** Rounded box (soft edges catch highlights — the main "not low-poly" trick). */
export function rbox(w: number, h: number, d: number, radius = 0.02, segments = 3): THREE.BufferGeometry {
  // Tiny bevels don't need many rings: highlights read the same at office scale.
  segments = radius < 0.012 ? 1 : radius < 0.03 ? Math.min(segments, 2) : segments;
  return cached(`rbox|${r3(w)}|${r3(h)}|${r3(d)}|${r3(radius)}|${segments}`, () => roundedBoxGeometry(w, h, d, Math.min(radius, w / 2, h / 2, d / 2), segments));
}

export function cyl(rt: number, rb: number, h: number, seg = 24): THREE.BufferGeometry {
  return cached(`cyl|${r3(rt)}|${r3(rb)}|${r3(h)}|${seg}`, () => new THREE.CylinderGeometry(rt, rb, h, seg));
}

export function sphere(r: number, ws = 24, hs = 16): THREE.BufferGeometry {
  return cached(`sph|${r3(r)}|${ws}|${hs}`, () => new THREE.SphereGeometry(r, ws, hs));
}

export function torus(r: number, tube: number, rs = 12, ts = 32, arc = Math.PI * 2): THREE.BufferGeometry {
  return cached(`tor|${r3(r)}|${r3(tube)}|${rs}|${ts}|${r3(arc)}`, () => new THREE.TorusGeometry(r, tube, rs, ts, arc));
}

export function cone(r: number, h: number, seg = 16): THREE.BufferGeometry {
  return cached(`cone|${r3(r)}|${r3(h)}|${seg}`, () => new THREE.ConeGeometry(r, h, seg));
}

export function capsule(r: number, len: number, cap = 8, rad = 16): THREE.BufferGeometry {
  return cached(`cap|${r3(r)}|${r3(len)}|${cap}|${rad}`, () => new THREE.CapsuleGeometry(r, len, cap, rad));
}

export function plane(w: number, h: number): THREE.BufferGeometry {
  return cached(`pl|${r3(w)}|${r3(h)}`, () => new THREE.PlaneGeometry(w, h));
}

export function lathe(key: string, pts: Array<[number, number]>, seg = 32): THREE.BufferGeometry {
  return cached(`lathe|${key}|${seg}`, () => new THREE.LatheGeometry(pts.map(([x, y]) => new THREE.Vector2(x, y)), seg));
}

/** Rounded box with proper normals — adapted from three's RoundedBoxGeometry approach. */
function roundedBoxGeometry(width: number, height: number, depth: number, radius: number, segments: number): THREE.BufferGeometry {
  const geo = new THREE.BoxGeometry(1, 1, 1, segments * 2 + 1, segments * 2 + 1, segments * 2 + 1);
  if (radius <= 0) {
    geo.scale(width, height, depth);
    return geo;
  }
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const nrm = geo.attributes.normal as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  const inner = new THREE.Vector3(width / 2 - radius, height / 2 - radius, depth / 2 - radius);
  const n = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    v.set(v.x * width, v.y * height, v.z * depth);
    const cx = THREE.MathUtils.clamp(v.x, -inner.x, inner.x);
    const cy = THREE.MathUtils.clamp(v.y, -inner.y, inner.y);
    const cz = THREE.MathUtils.clamp(v.z, -inner.z, inner.z);
    n.set(v.x - cx, v.y - cy, v.z - cz);
    if (n.lengthSq() < 1e-10) n.fromBufferAttribute(nrm, i);
    n.normalize();
    pos.setXYZ(i, cx + n.x * radius, cy + n.y * radius, cz + n.z * radius);
    nrm.setXYZ(i, n.x, n.y, n.z);
  }
  pos.needsUpdate = true;
  nrm.needsUpdate = true;
  // UVs in metres so procedural surfaces keep their density.
  return geo;
}

/** Add a mesh to a parent at (x,y,z) with optional Y rotation. Returns the mesh. */
export function part(parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0, ry = 0, rx = 0, rz = 0): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  if (ry || rx || rz) m.rotation.set(rx, ry, rz);
  m.castShadow = true;
  m.receiveShadow = true;
  parent.add(m);
  return m;
}

export function disposeFurnitureGeometry(): void {
  for (const g of geoCache.values()) g.dispose();
  geoCache.clear();
}
