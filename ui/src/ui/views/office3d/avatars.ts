/**
 * Stylised agent avatars. Each one is a single skinned mesh: every body part,
 * garment and accessory is merged into one vertex-coloured geometry that
 * follows an 11-bone rig, so an agent costs ONE draw call per pass (it used to
 * be about a dozen). Roughness / metalness travel per vertex, so skin, fabric,
 * leather and gold still read differently under one shared material.
 *
 * A skin with an imageUrl shows a camera-facing portrait instead of the rig.
 * Status rings, contact shadows and beacons live in agent-markers.ts.
 */
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { HAIR_TONES, defaultSkin, hashId as hashString } from "./avatar-skin";
import { HIP_H, SKIN_TONES, STATUS_COLORS, isSeatedPose, newRigPose, solvePose, type AvatarPose } from "./avatar-pose";
import type { AgentSkin } from "./types";

export { defaultSkin };

export type { AvatarPose };
export { STATUS_COLORS };

const BONES = ["body", "hips", "chest", "head", "hipL", "hipR", "kneeL", "kneeR", "shL", "shR", "elL", "elR"] as const;
type BoneName = (typeof BONES)[number];
type JointName = "hipL" | "hipR" | "kneeL" | "kneeR" | "shL" | "shR" | "elL" | "elR";
const JOINTS: readonly JointName[] = ["hipL", "hipR", "kneeL", "kneeR", "shL", "shR", "elL", "elR"];

const THIGH = 0.42;
const SHIN = 0.4;
const UPPER_ARM = 0.27;
const FOREARM = 0.25;

/** Rest position of every bone relative to its parent (metres). */
const REST: Record<BoneName, { parent: BoneName | null; p: [number, number, number] }> = {
  body: { parent: null, p: [0, 0, 0] },
  hips: { parent: "body", p: [0, HIP_H, 0] },
  chest: { parent: "hips", p: [0, 0.06, 0] },
  head: { parent: "chest", p: [0, 0.7, 0.005] },
  hipL: { parent: "hips", p: [-0.088, -0.02, 0] },
  hipR: { parent: "hips", p: [0.088, -0.02, 0] },
  kneeL: { parent: "hipL", p: [0, -THIGH, 0] },
  kneeR: { parent: "hipR", p: [0, -THIGH, 0] },
  shL: { parent: "chest", p: [-0.205, 0.475, 0] },
  shR: { parent: "chest", p: [0.205, 0.475, 0] },
  elL: { parent: "shL", p: [0, -UPPER_ARM, 0] },
  elR: { parent: "shR", p: [0, -UPPER_ARM, 0] },
};

const restWorld = new Map<BoneName, THREE.Vector3>();
for (const b of BONES) {
  const r = REST[b];
  restWorld.set(b, new THREE.Vector3(...r.p).add(r.parent ? restWorld.get(r.parent)! : new THREE.Vector3()));
}

/** Body profile (radius, height above the hips) turned on a lathe, flattened front-to-back. */
const profile = (pts: Array<[number, number]>, seg = 22) => new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(r, y)), seg);

