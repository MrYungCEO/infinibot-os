/**
 * Layout → phone-ready office. Runs the web scene builder (rooms, walls, seats,
 * nav grid, lamps) and bakes the result: one mesh per room with lamp light in
 * its vertices, one textured mesh per floor / wall surface, one glass mesh, and
 * the plan gpu-bake.ts needs to draw the sun, contact and floor light maps. No
 * real-time lights or shadow passes, so a whole office is a few dozen calls.
 *
 * `bakeOffice` is a generator: the host runs it a few milliseconds per frame,
 * so building never freezes the app.
 */
import * as THREE from "three";
import { buildOffice, type BuiltOffice } from "../scene-builder";
import { MODES } from "../lighting-modes";
import { rng } from "../materials";
import { WALL_HEIGHT, isOpenAir } from "../plan";
import { BASE_TOP, roofPlan, sunDirection } from "../sunlight";
import type { LightingMode, OfficeLayout } from "../types";
import { SCREEN_H, SCREEN_W, SCREEN_Y } from "../wall-screens/screen-furniture";
import { SCREEN_TYPES } from "../wall-screens/placement";
import { isWallScreenSource, type WallScreenSourceId } from "../wall-screens/types";
import { materialInfo, type MatInfo, type Proto } from "./proto";
import { detailTexture, surfaceTexture } from "./patterns";
import { LAMPS, LightMaps, roomLamps, type BakeRoom } from "./gpu-bake";
import { COLOR_RANGE, LIGHT_RANGE, backdropMaterial, flatMaterial, floorMaterial, glassMaterial, instancedFlatMaterial, shared, skyMaterial, skylineMaterial, toneByte, wallMaterial } from "./shaders";

/** Open-air floors sit 0.3 m low on the web; here everyone walks at y = 0. */
const OPEN_LIFT = 0.28;
/** Width of the base around the building and its underside. */
const BASE = 1.3;
const BASE_Y = -0.62;

export interface BakedScreen {
  id: string;
  roomId: string;
  source: WallScreenSourceId | null;
  /** Panel plane → world (x right, y up, z out of the wall). */
  matrix: THREE.Matrix4;
  center: THREE.Vector3;
  normal: THREE.Vector3;
  w: number;
  h: number;
}

export interface BakedRoom {
  id: string;
  mesh: THREE.Mesh | null;
  center: THREE.Vector3;
  radius: number;
}

export interface BakedOffice {
  office: BuiltOffice;
  layout: OfficeLayout;
  group: THREE.Group;
  ceilings: THREE.Object3D;
  /** Only in the overview: backdrop. Only while walking: sky and land to the horizon. */
  orbit: THREE.Group;
  world: THREE.Group;
  /** Lamps that glow: xyz, size, colour, strength. */
  halos: Array<{ x: number; y: number; z: number; size: number; color: number; alpha: number }>;
  maps: LightMaps;
  rooms: BakedRoom[];
  screens: BakedScreen[];
  lightAt(x: number, z: number, out: THREE.Color): THREE.Color;
  stats: { vertices: number; triangles: number; meshes: number };
  dispose(): void;
}

interface L {
  x: number; y: number; z: number;
  r: number; g: number; b: number;
  range: number;
}

interface Env {
  /** Ambient for up / down facing normals. */
  up: readonly [number, number, number];
  dn: readonly [number, number, number];
  key: readonly [number, number, number];
  dir: THREE.Vector3;
}

function environment(mode: LightingMode, open: boolean): Env {
  const b = MODES[mode].bake;
  const k = open ? 1.25 : 1;
  const x = (c: readonly number[]) => [c[0]! * k, c[1]! * k, c[2]! * k] as const;
  return { up: x(b.up), dn: x(b.dn), key: b.sun, dir: sunDirection(mode) };
}

const acc = new Float32Array(3);
/** Lamp and sky light arriving at a point with normal n (into `acc`); returns how much it looks at the sun. */
function lightPoint(env: Env, lights: readonly L[], x: number, y: number, z: number, nx: number, ny: number, nz: number): number {
  const h = ny * 0.5 + 0.5;
  let r = env.dn[0] + (env.up[0] - env.dn[0]) * h;
  let g = env.dn[1] + (env.up[1] - env.dn[1]) * h;
  let b = env.dn[2] + (env.up[2] - env.dn[2]) * h;
  for (let i = 0; i < lights.length; i++) {
    const l = lights[i]!;
    const dx = l.x - x;
    const dy = l.y - y;
    const dz = l.z - z;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > l.range * l.range) continue;
    const d = Math.sqrt(d2) || 1e-3;
    const e = Math.min(1, (1 - d / l.range) / 0.35);
    // Shades throw most light down; wrapped diffuse stands in for bounce.
    const c = Math.max(0, Math.min(1, (dy / d - 0.12) / 0.58));
    const nl = Math.max(0, ((nx * dx + ny * dy + nz * dz) / d + 0.25) / 1.25);
    const f = (nl * (0.13 + 0.87 * c * c * (3 - 2 * c)) * e * e * (3 - 2 * e)) / (d2 + 0.3);
    r += l.r * f;
    g += l.g * f;
    b += l.b * f;
  }
  acc[0] = r;
  acc[1] = g;
  acc[2] = b;
  return Math.max(0, nx * env.dir.x + ny * env.dir.y + nz * env.dir.z);
}

