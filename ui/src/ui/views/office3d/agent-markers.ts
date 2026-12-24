/**
 * Status you can read from across the building, in two draw calls for any
 * number of agents:
 *
 *   • floor markers — soft contact shadow + a ring in the status colour
 *     (gold and wider when selected, pulsing when the agent needs you);
 *   • beacons — a slim column of light over agents that need approval, are
 *     blocked or failed, so nobody has to hunt for them in a full office.
 *
 * Reduced motion keeps every marker and drops the pulsing.
 */
import * as THREE from "three";
import { PHASE_CSS, type OfficePhase } from "./run-phase";

export interface MarkerSpec {
  x: number;
  y: number;
  z: number;
  phase: OfficePhase;
  selected: boolean;
}

/** Phases where the owner has to act. */
export const ATTENTION_PHASES: ReadonlySet<OfficePhase> = new Set(["approval", "blocked", "failed"]);

const PHASE_COLOR = Object.fromEntries(Object.entries(PHASE_CSS).map(([k, v]) => [k, new THREE.Color(v)])) as Record<OfficePhase, THREE.Color>;
const BEAM_H = 5.2;
const OUT = `
  #include <tonemapping_fragment>
  #include <colorspace_fragment>`;

export class AgentMarkers {
  readonly group = new THREE.Group();
  reducedMotion = false;
  private floor!: THREE.InstancedMesh;
  private beams!: THREE.InstancedMesh;
  private floorMat: THREE.ShaderMaterial;
  private beamMat: THREE.ShaderMaterial;
  private cap = 0;
  private m = new THREE.Matrix4();

  constructor() {
    this.group.name = "agent-markers";
    this.floorMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      premultipliedAlpha: true,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      uniforms: { uTime: { value: 0 } },
      vertexShader: `attribute vec3 aState; varying vec2 vP; varying vec3 vState; varying vec3 vC;
        void main(){ vP = position.xz; vState = aState; vC = instanceColor; gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position,1.0); }`,
      // aState: x = active 0..1, y = needs you, z = selected
      fragmentShader: `uniform float uTime; varying vec2 vP; varying vec3 vState; varying vec3 vC;
        float ring(float r, float at, float w){ float d = abs(r - at); float a = fwidth(r); w = max(w, a * 0.9); return 1.0 - smoothstep(w, w + max(a, 0.004), d); }
        void main(){ float r = length(vP);
          float shadow = 0.62 * (1.0 - smoothstep(0.08, 0.52, r));
          float base = ring(r, 0.47, 0.01 + 0.008 * vState.x) * (0.35 + 0.65 * vState.x);
          float fill = vState.x * 0.16 * (1.0 - smoothstep(0.1, 0.47, r));
          float wave = fract(uTime * 0.7);
          float pulse = vState.y * ring(r, 0.47 + wave * 0.5, 0.022) * (1.0 - wave);
          float sel = vState.z * ring(r, 0.58, 0.012);
          vec3 gold = vec3(0.92, 0.68, 0.22);
          float glow = clamp(base + fill + pulse, 0.0, 1.0);
          vec3 col = vC * glow * 1.35 + gold * sel * 1.5;
          float a = clamp(shadow + glow * 0.75 + sel, 0.0, 1.0);
          if (a < 0.004) discard;
          gl_FragColor = vec4(col, a);${OUT} }`,
    });
    this.beamMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: { uTime: { value: 0 } },
      vertexShader: `varying float vY; varying vec3 vC; varying float vF;
        void main(){ vY = position.y / ${BEAM_H.toFixed(1)}; vC = instanceColor; vec4 mv = modelViewMatrix * instanceMatrix * vec4(position,1.0);
          vec3 n = normalize(normalMatrix * mat3(instanceMatrix) * normal); vF = abs(dot(n, normalize(-mv.xyz))); gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `uniform float uTime; varying float vY; varying vec3 vC; varying float vF;
        void main(){ float a = pow(clamp(1.0 - vY, 0.0, 1.0), 1.8) * smoothstep(0.0, 0.7, vF) * (0.42 + 0.12 * sin(uTime * 3.0));
          gl_FragColor = vec4(vC * 1.2, a);${OUT} }`,
    });
    this.grow(32);
  }

  private grow(n: number): void {
    this.floor?.geometry.dispose();
    this.floor?.dispose();
    this.floor?.removeFromParent();
    this.beams?.geometry.dispose();
    this.beams?.dispose();
    this.beams?.removeFromParent();
    this.cap = n;
    const fg = new THREE.PlaneGeometry(2.1, 2.1).rotateX(-Math.PI / 2);
    fg.setAttribute("aState", new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage));
    this.floor = new THREE.InstancedMesh(fg, this.floorMat, n);
    this.beams = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.2, 0.34, BEAM_H, 20, 1, true).translate(0, BEAM_H / 2, 0), this.beamMat, n);
    this.floor.name = "agent-floor-markers";
    this.beams.name = "agent-beacons";
    this.floor.renderOrder = 4;
    this.beams.renderOrder = 6;
    for (const im of [this.floor, this.beams]) {
      im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage);
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.frustumCulled = false;
      im.count = 0;
      this.group.add(im);
    }
  }

  update(list: Iterable<MarkerSpec>, t: number, count: number): void {
    if (count > this.cap) this.grow(Math.max(count, this.cap * 2));
    const time = this.reducedMotion ? 0 : t;
    this.floorMat.uniforms.uTime!.value = time;
    this.beamMat.uniforms.uTime!.value = time;
    const st = this.floor.geometry.attributes.aState as THREE.InstancedBufferAttribute;
    let n = 0;
    let b = 0;
    for (const s of list) {
      const needs = ATTENTION_PHASES.has(s.phase);
      this.m.makeTranslation(s.x, s.y + 0.022, s.z);
      this.floor.setMatrixAt(n, this.m);
      this.floor.setColorAt(n, PHASE_COLOR[s.phase]);
      st.setXYZ(n, s.phase === "idle" ? 0 : 1, needs ? 1 : 0, s.selected ? 1 : 0);
      n++;
      if (needs) {
        this.beams.setMatrixAt(b, this.m);
        this.beams.setColorAt(b, PHASE_COLOR[s.phase]);
        b++;
      }
    }
    this.floor.count = n;
    this.beams.count = b;
    this.beams.visible = b > 0;
    st.needsUpdate = true;
    for (const im of [this.floor, this.beams]) {
      im.instanceMatrix.needsUpdate = true;
      im.instanceColor!.needsUpdate = true;
    }
  }

  dispose(): void {
    this.floor.geometry.dispose();
    this.floor.dispose();
    this.beams.geometry.dispose();
    this.beams.dispose();
    this.floorMat.dispose();
    this.beamMat.dispose();
    this.group.removeFromParent();
  }
}