const geo = {
  torso: profile([[0.0, -0.02], [0.135, -0.02], [0.15, 0.03], [0.148, 0.12], [0.158, 0.24], [0.182, 0.36], [0.188, 0.44], [0.165, 0.505], [0.105, 0.545], [0.055, 0.56], [0, 0.565]]),
  jacket: profile([[0.156, -0.1], [0.166, -0.06], [0.16, 0.04], [0.158, 0.12], [0.168, 0.24], [0.193, 0.36], [0.2, 0.44], [0.178, 0.507], [0.118, 0.548], [0.075, 0.56]]),
  pelvis: new THREE.SphereGeometry(0.15, 18, 12),
  belt: new THREE.TorusGeometry(0.137, 0.013, 6, 26),
  head: profile([[0, -0.165], [0.045, -0.163], [0.09, -0.142], [0.121, -0.1], [0.14, -0.04], [0.148, 0.03], [0.141, 0.09], [0.115, 0.138], [0.07, 0.165], [0, 0.175]], 28),
  ear: new THREE.SphereGeometry(0.028, 10, 8),
  nose: new THREE.SphereGeometry(0.016, 10, 8),
  eye: new THREE.SphereGeometry(0.0175, 12, 10),
  glint: new THREE.SphereGeometry(0.005, 6, 5),
  brow: new THREE.CapsuleGeometry(0.0055, 0.032, 3, 8),
  mouth: new THREE.TorusGeometry(0.026, 0.0045, 5, 12, Math.PI * 0.8),
  hairCap: new THREE.SphereGeometry(0.16, 26, 14, 0, Math.PI * 2, 0, Math.PI * 0.52),
  lock: new THREE.SphereGeometry(0.05, 12, 9),
  bun: new THREE.SphereGeometry(0.066, 14, 10),
  curl: new THREE.IcosahedronGeometry(0.052, 1),
  curtain: new THREE.CapsuleGeometry(0.05, 0.16, 5, 12),
  neck: new THREE.CylinderGeometry(0.052, 0.062, 0.12, 14),
  upperArm: new THREE.CapsuleGeometry(0.052, UPPER_ARM - 0.02, 5, 12),
  foreArm: new THREE.CapsuleGeometry(0.042, FOREARM - 0.03, 5, 12),
  shoulder: new THREE.SphereGeometry(0.066, 14, 10),
  cuff: new THREE.CylinderGeometry(0.046, 0.048, 0.03, 14),
  palm: new THREE.CapsuleGeometry(0.033, 0.035, 4, 10),
  thumb: new THREE.CapsuleGeometry(0.012, 0.025, 3, 8),
  thigh: new THREE.CapsuleGeometry(0.076, THIGH - 0.06, 5, 14),
  shin: new THREE.CapsuleGeometry(0.059, SHIN - 0.06, 5, 14),
  shoe: new THREE.CapsuleGeometry(0.05, 0.115, 5, 12),
  sole: new THREE.BoxGeometry(0.096, 0.022, 0.225),
  collar: new THREE.TorusGeometry(0.078, 0.02, 8, 22),
  lapel: new THREE.BoxGeometry(0.055, 0.25, 0.012),
  shirt: new THREE.BoxGeometry(0.115, 0.27, 0.012),
  tie: new THREE.BoxGeometry(0.036, 0.23, 0.012),
  button: new THREE.CylinderGeometry(0.009, 0.009, 0.006, 10),
  square: new THREE.BoxGeometry(0.05, 0.02, 0.008),
  hood: new THREE.TorusGeometry(0.098, 0.042, 8, 20, Math.PI * 1.25),
  cord: new THREE.CapsuleGeometry(0.0055, 0.1, 3, 6),
  pocket: new THREE.CapsuleGeometry(0.045, 0.12, 4, 10),
  zip: new THREE.BoxGeometry(0.01, 0.42, 0.006),
  coat: new THREE.CylinderGeometry(0.166, 0.225, 0.52, 22, 1, true),
  badge: new THREE.BoxGeometry(0.052, 0.07, 0.006),
  strap: new THREE.CapsuleGeometry(0.006, 0.2, 3, 6),
  chain: new THREE.TorusGeometry(0.092, 0.007, 6, 26),
  lens: new THREE.TorusGeometry(0.031, 0.0055, 6, 18),
  bridge: new THREE.BoxGeometry(0.026, 0.005, 0.005),
  temple: new THREE.BoxGeometry(0.005, 0.007, 0.13),
  band: new THREE.TorusGeometry(0.163, 0.012, 6, 26, Math.PI),
  cup: new THREE.CylinderGeometry(0.042, 0.042, 0.036, 16),
  mic: new THREE.CapsuleGeometry(0.0055, 0.11, 3, 6),
  capTop: new THREE.SphereGeometry(0.163, 22, 10, 0, Math.PI * 2, 0, Math.PI * 0.47),
  brim: new THREE.CylinderGeometry(0.115, 0.125, 0.012, 20, 1, false, -Math.PI / 2, Math.PI),
  watch: new THREE.TorusGeometry(0.046, 0.011, 6, 16),
};

