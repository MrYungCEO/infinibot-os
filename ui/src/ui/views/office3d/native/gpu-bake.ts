/**
 * The light of an office, drawn once by the GPU after a layout is built:
 *
 *   sun map    one byte per point: the highest thing between it and the sun
 *   contact    the furniture seen from above, blurred (soft shade under desks)
 *   floor      pendant pools + sky + window light with soft shadows, all rooms
 *
 * After that nothing is computed per frame except one lookup per pixel. Runs
 * again only when the layout, the time of day or the quality tier changes.
 */
import * as THREE from "three";
import { MODES } from "../lighting-modes";
import { screenTriangle } from "./patterns";
import { AO_H, LIGHT_RANGE, SUN, SUN_H, shared } from "./shaders";
import type { LightingMode, OfficeLayout } from "../types";
import type { BuiltOffice } from "../scene-builder";
import { isOpenAir } from "../plan";

export interface BakeRoom {
  rect: [number, number, number, number];
  open: boolean;
  /** xyz + linear rgb per lamp. */
  lamps: Array<{ x: number; y: number; z: number; r: number; g: number; b: number; range: number }>;
}
export interface LightPlan {
  mode: LightingMode;
  sun: THREE.Vector3;
  /** Rectangle on the ground that gets light data. */
  area: { x0: number; z0: number; w: number; d: number };
  rooms: BakeRoom[];
  furniture: THREE.BufferGeometry[];
  walls: THREE.BufferGeometry[];
  roof: THREE.BufferGeometry | null;
  /** Web: only what the lamps add (sun and sky are real-time there). */
  lampsOnly?: boolean;
}
export const LAMPS = 9;

export interface RoomLamp { x: number; y: number; z: number; r: number; g: number; b: number; range: number; pendant: boolean }
/** Every lamp of a room (pendants first, then what the furniture brings along) in linear light. */
export function roomLamps(office: Pick<BuiltOffice, "pendants" | "lights">, roomId: string, mode: LightingMode): RoomLamp[] {
  const spec = MODES[mode];
  const [r, g, b] = spec.bake.lamp;
  const list: RoomLamp[] = office.pendants
    .filter((p) => p.roomId === roomId)
    .map((p) => ({ x: p.x, y: p.y - 0.05, z: p.z, r: p.cool ? b * 2 : r, g: p.cool ? g * 1.15 : g, b: p.cool ? r : b, range: 7.5, pendant: true }));
  for (const q of office.lights) {
    if (q.roomId !== roomId || q.ambient) continue;
    const c = new THREE.Color(q.color);
    const i = q.intensity * (q.exterior ? spec.exterior * 1.8 : (r / 2.5) * 1.5);
    if (i < 0.02) continue;
    const p = q.position;
    list.push({ x: p.x, y: p.y, z: p.z, r: c.r * i, g: c.g * i, b: c.b * i, range: Math.max(3, q.distance * 1.4), pendant: false });
  }
  return list.slice(0, 14);
}

/** Lamp light of a whole office as one texture over its floor plan (web materials read it). */
export function lampPlan(layout: OfficeLayout, office: BuiltOffice): LightPlan {
  const M = 1;
  const { min, max } = office.bounds;
  return {
    mode: "night", sun: new THREE.Vector3(0, 1, 0), lampsOnly: true, furniture: [], walls: [], roof: null,
    area: { x0: min.x - M, z0: min.z - M, w: max.x - min.x + M * 2, d: max.z - min.z + M * 2 },
    rooms: layout.rooms.map((r) => ({ rect: [r.x, r.z, r.x + r.w, r.z + r.d], open: isOpenAir(r), lamps: roomLamps(office, r.id, "night").slice(0, LAMPS) })),
  };
}

