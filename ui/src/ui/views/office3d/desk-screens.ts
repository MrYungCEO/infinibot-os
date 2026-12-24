/**
 * Desk monitors that show the state of whoever sits there. Every screen in the
 * building is one instanced quad drawn by one shader:
 *
 *   working / tool  scrolling lines, in the colour of the current tool
 *   thinking        three breathing dots
 *   needs approval  amber "!"        blocked / failed   red cross
 *   in audit        violet scan line done               green tick
 *   idle            dim standby bar  empty desk         off
 *
 * A gold bar along the bottom is the run's reported progress (only when the run
 * reports one). Nothing on these screens is made-up data.
 */
import * as THREE from "three";
import { PHASE_CSS, TOOL_HEX, type OfficePhase, type PhaseInfo } from "./run-phase";
import type { DeskMonitor } from "./scene-builder";

export type ScreenGlyph = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;

/** Which picture a phase shows (pure; unit-tested). */
export function screenGlyph(phase: OfficePhase | undefined): ScreenGlyph {
  switch (phase) {
    case undefined:
      return 0;
    case "working":
    case "tool":
      return 2;
    case "thinking":
      return 3;
    case "approval":
      return 4;
    case "blocked":
    case "failed":
      return 5;
    case "done":
      return 6;
    case "audit":
      return 7;
    default:
      return 1;
  }
}

/** Screen tint for a phase (tool colour while a tool runs). */
export function screenColor(info: PhaseInfo | undefined): number {
  if (!info) return 0;
  if ((info.phase === "tool" || info.phase === "working") && info.toolFamily) return TOOL_HEX[info.toolFamily];
  return Number.parseInt(PHASE_CSS[info.phase].slice(1), 16);
}

const OUT_INLINE = "\n#include <tonemapping_fragment>\n#include <colorspace_fragment>\n";
/** For renderers whose shaders write display colours themselves. */
export const OUT_DISPLAY = "\ngl_FragColor.rgb = pow(min(gl_FragColor.rgb * 1.25, vec3(1.0)), vec3(0.4545));\n";

export class DeskScreens {
  readonly group = new THREE.Group();
  reducedMotion = false;
  private mesh: THREE.InstancedMesh | null = null;
  private seats: string[] = [];
  private keys: string[] = [];
  private mat: THREE.ShaderMaterial;
  private c = new THREE.Color();