/** Shared by every avatar; colour, roughness and metalness come from the vertices. */
let sharedMaterial: THREE.MeshStandardMaterial | null = null;
let materialUsers = 0;
function avatarMaterial(): THREE.MeshStandardMaterial {
  if (sharedMaterial) return sharedMaterial;
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 1, side: THREE.DoubleSide, envMapIntensity: 1.15 });
  m.name = "avatar";
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace("#include <common>", "#include <common>\nattribute vec2 aFinish;\nvarying vec2 vFinish;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvFinish = aFinish;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec2 vFinish;")
      .replace("#include <roughnessmap_fragment>", "float roughnessFactor = vFinish.x;")
      .replace("#include <metalnessmap_fragment>", "float metalnessFactor = vFinish.y;")
      // Soft rim: figures separate from dark floors without extra lights.
      .replace("#include <opaque_fragment>", "float rim = pow(1.0 - saturate(dot(normalize(vViewPosition), normal)), 3.0);\noutgoingLight += diffuseColor.rgb * rim * 0.35 + vec3(0.05, 0.04, 0.022) * rim;\n#include <opaque_fragment>");
  };
  m.customProgramCacheKey = () => "office-avatar-1";
  sharedMaterial = m;
  return m;
}

interface Finish {
  c: THREE.Color;
  r: number;
  m: number;
}
const fin = (c: THREE.ColorRepresentation, r = 0.8, m = 0): Finish => ({ c: new THREE.Color(c), r, m });

/** Collects parts in bind pose, then merges them into one skinned geometry. */
class BodyBuilder {
  private parts: THREE.BufferGeometry[] = [];
  private mat = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private e = new THREE.Euler();

  add(bone: BoneName, g: THREE.BufferGeometry, f: Finish, p: [number, number, number], rot: [number, number, number] = [0, 0, 0], scale: [number, number, number] | number = 1): void {
    const s = typeof scale === "number" ? ([scale, scale, scale] as const) : scale;
    const at = restWorld.get(bone)!;
    this.mat.compose(new THREE.Vector3(at.x + p[0], at.y + p[1], at.z + p[2]), this.q.setFromEuler(this.e.set(rot[0], rot[1], rot[2])), new THREE.Vector3(s[0], s[1], s[2]));
    const out = (g.index ? g.toNonIndexed() : g.clone()).applyMatrix4(this.mat);
    for (const k of Object.keys(out.attributes)) if (k !== "position" && k !== "normal") out.deleteAttribute(k);
    const n = out.attributes.position!.count;
    const col = new Float32Array(n * 3);
    const finish = new Float32Array(n * 2);
    const si = new Uint16Array(n * 4);
    const sw = new Float32Array(n * 4);
    const idx = BONES.indexOf(bone);
    for (let i = 0; i < n; i++) {
      f.c.toArray(col, i * 3);
      finish[i * 2] = f.r;
      finish[i * 2 + 1] = f.m;
      si[i * 4] = idx;
      sw[i * 4] = 1;
    }
    out.setAttribute("color", new THREE.BufferAttribute(col, 3));
    out.setAttribute("aFinish", new THREE.BufferAttribute(finish, 2));
    out.setAttribute("skinIndex", new THREE.BufferAttribute(si, 4));
    out.setAttribute("skinWeight", new THREE.BufferAttribute(sw, 4));
    out.clearGroups();
    this.parts.push(out);
  }

  build(): THREE.BufferGeometry {
    const g = mergeGeometries(this.parts, false)!;
    for (const p of this.parts) p.dispose();
    return g;
  }
}

type V3 = [number, number, number];

