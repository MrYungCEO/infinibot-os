/**
 * What every web office material shares on top of three's PBR:
 *
 *   - pendant light: one small texture of lamp light over the floor plan
 *     (native/gpu-bake.ts), so a room can have a dozen glowing pendants with
 *     pools on floor, desks and walls without a dozen real-time lights;
 *   - grain: wood, weave, leather and stone laid over plain colours.
 *
 * Both are texture lookups; nothing is computed per lamp or per frame.
 */
import * as THREE from "three";
import { LIGHT_RANGE, shared } from "./native/shaders";
import { detailTexture } from "./native/patterns";

/** Brightness of the lamp texture for the current time of day (it is drawn for night). */
export const lampGain = { value: new THREE.Color(0, 0, 0) };

const PLAIN = [0, 0, 0, 0] as const;
export type Grain = readonly [number, number, number, number];
/** Which grain a material carries, from its name (and how rough it is when the name says nothing). */
export function grainOf(m: THREE.Material): Grain {
  const n = m.name.toLowerCase();
  const s = m as THREE.MeshStandardMaterial;
  if (s.emissiveIntensity > 0 && s.emissive && s.emissive.r + s.emissive.g + s.emissive.b > 0.02) return PLAIN;
  if (/wood|mahog|walnut|oak|teak|ebony|bamboo|trunk/.test(n)) return [130, 0, 0, 0];
  if (/rattan/.test(n)) return [0, 160, 0, 0];
  if (/felt/.test(n)) return [0, 22, 20, 0];
  if (/fabric|velvet|linen|boucle|cushion|rug|carpet/.test(n)) return [0, 90, 40, 0];
  if (/leather|oxblood|pot|soil|stone|cork|concrete|terracotta|travertine|hedge/.test(n)) return [0, 0, 80, 0];
  if (/marble/.test(n)) return [0, 0, 60, 0];
  if (/leaf/.test(n)) return [0, 0, 70, 0];
  if (/metal|chrome|brass|gold|bronze/.test(n)) return [0, 0, 0, 40];
  return (s.roughness ?? 0) > 0.7 ? [0, 0, 50, 0] : PLAIN;
}
export const isPlain = (g: Grain): boolean => g === PLAIN;

/** Add pendant light and grain to a material (browser only; the phone bakes both). */
export function dress<T extends THREE.Material>(m: T): T {
  if (typeof document === "undefined") return m;
  const s = m as unknown as THREE.MeshStandardMaterial;
  if (!s.isMeshStandardMaterial || s.transparent) return m;
  const g = s.map ? PLAIN : grainOf(m);
  const weights = { value: new THREE.Vector4(g[0] / 255, g[1] / 255, g[2] / 255, g[3] / 255) };
  detailTexture();
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, { uLamp: shared.uLight, uLampT: shared.uLightT, uLampGain: lampGain, uGrain: shared.uDetail, uGrainW: weights });
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vRw; varying vec3 vGp; varying vec3 vGn;")
      .replace("#include <project_vertex>", `#include <project_vertex>
        { vec4 rw = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          rw = instanceMatrix * rw;
        #endif
        vRw = (modelMatrix * rw).xyz; vGp = transformed; vGn = objectNormal; }`);
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vRw; varying vec3 vGp; varying vec3 vGn; uniform sampler2D uLamp; uniform vec4 uLampT; uniform vec3 uLampGain; uniform sampler2D uGrain; uniform vec4 uGrainW;")
      .replace("#include <color_fragment>", `#include <color_fragment>
        if (uGrainW.x + uGrainW.y + uGrainW.z + uGrainW.w > 0.0) { vec3 gn = abs(vGn); vec2 gu = gn.y > max(gn.x, gn.z) ? vGp.xz : gn.x > gn.z ? vGp.zy : vGp.xy;
          diffuseColor.rgb *= max(0.0, 1.0 + dot(texture2D(uGrain, gu / vec2(1.3, 0.65)) - 0.5, uGrainW) * 2.0); }`)
      .replace("#include <lights_fragment_begin>", `#include <lights_fragment_begin>
        #if defined( RE_IndirectDiffuse )
        { vec3 wn = inverseTransformDirection(normal, viewMatrix); vec3 lamp = texture2D(uLamp, (vRw.xz + wn.xz * 0.35) * uLampT.xy + uLampT.zw).rgb;
          float h = mix(1.0, 1.7, smoothstep(0.0, 1.3, vRw.y)) * (1.0 - 0.72 * smoothstep(1.75, 2.5, vRw.y));
          irradiance += lamp * lamp * ${LIGHT_RANGE.toFixed(1)} * PI * uLampGain * h * (0.62 + 0.38 * wn.y); }
        #endif`);
  };
  m.customProgramCacheKey = () => "office-dress";
  return m;
}
