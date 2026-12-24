/**
 * Floor / wall surfaces and the grain laid over furniture, painted by the GPU
 * once at start-up. Nothing is downloaded and no pixel loop runs in JS, so a
 * phone gets 512 px wood, brick, tile and cloth in a few milliseconds.
 * All tiles are seamless; colours are stored as sqrt(linear), alpha = shine.
 */
import * as THREE from "three";
import { hashString, SURFACES as ENGINE } from "../materials";
import { SURFACE_BY_KEY, type SurfacePattern } from "../presets/surfaces";

export const PATTERN_SIZE = 512;

const KIND: Record<SurfacePattern | "brick" | "detail", number> = { plaster: 0, herringbone: 1, planks: 2, carpet: 3, marble: 4, tile: 5, stone: 6, grass: 7, panel: 8, brick: 9, concrete: 10, slats: 11, water: 5, detail: 12 };

const PAINT = `precision highp float;
uniform vec3 uA; uniform vec3 uB; uniform float uKind; uniform float uSeed; uniform float uCheck; uniform float uWeb; varying vec2 vU;
float h1(vec2 p){ vec3 q = fract(vec3(p.xyx) * 0.1031 + uSeed * 0.013); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
// Value noise that repeats every 'per' cells.
float pn(vec2 x, vec2 per){ vec2 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h1(mod(i, per)), h1(mod(i + vec2(1.0, 0.0), per)), f.x), mix(h1(mod(i + vec2(0.0, 1.0), per)), h1(mod(i + vec2(1.0), per)), f.x), f.y); }
float fbm(vec2 u, float n){ return 0.5 * pn(u * n, vec2(n)) + 0.3 * pn(u * n * 2.0, vec2(n * 2.0)) + 0.2 * pn(u * n * 4.0, vec2(n * 4.0)); }
float line(float d, float w){ return 1.0 - smoothstep(w * 0.5, w * 1.5, d); }
// l runs along the grain, c across it (metres-ish), k = which board.
float wood(float l, float c, float k){ vec2 o = vec2(k * 37.0, k * 91.0); float P = 512.0;
  float a = pn(vec2(l * 2.2, c * 26.0) + o, vec2(P)), b = pn(vec2(l * 7.0, c * 110.0) + o, vec2(P));
  float r = 0.5 + 0.5 * sin(c * 70.0 + a * 7.0 + pn(vec2(l * 1.6, c * 9.0) + o, vec2(P)) * 9.0);
  return 0.68 + 0.32 * a + 0.2 * b + 0.14 * r; }
void main(){ vec2 u = vU; vec3 c = uA; float g = 1.0;
  if (uKind < 0.5) { c = mix(uA, uB, fbm(u, 6.0) * 0.5) * (0.93 + 0.1 * pn(u * 24.0, vec2(24.0)) + 0.06 * pn(u * 170.0, vec2(170.0))); }
  else if (uKind < 1.5) { vec2 q = u * 16.0, i = floor(q); float d = mod(i.x - i.y, 8.0), l, w; vec2 id;
    if (d < 4.0) { id = vec2(i.x - d, i.y); l = q.x - id.x; w = fract(q.y); } else { float s = 7.0 - d; id = vec2(i.x, i.y - s); l = q.y - id.y; w = fract(q.x); }
    id = mod(id, 16.0); float k = h1(id + (d < 4.0 ? 0.0 : 40.0)); vec2 e = min(vec2(l, w), vec2(4.0 - l, 1.0 - w));
    c = mix(uA, uB, 0.35 * h1(id + 7.0)) * mix(0.72, 1.2, k) * wood(l * 0.2, w * 0.2, floor(k * 97.0)); float j = max(line(e.x, 0.03), line(e.y, 0.03)); c *= 1.0 - 0.62 * j; g = (0.75 + 0.35 * k) * (1.0 - j); }
  else if (uKind < 2.5 || (uKind > 10.5 && uKind < 11.5)) { float n = uKind < 5.0 ? 16.0 : 24.0; float row = floor(u.y * n); float x = fract(u.x + h1(vec2(row, 3.0))) * 2.0; float pl = floor(x), k = h1(vec2(row, pl + 11.0));
    vec2 e = vec2(min(fract(x), 1.0 - fract(x)) * 1.5, (0.5 - abs(fract(u.y * n) - 0.5)) * 3.0 / n);
    c = mix(uA, uB, 0.35 * h1(vec2(row, pl + 5.0))) * mix(0.72, 1.2, k) * wood(fract(x) * 1.5, fract(u.y * n) * 3.0 / n, floor(k * 97.0)); float j = max(line(e.x, 0.004), line(e.y, 0.005)); c *= 1.0 - 0.65 * j; g = (0.75 + 0.35 * k) * (1.0 - j); }
  else if (uKind < 3.5) { vec2 t = u * 128.0; float w = 0.5 + 0.5 * sin(t.x * 6.2832) * sin(t.y * 6.2832); float n = h1(floor(t * 2.0));
    vec2 m = abs(fract(u * 4.0) - 0.5); float di = m.x + m.y; float mot = line(abs(di - 0.42), 0.012) + 0.8 * line(abs(di - 0.2), 0.01) + line(di, 0.05);
    c = uA * (0.72 + 0.34 * w * n + 0.3 * n) * (0.9 + 0.2 * pn(u * 5.0, vec2(5.0))); c = mix(c, mix(uB, uA, 0.3), clamp(mot, 0.0, 1.0) * 0.55); g = 0.0; }
  else if (uKind < 4.5) { float w = fbm(u, 3.0), w2 = fbm(u + 0.37, 5.0); float v1 = 1.0 - abs(sin(6.2832 * (u.x + u.y + w * 1.5))); float v2 = 1.0 - abs(sin(6.2832 * (u.x * 2.0 - u.y + w2 * 1.3)));
    c = mix(uA * (0.94 + 0.1 * w), uB, clamp(pow(v1, 18.0) * 0.6 + pow(v2, 40.0) * 0.4, 0.0, 1.0)); vec2 e = min(fract(u * 2.0), 1.0 - fract(u * 2.0)); c *= 1.0 - 0.35 * line(min(e.x, e.y), 0.006); }
  else if (uKind < 6.5) { float n = uKind < 5.5 ? 8.0 : 5.0; vec2 q = u * n; vec2 i = floor(q), e2 = 0.5 - abs(fract(q) - 0.5); float e = min(e2.x, e2.y), k = h1(i);
    float odd = mod(i.x + i.y, 2.0); c = uCheck > 0.5 ? mix(uA, uB, odd) : mix(uA, uB, 0.25 * k); c *= mix(0.86, 1.1, k) * (0.9 + 0.18 * fbm(u + k, 10.0)); float j = line(e, 0.02);
    c = mix(c, uB * 0.62, j * (uCheck > 0.5 ? 0.0 : 0.8)); c *= 1.0 - 0.25 * j + 0.1 * line(abs(e - 0.05), 0.02); g = 1.0 - j; }
  else if (uKind < 7.5) { float n = fbm(u, 6.0), b = pn(u * vec2(190.0, 120.0), vec2(190.0, 120.0)); c = mix(uB, uA, n) * (0.55 + 0.8 * b) * (0.85 + 0.3 * h1(floor(u * 256.0))); c = mix(c, uA * 1.7, step(0.86, b) * 0.35); g = 0.0; }
  else if (uKind < 8.5) { float n = 6.0; float i = floor(u.x * n), x = fract(u.x * n), k = h1(vec2(i, 4.0)); c = mix(uA, uB, 0.3 * k) * mix(0.85, 1.12, k) * wood(u.y * 2.4, x * 0.4, floor(k * 97.0));
    float e = min(x, 1.0 - x); c *= 1.0 - 0.6 * line(e, 0.012); c *= 1.0 + 0.25 * line(abs(x - 0.05), 0.012) - 0.2 * line(abs(x - 0.95), 0.012); g = 0.8; }
  else if (uKind < 9.5) { vec2 s = vec2(12.0, 36.0); vec2 q = u * s; q.x += mod(floor(q.y), 2.0) * 0.5; vec2 i = floor(q); i.x = mod(i.x, s.x); vec2 e2 = (0.5 - abs(fract(q) - 0.5)) / s * 3.0; float n = pn(u * 110.0, vec2(110.0)); float k = h1(i);
    float m = line(min(e2.x, e2.y) + (n - 0.5) * 0.006, 0.009); c = mix(uA, uB, h1(i + 9.0) * 0.6) * mix(0.6, 1.3, k) * (0.8 + 0.34 * n); c *= 1.0 - 0.3 * line(abs(e2.y - 0.014), 0.008) * step(fract(q.y), 0.5);
    c = mix(c, vec3(0.42, 0.33, 0.26) * (0.75 + 0.3 * n), m); g = 0.0; }
  else if (uKind < 10.6) { c = uA * (0.74 + 0.42 * fbm(u, 4.0)) * (0.94 + 0.1 * pn(u * 200.0, vec2(200.0))); c *= 1.0 - 0.25 * step(0.93, pn(u * 90.0, vec2(90.0))); vec2 e = min(u, 1.0 - u); c *= 1.0 - 0.3 * line(min(e.x, e.y), 0.0015); }
  else { float w = wood(u.x * 1.2, u.y * 0.6, 3.0); // seams are hidden by fading into a shifted copy
    w = mix(w, wood(u.x * 1.2 - 1.2, u.y * 0.6, 3.0), smoothstep(0.85, 1.0, u.x)); w = mix(w, wood(u.x * 1.2, u.y * 0.6 - 0.6, 3.0), smoothstep(0.85, 1.0, u.y));
    vec2 t = u * 64.0; float ov = mod(floor(t.x) + floor(t.y), 2.0); vec2 q = abs(fract(t) - 0.5); float weave = mix(1.0 - q.y * 1.4, 1.0 - q.x * 1.4, ov) * (0.8 + 0.4 * h1(floor(t)));
    float cloud = fbm(u, 5.0) * 0.55 + 0.45 * pn(u * 90.0, vec2(90.0)); float br = pn(vec2(u.x * 6.0, u.y * 220.0), vec2(6.0, 220.0));
    gl_FragColor = vec4(clamp(w - 0.5, 0.0, 1.0), clamp(weave * 0.8, 0.0, 1.0), cloud, br); return; }
  gl_FragColor = vec4(uWeb > 0.5 ? clamp(c, 0.0, 1.0) : sqrt(clamp(c, 0.0, 1.0)), clamp(g, 0.0, 1.0)); }`;