/** Dress one agent from its skin. Deterministic per agent id. */
function buildBody(skin: AgentSkin): THREE.BufferGeometry {
  const b = new BodyBuilder();
  const h = hashString(skin.agentId);
  const outfit = skin.outfit ?? "casual";
  const acc = skin.accessory ?? "none";
  const main = new THREE.Color(skin.bodyColor || "#2f4f8f");
  const flesh = fin(SKIN_TONES[h % SKIN_TONES.length]!, 0.52);
  const lip = fin(flesh.c.clone().lerp(new THREE.Color(0x7a2f2a), 0.45), 0.5);
  const hair = fin(skin.hair || HAIR_TONES[(h >>> 3) % HAIR_TONES.length]!, 0.46);
  const ink = fin(0x15110f, 0.22);
  const white = fin(0xf4f1ea, 0.62);
  const gold = fin(0xe0b24a, 0.24, 1);
  const black = fin(0x121215, 0.42);
  const cloth = outfit === "lab" ? fin(0xdad7cf, 0.72) : outfit === "suit" ? fin(main.clone().multiplyScalar(0.5), 0.66) : fin(main, 0.86);
  const clothDark = fin(cloth.c.clone().multiplyScalar(0.72), 0.82);
  const pants = outfit === "suit" ? cloth : outfit === "robe" ? cloth : fin(outfit === "streetwear" ? 0x1b1b20 : outfit === "lab" ? 0x2a2f3a : 0x262b38, 0.84);
  const shoe = outfit === "streetwear" || outfit === "hoodie" ? white : fin(0x17130f, 0.32);
  const under = outfit === "suit" || outfit === "lab" ? white : outfit === "streetwear" ? fin(0x17171b, 0.8) : cloth;

  // Torso
  const flat: V3 = [1, 1, 0.74];
  b.add("hips", geo.pelvis, pants, [0, 0.0, 0], [0, 0, 0], [1.02, 0.72, 0.8]);
  b.add("hips", geo.belt, fin(0x1a1512, 0.4), [0, 0.055, 0], [Math.PI / 2, 0, 0], [1, 0.74, 1]);
  b.add("hips", geo.button, gold, [0, 0.055, 0.108], [Math.PI / 2, 0, 0], [1.6, 1, 1.3]);
  b.add("chest", geo.torso, under, [0, 0, 0], [0, 0, 0], flat);
  b.add("chest", geo.neck, flesh, [0, 0.575, 0]);

  if (outfit === "suit") {
    b.add("chest", geo.jacket, cloth, [0, 0, 0], [0, 0, 0], flat);
    b.add("chest", geo.shirt, white, [0, 0.39, 0.128], [-0.08, 0, 0], [0.9, 1, 1]);
    b.add("chest", geo.tie, fin(main.clone().lerp(new THREE.Color(0xc79a3c), 0.7), 0.5), [0, 0.385, 0.138], [-0.08, 0, 0]);
    for (const s of [-1, 1]) b.add("chest", geo.lapel, clothDark, [s * 0.056, 0.385, 0.136], [-0.08, s * 0.25, s * -0.2]);
    b.add("chest", geo.collar, white, [0, 0.548, 0], [Math.PI / 2, 0, 0], [0.92, 0.86, 0.9]);
    b.add("chest", geo.square, gold, [0.11, 0.4, 0.121], [0, 0.35, 0.1]);
    b.add("chest", geo.button, ink, [0.012, 0.2, 0.13], [Math.PI / 2, 0, 0]);
    b.add("chest", geo.button, ink, [0.012, 0.12, 0.124], [Math.PI / 2, 0, 0]);
  } else if (outfit === "hoodie") {
    b.add("chest", geo.jacket, cloth, [0, 0, 0], [0, 0, 0], [1.03, 1, 0.8]);
    b.add("chest", geo.hood, clothDark, [0, 0.535, -0.035], [Math.PI / 2 + 0.25, 0, Math.PI + 0.39]);
    for (const s of [-1, 1]) b.add("chest", geo.cord, white, [s * 0.03, 0.44, 0.148], [-0.05, 0, 0]);
    b.add("chest", geo.pocket, clothDark, [0, 0.09, 0.105], [0, 0, Math.PI / 2], [1, 1, 0.5]);
  } else if (outfit === "streetwear") {
    b.add("chest", geo.jacket, cloth, [0, 0.01, 0], [0, 0, 0], [1.05, 1, 0.82]);
    b.add("chest", geo.zip, gold, [0, 0.27, 0.146], [-0.05, 0, 0]);
    b.add("chest", geo.collar, clothDark, [0, 0.548, 0], [Math.PI / 2, 0, 0], [1.05, 1, 1.4]);
    b.add("chest", geo.belt, clothDark, [0, -0.09, 0], [Math.PI / 2, 0, 0], [1.18, 0.95, 1.8]);
  } else if (outfit === "lab" || outfit === "robe") {
    b.add("chest", geo.jacket, cloth, [0, 0, 0], [0, 0, 0], [1.02, 1, 0.8]);
    b.add("hips", geo.coat, cloth, [0, -0.25, 0], [0, 0, 0], [1, 1, 0.8]);
    for (const s of [-1, 1]) b.add("chest", geo.lapel, outfit === "robe" ? gold : clothDark, [s * 0.05, 0.38, 0.143], [-0.08, s * 0.25, s * -0.18]);
    if (outfit === "robe") b.add("hips", geo.belt, gold, [0, 0.06, 0], [Math.PI / 2, 0, 0], [1.16, 0.92, 1.4]);
  } else {
    b.add("chest", geo.collar, clothDark, [0, 0.55, 0], [Math.PI / 2, 0, 0], [0.92, 0.88, 0.7]);
  }
  // Company pass on a black lanyard.
  if (outfit !== "suit" && outfit !== "robe") {
    for (const s of [-1, 1]) b.add("chest", geo.strap, black, [s * 0.036, 0.42, 0.137], [-0.1, 0, s * 0.27]);
    b.add("chest", geo.badge, gold, [0, 0.265, 0.146], [-0.04, 0, 0]);
  }
  if (acc === "chain") b.add("chest", geo.chain, gold, [0, 0.49, 0.045], [Math.PI / 2 - 0.55, 0, 0]);

  // Head + face
  b.add("head", geo.head, flesh, [0, 0, 0], [0, 0, 0], [0.98, 1.0, 1]);
  for (const s of [-1, 1]) {
    b.add("head", geo.ear, flesh, [s * 0.146, -0.005, -0.01], [0, 0, 0], [0.55, 1, 0.8]);
    b.add("head", geo.eye, ink, [s * 0.05, 0.012, 0.135], [0, 0, 0], [1, 1.2, 0.55]);
    b.add("head", geo.glint, white, [s * 0.05 + 0.006, 0.021, 0.1445]);
    b.add("head", geo.brow, hair, [s * 0.052, 0.054, 0.134], [0, 0, Math.PI / 2 + s * -0.12]);
  }
  b.add("head", geo.nose, flesh, [0, -0.022, 0.147], [0, 0, 0], [0.9, 1.1, 0.9]);
  b.add("head", geo.mouth, lip, [0, -0.057, 0.126], [0.3, 0, Math.PI + Math.PI * 0.1]);

  // Hair: six cuts
  const cut = (h >>> 5) % 6;
  if (acc !== "cap") {
    b.add("head", geo.hairCap, hair, [0, 0.018, -0.014], [-0.3, 0, 0], [1.0, 1.04, 1.02]);
    if (cut === 0) b.add("head", geo.bun, hair, [0, 0.145, -0.105]);
    if (cut === 1) {
      for (const s of [-1, 1]) b.add("head", geo.curtain, hair, [s * 0.118, -0.06, -0.045], [0, 0, s * 0.06]);
      b.add("head", geo.curtain, hair, [0, -0.07, -0.105], [0, 0, 0], [2.1, 1, 0.9]);
    }
    if (cut === 2) for (let i = 0; i < 5; i++) b.add("head", geo.lock, hair, [-0.085 + i * 0.043, 0.125 + (i % 2) * 0.012, 0.085], [0, 0, 0.3], [1, 0.72, 1]);
    if (cut === 3) {
      for (let i = 0; i < 17; i++) {
        const a = i * 2.4;
        const y = 0.17 - (i / 17) * 0.13;
        const r = 0.145 * Math.sqrt(Math.max(0.05, 1 - (y / 0.19) ** 2)) + 0.012;
        b.add("head", geo.curl, hair, [Math.cos(a) * r, y, Math.sin(a) * r - 0.022]);
      }
    }
    if (cut === 4) b.add("head", geo.lock, hair, [0.035, 0.142, 0.07], [0.3, 0.3, 0.2], [2, 0.75, 1.25]);
  } else {
    const cap = fin(main.clone().multiplyScalar(0.85), 0.7);
    b.add("head", geo.hairCap, hair, [0, 0.0, -0.014], [-0.3, 0, 0]);
    b.add("head", geo.capTop, cap, [0, 0.035, -0.002]);
    b.add("head", geo.brim, cap, [0, 0.055, 0.085], [0.12, 0, 0], [1, 1, 1.05]);
    b.add("head", geo.button, gold, [0, 0.2, -0.002], [0, 0, 0], 1.3);
  }
  if (acc === "glasses") {
    for (const s of [-1, 1]) {
      b.add("head", geo.lens, black, [s * 0.05, 0.012, 0.15]);
      b.add("head", geo.temple, black, [s * 0.135, 0.018, 0.075]);
    }
    b.add("head", geo.bridge, black, [0, 0.016, 0.153]);
  } else if (acc === "headset") {
    b.add("head", geo.band, black, [0, 0.015, 0]);
    for (const s of [-1, 1]) b.add("head", geo.cup, black, [s * 0.158, -0.005, 0], [0, 0, Math.PI / 2]);
    for (const s of [-1, 1]) b.add("head", geo.button, gold, [s * 0.178, -0.005, 0], [0, 0, Math.PI / 2], [1.6, 1, 1.6]);
    b.add("head", geo.mic, black, [-0.115, -0.062, 0.085], [1.15, -0.5, 0]);
  }

  // Limbs
  const bareArms = outfit === "casual";
  for (const [s, sh, el, hip, knee] of [[-1, "shL", "elL", "hipL", "kneeL"], [1, "shR", "elR", "hipR", "kneeR"]] as const) {
    const sleeve = under === cloth || outfit !== "casual" ? cloth : under;
    b.add(sh, geo.shoulder, sleeve, [0, -0.012, 0]);
    b.add(sh, geo.upperArm, sleeve, [0, -UPPER_ARM / 2 - 0.005, 0]);
    b.add(el, geo.foreArm, bareArms ? flesh : sleeve, [0, -FOREARM / 2, 0]);
    if (!bareArms) b.add(el, geo.cuff, outfit === "suit" ? white : clothDark, [0, -FOREARM + 0.012, 0]);
    b.add(el, geo.palm, flesh, [0, -FOREARM - 0.04, 0.004], [0, 0, 0], [0.8, 1, 1.1]);
    b.add(el, geo.thumb, flesh, [-s * 0.024, -FOREARM - 0.03, 0.026], [0.35, 0, s * 0.4]);
    if (acc === "watch" && s === -1) b.add(el, geo.watch, gold, [0, -FOREARM + 0.035, 0], [Math.PI / 2, 0, 0]);
    b.add(hip, geo.thigh, pants, [0, -THIGH / 2, 0], [0, 0, 0], [1, 1, 1]);
    b.add(knee, geo.shin, pants, [0, -SHIN / 2, 0]);
    b.add(knee, geo.shoe, shoe, [0, -SHIN - 0.02, 0.045], [Math.PI / 2, 0, 0], [0.92, 1, 0.86]);
    b.add(knee, geo.sole, outfit === "streetwear" || outfit === "hoodie" ? gold : black, [0, -SHIN - 0.054, 0.045]);
  }
  return b.build();
}