const root = (v: number, range: number) => Math.max(0, Math.min(255, Math.round(Math.sqrt(Math.min(1, v / range)) * 255)));
const encodeLight = (v: number) => root(v, LIGHT_RANGE);
const encodeColor = (v: number) => root(v, COLOR_RANGE);
const encode = toneByte;

/** Growable triangles: position + whichever attributes the material reads. */
class Soup {
  pos: number[] = [];
  col: number[] = [];
  sun: number[] = [];
  nrm: number[] = [];
  mat: number[] = [];
  uvd: number[] = [];
  out: number[] = [];
  uv: number[] = [];
  /** Empty = every three vertices are a triangle. */
  idx: number[] = [];
  /** Vertices added without an index so far become plain triangles. */
  private seal(): void {
    const from = this.idx.length ? this.sealed : 0;
    for (let i = from; i < this.pos.length / 3; i++) this.idx.push(i);
    this.sealed = this.pos.length / 3;
  }
  private sealed = 0;
  /** Vertices first, then the triangles between them. */
  indexed(add: () => void, tris: (base: number) => void): void {
    this.seal();
    const base = this.sealed;
    add();
    this.sealed = this.pos.length / 3;
    tris(base);
  }
  /** A vertex of plain coloured geometry lit by `acc` and (by `ndl`) the sun. */
  put(env: Env, i: Pick<MatInfo, "r" | "g" | "b" | "er" | "eg" | "eb" | "finish" | "grain">, x: number, y: number, z: number, nx: number, ny: number, nz: number, ndl: number, ao = 1, u = 0, v = 0): void {
    this.pos.push(x, y, z);
    this.col.push(encodeColor(i.r * acc[0]! * ao + Math.min(3, i.er)), encodeColor(i.g * acc[1]! * ao + Math.min(3, i.eg)), encodeColor(i.b * acc[2]! * ao + Math.min(3, i.eb)), Math.round(i.finish * 255));
    this.sun.push(encodeColor(i.r * env.key[0] * ndl), encodeColor(i.g * env.key[1] * ndl), encodeColor(i.b * env.key[2] * ndl), 0);
    this.nrm.push(nx * 127, ny * 127, nz * 127, 0);
    this.mat.push(...i.grain);
    this.uvd.push(u * 1024, v * 1024);
  }
  mesh(mat: THREE.Material, name: string): THREE.Mesh | null {
    if (!this.pos.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(this.pos), 3));
    if (this.col.length) g.setAttribute("aCol", new THREE.BufferAttribute(new Uint8Array(this.col), 4, true));
    if (this.sun.length) {
      g.setAttribute("aSun", new THREE.BufferAttribute(new Uint8Array(this.sun), 4, true));
      g.setAttribute("aNrm", new THREE.BufferAttribute(new Int8Array(this.nrm), 4, true));
      g.setAttribute("aMat", new THREE.BufferAttribute(new Uint8Array(this.mat), 4, true));
      g.setAttribute("aUvd", new THREE.BufferAttribute(new Int16Array(this.uvd), 2));
    }
    if (this.out.length) g.setAttribute("aOut", new THREE.BufferAttribute(new Float32Array(this.out), 2));
    if (this.idx.length) {
      this.seal();
      g.setIndex(new THREE.BufferAttribute(this.pos.length / 3 > 65535 ? new Uint32Array(this.idx) : new Uint16Array(this.idx), 1));
    }
    if (this.uv.length) g.setAttribute("aUv", new THREE.BufferAttribute(new Float32Array(this.uv), 2));
    return still(new THREE.Mesh(g, mat), name);
  }
}
const paint = (hex: number, finish = 0, grain: MatInfo["grain"] = [0, 0, 0, 0], glow = 0) => {
  const c = new THREE.Color(hex);
  return { r: glow ? 0 : c.r, g: glow ? 0 : c.g, b: glow ? 0 : c.b, er: c.r * glow, eg: c.g * glow, eb: c.b * glow, finish, grain };
};

function still<T extends THREE.Mesh>(m: T, name: string): T {
  m.geometry.computeBoundingSphere();
  m.name = name;
  m.matrixAutoUpdate = false;
  return m;
}

interface V { x: number; y: number; z: number; nx: number; ny: number; nz: number; u: number; v: number }
const midV = (a: V, b: V): V => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2, nx: (a.nx + b.nx) / 2, ny: (a.ny + b.ny) / 2, nz: (a.nz + b.nz) / 2, u: (a.u + b.u) / 2, v: (a.v + b.v) / 2 });
const d2V = (a: V, b: V) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2;

/** Split long triangles so baked light has vertices to live on. */
function tessellate(a: V, b: V, c: V, max2: number, emit: (a: V, b: V, c: V) => void, depth = 0): void {
  const ab = d2V(a, b);
  const bc = d2V(b, c);
  const ca = d2V(c, a);
  const m = Math.max(ab, bc, ca);
  if (m <= max2 || depth > 9) return emit(a, b, c);
  if (m === ab) {
    const p = midV(a, b);
    tessellate(a, p, c, max2, emit, depth + 1);
    tessellate(p, b, c, max2, emit, depth + 1);
  } else if (m === bc) {
    const p = midV(b, c);
    tessellate(a, b, p, max2, emit, depth + 1);
    tessellate(a, p, c, max2, emit, depth + 1);
  } else {
    const p = midV(c, a);
    tessellate(a, b, p, max2, emit, depth + 1);
    tessellate(p, b, c, max2, emit, depth + 1);
  }
}