export interface SurfaceTexture {
  tex: THREE.Texture;
  /** Metres per tile. */
  tile: number;
  rotate: boolean;
  /** 0 matte … 1 polished. */
  gloss: number;
}
interface Entry extends SurfaceTexture { rt: THREE.WebGLRenderTarget; a: THREE.Color; b: THREE.Color; kind: number; seed: number; check: boolean; web: boolean; by: WeakSet<THREE.WebGLRenderer> }

const cache = new Map<string, Entry>();

function entry(key: string, kind: number, a: string, b: string, tile: number, rotate: boolean, gloss: number, check = false, web = false): Entry {
  const size = web ? 1024 : PATTERN_SIZE;
  const rt = new THREE.WebGLRenderTarget(size, size, { depthBuffer: false, stencilBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, anisotropy: web ? 12 : 4, colorSpace: web ? THREE.SRGBColorSpace : THREE.NoColorSpace });
  const e: Entry = { rt, tex: rt.texture, tile, rotate, gloss, a: new THREE.Color(a), b: new THREE.Color(b), kind, seed: hashString(key.replace(/^web:/, "")) % 97, check, web, by: new WeakSet() };
  cache.set(key, e);
  return e;
}

/** `web`: twice the size, read by three's own materials (sRGB) instead of our shaders. */
export function surfaceTexture(key: string, web = false): SurfaceTexture {
  const id = web ? `web:${key}` : key;
  const hit = cache.get(id);
  if (hit) return hit;
  const sw = SURFACE_BY_KEY.get(key);
  const eng = ENGINE[key];
  const solid = /^#[0-9a-f]{6}$/i.test(key) ? key : /^#[0-9a-f]{3}$/i.test(key) ? `#${[...key.slice(1)].map((c) => c + c).join("")}` : null;
  const a = solid ?? sw?.base ?? "#8b8986";
  const b = solid ?? sw?.accent ?? a;
  const kind = key === "brick" ? KIND.brick : solid ? KIND.plaster : KIND[sw?.pattern ?? "plaster"];
  const rough = eng?.roughness ?? 0.8;
  return entry(id, kind, a, b, eng?.tile ?? 3, !!eng?.rotate, Math.max(0, 0.75 - rough) * 1.6, b.toLowerCase() === "#2a2a2c", web);
}

