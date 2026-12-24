/**
 * Draws every agent with at most 14 calls: 7 rigid body segments × 2 detail
 * levels, all instanced. Colours, outfit pieces and room light are instance
 * attributes; joint matrices are composed by hand (no Object3D per limb).
 */
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { HIP_H } from "../avatar-pose";
import { PART, type Avatar } from "./avatar-lite";
import { SUN, TONE, shared } from "./shaders";

const SLOT = { skin: 0, top: 1, leg: 2, hair: 3, dark: 4, acc: 5, white: 6, gold: 7, sleeve: 8 } as const;
type Slot = keyof typeof SLOT;

interface Bit { g: THREE.BufferGeometry; s: Slot; p?: number; x?: number; y?: number; z?: number; sx?: number; sy?: number; sz?: number; rx?: number; rz?: number }

function segment(bits: Bit[]): THREE.BufferGeometry {
  const geos = bits.map((b) => {
    const g = b.g.index ? b.g.clone() : b.g;
    const m = new THREE.Matrix4().compose(new THREE.Vector3(b.x ?? 0, b.y ?? 0, b.z ?? 0), new THREE.Quaternion().setFromEuler(new THREE.Euler(b.rx ?? 0, 0, b.rz ?? 0)), new THREE.Vector3(b.sx ?? 1, b.sy ?? 1, b.sz ?? 1));
    g.applyMatrix4(m);
    g.deleteAttribute("uv");
    const n = g.attributes.position!.count;
    const a = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) a.set([SLOT[b.s], b.p ?? 0], i * 2);
    g.setAttribute("aBit", new THREE.BufferAttribute(a, 2));
    return g;
  });
  const out = mergeGeometries(geos, false)!;
  for (const g of geos) g.dispose();
  return out;
}

/** d = 1 near, 0 far. */
function segments(d: 0 | 1): THREE.BufferGeometry[] {
  const S = (r: number, w: number, h: number) => new THREE.SphereGeometry(r, d ? w : Math.max(5, w >> 1), d ? h : Math.max(4, h >> 1));
  const C = (r: number, l: number, c: number, s: number) => new THREE.CapsuleGeometry(r, l, d ? c : 1, d ? s : 5);
  const hips: Bit[] = [{ g: S(0.16, 14, 8), s: "leg", y: 0.02, sx: 1.05, sy: 0.7, sz: 0.85 }];
  const chest: Bit[] = [
    { g: C(0.17, 0.3, 4, 14), s: "top", y: 0.27, sx: 1.08, sz: 0.78 },
    { g: new THREE.CylinderGeometry(0.06, 0.065, 0.1, d ? 9 : 5, 1, true), s: "skin", y: 0.57 },
  ];
  const head: Bit[] = [
    { g: S(0.155, 18, 12), s: "skin", sy: 1.06 },
    { g: new THREE.SphereGeometry(0.168, d ? 16 : 8, d ? 8 : 4, 0, Math.PI * 2, 0, Math.PI * 0.55), s: "hair", y: 0.02, z: -0.01, rx: -0.25 },
    { g: S(0.075, 8, 6), s: "hair", p: PART.bun, y: 0.1, z: -0.15 },
    { g: C(0.17, 0.3, 3, 10), s: "hair", p: PART.long, y: -0.12, z: -0.1, sx: 0.9, sy: 0.42, sz: 0.45 },
    { g: new THREE.SphereGeometry(0.172, d ? 16 : 8, d ? 6 : 3, 0, Math.PI * 2, 0, Math.PI * 0.5), s: "acc", p: PART.cap, y: 0.035 },
    { g: new THREE.CylinderGeometry(0.14, 0.14, 0.015, d ? 12 : 6, 1, false, -Math.PI / 2, Math.PI), s: "acc", p: PART.cap, y: 0.05, z: 0.06 },
  ];
  if (d) {
    hips.push({ g: new THREE.CylinderGeometry(0.2, 0.27, 0.62, 14, 1, true), s: "top", p: PART.coat, y: -0.15, sz: 0.8 });
    chest.push(
      { g: new THREE.TorusGeometry(0.11, 0.025, 5, 14), s: "white", p: PART.tie, y: 0.5, rx: Math.PI / 2 },
      { g: new THREE.BoxGeometry(0.05, 0.26, 0.015), s: "acc", p: PART.tie, y: 0.34, z: 0.137 },
      { g: new THREE.TorusGeometry(0.13, 0.05, 6, 14, Math.PI * 1.3), s: "top", p: PART.hood, y: 0.53, z: -0.05, rx: Math.PI / 2 + 0.2, rz: Math.PI + 0.6 },
      { g: new THREE.TorusGeometry(0.12, 0.01, 4, 18), s: "gold", p: PART.chain, y: 0.47, z: 0.06, rx: Math.PI / 2 - 0.35 },
    );
    for (const s of [-1, 1]) {
      head.push(
        { g: S(0.02, 6, 5), s: "dark", x: s * 0.052, y: 0.02, z: 0.14, sy: 1.25, sz: 0.6 },
        { g: new THREE.TorusGeometry(0.035, 0.007, 4, 12), s: "dark", p: PART.glasses, x: s * 0.055, y: 0.02, z: 0.152 },
        { g: new THREE.CylinderGeometry(0.045, 0.045, 0.03, 10), s: "dark", p: PART.headset, x: s * 0.165, rz: Math.PI / 2 },
      );
    }
    head.push({ g: new THREE.TorusGeometry(0.165, 0.012, 4, 14, Math.PI), s: "dark", p: PART.headset });
  }
  const thigh: Bit[] = [{ g: C(0.075, 0.32, 3, 9), s: "leg", y: -0.21 }];
  const shin: Bit[] = [{ g: C(0.062, 0.32, 3, 8), s: "leg", y: -0.21 }, { g: C(0.06, 0.12, 2, 7), s: "dark", y: -0.44, z: 0.05, rx: Math.PI / 2 }];
  const upper: Bit[] = [{ g: C(0.058, 0.3, 3, 8), s: "top", y: -0.15 }];
  const fore: Bit[] = [{ g: C(0.05, 0.28, 3, 8), s: "sleeve", y: -0.14 }, { g: S(0.05, 8, 6), s: "skin", y: -0.29 }];
  return [hips, chest, head, thigh, shin, upper, fore].map(segment);
}