export function* bakeOffice(layout: OfficeLayout, mode: LightingMode): Generator<number, BakedOffice, void> {
  const office = buildOffice(layout, { lighting: mode, batch: false });
  yield 0.12;
  const group = new THREE.Group();
  group.name = `baked:${layout.id}`;
  const geoms: THREE.BufferGeometry[] = [];
  const stats = { vertices: 0, triangles: 0, meshes: 0 };
  const add = (m: THREE.Mesh | null, parent: THREE.Object3D = group) => {
    if (!m) return;
    geoms.push(m.geometry);
    const n = (m as THREE.InstancedMesh).isInstancedMesh ? (m as THREE.InstancedMesh).count : 1;
    stats.vertices += m.geometry.attributes.position!.count;
    stats.triangles += ((m.geometry.index?.count ?? m.geometry.attributes.position!.count) / 3) * n;
    stats.meshes++;
    parent.add(m);
  };

  /** Every mesh under `src`, lit, into one soup. */
  const addMeshes = (src: THREE.Object3D, into: Soup, want: (o: THREE.Object3D) => boolean = () => true): void => {
    src.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || !want(m)) return;
      const info = materialInfo(m.material as THREE.Material);
      const P = m.geometry.attributes.position as THREE.BufferAttribute;
      const N = m.geometry.attributes.normal as THREE.BufferAttribute;
      const I = m.geometry.index;
      const e = m.matrixWorld.elements;
      const room = roomIdxAt(e[12]!, e[14]!);
      const tris = (base: number) => {
        for (let k = 0; k < (I?.count ?? P.count); k++) into.idx.push(base + (I ? I.getX(k) : k));
      };
      into.indexed(() => {
        for (let i = 0; i < P.count; i++) {
          const [px, py, pz] = [P.getX(i), P.getY(i), P.getZ(i)];
          const [nx, ny, nz] = [N.getX(i), N.getY(i), N.getZ(i)];
          const x = px + e[12]!;
          const y = py + e[13]!;
          const z = pz + e[14]!;
          const ndl = lit(x, y, z, nx, ny, nz, room);
          // Lamps and beams hang under the roof: no sun up there.
          into.put(envOf(room), info, x, y, z, nx, ny, nz, y > 2 ? 0 : ndl, 1, (Math.abs(px) > Math.abs(pz) ? x : z) / 1.3, (y + Math.min(Math.abs(px), Math.abs(pz))) / 0.65);
        }
      }, tris);
    });
  };

  // ── Lights per room ──
  const indoor = environment(mode, false);
  const outdoor = environment(mode, true);
  const roomLights = new Map<string, L[]>();
  const halos: BakedOffice["halos"] = [];
  const glowK = mode === "night" ? 1 : mode === "sunset" ? 0.75 : 0.4;
  for (const r of layout.rooms) {
    const list = roomLamps(office, r.id, mode);
    for (const p of office.pendants) if (p.roomId === r.id) halos.push({ x: p.x, y: p.y + 0.06, z: p.z, size: 0.75, color: p.cool ? 0xa8ccff : 0xff7a22, alpha: 0.42 * glowK });
    for (const l of list) if (!l.pendant && l.r > l.b * 1.4 && l.y > 1.2) halos.push({ x: l.x, y: l.y, z: l.z, size: 0.7, color: 0xffa04c, alpha: 0.3 * glowK });
    roomLights.set(r.id, list);
  }
  const rooms = layout.rooms.map((r) => ({ r, open: isOpenAir(r) }));
  const roomIdxAt = (x: number, z: number): number => {
    for (let i = 0; i < rooms.length; i++) {
      const r = rooms[i]!.r;
      if (x >= r.x && x <= r.x + r.w && z >= r.z && z <= r.z + r.d) return i;
    }
    return -1;
  };
  const NONE: L[] = [];
  const envOf = (room: number): Env => (room >= 0 && !rooms[room]!.open ? indoor : outdoor);
  const lit = (x: number, y: number, z: number, nx: number, ny: number, nz: number, room = roomIdxAt(x, z)): number =>
    lightPoint(envOf(room), room < 0 ? NONE : roomLights.get(rooms[room]!.r.id)!, x, y, z, nx, ny, nz);
  const plain = flatMaterial();

  // ── Furniture: one mesh per room, plus one shared glass mesh ──
  const bakedRooms: BakedRoom[] = [];
  const screens: BakedScreen[] = [];
  const glass = { pos: [] as number[], col: [] as number[], idx: [] as number[] };
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();
  const nm = new THREE.Matrix3();
  const furnitureGroups = office.root.children.find((c) => c.name === "furniture");
  for (let ri = 0; ri < rooms.length; ri++) {
    const { r, open } = rooms[ri]!;
    const fg = furnitureGroups?.children.find((c) => c.name === `furniture:${r.id}`);
    const items = (fg?.children ?? []).map((o) => ({ o, p: o.userData.proto as Proto | undefined })).filter((i): i is { o: THREE.Object3D; p: Proto } => !!i.p);
    const env = open ? outdoor : indoor;
    const lights = roomLights.get(r.id)!;
    const nv = items.reduce((a, i) => a + i.p.pos.length / 3, 0);
    const ni = items.reduce((a, i) => a + i.p.index.length, 0);
    const pos = new Float32Array(nv * 3);
    const col = new Uint8Array(nv * 4);
    const sun = new Uint8Array(nv * 4);
    const nrm = new Int8Array(nv * 4);
    const mat = new Uint8Array(nv * 4);
    const uvd = new Int16Array(nv * 2);
    const index = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni);
    let vo = 0;
    let io = 0;
    let work = 0;
    for (const { o, p } of items) {
      if (open) {
        o.position.y += OPEN_LIFT;
        o.updateMatrixWorld(true);
      }
      const M = o.matrixWorld;
      nm.getNormalMatrix(M);
      const count = p.pos.length / 3;
      for (let k = 0; k < count; k++) {
        v.fromArray(p.pos, k * 3).applyMatrix4(M);
        n.fromArray(p.nrm, k * 3).applyMatrix3(nm).normalize();
        v.toArray(pos, (vo + k) * 3);
        const ndl = lightPoint(env, lights, v.x, v.y, v.z, n.x, n.y, n.z);
        // Undersides and the last few cm above the floor get little light.
        const ao = (n.y < -0.3 ? 0.5 : 1) * (v.y < 0.35 && n.y < 0.5 ? 0.6 + v.y * 1.14 : 1);
        const c = (vo + k) * 4;
        for (let q = 0; q < 3; q++) {
          const a = p.alb[k * 4 + q]!;
          col[c + q] = encodeColor(a * acc[q]! * ao + (p.emi ? Math.min(3, p.emi[k * 3 + q]! * 1.1) : 0));
          sun[c + q] = encodeColor(a * env.key[q]! * ndl);
        }
        col[c + 3] = Math.round(p.alb[k * 4 + 3]! * 255);
        nrm[c] = n.x * 127;
        nrm[c + 1] = n.y * 127;
        nrm[c + 2] = n.z * 127;
      }
      mat.set(p.mat, vo * 4);
      for (let k = 0; k < p.uv.length; k++) uvd[vo * 2 + k] = Math.max(-32767, Math.min(32767, p.uv[k]! * 1024));
      for (let k = 0; k < p.index.length; k++) index[io + k] = vo + p.index[k]!;
      vo += count;
      io += p.index.length;
      if (p.glass) {
        const g0 = glass.pos.length / 3;
        const gn = p.glass.pos.length / 3;
        for (let k = 0; k < gn; k++) {
          v.fromArray(p.glass.pos, k * 3).applyMatrix4(M);
          glass.pos.push(v.x, v.y, v.z);
          lightPoint(env, lights, v.x, v.y, v.z, 0, 1, 0);
          for (let q = 0; q < 3; q++) glass.col.push(encode(p.glass.col[k * 4 + q]! * (0.3 + acc[q]!)));
          glass.col.push(Math.round(p.glass.col[k * 4 + 3]! * 255));
        }
        for (let k = 0; k < p.glass.index.length; k++) glass.idx.push(g0 + p.glass.index[k]!);
      }
      if (SCREEN_TYPES.has(o.userData.furnitureType as string)) {
        const item = r.furniture.find((f) => f.id === o.userData.furnitureId) as { screen?: unknown } | undefined;
        const m = M.clone().multiply(new THREE.Matrix4().makeTranslation(0, SCREEN_Y, 0.045));
        const normal = new THREE.Vector3(0, 0, 1).transformDirection(M);
        screens.push({ id: String(o.userData.furnitureId), roomId: r.id, source: isWallScreenSource(item?.screen) ? item.screen : null, matrix: m, center: new THREE.Vector3().setFromMatrixPosition(m), normal, w: SCREEN_W, h: SCREEN_H });
      }
      work += count;
      if (work > 2500) {
        work = 0;
        yield 0.12 + (0.5 * (ri + vo / Math.max(1, nv))) / rooms.length;
      }
    }
    const center = new THREE.Vector3(r.x + r.w / 2, 1.2, r.z + r.d / 2);
    let mesh: THREE.Mesh | null = null;
    if (nv) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      g.setAttribute("aCol", new THREE.BufferAttribute(col, 4, true));
      g.setAttribute("aSun", new THREE.BufferAttribute(sun, 4, true));
      g.setAttribute("aNrm", new THREE.BufferAttribute(nrm, 4, true));
      g.setAttribute("aMat", new THREE.BufferAttribute(mat, 4, true));
      g.setAttribute("aUvd", new THREE.BufferAttribute(uvd, 2));
      g.setIndex(new THREE.BufferAttribute(index, 1));
      mesh = still(new THREE.Mesh(g, plain), `furniture:${r.id}`);
      add(mesh);
    }
    bakedRooms.push({ id: r.id, mesh, center, radius: Math.hypot(r.w, r.d) / 2 });
    if (open) {
      const info = office.rooms.get(r.id)!;
      for (const s of info.seats) s.y += OPEN_LIFT + 0.02;
    }
    yield 0.12 + (0.5 * (ri + 1)) / rooms.length;
  }
  for (const m of office.monitors) if (rooms.find((x) => x.r.id === m.roomId)?.open) m.matrix.elements[13]! += OPEN_LIFT;
  for (const f of office.furniture) if (rooms.find((x) => x.r.id === f.roomId)?.open) f.box.translate(new THREE.Vector3(0, OPEN_LIFT, 0));

  // ── Walls ──
  const wallFlat = new Soup();
  const wallTex = new Map<string, Soup>();
  const outward = new Map<THREE.Object3D, THREE.Vector3>(office.cutaway.map((c) => [c.object, c.outward]));
  const walls = office.root.children.find((c) => c.name === "walls")!;
  walls.updateMatrixWorld(true);
  const vert = (P: THREE.BufferAttribute, N: THREE.BufferAttribute, U: THREE.BufferAttribute | undefined, i: number, M: THREE.Matrix4): V => {
    v.fromBufferAttribute(P, i).applyMatrix4(M);
    n.fromBufferAttribute(N, i);
    return { x: v.x, y: v.y, z: v.z, nx: n.x, ny: n.y, nz: n.z, u: U ? U.getX(i) : 0, v: U ? U.getY(i) : 0 };
  };
  const segments: Array<{ seg: THREE.Object3D; out: THREE.Vector3 | null }> = [];
  for (const c of walls.children) {
    if (c.name === "walls:interior") for (const s of c.children) segments.push({ seg: s, out: null });
    else segments.push({ seg: c, out: outward.get(c) ?? null });
  }
  let si = 0;
  for (const { seg, out } of segments) {
    seg.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const mat = m.material as THREE.Material;
      const info = materialInfo(mat);
      const P = m.geometry.attributes.position as THREE.BufferAttribute;
      const N = m.geometry.attributes.normal as THREE.BufferAttribute;
      const U = m.geometry.attributes.uv as THREE.BufferAttribute | undefined;
      const I = m.geometry.index;
      const cnt = I?.count ?? P.count;
      if (info.alpha < 1) {
        const g0 = glass.pos.length / 3;
        for (let k = 0; k < P.count; k++) {
          const q = vert(P, N, undefined, k, m.matrixWorld);
          glass.pos.push(q.x, q.y, q.z);
          // Slight vertical gradient reads as a reflection.
          const s = 0.35 + (q.y / WALL_HEIGHT) * 0.4;
          glass.col.push(encode(s * 0.75), encode(s * 0.9), encode(s), 34);
        }
        for (let k = 0; k < cnt; k++) glass.idx.push(g0 + (I ? I.getX(k) : k));
        return;
      }
      const key = /^surface:(.+)$/.exec(mat.name)?.[1];
      const st = key ? surfaceTexture(key) : null;
      let soup = wallFlat;
      if (key) {
        soup = wallTex.get(key) ?? new Soup();
        wallTex.set(key, soup);
      }
      const ox = out?.x ?? 0;
      const oz = out?.z ?? 0;
      const push = (q: V) => {
        // Light from the room this face looks into.
        const room = roomIdxAt(q.x + q.nx * 0.2, q.z + q.nz * 0.2);
        const ndl = lit(q.x, q.y, q.z, q.nx, q.ny, q.nz, room);
        const ao = (q.y < 0.5 ? 0.66 + q.y * 0.68 : 1) * (q.y > WALL_HEIGHT - 0.3 && q.ny < 0.5 ? 0.9 : 1);
        if (st) {
          soup.pos.push(q.x, q.y, q.z);
          soup.col.push(encodeLight(acc[0]! * ao), encodeLight(acc[1]! * ao), encodeLight(acc[2]! * ao), Math.round(ndl * 255));
          soup.uv.push(q.u / st.tile, q.v / st.tile);
        } else soup.put(envOf(room), info, q.x, q.y, q.z, q.nx, q.ny, q.nz, ndl, ao, (Math.abs(q.nz) > 0.5 || q.ny > 0.5 ? q.x : q.z) / 1.3, q.y / 0.65);
        soup.out.push(ox, oz);
      };
      const big = st ? 0.95 * 0.95 : 9;
      for (let k = 0; k < cnt; k += 3) {
        const ia = I ? I.getX(k) : k;
        const ib = I ? I.getX(k + 1) : k + 1;
        const ic = I ? I.getX(k + 2) : k + 2;
        // Bottoms of walls / trims are never seen.
        if (N.getY(ia) < -0.9 && P.getY(ia) + m.position.y < 0.02) continue;
        tessellate(vert(P, N, U, ia, m.matrixWorld), vert(P, N, U, ib, m.matrixWorld), vert(P, N, U, ic, m.matrixWorld), big, (a, b, c) => {
          push(a);
          push(b);
          push(c);
        });
      }
    });
    if (++si % 6 === 0) yield 0.62 + (0.16 * si) / segments.length;
  }
  const wallMeshes = [...[...wallTex].map(([key, s]) => s.mesh(wallMaterial(surfaceTexture(key).tex), `wall:${key}`)), wallFlat.mesh(flatMaterial({ wall: true }), "wall-trim")].filter((m): m is THREE.Mesh => !!m);
  for (const m of wallMeshes) add(m);
  yield 0.78;

  // ── Blinds ──
  const ceilings = new THREE.Group();
  for (const b of office.blinds) {
    const slat = new Soup();
    const g = new THREE.BoxGeometry(1, 0.008, 0.05);
    const q = g.index!;
    for (let k = 0; k < q.count; k++) {
      const i = q.getX(k);
      slat.pos.push(g.attributes.position!.getX(i), g.attributes.position!.getY(i), g.attributes.position!.getZ(i));
      const s = mode === "night" ? 118 : 190;
      const f = g.attributes.normal!.getY(i) > 0.5 ? 1.12 : 0.86;
      slat.col.push(s * f, s * 0.68 * f, s * 0.4 * f, 255); // wood
    }
    const mesh = slat.mesh(instancedFlatMaterial(), "blinds")!;
    const im = new THREE.InstancedMesh(mesh.geometry, mesh.material, b.count);
    im.instanceMatrix.copy(b.instanceMatrix as THREE.InstancedBufferAttribute);
    im.computeBoundingSphere();
    im.matrixAutoUpdate = false;
    im.name = "blinds";
    add(im);
  }

  // ── Ceilings (walk mode) ──
  const ceil = new Soup();
  const plaster = paint(0xc9b79c, 0, [0, 0, 40, 0]);
  for (const { r, open } of rooms) {
    if (open) continue;
    const nx = Math.max(1, Math.round(r.w / 1.2));
    const nz = Math.max(1, Math.round(r.d / 1.2));
    const ri = rooms.findIndex((q) => q.r === r);
    for (let i = 0; i < nx; i++)
      for (let j = 0; j < nz; j++)
        for (const [a, b] of [[0, 0], [1, 0], [0, 1], [1, 0], [1, 1], [0, 1]] as const) {
          const x = r.x + (r.w * (i + a)) / nx;
          const z = r.z + (r.d * (j + b)) / nz;
          lit(x, WALL_HEIGHT, z, 0, -1, 0, ri);
          ceil.put(indoor, plaster, x, WALL_HEIGHT, z, 0, -1, 0, 0, 1.25, x / 1.3, z / 1.3);
        }
  }
  office.ceilings.updateMatrixWorld(true);
  addMeshes(office.ceilings, ceil, (o) => !o.name.startsWith("ceiling:"));
  add(ceil.mesh(plain, "ceilings"), ceilings);
  ceilings.visible = false;
  group.add(ceilings);

  // ── Pendants, beams, brass floor inlay ──
  const lamps = new Soup();
  for (const name of ["lamps", "floor-inlay"]) {
    const src = office.root.children.find((c) => c.name === name);
    if (!src) continue;
    src.updateMatrixWorld(true);
    addMeshes(src, lamps);
  }
  add(lamps.mesh(plain, "lamps"));

  // ── Floors + lightmap ──
  const B = office.bounds;
  const M = 4;
  const area = { x0: B.min.x - M, z0: B.min.z - M, w: B.max.x - B.min.x + M * 2, d: B.max.z - B.min.z + M * 2 };
  const roof = new Soup();
  for (const q of roofPlan(layout, office.skylights)) for (const [x, z] of [[q.x0, q.z0], [q.x1, q.z0], [q.x0, q.z1], [q.x1, q.z0], [q.x1, q.z1], [q.x0, q.z1]] as const) roof.pos.push(x, WALL_HEIGHT + 0.045, z);
  const roofMesh = roof.mesh(plain, "roof");
  if (roofMesh) geoms.push(roofMesh.geometry);
  const maps = new LightMaps({
    mode,
    sun: indoor.dir,
    area,
    rooms: rooms.map(({ r, open }): BakeRoom => ({ rect: [r.x, r.z, r.x + r.w, r.z + r.d], open, lamps: roomLights.get(r.id)!.slice(0, LAMPS) })),
    furniture: bakedRooms.flatMap((r) => (r.mesh ? [r.mesh.geometry] : [])),
    walls: [...wallMeshes.map((m) => m.geometry)],
    roof: roofMesh?.geometry ?? null,
  });
  detailTexture();
  yield 0.84;

  const floors = new Map<string, Soup>();
  const quad = (key: string, ax: number, az: number, bx: number, bz: number, y: number) => {
    const s = floors.get(key) ?? new Soup();
    floors.set(key, s);
    const t = surfaceTexture(key);
    for (const [x, z] of [[ax, az], [ax, bz], [bx, az], [bx, az], [ax, bz], [bx, bz]] as const) {
      s.pos.push(x, y, z);
      const c = t.rotate ? Math.SQRT1_2 : 1;
      s.uv.push(((t.rotate ? x - z : x) * c) / t.tile, ((t.rotate ? x + z : z) * c) / t.tile);
    }
  };
  for (const { r, open } of rooms) quad(r.floor || (open ? "grass" : "herringbone-oak"), r.x, r.z, r.x + r.w, r.z + r.d, open ? -0.015 : 0);
  const ext = layout.exterior ?? "grass";
  const cx = (B.min.x + B.max.x) / 2;
  const cz = (B.min.z + B.max.z) / 2;
  const hx = (B.max.x - B.min.x) / 2 + BASE;
  const hz = (B.max.z - B.min.z) / 2 + BASE;
  // The office stands on a base like a model; the land around it exists only for walkers.
  quad(BASE_TOP[ext] ?? "stone", cx - hx, cz - hz, cx + hx, cz + hz, -0.07);
  for (const [key, s] of floors) {
    const t = surfaceTexture(key);
    const m = s.mesh(floorMaterial(t.tex, t.gloss), `floor:${key}`);
    if (m) m.renderOrder = -1;
    add(m);
  }
  const plinth = new Soup();
  const side = (x0: number, z0: number, x1: number, z1: number, nx: number, nz: number, y0: number, y1: number, i: ReturnType<typeof paint>) => {
    const len = Math.hypot(x1 - x0, z1 - z0);
    for (const [t, y] of [[0, y0], [1, y0], [0, y1], [1, y0], [1, y1], [0, y1]] as const) {
      const x = x0 + (x1 - x0) * t;
      const z = z0 + (z1 - z0) * t;
      const ndl = lightPoint(outdoor, NONE, x, y, z, nx, 0, nz);
      plinth.put(outdoor, i, x, y, z, nx, 0, nz, ndl, 1, (len * t) / 1.3, y / 0.65);
    }
  };
  const wood = paint(0x5a2c1a, 0.15, [130, 0, 0, 0]);
  const brass = paint(0xd9a63c, 0.7, [0, 0, 0, 40]);
  for (const [x0, z0, x1, z1, nx, nz] of [[cx - hx, cz + hz, cx + hx, cz + hz, 0, 1], [cx + hx, cz - hz, cx - hx, cz - hz, 0, -1], [cx + hx, cz + hz, cx + hx, cz - hz, 1, 0], [cx - hx, cz - hz, cx - hx, cz + hz, -1, 0]] as const) {
    side(x0, z0, x1, z1, nx, nz, BASE_Y, -0.13, wood);
    side(x0, z0, x1, z1, nx, nz, -0.13, -0.07, brass);
  }
  add(plinth.mesh(plain, "plinth"));
  const world = new THREE.Group();
  world.name = "world";
  world.visible = false;
  if (ext !== "none") {
    floors.clear();
    const key = ext === "city" ? "polished-concrete" : "grass";
    quad(key, cx - 130, cz - 130, cx + 130, cz + 130, -0.09);
    const m = floors.get(key)!.mesh(floorMaterial(surfaceTexture(key).tex, 0), "land")!;
    m.renderOrder = -2;
    add(m, world);
  }
  group.add(world);
  yield 0.97;

  // ── Glass (last, blended) ──
  if (glass.idx.length) {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(glass.pos), 3));
    g.setAttribute("aCol", new THREE.BufferAttribute(new Uint8Array(glass.col), 4, true));
    g.setIndex(glass.pos.length / 3 > 65535 ? new THREE.BufferAttribute(new Uint32Array(glass.idx), 1) : new THREE.BufferAttribute(new Uint16Array(glass.idx), 1));
    const m = still(new THREE.Mesh(g, glassMaterial()), "glass");
    m.renderOrder = 5;
    add(m);
  }
  for (const m of buildExterior(layout, office, mode, outdoor)) add(m, world);
  const orbit = new THREE.Group();
  orbit.name = "orbit";
  const bd = backdropMaterial();
  const spec = MODES[mode].backdrop;
  for (const [k, c] of [["uMid", spec.mid], ["uEdge", spec.edge], ["uGlow", spec.glow]] as const) (bd.uniforms[k]!.value as THREE.Color).copy(new THREE.Color(c).convertLinearToSRGB());
  bd.uniforms.uBase!.value.set(cx, cz, hx, hz);
  bd.uniforms.uBaseY!.value = BASE_Y;
  const sweep = new THREE.Mesh(new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3)), bd);
  sweep.name = "backdrop";
  sweep.frustumCulled = false;
  sweep.matrixAutoUpdate = false;
  sweep.renderOrder = -10;
  add(sweep, orbit);
  group.add(orbit);

  // The builder's own meshes were only raw material for the bake.
  for (const b of office.blinds) b.dispose();
  office.root.clear();
  office.ceilings.clear();

  return {
    office, layout, group, ceilings, orbit, world, halos, maps, rooms: bakedRooms, screens, stats,
    lightAt(x, z, out) {
      lit(x, 0.9, z, 0, 0.6, 0);
      return out.setRGB(acc[0]!, acc[1]!, acc[2]!, THREE.LinearSRGBColorSpace);
    },
    dispose() {
      for (const g of geoms) g.dispose();
      group.traverse((o) => {
        const m = (o as THREE.Mesh).material as THREE.Material | undefined;
        m?.dispose?.();
      });
      maps.dispose();
      group.removeFromParent();
    },
  };
}

