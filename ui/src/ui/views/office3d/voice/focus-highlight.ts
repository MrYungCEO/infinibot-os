/**
 * 3D highlight on the agent in voice focus:
 *   - an outline / rim glow: inverted-hull back-face copies of the avatar's
 *     meshes (gold, additive, depth-tested so walls still hide it), and
 *   - a ground halo ring under the feet.
 * `strength` (0..1) follows voice reach so the outline fades toward the range
 * edge; `pulse` animates while the agent is speaking.
 */
import * as THREE from "three";

const GOLD = new THREE.Color("#f4c95d");
const LISTEN = new THREE.Color("#7fd6ff");

function hullMaterial(): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    color: GOLD,
    side: THREE.BackSide,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
    toneMapped: false,
  });
}

export class FocusHighlight {
  private target: THREE.Object3D | null = null;
  private hulls: THREE.Mesh[] = [];
  private readonly mat = hullMaterial();
  private readonly ringMat = new THREE.MeshBasicMaterial({ color: GOLD, transparent: true, opacity: 0.8, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, toneMapped: false });
  private readonly ring: THREE.Mesh;
  private strength = 0;
  private shown = 0;
  speaking = false;
  listening = false;

  constructor(private readonly scene: THREE.Scene) {
    const g = new THREE.RingGeometry(0.55, 0.72, 48);
    g.rotateX(-Math.PI / 2);
    this.ring = new THREE.Mesh(g, this.ringMat);
    this.ring.renderOrder = 5;
    this.ring.visible = false;
    this.ring.name = "voice-focus-ring";
    scene.add(this.ring);
  }

  get targetObject(): THREE.Object3D | null {
    return this.target;
  }

  /** Point the highlight at an avatar root (null = none). */
  setTarget(root: THREE.Object3D | null): void {
    if (root === this.target) return;
    this.clearHulls();
    this.target = root;
    if (!root) return;
    const meshes: THREE.Mesh[] = [];
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || !m.geometry || m.userData.voiceHull) return;
      // Skip flat things (status ring, billboards, shadows) — only solid body parts get a hull.
      const mat = m.material as THREE.Material | undefined;
      if (mat && (mat as THREE.MeshBasicMaterial).transparent) return;
      m.geometry.computeBoundingSphere?.();
      if ((m.geometry.boundingSphere?.radius ?? 0) < 0.02) return;
      meshes.push(m);
    });
    for (const m of meshes) {
      const h = new THREE.Mesh(m.geometry, this.mat);
      h.userData.voiceHull = true;
      h.renderOrder = 4;
      h.castShadow = false;
      h.receiveShadow = false;
      // Grow about the geometry's own centre so offset limbs stay aligned.
      const c = m.geometry.boundingSphere?.center ?? new THREE.Vector3();
      const r = Math.max(0.05, m.geometry.boundingSphere?.radius ?? 0.1);
      // ~2.5 cm shell whatever the part size (a thin rim, not a glowing blob).
      const s = 1 + Math.min(0.22, 0.025 / r);
      h.scale.setScalar(s);
      h.position.copy(c).multiplyScalar(1 - s);
      h.raycast = () => {};
      m.add(h);
      this.hulls.push(h);
    }
  }

  setStrength(s: number): void {
    this.strength = Math.max(0, Math.min(1, s));
  }

  /** Per frame. */
  update(dt: number, t: number): void {
    const want = this.target ? this.strength : 0;
    this.shown += (want - this.shown) * (1 - Math.exp(-dt * 8));
    const pulse = this.speaking ? 0.75 + 0.25 * Math.sin(t * 9) : this.listening ? 0.85 + 0.15 * Math.sin(t * 5) : 1;
    const a = Math.max(0, this.shown) * pulse;
    const col = this.listening && !this.speaking ? LISTEN : GOLD;
    this.mat.color.copy(col);
    this.ringMat.color.copy(col);
    this.mat.opacity = 0.15 + 0.7 * a;
    for (const h of this.hulls) h.visible = a > 0.03;
    this.ring.visible = !!this.target && a > 0.03;
    if (this.target && this.ring.visible) {
      this.target.getWorldPosition(this.ring.position);
      this.ring.position.y += 0.03;
      const s = this.speaking ? 1 + 0.18 * (0.5 + 0.5 * Math.sin(t * 9)) : 1;
      this.ring.scale.setScalar(s);
      this.ringMat.opacity = 0.2 + 0.75 * a;
    }
  }

  private clearHulls(): void {
    for (const h of this.hulls) h.removeFromParent();
    this.hulls = [];
  }

  dispose(): void {
    this.clearHulls();
    this.ring.removeFromParent();
    this.ring.geometry.dispose();
    this.mat.dispose();
    this.ringMat.dispose();
  }
}
