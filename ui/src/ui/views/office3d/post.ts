/**
 * Post-processing chain + quality tiers.
 *
 *   high:   MSAA ×4 HDR target → GTAO (ambient occlusion) → Unreal bloom →
 *           ACES output → vignette/grade
 *   medium: HDR target → bloom → ACES output → vignette → FXAA
 *   low:    direct render (renderer MSAA), ACES in the material pipeline
 *
 * `AutoQuality` steps the tier down when the frame rate stays low.
 */
import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { FXAAPass } from "three/examples/jsm/postprocessing/FXAAPass.js";
import { GTAOPass } from "three/examples/jsm/postprocessing/GTAOPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";

export type OfficeQuality = "high" | "medium" | "low";
export type QualitySetting = OfficeQuality | "auto";

export interface TierSpec {
  pixelRatio: number;
  ao: boolean;
  bloom: boolean;
  composer: boolean;
  msaa: number;
  fxaa: boolean;
  shadows: boolean;
  shadowSize: number;
  maxLights: number;
  tags: number;
}

export const TIERS: Record<OfficeQuality, TierSpec> = {
  high: { pixelRatio: 1.5, ao: true, bloom: true, composer: true, msaa: 4, fxaa: false, shadows: true, shadowSize: 4096, maxLights: 10, tags: 16 },
  medium: { pixelRatio: 1.25, ao: false, bloom: true, composer: true, msaa: 0, fxaa: true, shadows: true, shadowSize: 2048, maxLights: 7, tags: 12 },
  low: { pixelRatio: 1, ao: false, bloom: false, composer: false, msaa: 0, fxaa: false, shadows: true, shadowSize: 1024, maxLights: 4, tags: 8 },
};

export function tierSpec(q: OfficeQuality, mobile = false): TierSpec {
  const s = { ...TIERS[q] };
  if (mobile) {
    s.pixelRatio = Math.min(s.pixelRatio, q === "high" ? 1.5 : 1);
    s.ao = false;
    s.shadowSize = Math.min(s.shadowSize, 2048);
    s.maxLights = Math.min(s.maxLights, 10);
    s.msaa = Math.min(s.msaa, 2);
  }
  return s;
}

const VignetteShader = {
  uniforms: { tDiffuse: { value: null }, amount: { value: 0.32 }, warmth: { value: 0.03 } },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
  fragmentShader: `uniform sampler2D tDiffuse; uniform float amount; uniform float warmth; varying vec2 vUv;
    void main(){ vec4 c = texture2D(tDiffuse, vUv); vec2 d = vUv - 0.5; float v = smoothstep(0.85, 0.2, length(d) * 1.25);
      c.rgb *= mix(1.0 - amount, 1.0, v);
      c.rgb += vec3(warmth, warmth*0.4, -warmth*0.6) * (1.0 - v);
      // gentle S-curve contrast
      c.rgb = mix(c.rgb, c.rgb*c.rgb*(3.0-2.0*c.rgb), 0.18);
      gl_FragColor = c; }`,
};

export class PostChain {
  composer: EffectComposer | null = null;
  private bloom: UnrealBloomPass | null = null;
  private gtao: GTAOPass | null = null;
  private fxaa: FXAAPass | null = null;
  spec: TierSpec;

  constructor(
    private renderer: THREE.WebGLRenderer,
    private scene: THREE.Scene,
    private camera: THREE.PerspectiveCamera,
    tier: OfficeQuality,
    private mobile = false,
  ) {
    this.spec = tierSpec(tier, mobile);
    this.build();
  }

  setTier(tier: OfficeQuality): void {
    this.spec = tierSpec(tier, this.mobile);
    this.disposeChain();
    this.build();
  }

  private build(): void {
    const s = this.spec;
    const r = this.renderer;
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, s.pixelRatio));
    if (!s.composer) return;
    const size = r.getDrawingBufferSize(new THREE.Vector2());
    const rt = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: s.msaa });
    const c = new EffectComposer(r, rt);
    c.addPass(new RenderPass(this.scene, this.camera));
    if (s.ao) {
      const ao = new GTAOPass(this.scene, this.camera, size.x, size.y);
      ao.updateGtaoMaterial({ radius: 0.45, distanceExponent: 1.4, thickness: 1.2, scale: 1.25, samples: 16, distanceFallOff: 1 });
      ao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 16 });
      ao.blendIntensity = 0.85;
      c.addPass(ao);
      this.gtao = ao;
    }
    if (s.bloom) {
      const b = new UnrealBloomPass(new THREE.Vector2(size.x / 2, size.y / 2), 0.4, 0.5, 0.92);
      c.addPass(b);
      this.bloom = b;
    }
    c.addPass(new OutputPass());
    c.addPass(new ShaderPass(VignetteShader));
    if (s.fxaa) {
      this.fxaa = new FXAAPass();
      c.addPass(this.fxaa);
    }
    this.composer = c;
  }

  setSize(w: number, h: number): void {
    this.renderer.setSize(w, h, false);
    this.composer?.setSize(w, h);
  }

  setBloom(strength: number): void {
    if (this.bloom) this.bloom.strength = strength;
  }

  render(dt: number): void {
    if (this.composer) this.composer.render(dt);
    else this.renderer.render(this.scene, this.camera);
  }

  private disposeChain(): void {
    if (!this.composer) return;
    for (const p of this.composer.passes) (p as { dispose?: () => void }).dispose?.();
    this.composer.renderTarget1.dispose();
    this.composer.renderTarget2.dispose();
    this.composer = null;
    this.bloom = null;
    this.gtao = null;
    this.fxaa = null;
  }

  dispose(): void {
    this.disposeChain();
  }
}

/** Rolling FPS meter + auto-downgrade. */
export class AutoQuality {
  private frames: number[] = [];
  private since = 0;
  fps = 60;

  constructor(private onDowngrade: () => void) {}

  /** Feed one frame's dt (seconds). Only call while rendering continuously. */
  sample(dt: number, enabled: boolean): void {
    if (dt <= 0 || dt > 0.5) return;
    this.frames.push(dt);
    if (this.frames.length > 90) this.frames.shift();
    const avg = this.frames.reduce((a, b) => a + b, 0) / this.frames.length;
    this.fps = 1 / avg;
    this.since += dt;
    if (!enabled || this.frames.length < 60 || this.since < 3) return;
    if (this.fps < 40) {
      this.since = 0;
      this.frames = [];
      this.onDowngrade();
    }
  }

  reset(): void {
    this.frames = [];
    this.since = 0;
  }
}
