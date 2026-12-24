/**
 * Furniture prototypes: every distinct (type, colour, room finish) is built
 * once with the web builders, flattened to one vertex-coloured mesh, and
 * re-used by every placement. Replaces ./furniture/registry's buildFurniture
 * for the scene builder in the native bundle.
 */
import * as THREE from "three";
import { buildFurniture as buildWeb, type FurnitureBuildContext } from "../furniture/registry";
import { grainOf, isPlain, type Grain } from "../room-light";
import { registerWallScreenFurniture } from "../wall-screens/screen-furniture";

export * from "../furniture/registry";

export interface Proto {
  pos: Float32Array;
  nrm: Float32Array;
  /** Linear albedo rgb + finish (0 matte … 1 polished metal). */
  alb: Float32Array;
  /** Linear emitted light rgb. */
  emi: Float32Array | null;
  /** Grain coordinates (1 = one detail tile). */
  uv: Float32Array;
  /** Grain weights: wood, weave, leather / stone, brushed. */
  mat: Uint8Array;
  index: Uint32Array;
  glass: { pos: Float32Array; col: Float32Array; index: Uint32Array } | null;
  bounds: THREE.BufferGeometry;
  userData: Record<string, unknown>;
}

export interface MatInfo {
  r: number; g: number; b: number;
  er: number; eg: number; eb: number;
  finish: number;
  alpha: number;
  grain: Grain;
}

const WHITE = new THREE.Color(1, 1, 1);
export function materialInfo(m: THREE.Material): MatInfo {
  const s = m as THREE.MeshPhysicalMaterial;
  const c = s.color ?? WHITE;
  const unlit = (m as unknown as THREE.MeshBasicMaterial).isMeshBasicMaterial;
  const e = s.emissive;
  const ei = s.emissiveIntensity ?? 0;
  return {
    r: unlit ? 0 : c.r, g: unlit ? 0 : c.g, b: unlit ? 0 : c.b,
    er: unlit ? c.r : e ? e.r * ei : 0, eg: unlit ? c.g : e ? e.g * ei : 0, eb: unlit ? c.b : e ? e.b * ei : 0,
    finish: Math.max((s.metalness ?? 0) > 0.5 ? 1 - (s.roughness ?? 0.5) * 0.4 : Math.max(0, 0.6 - (s.roughness ?? 1)) * 0.7, (s.clearcoat ?? 0) * 0.35),
    alpha: m.transparent ? (s.opacity ?? 1) : 1,
    grain: grainOf(m),
  };
}

