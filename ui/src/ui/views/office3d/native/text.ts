/**
 * Text + panels drawn in GL from one signed-distance glyph atlas, so name tags
 * and wall screens need no canvas, no React views and no per-frame layout.
 */
import * as THREE from "three";
import { ATLAS_B64, FONT, GLYPHS } from "./font-atlas";

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
export function decodeBase64(s: string): Uint8Array {
  const lut = new Uint8Array(128);
  for (let i = 0; i < 64; i++) lut[B64.charCodeAt(i)] = i;
  const pad = s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0;
  const out = new Uint8Array((s.length * 3) / 4 - pad);
  for (let i = 0, o = 0; i < s.length; i += 4) {
    const n = (lut[s.charCodeAt(i)]! << 18) | (lut[s.charCodeAt(i + 1)]! << 12) | (lut[s.charCodeAt(i + 2) & 127]! << 6) | lut[s.charCodeAt(i + 3) & 127]!;
    out[o++] = n >> 16;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}

let atlas: THREE.DataTexture | null = null;
function atlasTexture(): THREE.DataTexture {
  if (atlas) return atlas;
  const a = decodeBase64(ATLAS_B64);
  const d = new Uint8Array(a.length * 4);
  for (let i = 0; i < a.length; i++) d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = d[i * 4 + 3] = a[i]!;
  atlas = new THREE.DataTexture(d, FONT.w, FONT.h, THREE.RGBAFormat, THREE.UnsignedByteType);
  atlas.minFilter = atlas.magFilter = THREE.LinearFilter;
  atlas.needsUpdate = true;
  return atlas;
}
export function disposeAtlas(): void {
  atlas?.dispose();
  atlas = null;
}

const glyph = (c: string) => GLYPHS[c] ?? (c.codePointAt(0)! > 127 ? undefined : GLYPHS["?"]);

export function textWidth(s: string, size: number): number {
  let w = 0;
  for (const c of s) w += glyph(c)?.[6] ?? 0;
  return (w * size) / FONT.em;
}

/** Drop characters the atlas can't draw (emoji, CJK) and collapse the gaps. */
export function drawable(s: string): string {
  let o = "";
  for (const c of s) o += glyph(c) ? c : /\s/.test(c) ? " " : "";
  return o.replace(/\s+/g, " ").trim();
}

/** Cut to a pixel width with an ellipsis. */
export function fitText(s: string, size: number, max: number): string {
  const t = drawable(s);
  if (textWidth(t, size) <= max) return t;
  const dots = textWidth("…", size);
  let w = 0;
  let o = "";
  for (const c of t) {
    const a = ((glyph(c)?.[6] ?? 0) * size) / FONT.em;
    if (w + a + dots > max) break;
    w += a;
    o += c;
  }
  return `${o.trimEnd()}…`;
}

export type RGBA = readonly [number, number, number, number];
export const rgba = (hex: number, a = 1): RGBA => [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255, a];
export const cssHex = (s: string | undefined, d = 0xffffff): number => (s && /^#[0-9a-f]{6}$/i.test(s) ? parseInt(s.slice(1), 16) : d);

/** Quads for rects + glyphs, y down, in local units. */
export class QuadList {
  pos: number[] = [];
  uv: number[] = [];
  col: number[] = [];
  box: number[] = [];
  anc: number[] = [];
  anchor = 0;

  private quad(x: number, y: number, w: number, h: number, u0: number, v0: number, u1: number, v1: number, c: RGBA, bx: number, by: number, r: number, k: number): void {
    for (const [i, j] of [[0, 0], [0, 1], [1, 1], [1, 0]] as const) {
      this.pos.push(x + w * i, y + h * j);
      this.uv.push(i ? u1 : u0, j ? v1 : v0);
      this.col.push(c[0], c[1], c[2], c[3]);
      this.box.push(bx, by, r, k);
      this.anc.push(this.anchor);
    }
  }
  /** Rounded rect; `stroke` > 0 draws only an outline of that width. */
  rect(x: number, y: number, w: number, h: number, r: number, c: RGBA, stroke = 0): void {
    if (w <= 0 || h <= 0) return;
    const m = 1;
    this.quad(x - m, y - m, w + m * 2, h + m * 2, -w / 2 - m, -h / 2 - m, w / 2 + m, h / 2 + m, c, w / 2, h / 2, Math.min(r, w / 2, h / 2), 1 + stroke);
  }
  /** Text with its line box's top-left (or centre / right) at x,y. Returns the width. */
  text(s: string, x: number, y: number, size: number, c: RGBA, align: "l" | "c" | "r" = "l", max = Infinity): number {
    const t = max === Infinity ? drawable(s) : fitText(s, size, max);
    const w = textWidth(t, size);
    const k = size / FONT.em;
    let px = align === "l" ? x : align === "c" ? x - w / 2 : x - w;
    for (const ch of t) {
      const g = glyph(ch);
      if (!g) continue;
      if (g[2]) this.quad(px + g[4]! * k, y + g[5]! * k, g[2]! * k, g[3]! * k, g[0]! / FONT.w, g[1]! / FONT.h, (g[0]! + g[2]!) / FONT.w, (g[1]! + g[3]!) / FONT.h, c, 0, 0, 0, 0);
      px += g[6]! * k;
    }
    return w;
  }
  geometry(reuse?: THREE.BufferGeometry): THREE.BufferGeometry {
    const g = reuse ?? new THREE.BufferGeometry();
    const n = this.pos.length / 2;
    const set = (name: string, arr: number[], size: number) => g.setAttribute(name, new THREE.BufferAttribute(new Float32Array(arr), size));
    set("aPos", this.pos, 2);
    set("aUv", this.uv, 2);
    set("aCol", this.col, 4);
    set("aBox", this.box, 4);
    set("aAnc", this.anc, 1);
    // three sizes draws from `position`.
    set("position", new Array(n * 3).fill(0), 3);
    const idx = new Uint16Array((n / 4) * 6);
    for (let i = 0, o = 0; i < n; i += 4) {
      idx[o++] = i; idx[o++] = i + 1; idx[o++] = i + 2; idx[o++] = i; idx[o++] = i + 2; idx[o++] = i + 3;
    }
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    return g;
  }
}

const FRAG = `uniform sampler2D uAtlas; varying vec2 vUv2; varying vec4 vC; varying vec4 vB; varying float vA;
void main(){ float a;
  if (vB.w < 0.5) { float d = texture2D(uAtlas, vUv2).a; float w = clamp(fwidth(d) * 0.75, 0.02, 0.3); a = smoothstep(0.5 - w, 0.5 + w, d); }
  else { vec2 q = abs(vUv2) - vB.xy + vB.z; float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - vB.z; float w = max(fwidth(d), 0.001);
    a = 1.0 - smoothstep(-w, w * 0.5, d); if (vB.w > 1.01) a *= smoothstep(-w, w, d + vB.w - 1.0); }
  a *= vC.a * vA; if (a < 0.004) discard; gl_FragColor = vec4(vC.rgb, a); }`;

const ATTR = `attribute vec2 aPos; attribute vec2 aUv; attribute vec4 aCol; attribute vec4 aBox; attribute float aAnc; varying vec2 vUv2; varying vec4 vC; varying vec4 vB; varying float vA;`;

export const MAX_ANCHORS = 60;

/** Screen-space labels pinned to world anchors. One draw call; only anchors change per frame. */
export class LabelLayer {
  readonly mesh: THREE.Mesh;
  /** xyz world, w = opacity. */
  readonly anchors: THREE.Vector4[] = Array.from({ length: MAX_ANCHORS }, () => new THREE.Vector4(0, 0, 0, 0));
  readonly scales = new Float32Array(MAX_ANCHORS).fill(1);
  private mat: THREE.ShaderMaterial;
  constructor() {
    this.mat = new THREE.ShaderMaterial({
      transparent: true, depthTest: false, depthWrite: false, toneMapped: false, side: THREE.DoubleSide,
      uniforms: { uAtlas: { value: atlasTexture() }, uA: { value: this.anchors }, uS: { value: this.scales }, uVp: { value: new THREE.Vector2(1, 1) } },
      vertexShader: `${ATTR} uniform vec4 uA[${MAX_ANCHORS}]; uniform float uS[${MAX_ANCHORS}]; uniform vec2 uVp;
        void main(){ int i = int(aAnc + 0.5); vec4 a = uA[i]; vUv2 = aUv; vC = aCol; vB = aBox; vA = a.w;
          vec4 p = projectionMatrix * viewMatrix * vec4(a.xyz, 1.0);
          if (a.w < 0.01 || p.w < 0.1) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
          vec2 c = p.xy / p.w; c += vec2(aPos.x, -aPos.y) * uS[i] * 2.0 / uVp; gl_Position = vec4(c, 0.0, 1.0); }`,
      fragmentShader: FRAG,
    });
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.renderOrder = 20;
    this.mesh.visible = false;
  }
  set(q: QuadList): void {
    this.mesh.geometry.dispose();
    this.mesh.geometry = q.geometry();
    this.mesh.visible = q.pos.length > 0;
  }
  viewport(w: number, h: number): void {
    this.mat.uniforms.uVp!.value.set(w, h);
  }
  dispose(): void {
    this.mesh.geometry.dispose();
    this.mat.dispose();
    this.mesh.removeFromParent();
  }
}

let panelMat: THREE.ShaderMaterial | null = null;
/** World-space panel: local units → `matrix` (x right, y up, centred). */
export function panelMesh(q: QuadList, matrix: THREE.Matrix4, unitsW: number, unitsH: number, metresW: number): THREE.Mesh {
  panelMat ??= new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    uniforms: { uAtlas: { value: atlasTexture() } },
    vertexShader: `${ATTR} void main(){ vUv2 = aUv; vC = aCol; vB = aBox; vA = 1.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(aPos.x, -aPos.y, 0.0, 1.0); }`,
    fragmentShader: FRAG,
  });
  const m = new THREE.Mesh(q.geometry(), panelMat);
  const s = metresW / unitsW;
  m.matrixAutoUpdate = false;
  m.matrix.copy(matrix).multiply(new THREE.Matrix4().makeScale(s, s, 1)).multiply(new THREE.Matrix4().makeTranslation(-unitsW / 2, unitsH / 2, 0));
  m.matrixWorldNeedsUpdate = true;
  m.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(unitsW / 2, -unitsH / 2, 0), unitsW * 0.6);
  m.renderOrder = 2;
  return m;
}
export function disposePanelMaterial(): void {
  panelMat?.dispose();
  panelMat = null;
}
