/**
 * Overview surroundings of the web office: a warm studio sweep behind the
 * model, plus the pieces that let sunlight in only through windows and
 * skylights even though the roof (and the walls near the viewer) are not drawn.
 */
import * as THREE from "three";
import { MODES } from "./lighting-modes";
import type { BuiltOffice } from "./scene-builder";
import { roofPlan } from "./sunlight";
import type { LightingMode, OfficeLayout } from "./types";
import { WALL_HEIGHT } from "./plan";

/** Scene light that leaves three's ACES curve as exactly this display colour. */
export function throughAces(hex: number, exposure: number, out = new THREE.Color()): THREE.Color {
  const want = new THREE.Color(hex);
  const x = want.clone();
  const a = (v: number) => (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.432951) + 0.238081);
  for (let i = 0; i < 40; i++) {
    const s = exposure / 0.6;
    const [r, g, b] = [x.r * s, x.g * s, x.b * s];
    const y = [a(0.59719 * r + 0.35458 * g + 0.04823 * b), a(0.076 * r + 0.90834 * g + 0.01566 * b), a(0.0284 * r + 0.13383 * g + 0.83777 * b)] as const;
    const o = [1.60475 * y[0] - 0.53108 * y[1] - 0.07367 * y[2], -0.10208 * y[0] + 1.10813 * y[1] - 0.00605 * y[2], -0.00327 * y[0] - 0.07276 * y[1] + 1.07602 * y[2]] as const;
    const fix = (v: number, w: number, got: number) => Math.min(4, Math.max(1e-5, v * Math.min(1.6, Math.max(0.6, w / Math.max(1e-5, got)))));
    x.setRGB(fix(x.r, want.r, o[0]), fix(x.g, want.g, o[1]), fix(x.b, want.b, o[2]), THREE.LinearSRGBColorSpace);
  }
  return out.copy(x);
}

/** Zero-size geometry for every pass that does not know `aP` (so ambient occlusion never sees it). */
function hidden(points: readonly number[]): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(points.length), 3));
  g.setAttribute("aP", new THREE.BufferAttribute(new Float32Array(points), 3));
  return g;
}

export class Backdrop {
  readonly mesh: THREE.Mesh;
  private mat: THREE.ShaderMaterial;
  constructor(readonly baseY: number) {
    this.mat = new THREE.ShaderMaterial({
      depthWrite: false, depthTest: false, fog: false,
      uniforms: {
        uMid: { value: new THREE.Color() }, uEdge: { value: new THREE.Color() }, uGlow: { value: new THREE.Color() },
        uBase: { value: new THREE.Vector4(0, 0, 1, 1) }, uBaseY: { value: baseY }, uInv: { value: new THREE.Matrix4() },
      },
      vertexShader: "attribute vec3 aP; varying vec2 vU; void main(){ vU = aP.xy; gl_Position = vec4(aP.xy, 1.0, 1.0); }",
      fragmentShader: `varying vec2 vU; uniform vec3 uMid; uniform vec3 uEdge; uniform vec3 uGlow; uniform vec4 uBase; uniform float uBaseY; uniform mat4 uInv;
        void main(){ vec4 h = uInv * vec4(vU, 1.0, 1.0); vec3 d = normalize(h.xyz / h.w - cameraPosition);
          vec3 c = mix(uMid, uEdge, smoothstep(0.0, 1.35, length(vU * vec2(0.8, 0.9) + vec2(0.0, 0.05))));
          if (d.y < -0.01) { vec2 p = (cameraPosition + d * ((uBaseY - cameraPosition.y) / d.y)).xz - uBase.xy; float s = length(max(abs(p) - uBase.zw, 0.0));
            c *= mix(0.2, 1.0, smoothstep(0.0, 6.0, s)); c += uGlow * 0.35 * exp(-s * 0.2) * smoothstep(0.0, 2.0, s); }
          float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))); c *= 1.0 + (n - 0.5) * 0.05;
          gl_FragColor = vec4(c, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.mesh = new THREE.Mesh(hidden([-1, -1, 0, 3, -1, 0, -1, 3, 0]), this.mat);
    this.mesh.name = "backdrop";
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -20;
    this.mesh.onBeforeRender = (_r, _s, cam) => void this.mat.uniforms.uInv!.value.multiplyMatrices(cam.matrixWorld, cam.projectionMatrixInverse);
  }
  setBase(cx: number, cz: number, hx: number, hz: number): void {
    this.mat.uniforms.uBase!.value.set(cx, cz, hx, hz);
  }
  setMode(mode: LightingMode): void {
    const { backdrop: b, exposure } = MODES[mode];
    throughAces(b.mid, exposure, this.mat.uniforms.uMid!.value);
    throughAces(b.edge, exposure, this.mat.uniforms.uEdge!.value);
    throughAces(b.glow, exposure, this.mat.uniforms.uGlow!.value);
  }
  dispose(): void {
    this.mesh.geometry.dispose();
    this.mat.dispose();
    this.mesh.removeFromParent();
  }
}

/**
 * Shadow-only roof (minus skylights) and full-height outer walls: the sun map
 * sees a whole building while the viewer looks into an open one.
 */
export function sunBlocker(layout: OfficeLayout, office: BuiltOffice): THREE.Mesh {
  const pts: number[] = [];
  for (const q of roofPlan(layout, office.skylights)) for (const [x, z] of [[q.x0, q.z0], [q.x1, q.z0], [q.x0, q.z1], [q.x1, q.z0], [q.x1, q.z1], [q.x0, q.z1]] as const) pts.push(x, WALL_HEIGHT + 0.045, z);
  const v = new THREE.Vector3();
  for (const c of office.cutaway) {
    const keep = c.object.scale.y;
    c.object.scale.y = 1;
    c.object.updateMatrixWorld(true);
    c.object.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || (m.material as THREE.Material).transparent) return;
      m.castShadow = false;
      const P = m.geometry.attributes.position!;
      const n = m.geometry.index?.count ?? P.count;
      for (let k = 0; k < n; k++) {
        v.fromBufferAttribute(P as THREE.BufferAttribute, m.geometry.index ? m.geometry.index.getX(k) : k).applyMatrix4(m.matrixWorld);
        pts.push(v.x, v.y, v.z);
      }
    });
    c.object.scale.y = keep;
    c.object.updateMatrixWorld(true);
  }
  const mesh = new THREE.Mesh(hidden(pts), new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, side: THREE.DoubleSide }));
  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide });
  depth.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace("#include <common>", "#include <common>\nattribute vec3 aP;").replace("#include <begin_vertex>", "vec3 transformed = aP;");
  };
  mesh.customDepthMaterial = depth;
  mesh.castShadow = true;
  mesh.frustumCulled = false;
  mesh.matrixAutoUpdate = false;
  mesh.name = "sun-blocker";
  return mesh;
}