const BOUNDS = new THREE.Sphere(new THREE.Vector3(0, 0.95, 0), 1.35);

/** One avatar. `root` is positioned by the agent sim; the rig animates itself. */
export class Avatar {
  readonly root = new THREE.Group();
  private readonly bones = {} as Record<BoneName, THREE.Bone>;
  private readonly mesh: THREE.SkinnedMesh;
  private readonly target: Record<JointName, { x: number; z: number }>;
  private billboard: THREE.Mesh | null = null;
  pose: AvatarPose = "stand";
  /** Seat height offset (hips drop) when sitting. */
  seatY = 0;
  private phase = Math.random() * 10;
  private bodyY = 0;
  private readonly rig = newRigPose();
  selected = false;
  status = "idle";
  private pBob = 0;
  private pLean = 0;
  private pHead = 0;
  private pY = 0;
  private lookAt = 0;
  private disposed = false;

  constructor(readonly skin: AgentSkin) {
    for (const n of BONES) {
      const bone = new THREE.Bone();
      bone.name = n;
      bone.position.set(...REST[n].p);
      this.bones[n] = bone;
      const parent = REST[n].parent;
      if (parent) this.bones[parent].add(bone);
    }
    this.target = Object.fromEntries(JOINTS.map((j) => [j, { x: 0, z: 0 }])) as Record<JointName, { x: number; z: number }>;
    this.mesh = new THREE.SkinnedMesh(buildBody(skin), avatarMaterial());
    materialUsers++;
    this.mesh.name = "avatar";
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.add(this.bones.body);
    this.bones.body.updateMatrixWorld(true);
    this.mesh.bind(new THREE.Skeleton(BONES.map((n) => this.bones[n])), new THREE.Matrix4());
    // Fixed bounds: three would otherwise re-skin every vertex on the CPU for them.
    this.mesh.boundingSphere = BOUNDS.clone();
    this.mesh.boundingBox = new THREE.Box3(new THREE.Vector3(-0.8, -0.1, -0.8), new THREE.Vector3(0.8, 2.1, 0.8));
    this.root.add(this.mesh);
    this.root.userData.agentId = skin.agentId;
    this.mesh.userData.agentId = skin.agentId;
    if (skin.imageUrl) this.useBillboard(skin.imageUrl);
  }