const DOUBLE = [false, false, false, true, true, true, true];

const VERT = `
attribute vec2 aBit; attribute vec3 iSkin; attribute vec3 iTop; attribute vec3 iLeg; attribute vec3 iHair; attribute vec3 iAcc; attribute vec4 iLight;
varying vec3 vC; varying float vFog; uniform float uFogD; uniform vec3 uSunC; uniform vec3 uSunD; ${SUN} ${TONE}
float has(float b){ return mod(floor(iLight.w / b + 0.01), 2.0); }
void main(){
  float s = aBit.x; vec3 p = position;
  if (aBit.y > 0.5 && has(aBit.y) < 0.5) p = vec3(0.0);
  vec3 c = s < 0.5 ? iSkin : s < 1.5 ? iTop : s < 2.5 ? iLeg : s < 3.5 ? iHair : s < 4.5 ? vec3(0.012) : s < 5.5 ? iAcc : s < 6.5 ? vec3(0.88) : s < 7.5 ? vec3(0.85, 0.6, 0.16) : (has(512.0) > 0.5 ? iSkin : iTop);
  vec4 w = instanceMatrix * vec4(p, 1.0);
  vec3 n = normalize(mat3(instanceMatrix) * normal);
  vec3 v = normalize(cameraPosition - w.xyz);
  float rim = pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 3.0);
  // Lamps hang overhead; the sun reaches people only where it reaches the floor.
  vec3 l = iLight.rgb * (0.62 + 0.42 * n.y);
  float sd = dot(n, uSunD); if (sd > 0.0) l += uSunC * sd * sunAt(w.xyz + n * 0.04);
  vC = tone(c * l + iLight.rgb * rim * 0.14);
  vec4 mv = viewMatrix * w; vFog = 1.0 - exp(-pow(length(mv.xyz) * uFogD, 2.0)); gl_Position = projectionMatrix * mv;
}`;
const FRAG = `varying vec3 vC; varying float vFog; uniform vec3 uFog; void main(){ gl_FragColor = vec4(mix(vC, uFog, vFog), 1.0); }`;