export function flatten(obj: THREE.Object3D): Proto {
  obj.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(obj.matrixWorld).invert();
  const solid: Array<{ g: THREE.BufferGeometry; m: THREE.Matrix4; i: MatInfo; two: boolean }> = [];
  const glass: typeof solid = [];
  const mi = new THREE.Matrix4();
  obj.traverse((o) => {
    const mesh = o as THREE.InstancedMesh;
    if (!mesh.isMesh || !mesh.geometry?.attributes?.position || !visible(mesh, obj)) return;
    const mat = Array.isArray(mesh.material) ? mesh.material[0]! : mesh.material;
    const info = materialInfo(mat);
    const two = mat.side === THREE.DoubleSide;
    if (info.alpha < 0.03) return;
    const base = new THREE.Matrix4().multiplyMatrices(inv, mesh.matrixWorld);
    const list = info.alpha < 0.88 ? glass : solid;
    if (mesh.isInstancedMesh) {
      for (let k = 0; k < mesh.count; k++) {
        mesh.getMatrixAt(k, mi);
        list.push({ g: mesh.geometry, m: new THREE.Matrix4().multiplyMatrices(base, mi), i: info, two });
      }
    } else list.push({ g: info.alpha < 0.88 ? mesh.geometry : fine(mesh.geometry, base), m: base, i: info, two });
  });
  const nv = solid.reduce((a, p) => a + p.g.attributes.position!.count, 0);
  const ni = solid.reduce((a, p) => a + (p.g.index?.count ?? p.g.attributes.position!.count) * (p.two ? 2 : 1), 0);
  const pos = new Float32Array(nv * 3);
  const nrm = new Float32Array(nv * 3);
  const alb = new Float32Array(nv * 4);
  const uv = new Float32Array(nv * 2);
  const mat = new Uint8Array(nv * 4);
  let emi: Float32Array | null = null;
  const index = new Uint32Array(ni);
  const v = new THREE.Vector3();
  const nm = new THREE.Matrix3();
  let vo = 0;
  let io = 0;
  let part = 0;
  for (const p of solid) {
    if (!p.g.attributes.normal) p.g.computeVertexNormals();
    const P = p.g.attributes.position!;
    const N = p.g.attributes.normal!;
    nm.getNormalMatrix(p.m);
    if (!p.g.boundingBox) p.g.computeBoundingBox();
    const size = p.g.boundingBox!.getSize(new THREE.Vector3());
    const dim = [size.x, size.y, size.z];
    // Every board shows a different piece of the grain.
    const shift = (part++ * 0.618) % 1;
    for (let k = 0; k < P.count; k++) {
      if (!isPlain(p.i.grain)) {
        const n = [Math.abs(N.getX(k)), Math.abs(N.getY(k)), Math.abs(N.getZ(k))];
        const flat = n[1]! >= n[0]! && n[1]! >= n[2]! ? 1 : n[0]! > n[2]! ? 0 : 2;
        const a = (flat + 1) % 3;
        const b = (flat + 2) % 3;
        const [l, c] = dim[a]! >= dim[b]! ? [a, b] : [b, a];
        const at = (q: number) => (q === 0 ? P.getX(k) : q === 1 ? P.getY(k) : P.getZ(k));
        uv[(vo + k) * 2] = at(l) / 1.3 + shift;
        uv[(vo + k) * 2 + 1] = at(c) / 0.65 + shift * 3;
        mat.set(p.i.grain, (vo + k) * 4);
      }
      v.fromBufferAttribute(P as THREE.BufferAttribute, k).applyMatrix4(p.m).toArray(pos, (vo + k) * 3);
      v.fromBufferAttribute(N as THREE.BufferAttribute, k).applyMatrix3(nm).normalize().toArray(nrm, (vo + k) * 3);
      const a = (vo + k) * 4;
      alb[a] = p.i.r; alb[a + 1] = p.i.g; alb[a + 2] = p.i.b; alb[a + 3] = p.i.finish;
      if (p.i.er || p.i.eg || p.i.eb) {
        emi ??= new Float32Array(nv * 3);
        emi.set([p.i.er, p.i.eg, p.i.eb], (vo + k) * 3);
      }
    }
    io = copyIndex(p.g, p.m, index, io, vo);
    if (p.two) io = copyIndex(p.g, p.m, index, io, vo, true);
    vo += P.count;
  }
  let gl: Proto["glass"] = null;
  if (glass.length) {
    const gv = glass.reduce((a, p) => a + p.g.attributes.position!.count, 0);
    const gi = glass.reduce((a, p) => a + (p.g.index?.count ?? p.g.attributes.position!.count), 0);
    gl = { pos: new Float32Array(gv * 3), col: new Float32Array(gv * 4), index: new Uint32Array(gi) };
    let g0 = 0;
    let i0 = 0;
    for (const p of glass) {
      const P = p.g.attributes.position!;
      for (let k = 0; k < P.count; k++) {
        v.fromBufferAttribute(P as THREE.BufferAttribute, k).applyMatrix4(p.m).toArray(gl.pos, (g0 + k) * 3);
        gl.col.set([Math.min(1, p.i.r * 0.7 + p.i.er), Math.min(1, p.i.g * 0.7 + p.i.eg), Math.min(1, p.i.b * 0.7 + p.i.eb), p.i.alpha], (g0 + k) * 4);
      }
      i0 = copyIndex(p.g, p.m, gl.index, i0, g0);
      g0 += P.count;
    }
  }
  const bounds = new THREE.BufferGeometry();
  const all = new Float32Array(pos.length + (gl?.pos.length ?? 0));
  all.set(pos);
  if (gl) all.set(gl.pos, pos.length);
  bounds.setAttribute("position", new THREE.BufferAttribute(all.length ? all : new Float32Array(3), 3));
  bounds.computeBoundingBox();
  return { pos, nrm, alb, emi, uv, mat, index, glass: gl, bounds, userData: { ...obj.userData } };
}