  /** Replace the rig with a camera-facing portrait (uploaded / FlyPic sprite). */
  useBillboard(url: string): void {
    const loader = new THREE.TextureLoader();
    loader.setCrossOrigin("anonymous");
    loader.load(
      url,
      (tex) => {
        if (this.disposed) {
          tex.dispose();
          return;
        }
        tex.colorSpace = THREE.SRGBColorSpace;
        const aspect = tex.image && tex.image.width ? tex.image.width / tex.image.height : 0.6;
        const h = 1.8;
        const m = new THREE.MeshStandardMaterial({ map: tex, transparent: true, alphaTest: 0.35, side: THREE.DoubleSide, roughness: 0.8 });
        const p = new THREE.Mesh(new THREE.PlaneGeometry(h * aspect, h), m);
        p.position.y = h / 2;
        p.castShadow = true;
        p.userData.agentId = this.skin.agentId;
        this.billboard = p;
        this.mesh.visible = false;
        this.root.add(p);
      },
      undefined,
      () => {
        /* keep the 3D rig if the image fails */
      },
    );
  }

  setStatus(status: string): void {
    this.status = status;
  }

  setSelected(on: boolean): void {
    this.selected = on;
  }

  /** Height of the name tag anchor above root. */
  get tagHeight(): number {
    return isSeatedPose(this.pose) ? 1.62 : 2.05;
  }

