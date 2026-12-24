/**
 * Hover / keyboard-focus highlight for an office agent: a soft gold floor
 * ring + rim halo that follows the avatar's CURRENT position every frame.
 * One shared mesh (no per-agent cost); invisible when nothing is hovered.
 */
import * as THREE from "three";

export class HoverRing {
  readonly object = new THREE.Group();
  private ring: THREE.Mesh;
  private halo: THREE.Mesh;
  private mat: THREE.MeshBasicMaterial;
  private haloMat: THREE.MeshBasicMaterial;
  private level = 0;

  constructor(color = 0xd4af37) {
    this.object.name = "agent-hover-ring";
    this.mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending });
    this.haloMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0, depthWrite: false, side: THREE.BackSide, blending: THREE.AdditiveBlending });
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.52, 0.66, 48), this.mat);
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.position.y = 0.03;
    // Rim: a faint open cylinder around the body reads as an outline from any angle.
    this.halo = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 1.9, 32, 1, true), this.haloMat);
    this.halo.position.y = 0.95;
    this.object.add(this.ring, this.halo);
    this.object.visible = false;
    this.object.renderOrder = 5;
  }

  /** `pos` = avatar root (feet) or null when nothing is hovered. */
  update(pos: THREE.Vector3 | null, dt: number, t: number): void {
    const target = pos ? 1 : 0;
    this.level += (target - this.level) * Math.min(1, dt * 12);
    if (pos) this.object.position.set(pos.x, 0, pos.z);
    this.object.visible = this.level > 0.02;
    const pulse = 0.75 + 0.25 * Math.sin(t * 5);
    this.mat.opacity = 0.85 * this.level * pulse;
    this.haloMat.opacity = 0.16 * this.level;
    this.ring.scale.setScalar(1 + 0.06 * Math.sin(t * 5));
  }

  dispose(): void {
    this.object.removeFromParent();
    this.ring.geometry.dispose();
    this.halo.geometry.dispose();
    this.mat.dispose();
    this.haloMat.dispose();
  }
}