/** out = parent · T(x,y,z) · Rx(a) · Rz(b); column-major affine 4×4. */
function joint(out: Float32Array, o: number, p: Float32Array, q: number, x: number, y: number, z: number, a: number, b: number): void {
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  const cb = b === 0 ? 1 : Math.cos(b);
  const sb = b === 0 ? 0 : Math.sin(b);
  // Columns of Rx·Rz.
  const x1 = cb;
  const y1 = ca * sb;
  const z1 = sa * sb;
  const x2 = -sb;
  const y2 = ca * cb;
  const z2 = sa * cb;
  for (let r = 0; r < 3; r++) {
    const p0 = p[q + r]!;
    const p1 = p[q + 4 + r]!;
    const p2 = p[q + 8 + r]!;
    out[o + r] = p0 * x1 + p1 * y1 + p2 * z1;
    out[o + 4 + r] = p0 * x2 + p1 * y2 + p2 * z2;
    out[o + 8 + r] = p2 * ca - p1 * sa;
    out[o + 12 + r] = p0 * x + p1 * y + p2 * z + p[q + 12 + r]!;
  }
  out[o + 3] = out[o + 7] = out[o + 11] = 0;
  out[o + 15] = 1;
}

interface Level { meshes: THREE.InstancedMesh[]; single: THREE.InstancedBufferAttribute[]; double: THREE.InstancedBufferAttribute[]; sig: string; count: number }

export interface DrawnAvatar { a: Avatar; light: THREE.Color; near: boolean }

export class AvatarBatch {
  readonly group = new THREE.Group();
  private levels: Level[] = [];
  private mat: THREE.ShaderMaterial;
  private tmp = new Float32Array(16 * 3);
  private lightAt = 0;