const DETAIL = "*detail";
export function detailTexture(): THREE.Texture {
  return (cache.get(DETAIL) ?? entry(DETAIL, KIND.detail, "#ffffff", "#ffffff", 1, false, 0)).tex;
}

/** Full-screen triangle used by every bake pass. */
export function screenTriangle(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  return g;
}

/** Paint whatever this renderer has not painted yet. */
export function paintSurfaces(r: THREE.WebGLRenderer): void {
  const todo = [...cache.values()].filter((e) => !e.by.has(r));
  if (!todo.length) return;
  const mat = new THREE.ShaderMaterial({
    depthTest: false, depthWrite: false, toneMapped: false,
    uniforms: { uA: { value: null }, uB: { value: null }, uKind: { value: 0 }, uSeed: { value: 0 }, uCheck: { value: 0 }, uWeb: { value: 0 } },
    vertexShader: `varying vec2 vU; void main(){ vU = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: PAINT,
  });
  const scene = new THREE.Scene();
  const tri = new THREE.Mesh(screenTriangle(), mat);
  tri.frustumCulled = false;
  scene.add(tri);
  const cam = new THREE.Camera();
  const prev = r.getRenderTarget();
  for (const e of todo) {
    const u = mat.uniforms;
    u.uA!.value = e.a;
    u.uB!.value = e.b;
    u.uKind!.value = e.kind;
    u.uSeed!.value = e.seed;
    u.uCheck!.value = e.check ? 1 : 0;
    u.uWeb!.value = e.web ? 1 : 0;
    r.setRenderTarget(e.rt);
    r.render(scene, cam);
    e.by.add(r);
  }
  r.setRenderTarget(prev);
  tri.geometry.dispose();
  mat.dispose();
}

/** The graphics context was lost and came back empty: paint everything again next time. */
export function forgetSurfaces(r: THREE.WebGLRenderer): void {
  for (const e of cache.values()) e.by.delete(r);
}

export function disposePatterns(): void {
  for (const t of cache.values()) t.rt.dispose();
  cache.clear();
}