/** Sky, stars and what stands around the office. */
function buildExterior(layout: OfficeLayout, office: BuiltOffice, mode: LightingMode, env: Env): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  const spec = MODES[mode];
  const sky = skyMaterial();
  const srgb = (c: number, target: THREE.Color) => target.copy(new THREE.Color(c).convertLinearToSRGB());
  srgb(spec.skyTop, sky.uniforms.uTop!.value);
  srgb(spec.skyBottom, sky.uniforms.uBottom!.value);
  srgb(spec.sun.color, sky.uniforms.uGlow!.value).multiplyScalar(mode === "night" ? 0.12 : 0.6);
  srgb(spec.fog, shared.uFog.value);
  const dome = new THREE.Mesh(new THREE.SphereGeometry(10, 16, 10), sky);
  dome.frustumCulled = false;
  dome.renderOrder = -10;
  dome.matrixAutoUpdate = false;
  dome.name = "sky";
  out.push(dome);
  const c = office.bounds.getCenter(new THREE.Vector3());
  const size = office.bounds.getSize(new THREE.Vector3());
  const R = Math.max(size.x, size.z) * 0.5;
  const r = rng(7);
  const kind = layout.exterior ?? "grass";
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const Y = new THREE.Vector3(0, 1, 0);
  if (kind === "city") {
    const mat = skylineMaterial();
    mat.uniforms.uWin!.value = 0.25 + spec.windowGlow * 0.75;
    srgb(mode === "day" ? 0x8a97a8 : mode === "sunset" ? 0x4a3a4a : 0x10151f, mat.uniforms.uBody!.value);
    const im = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), mat, 80);
    for (let i = 0; i < 80; i++) {
      const a = (i / 80) * Math.PI * 2 + r() * 0.05;
      const dist = R + 45 + r() * 70;
      const w = 8 + r() * 14;
      const h = 20 + r() * 90;
      m.compose(new THREE.Vector3(c.x + Math.cos(a) * dist, h / 2 - 0.4, c.z + Math.sin(a) * dist), q.setFromAxisAngle(Y, r() * Math.PI), new THREE.Vector3(w, h, w * (0.7 + r() * 0.6)));
      im.setMatrixAt(i, m);
    }
    im.computeBoundingSphere();
    im.name = "skyline";
    im.matrixAutoUpdate = false;
    out.push(im);
  } else if (kind !== "none") {
    const jungle = kind === "jungle";
    const tree = new Soup();
    const put = (g: THREE.BufferGeometry, y: number, sy: number, sx: number, hex: number) => {
      const col = new THREE.Color(hex);
      const gg = g.index ? g.toNonIndexed() : g;
      gg.computeVertexNormals();
      const P = gg.attributes.position!;
      const N = gg.attributes.normal!;
      for (let i = 0; i < P.count; i++) {
        tree.pos.push(P.getX(i) * sx, P.getY(i) * sy + y, P.getZ(i) * sx);
        const ndl = lightPoint(env, [], 0, 1, 0, N.getX(i), N.getY(i), N.getZ(i));
        const k = 0.7 + r() * 0.35;
        tree.col.push(encode(col.r * (acc[0]! + env.key[0] * ndl) * k), encode(col.g * (acc[1]! + env.key[1] * ndl) * k), encode(col.b * (acc[2]! + env.key[2] * ndl) * k), 255);
      }
    };
    put(new THREE.CylinderGeometry(0.1, 0.18, 2.4, 5), 1.2, 1, 1, 0x4a3524);
    if (jungle) {
      put(new THREE.ConeGeometry(1.5, 2.2, 7), 2.9, 1, 1, 0x1f5a2a);
      put(new THREE.ConeGeometry(1.1, 1.8, 7), 4.1, 1, 1, 0x2a6e34);
    } else {
      put(new THREE.IcosahedronGeometry(1.25, 1), 3.0, 0.95, 1, 0x2f6a2c);
      put(new THREE.IcosahedronGeometry(0.85, 1), 4.0, 0.9, 1, 0x3a7a34);
    }
    const mesh = tree.mesh(instancedFlatMaterial(), "trees")!;
    const n = jungle ? 130 : 60;
    const im = new THREE.InstancedMesh(mesh.geometry, mesh.material, n);
    let k = 0;
    for (let i = 0; i < n * 4 && k < n; i++) {
      const a = r() * Math.PI * 2;
      const dist = R + 8 + r() * (jungle ? 45 : 38);
      const x = c.x + Math.cos(a) * dist * ((size.x / Math.max(size.x, size.z)) * 0.6 + 0.6);
      const z = c.z + Math.sin(a) * dist * ((size.z / Math.max(size.x, size.z)) * 0.6 + 0.6);
      if (kind === "ocean" && z > c.z + R + 4) continue;
      if (x > office.bounds.min.x - 4 && x < office.bounds.max.x + 4 && z > office.bounds.min.z - 4 && z < office.bounds.max.z + 4) continue;
      const s = 0.8 + r() * 0.9;
      m.compose(new THREE.Vector3(x, -0.07, z), q.setFromAxisAngle(Y, r() * 6), new THREE.Vector3(s, s * (0.9 + r() * 0.4), s));
      im.setMatrixAt(k++, m);
    }
    im.count = k;
    im.computeBoundingSphere();
    im.name = "trees";
    im.matrixAutoUpdate = false;
    out.push(im);
    if (kind === "ocean") {
      const s = new Soup();
      const strip = (za: number, zb: number, y: number, hex: number) => {
        const col = new THREE.Color(hex);
        const ndl = lightPoint(env, [], 0, 0, 0, 0, 1, 0);
        const i = { r: col.r, g: col.g, b: col.b, er: 0, eg: 0, eb: 0, finish: hex === 0x0f6f96 ? 0.4 : 0, grain: [0, 0, 60, 0] as const };
        for (const [x, z] of [[-200, za], [-200, zb], [200, za], [200, za], [-200, zb], [200, zb]] as const) {
          s.put(env, i, c.x + x, y, c.z + z, 0, 1, 0, ndl, 1, x / 9, z / 9);
        }
      };
      strip(R + 5, R + 19, -0.05, 0xdcc8a0);
      strip(R + 19, R + 260, -0.04, 0x0f6f96);
      out.push(s.mesh(flatMaterial(), "ocean")!);
    }
  }
  if (spec.stars > 0.1) {
    const pts = new Float32Array(500 * 3);
    for (let i = 0; i < 500; i++) {
      const th = r() * Math.PI * 2;
      const ph = Math.acos(r() * 0.9 + 0.08);
      pts.set([Math.sin(ph) * Math.cos(th) * 300, Math.cos(ph) * 300, Math.sin(ph) * Math.sin(th) * 300], i * 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pts, 3));
    const p = new THREE.Points(g, new THREE.ShaderMaterial({
      depthWrite: false,
      vertexShader: `void main(){ gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0); gl_PointSize = 1.5 + fract(position.x * 7.3) * 1.6; }`,
      fragmentShader: `void main(){ gl_FragColor = vec4(0.85, 0.89, 1.0, 1.0) * 0.8; }`,
    }));
    p.frustumCulled = false;
    p.renderOrder = -9;
    p.name = "stars";
    out.push(p as unknown as THREE.Mesh);
  }
  return out;
}
