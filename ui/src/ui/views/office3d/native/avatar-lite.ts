/**
 * The native bundle's `./avatars`: same class surface OfficeAgents drives, but
 * an avatar is only state (position, smoothed joints, colours). AvatarBatch
 * draws everyone with a handful of instanced meshes.
 */
import * as THREE from "three";
import { HAIR_TONES, defaultSkin, hashId } from "../avatar-skin";
import { SKIN_TONES, newRigPose, solvePose, type AvatarPose, type RigPose } from "../avatar-pose";
import type { AgentSkin } from "../types";

export { defaultSkin };
export type { AvatarPose };

/** Optional pieces, one bit each (avatar-batch collapses the ones an agent doesn't wear). */
export const PART = { bun: 1, long: 2, tie: 4, hood: 8, coat: 16, glasses: 32, headset: 64, cap: 128, chain: 256, bare: 512 } as const;

export class Avatar {
  readonly root = new THREE.Object3D();
  pose: AvatarPose = "stand";
  seatY = 0;
  status = "idle";
  selected = false;
  parts = 0;
  readonly skinC = new THREE.Color();
  readonly topC = new THREE.Color();
  readonly legC = new THREE.Color();
  readonly hairC = new THREE.Color();
  readonly accC = new THREE.Color();
  /** Smoothed joints (what is drawn). */
  readonly cur: RigPose = newRigPose();
  private readonly want: RigPose = newRigPose();
  private phase = Math.random() * 10;
  private fresh = true;

  constructor(readonly skin: AgentSkin) {
    this.root.userData.agentId = skin.agentId;
    const h = hashId(skin.agentId);
    const outfit = skin.outfit ?? "casual";
    const main = new THREE.Color(skin.bodyColor || "#2f4f8f");
    this.skinC.setHex(SKIN_TONES[h % SKIN_TONES.length]!);
    this.topC.copy(outfit === "lab" ? new THREE.Color(0xcfccc4) : outfit === "suit" ? main.clone().multiplyScalar(0.55) : main);
    this.legC.copy(outfit === "suit" ? this.topC : outfit === "lab" ? new THREE.Color(0x2b3140) : outfit === "robe" ? main : new THREE.Color(outfit === "streetwear" ? 0x1c1c22 : 0x2a3550));
    this.hairC.set(skin.hair || (HAIR_TONES[(h >>> 3) % HAIR_TONES.length] as string));
    this.accC.copy(main).lerp(new THREE.Color(0xb02a2a), outfit === "suit" ? 0.6 : 0.1);
    const acc = skin.accessory ?? "none";
    const style = (h >>> 5) % 3;
    this.parts =
      (style === 0 ? PART.bun : style === 1 ? PART.long : 0) |
      (outfit === "suit" ? PART.tie : outfit === "hoodie" ? PART.hood : outfit === "lab" || outfit === "robe" ? PART.coat : outfit === "casual" ? PART.bare : 0) |
      (acc === "glasses" ? PART.glasses : acc === "headset" ? PART.headset : acc === "cap" ? PART.cap : acc === "chain" ? PART.chain : 0);
  }

  setStatus(s: string): void {
    this.status = s;
  }
  setSelected(on: boolean): void {
    this.selected = on;
  }
  get tagHeight(): number {
    return this.pose === "sit" || this.pose === "type" || this.pose === "think" ? 1.62 : 2.05;
  }

  update(dt: number, t: number, speed = 0): void {
    if (this.pose === "walk") this.phase += dt * (4 + speed * 3.2);
    solvePose(this.want, this.pose, t, this.phase, this.seatY);
    const k = this.fresh ? 1 : 1 - Math.exp(-dt * 10);
    this.fresh = false;
    const c = this.cur;
    const w = this.want;
    c.hipL += (w.hipL - c.hipL) * k;
    c.hipR += (w.hipR - c.hipR) * k;
    c.kneeL += (w.kneeL - c.kneeL) * k;
    c.kneeR += (w.kneeR - c.kneeR) * k;
    c.shL += (w.shL - c.shL) * k;
    c.shR += (w.shR - c.shR) * k;
    c.elL += (w.elL - c.elL) * k;
    c.elR += (w.elR - c.elR) * k;
    c.shLz += (w.shLz - c.shLz) * k;
    c.shRz += (w.shRz - c.shRz) * k;
    c.lean += (w.lean - c.lean) * k;
    c.head += (w.head - c.head) * k;
    c.y += (w.y - c.y) * k;
    c.bob = w.bob;
  }

  faceCamera(): void {}
  dispose(): void {
    this.root.removeFromParent();
  }
}