  constructor(readonly max = 24) {
    this.group.name = "avatars";
    this.mat = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, uniforms: { ...shared }, side: THREE.DoubleSide, toneMapped: false });
    for (const d of [1, 0] as const) {
      const mk = (n: number) => ["iSkin", "iTop", "iLeg", "iHair", "iAcc", "iLight"].map((_, i) => new THREE.InstancedBufferAttribute(new Float32Array(n * (i === 5 ? 4 : 3)), i === 5 ? 4 : 3));
      const single = mk(max);
      const double = mk(max * 2);
      const meshes = segments(d).map((g, i) => {
        const set = DOUBLE[i] ? double : single;
        ["iSkin", "iTop", "iLeg", "iHair", "iAcc", "iLight"].forEach((k, j) => g.setAttribute(k, set[j]!));
        const m = new THREE.InstancedMesh(g, this.mat, DOUBLE[i] ? max * 2 : max);
        m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        m.frustumCulled = false;
        m.matrixAutoUpdate = false;
        m.visible = false;
        this.group.add(m);
        return m;
      });
      this.levels.push({ meshes, single, double, sig: "", count: 0 });
    }
  }

  /** Pose + upload everyone in view. */
  draw(list: readonly DrawnAvatar[], t: number): void {
    const relight = t - this.lightAt > 0.12;
    if (relight) this.lightAt = t;
    for (let li = 0; li < 2; li++) {
      const lv = this.levels[li]!;
      let n = 0;
      let sig = "";
      for (const d of list) {
        if (d.near !== (li === 0) || n >= this.max) continue;
        this.pose(lv, d.a, n++);
        sig += `${d.a.root.id},`;
      }
      if (sig !== lv.sig || relight) {
        const recolor = sig !== lv.sig;
        lv.sig = sig;
        let i = 0;
        for (const d of list) {
          if (d.near !== (li === 0) || i >= this.max) continue;
          const cols = [d.a.skinC, d.a.topC, d.a.legC, d.a.hairC, d.a.accC];
          for (const [set, rep] of [[lv.single, 1], [lv.double, 2]] as const)
            for (let r = 0; r < rep; r++) {
              const k = i * rep + r;
              if (recolor) cols.forEach((c, j) => c.toArray(set[j]!.array as Float32Array, k * 3));
              (set[5]!.array as Float32Array).set([d.light.r, d.light.g, d.light.b, d.a.parts], k * 4);
            }
          i++;
        }
        for (const set of [lv.single, lv.double]) set.forEach((a, j) => { if (recolor || j === 5) a.needsUpdate = true; });
      }
      lv.count = n;
      lv.meshes.forEach((m, i) => {
        m.count = DOUBLE[i] ? n * 2 : n;
        m.visible = n > 0;
        if (n) m.instanceMatrix.needsUpdate = true;
      });
    }
  }

  private pose(lv: Level, a: Avatar, i: number): void {
    const T = this.tmp;
    const r = a.root;
    const c = Math.cos(r.rotation.y);
    const s = Math.sin(r.rotation.y);
    const k = a.cur;
    // body
    T[0] = c; T[1] = 0; T[2] = -s; T[3] = 0;
    T[4] = 0; T[5] = 1; T[6] = 0; T[7] = 0;
    T[8] = s; T[9] = 0; T[10] = c; T[11] = 0;
    T[12] = r.position.x; T[13] = r.position.y + k.y + k.bob; T[14] = r.position.z; T[15] = 1;
    const M = (n: number) => lv.meshes[n]!.instanceMatrix.array as Float32Array;
    const hips = M(0);
    const o = i * 16;
    joint(hips, o, T, 0, 0, HIP_H, 0, 0, 0);
    const chest = M(1);
    joint(chest, o, hips, o, 0, 0.06, 0, k.lean, 0);
    joint(M(2), o, chest, o, 0, 0.73, 0, k.head, 0);
    const L = i * 32;
    const thigh = M(3);
    const shin = M(4);
    joint(thigh, L, hips, o, -0.09, -0.02, 0, k.hipL, 0);
    joint(thigh, L + 16, hips, o, 0.09, -0.02, 0, k.hipR, 0);
    joint(shin, L, thigh, L, 0, -0.42, 0, k.kneeL, 0);
    joint(shin, L + 16, thigh, L + 16, 0, -0.42, 0, k.kneeR, 0);
    const up = M(5);
    const fore = M(6);
    joint(up, L, chest, o, -0.235, 0.48, 0, k.shL, k.shLz);
    joint(up, L + 16, chest, o, 0.235, 0.48, 0, k.shR, k.shRz);
    joint(fore, L, up, L, 0, -0.3, 0, k.elL, 0);
    joint(fore, L + 16, up, L + 16, 0, -0.3, 0, k.elR, 0);
  }

  dispose(): void {
    for (const l of this.levels) for (const m of l.meshes) {
      m.geometry.dispose();
      m.dispose();
    }
    this.mat.dispose();
    this.group.removeFromParent();
  }
}

// ── Sun shadows of people ───────────────────────────────────────────────────

/** One soft streak per person, only where the sun really falls on the floor. */
export class SunShadows {
  readonly mesh: THREE.Mesh;
  private g = new THREE.InstancedBufferGeometry();
  private a: THREE.InstancedBufferAttribute;
  private n = 0;
  constructor(readonly max: number) {
    this.a = new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3).setUsage(THREE.DynamicDrawUsage) as THREE.InstancedBufferAttribute;
    this.g.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0]), 3));
    this.g.setIndex([0, 1, 2, 0, 2, 3]);
    this.g.setAttribute("iA", this.a);
    this.mesh = new THREE.Mesh(this.g, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false, uniforms: { ...shared },
      // iA = x, z, height. The streak runs from the feet away from the sun.
      vertexShader: `attribute vec3 iA; uniform vec2 uSunK; varying vec2 vQ; varying vec3 vP;
        void main(){ vec2 far = -uSunK * iA.z; vec2 dir = normalize(far + 1e-5); vec2 side = vec2(-dir.y, dir.x); vQ = vec2(position.x, position.y);
          vec2 q = iA.xy + far * (position.y * 1.12 - 0.08) + side * position.x * 0.3; vP = vec3(q.x, 0.014, q.y); gl_Position = projectionMatrix * viewMatrix * vec4(vP, 1.0); }`,
      fragmentShader: `${SUN} varying vec2 vQ; varying vec3 vP;
        void main(){ float w = vQ.y > 0.8 ? 0.42 : 0.78; float e = 1.0 - smoothstep(w - 0.28 - vQ.y * 0.15, w, abs(vQ.x)); e *= smoothstep(0.0, 0.06, vQ.y) * (1.0 - smoothstep(0.93, 1.0, vQ.y));
          if (e < 0.01) discard; gl_FragColor = vec4(0.05, 0.02, 0.015, e * (0.62 - 0.2 * vQ.y) * sunAt(vP)); }`,
    }));
    this.mesh.name = "sun-shadows";
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.renderOrder = 1;
  }
  begin(): void {
    this.n = 0;
  }
  push(x: number, z: number, h: number): void {
    if (this.n < this.max) (this.a.array as Float32Array).set([x, z, h], this.n++ * 3);
  }
  end(): void {
    this.g.instanceCount = this.n;
    this.mesh.visible = this.n > 0;
    if (this.n) this.a.needsUpdate = true;
  }
  dispose(): void {
    this.g.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.removeFromParent();
  }
}