  /** Turn the head towards something (radians left/right of the body). */
  setLook(yaw: number): void {
    this.lookAt = THREE.MathUtils.clamp(yaw, -0.9, 0.9);
  }

  /** Advance animation. `speed` is the current ground speed (m/s) for gait timing. */
  update(dt: number, t: number, speed = 0): void {
    if (this.pose === "walk") this.phase += dt * (4 + speed * 3.2);
    const p = this.rig;
    solvePose(p, this.pose, t, this.phase, this.seatY);
    for (const j of JOINTS) {
      this.target[j].x = p[j];
      this.target[j].z = 0;
    }
    this.target.shL.z = p.shLz;
    this.target.shR.z = p.shRz;
    this.pBob = p.bob;
    this.pLean = p.lean;
    this.pHead = p.head;
    this.pY = p.y;
    const k = 1 - Math.exp(-dt * 10);
    const b = this.bones;
    for (const j of JOINTS) {
      const r = b[j].rotation;
      r.x += (this.target[j].x - r.x) * k;
      r.z += (this.target[j].z - r.z) * k;
    }
    this.bodyY += (this.pY - this.bodyY) * k;
    b.body.position.y = this.bodyY + this.pBob;
    b.chest.rotation.x += (this.pLean - b.chest.rotation.x) * k;
    b.head.rotation.x += (this.pHead - b.head.rotation.x) * k;
    b.head.rotation.y += (this.lookAt - b.head.rotation.y) * k * 0.6;
    // Walking twist: shoulders counter the hips.
    const twist = this.pose === "walk" ? Math.sin(this.phase) * 0.12 : 0;
    b.chest.rotation.y += (-twist - b.chest.rotation.y) * k;
    if (this.billboard) this.billboard.position.y = 0.9 + this.pBob + (this.bodyY < -0.1 ? -0.3 : 0);
  }

  /** Face the camera (billboards only). */
  faceCamera(cam: THREE.Camera): void {
    if (!this.billboard) return;
    const p = this.root.position;
    this.billboard.rotation.y = Math.atan2(cam.position.x - p.x, cam.position.z - p.z) - this.root.rotation.y;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.root.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.skeleton.dispose();
    if (--materialUsers === 0) {
      sharedMaterial?.dispose();
      sharedMaterial = null;
    }
    if (this.billboard) {
      this.billboard.geometry.dispose();
      const m = this.billboard.material as THREE.MeshStandardMaterial;
      m.map?.dispose();
      m.dispose();
    }
  }
}