const f = (n: number) => (Number.isInteger(n) ? `${n}.0` : `${n}`);
const VS = `varying vec2 vU; void main(){ vU = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const FLOOR = `precision highp float; varying vec2 vU; uniform vec4 uArea; uniform vec4 uRoom; uniform float uOpen; uniform vec3 uUp; uniform vec3 uSunC; uniform vec3 uSunD;
uniform vec4 uLp[${LAMPS}]; uniform vec3 uLc[${LAMPS}]; uniform sampler2D uAo; uniform vec4 uAoT; ${SUN}
void main(){ vec2 w = uArea.xy + vU * uArea.zw; vec3 p = vec3(w.x, 0.0, w.y);
  if (w.x < uRoom.x || w.x > uRoom.z || w.y < uRoom.y || w.y > uRoom.w) discard;
  // Taller blockers throw softer edges.
  float h = 0.0; for (int i = 0; i < 8; i++) { float a = float(i) * 2.4, r = sqrt((float(i) + 0.5) / 8.0) * 0.12; h += texture2D(uSun, sunUv(p + vec3(cos(a) * r, 0.0, sin(a) * r))).r * ${f(SUN_H)}; } h /= 8.0;
  float sh = 0.0, soft = 0.014 + 0.024 * h; for (int i = 0; i < 20; i++) { float a = float(i) * 2.4, r = sqrt((float(i) + 0.5) / 20.0) * soft; sh += sunTap(sunUv(p + vec3(cos(a) * r, 0.0, sin(a) * r)), 0.03); } sh /= 20.0;
  // Window light bounces off the floor around it.
  float bounce = 0.0; for (int i = 0; i < 24; i++) { float a = float(i) * 2.4, r = sqrt((float(i) + 0.5) / 24.0) * 2.2; vec2 q = clamp(p.xz + vec2(cos(a), sin(a)) * r, uRoom.xy + 0.1, uRoom.zw - 0.1); bounce += sunTap(sunUv(vec3(q.x, 0.0, q.y)), 0.03); } bounce /= 24.0;
  vec4 o = texture2D(uAo, p.xz * uAoT.xy + uAoT.zw); float ao = (1.0 - 0.62 * smoothstep(0.02, 0.75, o.g)) * (1.0 - 0.34 * o.r);
  vec4 e = vec4(p.xz - uRoom.xy, uRoom.zw - p.xz); vec4 m = mix(vec4(0.6), vec4(1.0), smoothstep(vec4(0.0), vec4(0.55), e)); ao *= mix(m.x * m.y * m.z * m.w, 1.0, uOpen);
  vec3 l = uUp * ao + uSunC * vec3(0.10, 0.075, 0.05) * bounce * ao;
  for (int i = 0; i < ${LAMPS}; i++) { vec3 L = uLp[i].xyz - p; float d2 = dot(L, L), d = sqrt(d2); float k = clamp(1.0 - d / uLp[i].w, 0.0, 1.0);
    l += uLc[i] * mix(0.13, 1.0, smoothstep(0.12, 0.7, L.y / d)) * clamp((L.y / d + 0.15) / 1.15, 0.0, 1.0) * smoothstep(0.0, 0.35, k) / (d2 + 0.3) * mix(0.35, 1.0, ao); }
  l += uSunC * uSunD.y * sh;
  gl_FragColor = vec4(sqrt(clamp(l / ${f(LIGHT_RANGE)}, 0.0, 1.0)), 1.0); }`;

const BLUR = `precision highp float; varying vec2 vU; uniform sampler2D uT; uniform vec2 uStep;
void main(){ vec4 s = texture2D(uT, vU) * 0.16; for (int i = 1; i < 7; i++) { float k = float(i); s += (texture2D(uT, vU + uStep * k) + texture2D(uT, vU - uStep * k)) * (0.14 * (1.0 - k / 7.0) + 0.01); } gl_FragColor = s / 1.12; }`;

export class LightMaps {
  private sun: THREE.WebGLRenderTarget | null = null;
  private ao: THREE.WebGLRenderTarget | null = null;
  private floor: THREE.WebGLRenderTarget | null = null;
  size = 0;

  constructor(private plan: LightPlan) {}

  /** `size` = longest side of the sun and floor maps in texels. */
  draw(r: THREE.WebGLRenderer, size: number): void {
    this.dispose();
    this.size = size = Math.min(size, r.capabilities.maxTextureSize);
    const { plan } = this;
    const spec = MODES[plan.mode].bake;
    const A = plan.area;
    const k = new THREE.Vector2(plan.sun.x / plan.sun.y, plan.sun.z / plan.sun.y);
    const prev = r.getRenderTarget();
    const keep = r.getClearColor(new THREE.Color());
    const keepA = r.getClearAlpha();
    r.setClearColor(0x000000, 0);
    const cam = new THREE.Camera();
    const make = (w: number, h: number, one = false) =>
      new THREE.WebGLRenderTarget(Math.max(4, Math.round(w)), Math.max(4, Math.round(h)), { depthBuffer: false, stencilBuffer: false, generateMipmaps: false, format: one ? THREE.RedFormat : THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    const fit = (w: number, d: number, s: number) => s / Math.max(w, d);
    const list = (geos: THREE.BufferGeometry[], mat: THREE.Material, into: THREE.Scene) => {
      for (const g of geos) {
        const m = new THREE.Mesh(g, mat);
        m.frustumCulled = false;
        m.matrixAutoUpdate = false;
        into.add(m);
      }
    };
    const highest = { depthTest: false, depthWrite: false, toneMapped: false, side: THREE.DoubleSide, transparent: true, blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor } as const;

    // ── Sun map: everything slid along the rays onto the ground, highest wins ──
    const reach = 3.1;
    const sx0 = A.x0 - Math.max(0, k.x) * reach;
    const sx1 = A.x0 + A.w - Math.min(0, k.x) * reach;
    const sz0 = A.z0 - Math.max(0, k.y) * reach;
    const sz1 = A.z0 + A.d - Math.min(0, k.y) * reach;
    const sr = fit(sx1 - sx0, sz1 - sz0, size);
    this.sun = make((sx1 - sx0) * sr, (sz1 - sz0) * sr, true);
    shared.uSunT.value.set(1 / (sx1 - sx0), 1 / (sz1 - sz0), -sx0 / (sx1 - sx0), -sz0 / (sz1 - sz0));
    shared.uSunK.value.copy(k);
    const hi = new THREE.ShaderMaterial({
      ...highest, uniforms: { uSunT: shared.uSunT, uSunK: shared.uSunK },
      vertexShader: `uniform vec4 uSunT; uniform vec2 uSunK; varying float vH; void main(){ vH = position.y / ${f(SUN_H)}; gl_Position = vec4(((position.xz - position.y * uSunK) * uSunT.xy + uSunT.zw) * 2.0 - 1.0, 0.0, 1.0); }`,
      fragmentShader: `varying float vH; void main(){ gl_FragColor = vec4(vH, 0.0, 0.0, 1.0); }`,
    });
    const s1 = new THREE.Scene();
    list([...plan.furniture, ...plan.walls, ...(plan.roof ? [plan.roof] : [])], hi, s1);
    this.render(r, s1, cam, this.sun);

    // ── Contact map ──
    const as = Math.min(1024, size / 2);
    const ar = fit(A.w, A.d, as);
    const raw = make(A.w * ar, A.d * ar);
    const half = make(A.w * ar, A.d * ar);
    this.ao = make(A.w * ar, A.d * ar);
    shared.uAoT.value.set(1 / A.w, 1 / A.d, -A.x0 / A.w, -A.z0 / A.d);
    const top = (walls: boolean) => new THREE.ShaderMaterial({
      ...highest, uniforms: { uAoT: shared.uAoT },
      vertexShader: `uniform vec4 uAoT; varying float vY; void main(){ vY = position.y; gl_Position = vec4((position.xz * uAoT.xy + uAoT.zw) * 2.0 - 1.0, 0.0, 1.0); }`,
      fragmentShader: `varying float vY; void main(){ gl_FragColor = vec4(${walls ? "0.0" : `clamp(vY / ${f(AO_H)}, 0.0, 1.0)`}, clamp(1.0 - vY / 0.45, 0.0, 1.0) * step(0.03, ${walls ? "1.0" : "vY"}), 0.0, 1.0); }`,
    });
    const s2 = new THREE.Scene();
    const ta = top(false);
    const tb = top(true);
    list(plan.furniture, ta, s2);
    list(plan.walls, tb, s2);
    this.render(r, s2, cam, raw);
    const tri = new THREE.Mesh(screenTriangle(), undefined as unknown as THREE.Material);
    tri.frustumCulled = false;
    const s3 = new THREE.Scene();
    s3.add(tri);
    const blur = new THREE.ShaderMaterial({ depthTest: false, depthWrite: false, toneMapped: false, uniforms: { uT: { value: raw.texture }, uStep: { value: new THREE.Vector2((0.27 / 7) * ar / raw.width, 0) } }, vertexShader: VS, fragmentShader: BLUR });
    tri.material = blur;
    this.render(r, s3, cam, half);
    blur.uniforms.uT!.value = half.texture;
    blur.uniforms.uStep!.value.set(0, (0.27 / 7) * ar / raw.height);
    this.render(r, s3, cam, this.ao);

    // ── Floor light ──
    const lr = fit(A.w, A.d, size);
    this.floor = make(A.w * lr, A.d * lr);
    shared.uSun.value = this.sun.texture;
    shared.uSunPx.value.set(1 / this.sun.width, 1 / this.sun.height);
    shared.uAo.value = this.ao.texture;
    if (plan.lampsOnly) shared.uSunC.value.setRGB(0, 0, 0);
    else shared.uSunC.value.setRGB(...spec.sun, THREE.LinearSRGBColorSpace);
    shared.uSunD.value.copy(plan.sun);
    if (plan.mode === "night") shared.uWarm.value.setRGB(0.62, 0.55, 0.55, THREE.LinearSRGBColorSpace);
    else shared.uWarm.value.setRGB(1, 1, 1);
    const mat = new THREE.ShaderMaterial({
      depthTest: false, depthWrite: false, toneMapped: false,
      uniforms: {
        ...shared, uArea: { value: new THREE.Vector4(A.x0, A.z0, A.w, A.d) }, uRoom: { value: new THREE.Vector4() }, uOpen: { value: 0 }, uUp: { value: new THREE.Color() },
        uLp: { value: Array.from({ length: LAMPS }, () => new THREE.Vector4()) }, uLc: { value: Array.from({ length: LAMPS }, () => new THREE.Vector3()) },
      },
      vertexShader: VS, fragmentShader: FLOOR,
    });
    tri.material = mat;
    const everywhere: BakeRoom = { rect: [A.x0 - 1, A.z0 - 1, A.x0 + A.w + 1, A.z0 + A.d + 1], open: true, lamps: [] };
    let first = true;
    for (const room of [everywhere, ...plan.rooms]) {
      const u = mat.uniforms;
      u.uRoom!.value.set(...room.rect);
      u.uOpen!.value = room.open ? 1 : 0;
      u.uUp!.value.setRGB(spec.up[0], spec.up[1], spec.up[2], THREE.LinearSRGBColorSpace).multiplyScalar(plan.lampsOnly ? 0 : room.open ? 1.25 : 1);
      for (let i = 0; i < LAMPS; i++) {
        const l = room.lamps[i];
        u.uLp!.value[i].set(l?.x ?? 0, l?.y ?? 9, l?.z ?? 0, l?.range ?? 1);
        u.uLc!.value[i].set(l?.r ?? 0, l?.g ?? 0, l?.b ?? 0);
      }
      this.render(r, s3, cam, this.floor, first);
      first = false;
    }
    shared.uLight.value = this.floor.texture;
    shared.uLightT.value.set(1 / A.w, 1 / A.d, -A.x0 / A.w, -A.z0 / A.d);

    for (const m of [hi, ta, tb, blur, mat]) m.dispose();
    raw.dispose();
    half.dispose();
    tri.geometry.dispose();
    r.setClearColor(keep, keepA);
    r.setRenderTarget(prev);
  }

  private render(r: THREE.WebGLRenderer, s: THREE.Scene, c: THREE.Camera, t: THREE.WebGLRenderTarget, clear = true): void {
    r.setRenderTarget(t);
    if (clear) r.clear(true, false, false);
    r.render(s, c);
  }

  dispose(): void {
    for (const t of [this.sun, this.ao, this.floor]) t?.dispose();
    this.sun = this.ao = this.floor = null;
    this.size = 0;
  }
}