// ── Floor decals + packets ──────────────────────────────────────────────────

/** Instanced quads: shadows, status rings, pulses (flat on the floor) or glowing packets (facing the camera). */
export class SpriteBatch {
  readonly mesh: THREE.Mesh;
  private a: THREE.InstancedBufferAttribute;
  private c: THREE.InstancedBufferAttribute;
  private g = new THREE.InstancedBufferGeometry();
  private n = 0;
  constructor(readonly max: number, billboard: boolean) {
    this.a = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4).setUsage(THREE.DynamicDrawUsage) as THREE.InstancedBufferAttribute;
    this.c = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4).setUsage(THREE.DynamicDrawUsage) as THREE.InstancedBufferAttribute;
    this.g.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    this.g.setIndex([0, 1, 2, 0, 2, 3]);
    this.g.setAttribute("iA", this.a);
    this.g.setAttribute("iC", this.c);
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
      blending: billboard ? THREE.AdditiveBlending : THREE.NormalBlending,
      // iC.a > 1 → soft shadow; otherwise ring with that opacity.
      vertexShader: `attribute vec4 iA; attribute vec4 iC; varying vec2 vQ; varying vec4 vC;
        void main(){ vQ = position.xy; vC = iC; ${billboard ? "vec4 mv = viewMatrix * vec4(iA.xyz, 1.0); mv.xy += position.xy * iA.w;" : "vec4 mv = viewMatrix * vec4(iA.x + position.x * iA.w, iA.y, iA.z + position.y * iA.w, 1.0);"} gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `varying vec2 vQ; varying vec4 vC;
        void main(){ float r = length(vQ); if (r > 1.0) discard;
          ${billboard ? "float g = pow(1.0 - r, 2.2); gl_FragColor = vec4(vC.rgb * g * vC.a * 1.6, g);" : `if (vC.a > 1.0) { float s = 1.0 - r; gl_FragColor = vec4(0.0, 0.0, 0.0, s * s * 0.75 * (vC.a - 1.0)); }
          else { float w = fwidth(r); float ring = smoothstep(0.80 - w, 0.82, r) * (1.0 - smoothstep(0.97 - w, 0.99, r)); gl_FragColor = vec4(vC.rgb, (ring + 0.14 * r * r) * vC.a); }`} }`,
    });
    this.mesh = new THREE.Mesh(this.g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.renderOrder = billboard ? 8 : 1;
  }
  begin(): void {
    this.n = 0;
  }
  push(x: number, y: number, z: number, size: number, color: number, alpha: number): void {
    if (this.n >= this.max) return;
    const i = this.n++ * 4;
    const A = this.a.array as Float32Array;
    const C = this.c.array as Float32Array;
    A[i] = x; A[i + 1] = y; A[i + 2] = z; A[i + 3] = size;
    C[i] = ((color >> 16) & 255) / 255; C[i + 1] = ((color >> 8) & 255) / 255; C[i + 2] = (color & 255) / 255; C[i + 3] = alpha;
  }
  end(): void {
    this.g.instanceCount = this.n;
    this.mesh.visible = this.n > 0;
    if (this.n) this.a.needsUpdate = this.c.needsUpdate = true;
  }
  dispose(): void {
    this.g.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.removeFromParent();
  }
}