  /** `out` = how the shader writes its colour (the phone renderer has no output pass). */
  constructor(out = OUT_INLINE) {
    this.group.name = "desk-screens";
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uGain: { value: 1 } },
      vertexShader: `attribute vec4 aScreen; varying vec2 vUv; varying vec4 vS; varying vec3 vC;
        void main(){ vUv = uv; vS = aScreen; vC = instanceColor; gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position,1.0); }`,
      // aScreen: glyph, progress (<0 = none), seed, aspect
      fragmentShader: `uniform float uTime; uniform float uGain; varying vec2 vUv; varying vec4 vS; varying vec3 vC;
        float h(float n){ return fract(sin(n * 91.345) * 47453.5453); }
        float seg(vec2 p, vec2 a, vec2 b, float w){ vec2 q = p - a, d = b - a; float t = clamp(dot(q,d)/dot(d,d),0.0,1.0); return 1.0 - smoothstep(w, w + 0.02, length(q - d*t)); }
        void main(){
          float g = vS.x; vec2 uv = vUv; vec2 p = (uv - 0.5) * vec2(vS.w, 1.0);
          vec3 bg = mix(vec3(0.004,0.005,0.008), vC * 0.055, uv.y);
          float ink = 0.0;
          if (g < 0.5) { gl_FragColor = vec4(vec3(0.003), 1.0); ${out} return; }
          if (g < 1.5) { ink = 0.35 * (1.0 - smoothstep(0.012, 0.02, abs(p.y))) * step(abs(p.x), 0.16); }
          else if (g < 2.5) {
            float rows = 9.0; float y = (1.0 - uv.y) * rows + floor(uTime * 1.6 + vS.z * 7.0); float row = floor(y); float f = fract(y);
            float indent = 0.07 + 0.08 * floor(h(row + vS.z) * 3.0); float len = 0.2 + 0.55 * h(row * 1.7 + vS.z);
            float on = step(0.3, f) * step(f, 0.72) * step(indent, uv.x) * step(uv.x, indent + len);
            float gap = step(0.06, abs(uv.x - indent - len * 0.4));
            ink = on * gap * (0.45 + 0.75 * step(0.72, h(row * 3.1 + vS.z)));
          }
          else if (g < 3.5) { for (int i = 0; i < 3; i++) { float d = length(p - vec2((float(i) - 1.0) * 0.26, 0.0)); ink += (0.4 + 0.7 * (0.5 + 0.5 * sin(uTime * 3.0 - float(i) * 0.9))) * (1.0 - smoothstep(0.065, 0.085, d)); } }
          else if (g < 4.5) { ink = max(seg(p, vec2(0.0,0.24), vec2(0.0,-0.04), 0.05), 1.0 - smoothstep(0.05, 0.07, length(p - vec2(0.0,-0.22)))); bg = vC * 0.2; }
          else if (g < 5.5) { ink = max(seg(p, vec2(-0.2,-0.2), vec2(0.2,0.2), 0.045), seg(p, vec2(-0.2,0.2), vec2(0.2,-0.2), 0.045)); bg = vC * 0.2; }
          else if (g < 6.5) { ink = max(seg(p, vec2(-0.22,0.0), vec2(-0.06,-0.17), 0.045), seg(p, vec2(-0.06,-0.17), vec2(0.24,0.19), 0.045)); bg = vC * 0.12; }
          else { float y = fract(uTime * 0.35 + vS.z); ink = 0.9 * (1.0 - smoothstep(0.008, 0.03, abs(uv.y - y))) + 0.3 * step(0.5, fract(uv.y * 9.0)) * step(0.12, uv.x) * step(uv.x, 0.4 + 0.4 * h(floor(uv.y * 9.0))); }
          vec3 col = bg + vC * ink * 1.25;
          if (vS.y >= 0.0 && uv.y < 0.075) col = uv.x <= vS.y ? vec3(0.95, 0.66, 0.18) : vec3(0.03);
          vec2 e = smoothstep(vec2(0.0), vec2(0.03), uv) * smoothstep(vec2(0.0), vec2(0.03), 1.0 - uv);
          gl_FragColor = vec4(col * e.x * e.y * uGain, 1.0); ${out} }`,
    });
  }

  /** New layout: place one quad per monitor. */
  setMonitors(list: readonly DeskMonitor[]): void {
    this.mesh?.geometry.dispose();
    this.mesh?.dispose();
    this.mesh?.removeFromParent();
    this.mesh = null;
    this.seats = list.map((m) => m.furnitureId);
    this.keys = list.map(() => "");
    if (!list.length) return;
    const geo = new THREE.PlaneGeometry(1, 1);
    const st = new Float32Array(list.length * 4);
    list.forEach((m, i) => st.set([0, -1, (i * 0.618) % 1, m.w / m.h], i * 4));
    geo.setAttribute("aScreen", new THREE.InstancedBufferAttribute(st, 4).setUsage(THREE.DynamicDrawUsage));
    const im = new THREE.InstancedMesh(geo, this.mat, list.length);
    im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(list.length * 3), 3).setUsage(THREE.DynamicDrawUsage);
    list.forEach((m, i) => im.setMatrixAt(i, m.matrix));
    im.name = "desk-screens";
    im.computeBoundingSphere();
    this.mesh = im;
    this.group.add(im);
  }

  /** `at(furnitureId)` = phase of the agent whose desk it is (undefined = empty desk). */
  update(t: number, at: (furnitureId: string) => PhaseInfo | undefined, gain = 1): void {
    const im = this.mesh;
    if (!im) return;
    this.mat.uniforms.uTime!.value = this.reducedMotion ? 0.4 : t;
    this.mat.uniforms.uGain!.value = gain;
    const st = im.geometry.attributes.aScreen as THREE.InstancedBufferAttribute;
    let dirty = false;
    for (let i = 0; i < this.seats.length; i++) {
      const info = at(this.seats[i]!);
      const g = screenGlyph(info?.phase);
      const col = screenColor(info);
      const prog = info?.progress ?? -1;
      const key = `${g}|${col}|${prog}`;
      if (key === this.keys[i]) continue;
      this.keys[i] = key;
      st.setX(i, g);
      st.setY(i, prog);
      im.setColorAt(i, this.c.setHex(col));
      dirty = true;
    }
    if (dirty) {
      st.needsUpdate = true;
      im.instanceColor!.needsUpdate = true;
    }
  }

  dispose(): void {
    this.mesh?.geometry.dispose();
    this.mesh?.dispose();
    this.mat.dispose();
    this.group.removeFromParent();
  }
}