const split = new WeakMap<THREE.BufferGeometry, THREE.BufferGeometry>();
/** Table tops and rugs get a vertex every ~60 cm so lamp pools show on them. */
function fine(g: THREE.BufferGeometry, m: THREE.Matrix4): THREE.BufferGeometry {
  if (g.attributes.position!.count > 400) return g;
  if (!g.boundingBox) g.computeBoundingBox();
  const s = g.boundingBox!.getSize(new THREE.Vector3());
  const long = [s.x, s.y, s.z].sort((a, b) => b - a);
  if (long[0]! * m.getMaxScaleOnAxis() < 1.1 || long[1]! < 0.35) return g;
  const hit = split.get(g);
  if (hit) return hit;
  if (!g.attributes.normal) g.computeVertexNormals();
  const P = g.attributes.position!;
  const N = g.attributes.normal!;
  const pos: number[] = [];
  const nrm: number[] = [];
  type P6 = [number, number, number, number, number, number];
  const at = (k: number): P6 => {
    const i = g.index ? g.index.getX(k) : k;
    return [P.getX(i), P.getY(i), P.getZ(i), N.getX(i), N.getY(i), N.getZ(i)];
  };
  const len = (a: P6, b: P6) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
  const mid = (a: P6, b: P6): P6 => a.map((v, i) => (v + b[i]!) / 2) as P6;
  const go = (a: P6, b: P6, c: P6, d: number): void => {
    const e = [len(a, b), len(b, c), len(c, a)];
    const x = Math.max(...e);
    if (d > 6 || x < 0.45) {
      for (const q of [a, b, c]) {
        pos.push(q[0], q[1], q[2]);
        nrm.push(q[3], q[4], q[5]);
      }
      return;
    }
    const [p, q, r] = x === e[0] ? [a, b, c] : x === e[1] ? [b, c, a] : [c, a, b];
    const h = mid(p, q);
    go(p, h, r, d + 1);
    go(h, q, r, d + 1);
  };
  const n = g.index?.count ?? P.count;
  for (let k = 0; k < n; k += 3) go(at(k), at(k + 1), at(k + 2), 0);
  // Weld again: neighbours share corners.
  const seen = new Map<string, number>();
  const wp: number[] = [];
  const wn: number[] = [];
  const idx: number[] = [];
  for (let k = 0; k < pos.length; k += 3) {
    const key = `${pos[k]!.toFixed(4)},${pos[k + 1]!.toFixed(4)},${pos[k + 2]!.toFixed(4)},${nrm[k]!.toFixed(2)},${nrm[k + 1]!.toFixed(2)},${nrm[k + 2]!.toFixed(2)}`;
    let i = seen.get(key);
    if (i === undefined) {
      seen.set(key, (i = wp.length / 3));
      wp.push(pos[k]!, pos[k + 1]!, pos[k + 2]!);
      wn.push(nrm[k]!, nrm[k + 1]!, nrm[k + 2]!);
    }
    idx.push(i);
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.Float32BufferAttribute(wp, 3));
  out.setAttribute("normal", new THREE.Float32BufferAttribute(wn, 3));
  out.setIndex(idx);
  split.set(g, out);
  return out;
}

function visible(o: THREE.Object3D, root: THREE.Object3D): boolean {
  for (let p: THREE.Object3D | null = o; p && p !== root.parent; p = p.parent) if (!p.visible) return false;
  return true;
}

function copyIndex(g: THREE.BufferGeometry, m: THREE.Matrix4, out: Uint32Array, at: number, base: number, back = false): number {
  const n = g.index?.count ?? g.attributes.position!.count;
  const flip = m.determinant() < 0 !== back;
  for (let k = 0; k < n; k++) {
    const kk = flip ? k - (k % 3) + (2 - (k % 3)) : k;
    out[at + k] = base + (g.index ? g.index.getX(kk) : kk);
  }
  return at + n;
}

const cache = new Map<string, Proto>();
export function clearPrototypes(): void {
  cache.clear();
}
export const protoCount = () => cache.size;

const DUMMY = new THREE.MeshBasicMaterial();
/** Same contract as the web buildFurniture, backed by a shared prototype. */
export function buildFurniture(ctx: FurnitureBuildContext): THREE.Object3D {
  registerWallScreenFurniture();
  const { id, x: _x, z: _z, rot: _r, scale: _s, ...look } = ctx.item as FurnitureBuildContext["item"] & Record<string, unknown>;
  const key = `${JSON.stringify(look)}|${ctx.room?.kind}|${ctx.lighting}`;
  let p = cache.get(key);
  if (!p) cache.set(key, (p = flatten(buildWeb(ctx))));
  const g = new THREE.Group();
  g.name = `furniture:${id}`;
  g.userData = { ...p.userData, furnitureId: id, furnitureType: ctx.item.type, proto: p };
  g.add(new THREE.Mesh(p.bounds, DUMMY));
  return g;
}
